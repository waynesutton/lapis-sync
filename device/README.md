# Lapis Sync device scripts

These scripts run on a Lapis One and copy its chats, settings and workspace files to your Lapis Sync backend. They use only the Python 3 standard library, so nothing needs to be installed.

| File | What it does |
| --- | --- |
| `push.py` | Sends chat batches from `outbox/` to the backend |
| `backup.py` | Backs up settings snapshots, connectors, scheduled tasks and workspace files |
| `lapis-backup.timer` | Optional. Runs `backup.py --auto` once a day |
| `restore.py` | Lists a backup and restores files, settings notes and chat exports |
| `lapis_common.py` | Shared helpers for device scripts. Keep it next to them |
| `sync_prompt.md` | The prompt a Lapis chat or scheduled task runs to fill `outbox/` |
| `.env.example` | Template for the `.env` file |

## Folder layout on the device

```
~/projects/lapis-sync/
  .env              CONVEX_HTTP_URL and LAPIS_SYNC_TOKEN (chmod 600)
  state.json        lastCursor for chat sync, written by push.py
  outbox/           chat batches waiting to be sent
  outbox/sent/      batches the server accepted
  snapshots/        optional JSON the agent writes (scheduler.json, connectors.json, browser.json)
  exports/          file manifests from backup.py
  restore/          output of restore.py --snapshots and --chats
  scripts/          these scripts
```

Set `LAPIS_SYNC_HOME` to use a different folder. Workspace paths are relative to the parent of that folder, which is `~/projects` by default.

## Install

The easiest path is the Setup guide on your Lapis Sync website (left menu, Setup guide). It has every step below with Copy buttons.

You don't need a terminal on the Lapis. Each command below can go in a new Lapis app chat as a message like this, and the Lapis runs it for you:

````
[[LAPIS_SYNC_INTERNAL]]
Run these shell commands exactly as written, then show me the output. Don't change them.

```sh
<commands here>
```
````

The first line keeps that chat out of the backup. Leave it in.

1. On your Lapis Sync website, open Devices and add a device. A box shows a ready-made message with your token. It is shown once.
2. Download the scripts onto the Lapis from your own site. Replace `<your-site>` with your site address, for example `https://your-deployment.convex.site`:

   ```sh
   mkdir -p ~/projects/lapis-sync/scripts ~/projects/lapis-sync/outbox && cd ~/projects/lapis-sync/scripts && curl -fsSL --remote-name-all "<your-site>/device/checkin.py" "<your-site>/device/push.py" "<your-site>/device/backup.py" "<your-site>/device/restore.py" "<your-site>/device/lapis_common.py" "<your-site>/device/tasks.py" "<your-site>/device/sync_prompt.md" "<your-site>/device/device_prompt.md" && ls
   ```

   It is one line on purpose, so it still works if a paste drops the line breaks.

3. Copy the token message from the Devices box and send it in a new Lapis chat. It writes `~/projects/lapis-sync/.env` and runs `chmod 600` on it.
4. Check the connection:

   ```sh
   python3 ~/projects/lapis-sync/scripts/push.py --state
   ```

   You should see your device name and zero counts.

## Chat sync

Lapis keeps chats in Heap, and only the agent can read Heap (through `tools.heap_query` in code mode). The shell cannot. So chat sync has two halves. A Lapis chat runs `sync_prompt.md`, which queries Heap and writes JSON files to `outbox/`. Then it runs `push.py`, which sends them.

### Backfill

1. Make sure `state.json` does not exist, or has `"lastCursor": 0`.
2. Start a new Lapis chat and paste the full text of `sync_prompt.md`. The first line must be `[[LAPIS_SYNC_INTERNAL]]` so the sync chat never backs itself up.
3. Wait for it to finish. A large history can take several pages.
4. Run `python3 ~/projects/lapis-sync/scripts/push.py --state` and compare the session and message counts with what you expect.
5. Open the dashboard and spot check a few old chats.

### Schedule it

Use step 8 of the Setup guide to create the Lapis Convex Sync watcher. The task reads the installed `sync_prompt.md` on each run. After setup the Lapis starts backups on its own schedule. The website sends no chat message to start them.

Check Sync log for new uploads. Successful runs finish without a reply. Scheduled failures go through the scheduler. Required approvals still apply. [Lapis records scheduled runs in its own chat history](https://docs.pamir.ai/chats#change-or-cancel-a-task). The backup skips the sync and inbox task chats. Leave the parent chat active so the schedule keeps running.

### How push.py stays safe to rerun

- Every batch has an id made from a hash of its content, so a resend of the same batch does nothing on the server.
- The server also matches messages by session and sequence number, so the 10 minute overlap in the delta query never creates duplicates.
- A file moves to `outbox/sent/` only after the server answers 200 for every batch in it. `state.json` moves forward only then.
- Network errors, rate limits (429) and server errors (5xx) are retried 3 times with growing waits. Other 4xx errors fail at once. A failed file stays in `outbox/` for the next run and the script exits non-zero.
- Files are split at 200 messages or about 1.8 MB. A single message over about 900 KB is cut and marked as truncated, because the backend stores each message as one record with a 1 MB limit.

Options: `--dry-run` shows the batches without sending. `--state` prints the server counts.

## Silent check-ins

After installing the scripts and device token, follow **Setup guide → Optional silent check-ins** to enable the user timer. On an existing install, download the current scripts first. Verify local measurements without any network access with `python3 ~/projects/lapis-sync/scripts/checkin.py --preview`.

The timer checks for a refresh request once a minute. Every 15 minutes or when requested, it sends the shared volume's total, used and available bytes and the capacity of its NVMe member if detected. Reserved bytes are the remainder. The SSD and built-in storage share the data volume. Cloud backup bytes are the sum of backed-up files. There is no per-drive breakdown of used space.

**Settings → Device → Refresh device** saves one request per device. It waits while Lapis sleeps. No prompts, chats, task changes, backup runs or cursor writes occur. Stop the timer with `systemctl --user disable --now lapis-check-in.timer`.

## Settings backup

```sh
python3 ~/projects/lapis-sync/scripts/backup.py --settings
```

This sends:

- A settings snapshot: `~/.config/lapis/selection.json`, the output of `lapis hw audio`, and OS, kernel, architecture, hostname, timezone and locale.
- A system snapshot with local disk measurements, battery and power information when available.
- Any of `scheduler.json`, `connectors.json`, `browser.json`, `inventory.json` that the agent saved in `snapshots/`. A `settings.json` or `system.json` there is added to that snapshot under `agent`.
- Connector status from `snapshots/connectors.json`, `lapis gws list` and `gh auth status`. Only the account name, services and status are sent.
- Scheduled tasks from `snapshots/scheduler.json`, replacing the server's list. If that file is missing, the server list is left alone.

Commands that are not installed are skipped with a note. Keys that look secret (key, token, secret, password, cookie, credential, agent) are dropped from JSON and listed by path in `redactedFields`. The Voice app folder, `~/.config/lapis-face`, is never opened.

To capture tasks and browser tabs, ask the agent to save them first, for example: "Save the output of scheduler_list as JSON to ~/projects/lapis-sync/snapshots/scheduler.json". Each task needs a name, a schedule and an id.

## Scheduled tasks and connectors

Only the Lapis agent can read or change its scheduled tasks and see which accounts its connectors use. The Scheduled tasks page on your site queues changes (create, edit, pause, turn on, delete). The agent applies them by following `device_prompt.md`:

1. `python3 tasks.py pending` prints the queued changes and saves them to `task-commands.json`.
2. The agent applies each one with its scheduled task tools and writes `task-results.json`.
3. The agent saves the full task list to `snapshots/scheduler.json` and connected accounts (email or username only, never tokens) to `snapshots/connectors.json`.
4. `python3 tasks.py report` sends all three to the server.

The Send to Lapis page works the same way. `tasks.py pending` also lists prompts typed on the site. The agent does each one, writes its answer to `prompt-replies/<id>.md` (a first line starting with `FAILED:` marks a failure), and `tasks.py report` sends the answers and deletes the files.

The sync prompt runs this as its step 6, so changes apply on every chat sync. To apply them now, send `Run the Lapis Sync device check exactly as written in ~/projects/lapis-sync/scripts/device_prompt.md.` in a new chat, starting with the `[[LAPIS_SYNC_INTERNAL]]` line.

## Files backup

Always preview first:

```sh
python3 ~/projects/lapis-sync/scripts/backup.py --files --dry-run
```

This prints every included file with its size and kind, every skipped file with the reason, and the totals. It also saves the list to `exports/manifest-<time>.json`. Nothing is uploaded. When the list looks right:

```sh
python3 ~/projects/lapis-sync/scripts/backup.py --files --yes
```

`--files` with neither flag refuses to run.

What gets backed up:

- Every `~/projects/workspace-*` folder, plus `~/projects/lapis-sync/snapshots/`. Use `--root DIR` (repeatable) to pick folders yourself.
- Paths are stored relative to `~/projects`, such as `workspace-7/src/app.ts`.
- Files under `.outputs/` are stored as kind `output`, common config files as `config`, and everything else as `workspace`.

What is skipped:

- Folders: `node_modules`, `.git`, `__pycache__`, `.cache`, `.next`, `.turbo`, `dist`, `build`, `.venv`, `venv` and other caches.
- Secrets: `.env*`, `.ssh`, `secrets/`, keyrings, anything with `chromium` or `cookies` in the name, `Login Data`, `Local State`, `*.pem`, `*.key`, `id_rsa*`, token and credential files, `auth.json`, `.envrc`, password vaults, lists such as `passwords.txt`, `.aws`, `.kube`, `.docker`, `.netrc`, `.npmrc`, `voice.json`.
- `lapis-memory`, the Lapis memory folder, even with `--root`.
- `lapis-face` and `lapis-voice-recovery`, the Voice app folders, even with `--root`.
- A zip, Office file or other binary that holds a known key format. A binary can't be edited safely, so the whole file stays on the Lapis.
- Symlinks, and files larger than `--max-file-mb` (default 10). `--max-files N` caps how many files one run uploads.

Text files are redacted before upload. Known key formats, `Bearer` values, private key blocks, passwords in URLs and values assigned to names like `api_key`, `secret`, `token` or `password` are replaced with `[REDACTED]`. [docs/SECURITY.md](../docs/SECURITY.md#what-the-key-filter-does) has the full list. The hash and the upload both use the redacted text, and the manifest lists each redaction by rule and line. Redaction is pattern based, so read the dry run output for anything it missed. PDFs, `.gz` files and locked zips are saved but marked `not checked`.

### Run it every day

Turn on the timer from **Setup guide → Optional nightly file and settings backup**. Each night around 3:30 AM it runs `backup.py --auto`, which sends settings snapshots, then new and changed files from the same folders as the preview. If Lapis was off, it runs at the next start. It opens no chat and leaves tasks and connectors to the chat sync. Before each run it asks the website whether a backup is due. Turn it on or off, or choose every night, every 3 days or weekly, in **Settings → Device**. Remove the timer with `systemctl --user disable --now lapis-backup.timer`.

Reruns upload only new or changed files. Files you delete on the device stay in the backup.

The device had about 2.2 GB across 30 workspaces, with one at 1.8 GB, and about 1 GB free. The 10 MB cap and the folder excludes keep most of that out. Check the dry run totals before the first upload.

## Restore checklist

Use this after a reset or on a new Lapis.

1. In the dashboard, add a new device and copy its token. Install the scripts and `.env` as above. Then choose **Allow restore** for it on Devices. That lasts one hour, and you can choose it again.
2. Find the old device's slug in the dashboard. Pass it with `--device <slug>` in every command below.
3. See what is in the backup:

   ```sh
   python3 ~/projects/lapis-sync/scripts/restore.py --list --device <slug>
   ```

4. Preview where files will go:

   ```sh
   python3 ~/projects/lapis-sync/scripts/restore.py --dry-run --device <slug>
   ```

   Each line says `new`, `identical`, `overwrite` or `reject`.
5. Restore the files:

   ```sh
   python3 ~/projects/lapis-sync/scripts/restore.py --files --device <slug>
   ```

   Files go under `~/projects` (change it with `--target`). Each download is checked against its sha256. Identical files are skipped. You are asked before any file is overwritten. Add `--yes` to overwrite without asking. Paths that try to leave the target folder are rejected. Add `--workspace <folder-name>` to restore one project folder.
6. Get the settings notes:

   ```sh
   python3 ~/projects/lapis-sync/scripts/restore.py --snapshots --device <slug>
   ```

   This writes `restore/snapshots/*.json`, `restore/scheduler-tasks.json` and `restore/README.txt`. Follow `README.txt` to copy settings back by hand.
7. Enter secrets again in the Lapis app. They are never backed up: Google, GitHub and Notion connections, the ElevenLabs voice key, and WiFi passwords.
8. Recreate scheduled tasks from `scheduler-tasks.json`. Add the Lapis Convex Sync task last.
9. Export old chats:

   ```sh
   python3 ~/projects/lapis-sync/scripts/restore.py --chats --device <slug>
   ```

   This writes `restore/chats-export.json` and `restore/chats-export.md`, one section per session with messages in order. Lapis Heap is read-only, so old chats cannot be put back into Lapis itself. Read and search them in the dashboard or in these files.
10. When everything checks out, archive the old device in the dashboard.

Restored files get mode 644. The backup does not store file modes, so make scripts executable again with `chmod +x` where needed.

## Token safety

- The token goes only in `~/projects/lapis-sync/.env`, with `chmod 600`. Never put it in a prompt, a chat, a scheduled task message or a git repo.
- The scripts never print the token. Error text has `Authorization` headers and `lps_...` values replaced with `[REDACTED]`.
- A device token only uploads. It can read the backup, including other devices', for one hour after you choose **Allow restore** on Devices. A restore command outside that hour gets HTTP 403.
- Chats get the same redaction as files before upload, plus spoken passwords and long random strings. The original batches stay in `outbox/sent/` on the Lapis.
- The scripts close `lapis-sync/` to accounts outside the `lapis` group.
- If a token leaks, revoke the device in the dashboard and add a new one. Revoked tokens get HTTP 401 at once.
- Keep `.env`, `state.json`, `outbox/`, `exports/` and `restore/` out of git.
