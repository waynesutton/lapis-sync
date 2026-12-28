// Read-only queries behind the MCP tools in convex/mcp.ts. All internal: the
// verified user comes from the MCP credential, never from a tool argument.
import { ConvexError, v, type Infer } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { vMcpUser } from "@convex-dev/mcp";
import { internalQuery, type QueryCtx } from "./_generated/server";
import { snippet } from "./chats";
import { ownerAccount } from "./lib/owner";
import { redactChat } from "./lib/redact";
import { lastOkRun } from "./runs";
import { storageReading } from "./schema";

const mcpUser = vMcpUser(v.id("users"));
const MAX_TEXT = 4000;

export const chatRow = v.object({
  id: v.string(),
  title: v.union(v.string(), v.null()),
  workspace: v.union(v.string(), v.null()),
  archived: v.boolean(),
  messageCount: v.number(),
  updatedAt: v.string(),
});
export const messageHit = v.object({
  chatId: v.string(),
  chatTitle: v.union(v.string(), v.null()),
  role: v.string(),
  sentAt: v.string(),
  snippet: v.string(),
});
export const chatPage = v.object({
  id: v.string(),
  title: v.union(v.string(), v.null()),
  messages: v.array(v.object({ role: v.string(), sentAt: v.string(), text: v.string(), truncated: v.boolean() })),
  nextCursor: v.union(v.string(), v.null()),
});
export const deviceRow = v.object({
  name: v.string(),
  slug: v.string(),
  revoked: v.boolean(),
  status: v.string(),
  lastError: v.union(v.string(), v.null()),
  lastCheckInAt: v.union(v.string(), v.null()),
  // Chats. Files and settings back up separately.
  lastBackupAt: v.union(v.string(), v.null()),
  lastFileBackupAt: v.union(v.string(), v.null()),
  lastSettingsBackupAt: v.union(v.string(), v.null()),
  storage: v.union(storageReading, v.null()),
});
export const fileRow = v.object({
  path: v.string(),
  kind: v.string(),
  sizeBytes: v.number(),
  backedUpAt: v.string(),
});
export const taskRow = v.object({
  name: v.string(),
  schedule: v.string(),
  timezone: v.union(v.string(), v.null()),
  enabled: v.boolean(),
});

const iso = (ts: number) => new Date(ts).toISOString();
const isoOrNull = (ts?: number) => (ts === undefined ? null : iso(ts));
// Chats stored before uploads were filtered can still hold keys, so filter on the way out too.
const cleanTitle = (title?: string) => (title === undefined ? null : redactChat(title));
const clamp = (n: number | undefined, fallback: number, max: number) =>
  Math.min(max, Math.max(1, Math.floor(n ?? fallback) || fallback));

/**
 * Same allowlist check as the website, on every call. Removing an email from
 * ALLOWED_EMAILS cuts off that person's agents too. The scope check repeats
 * the one in the MCP component so a tool wired to the wrong scope still fails.
 */
async function requireAgent(ctx: QueryCtx, user: Infer<typeof mcpUser>, scope: "chats:read" | "device:read") {
  if (!user.scopes.includes(scope)) throw new ConvexError("This connection doesn't include " + scope);
  await ownerAccount(ctx, user.userId);
  const end = await ctx.db
    .query("agentTokenExpiry")
    .withIndex("by_connection", (q) => q.eq("connectionId", user.connectionId))
    .unique();
  // The scheduled job disconnects it at this moment. This covers a job that runs late.
  if (end && end.expiresAt <= Date.now()) throw new ConvexError("This token has expired. Create a new one in Settings.");
}

/** Who a new connection acts for. Null when signed out or off the allowlist. */
export const connectingUser = internalQuery({
  args: {},
  returns: v.union(v.id("users"), v.null()),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    try {
      return (await ownerAccount(ctx, userId)).userId;
    } catch (e) {
      if (e instanceof ConvexError) return null;
      throw e;
    }
  },
});

export const listChats = internalQuery({
  args: { user: mcpUser, title: v.optional(v.string()), limit: v.optional(v.number()) },
  returns: v.array(chatRow),
  handler: async (ctx, { user, title, limit }) => {
    await requireAgent(ctx, user, "chats:read");
    const term = title?.trim().slice(0, 200);
    const n = clamp(limit, 20, 50);
    const rows = term
      ? await ctx.db.query("sessions").withSearchIndex("search_title", (q) => q.search("title", term)).take(n)
      : await ctx.db.query("sessions").withIndex("by_updated").order("desc").take(n);
    return rows.map((s) => ({
      id: s._id,
      title: cleanTitle(s.title),
      workspace: s.workspace ?? null,
      archived: s.archived,
      messageCount: s.messageCount,
      updatedAt: iso(s.sourceUpdatedAt),
    }));
  },
});

export const searchMessages = internalQuery({
  args: { user: mcpUser, text: v.string(), limit: v.optional(v.number()) },
  returns: v.array(messageHit),
  handler: async (ctx, { user, text, limit }) => {
    await requireAgent(ctx, user, "chats:read");
    const term = text.trim().slice(0, 200);
    if (!term) throw new ConvexError("Give some words to search for.");
    const hits = await ctx.db
      .query("messages")
      .withSearchIndex("search_text", (q) => q.search("text", term))
      .take(clamp(limit, 10, 30));
    const found = await Promise.all(hits.map(async (h) => ({ h, chat: await ctx.db.get(h.sessionId) })));
    // A deleted chat's messages are cleared just after it. Don't return them in between.
    return found.flatMap(({ h, chat }) =>
      chat
        ? {
            chatId: h.sessionId,
            chatTitle: cleanTitle(chat.title),
            role: h.role,
            sentAt: iso(h.sourceCreatedAt),
            snippet: snippet(redactChat(h.text), term),
          }
        : [],
    );
  },
});

export const readChat = internalQuery({
  args: { user: mcpUser, chatId: v.string(), cursor: v.optional(v.string()), limit: v.optional(v.number()) },
  returns: chatPage,
  handler: async (ctx, { user, chatId, cursor, limit }) => {
    await requireAgent(ctx, user, "chats:read");
    const id = ctx.db.normalizeId("sessions", chatId);
    const session = id && (await ctx.db.get(id));
    if (!session) throw new ConvexError("No chat with that id. Call list_chats or search_messages to find one.");
    const page = await ctx.db
      .query("messages")
      .withIndex("by_session_seq", (q) => q.eq("sessionId", session._id))
      .paginate({ numItems: clamp(limit, 20, 40), cursor: cursor ?? null });
    return {
      id: session._id,
      title: cleanTitle(session.title),
      messages: page.page.map((m) => ({
        role: m.role,
        sentAt: iso(m.sourceCreatedAt),
        // Read past the cut so a key that straddles it is still recognised.
        text: redactChat(m.text.slice(0, MAX_TEXT + 2000)).slice(0, MAX_TEXT),
        truncated: m.truncated === true || m.text.length > MAX_TEXT,
      })),
      nextCursor: page.isDone ? null : page.continueCursor,
    };
  },
});

export const listDevices = internalQuery({
  args: { user: mcpUser },
  returns: v.array(deviceRow),
  handler: async (ctx, { user }) => {
    await requireAgent(ctx, user, "device:read");
    const devices = await ctx.db.query("devices").order("desc").take(50);
    return await Promise.all(devices.map(async (d) => ({
      name: d.name,
      slug: d.slug,
      revoked: d.revokedAt !== undefined,
      status: d.status,
      lastError: d.lastError?.slice(0, 500) ?? null,
      lastCheckInAt: isoOrNull(d.lastSeenAt),
      lastBackupAt: isoOrNull(d.lastSyncAt),
      lastFileBackupAt: isoOrNull((await lastOkRun(ctx, d._id, "files"))?.finishedAt),
      lastSettingsBackupAt: isoOrNull((await lastOkRun(ctx, d._id, "settings"))?.finishedAt),
      storage: d.storage ?? null,
    })));
  },
});

export const searchFiles = internalQuery({
  args: { user: mcpUser, path: v.string(), limit: v.optional(v.number()) },
  returns: v.array(fileRow),
  handler: async (ctx, { user, path, limit }) => {
    await requireAgent(ctx, user, "device:read");
    const term = path.trim().slice(0, 200);
    if (!term) throw new ConvexError("Give part of a file name or path.");
    const rows = await ctx.db
      .query("files")
      .withSearchIndex("search_path", (q) => q.search("path", term))
      .take(clamp(limit, 20, 50));
    return rows.map((f) => ({ path: f.path, kind: f.kind, sizeBytes: f.size, backedUpAt: iso(f.capturedAt) }));
  },
});

export const listTasks = internalQuery({
  args: { user: mcpUser },
  returns: v.array(taskRow),
  handler: async (ctx, { user }) => {
    await requireAgent(ctx, user, "device:read");
    const rows = await ctx.db.query("scheduledTasks").take(100);
    return rows.map((t) => ({ name: t.name, schedule: t.schedule, timezone: t.tz ?? null, enabled: t.enabled }));
  },
});
