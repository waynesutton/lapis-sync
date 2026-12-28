// Dev end-to-end check for the backend and the device HTTP API.
// Usage: E2E_EMAIL=... E2E_PASSWORD=... node scripts/e2e.mjs
// E2E_EMAIL must be in the dev deployment's ALLOWED_EMAILS. Never run against prod.
import { ConvexHttpClient } from "convex/browser";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

const envFile = Object.fromEntries(
  readFileSync(".env.local", "utf8")
    .split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/\s+#.*$/, "")]),
);
const CLOUD = envFile.VITE_CONVEX_URL;
const SITE = envFile.VITE_CONVEX_SITE_URL;
const API = `${SITE}/api`;
const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;
const setupCode = process.env.E2E_SETUP_CODE;
if (!email || !password) throw new Error("Set E2E_EMAIL and E2E_PASSWORD");
if (!/\.convex\.cloud|127\.0\.0\.1/.test(CLOUD) || envFile.CONVEX_DEPLOYMENT?.startsWith("prod:")) throw new Error("dev only");

let failures = 0;
function check(name, cond, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`);
  if (!cond) failures++;
}

const client = new ConvexHttpClient(CLOUD);
const fn = (name) => name; // string function refs work with ConvexHttpClient

// 1. Non-allowlisted sign-up is rejected.
const denied = await client.mutation("access:signUp", { setupCode, username: "not-allowed@example.com", password });
check("non-allowlisted sign-up rejected", denied.status === "error" && denied.userError.error === "NOT_ALLOWED");

// 2. Raw sign-up without a ticket fails.
let rawFailed = false;
try {
  const r = await client.mutation("auth:signUpUnchecked", { username: "bypass@example.com", password });
  rawFailed = r.status !== "complete";
} catch {
  rawFailed = true;
}
check("direct raw sign-up blocked", rawFailed);

// 3. Allowlisted sign-up or sign-in.
let res = await client.mutation("access:signUp", { setupCode, username: email, password });
if (res.status !== "complete") {
  res = await client.mutation("auth:signInWithUsernamePassword", { username: email.toLowerCase(), password });
}
check("allowlisted sign-in", res.status === "complete", res.status !== "complete" ? JSON.stringify(res.userError) : "");
client.setAuth(res.tokens.accessToken);

// 4. Signed-out client gets nothing.
const anon = new ConvexHttpClient(CLOUD);
let anonBlocked = false;
try {
  await anon.query("dashboard:stats", {});
} catch {
  anonBlocked = true;
}
check("signed-out query blocked", anonBlocked);
check("me returns email", (await client.query("access:me", {}))?.email === email.toLowerCase());

// 5. Device + token.
const slug = `e2e-${Date.now().toString(36)}`;
const dev = await client.mutation(fn("devices:create"), { name: `E2E ${slug}`, slug, platform: "test" });
check("device created with one-time token", dev.token.startsWith("lps_") && dev.token.length > 40);
const listed = await client.query("devices:list", {});
check("token hash never sent to browser", !JSON.stringify(listed).includes("tokenHash"));

const auth = { Authorization: `Bearer ${dev.token}`, "Content-Type": "application/json" };
const post = (path, body, headers = auth) =>
  fetch(`${API}${path}`, { method: "POST", headers, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

check("health", (await fetch(`${API}/health`).then((r) => r.json())).ok === true);

// 6. Bad token.
const bad = await post("/sync/ingest", { schemaVersion: 1, batchId: "x", sessions: [], messages: [] }, { ...auth, Authorization: `Bearer ${randomUUID()}` });
check("bad token 401", bad.status === 401);

// 7. Chat ingest + idempotency.
const now = Date.now();
const batch = {
  schemaVersion: 1,
  batchId: `b-${slug}`,
  sessions: [{ id: "s1", title: "Unicode test ✓ café", cwd: "/home/u/projects/workspace-7", archived: 0, created_at: now - 5000, updated_at: now }],
  messages: [
    { id: "m1", session_id: "s1", seq: 1, role: "user", text: "hello zebra-quartz\nline 2 ✓", created_at: now - 4000 },
    { id: "m2", session_id: "s1", seq: 2, role: "assistant", text: "reply with emoji 🎉", created_at: now - 3000 },
  ],
};
const ing1 = await post("/sync/ingest", batch);
check("ingest ok", ing1.status === 200 && ing1.body.accepted.inserted === 2, JSON.stringify(ing1.body));
const ing2 = await post("/sync/ingest", batch);
check("duplicate batchId is a no-op", ing2.status === 200 && ing2.body.duplicate === true);
const ing3 = await post("/sync/ingest", { ...batch, batchId: `b2-${slug}` });
check("same messages new batchId: no duplicates", ing3.body.accepted.inserted === 0 && ing3.body.accepted.unchanged === 2);

const tooMany = await post("/sync/ingest", { schemaVersion: 1, batchId: "big", sessions: [], messages: Array.from({ length: 201 }, (_, i) => ({ session_id: "s1", seq: i, role: "user", text: "x", created_at: now })) });
check("over 200 messages rejected 422", tooMany.status === 422);
const huge = await fetch(`${API}/sync/ingest`, { method: "POST", headers: auth, body: "x".repeat(2 * 1024 * 1024 + 10) });
check("over 2 MB rejected 413", huge.status === 413);

// 8. Snapshots, connectors, tasks.
const snap = await post("/sync/snapshots", { batchId: `snap-${slug}`, snapshots: [{ kind: "settings", schemaVersion: 1, capturedAt: now, data: { model: "x", voice: { key: "[REDACTED]" } }, redactedFields: ["voice.key"] }] });
check("snapshot stored", snap.status === 200 && snap.body.accepted.stored === 1, JSON.stringify(snap.body));
const badKind = await post("/sync/snapshots", { batchId: "bk", snapshots: [{ kind: "secrets", capturedAt: now, data: {} }] });
check("bad snapshot kind 422", badKind.status === 422);
const conn = await post("/sync/connectors", { batchId: `c-${slug}`, connectors: [{ provider: "github", connected: true, accountLabel: "octo", services: ["repos"], status: "ok" }] });
check("connectors stored", conn.status === 200);
const tasks = await post("/sync/tasks", { batchId: `t-${slug}`, replaceAll: true, tasks: [{ externalId: "t1", name: "Sync", schedule: "*/30 * * * *", tz: "UTC", enabled: true, message: "[[LAPIS_SYNC_INTERNAL]]" }] });
check("tasks stored", tasks.status === 200);

// 9. Files: check, upload, commit, dedupe, traversal.
const bytes = Buffer.from(`file body ${slug}\n`);
const sha = createHash("sha256").update(bytes).digest("hex");
const run = await post("/sync/runs/start", { kind: "files" });
const up = await post("/sync/files/upload-url", { size: bytes.length });
const stored = await fetch(up.body.uploadUrl, { method: "POST", headers: { "Content-Type": "text/plain" }, body: bytes }).then((r) => r.json());
const commit = await post("/sync/files/commit", { batchId: `f-${slug}`, runId: run.body.runId, files: [{ path: "workspace-7/notes/readme.md", name: "readme.md", mime: "text/plain", size: bytes.length, sha256: sha, storageId: stored.storageId, kind: "workspace", workspace: "workspace-7", capturedAt: now }] });
check("file committed", commit.status === 200 && commit.body.accepted.stored === 1, JSON.stringify(commit.body));
const known = await post("/sync/files/check", { sha256s: [sha, "0".repeat(64)] });
check("sha check knows uploaded file", known.body.known.length === 1 && known.body.known[0] === sha);
const up2 = await post("/sync/files/upload-url", {});
const stored2 = await fetch(up2.body.uploadUrl, { method: "POST", body: bytes }).then((r) => r.json());
const trav = await post("/sync/files/commit", { batchId: `tr-${slug}`, files: [{ path: "../etc/passwd", sha256: sha, storageId: stored2.storageId, kind: "workspace", size: 1 }] });
check("path traversal rejected", trav.status === 422);
const abs = await post("/sync/files/commit", { batchId: `ab-${slug}`, files: [{ path: "/etc/passwd", sha256: sha, storageId: stored2.storageId, kind: "workspace", size: 1 }] });
check("absolute path rejected", abs.status === 422);
// Files run on their own timer, so they must not pass for a chat sync or hide a failed one.
const mine = async () => (await client.query("devices:list", {})).find((d) => d.slug === slug);
const chatSyncAt = (await mine()).lastSyncAt;
await post("/sync/runs/finish", { runId: run.body.runId, status: "ok", skipped: [{ path: "workspace-7/.env", reason: "secret" }] });

// 9a. The server filters what an older Lapis sends, and refuses keys typed on the site.
const typedKey = "sk-" + "a1B2".repeat(6);
const oldSnap = await post("/sync/snapshots", { batchId: `old-${slug}`, snapshots: [{ kind: "browser", schemaVersion: 1, capturedAt: now, data: { note: `use ${typedKey}`, wifi_password: "hunter22" }, redactedFields: [] }] });
await post("/sync/tasks", { batchId: `tk-${slug}`, replaceAll: false, tasks: [{ externalId: "t2", name: "Leaky", schedule: "daily", enabled: true, message: `log in, the password is hunter22, key ${typedKey}` }] });
const savedTasks = await client.query("tasks:list", { deviceId: dev.deviceId });
check("an older Lapis can't store a key in a task", savedTasks.tasks.length === 2 && savedTasks.tasks.some((t) => t.message.includes("[REDACTED]")) && !JSON.stringify(savedTasks).includes(typedKey) && !JSON.stringify(savedTasks).includes("hunter22"));
const refuses = (promise, words) => promise.then(() => false, (e) => String(e.data ?? e.message).includes(words));
check("a prompt with a key is refused", await refuses(client.mutation("prompts:send", { deviceId: dev.deviceId, text: `use ${typedKey}` }), "key or password"));
check("a task with a password is refused", await refuses(client.mutation("tasks:queue", { deviceId: dev.deviceId, op: "create", name: "x", schedule: "daily", message: "the password is hunter22" }), "key or password"));
check("a hidden key can't overwrite the real one", await refuses(client.mutation("tasks:queue", { deviceId: dev.deviceId, op: "update", externalId: "t2", message: "new words [REDACTED]" }), "hidden key"));
check("an ordinary prompt still goes through", !!(await client.mutation("prompts:send", { deviceId: dev.deviceId, text: "Reset my password reminder, then list 3 tokens" })));

// 10. Restore endpoints. The device token only uploads until the owner opens restores.
const reads = (d) => Promise.all([`files?device=${d}`, "file?id=x", `snapshots?device=${d}`, `chats?kind=messages&device=${d}`].map((p) => fetch(`${API}/sync/restore/${p}`, { headers: auth }).then((r) => r.status)));
check("a device token can't read the backup, only its own file list", JSON.stringify(await reads(slug)) === "[200,403,403,403]" && JSON.stringify(await reads("some-other-lapis")) === "[403,403,403,403]");
check("signed-out visitors can't open restores", await anon.mutation("devices:allowRestore", { deviceId: dev.deviceId, on: true }).then(() => false, () => true));
await client.mutation("devices:allowRestore", { deviceId: dev.deviceId, on: true });
const until = (await client.query("devices:list", {})).find((d) => d.slug === slug).restoreUntil;
check("restores open for an hour", until > Date.now() + 59 * 60_000 && until <= Date.now() + 60 * 60_000);
const snaps = await fetch(`${API}/sync/restore/snapshots`, { headers: auth }).then((r) => r.json());
check("an older Lapis can't store a key in settings", oldSnap.status === 200 && snaps.snapshots.browser.data.wifi_password === "[REDACTED]" && !JSON.stringify(snaps).includes(typedKey) && !JSON.stringify(snaps).includes("hunter22"));
const man = await fetch(`${API}/sync/restore/files?device=${slug}`, { headers: auth }).then((r) => r.json());
check("restore manifest lists file", man.files?.length === 1);
const dl = await fetch(`${API}/sync/restore/file?id=${man.files[0].id}`, { headers: auth });
const dlBytes = Buffer.from(await dl.arrayBuffer());
check("restore download matches sha", createHash("sha256").update(dlBytes).digest("hex") === sha);
const chats = await fetch(`${API}/sync/restore/chats?kind=messages&device=${slug}`, { headers: auth }).then((r) => r.json());
check("chat export returns messages", chats.items?.length === 2);
const state = await fetch(`${API}/sync/state`, { headers: auth }).then((r) => r.json());
check("state counts", state.counts?.sessions === 1 && state.counts?.messages === 2 && state.counts?.files === 1, JSON.stringify(state.counts));

// 11. UI queries see live data and search works.
const stats = await client.query("dashboard:stats", {});
check("dashboard counts", stats.sessions >= 1 && stats.files >= 1);
const hits = await client.query("chats:searchMessages", { search: "zebra-quartz" });
check("message search", hits.some((h) => h.snippet.includes("zebra-quartz")));

// 11a. Separate backup dates, errors and chat redaction.
check("file and settings backups have their own dates", stats.lastFilesAt > 0 && stats.lastSettingsAt > 0);
check("a file backup leaves the chat sync date alone", (await mine()).lastSyncAt === chatSyncAt);
const due = async () => (await post("/sync/backup/due", {})).body;
const setFiles = (on, every) => client.mutation("devices:setFileBackup", { deviceId: dev.deviceId, on, every });
check("a fresh file backup is not due again", (await due()).due === false);
await setFiles(false, "1w");
check("the off switch reaches the device", (await due()).off === true && (await mine()).filesEvery === "1w");
await setFiles(true, "1d");
check("the device's nightly check is recorded", (await due()).off === false && (await mine()).filesCheckedAt > 0);
const failing = await post("/sync/runs/start", { kind: "files" });
await post("/sync/runs/finish", { runId: failing.body.runId, status: "error", error: "upload failed" });
const secret = "sk-" + "a1B2".repeat(6);
const leaky = await post("/sync/ingest", { schemaVersion: 1, batchId: `leak-${slug}`, sessions: [], messages: [{ session_id: "s1", seq: 90, role: "user", text: `quokka key ${secret}`, created_at: now }] });
const leakyHits = await client.query("chats:searchMessages", { search: "quokka" });
check("keys in chats are redacted by the server", leaky.status === 200 && leakyHits.length === 1 && !JSON.stringify(leakyHits).includes(secret));
check("a good chat sync doesn't hide a failed file backup", (await mine()).status === "error");
const fixed = await post("/sync/runs/start", { kind: "files" });
await post("/sync/runs/finish", { runId: fixed.body.runId, status: "ok" });
check("the next good file backup clears it", (await mine()).status === "ok");

// 11aa. Files page: folder names, filters, previews and zips.
const addFile = async (path, mime, body, kind = "workspace") => {
  const data = Buffer.from(body);
  const u = await post("/sync/files/upload-url", {});
  const s = await fetch(u.body.uploadUrl, { method: "POST", headers: { "Content-Type": mime }, body: data }).then((r) => r.json());
  const first = path.split("/")[0];
  return await post("/sync/files/commit", { batchId: `${path}-${slug}`, files: [{ path, name: path.split("/").pop(), mime, size: data.length, sha256: createHash("sha256").update(data).digest("hex"), storageId: s.storageId, kind, workspace: first.startsWith("workspace-") ? first : null, capturedAt: now + 1000 }] });
};
await addFile("workspace-7/pic.png", "image/png", `png ${slug}`, "output");
await addFile("workspace-7/app.py", "text/x-python", `py ${slug}`);
await addFile("workspace-8/quartzite.md", "text/markdown", `md ${slug}`);
await addFile("lapis-sync/snapshots/scheduler.json", "application/json", `{"s":"${slug}"}`, "config");
const folders = await client.query("files:workspaces", { deviceId: dev.deviceId });
const seven = folders.find((f) => f.workspace === "workspace-7");
check("a folder carries its chat title and counts", seven?.title === "Unicode test ✓ café" && seven.files === 3 && seven.images === 1, JSON.stringify(seven));
check("folders without a chat still list", folders.find((f) => f.workspace === "workspace-8")?.title === null && folders.some((f) => f.workspace === "(none)"));
const paths = async (args) => (await client.query("files:list", { paginationOpts: { numItems: 50, cursor: null }, deviceId: dev.deviceId, ...args })).page.map((f) => f.path);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
check("one folder lists in path order", same(await paths({ workspace: "workspace-7" }), ["workspace-7/app.py", "workspace-7/notes/readme.md", "workspace-7/pic.png"]));
check("files outside a folder have their own view", same(await paths({ workspace: "(none)" }), ["lapis-sync/snapshots/scheduler.json"]));
check("type filters", same(await paths({ type: "image" }), ["workspace-7/pic.png"]) && same(await paths({ type: "document" }), ["workspace-8/quartzite.md"]) && (await paths({ type: "code" })).length === 3 && (await paths({ type: "other" })).length === 0 && (await paths({ type: "media" })).length === 0);
check("folder, type and source filters combine", same(await paths({ workspace: "workspace-7", type: "code" }), ["workspace-7/app.py", "workspace-7/notes/readme.md"]) && same(await paths({ workspace: "workspace-7", kind: "output" }), ["workspace-7/pic.png"]));
check("search stays inside the open folder", (await paths({ search: "quartzite" })).length === 1 && (await paths({ search: "quartzite", workspace: "workspace-7" })).length === 0);
const zipped = await client.query("files:zipPage", { deviceId: dev.deviceId, workspace: "workspace-7", cursor: null });
check("a folder zip gets every file and nothing else", zipped.isDone && zipped.files.length === 3 && (await client.query("files:zipPage", { deviceId: dev.deviceId, cursor: null })).files.length === 5);
const zipBody = await fetch(zipped.files[0].url, { headers: { Origin: "https://example.org" } });
check("the browser may read the stored bytes", (await zipBody.text()) === `py ${slug}` && !!zipBody.headers.get("access-control-allow-origin"));
check("signed-out visitors can't list or zip files", await Promise.all([anon.query("files:zipPage", { deviceId: dev.deviceId, cursor: null }), anon.query("files:workspaces", {})]).then(() => false, () => true));

// 11ab. restore.py brings back one folder and keeps local changes.
const home = mkdtempSync(join(tmpdir(), "lapis-restore-"));
const restore = (...args) => spawnSync("python3", ["device/restore.py", ...args], { encoding: "utf8", input: "", env: { ...process.env, LAPIS_SYNC_HOME: join(home, "lapis-sync"), CONVEX_HTTP_URL: API.replace("127.0.0.1", "localhost"), LAPIS_SYNC_TOKEN: dev.token } });
const one = restore("--files", "--workspace", "workspace-7", "--device", slug, "--target", home);
check("restore.py restores one folder", one.status === 0 && readFileSync(join(home, "workspace-7/app.py"), "utf8") === `py ${slug}` && !existsSync(join(home, "workspace-8")), one.stdout.slice(-120) + one.stderr.slice(-200));
writeFileSync(join(home, "workspace-7/app.py"), "my edit");
rmSync(join(home, "workspace-7/pic.png"));
const again = restore("--files", "--workspace", "workspace-7", "--device", slug, "--target", home);
check("restore.py fills gaps and keeps changed files", again.status === 0 && readFileSync(join(home, "workspace-7/app.py"), "utf8") === "my edit" && existsSync(join(home, "workspace-7/pic.png")), again.stdout.slice(-120));
check("restore.py reports an unknown folder", restore("--files", "--workspace", "workspace-nope", "--target", home).status === 1);
rmSync(home, { recursive: true });

// 11b. Oversized CJK message is truncated by bytes, not a 500.
const bigText = "中".repeat(500_000); // ~1.5 MB of UTF-8
const big = await post("/sync/ingest", { schemaVersion: 1, batchId: `big-${slug}`, sessions: [], messages: [{ session_id: "s1", seq: 99, role: "assistant", text: bigText, created_at: now }] });
check("oversized message truncated, not 500", big.status === 200 && big.body.accepted.inserted === 1, `${big.status}`);

// 11c. Deleting from the backup. The device keeps its copy and keeps offering it, so it must stay gone.
const lapis = mkdtempSync(join(tmpdir(), "lapis-delete-"));
const root = join(lapis, "workspace-7");
mkdirSync(root);
for (const [name, body] of [["keep.txt", "keep"], ["private.txt", "private"], ["twin.txt", "private"]]) writeFileSync(join(root, name), body);
const backup = () => spawnSync("python3", ["device/backup.py", "--files", "--yes", "--root", root], { encoding: "utf8", input: "", env: { ...process.env, LAPIS_SYNC_HOME: join(lapis, "lapis-sync"), CONVEX_HTTP_URL: API.replace("127.0.0.1", "localhost"), LAPIS_SYNC_TOKEN: dev.token } });
const seenFiles = async () => (await paths({ workspace: "workspace-7" })).filter((p) => p.endsWith(".txt"));
const b1 = backup();
check("backup.py uploads a folder", b1.status === 0 && (await seenFiles()).length === 3, b1.stdout.slice(-200) + b1.stderr.slice(-300));
const priv = (await client.query("files:list", { paginationOpts: { numItems: 50, cursor: null }, deviceId: dev.deviceId, workspace: "workspace-7" })).page.find((f) => f.name === "private.txt");
check("signed-out visitors can't delete", await Promise.all([anon.mutation("deletions:deleteFile", { fileId: priv._id })]).then(() => false, () => true) && (await seenFiles()).length === 3);
const privUrl = await client.query("files:downloadUrl", { fileId: priv._id });
await client.mutation("deletions:deleteFile", { fileId: priv._id });
await client.mutation("deletions:deleteFile", { fileId: priv._id });
check("deleting a file removes it and its bytes, and leaves its twin", same(await seenFiles(), ["workspace-7/keep.txt", "workspace-7/twin.txt"]) && (await fetch(privUrl)).status === 404);
writeFileSync(join(root, "private.txt"), "private, edited later");
const b2 = backup();
check("the next backup leaves a deleted file out, even once edited", b2.status === 0 && (await seenFiles()).length === 2 && b2.stdout.includes("uploading 0"), b2.stdout.slice(-200) + b2.stderr.slice(-300));
const old = await addFile("workspace-7/private.txt", "text/plain", `old script ${slug}`);
check("older device scripts can't bring it back", old.status === 200 && old.body.accepted.stored === 0 && old.body.accepted.deleted === 1 && (await seenFiles()).length === 2);
const gone = async () => (await client.query("deletions:list", { paginationOpts: { numItems: 100, cursor: null } })).page.filter((d) => d.deviceId === dev.deviceId);
await client.mutation("deletions:allow", { deletionId: (await gone())[0]._id });
backup();
check("allowing a file lets the next backup save it", (await seenFiles()).length === 3 && (await gone()).length === 0);
rmSync(lapis, { recursive: true });

// Over 4 MB of messages, so the clean-up needs more than one batch.
for (let i = 0; i < 6; i++) await post("/sync/ingest", { schemaVersion: 1, batchId: `bulk${i}-${slug}`, sessions: [], messages: [{ session_id: "s1", seq: 200 + i, role: "user", text: bigText, created_at: now }] });
const chat = (await client.query("chats:list", { paginationOpts: { numItems: 50, cursor: null }, deviceId: dev.deviceId })).page[0];
await client.mutation("deletions:deleteChat", { sessionId: chat._id });
const mineHits = async () => (await client.query("chats:searchMessages", { search: "zebra-quartz", deviceId: dev.deviceId })).length;
const left = async () => (await fetch(`${API}/sync/restore/chats?kind=messages&device=${slug}`, { headers: auth }).then((r) => r.json())).items.length;
check("a deleted chat leaves search at once", (await mineHits()) === 0);
for (let i = 0; i < 40 && (await left()); i++) await new Promise((r) => setTimeout(r, 250));
check("all of its messages are cleared", (await left()) === 0);
const later = await post("/sync/ingest", { ...batch, batchId: `later-${slug}`, messages: [...batch.messages, { id: "m3", session_id: "s1", seq: 300, role: "user", text: "new message", created_at: now + 5000 }] });
check("new messages don't bring the chat back", later.status === 200 && later.body.accepted.inserted === 0 && later.body.accepted.sessions === 0 && later.body.cursor >= now + 5000 && (await left()) === 0, JSON.stringify(later.body));
check("its files stay", (await seenFiles()).length === 3);
const [row] = await gone();
check("the deleted list doesn't keep the chat's title", row.kind === "chat" && !JSON.stringify(row).includes("Unicode"));
await client.mutation("deletions:allow", { deletionId: row._id });
const back = await post("/sync/ingest", { ...batch, batchId: `back-${slug}`, messages: [{ id: "m4", session_id: "s1", seq: 301, role: "user", text: "after allowing", created_at: now + 6000 }] });
check("allowing a chat saves its new messages", back.body.accepted.inserted === 1 && (await left()) === 1);

// 11d. Closing restores takes effect at once, and rotating the token closes them too.
await client.mutation("devices:allowRestore", { deviceId: dev.deviceId, on: false });
check("closing restores blocks reads again", JSON.stringify(await reads(slug)) === "[200,403,403,403]");
const shut = mkdtempSync(join(tmpdir(), "lapis-shut-"));
const refused = spawnSync("python3", ["device/restore.py", "--chats"], { encoding: "utf8", input: "", env: { ...process.env, LAPIS_SYNC_HOME: shut, CONVEX_HTTP_URL: API.replace("127.0.0.1", "localhost"), LAPIS_SYNC_TOKEN: dev.token } });
check("restore.py says how to open them", refused.status === 1 && refused.stderr.includes("choose Allow restore"), refused.stderr.slice(-200));
rmSync(shut, { recursive: true });
await client.mutation("devices:allowRestore", { deviceId: dev.deviceId, on: true });
auth.Authorization = `Bearer ${(await client.mutation("devices:rotateToken", { deviceId: dev.deviceId })).token}`;
check("a new token starts with restores closed", JSON.stringify(await reads(slug)) === "[200,403,403,403]");

// 12. Revoke blocks sync.
await client.mutation("devices:revoke", { deviceId: dev.deviceId });
const afterRevoke = await fetch(`${API}/sync/state`, { headers: auth });
check("revoked token 401", afterRevoke.status === 401);

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
console.log(`Test device slug: ${slug} (revoked; delete its data from the dashboard if you want it gone)`);
process.exit(failures ? 1 : 0);
