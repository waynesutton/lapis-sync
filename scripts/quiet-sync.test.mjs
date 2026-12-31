// Exercise the exact Heap queries, sync notification settings, HTTP route and device script.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { createServer } from "vite";

const prompt = readFileSync(new URL("../device/sync_prompt.md", import.meta.url), "utf8");
const devicePrompt = readFileSync(new URL("../device/device_prompt.md", import.meta.url), "utf8");
const queries = [...prompt.matchAll(/```sql\n([\s\S]+?)\n```/g)].map((match) => match[1]);
assert.equal(queries.length, 2);

const vite = await createServer({
  configFile: false,
  appType: "custom",
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
});
after(() => vite.close());
process.env.ALLOWED_EMAILS = "owner@example.org";
process.env.CONVEX_SITE_URL = "https://example.org";
const { default: router } = await vite.ssrLoadModule("/convex/http.ts");
const { authenticate } = await vite.ssrLoadModule("/convex/devices.ts");
const { getSettings, loadAlertSettings, loadSyncNotify, updateSettings } = await vite.ssrLoadModule("/convex/alerts.ts");
const { pendingFor } = await vite.ssrLoadModule("/convex/tasks.ts");
const { SYNC_MESSAGE, APPLY_MESSAGE } = await vite.ssrLoadModule("/src/lib/lapisChat.ts");

for (const [index, table] of ["sessions", "messages"].entries()) {
  test(`${table} skip internal jobs and keep ordinary chats and unrelated tasks`, (t) => {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    db.exec(`
      CREATE TABLE pi_visible_sessions(session_id TEXT, title TEXT, cwd TEXT, archived INTEGER, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE pi_visible_messages(id TEXT, session_id TEXT, seq INTEGER, role TEXT, text TEXT, created_at INTEGER);
    `);
    const session = db.prepare("INSERT INTO pi_visible_sessions VALUES (?, ?, '', 0, 1, 2)");
    const message = db.prepare("INSERT INTO pi_visible_messages VALUES (?, ?, 1, ?, ?, 2)");
    for (const [id, title, text] of [
      ["a", "Scheduled: Lapis Convex Sync"],
      ["b", "Scheduled: Lapis Sync inbox"],
      ["c", "Lapis Convex Sync (internal)"],
      ["d", null, "[[LAPIS_SYNC_INTERNAL]]\nRun the check"],
      ["e", "Scheduled: Morning brief"],
      ["f", null, "New chat"],
      ["g", "How to use Lapis Sync inbox", "Question about sync"],
    ]) {
      session.run(id, title);
      message.run(id, id, text ? "user" : "assistant", text ?? "Result");
    }
    const query = db.prepare(queries[index]);
    const ids = (after_ts, after_id) => query.all({ since: 0, after_ts, after_id }).map((row) => row.id);
    assert.deepEqual(ids(0, ""), ["e", "f", "g"]);
    assert.deepEqual(ids(2, "e"), ["f", "g"]);
  });
}

function alertFixture(initialRow = null) {
  let alertRow = initialRow ? { _id: "settings-1", ...initialRow } : null;
  const credential = randomUUID();
  const device = {
    _id: "dev-1",
    slug: "lapis-one",
    tokenHash: createHash("sha256").update(credential).digest("hex"),
    status: "ok",
  };
  const ctx = {
    auth: { getUserIdentity: async () => ({ subject: "owner|session" }) },
    db: {
      query: (table) => {
        if (table === "alertSettings") {
          return { first: async () => alertRow };
        }
        if (table === "taskCommands") {
          return { withIndex: () => ({ take: async () => [] }) };
        }
        if (table === "devices") {
          return {
            withIndex: (_, select) => ({
              unique: async () => (select({ eq: (key, value) => device[key] === value }) ? device : null),
            }),
          };
        }
        throw new Error(`Unexpected table: ${table}`);
      },
      patch: async (table, id, updates) => {
        if (table === "alertSettings") {
          assert.equal(id, alertRow._id);
          Object.assign(alertRow, updates);
          return;
        }
        if (table === "devices") {
          assert.equal(id, device._id);
          Object.assign(device, updates);
          return;
        }
        throw new Error(`Unexpected patch table: ${table}`);
      },
      insert: async (table, doc) => {
        assert.equal(table, "alertSettings");
        alertRow = { _id: "settings-1", ...doc };
        return alertRow._id;
      },
    },
    runQuery: (_, args) => (args.deviceId ? pendingFor._handler(ctx, args) : "owner@example.org"),
    runMutation: (_, args) => authenticate._handler(ctx, args),
  };
  const callPending = (token = credential) => {
    const [action] = router.lookup("/api/sync/tasks/pending", "GET");
    return action._handler(
      ctx,
      new Request("https://example.org/api/sync/tasks/pending", {
        method: "GET",
        headers: token ? { Authorization: "Bearer " + token } : {},
      }),
    );
  };
  return { ctx, callPending, getRow: () => alertRow };
}

test("sync notifications default to silent success and failure alerts on", async () => {
  const { ctx, callPending } = alertFixture();
  const settings = await loadAlertSettings(ctx);
  assert.equal(settings.enabled, true);
  assert.equal(settings.onSyncFail, true);
  assert.equal(settings.confirmSyncComplete, false);
  assert.deepEqual(await loadSyncNotify(ctx), { onFail: true, onComplete: false });

  const res = await callPending();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    commands: [],
    syncNotify: { onFail: true, onComplete: false },
  });
});

test("legacy alertSettings rows default confirmSyncComplete to false and settings updates persist", async () => {
  const { ctx, callPending, getRow } = alertFixture({
    enabled: true,
    staleDays: 5,
    onSyncFail: true,
    updatedAt: 100,
  });
  assert.equal((await getSettings._handler(ctx, {})).confirmSyncComplete, false);

  await updateSettings._handler(ctx, {
    enabled: true,
    staleDays: 5,
    onSyncFail: true,
    confirmSyncComplete: true,
  });
  assert.equal(getRow().confirmSyncComplete, true);
  assert.deepEqual((await (await callPending()).json()).syncNotify, { onFail: true, onComplete: true });

  await updateSettings._handler(ctx, {
    enabled: true,
    staleDays: 5,
    onSyncFail: false,
    confirmSyncComplete: false,
  });
  assert.deepEqual((await (await callPending()).json()).syncNotify, { onFail: false, onComplete: false });

  await updateSettings._handler(ctx, {
    enabled: false,
    staleDays: 5,
    onSyncFail: true,
    confirmSyncComplete: true,
  });
  assert.deepEqual((await (await callPending()).json()).syncNotify, { onFail: false, onComplete: true });
});

test("device tasks.py saves sync-notify.json, handles legacy servers, and keeps it after report", (t) => {
  const home = mkdtempSync(join(tmpdir(), "lapis-notify-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  execFileSync(
    "python3",
    [
      "-B",
      "-c",
      `
import json, os, sys
from pathlib import Path
from unittest.mock import Mock
os.environ["LAPIS_SYNC_HOME"] = sys.argv[1]
sys.path.insert(0, "device")
import tasks

# Older server omitting syncNotify defaults to silent success and notify on failure.
client = Mock()
client.get.side_effect = [{"commands": []}, {"prompts": []}]
assert tasks.do_pending(client) == 0
notify = json.loads((Path(sys.argv[1]) / "sync-notify.json").read_text())
assert notify == {"onFail": True, "onComplete": False}, notify

# Current server enabling Sync completed confirmation persists through do_report cleanup.
client.get.side_effect = [
    {"commands": [{"id": "c1", "op": "pause", "externalId": "t1"}], "syncNotify": {"onFail": True, "onComplete": True}},
    {"prompts": []},
]
assert tasks.do_pending(client) == 0
notify = json.loads((Path(sys.argv[1]) / "sync-notify.json").read_text())
assert notify == {"onFail": True, "onComplete": True, "finalReply": "Sync completed."}, notify
cmd_doc = json.loads((Path(sys.argv[1]) / "task-commands.json").read_text())
assert cmd_doc["syncNotify"] == {"onFail": True, "onComplete": True}

(Path(sys.argv[1]) / "task-results.json").write_text(json.dumps({"results": [{"id": "c1", "ok": True}]}))
client.post.return_value = {"applied": 1, "failed": 0, "ignored": 0}
assert tasks.do_report(client) == 0
assert not (Path(sys.argv[1]) / "task-commands.json").exists()
assert json.loads((Path(sys.argv[1]) / "sync-notify.json").read_text()) == {"onFail": True, "onComplete": True, "finalReply": "Sync completed."}
`,
      home,
    ],
  );
});

test("prompts report a quiet outcome and never contain reply text to copy", () => {
  assert.match(prompt, /scheduler_report_outcome\(\{ outcome: "no_change", summary:/);
  assert.match(prompt, /sync-notify\.json/);
  assert.match(prompt, /finalReply/);
  assert.match(devicePrompt, /scheduler_report_outcome\(\{ outcome: "no_change", summary:/);
  // The agent repeated reply wording it saw here, even inside "never say" rules.
  for (const text of [prompt, devicePrompt, SYNC_MESSAGE, APPLY_MESSAGE]) {
    assert.doesNotMatch(text, /Sync completed/i);
    assert.doesNotMatch(text, /[`"]ok[`"](?!:)/);
  }
});
