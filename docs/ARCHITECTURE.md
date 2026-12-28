# Architecture

How data moves from a Lapis One into Convex and back.

## Pieces

| Piece | Where | Job |
| --- | --- | --- |
| Sync prompt | Lapis chat or scheduled task | Reads Lapis Heap with `tools.heap_query`. The shell can't read Heap, only the agent can. Writes outbox JSON. |
| `push.py` | Lapis | Sends outbox batches to `/api/sync/ingest`. |
| `backup.py` | Lapis | Collects redacted snapshots and files, uploads them. |
| `restore.py` | Lapis | Pulls files, snapshots and a chat export back down. |
| `convex/http.ts` | Convex | Device API. Authenticates the token, validates and caps input, calls internal mutations. |
| `convex/ingest.ts` | Convex | Backup writes. Idempotent. |
| React UI | Convex static hosting | Owner-only views, live through Convex subscriptions. |

## Routes

`convex/http.ts` owns the root. The device API uses `/api`, agents use `/mcp` and `/.well-known/oauth-*`, and every other GET goes to the static site. Convex Auth handles Google redirects at `/oauth/google/callback` on the deployment’s `convex.site` host.

| Method | Path | Body or query |
| --- | --- | --- |
| GET | `/api/health` | none, no auth |
| GET | `/api/sync/check-in` | Read-only check for a due storage report or an owner refresh request. |
| POST | `/api/sync/check-in` | Latest volume byte counts, optional NVMe capacity and request timestamp. Updates contact time without changing backup state. |
| GET | `/api/sync/state` | device summary and counts |
| POST | `/api/sync/ingest` | `{schemaVersion: 1, batchId, sessions[], messages[]}`, max 200 messages and 2 MB |
| POST | `/api/sync/snapshots` | `{batchId, snapshots: [{kind, schemaVersion, capturedAt, data, redactedFields}]}` |
| POST | `/api/sync/connectors` | `{batchId, connectors: [{provider, connected, accountLabel, services, status}]}` |
| POST | `/api/sync/tasks` | `{batchId, replaceAll, tasks: [{externalId, name, schedule, tz, enabled, message}]}` |
| POST | `/api/sync/runs/start` | `{kind}` returns `{runId}` |
| POST | `/api/sync/runs/finish` | `{runId, status, error?, skippedCount?, skipped[]?}` |
| POST | `/api/sync/files/check` | `{sha256s[]}` returns the ones already stored |
| POST | `/api/sync/files/upload-url` | `{size}` returns a one-time Convex storage upload URL |
| POST | `/api/sync/files/commit` | `{batchId, runId?, files: [{path, name, mime, size, sha256, storageId, kind, workspace, capturedAt}]}` |
| GET | `/api/sync/files/deleted` | `?cursor=` paths the owner deleted from the backup |
| GET | `/api/sync/restore/files` | `?device=<slug>&cursor=&limit=` paged manifest. Another device's needs an open restore |
| GET | `/api/sync/restore/file` | `?id=<fileId>` raw bytes. Needs an open restore |
| GET | `/api/sync/restore/snapshots` | `?device=<slug>` latest snapshot per kind and tasks. Needs an open restore |
| GET | `/api/sync/restore/chats` | `?kind=sessions|messages&device=<slug>&cursor=` paged export. Needs an open restore |

All `/api/sync/*` routes need `Authorization: Bearer <device token>`. Errors are JSON `{ok: false, error}` with 401, 403, 413, 422, 429 or 500.

## Idempotency

- Every write carries a `batchId`. `push.py` derives it from a hash of the batch content, so a retry sends the same id. The server records `(device, endpoint, batchId)` in `ingestBatches` and returns the stored result on a repeat with `duplicate: true`.
- Sessions upsert on `(device, externalId)`. Messages upsert on `(session, seq)` and carry a hash of role and text, so a resend with a new batch id is a no-op and an edited message replaces the old row.
- Deleted files and chats stay in the `deletions` table. Uploads check it in the same transaction that writes, so older device scripts can't bring them back.
- Files upsert on `(device, path)`. Same SHA-256 means the new blob is deleted and nothing changes. `files/check` lets the device skip uploads it already made.
- Snapshots are stored only when their hash changes. The last 20 per kind are kept.

## Chat cursor

The device keeps `lastCursor`, the largest `created_at` it has pushed, in `state.json`, and moves it only after a 200. Each delta asks Heap for messages with `created_at > cursor - 600000` (a 10 minute overlap) and sessions with `updated_at` past the same mark. The overlap is safe because ingest is idempotent.

## Limits

| Limit | Value | Where |
| --- | --- | --- |
| JSON body | 2 MB | `http.ts` |
| Messages per batch | 200 | `http.ts` |
| Message text | 900 KB of UTF-8, longer is truncated and flagged | `ingest.ts` |
| Snapshot data | 512 KB each | `http.ts` |
| File | 10 MB default, `MAX_FILE_BYTES` to change | `http.ts` |
| Files per commit | 100 | `http.ts` |
| Device writes and authenticated backup requests | 120 per minute per device | `devices.authenticate` |
