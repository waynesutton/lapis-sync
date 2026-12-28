import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { requireOwner } from "./lib/owner";
import { randomToken, sha256Hex } from "./lib/crypto";
import { storageReading } from "./schema";
import { filesDue, filesEveryValidator, syncEveryValidator } from "./lib/schedule";
import { lastOkRun } from "./runs";

const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 120;
const RESTORE_WINDOW_MS = 60 * 60 * 1000;

const publicDevice = v.object({
  _id: v.id("devices"),
  name: v.string(),
  slug: v.string(),
  platform: v.optional(v.string()),
  tokenPrefix: v.string(),
  lastSeenAt: v.optional(v.number()),
  storage: v.optional(storageReading),
  refreshRequestedAt: v.optional(v.number()),
  lastSyncAt: v.optional(v.number()),
  cursor: v.optional(v.number()),
  status: v.union(v.literal("never"), v.literal("ok"), v.literal("error")),
  lastError: v.optional(v.string()),
  revokedAt: v.optional(v.number()),
  createdAt: v.number(),
  syncEvery: v.optional(syncEveryValidator),
  filesOff: v.optional(v.boolean()),
  filesEvery: v.optional(filesEveryValidator),
  filesCheckedAt: v.optional(v.number()),
  restoreUntil: v.optional(v.number()),
});

// Never send the token hash to the browser.
function toPublic(d: Doc<"devices">) {
  return {
    _id: d._id,
    name: d.name,
    slug: d.slug,
    platform: d.platform,
    tokenPrefix: d.tokenPrefix,
    lastSeenAt: d.lastSeenAt,
    storage: d.storage,
    refreshRequestedAt: d.refreshRequestedAt,
    lastSyncAt: d.lastSyncAt,
    cursor: d.cursor,
    status: d.status,
    lastError: d.lastError,
    revokedAt: d.revokedAt,
    createdAt: d.createdAt,
    syncEvery: d.syncEvery,
    filesOff: d.filesOff,
    filesEvery: d.filesEvery,
    filesCheckedAt: d.filesCheckedAt,
    restoreUntil: d.restoreUntil,
  };
}

export const list = query({
  args: {},
  returns: v.array(publicDevice),
  handler: async (ctx) => {
    await requireOwner(ctx);
    // A personal backup has a handful of devices; cap anyway.
    const devices = await ctx.db.query("devices").order("desc").take(100);
    return devices.map(toPublic);
  },
});

function slugify(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

async function newToken() {
  const token = `lps_${randomToken()}`;
  return { token, tokenHash: await sha256Hex(token), tokenPrefix: token.slice(0, 12) };
}

/** Returns the plaintext token once. Only its hash is stored. */
export const create = mutation({
  args: { name: v.string(), slug: v.optional(v.string()), platform: v.optional(v.string()) },
  returns: v.object({ deviceId: v.id("devices"), token: v.string(), slug: v.string() }),
  handler: async (ctx, args) => {
    await requireOwner(ctx);
    const name = args.name.trim();
    if (!name || name.length > 80) throw new ConvexError("Name must be 1 to 80 characters");
    const slug = slugify(args.slug?.trim() || name);
    if (!slug) throw new ConvexError("Slug needs letters or numbers");
    const taken = await ctx.db
      .query("devices")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (taken) throw new ConvexError(`A device with slug "${slug}" already exists`);
    const { token, tokenHash, tokenPrefix } = await newToken();
    const deviceId = await ctx.db.insert("devices", {
      name,
      slug,
      platform: args.platform,
      tokenHash,
      tokenPrefix,
      status: "never",
      createdAt: Date.now(),
    });
    return { deviceId, token, slug };
  },
});

export const rotateToken = mutation({
  args: { deviceId: v.id("devices") },
  returns: v.object({ token: v.string() }),
  handler: async (ctx, { deviceId }) => {
    await requireOwner(ctx);
    const device = await ctx.db.get(deviceId);
    if (!device) throw new ConvexError("Device not found");
    const { token, tokenHash, tokenPrefix } = await newToken();
    // A leaked token is one reason to rotate, so an open restore ends with the old token.
    await ctx.db.patch(deviceId, { tokenHash, tokenPrefix, revokedAt: undefined, restoreUntil: undefined });
    return { token };
  },
});

/**
 * Lets this device read the backup for one hour, or stops it early. A device
 * token can only upload the rest of the time, so a stolen one can't read chats
 * or files. It covers every device's backup, so a new Lapis can restore an old one.
 */
export const allowRestore = mutation({
  args: { deviceId: v.id("devices"), on: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { deviceId, on }) => {
    await requireOwner(ctx);
    const device = await ctx.db.get(deviceId);
    if (!device || device.revokedAt) throw new ConvexError("Device unavailable");
    await ctx.db.patch(deviceId, { restoreUntil: on ? Date.now() + RESTORE_WINDOW_MS : undefined });
    return null;
  },
});

/** Records how often the owner set the Lapis scheduled task to run. */
export const setSyncEvery = mutation({
  args: { deviceId: v.id("devices"), syncEvery: syncEveryValidator },
  returns: v.null(),
  handler: async (ctx, { deviceId, syncEvery }) => {
    await requireOwner(ctx);
    const device = await ctx.db.get(deviceId);
    if (!device) throw new ConvexError("Device not found");
    await ctx.db.patch(deviceId, { syncEvery });
    return null;
  },
});

/** Turns the nightly file and settings backup on or off, or changes how often it runs. */
export const setFileBackup = mutation({
  args: { deviceId: v.id("devices"), on: v.boolean(), every: filesEveryValidator },
  returns: v.null(),
  handler: async (ctx, { deviceId, on, every }) => {
    await requireOwner(ctx);
    const device = await ctx.db.get(deviceId);
    if (!device || device.revokedAt) throw new ConvexError("Device unavailable");
    await ctx.db.patch(deviceId, { filesOff: !on, filesEvery: every });
    return null;
  },
});

/** The nightly timer asks this before it reads or uploads anything. */
export const fileBackupDue = internalMutation({
  args: { deviceId: v.id("devices") },
  returns: v.object({ due: v.boolean(), off: v.boolean() }),
  handler: async (ctx, { deviceId }) => {
    const device = (await ctx.db.get(deviceId))!;
    const now = Date.now();
    await ctx.db.patch(deviceId, { filesCheckedAt: now });
    const last = await lastOkRun(ctx, deviceId, "files");
    return { due: filesDue(device, last?.finishedAt, now), off: device.filesOff === true };
  },
});

export const revoke = mutation({
  args: { deviceId: v.id("devices") },
  returns: v.null(),
  handler: async (ctx, { deviceId }) => {
    await requireOwner(ctx);
    const device = await ctx.db.get(deviceId);
    if (!device) throw new ConvexError("Device not found");
    await ctx.db.patch(deviceId, { revokedAt: Date.now(), restoreUntil: undefined });
    return null;
  },
});

/**
 * Removes the device row only when it holds no backed-up data, so a
 * misclick can't wipe a backup. Revoke it instead to stop sync.
 */
export const remove = mutation({
  args: { deviceId: v.id("devices") },
  returns: v.null(),
  handler: async (ctx, { deviceId }) => {
    await requireOwner(ctx);
    const device = await ctx.db.get(deviceId);
    if (!device) return null;
    const hasSession = await ctx.db
      .query("sessions")
      .withIndex("by_device_external", (q) => q.eq("deviceId", deviceId))
      .first();
    const hasFile = await ctx.db
      .query("files")
      .withIndex("by_device_path", (q) => q.eq("deviceId", deviceId))
      .first();
    if (hasSession || hasFile) {
      throw new ConvexError("This device still has backed-up chats or files. Revoke it instead.");
    }
    // Queued task changes mean nothing without the device.
    const commands = await ctx.db
      .query("taskCommands")
      .withIndex("by_device_created", (q) => q.eq("deviceId", deviceId))
      .take(500);
    for (const c of commands) await ctx.db.delete(c._id);
    const prompts = await ctx.db
      .query("devicePrompts")
      .withIndex("by_device_created", (q) => q.eq("deviceId", deviceId))
      .take(500);
    for (const p of prompts) await ctx.db.delete(p._id);
    const deletions = await ctx.db
      .query("deletions")
      .withIndex("by_device_kind_key", (q) => q.eq("deviceId", deviceId))
      .take(500);
    for (const d of deletions) await ctx.db.delete(d._id);
    await ctx.db.delete(deviceId);
    return null;
  },
});

// Requesting a sample cannot mark the device as seen. Only the device can do that.
export const requestCheckIn = mutation({
  args: { deviceId: v.id("devices") },
  returns: v.null(),
  handler: async (ctx, { deviceId }) => {
    await requireOwner(ctx);
    const device = await ctx.db.query("devices").withIndex("by_id", q => q.eq("_id", deviceId)).unique();
    if (!device || device.revokedAt) throw new ConvexError("Device unavailable");
    if (device.refreshRequestedAt !== undefined) return null;
    await ctx.db.patch("devices", deviceId, { refreshRequestedAt: Date.now() });
    return null;
  },
});

// Read-only polls avoid writes and dashboard updates every minute.
export const checkInDue = internalQuery({
  args: { tokenHash: v.string(), now: v.number() },
  returns: v.union(v.null(), v.object({ due: v.boolean(), request: v.union(v.number(), v.null()) })),
  handler: async (ctx, { tokenHash, now }) => {
    const d = await ctx.db.query("devices").withIndex("by_tokenHash", q => q.eq("tokenHash", tokenHash)).unique();
    if (!d || d.revokedAt) return null;
    const request = d.refreshRequestedAt ?? null;
    return { due: request !== null || !d.storage || now - d.storage.reportedAt >= 15 * 60_000, request };
  },
});

/**
 * Device HTTP auth: look up by token hash, reject revoked, apply a
 * fixed-window rate limit and record lastSeenAt.
 */
export const authenticate = internalMutation({
  args: {
    tokenHash: v.string(),
    checkIn: v.optional(v.object({ reading: storageReading, request: v.union(v.number(), v.null()) })),
  },
  returns: v.union(
    v.object({ ok: v.literal(true), deviceId: v.id("devices"), slug: v.string(), canRestore: v.boolean() }),
    v.object({ ok: v.literal(false), status: v.number(), error: v.string() }),
  ),
  handler: async (ctx, { tokenHash, checkIn }) => {
    const device = await ctx.db
      .query("devices")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
      .unique();
    if (!device || device.revokedAt) {
      return { ok: false as const, status: 401, error: "Invalid or revoked device token" };
    }
    const now = Date.now();
    const inWindow =
      device.rateWindowStart !== undefined && now - device.rateWindowStart < RATE_WINDOW_MS;
    const count = inWindow ? (device.rateCount ?? 0) + 1 : 1;
    if (count > RATE_MAX) {
      return { ok: false as const, status: 429, error: "Rate limit exceeded, retry in a minute" };
    }
    // A delayed sample must never acknowledge a newer request or advance backup state.
    const sample = checkIn && (!device.storage || checkIn.reading.reportedAt > device.storage.reportedAt) ? checkIn : null;
    await ctx.db.patch("devices", device._id, {
      ...(sample ? { storage: sample.reading } : {}),
      ...(sample && sample.request === device.refreshRequestedAt ? { refreshRequestedAt: undefined } : {}),
      lastSeenAt: now,
      rateWindowStart: inWindow ? device.rateWindowStart : now,
      rateCount: count,
    });
    return { ok: true as const, deviceId: device._id, slug: device.slug, canRestore: (device.restoreUntil ?? 0) > now };
  },
});
