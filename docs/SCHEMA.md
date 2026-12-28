# Schema

Source of truth: `convex/schema.ts`.

| Table | Key fields | Indexes |
| --- | --- | --- |
| `users` | optional `googleEmail` for Google-only users. Existing password accounts keep their username. | `by_google_email` |
| `signupTickets` | `email` | `by_email`. Exists only inside a sign-up transaction. |
| `devices` | `name`, `slug`, `tokenHash`, `tokenPrefix`, `lastSeenAt`, `lastSyncAt`, optional `storage` (byte counts and report time), optional `refreshRequestedAt`, `cursor`, `status`, `revokedAt`, `syncEvery` (30m, 1h, 1d, 3d, 1w or off; unset means 30m), `filesOff`, `filesEvery` (1d, 3d or 1w; unset means 1d), `filesCheckedAt`, `restoreUntil` (the token can read the backup until then; unset means upload only) | `by_slug`, `by_tokenHash` |
| `ingestBatches` | `deviceId`, `endpoint`, `batchId`, `result` | `by_device_batch` |
| `runs` | `deviceId`, `kind`, `status`, counts, `skipped[]` (max 500 kept), `unchecked[]` (saved, but the key filter couldn't open them), `error` | `by_started`, `by_kind_started`, `by_device_started` |
| `sessions` | `deviceId`, `externalId`, `title`, `cwd`, `workspace`, `archived`, `messageCount`, `lastMessageAt` | `by_device_external`, `by_updated`, `by_archived_updated`, `by_device_updated`, `by_device_archived_updated`, `by_device_workspace`, search `search_title` |
| `messages` | `deviceId`, `sessionId`, `seq`, `role`, `text`, `contentHash`, `truncated` | `by_session_seq`, `by_device_source`, search `search_text` |
| `files` | `deviceId`, `path`, `workspace`, `kind`, `size`, `sha256`, `storageId` | `by_device_path`, `by_device_sha`, `by_device_workspace_path`, `by_captured`, `by_device_captured`, search `search_path` |
| `deletions` | `deviceId`, `kind` (file, chat), `key`, `chatStartedAt`, `deletedAt` | `by_device_kind_key` |
| `deviceSnapshots` | `deviceId`, `kind`, `capturedAt`, `data`, `redactedFields[]`, `sha256` | `by_device_kind_time` |
| `connectors` | `deviceId`, `provider`, `connected`, `accountLabel`, `services[]`, `status` | `by_device_provider` |
| `scheduledTasks` | `deviceId`, `externalId`, `name`, `schedule`, `tz`, `enabled`, `message` | `by_device_external` |
| `taskCommands` | `deviceId`, `op` (create, update, pause, resume, delete), `externalId`, `name`, `schedule`, `message`, `notify`, `tz`, `status` (pending, applied, failed, canceled), `error` | `by_device_created`, `by_device_status` |
| `devicePrompts` | `deviceId`, `text`, `status` (pending, done, failed, canceled), `reply`, `createdAt`, `doneAt`, `weekKey` (set on a weekly summary request: that week's Monday, `YYYY-MM-DD`) | `by_device_created`, `by_device_status`, `by_device_week` |
| `agentTokenExpiry` | `userId`, `connectionId`, `expiresAt`. One row per AI agent token with an end date. A scheduled job disconnects the token and deletes the row. | `by_connection`, `by_user` |

Notes:

- Snapshot kinds: `settings`, `system`, `scheduler`, `connectors`, `browser`, `inventory`.
- File kinds: `workspace`, `artifact`, `output`, `config`, `export`.
- Run kinds: `chats`, `settings`, `files`, `connectors`, `tasks`, `full`.
- Dashboard counts read at most 5,000 rows per table and show `N+` past that. Add `@convex-dev/aggregate` if you outgrow it.
