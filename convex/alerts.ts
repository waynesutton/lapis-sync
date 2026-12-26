import { ConvexError, v } from "convex/values";
import {
  env,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { lastOkRun, type RunKind } from "./runs";
import { allowedEmails, normalizeEmail } from "./lib/allowlist";
import { requireOwner } from "./lib/owner";
import { filesLateDays } from "./lib/schedule";

export const DEFAULT_STALE_DAYS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const FAILURE_DEDUP_MS = 30 * 60 * 1000;
const ALERT_HISTORY_LIMIT = 40;

export type AlertSettingsData = {
  enabled: boolean;
  staleDays: number;
  onSyncFail: boolean;
  confirmSyncComplete: boolean;
  emailTo?: string;
  webhookUrl?: string;
  updatedAt?: number;
};

export async function loadAlertSettings(ctx: QueryCtx | MutationCtx): Promise<AlertSettingsData> {
  const row = await ctx.db.query("alertSettings").first();
  if (!row) {
    return {
      enabled: true,
      staleDays: DEFAULT_STALE_DAYS,
      onSyncFail: true,
      confirmSyncComplete: false,
    };
  }
  return {
    enabled: row.enabled,
    staleDays: row.staleDays,
    onSyncFail: row.onSyncFail,
    confirmSyncComplete: row.confirmSyncComplete ?? false,
    emailTo: row.emailTo,
    webhookUrl: row.webhookUrl,
    updatedAt: row.updatedAt,
  };
}

/** Notification flags sent to Lapis during scheduled syncs. Silent on success by default. */
export async function loadSyncNotify(ctx: QueryCtx | MutationCtx) {
  const settings = await loadAlertSettings(ctx);
  return {
    onFail: settings.enabled && settings.onSyncFail,
    onComplete: settings.confirmSyncComplete,
  };
}

/**
 * Clear the error and open alerts a clean backup answers. File and settings
 * backups run on their own timer, so each kind clears only its own problems.
 */
export async function markBackupOk(ctx: MutationCtx, deviceId: Id<"devices">, kind: RunKind, now: number) {
  const device = (await ctx.db.get(deviceId))!;
  if (device.status !== "error" || !device.errorKind || device.errorKind === kind) {
    await ctx.db.patch(deviceId, { status: "ok", lastError: undefined, errorKind: undefined });
  }
  const recent = await ctx.db
    .query("alerts")
    .withIndex("by_device_created", (q) => q.eq("deviceId", deviceId))
    .order("desc")
    .take(20);
  for (const alert of recent) {
    if (!alert.resolvedAt && alert.kind !== "test" && (alert.backup ?? "chats") === kind) {
      await ctx.db.patch(alert._id, { resolvedAt: now });
    }
  }
}

/** Record and deliver a sync-failure alert when a device reports an error. */
export async function recordSyncFailureAlert(
  ctx: MutationCtx,
  deviceId: Id<"devices">,
  errorText: string,
  backup: RunKind = "chats",
) {
  const settings = await loadAlertSettings(ctx);
  if (!settings.enabled || !settings.onSyncFail) return;

  const device = await ctx.db.get(deviceId);
  if (!device || device.revokedAt) return;

  const now = Date.now();
  const detail = errorText.trim().slice(0, 500) || "The sync failed without an error message.";

  // Avoid spamming identical errors within 30 minutes.
  const latest = await ctx.db
    .query("alerts")
    .withIndex("by_device_created", (q) => q.eq("deviceId", deviceId))
    .order("desc")
    .first();
  if (
    latest &&
    latest.kind === "sync_failed" &&
    !latest.resolvedAt &&
    latest.detail === detail &&
    now - latest.createdAt < FAILURE_DEDUP_MS
  ) {
    return;
  }

  const alertId = await ctx.db.insert("alerts", {
    deviceId,
    deviceName: device.name,
    kind: "sync_failed",
    backup,
    title: `${device.name} ${backup === "chats" ? "sync" : `${backup} backup`} failed`,
    detail,
    createdAt: now,
  });
  await ctx.scheduler.runAfter(0, internal.alerts.deliver, { alertId });
}

export const getSettings = query({
  args: {},
  returns: v.object({
    enabled: v.boolean(),
    staleDays: v.number(),
    onSyncFail: v.boolean(),
    confirmSyncComplete: v.boolean(),
    emailTo: v.optional(v.string()),
    webhookUrl: v.optional(v.string()),
    updatedAt: v.optional(v.number()),
    resendConfigured: v.boolean(),
    resendFrom: v.optional(v.string()),
  }),
  handler: async (ctx) => {
    await requireOwner(ctx);
    const settings = await loadAlertSettings(ctx);
    return {
      ...settings,
      resendConfigured: Boolean(env.RESEND_API_KEY?.trim()),
      resendFrom: env.RESEND_FROM?.trim() || undefined,
    };
  },
});

export const updateSettings = mutation({
  args: {
    enabled: v.boolean(),
    staleDays: v.number(),
    onSyncFail: v.boolean(),
    confirmSyncComplete: v.optional(v.boolean()),
    emailTo: v.optional(v.string()),
    webhookUrl: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireOwner(ctx);
    const staleDays = Math.round(args.staleDays);
    if (!Number.isFinite(staleDays) || staleDays < 1 || staleDays > 60) {
      throw new ConvexError("Reminder days must be between 1 and 60.");
    }

    const emailTo = args.emailTo?.trim() ? normalizeEmail(args.emailTo) : undefined;
    if (emailTo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTo)) {
      throw new ConvexError("Enter a valid email address.");
    }

    const webhookUrl = args.webhookUrl?.trim() || undefined;
    if (webhookUrl && !/^https:\/\/\S+$/.test(webhookUrl)) {
      throw new ConvexError("Webhook URL must start with https://.");
    }

    const existing = await ctx.db.query("alertSettings").first();
    const doc = {
      enabled: args.enabled,
      staleDays,
      onSyncFail: args.onSyncFail,
      confirmSyncComplete: args.confirmSyncComplete ?? existing?.confirmSyncComplete ?? false,
      emailTo,
      webhookUrl,
      updatedAt: Date.now(),
    };

    if (existing) {
      await ctx.db.patch("alertSettings", existing._id, doc);
    } else {
      await ctx.db.insert("alertSettings", doc);
    }
    return null;
  },
});

export const list = query({
  args: { limit: v.optional(v.number()) },
  returns: v.any(),
  handler: async (ctx, { limit }) => {
    await requireOwner(ctx);
    const n = Math.min(Math.max(limit ?? 20, 1), ALERT_HISTORY_LIMIT);
    const items = await ctx.db.query("alerts").withIndex("by_created").order("desc").take(n);
    const active = items.filter((a) => !a.resolvedAt && !a.dismissedAt);
    return { items, active };
  },
});

export const dismiss = mutation({
  args: { alertId: v.id("alerts") },
  returns: v.null(),
  handler: async (ctx, { alertId }) => {
    await requireOwner(ctx);
    const alert = await ctx.db.get(alertId);
    if (!alert) return null;
    await ctx.db.patch(alertId, { dismissedAt: Date.now() });
    return null;
  },
});

export const dismissAll = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await requireOwner(ctx);
    const now = Date.now();
    const recent = await ctx.db.query("alerts").withIndex("by_created").order("desc").take(ALERT_HISTORY_LIMIT);
    for (const alert of recent) {
      if (!alert.resolvedAt && !alert.dismissedAt) {
        await ctx.db.patch(alert._id, { dismissedAt: now });
      }
    }
    return null;
  },
});

export const sendTest = mutation({
  args: {},
  returns: v.id("alerts"),
  handler: async (ctx) => {
    await requireOwner(ctx);
    const settings = await loadAlertSettings(ctx);
    const alertId = await ctx.db.insert("alerts", {
      deviceName: "Lapis Sync",
      kind: "test",
      title: "Test sync reminder",
      detail: `Reminders are set for every ${settings.staleDays} ${settings.staleDays === 1 ? "day" : "days"} without a sync.`,
      createdAt: Date.now(),
    });
    await ctx.scheduler.runAfter(0, internal.alerts.deliver, { alertId });
    return alertId;
  },
});

/** One reminder per gap, and only for a device whose files were backed up before. */
async function remindAboutFiles(ctx: MutationCtx, device: Doc<"devices">, staleDays: number, now: number) {
  const last = (await lastOkRun(ctx, device._id, "files"))?.finishedAt;
  const lateDays = filesLateDays(device, staleDays);
  if (lateDays === null || !last || now - last < lateDays * DAY_MS || (device.lastFilesAlertAt ?? 0) > last) return 0;
  const days = Math.floor((now - last) / DAY_MS);
  const alertId = await ctx.db.insert("alerts", {
    deviceId: device._id,
    deviceName: device.name,
    kind: "stale",
    backup: "files",
    title: `${device.name} files haven't backed up in ${days} ${days === 1 ? "day" : "days"}`,
    detail: "Chats back up separately. Plug in your Lapis, or check the daily file backup in the Setup guide.",
    createdAt: now,
  });
  await ctx.db.patch(device._id, { lastFilesAlertAt: now });
  await ctx.scheduler.runAfter(0, internal.alerts.deliver, { alertId });
  return 1;
}

/** Scheduled check: fire a reminder only when a device hasn't synced in staleDays (default 5). */
export const checkStaleDevices = internalMutation({
  args: {},
  returns: v.object({ checked: v.number(), alerted: v.number() }),
  handler: async (ctx) => {
    const settings = await loadAlertSettings(ctx);
    if (!settings.enabled || settings.staleDays < 1) {
      return { checked: 0, alerted: 0 };
    }

    const now = Date.now();
    const thresholdMs = settings.staleDays * DAY_MS;
    const devices = await ctx.db.query("devices").take(100);
    const active = devices.filter((d) => !d.revokedAt);
    let alerted = 0;

    for (const device of active) {
      alerted += await remindAboutFiles(ctx, device, settings.staleDays, now);

      const refTime = device.lastSyncAt ?? device.createdAt;
      const ageMs = now - refTime;
      if (ageMs < thresholdMs) continue;

      const lastAlert = device.lastStaleAlertAt;
      // Only re-remind every staleDays while the device stays unsynced.
      if (lastAlert && lastAlert >= refTime && now - lastAlert < thresholdMs) {
        continue;
      }

      const days = Math.floor(ageMs / DAY_MS);
      const title = device.lastSyncAt
        ? `${device.name} hasn't synced in ${days} ${days === 1 ? "day" : "days"}`
        : `${device.name} has never synced (${days} ${days === 1 ? "day" : "days"} since setup)`;
      const detail = device.lastSyncAt
        ? `Last sync was ${days} days ago. Plug in your Lapis to let it back up, or run a sync from the Lapis app.`
        : `No backup has arrived yet. Plug in your Lapis and run a sync from the Lapis app.`;

      const alertId = await ctx.db.insert("alerts", {
        deviceId: device._id,
        deviceName: device.name,
        kind: "stale",
        backup: "chats",
        title,
        detail,
        createdAt: now,
      });
      await ctx.db.patch(device._id, { lastStaleAlertAt: now });
      await ctx.scheduler.runAfter(0, internal.alerts.deliver, { alertId });
      alerted++;
    }

    return { checked: active.length, alerted };
  },
});

export const getForDelivery = internalQuery({
  args: { alertId: v.id("alerts") },
  returns: v.any(),
  handler: async (ctx, { alertId }) => {
    const alert = await ctx.db.get(alertId);
    if (!alert) return null;
    const settings = await loadAlertSettings(ctx);
    const fallbackEmail = [...allowedEmails()][0];
    return {
      alert,
      emailTo: settings.emailTo ?? fallbackEmail ?? null,
      webhookUrl: settings.webhookUrl ?? null,
    };
  },
});

export const markDelivery = internalMutation({
  args: {
    alertId: v.id("alerts"),
    delivery: v.string(),
    deliveryError: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { alertId, delivery, deliveryError }) => {
    await ctx.db.patch(alertId, {
      delivery,
      deliveryError: deliveryError?.slice(0, 500),
    });
    return null;
  },
});

export const deliver = internalAction({
  args: { alertId: v.id("alerts") },
  returns: v.null(),
  handler: async (ctx, { alertId }) => {
    const data = await ctx.runQuery(internal.alerts.getForDelivery, { alertId });
    if (!data) return null;

    const { alert, emailTo, webhookUrl } = data;
    const siteUrl = env.SITE_URL || "";
    const channels: string[] = [];
    const errors: string[] = [];

    const resendKey = env.RESEND_API_KEY?.trim();
    if (resendKey && emailTo) {
      try {
        const from = env.RESEND_FROM?.trim() || "Lapis Sync <onboarding@resend.dev>";
        const text = [alert.title, "", alert.detail, siteUrl ? `\nOpen Lapis Sync: ${siteUrl}` : ""].join("\n");
        const res = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${resendKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from,
            to: [emailTo],
            subject: `[Lapis Sync] ${alert.title}`,
            text,
          }),
        });
        if (!res.ok) {
          const body = await res.text();
          errors.push(`Resend HTTP ${res.status}: ${body.slice(0, 200)}`);
        } else {
          channels.push("email");
        }
      } catch (err) {
        errors.push(`Resend error: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (webhookUrl) {
      try {
        const res = await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: `${alert.title}\n${alert.detail}${siteUrl ? `\n${siteUrl}` : ""}`,
            title: alert.title,
            detail: alert.detail,
            kind: alert.kind,
            deviceName: alert.deviceName,
            url: siteUrl || undefined,
          }),
        });
        if (!res.ok) {
          errors.push(`Webhook HTTP ${res.status}`);
        } else {
          channels.push("webhook");
        }
      } catch (err) {
        errors.push(`Webhook error: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const delivery =
      channels.length > 0 ? channels.join("+") : errors.length > 0 ? "failed" : "in_app";
    await ctx.runMutation(internal.alerts.markDelivery, {
      alertId,
      delivery,
      deliveryError: errors.length ? errors.join("; ") : undefined,
    });
    return null;
  },
});
