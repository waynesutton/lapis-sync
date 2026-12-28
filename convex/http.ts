// Device sync API at https://<deployment>.convex.site/api/..., the MCP server
// at /mcp, and the static site everywhere else.
import { httpRouter } from "convex/server";
import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { env, httpAction, type ActionCtx } from "./_generated/server";
import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./lib/crypto";
import { redactChat, redactJson, redactSecrets } from "./lib/redact";
import { mcp } from "./mcp";

const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_MESSAGES = 200;
const MAX_SNAPSHOT_BYTES = 512 * 1024;
const MAX_FILES_PER_COMMIT = 100;
// Default per-file cap. Raise with the MAX_FILE_BYTES env var if you need to.
const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;

const SNAPSHOT_KINDS = new Set(["settings", "system", "scheduler", "connectors", "browser", "inventory"]);
const PROVIDERS = new Set(["google", "github", "notion"]);
const FILE_KINDS = new Set(["workspace", "artifact", "output", "config", "export"]);
const RUN_KINDS = new Set(["chats", "settings", "files", "connectors", "tasks", "full"]);

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      // The device limit resets each minute. Without this the scripts give up after a few seconds.
      ...(status === 429 ? { "Retry-After": "60" } : {}),
    },
  });
}

function maxFileBytes() {
  const n = Number(env.MAX_FILE_BYTES);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_FILE_BYTES;
}

type Device = { deviceId: Id<"devices">; slug: string; canRestore: boolean };

async function deviceTokenHash(req: Request) {
  const header = req.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/.exec(header);
  if (!match) throw new HttpError(401, "Missing bearer token");
  return sha256Hex(match[1]);
}

async function authDevice(ctx: ActionCtx, req: Request): Promise<Device> {
  const tokenHash = await deviceTokenHash(req);
  const res = await ctx.runMutation(internal.devices.authenticate, { tokenHash });
  if (!res.ok) throw new HttpError(res.status, res.error);
  return { deviceId: res.deviceId, slug: res.slug, canRestore: res.canRestore };
}

/** A device token uploads. Reading the backup back needs the owner to open restores on the website. */
function needRestore(device: Device) {
  if (!device.canRestore) {
    throw new HttpError(403, "Restores are off. On your Lapis Sync site open Devices, choose Allow restore, then run this again");
  }
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const declared = Number(req.headers.get("Content-Length") ?? "0");
  if (declared > MAX_JSON_BYTES) throw new HttpError(413, "Request body over 2 MB");
  const buf = await req.arrayBuffer();
  if (buf.byteLength > MAX_JSON_BYTES) throw new HttpError(413, "Request body over 2 MB");
  const text = new TextDecoder().decode(buf);
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new HttpError(422, "Body must be a JSON object");
  }
}

function need(cond: unknown, message: string): asserts cond {
  if (!cond) throw new HttpError(422, message);
}

function str(x: unknown): x is string {
  return typeof x === "string";
}
function num(x: unknown): x is number {
  return typeof x === "number" && Number.isFinite(x);
}

function batchIdOf(body: Record<string, unknown>) {
  const id = body.batchId;
  need(str(id) && id.length > 0 && id.length <= 128, "batchId must be a 1 to 128 character string");
  return id;
}

/** Workspace-relative paths only: no absolute paths, no "..", no NULs. */
function safePath(p: unknown): string {
  need(str(p) && p.length > 0 && p.length <= 1024, "path must be a 1 to 1024 character string");
  need(!p.startsWith("/") && !p.startsWith("~") && !/^[A-Za-z]:/.test(p), `absolute path rejected: ${p}`);
  need(!p.includes("\0") && !p.includes("\\"), `invalid characters in path: ${p}`);
  need(!p.split("/").some((seg) => seg === ".." || seg === "."), `path traversal rejected: ${p}`);
  return p;
}

/** Wrap a handler with device auth and uniform JSON errors. Tokens never reach logs. */
function deviceRoute(handler: (ctx: ActionCtx, req: Request, device: Device) => Promise<Response>) {
  return withErrors(async (ctx, req) => {
    const device = await authDevice(ctx, req);
    try {
      return await handler(ctx, req, device);
    } catch (e) {
      if (e instanceof HttpError && e.status >= 422) {
        const path = new URL(req.url).pathname;
        await ctx.runMutation(internal.ingest.reportError, {
          deviceId: device.deviceId,
          error: e.message,
          kind: path.includes("/sync/files/") ? "files" : path.endsWith("/sync/snapshots") ? "settings" : "chats",
        });
      }
      throw e;
    }
  });
}

function withErrors(handler: (ctx: ActionCtx, req: Request) => Promise<Response>) {
  return httpAction(async (ctx, req) => {
    try {
      return await handler(ctx, req);
    } catch (e) {
      if (e instanceof HttpError) {
        return json({ ok: false, error: e.message }, e.status);
      }
      console.error("sync route failed", e instanceof Error ? e.message : "unknown error");
      return json({ ok: false, error: "Internal error" }, 500);
    }
  });
}

const http = httpRouter();

// Installed devices call /api/..., so these URLs must not change.
function device(spec: { path: string; method: "GET" | "POST"; handler: ReturnType<typeof httpAction> }) {
  http.route({ ...spec, path: `/api${spec.path}` });
}

device({
  path: "/health",
  method: "GET",
  handler: httpAction(async () => json({ ok: true, service: "lapis-sync", time: Date.now() })),
});

// Telemetry errors are separate from backup errors. A poll must not count as a check-in.
device({
  path: "/sync/check-in",
  method: "GET",
  handler: withErrors(async (ctx, req) => {
    const tokenHash = await deviceTokenHash(req);
    const due = await ctx.runQuery(internal.devices.checkInDue, { tokenHash, now: Date.now() });
    return due ? json(due) : json({ ok: false, error: "Invalid or revoked device token" }, 401);
  }),
});

device({
  path: "/sync/check-in",
  method: "POST",
  handler: withErrors(async (ctx, req) => {
    const tokenHash = await deviceTokenHash(req);
    const { totalBytes, usedBytes, availableBytes, ssdBytes, request } = await readJson(req);
    const bytes = (value: unknown): value is number => num(value) && Number.isSafeInteger(value) && value >= 0;
    need(bytes(totalBytes) && totalBytes > 0 && bytes(usedBytes) && bytes(availableBytes)
      && usedBytes + availableBytes <= totalBytes, "Invalid volume sizes");
    need(ssdBytes === undefined || (bytes(ssdBytes) && ssdBytes > 0), "Invalid SSD capacity");
    need(request === null || bytes(request), "Invalid refresh timestamp");
    const reading = { totalBytes, usedBytes, availableBytes, ssdBytes, reportedAt: Date.now() };
    const result = await ctx.runMutation(internal.devices.authenticate, { tokenHash, checkIn: { reading, request } });
    return result.ok ? json({ ok: true }) : json({ ok: false, error: result.error }, result.status);
  }),
});

device({
  path: "/sync/backup/due",
  method: "POST",
  handler: deviceRoute(async (ctx, _req, device) =>
    json({ ok: true, ...(await ctx.runMutation(internal.devices.fileBackupDue, { deviceId: device.deviceId })) }),
  ),
});

device({
  path: "/sync/state",
  method: "GET",
  handler: deviceRoute(async (ctx, _req, device) => {
    const state = await ctx.runQuery(internal.ingest.state, { deviceId: device.deviceId });
    return json({ ok: true, ...state });
  }),
});

device({
  path: "/sync/ingest",
  method: "POST",
  handler: deviceRoute(async (ctx, req, device) => {
    const body = await readJson(req);
    need(body.schemaVersion === 1, "schemaVersion must be 1");
    const batchId = batchIdOf(body);
    const sessions = body.sessions ?? [];
    const messages = body.messages ?? [];
    need(Array.isArray(sessions) && Array.isArray(messages), "sessions and messages must be arrays");
    need(messages.length <= MAX_MESSAGES, `at most ${MAX_MESSAGES} messages per batch`);
    need(sessions.length <= 1000, "at most 1000 sessions per batch");

    const cleanSessions = sessions.map((s: any) => {
      need(s && str(s.id) && num(s.created_at) && num(s.updated_at), "each session needs id, created_at, updated_at");
      return {
        id: s.id,
        title: str(s.title) ? redactChat(s.title).slice(0, 500) : null,
        cwd: str(s.cwd) ? s.cwd.slice(0, 1024) : null,
        workspace: str(s.workspace) ? s.workspace.slice(0, 256) : null,
        archived: !!s.archived,
        created_at: s.created_at,
        updated_at: s.updated_at,
      };
    });
    const cleanMessages = [];
    for (const m of messages as any[]) {
      need(m && str(m.session_id) && num(m.seq) && str(m.role) && str(m.text) && num(m.created_at),
        "each message needs session_id, seq, role, text, created_at");
      // Hash text+role so a later edit replaces the row and a resend is a no-op.
      // Strip NULs, and scrub keys and tokens pasted into a chat so they never land in the backup.
      const text = redactChat(m.text.replace(/\0/g, ""));
      cleanMessages.push({
        id: m.id == null ? null : String(m.id),
        session_id: m.session_id,
        seq: m.seq,
        role: m.role,
        text,
        created_at: m.created_at,
        contentHash: await sha256Hex(`${m.role}\n${text}`),
      });
    }
    const result = await ctx.runMutation(internal.ingest.chats, {
      deviceId: device.deviceId,
      batchId,
      sessions: cleanSessions,
      messages: cleanMessages,
    });
    return json(result);
  }),
});

device({
  path: "/sync/snapshots",
  method: "POST",
  handler: deviceRoute(async (ctx, req, device) => {
    const body = await readJson(req);
    const batchId = batchIdOf(body);
    const snapshots = body.snapshots;
    need(Array.isArray(snapshots) && snapshots.length <= 20, "snapshots must be an array of at most 20");
    const clean = [];
    for (const s of snapshots as any[]) {
      need(s && SNAPSHOT_KINDS.has(s.kind), `snapshot kind must be one of ${[...SNAPSHOT_KINDS].join(", ")}`);
      need(num(s.capturedAt), "snapshot capturedAt must be a number (ms)");
      need(JSON.stringify(s.data ?? null).length <= MAX_SNAPSHOT_BYTES, `snapshot ${s.kind} over 512 KB`);
      // The scripts filter this too. A Lapis with older scripts may not.
      const redactedFields: string[] = Array.isArray(s.redactedFields) ? s.redactedFields.filter(str) : [];
      const data = redactJson(s.data ?? null, redactedFields);
      clean.push({
        kind: s.kind,
        schemaVersion: num(s.schemaVersion) ? s.schemaVersion : 1,
        capturedAt: s.capturedAt,
        data,
        redactedFields: [...new Set(redactedFields)].slice(0, 500),
        sha256: await sha256Hex(JSON.stringify(data)),
      });
    }
    return json(await ctx.runMutation(internal.ingest.snapshots, { deviceId: device.deviceId, batchId, snapshots: clean }));
  }),
});

device({
  path: "/sync/connectors",
  method: "POST",
  handler: deviceRoute(async (ctx, req, device) => {
    const body = await readJson(req);
    const batchId = batchIdOf(body);
    const list = body.connectors;
    need(Array.isArray(list) && list.length <= 20, "connectors must be an array of at most 20");
    const clean = (list as any[]).map((c) => {
      need(c && PROVIDERS.has(c.provider), "connector provider must be google, github or notion");
      return {
        provider: c.provider,
        connected: !!c.connected,
        accountLabel: str(c.accountLabel) ? redactSecrets(c.accountLabel).slice(0, 200) : null,
        services: Array.isArray(c.services) ? c.services.filter(str).slice(0, 50) : [],
        status: str(c.status) ? redactSecrets(c.status).slice(0, 200) : null,
      };
    });
    return json(await ctx.runMutation(internal.ingest.connectors, { deviceId: device.deviceId, batchId, connectors: clean }));
  }),
});

device({
  path: "/sync/tasks",
  method: "POST",
  handler: deviceRoute(async (ctx, req, device) => {
    const body = await readJson(req);
    const batchId = batchIdOf(body);
    const list = body.tasks;
    need(Array.isArray(list) && list.length <= 500, "tasks must be an array of at most 500");
    const clean = (list as any[]).map((t) => {
      need(t && str(t.externalId) && str(t.name) && str(t.schedule), "each task needs externalId, name, schedule");
      return {
        externalId: t.externalId,
        name: redactChat(t.name).slice(0, 200),
        schedule: t.schedule.slice(0, 200),
        tz: str(t.tz) ? t.tz : null,
        enabled: t.enabled !== false,
        message: str(t.message) ? redactChat(t.message).slice(0, 20_000) : "",
      };
    });
    return json(
      await ctx.runMutation(internal.ingest.tasks, {
        deviceId: device.deviceId,
        batchId,
        replaceAll: body.replaceAll === true,
        tasks: clean,
      }),
    );
  }),
});

// Scheduled task changes queued on the site, for the Lapis agent to apply.
device({
  path: "/sync/tasks/pending",
  method: "GET",
  handler: deviceRoute(async (ctx, _req, device) => {
    const { commands, syncNotify } = await ctx.runQuery(internal.tasks.pendingFor, { deviceId: device.deviceId });
    return json({ ok: true, commands, syncNotify });
  }),
});

device({
  path: "/sync/tasks/results",
  method: "POST",
  handler: deviceRoute(async (ctx, req, device) => {
    const body = await readJson(req);
    const list = body.results;
    need(Array.isArray(list) && list.length <= 100, "results must be an array of at most 100");
    const results = (list as any[]).map((r) => {
      need(r && str(r.id) && typeof r.ok === "boolean", "each result needs id and ok");
      return { id: r.id.slice(0, 64), ok: r.ok, error: str(r.error) ? redactSecrets(r.error).slice(0, 500) : undefined };
    });
    return json({ ok: true, ...(await ctx.runMutation(internal.tasks.recordResults, { deviceId: device.deviceId, results })) });
  }),
});

// Prompts typed on the site for the Lapis agent to run.
device({
  path: "/sync/prompts/pending",
  method: "GET",
  handler: deviceRoute(async (ctx, _req, device) => {
    const prompts = await ctx.runQuery(internal.prompts.pendingFor, { deviceId: device.deviceId });
    return json({ ok: true, prompts });
  }),
});

device({
  path: "/sync/prompts/results",
  method: "POST",
  handler: deviceRoute(async (ctx, req, device) => {
    const body = await readJson(req);
    const list = body.results;
    need(Array.isArray(list) && list.length <= 20, "results must be an array of at most 20");
    const results = (list as any[]).map((r) => {
      need(r && str(r.id) && typeof r.ok === "boolean" && str(r.reply), "each result needs id, ok and reply");
      return {
        id: r.id.slice(0, 64),
        ok: r.ok,
        // Never store a key or token, even if the agent echoed one.
        reply: redactChat(r.reply.replace(/\0/g, "")).slice(0, 60_000),
      };
    });
    return json({ ok: true, ...(await ctx.runMutation(internal.prompts.recordResults, { deviceId: device.deviceId, results })) });
  }),
});

device({
  path: "/sync/runs/start",
  method: "POST",
  handler: deviceRoute(async (ctx, req, device) => {
    const body = await readJson(req);
    need(str(body.kind) && RUN_KINDS.has(body.kind), "kind must be a run kind");
    const runId = await ctx.runMutation(internal.ingest.startRun, {
      deviceId: device.deviceId,
      kind: body.kind as "files",
    });
    return json({ ok: true, runId });
  }),
});

device({
  path: "/sync/runs/finish",
  method: "POST",
  handler: deviceRoute(async (ctx, req, device) => {
    const body = await readJson(req);
    need(str(body.runId), "runId required");
    const notes = (list: unknown) =>
      Array.isArray(list)
        ? (list as any[])
            .filter((s) => s && str(s.path) && str(s.reason))
            .map((s) => ({ path: s.path.slice(0, 1024), reason: s.reason.slice(0, 200) }))
        : undefined;
    await ctx.runMutation(internal.ingest.finishRun, {
      deviceId: device.deviceId,
      runId: body.runId as Id<"runs">,
      status: body.status === "error" ? "error" : "ok",
      error: str(body.error) ? redactSecrets(body.error) : undefined,
      skippedCount: num(body.skippedCount) ? body.skippedCount : undefined,
      skipped: notes(body.skipped),
      unchecked: notes(body.unchecked),
    });
    return json({ ok: true });
  }),
});

device({
  path: "/sync/files/check",
  method: "POST",
  handler: deviceRoute(async (ctx, req, device) => {
    const body = await readJson(req);
    const shas = body.sha256s;
    need(Array.isArray(shas) && shas.length <= 500 && shas.every(str), "sha256s must be an array of at most 500 strings");
    const known = await ctx.runQuery(internal.ingest.knownShas, { deviceId: device.deviceId, shas: shas as string[] });
    return json({ ok: true, known });
  }),
});

// Paths the owner deleted from the backup. The device leaves these out.
device({
  path: "/sync/files/deleted",
  method: "GET",
  handler: deviceRoute(async (ctx, req, device) => {
    const cursor = new URL(req.url).searchParams.get("cursor") || null;
    return json({ ok: true, ...(await ctx.runQuery(internal.deletions.filePaths, { deviceId: device.deviceId, cursor })) });
  }),
});

device({
  path: "/sync/files/upload-url",
  method: "POST",
  handler: deviceRoute(async (ctx, req) => {
    const body = await readJson(req);
    if (num(body.size)) {
      need(body.size <= maxFileBytes(), `file over the ${maxFileBytes()} byte cap`);
    }
    const uploadUrl = await ctx.storage.generateUploadUrl();
    return json({ ok: true, uploadUrl, maxFileBytes: maxFileBytes() });
  }),
});

device({
  path: "/sync/files/commit",
  method: "POST",
  handler: deviceRoute(async (ctx, req, device) => {
    const body = await readJson(req);
    const batchId = batchIdOf(body);
    const list = body.files;
    need(Array.isArray(list) && list.length <= MAX_FILES_PER_COMMIT, `files must be an array of at most ${MAX_FILES_PER_COMMIT}`);
    const clean = [];
    for (const f of list as any[]) {
      const path = safePath(f?.path);
      need(str(f.sha256) && /^[a-f0-9]{64}$/.test(f.sha256), `bad sha256 for ${path}`);
      need(str(f.storageId), `storageId required for ${path}`);
      need(FILE_KINDS.has(f.kind), `kind must be one of ${[...FILE_KINDS].join(", ")}`);
      // Trust the stored blob, not the client's size claim.
      const meta = await ctx.storage.getMetadata(f.storageId);
      need(meta !== null, `upload not found for ${path}`);
      if (meta.size > maxFileBytes()) {
        await ctx.storage.delete(f.storageId);
        throw new HttpError(413, `${path} is over the ${maxFileBytes()} byte cap`);
      }
      clean.push({
        path,
        name: str(f.name) ? f.name.slice(0, 256) : path.split("/").pop()!,
        mime: str(f.mime) ? f.mime.slice(0, 128) : null,
        size: meta.size,
        sha256: f.sha256,
        storageId: f.storageId,
        kind: f.kind,
        workspace: str(f.workspace) ? f.workspace.slice(0, 256) : null,
        capturedAt: num(f.capturedAt) ? f.capturedAt : Date.now(),
      });
    }
    return json(
      await ctx.runMutation(internal.ingest.commitFiles, {
        deviceId: device.deviceId,
        batchId,
        runId: str(body.runId) ? (body.runId as Id<"runs">) : undefined,
        files: clean,
      }),
    );
  }),
});

// Restore: manifest of another (or this) device's files, then each file's bytes.
// Reading any content needs an open restore. A device may always list its own file
// names and hashes, because the nightly backup compares them to skip unchanged files.
device({
  path: "/sync/restore/files",
  method: "GET",
  handler: deviceRoute(async (ctx, req, device) => {
    const url = new URL(req.url);
    const deviceSlug = url.searchParams.get("device") || device.slug;
    if (deviceSlug !== device.slug) needRestore(device);
    const cursor = url.searchParams.get("cursor");
    const page = await ctx.runQuery(internal.ingest.fileManifest, {
      deviceSlug,
      cursor: cursor || null,
      numItems: Number(url.searchParams.get("limit") ?? 200),
    });
    if (!page) throw new HttpError(404, `no device with slug ${deviceSlug}`);
    return json({ ok: true, ...page });
  }),
});

device({
  path: "/sync/restore/file",
  method: "GET",
  handler: deviceRoute(async (ctx, req, device) => {
    needRestore(device);
    const id = new URL(req.url).searchParams.get("id") ?? "";
    const f = await ctx.runQuery(internal.ingest.fileForDownload, { fileId: id });
    if (!f) throw new HttpError(404, "file not found");
    const blob = await ctx.storage.get(f.storageId);
    if (!blob) throw new HttpError(404, "file bytes missing from storage");
    return new Response(blob, {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": "attachment",
        "X-Content-Type-Options": "nosniff",
        "X-Content-Sha256": f.sha256,
        "Cache-Control": "no-store",
      },
    });
  }),
});

device({
  path: "/sync/restore/snapshots",
  method: "GET",
  handler: deviceRoute(async (ctx, req, device) => {
    needRestore(device);
    const deviceSlug = new URL(req.url).searchParams.get("device") || device.slug;
    const out = await ctx.runQuery(internal.ingest.latestSnapshots, { deviceSlug });
    if (!out) throw new HttpError(404, `no device with slug ${deviceSlug}`);
    return json({ ok: true, ...out });
  }),
});

device({
  path: "/sync/restore/chats",
  method: "GET",
  handler: deviceRoute(async (ctx, req, device) => {
    needRestore(device);
    const url = new URL(req.url);
    const kind = url.searchParams.get("kind") === "messages" ? "messages" : "sessions";
    const page = await ctx.runQuery(internal.exportChats.page, {
      kind,
      deviceSlug: url.searchParams.get("device") || device.slug,
      cursor: url.searchParams.get("cursor") || null,
    });
    if (!page) throw new HttpError(404, "no such device");
    return json({ ok: true, ...page });
  }),
});

// /mcp, /mcp/oauth/* and /.well-known/*. See convex/mcp.ts.
mcp.registerRoutes(http);

// An unknown API path is an error, not the website.
http.route({ pathPrefix: "/api/", method: "GET", handler: httpAction(async () => json({ ok: false, error: "Not found" }, 404)) });

// Last: the static site takes every GET that nothing above matched.
registerStaticRoutes(http, components.staticHosting);

export default http;
