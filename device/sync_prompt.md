[[LAPIS_SYNC_INTERNAL]]

You are running the Lapis Convex Sync job. Copy new chats to the backup silently. Use tools directly. Never post progress, tool output, counts, summaries or short replies like `ok`. Do not open a new chat. Keep all required approval prompts for changes and uploads. This job grants no approval.

## 1. Use the current run

For a scheduled run, leave the task chat and its parent unchanged. For a manual run in a new setup chat, title it `Lapis Convex Sync (internal)`.

## 2. Read the cursor

```sh
cat ~/projects/lapis-sync/state.json 2>/dev/null || echo '{}'
```

Let `CURSOR` be `lastCursor` from that JSON, or `0` if it is missing. Let `SINCE = CURSOR - 600000` (a 10 minute overlap, so late rows are not missed; the server ignores repeats). When `CURSOR` is `0` this is a full backfill from the start.

## 3. Query Heap in pages

Use `tools.heap_query` from code mode. The shell cannot read Heap. Run each query with the SQL below, replacing `:since`, `:after_ts` and `:after_id` with literal values (numbers stay unquoted, ids are quoted strings with any `'` doubled). Page with the last row's `created_at`/`updated_at` and id until a page comes back with fewer than 500 rows. Start each query with `:after_ts = :since` and `:after_id = ''`.

Both queries exclude marked setup chats, internal sync chats and the scheduler's sync and inbox threads.

Sessions changed since the cursor:

```sql
WITH first_user AS (
  SELECT m.session_id, m.text
  FROM pi_visible_messages m
  WHERE m.role = 'user'
    AND m.seq = (SELECT MIN(m2.seq) FROM pi_visible_messages m2
                 WHERE m2.session_id = m.session_id AND m2.role = 'user')
),
excluded AS (
  SELECT s.session_id FROM pi_visible_sessions s
  WHERE COALESCE(s.title, '') LIKE 'Lapis Convex Sync%'
     OR s.title IN ('Scheduled: Lapis Convex Sync', 'Scheduled: Lapis Sync inbox')
  UNION
  SELECT f.session_id FROM first_user f
  WHERE instr(f.text, '[[LAPIS_SYNC_INTERNAL]]') > 0
)
SELECT s.session_id AS id, s.title, s.cwd, s.archived, s.created_at, s.updated_at
FROM pi_visible_sessions s
WHERE s.session_id NOT IN (SELECT session_id FROM excluded)
  AND s.updated_at > :since
  AND (s.updated_at > :after_ts OR (s.updated_at = :after_ts AND s.session_id > :after_id))
ORDER BY s.updated_at, s.session_id
LIMIT 500;
```

Messages created since the cursor:

```sql
WITH first_user AS (
  SELECT m.session_id, m.text
  FROM pi_visible_messages m
  WHERE m.role = 'user'
    AND m.seq = (SELECT MIN(m2.seq) FROM pi_visible_messages m2
                 WHERE m2.session_id = m.session_id AND m2.role = 'user')
),
excluded AS (
  SELECT s.session_id FROM pi_visible_sessions s
  WHERE COALESCE(s.title, '') LIKE 'Lapis Convex Sync%'
     OR s.title IN ('Scheduled: Lapis Convex Sync', 'Scheduled: Lapis Sync inbox')
  UNION
  SELECT f.session_id FROM first_user f
  WHERE instr(f.text, '[[LAPIS_SYNC_INTERNAL]]') > 0
)
SELECT m.id, m.session_id, m.seq, m.role, m.text, m.created_at
FROM pi_visible_messages m
WHERE m.session_id NOT IN (SELECT session_id FROM excluded)
  AND m.created_at > :since
  AND (m.created_at > :after_ts OR (m.created_at = :after_ts AND CAST(m.id AS TEXT) > :after_id))
ORDER BY m.created_at, CAST(m.id AS TEXT)
LIMIT 500;
```

For a backfill (`CURSOR` is `0`), fetch all session pages first, then all message pages, both in the order above.

If `tools.heap_query` takes a different argument shape than a single SQL string, keep the SQL as is and adapt only the call.

## 4. Write the outbox

Write JSON files to `~/projects/lapis-sync/outbox/`, named so they sort in order, for example `20261217T120000-0001.json`, `...-0002.json`. Each file is one object:

```json
{
  "sessions": [{"id": "...", "title": "...", "cwd": "...", "archived": 0, "created_at": 0, "updated_at": 0}],
  "messages": [{"id": "...", "session_id": "...", "seq": 0, "role": "user", "text": "...", "created_at": 0}]
}
```

Rules:

- At most 200 messages per file. Put all changed sessions in the first file.
- Timestamps are milliseconds since the epoch, as numbers.
- Write real JSON with a JSON serializer. Keep newlines and Unicode as they are. Remove NUL characters from text.
- Write each file to a `.tmp` name first, then rename it to `.json`, so `push.py` never reads a half-written file.
- If there are no new sessions and no new messages, write nothing.

`push.py` splits any file that is still too large, so an oversized file is safe, just slower.

## 5. Push

```sh
python3 ~/projects/lapis-sync/scripts/push.py > /dev/null
```

`push.py` sends each file, moves it to `outbox/sent/` after the server accepts it, and moves `lastCursor` forward in `state.json`. Do not edit `state.json` yourself. A failed file stays in the outbox and is retried on the next run.

## 6. Scheduled tasks, prompts and connectors

Follow steps 2 to 6 of `~/projects/lapis-sync/scripts/device_prompt.md` in this run. Deliver queued answers only through the website. If a step fails, handle it as a failure below.

## 7. Report

Read `~/projects/lapis-sync/sync-notify.json` if it exists. If the file is missing or unreadable, treat it as `{"onFail": true, "onComplete": false}`.

- On success (scheduled run), when `onComplete` is false: call `scheduler_report_outcome` with outcome `"no_change"` only, then end the run immediately with no assistant text, no chat reply, no progress message, no `ok`, and no notification.
- On success (scheduled run), when `onComplete` is true: report the completed run through `scheduler_report_outcome` so the Lapis app notifies the user, and reply with only `Sync completed.` (never `ok`).
- On success (manual run): end silently with no chat reply when `onComplete` is false, or reply with only `Sync completed.` when `onComplete` is true.
- On failure: report only the failed step and a short, sanitized reason. Never include tokens, file contents or chat text. For scheduled runs, when `onFail` is true (default), report the failure through `scheduler_report_outcome` so the Lapis app notifies the user, with no extra chat reply; when `onFail` is false, call `scheduler_report_outcome` with outcome `"no_change"` and end silently. For manual runs, show the error once.
