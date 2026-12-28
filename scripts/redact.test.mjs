// The Lapis (Python) and the server (TypeScript) must hide exactly the same text.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, chmodSync, statSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createServer } from "vite";

const vite = await createServer({ configFile: false, appType: "custom", server: { middlewareMode: true, hmr: false, ws: false, watch: null } });
after(() => vite.close());
const { redactSecrets, redactChat, redactJson, holdsSecret } = await vite.ssrLoadModule("/convex/lib/redact.ts");
const python = (code, input = "", env = {}) =>
  execFileSync("python3", ["-B", "-c", `import sys, json; sys.path.insert(0, "device")\n${code}`], { input, env: { ...process.env, ...env }, encoding: "utf8" });

// Built at run time so nothing that looks like a key is stored in the repo.
const fill = (n) => "a1B2".repeat(n).slice(0, n);
const secrets = {
  provider: "sk-" + fill(24),
  device: "lps_" + fill(32),
  github: "ghp" + "_" + fill(36),
  aws: "AKIA" + "A1B2".repeat(4),
};
const hidden = [
  ...Object.values(secrets).map((s) => `here it is ${s} ok`),
  `Authorization: Bearer ${fill(20)}`,
  `const apiKey = "${fill(12)}";`,
  `{"client_secret": "${fill(12)}"}`,
  `https://example.org/?access_token=${fill(12)}&page=2`,
  `  export MY_API_KEY=${fill(12)}`,
  `note\nDB_PASSWORD: ${fill(12)}\nend`,
  `-----BEGIN ${"PRIVATE"} KEY-----\n${fill(40)}`,
  // One of each provider format, bare in a sentence. Split so no line looks like a key to a scanner.
  ...[
    "ASIA" + "A1B2".repeat(4),
    "sk" + "_live_" + fill(24),
    "rk" + "_live_" + fill(24),
    "wh" + "sec_" + fill(32),
    "sk" + "_" + "a1b2".repeat(12),
    "re" + "_" + fill(8) + "_" + fill(24),
    "xo" + "xb-" + "1234567890-" + fill(24),
    "https://hooks.slack" + ".com/services/T0A1B2/B0A1B2/" + fill(24),
    "https://discord" + ".com/api/webhooks/123456789012345678/" + fill(60),
    "AI" + "za" + fill(35),
    "GOC" + "SPX-" + fill(28),
    "ya" + "29." + fill(60),
    "nt" + "n_" + fill(46),
    "secret" + "_" + fill(43),
    "gl" + "pat-" + fill(20),
    "np" + "m_" + fill(36),
    "h" + "f_" + fill(34),
    "S" + "G." + fill(22) + "." + fill(43),
    "1234567890" + ":AA" + fill(33),
    "prod:happy-animal-123" + "|" + fill(60),
    "mcp" + "_sk_" + fill(40),
    "ey" + "J" + fill(30) + ".ey" + "J" + fill(50) + "." + fill(43),
  ].map((s) => `use ${s} for it`),
  `postgres://app:${fill(16)}@db.example.org/app`,
  `Authorization: Basic ${fill(32)}`,
  `SESSION_COOKIE=${fill(32)}`,
  `export CONVEX_DEPLOY_KEY='prod:x|${fill(40)}'`,
];
// Hidden in chats only. In a file these guesses could break the restored copy.
const spoken = [
  `the wifi password is ${fill(8)}`,
  `ok my password: ${fill(8)} thanks`,
  `change the passcode to "${fill(6)}"`,
  `my api key is ${fill(12)}`,
  `here: ${fill(40)}`,
];
const kept = [
  "How many tokens does this use?",
  "type A = { token: string; password: string }",
  "apiKey: process.env.API_KEY",
  'token = "$TOKEN"',
  "Reset my password, please. 12345678",
  'secret: "[REDACTED]"',
  "ELEVENLABS_API_KEY=your_key_here",
  "SSH_KEY=~/.ssh/id_ed25519",
  "TOKEN=$(cat token.txt)",
  "NEXT_PUBLIC_SITE_KEY=abcdefgh",
  'url = f"postgres://{user}:{password}@{host}/db"',
  "git@github.com:owner/repo.git",
  "commit 8bc8367f0d5c1e2a9b7c6d5e4f3a2b1c0d9e8f7a",
  "workspace-429201fe38e74b29932bcf42d654b65d and k57a1b2c3d4e5f6g7h8j9k0m1n2p3q4r",
  "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdEFG/edit",
  "The password is required. Pin the tab. My password is 12 characters long.",
  "Lapis-One-Setup-Guide-2026-12-27-v2",
];
// No digit in the value, so only the ALL_CAPS name gives it away.
test("an env line is hidden even when its value is only letters", () => {
  assert.equal(redactSecrets("a\nDB_PASSWORD=" + "abcdefgh".repeat(2) + "\nb"), "a\nDB_PASSWORD=[REDACTED]\nb");
});

test("secrets are hidden and ordinary text is untouched", () => {
  for (const text of hidden) {
    const out = redactSecrets(text);
    assert.match(out, /\[REDACTED\]/);
    assert.doesNotMatch(out, /a1B2/);
    assert.equal(redactSecrets(out), out);
  }
  for (const text of kept) {
    assert.equal(redactSecrets(text), text);
    assert.equal(redactChat(text), text);
    assert.equal(holdsSecret(text), false);
  }
});

test("chats hide spoken passwords and random strings, files keep them", () => {
  for (const text of spoken) {
    assert.doesNotMatch(redactChat(text), /a1B2/);
    assert.equal(redactChat(redactChat(text)), redactChat(text));
    assert.equal(redactSecrets(text), text);
  }
  // A long ID alone must not stop the owner sending a prompt.
  assert.deepEqual(spoken.map(holdsSecret), [true, true, true, true, false]);
});

test("a snapshot from an older Lapis is filtered by key name and by value", () => {
  const fields = [];
  const out = redactJson({ a: { apiKey: fill(12), on: true }, list: [`note ${secrets.provider}`], token: "", tokens: 5, agent: { model: "x", session_id: "s1" } }, fields);
  assert.deepEqual(out, { a: { apiKey: "[REDACTED]", on: true }, list: ["note [REDACTED]"], token: "", tokens: 5, agent: { model: "x", session_id: "[REDACTED]" } });
  assert.deepEqual(fields, ["a.apiKey", "list[0]", "agent.session_id"]);
});

test("Python and TypeScript agree", () => {
  const all = [...hidden, ...kept, ...spoken, hidden.join("\n"), kept.join("\n") + hidden.join(" "), [...spoken, ...kept].join("\n")];
  const [files, chats] = JSON.parse(python("import lapis_common as l; t = json.load(sys.stdin); print(json.dumps([[l.redact_text(x) for x in t], [l.redact_text(x, chat=True) for x in t]]))", JSON.stringify(all)));
  assert.deepEqual(files, all.map((t) => redactSecrets(t)));
  assert.deepEqual(chats, all.map((t) => redactChat(t)));
});

test("dense text stays fast", () => {
  for (const piece of ["aB3_", "aB3x", "eyJaaaaaaaaaaa-", "://a:", "A_KEY", "password "]) {
    const dense = piece.repeat(400_000 / piece.length);
    let start = performance.now();
    redactChat(dense);
    assert.ok(performance.now() - start < 3000, piece);
    start = performance.now();
    python("import lapis_common as l; l.redact_text(sys.stdin.read(), chat=True)", dense);
    assert.ok(performance.now() - start < 5000, piece);
  }
});

test("push.py filters chat titles and text before upload", () => {
  const doc = { sessions: [{ id: "s", title: secrets.github, created_at: 1, updated_at: 1 }], messages: [{ session_id: "s", seq: 0, role: "user", text: secrets.provider, created_at: 1 }] };
  const out = python('import push; print(json.dumps(push.normalize(json.load(sys.stdin), "t")))', JSON.stringify(doc));
  assert.doesNotMatch(out, /a1B2/);
});

test("the sync folder closes to other accounts and keeps its group", (t) => {
  const home = mkdtempSync(join(tmpdir(), "lapis-perm-"));
  t.after(() => rmSync(home, { recursive: true }));
  mkdirSync(join(home, "outbox"));
  chmodSync(home, 0o775);
  python('import lapis_common as l; l.write_json(l.sync_home() / "task-commands.json", {}); l.Client()', "", {
    LAPIS_SYNC_HOME: home, CONVEX_HTTP_URL: "https://example.org", LAPIS_SYNC_TOKEN: "unused",
  });
  assert.equal(statSync(home).mode & 0o777, 0o770);
  assert.equal(statSync(join(home, "task-commands.json")).mode & 0o007, 0);
});

// Builds a small project folder and returns what backup.py would do with each file.
function scan(files, extra = "") {
  const home = mkdtempSync(join(tmpdir(), "lapis-scan-"));
  after(() => rmSync(home, { recursive: true, force: true }));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(home, path, ".."), { recursive: true });
    writeFileSync(join(home, path), body);
  }
  const out = python(
    `import io, zipfile, pathlib, backup as b
home = pathlib.Path(json.loads(sys.stdin.read()))
def make_zip(path, entries):
    with zipfile.ZipFile(home / path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, text in entries.items(): z.writestr(name, text)
roots = [home / "workspace-1"]
${extra}
inc, sk = b.scan(roots, 10 * 1024 * 1024, None)
print(json.dumps({"inc": {f["path"].split("/", 1)[1]: f["unchecked"] for f in inc}, "sk": {s["path"].split("/", 1)[-1]: s["reason"] for s in sk}}))`,
    JSON.stringify(home),
    { LAPIS_SYNC_HOME: join(home, "lapis-sync") },
  );
  return JSON.parse(out);
}

test("credential files are skipped and code with similar names is kept", () => {
  const { inc, sk } = scan(Object.fromEntries(
    ["passwords.txt", "auth.json", ".envrc", "vault.kdbx", "api-keys.md", ".aws/config", "lapis-memory/MEMORY.md", "passwords.py", "auth.ts", "keys.json", "notes.md"].map((n) => ["workspace-1/" + n, "x"]),
  ));
  assert.deepEqual(Object.keys(inc).sort(), ["auth.ts", "keys.json", "notes.md", "passwords.py"]);
  assert.equal(Object.keys(sk).length, 7);
});

test("zips and binaries that hold a key are left out, and sealed files are flagged", () => {
  const { inc, sk } = scan(
    { "workspace-1/app.db": Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(secrets.github)]), "workspace-1/lib.so": Buffer.from(`\0-----BEGIN ${"PRIVATE"} KEY-----\0`), "workspace-1/scan.pdf": Buffer.from([0x25, 0x50, 0, 0xff]), "workspace-1/broken.zip": Buffer.from([0x50, 0x4b, 3, 4, 0, 0]) },
    `make_zip("workspace-1/good.zip", {"src/app.py": "print(1)", "docs/secrets-guide.md": "how to"})
make_zip("workspace-1/env.zip", {"app/.env": "A=1"})
make_zip("workspace-1/key.zip", {"config.txt": ${JSON.stringify(secrets.provider)}})
make_zip("workspace-1/nested.zip", {"inner.zip": "x"})`,
  );
  assert.deepEqual(Object.keys(sk).sort(), ["app.db", "env.zip", "key.zip"]);
  assert.ok(!JSON.stringify(sk).includes(secrets.provider));
  assert.equal(inc["good.zip"], null);
  assert.equal(inc["lib.so"], null);
  for (const name of ["scan.pdf", "broken.zip", "nested.zip"]) assert.ok(inc[name], name);
});

test("the memory folder can't be backed up by naming it as a root", () => {
  const { inc, sk } = scan({ "lapis-memory/topics/a.md": "x" }, `roots = [home / "lapis-memory", home / "lapis-memory" / "topics"]`);
  assert.deepEqual(inc, {});
  assert.equal(Object.values(sk).every((r) => r.includes("memory")), true);
});

test("the Voice app folder is never read, as a root or for the settings snapshot", () => {
  const files = { "lapis-face/look.json": "{}", "lapis-face/drafts/a.md": "x", "workspace-1/lapis-voice-recovery/a.md": "x", "workspace-1/openai.json.bak": "x", "workspace-1/setup-code": "x", "workspace-1/ok.md": "x" };
  const { inc, sk } = scan(files, `roots = [home / "workspace-1", home / "lapis-face", home / "lapis-face" / "drafts"]`);
  assert.deepEqual(Object.keys(inc), ["ok.md"]);
  // Both folders passed as roots land on the "" key.
  assert.deepEqual(Object.keys(sk).sort(), ["", "lapis-voice-recovery/", "openai.json.bak", "setup-code"]);

  const cfg = mkdtempSync(join(tmpdir(), "lapis-voice-"));
  after(() => rmSync(cfg, { recursive: true, force: true }));
  mkdirSync(join(cfg, "lapis-face"));
  writeFileSync(join(cfg, "lapis-face", "look.json"), JSON.stringify({ mood: "private-marker" }));
  const out = python("import backup as b\nprint(json.dumps(b.collect_snapshots(), default=str))", "", { LAPIS_CONFIG_DIR: cfg, LAPIS_SYNC_HOME: join(cfg, "lapis-sync") });
  assert.ok(!out.includes("private-marker"));
  assert.ok(!out.includes('"face"'));
});
