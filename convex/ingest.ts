// Internal write path for the device HTTP API (convex/http.ts).
// Every function here trusts that http.ts already authenticated the device.
import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { fileKind, provider, runKind, snapshotKind } from "./schema";
import { isDeleted } from "./deletions";
import { markBackupOk, recordSyncFailureAlert } from "./alerts";

// Convex documents cap at 1 MiB. Measure UTF-8 bytes, not characters:
// 700k CJK characters is over 2 MB. Leave room for the other fields.
const MAX_TEXT_BYTES = 900_000;

function truncateUtf8(text: string): { text: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= MAX_TEXT_BYTES) return { text, truncated: false };
  // fatal:false drops a split multi-byte character at the cut.
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(0, MAX_TEXT_BYTES)).replace(/\uFFFD$/, "");
  return { text: head + "\n\n[truncated by Lapis Sync: message too large]", truncated: true };
}
const SNAPSHOT_HISTORY = 20;
const MAX_SKIPPED_STORED = 500;

async function findBatch(
  ctx: MutationCtx,
  deviceId: Id<"devices">,
  endpoint: string,
  batchId: string,
) {
  return await ctx.db
    .query("ingestBatches")
    .withIndex("by_device_batch", (q) =>
      q.eq("deviceId", deviceId).eq("endpoint", endpoint).eq("batchId", batchId),
    )
    .unique();
}

async function recordBatch(
  ctx: MutationCtx,
  deviceId: Id<"devices">,
  endpoint: string,
  batchId: string,
  result: unknown,
) {
  await ctx.db.insert("ingestBatches", {
    deviceId,
    endpoint,
    batchId,
    createdAt: Date.now(),
    result,
  });
}

function basename(path?: string) {
  if (!path) return undefined;
  const parts = path.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || undefined;
}

const sessionIn = v.object({
  id: v.string(),
  title: v.optional(v.union(v.string(), v.null())),
  cwd: v.optional(v.union(v.string(), v.null())),
  workspace: v.optional(v.union(v.string(), v.null())),
  archived: v.optional(v.union(v.boolean(), v.number(), v.null())),
  created_at: v.number(),
  updated_at: v.number(),
});

const messageIn = v.object({
  id: v.optional(v.union(v.string(), v.number(), v.null())),
  session_id: v.string(),
  seq: v.number(),
  role: v.string(),
  text: v.string(),
  created_at: v.number(),
  contentHash: v.string(),
});

export const chats = internalMutation({
  args: {
    deviceId: v.id("devices"),
    batchId: v.string(),
    sessions: v.array(sessionIn),
    messages: v.array(messageIn),
  },
  returns: v.any(),
  handler: async (ctx, { deviceId, batchId, sessions, messages }) => {
    const prior = await findBatch(ctx, deviceId, "ingest", batchId);
    if (prior) return { ...prior.result, duplicate: true };

    const now = Date.now();
    const device = (await ctx.db.get(deviceId))!;
    const sessionIds = new Map<string, Id<"sessions">>();
    // Chats the owner deleted here. The Lapis still has them and keeps sending new messages.
    const deleted = new Map<string, boolean>();
    const skip = async (externalId: string) => {
      const known = deleted.get(externalId) ?? (await isDeleted(ctx, deviceId, "chat", externalId));
      deleted.set(externalId, known);
      return known;
    };
    let sessionsUpserted = 0;
    let cursor = device.cursor ?? 0;

    for (const s of sessions) {
      cursor = Math.max(cursor, s.updated_at);
      if (await skip(s.id)) continue;
      const existing = await ctx.db
        .query("sessions")
        .withIndex("by_device_external", (q) =>
          q.eq("deviceId", deviceId).eq("externalId", s.id),
        )
        .unique();
      const fields = {
        title: s.title ?? undefined,
        cwd: s.cwd ?? undefined,
        workspace: s.workspace ?? basename(s.cwd ?? undefined),
        archived: !!s.archived,
        sourceCreatedAt: s.created_at,
        sourceUpdatedAt: s.updated_at,
      };
      if (existing) {
        await ctx.db.patch(existing._id, fields);
        sessionIds.set(s.id, existing._id);
      } else {
        const id = await ctx.db.insert("sessions", {
          deviceId,
          externalId: s.id,
          ...fields,
          messageCount: 0,
          importedAt: now,
        });
        sessionIds.set(s.id, id);
      }
      sessionsUpserted++;
    }

    let inserted = 0;
    let updated = 0;
    let unchanged = 0;
    // Track per-session deltas so each session is patched once.
    const touched = new Map<Id<"sessions">, { added: number; last: number }>();

    for (const m of messages) {
      cursor = Math.max(cursor, m.created_at);
      if (await skip(m.session_id)) continue;
      let sessionId = sessionIds.get(m.session_id);
      if (!sessionId) {
        const existing = await ctx.db
          .query("sessions")
          .withIndex("by_device_external", (q) =>
            q.eq("deviceId", deviceId).eq("externalId", m.session_id),
          )
          .unique();
        // A delta can carry messages for a session the device sent earlier,
        // or (rarely) before its session row. Create a placeholder then.
        sessionId =
          existing?._id ??
          (await ctx.db.insert("sessions", {
            deviceId,
            externalId: m.session_id,
            archived: false,
            messageCount: 0,
            sourceCreatedAt: m.created_at,
            sourceUpdatedAt: m.created_at,
            importedAt: now,
          }));
        sessionIds.set(m.session_id, sessionId);
      }
      const role = m.role === "user" ? "user" : "assistant";
      const { text, truncated } = truncateUtf8(m.text);

      const existing = await ctx.db
        .query("messages")
        .withIndex("by_session_seq", (q) => q.eq("sessionId", sessionId).eq("seq", m.seq))
        .unique();
      const t = touched.get(sessionId) ?? { added: 0, last: 0 };
      t.last = Math.max(t.last, m.created_at);
      if (!existing) {
        await ctx.db.insert("messages", {
          deviceId,
          sessionId,
          externalSessionId: m.session_id,
          externalMessageId: m.id == null ? undefined : String(m.id),
          seq: m.seq,
          role,
          text,
          truncated: truncated || undefined,
          sourceCreatedAt: m.created_at,
          importedAt: now,
          contentHash: m.contentHash,
        });
        t.added++;
        inserted++;
      } else if (existing.contentHash !== m.contentHash) {
        await ctx.db.patch(existing._id, {
          text,
          role,
          truncated: truncated || undefined,
          contentHash: m.contentHash,
          importedAt: now,
        });
        updated++;
      } else {
        unchanged++;
      }
      touched.set(sessionId, t);
    }

    for (const [sessionId, t] of touched) {
      const s = (await ctx.db.get(sessionId))!;
      await ctx.db.patch(sessionId, {
        messageCount: s.messageCount + t.added,
        lastMessageAt: Math.max(s.lastMessageAt ?? 0, t.last) || undefined,
      });
    }

    await ctx.db.patch(deviceId, {
      cursor,
      lastSyncAt: now,
      lastStaleAlertAt: undefined,
    });
    await markBackupOk(ctx, deviceId, "chats", now);
    await ctx.db.insert("runs", {
      deviceId,
      kind: "chats",
      status: "ok",
      startedAt: now,
      finishedAt: Date.now(),
      sessions: sessionsUpserted,
      messages: inserted + updated,
      batchIds: [batchId],
    });
    const result = {
      ok: true,
      accepted: { sessions: sessionsUpserted, inserted, updated, unchanged },
      cursor,
    };
    await recordBatch(ctx, deviceId, "ingest", batchId, result);
    return result;
  },
});

export const snapshots = internalMutation({
  args: {
    deviceId: v.id("devices"),
    batchId: v.string(),
    snapshots: v.array(
      v.object({
        kind: snapshotKind,
        schemaVersion: v.number(),
        capturedAt: v.number(),
        data: v.any(),
        redactedFields: v.array(v.string()),
        sha256: v.string(),
      }),
    ),
  },
  returns: v.any(),
  handler: async (ctx, { deviceId, batchId, snapshots }) => {
    const prior = await findBatch(ctx, deviceId, "snapshots", batchId);
    if (prior) return { ...prior.result, duplicate: true };
    let stored = 0;
    let unchanged = 0;
    for (const s of snapshots) {
      const latest = await ctx.db
        .query("deviceSnapshots")
        .withIndex("by_device_kind_time", (q) => q.eq("deviceId", deviceId).eq("kind", s.kind))
        .order("desc")
        .first();
      if (latest && latest.sha256 === s.sha256) {
        unchanged++;
        continue;
      }
      await ctx.db.insert("deviceSnapshots", { deviceId, ...s });
      stored++;
      // Keep a short history per kind so the table stays small.
      const old = await ctx.db
        .query("deviceSnapshots")
        .withIndex("by_device_kind_time", (q) => q.eq("deviceId", deviceId).eq("kind", s.kind))
        .order("desc")
        .take(SNAPSHOT_HISTORY + 10);
      for (const doc of old.slice(SNAPSHOT_HISTORY)) await ctx.db.delete(doc._id);
    }
    const now = Date.now();
    // lastSyncAt means chats. Settings and files have their own dates (runs.lastOkRun).
    await markBackupOk(ctx, deviceId, "settings", now);
    await ctx.db.insert("runs", {
      deviceId,
      kind: "settings",
      status: "ok",
      startedAt: now,
      finishedAt: now,
      files: stored,
      batchIds: [batchId],
    });
    const result = { ok: true, accepted: { stored, unchanged } };
    await recordBatch(ctx, deviceId, "snapshots", batchId, result);
    return result;
  },
});

export const connectors = internalMutation({
  args: {
    deviceId: v.id("devices"),
    batchId: v.string(),
    connectors: v.array(
      v.object({
        provider,
        connected: v.boolean(),
        accountLabel: v.optional(v.union(v.string(), v.null())),
        services: v.array(v.string()),
        status: v.optional(v.union(v.string(), v.null())),
      }),
    ),
  },
  returns: v.any(),
  handler: async (ctx, { deviceId, batchId, connectors }) => {
    const prior = await findBatch(ctx, deviceId, "connectors", batchId);
    if (prior) return { ...prior.result, duplicate: true };
    const now = Date.now();
    for (const c of connectors) {
      const existing = await ctx.db
        .query("connectors")
        .withIndex("by_device_provider", (q) =>
          q.eq("deviceId", deviceId).eq("provider", c.provider),
        )
        .unique();
      const fields = {
        connected: c.connected,
        accountLabel: c.accountLabel ?? undefined,
        services: c.services,
        status: c.status ?? undefined,
        lastCheckedAt: now,
      };
      if (existing) await ctx.db.patch(existing._id, fields);
      else await ctx.db.insert("connectors", { deviceId, provider: c.provider, ...fields });
    }
    await ctx.db.insert("runs", {
      deviceId,
      kind: "connectors",
      status: "ok",
      startedAt: now,
      finishedAt: now,
      batchIds: [batchId],
    });
    const result = { ok: true, accepted: connectors.length };
    await recordBatch(ctx, deviceId, "connectors", batchId, result);
    return result;
  },
});

export const tasks = internalMutation({
  args: {
    deviceId: v.id("devices"),
    batchId: v.string(),
    // true = this is the full task list; delete tasks the device no longer has.
    replaceAll: v.boolean(),
    tasks: v.array(
      v.object({
        externalId: v.string(),
        name: v.string(),
        schedule: v.string(),
        tz: v.optional(v.union(v.string(), v.null())),
        enabled: v.boolean(),
        message: v.string(),
      }),
    ),
  },
  returns: v.any(),
  handler: async (ctx, { deviceId, batchId, replaceAll, tasks }) => {
    const prior = await findBatch(ctx, deviceId, "tasks", batchId);
    if (prior) return { ...prior.result, duplicate: true };
    const now = Date.now();
    const seen = new Set<string>();
    for (const t of tasks) {
      seen.add(t.externalId);
      const existing = await ctx.db
        .query("scheduledTasks")
        .withIndex("by_device_external", (q) =>
          q.eq("deviceId", deviceId).eq("externalId", t.externalId),
        )
        .unique();
      const fields = { ...t, tz: t.tz ?? undefined, updatedAt: now };
      if (existing) await ctx.db.patch(existing._id, fields);
      else await ctx.db.insert("scheduledTasks", { deviceId, ...fields });
    }
    let removed = 0;
    if (replaceAll) {
      const all = await ctx.db
        .query("scheduledTasks")
        .withIndex("by_device_external", (q) => q.eq("deviceId", deviceId))
        .take(500);
      for (const doc of all) {
        if (!seen.has(doc.externalId)) {
          await ctx.db.delete(doc._id);
          removed++;
        }
      }
      await ctx.db.patch(deviceId, { tasksReportedAt: now });
    }
    await ctx.db.insert("runs", {
      deviceId,
      kind: "tasks",
      status: "ok",
      startedAt: now,
      finishedAt: now,
      batchIds: [batchId],
    });
    const result = { ok: true, accepted: tasks.length, removed };
    await recordBatch(ctx, deviceId, "tasks", batchId, result);
    return result;
  },
});

/** Which of these hashes are already stored for this device. Lets the device skip uploads. */
export const knownShas = internalQuery({
  args: { deviceId: v.id("devices"), shas: v.array(v.string()) },
  returns: v.array(v.string()),
  handler: async (ctx, { deviceId, shas }) => {
    const known: string[] = [];
    for (const sha of shas) {
      const hit = await ctx.db
        .query("files")
        .withIndex("by_device_sha", (q) => q.eq("deviceId", deviceId).eq("sha256", sha))
        .first();
      if (hit) known.push(sha);
    }
    return known;
  },
});

export const commitFiles = internalMutation({
  args: {
    deviceId: v.id("devices"),
    batchId: v.string(),
    runId: v.optional(v.id("runs")),
    files: v.array(
      v.object({
        path: v.string(),
        name: v.string(),
        mime: v.optional(v.union(v.string(), v.null())),
        size: v.number(),
        sha256: v.string(),
        storageId: v.id("_storage"),
        kind: fileKind,
        workspace: v.optional(v.union(v.string(), v.null())),
        capturedAt: v.number(),
      }),
    ),
  },
  returns: v.any(),
  handler: async (ctx, { deviceId, batchId, runId, files }) => {
    const prior = await findBatch(ctx, deviceId, "files", batchId);
    if (prior) return { ...prior.result, duplicate: true };
    let stored = 0;
    let unchanged = 0;
    let deleted = 0;
    let bytes = 0;
    for (const f of files) {
      if (await isDeleted(ctx, deviceId, "file", f.path)) {
        await ctx.storage.delete(f.storageId);
        deleted++;
        continue;
      }
      const existing = await ctx.db
        .query("files")
        .withIndex("by_device_path", (q) => q.eq("deviceId", deviceId).eq("path", f.path))
        .unique();
      const fields = {
        workspace: f.workspace ?? undefined,
        name: f.name,
        mime: f.mime ?? undefined,
        size: f.size,
        sha256: f.sha256,
        storageId: f.storageId,
        kind: f.kind,
        capturedAt: f.capturedAt,
      };
      if (existing && existing.sha256 === f.sha256) {
        // Same bytes already stored: drop the duplicate blob.
        if (existing.storageId !== f.storageId) await ctx.storage.delete(f.storageId);
        unchanged++;
        continue;
      }
      if (existing) {
        const oldStorage = existing.storageId;
        await ctx.db.patch(existing._id, fields);
        // Only delete the old blob if no other path still points at it.
        const shared = await ctx.db
          .query("files")
          .withIndex("by_device_sha", (q) => q.eq("deviceId", deviceId).eq("sha256", existing.sha256))
          .take(5);
        if (!shared.some((d) => d._id !== existing._id && d.storageId === oldStorage)) {
          await ctx.storage.delete(oldStorage);
        }
      } else {
        await ctx.db.insert("files", { deviceId, path: f.path, ...fields });
      }
      stored++;
      bytes += f.size;
    }
    if (runId) {
      const run = await ctx.db.get(runId);
      if (run && run.deviceId === deviceId) {
        await ctx.db.patch(runId, {
          files: (run.files ?? 0) + stored,
          bytes: (run.bytes ?? 0) + bytes,
          batchIds: [...run.batchIds.slice(-200), batchId],
        });
      }
    }
    const result = { ok: true, accepted: { stored, unchanged, deleted, bytes } };
    await recordBatch(ctx, deviceId, "files", batchId, result);
    return result;
  },
});

export const startRun = internalMutation({
  args: { deviceId: v.id("devices"), kind: runKind },
  returns: v.id("runs"),
  handler: async (ctx, { deviceId, kind }) => {
    return await ctx.db.insert("runs", {
      deviceId,
      kind,
      status: "running",
      startedAt: Date.now(),
      files: 0,
      bytes: 0,
      batchIds: [],
    });
  },
});

export const finishRun = internalMutation({
  args: {
    deviceId: v.id("devices"),
    runId: v.id("runs"),
    status: v.union(v.literal("ok"), v.literal("error")),
    error: v.optional(v.string()),
    skippedCount: v.optional(v.number()),
    skipped: v.optional(v.array(v.object({ path: v.string(), reason: v.string() }))),
    unchecked: v.optional(v.array(v.object({ path: v.string(), reason: v.string() }))),
  },
  returns: v.null(),
  handler: async (ctx, { deviceId, runId, status, error, skippedCount, skipped, unchecked }) => {
    const run = await ctx.db.get(runId);
    if (!run || run.deviceId !== deviceId) return null;
    const now = Date.now();
    await ctx.db.patch(runId, {
      status,
      error: error?.slice(0, 2000),
      finishedAt: now,
      skippedCount: skippedCount ?? skipped?.length,
      skipped: skipped?.slice(0, MAX_SKIPPED_STORED),
      unchecked: unchecked?.length ? unchecked.slice(0, 200) : undefined,
    });
    if (status === "ok") {
      await markBackupOk(ctx, deviceId, run.kind, now);
    } else {
      await ctx.db.patch(deviceId, { status: "error", lastError: error?.slice(0, 500), errorKind: run.kind });
      await recordSyncFailureAlert(ctx, deviceId, error ?? `${run.kind} sync failed`, run.kind);
    }
    return null;
  },
});

export const reportError = internalMutation({
  args: { deviceId: v.id("devices"), error: v.string(), kind: runKind },
  returns: v.null(),
  handler: async (ctx, { deviceId, error, kind }) => {
    await ctx.db.patch(deviceId, { status: "error", lastError: error.slice(0, 500), errorKind: kind });
    await recordSyncFailureAlert(ctx, deviceId, error, kind);
    return null;
  },
});

/** Summary for GET /api/sync/state. Counts are capped so the call stays cheap. */
export const state = internalQuery({
  args: { deviceId: v.id("devices") },
  returns: v.any(),
  handler: async (ctx, { deviceId }) => {
    const device = (await ctx.db.get(deviceId))!;
    const cap = 10_000;
    const sessions = await ctx.db
      .query("sessions")
      .withIndex("by_device_external", (q) => q.eq("deviceId", deviceId))
      .take(cap);
    const messages = sessions.reduce((n, s) => n + s.messageCount, 0);
    const files = await ctx.db
      .query("files")
      .withIndex("by_device_path", (q) => q.eq("deviceId", deviceId))
      .take(cap);
    return {
      device: { name: device.name, slug: device.slug, status: device.status },
      cursor: device.cursor ?? 0,
      lastSyncAt: device.lastSyncAt ?? null,
      counts: {
        sessions: sessions.length,
        messages,
        files: files.length,
        fileBytes: files.reduce((n, f) => n + f.size, 0),
        capped: sessions.length === cap || files.length === cap,
      },
    };
  },
});

/** File manifest for restore.py, paged. Any device token can restore any device's files. */
export const fileManifest = internalQuery({
  args: {
    deviceSlug: v.string(),
    cursor: v.union(v.string(), v.null()),
    numItems: v.number(),
  },
  returns: v.any(),
  handler: async (ctx, { deviceSlug, cursor, numItems }) => {
    const device = await ctx.db
      .query("devices")
      .withIndex("by_slug", (q) => q.eq("slug", deviceSlug))
      .unique();
    if (!device) return null;
    const page = await ctx.db
      .query("files")
      .withIndex("by_device_path", (q) => q.eq("deviceId", device._id))
      .paginate({ cursor, numItems: Math.min(Math.max(numItems, 1), 500) });
    return {
      device: device.slug,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
      files: page.page.map((f) => ({
        id: f._id,
        path: f.path,
        name: f.name,
        workspace: f.workspace ?? null,
        kind: f.kind,
        size: f.size,
        sha256: f.sha256,
        capturedAt: f.capturedAt,
      })),
    };
  },
});

export const fileForDownload = internalQuery({
  args: { fileId: v.string() },
  returns: v.any(),
  handler: async (ctx, { fileId }) => {
    const id = ctx.db.normalizeId("files", fileId);
    if (!id) return null;
    const f = await ctx.db.get(id);
    if (!f) return null;
    return { storageId: f.storageId, name: f.name, mime: f.mime ?? null, sha256: f.sha256 };
  },
});

export const latestSnapshots = internalQuery({
  args: { deviceSlug: v.string() },
  returns: v.any(),
  handler: async (ctx, { deviceSlug }) => {
    const device = await ctx.db
      .query("devices")
      .withIndex("by_slug", (q) => q.eq("slug", deviceSlug))
      .unique();
    if (!device) return null;
    const kinds = ["settings", "system", "scheduler", "connectors", "browser", "inventory"] as const;
    const out: Record<string, unknown> = {};
    for (const kind of kinds) {
      const s = await ctx.db
        .query("deviceSnapshots")
        .withIndex("by_device_kind_time", (q) => q.eq("deviceId", device._id).eq("kind", kind))
        .order("desc")
        .first();
      if (s) out[kind] = { capturedAt: s.capturedAt, data: s.data, redactedFields: s.redactedFields };
    }
    const tasks = await ctx.db
      .query("scheduledTasks")
      .withIndex("by_device_external", (q) => q.eq("deviceId", device._id))
      .take(500);
    return {
      device: device.slug,
      snapshots: out,
      tasks: tasks.map(({ externalId, name, schedule, tz, enabled, message }) => ({
        externalId,
        name,
        schedule,
        tz: tz ?? null,
        enabled,
        message,
      })),
    };
  },
});
