// End-to-end check for the MCP server: OAuth, tokens, scopes and revocation.
// Usage: E2E_EMAIL=... E2E_PASSWORD=... node scripts/mcp-e2e.mjs, after scripts/e2e.mjs
// has created the account and sample data. Dev only.
import { ConvexHttpClient } from "convex/browser";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";

const envFile = Object.fromEntries(
  readFileSync(".env.local", "utf8")
    .split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/\s+#.*$/, "")]),
);
if (envFile.CONVEX_DEPLOYMENT?.startsWith("prod:")) throw new Error("dev only");
const SITE = envFile.VITE_CONVEX_SITE_URL;
const { E2E_EMAIL: email, E2E_PASSWORD: password } = process.env;
if (!email || !password) throw new Error("Set E2E_EMAIL and E2E_PASSWORD");

let failures = 0;
function check(name, cond, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`);
  if (!cond) failures++;
}
const client = new ConvexHttpClient(envFile.VITE_CONVEX_URL);
const anon = new ConvexHttpClient(envFile.VITE_CONVEX_URL);
const signIn = await client.mutation("auth:signInWithUsernamePassword", { username: email.toLowerCase(), password });
if (signIn.status !== "complete") throw new Error("Sign-in failed. Run scripts/e2e.mjs first.");
client.setAuth(signIn.tokens.accessToken);

async function rpc(token, method, params = {}) {
  const res = await fetch(`${SITE}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: res.status, auth: res.headers.get("WWW-Authenticate"), body: await res.json().catch(() => null) };
}
const call = (token, name, args = {}) => rpc(token, "tools/call", { name, arguments: args });
const data = (r) => r.body?.result?.structuredContent;
const refused = async (promise) => promise.then(() => false, () => true);

// Discovery at the origin root, where OAuth clients look.
const noToken = await rpc(null, "tools/list");
check("no token gets 401 with discovery link", noToken.status === 401 && noToken.auth?.includes("/.well-known/oauth-protected-resource"));
const meta = await fetch(`${SITE}/.well-known/oauth-authorization-server`).then((r) => r.json());
check("discovery requires PKCE S256", meta.code_challenge_methods_supported?.join() === "S256");
check("made-up token rejected", (await rpc("nope", "tools/list")).status === 401);
check("signed-out visitor can't create a token", await refused(anon.action("mcp:createApiKey", { name: "x" })));

// OAuth code flow, as Claude or Cursor runs it.
const redirect_uri = "http://localhost:9/callback";
const reg = await fetch(meta.registration_endpoint, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ client_name: "MCP e2e", redirect_uris: [redirect_uri], token_endpoint_auth_method: "none" }),
}).then((r) => r.json());
async function begin(scope) {
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL(meta.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code", client_id: reg.client_id, redirect_uri, state: "s1", resource: `${SITE}/mcp`, scope,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  }).toString();
  const res = await fetch(url, { redirect: "manual" });
  const consent = new URL(res.headers.get("Location"));
  return { verifier, consent, requestId: consent.searchParams.get("request") };
}
const exchange = (fields) =>
  fetch(meta.token_endpoint, { method: "POST", body: new URLSearchParams({ client_id: reg.client_id, resource: `${SITE}/mcp`, ...fields }) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
const codeOf = (r) => new URL(r.redirectUrl).searchParams.get("code");

const a = await begin("chats:read device:read");
check("agent is sent to /connect", a.consent.pathname === "/connect" && !!a.requestId);
check("signed-out visitor can't approve", await refused(anon.action("mcp:authorize", { requestId: a.requestId, approve: true })));
const code = codeOf(await client.action("mcp:authorize", { requestId: a.requestId, approve: true }));
const b = await begin("chats:read");
const codeB = codeOf(await client.action("mcp:authorize", { requestId: b.requestId, approve: true }));
check("wrong PKCE verifier rejected", (await exchange({ grant_type: "authorization_code", code: codeB, redirect_uri, code_verifier: "x".repeat(43) })).status === 400);
const tokens = (await exchange({ grant_type: "authorization_code", code, redirect_uri, code_verifier: a.verifier })).body;
check("code exchanged for access and refresh tokens", !!tokens.access_token && !!tokens.refresh_token);
const denied = await begin("chats:read");
const deny = await client.action("mcp:authorize", { requestId: denied.requestId, approve: false });
check("deny returns access_denied and no code", deny.redirectUrl.includes("access_denied") && !codeOf(deny));

// Every tool, read-only, against the sample data.
const t = tokens.access_token;
const tools = (await rpc(t, "tools/list")).body.result.tools;
check("six tools, all read-only", tools.length === 6 && tools.every((x) => x.annotations.readOnlyHint === true));
const chats = data(await call(t, "list_chats"))?.chats;
check("list_chats", chats?.length > 0, `${chats?.length}`);
const chat = data(await call(t, "read_chat", { chatId: chats?.[0]?.id ?? "", limit: 1 }));
check("read_chat pages one message", chat?.messages.length === 1);
check("search_messages", data(await call(t, "search_messages", { text: chat?.messages[0].text.split(/\s+/)[0] ?? "a" }))?.matches.length > 0);
const devices = await call(t, "list_devices");
check("list_devices without token fields", data(devices)?.devices.length > 0 && !/token|lps_/i.test(JSON.stringify(devices.body)));
check("search_files", Array.isArray(data(await call(t, "search_files", { path: "md" }))?.files));
check("list_scheduled_tasks", Array.isArray(data(await call(t, "list_scheduled_tasks"))?.tasks));
check("bad chat id is a tool error", (await call(t, "read_chat", { chatId: "nope" })).body.result.isError === true);
check("bad cursor is a tool error", (await call(t, "read_chat", { chatId: chats?.[0]?.id, cursor: "junk" })).body.result.isError === true);

// Scoped token.
const key = await client.action("mcp:createApiKey", { name: "e2e device only", scopes: ["device:read"] });
const seen = (await rpc(key.apiKey, "tools/list")).body.result.tools.map((x) => x.name);
check("device-only token hides chat tools", seen.length === 3 && !seen.includes("read_chat"), seen.join(","));
const crossed = await call(key.apiKey, "list_chats");
check("device-only token can't read chats", crossed.status === 403 || !data(crossed), `${crossed.status}`);

// Refresh, replay and disconnect.
const refresh = (await exchange({ grant_type: "refresh_token", refresh_token: tokens.refresh_token })).body;
check("refresh rotates the token", !!refresh.access_token && refresh.refresh_token !== tokens.refresh_token);
check("replayed refresh token rejected", (await exchange({ grant_type: "refresh_token", refresh_token: tokens.refresh_token })).status === 400);
check("replay cuts off the whole connection", (await rpc(refresh.access_token, "tools/list")).status === 401);
const list = await client.query("mcp:listConnections", {});
check("connection list never includes secrets", !JSON.stringify(list).includes(key.apiKey) && !/hash/i.test(JSON.stringify(list)));
await client.mutation("mcp:revokeConnection", { id: key.id });
check("disconnected token stops working", (await rpc(key.apiKey, "tools/list")).status === 401);

// Tokens with an end date. Nobody waits 30 days here, so the scheduled job is run early.
const mk = (days) => client.action("agentTokens:create", { name: `e2e ${days ?? "forever"}`, scopes: ["device:read"], days });
const [timed, forever] = [await mk(30), await mk()];
const idOf = async (name) => (await client.query("mcp:listConnections", {})).find((c) => c.name === name).id;
const ends = await client.query("agentTokens:expiries", {});
const timedId = await idOf("e2e 30");
const foreverId = await idOf("e2e forever");
const end = ends.find((e) => e.connectionId === timedId)?.expiresAt;
check("a 30-day token works and shows its end date", (await rpc(timed.apiKey, "tools/list")).status === 200 && Math.abs(end - Date.now() - 30 * 86_400_000) < 60_000);
check("a token has no end date unless one is picked", (await rpc(forever.apiKey, "tools/list")).status === 200 && !ends.some((e) => e.connectionId === foreverId));
check("signed-out visitors can't create a token or see end dates", (await refused(anon.action("agentTokens:create", { name: "x", scopes: ["device:read"] }))) && (await refused(anon.query("agentTokens:expiries", {}))));
const cli = (...args) => JSON.parse(execFileSync("npx", ["--no-install", "convex", "run", ...args], { encoding: "utf8" }) || "null");
const row = cli("--inline-query", `(await ctx.db.query("agentTokenExpiry").collect()).find((r) => r.connectionId === "${timedId}")._id`);
cli("agentTokens:expire", JSON.stringify({ id: row }));
check("the end date disconnects that token and no other", (await rpc(timed.apiKey, "tools/list")).status === 401 && (await rpc(forever.apiKey, "tools/list")).status === 200 && !(await client.query("agentTokens:expiries", {})).some((e) => e.connectionId === timedId));

for (const c of await client.query("mcp:listConnections", {})) {
  if (/e2e/i.test(c.name)) await client.mutation("mcp:revokeConnection", { id: c.id });
}
console.log(failures ? `\n${failures} failed` : "\nAll passed");
process.exit(failures ? 1 : 0);
