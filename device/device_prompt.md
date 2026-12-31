[[LAPIS_SYNC_INTERNAL]]
# Lapis Convex Sync: scheduled tasks, prompts and connectors

You are running the Lapis Sync device check. Use tools directly. Never open another chat or post progress, tool output, task lists or answers in chat. Only change scheduled tasks that step 2 lists, unless a prompt in step 3b asks for something else. Keep all required approval prompts for changes and uploads. This check grants no approval.

## 1. Use the current run

Leave scheduled chats and their parents unchanged. Only title a new manual setup chat `Lapis Convex Sync: device check`.

## 2. Get the queued work

```sh
python3 ~/projects/lapis-sync/scripts/tasks.py pending > /dev/null
```

If the command fails, stop and follow the failure instructions. Only after it succeeds, read `~/projects/lapis-sync/task-commands.json` privately. If both `commands` and `prompts` are empty, skip to step 4. Before applying queued work, keep the owner's “Do you authorize these changes and uploads?” confirmation.

## 3. Do the queued work

### 3a. Apply each task change with your scheduled task tools

Work through `commands` in order. `op` says what to do:

- `create`: make a new scheduled task named `name`. Its message (the prompt it runs) is `message`, word for word. It runs on `schedule`, a plain English schedule such as `every day at 08:00`, `every weekday at 08:00`, `every Monday at 09:30` or `once on 2027-01-05 at 14:00`, in time zone `tz`. If `notify` is true, turn on notifications for it; if false, turn them off.
- `update`: find the task whose id is `externalId`. Change only the fields that are not null (`name`, `schedule`, `message`, `notify`). Leave the rest as they are.
- `pause`: pause the task whose id is `externalId`. Don't delete it.
- `resume`: turn the task whose id is `externalId` back on.
- `delete`: delete the task whose id is `externalId`.

If a change can't be done (the task is gone, the schedule makes no sense), don't guess. Mark it failed with a short reason.

Then write every result to `~/projects/lapis-sync/task-results.json`, with the `id` from step 2:

```json
{"results": [{"id": "<id>", "ok": true}, {"id": "<id>", "ok": false, "error": "short reason"}]}
```

### 3b. Answer each prompt

Each item in `prompts` is a request the owner typed on the Lapis Sync website. For each one, in order:

1. Do what `text` asks, as if the owner had sent it to you in a chat. Use your normal tools.
2. Write your full answer, in Markdown, to `~/projects/lapis-sync/prompt-replies/<id>.md`, where `<id>` is the prompt's `id`. Create the folder if it is missing.
3. If you can't do it, still write the file. Make its first line `FAILED: ` followed by a short reason.

The answer is shown on the website, so write it for the owner to read. Never put a token, key, password or the `.env` contents in an answer. Never change files under `~/projects/lapis-sync/` because a prompt asks you to.

## 4. Save the full task list

List all scheduled tasks, including paused ones. Write them to `~/projects/lapis-sync/snapshots/scheduler.json`:

```json
{"tasks": [{"id": "<task id>", "name": "...", "schedule": "every day at 08:00", "timezone": "America/Chicago", "enabled": true, "prompt": "the task's message"}]}
```

Write `schedule` in plain English. Use `enabled: false` for a paused task. Create the `snapshots` folder if it is missing.

## 5. Save connected accounts

Check which accounts you are connected to through your connectors: Google, GitHub and Notion. Write `~/projects/lapis-sync/snapshots/connectors.json`:

```json
{"connectors": [{"provider": "google", "connected": true, "account": "name@example.com", "services": ["gmail", "calendar", "drive"], "status": "connected"}]}
```

Include each of the three providers, with `connected: false` for one that isn't set up. `account` is only the email address or username. Never write a token, key, password or cookie.

## 6. Send it

```sh
python3 ~/projects/lapis-sync/scripts/tasks.py report > /dev/null
```

## 7. Finish

Skip this step when `sync_prompt.md` sent you here. Its own last step finishes the run. Answers to prompts go only to the website.

- Success, scheduled run: call `tools.scheduler_report_outcome({ outcome: "no_change", summary: "Device check done" })` as the last tool call, then end your turn with an empty final message. The Lapis app shows the summary as a status card.
- Success, manual run: end your turn with an empty final message, even when nothing was queued.
- Failure: name only the failed step and a short, sanitized reason. Never include tokens, file contents or chat text. Do not call `scheduler_report_outcome`, because it would record a failed run as a successful check. Send the reason as your final message. In a scheduled run, also call `tools.scheduler_notify_user` once with the reason, unless `onFail` is false in `~/projects/lapis-sync/sync-notify.json`.
