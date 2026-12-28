// Optional end dates for AI agent tokens. The MCP component's tokens last until
// they're disconnected, so an end date is a scheduled disconnect.
import { ConvexError, v } from "convex/values";
import { api, components, internal } from "./_generated/api";
import { action, internalMutation, query } from "./_generated/server";
import { requireOwner } from "./lib/owner";

const DAY_MS = 24 * 60 * 60 * 1000;
const days = v.union(v.literal(30), v.literal(90), v.literal(365));

/** Creates a token and shows it once. Leave `days` out for one that lasts until it's disconnected. */
export const create = action({
  args: { name: v.string(), scopes: v.array(v.string()), days: v.optional(days) },
  returns: v.object({ apiKey: v.string() }),
  handler: async (ctx, { name, scopes, days }): Promise<{ apiKey: string }> => {
    const userId = await ctx.runQuery(internal.mcpTools.connectingUser, {});
    if (!userId) throw new ConvexError("Not signed in");
    const { id, apiKey } = await ctx.runAction(api.mcp.createApiKey, { name, scopes });
    if (days) {
      try {
        await ctx.runMutation(internal.agentTokens.setExpiry, { userId, connectionId: id, days });
      } catch (e) {
        // Never hand out a token that would outlive the date the owner picked.
        await ctx.runMutation(components.mcp.grants.revoke, { userId, grantId: id });
        throw e;
      }
    }
    return { apiKey };
  },
});

export const setExpiry = internalMutation({
  args: { userId: v.id("users"), connectionId: v.string(), days },
  returns: v.null(),
  handler: async (ctx, { userId, connectionId, days }) => {
    const expiresAt = Date.now() + days * DAY_MS;
    const id = await ctx.db.insert("agentTokenExpiry", { userId, connectionId, expiresAt });
    await ctx.scheduler.runAt(expiresAt, internal.agentTokens.expire, { id });
    return null;
  },
});

/** Runs once at the end date. Harmless if the owner already disconnected the token. */
export const expire = internalMutation({
  args: { id: v.id("agentTokenExpiry") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (!row) return null;
    await ctx.runMutation(components.mcp.grants.revoke, { userId: row.userId, grantId: row.connectionId });
    await ctx.db.delete(id);
    return null;
  },
});

/** End dates for the signed-in owner's tokens. One without a row never expires. */
export const expiries = query({
  args: {},
  returns: v.array(v.object({ connectionId: v.string(), expiresAt: v.number() })),
  handler: async (ctx) => {
    const { userId } = await requireOwner(ctx);
    const rows = await ctx.db
      .query("agentTokenExpiry")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(500);
    return rows.map(({ connectionId, expiresAt }) => ({ connectionId, expiresAt }));
  },
});
