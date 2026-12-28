import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { loadSyncNotify } from "./alerts";
import { requireOwner } from "./lib/owner";
import { holdsSecret, MASK } from "./lib/redact";

const opValidator = v.union(v.literal("create"), v.literal("update"), v.literal("pause"), v.literal("resume"), v.literal("delete"));

const MAX_NAME = 200;
const MAX_SCHEDULE = 200;
const MAX_MESSAGE = 20_000;
const MAX_PENDING = 50;

/** Tasks the Lapis last reported, plus queued and recent changes. */
export const list = query({
  args: { deviceId: v.id("devices") },
  handler: async (ctx, { deviceId }) => {
    await requireOwner(ctx);
    const tasks = await ctx.db
      .query("scheduledTasks")
      .withIndex("by_device_external", (q) => q.eq("deviceId", deviceId))
      .take(500);
    const commands = await ctx.db
      .query("taskCommands")
      .withIndex("by_device_created", (q) => q.eq("deviceId", deviceId))
      .order("desc")
      .take(100);
    const device = await ctx.db.get(deviceId);
    return {
      tasks: tasks.sort((a, b) => a.name.localeCompare(b.name)),
      reportedAt: device?.tasksReportedAt ?? null,
      commands,
    };
  },
});

function clip(s: string | undefined, max: number, label: string) {
  if (s === undefined) return undefined;
  const t = s.trim();
  if (t.length > max) throw new ConvexError(`${label} is over ${max} characters`);
  return t;
}

/** Queues a change for the Lapis to apply to its scheduler. */
export const queue = mutation({
  args: {
    deviceId: v.id("devices"),
    op: opValidator,
    externalId: v.optional(v.string()),
    name: v.optional(v.string()),
    schedule: v.optional(v.string()),
    message: v.optional(v.string()),
    notify: v.optional(v.boolean()),
    tz: v.optional(v.string()),
    // Cancel this task's earlier waiting changes first (used by the step 8 picker).
    replacePending: v.optional(v.boolean()),
  },
  returns: v.id("taskCommands"),
  handler: async (ctx, args) => {
    await requireOwner(ctx);
    const device = await ctx.db.get(args.deviceId);
    if (!device || device.revokedAt) throw new ConvexError("Device not found");

    const name = clip(args.name, MAX_NAME, "Name");
    const schedule = clip(args.schedule, MAX_SCHEDULE, "Schedule");
    const message = clip(args.message, MAX_MESSAGE, "Message");
    const tz = clip(args.tz, 80, "Time zone");
    const typed = `${name ?? ""}\n${message ?? ""}`;
    if (typed.includes(MASK)) {
      throw new ConvexError(`This message has a hidden key in it. Saving it would replace the real one on your Lapis with ${MASK}. Change it in the Lapis app.`);
    }
    if (holdsSecret(typed)) {
      throw new ConvexError("This looks like it holds a key or password, and Lapis Sync doesn't store those. Take it out, or set the task up in the Lapis app.");
    }

    if (args.op === "create") {
      if (!name || !schedule || !message) throw new ConvexError("A new task needs a name, a schedule and a message");
    } else {
      if (!args.externalId) throw new ConvexError("Pick a task to change");
      const task = await ctx.db
        .query("scheduledTasks")
        .withIndex("by_device_external", (q) => q.eq("deviceId", args.deviceId).eq("externalId", args.externalId!))
        .unique();
      if (!task) throw new ConvexError("That task is no longer on the Lapis");
      if (args.op === "update" && !name && !schedule && !message && args.notify === undefined) {
        throw new ConvexError("Nothing to change");
      }
    }

    let pending = await ctx.db
      .query("taskCommands")
      .withIndex("by_device_status", (q) => q.eq("deviceId", args.deviceId).eq("status", "pending"))
      .take(MAX_PENDING + 1);
    if (args.replacePending && args.externalId) {
      const now = Date.now();
      for (const c of pending) {
        if (c.externalId === args.externalId) await ctx.db.patch(c._id, { status: "canceled", doneAt: now });
      }
      pending = pending.filter((c) => c.externalId !== args.externalId);
    }
    if (pending.length >= MAX_PENDING) throw new ConvexError("Too many changes waiting. Apply them on the Lapis first.");

    return await ctx.db.insert("taskCommands", {
      deviceId: args.deviceId,
      op: args.op,
      externalId: args.op === "create" ? undefined : args.externalId,
      name,
      schedule,
      message,
      notify: args.notify,
      tz,
      status: "pending",
      createdAt: Date.now(),
    });
  },
});

/** Cancels a change the Lapis hasn't applied yet. */
export const cancel = mutation({
  args: { commandId: v.id("taskCommands") },
  returns: v.null(),
  handler: async (ctx, { commandId }) => {
    await requireOwner(ctx);
    const cmd = await ctx.db.get(commandId);
    if (!cmd) throw new ConvexError("Change not found");
    if (cmd.status !== "pending") throw new ConvexError("That change already ran on the Lapis");
    await ctx.db.patch(commandId, { status: "canceled", doneAt: Date.now() });
    return null;
  },
});

// ---- Device side (called from http.ts with a device token) ----

export const pendingFor = internalQuery({
  args: { deviceId: v.id("devices") },
  handler: async (ctx, { deviceId }) => {
    const [rows, syncNotify] = await Promise.all([
      ctx.db
        .query("taskCommands")
        .withIndex("by_device_status", (q) => q.eq("deviceId", deviceId).eq("status", "pending"))
        .take(MAX_PENDING),
      loadSyncNotify(ctx),
    ]);
    const commands = rows.map((c) => ({
      id: c._id,
      op: c.op,
      externalId: c.externalId ?? null,
      name: c.name ?? null,
      schedule: c.schedule ?? null,
      message: c.message ?? null,
      notify: c.notify ?? null,
      tz: c.tz ?? null,
    }));
    return { commands, syncNotify };
  },
});

export const recordResults = internalMutation({
  args: {
    deviceId: v.id("devices"),
    results: v.array(v.object({ id: v.string(), ok: v.boolean(), error: v.optional(v.string()) })),
  },
  returns: v.object({ applied: v.number(), failed: v.number(), ignored: v.number() }),
  handler: async (ctx, { deviceId, results }) => {
    let applied = 0;
    let failed = 0;
    let ignored = 0;
    const now = Date.now();
    for (const r of results) {
      const id = ctx.db.normalizeId("taskCommands", r.id);
      const cmd = id ? await ctx.db.get(id) : null;
      // A device can only settle its own pending commands.
      if (!cmd || cmd.deviceId !== deviceId || cmd.status !== "pending") {
        ignored++;
        continue;
      }
      if (r.ok) {
        await ctx.db.patch(cmd._id, { status: "applied", doneAt: now, error: undefined });
        applied++;
      } else {
        await ctx.db.patch(cmd._id, { status: "failed", doneAt: now, error: (r.error ?? "Failed").slice(0, 500) });
        failed++;
      }
    }
    return { applied, failed, ignored };
  },
});
