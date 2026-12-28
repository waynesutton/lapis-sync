import { ConvexError, v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { redactChat } from "./lib/redact";
import { requireOwner } from "./lib/owner";

// A week with more chats than this shows the newest ones and says so.
const MAX_CHATS = 200;
// How many chats get their opening message read, for the page and the prompt.
const MAX_OPENERS = 60;
const MAX_PROMPT = 9_500;
const WEEK_KEY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_MS = 8 * 24 * 60 * 60 * 1000;

function checkRange(start: number, end: number) {
  if (!(end > start) || end - start > MAX_RANGE_MS) throw new ConvexError("That isn't one week");
}

/**
 * Chats the Lapis worked on between `start` and `end`, newest first. The
 * browser sends the week's bounds so "this week" follows its own time zone.
 */
export const week = query({
  args: { start: v.number(), end: v.number(), deviceId: v.optional(v.id("devices")) },
  handler: async (ctx, { start, end, deviceId }) => {
    await requireOwner(ctx);
    checkRange(start, end);
    const rows = deviceId
      ? await ctx.db
          .query("sessions")
          .withIndex("by_device_updated", (q) => q.eq("deviceId", deviceId).gte("sourceUpdatedAt", start).lt("sourceUpdatedAt", end))
          .order("desc")
          .take(MAX_CHATS + 1)
      : await ctx.db
          .query("sessions")
          .withIndex("by_updated", (q) => q.gte("sourceUpdatedAt", start).lt("sourceUpdatedAt", end))
          .order("desc")
          .take(MAX_CHATS + 1);
    const chats = rows.slice(0, MAX_CHATS);
    const openers = await openingMessages(ctx, chats.slice(0, MAX_OPENERS));
    return {
      capped: rows.length > MAX_CHATS,
      chats: chats.map((s) => ({
        _id: s._id,
        title: s.title ?? null,
        workspace: s.workspace ?? null,
        archived: s.archived,
        messageCount: s.messageCount,
        startedAt: s.sourceCreatedAt,
        updatedAt: s.sourceUpdatedAt,
        // True when the chat began before this week and carried on into it.
        carriedOver: s.sourceCreatedAt < start,
        opener: openers.get(s._id) ?? null,
      })),
    };
  },
});

async function openingMessages(ctx: QueryCtx, chats: Doc<"sessions">[]) {
  const out = new Map<string, string>();
  for (const s of chats) {
    const first = await ctx.db
      .query("messages")
      .withIndex("by_session_seq", (q) => q.eq("sessionId", s._id))
      .take(3);
    const m = first.find((x) => x.role === "user") ?? first[0];
    if (m) out.set(s._id, m.text.replace(/\s+/g, " ").trim().slice(0, 240));
  }
  return out;
}

/** The latest summary request for a week: waiting, written or failed. */
export const summary = query({
  args: { deviceId: v.id("devices"), weekKey: v.string() },
  handler: async (ctx, { deviceId, weekKey }) => {
    await requireOwner(ctx);
    const rows = await ctx.db
      .query("devicePrompts")
      .withIndex("by_device_week", (q) => q.eq("deviceId", deviceId).eq("weekKey", weekKey))
      .order("desc")
      .take(5);
    const p = rows.find((r) => r.status !== "canceled") ?? null;
    return p && { _id: p._id, status: p.status, reply: p.reply ?? null, createdAt: p.createdAt, doneAt: p.doneAt ?? null };
  },
});

/**
 * Asks the Lapis to write the week's summary. It goes through the same queue
 * as Send to Lapis, so the Lapis agent writes it with its own model and no
 * AI key lives in this deployment.
 */
export const request = mutation({
  args: { deviceId: v.id("devices"), weekKey: v.string(), start: v.number(), end: v.number(), label: v.string() },
  returns: v.id("devicePrompts"),
  handler: async (ctx, { deviceId, weekKey, start, end, label }) => {
    await requireOwner(ctx);
    checkRange(start, end);
    if (!WEEK_KEY.test(weekKey)) throw new ConvexError("Bad week");
    const device = await ctx.db.get(deviceId);
    if (!device || device.revokedAt) throw new ConvexError("Device not found");

    const chats = await ctx.db
      .query("sessions")
      .withIndex("by_device_updated", (q) => q.eq("deviceId", deviceId).gte("sourceUpdatedAt", start).lt("sourceUpdatedAt", end))
      .order("desc")
      .take(MAX_OPENERS);
    if (chats.length === 0) throw new ConvexError("No chats were backed up for that week");
    const openers = await openingMessages(ctx, chats);

    // Only one request per week waits at a time.
    const earlier = await ctx.db
      .query("devicePrompts")
      .withIndex("by_device_week", (q) => q.eq("deviceId", deviceId).eq("weekKey", weekKey))
      .take(20);
    const now = Date.now();
    for (const p of earlier) if (p.status === "pending") await ctx.db.patch(p._id, { status: "canceled", doneAt: now });

    const head = [
      `Write my weekly summary for ${label.slice(0, 80)}.`,
      "",
      "Below are the chats I had with you that week: each title, then how the chat opened. Use your own chat history for the detail if you can read it. If you can't, work from this list and say so in one line at the end.",
      "",
      "Write it in Markdown with these sections, in this order:",
      "## This week in short (3 to 5 sentences)",
      "## What I worked on (one bullet per topic, grouping related chats)",
      "## Decisions I made",
      "## Open to-dos and loose ends",
      "",
      "Use only what the chats say. Don't invent decisions or to-dos. If a section has nothing, write \"Nothing this week\". Keep it under 500 words.",
      "",
      "Chats:",
    ].join("\n");
    let text = head;
    let left = 0;
    for (const [i, s] of chats.entries()) {
      const line = `\n- ${(s.title ?? "Untitled chat").slice(0, 120)} (${s.messageCount} messages): ${(openers.get(s._id) ?? "").slice(0, 160)}`;
      if (text.length + line.length > MAX_PROMPT) {
        left = chats.length - i;
        break;
      }
      text += line;
    }
    if (left > 0) text += `\n- and ${left} more chats that didn't fit here.`;

    // Built from saved chats, and older ones may predate a filter rule.
    return await ctx.db.insert("devicePrompts", { deviceId, text: redactChat(text), status: "pending", createdAt: now, weekKey });
  },
});
