import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { requireOwner } from "./lib/owner";
import { holdsSecret } from "./lib/redact";

const MAX_TEXT = 10_000;
const MAX_PENDING = 20;

/** Prompts sent to this Lapis, newest first. */
export const list = query({
  args: { deviceId: v.id("devices") },
  handler: async (ctx, { deviceId }) => {
    await requireOwner(ctx);
    return await ctx.db
      .query("devicePrompts")
      .withIndex("by_device_created", (q) => q.eq("deviceId", deviceId))
      .order("desc")
      .take(50);
  },
});

/** Queues a prompt for the Lapis agent to run on its next check. */
export const send = mutation({
  args: { deviceId: v.id("devices"), text: v.string() },
  returns: v.id("devicePrompts"),
  handler: async (ctx, { deviceId, text }) => {
    await requireOwner(ctx);
    const device = await ctx.db.get(deviceId);
    if (!device || device.revokedAt) throw new ConvexError("Device not found");
    const clean = text.trim();
    if (!clean) throw new ConvexError("Type something to send");
    if (clean.length > MAX_TEXT) throw new ConvexError(`Prompt is over ${MAX_TEXT} characters`);
    // Saying so beats hiding it: the Lapis would get "[REDACTED]" and do the wrong thing.
    if (holdsSecret(clean)) {
      throw new ConvexError("This looks like it holds a key or password, and Lapis Sync doesn't store those. Take it out, or send it in the Lapis app.");
    }
    const pending = await ctx.db
      .query("devicePrompts")
      .withIndex("by_device_status", (q) => q.eq("deviceId", deviceId).eq("status", "pending"))
      .take(MAX_PENDING);
    if (pending.length >= MAX_PENDING) throw new ConvexError("Too many prompts waiting. Let the Lapis run them first.");
    return await ctx.db.insert("devicePrompts", { deviceId, text: clean, status: "pending", createdAt: Date.now() });
  },
});

/** Cancels a prompt the Lapis hasn't run yet. */
export const cancel = mutation({
  args: { promptId: v.id("devicePrompts") },
  returns: v.null(),
  handler: async (ctx, { promptId }) => {
    await requireOwner(ctx);
    const p = await ctx.db.get(promptId);
    if (!p) throw new ConvexError("Prompt not found");
    if (p.status !== "pending") throw new ConvexError("The Lapis already ran that prompt");
    await ctx.db.patch(promptId, { status: "canceled", doneAt: Date.now() });
    return null;
  },
});

/** Deletes a finished or canceled prompt and its answer. */
export const remove = mutation({
  args: { promptId: v.id("devicePrompts") },
  returns: v.null(),
  handler: async (ctx, { promptId }) => {
    await requireOwner(ctx);
    const p = await ctx.db.get(promptId);
    if (!p) return null;
    if (p.status === "pending") throw new ConvexError("Cancel it first");
    await ctx.db.delete(promptId);
    return null;
  },
});

// ---- Device side (called from http.ts with a device token) ----

export const pendingFor = internalQuery({
  args: { deviceId: v.id("devices") },
  handler: async (ctx, { deviceId }) => {
    const rows = await ctx.db
      .query("devicePrompts")
      .withIndex("by_device_status", (q) => q.eq("deviceId", deviceId).eq("status", "pending"))
      .take(MAX_PENDING);
    return rows.map((p) => ({ id: p._id, text: p.text }));
  },
});

export const recordResults = internalMutation({
  args: {
    deviceId: v.id("devices"),
    results: v.array(v.object({ id: v.string(), ok: v.boolean(), reply: v.string() })),
  },
  returns: v.object({ stored: v.number(), ignored: v.number() }),
  handler: async (ctx, { deviceId, results }) => {
    let stored = 0;
    let ignored = 0;
    const now = Date.now();
    for (const r of results) {
      const id = ctx.db.normalizeId("devicePrompts", r.id);
      const p = id ? await ctx.db.get(id) : null;
      // A device can only answer its own pending prompts.
      if (!p || p.deviceId !== deviceId || p.status !== "pending") {
        ignored++;
        continue;
      }
      await ctx.db.patch(p._id, { status: r.ok ? "done" : "failed", reply: r.reply, doneAt: now });
      stored++;
    }
    return { stored, ignored };
  },
});
