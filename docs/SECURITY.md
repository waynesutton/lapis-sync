# Security

What protects your backup, and what you still have to do yourself.

## Who can sign in

- `ALLOWED_EMAILS` is the only list of people who can get in. It's required: a deploy fails without it, and an empty value lets nobody in.
- `requireOwner` checks the allowlist on every protected request. Removing an address blocks further access. Everyone on the list shares the same device backups.
- Google login is on when `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET` and `SITE_URL` are set. Set both Google values to `off` for a password-only deployment. The sign-in screen asks `access.signInOptions` which methods are on. That query says nothing about which emails are allowed.
- Convex Auth validates Google's response. The app checks the verified email against `ALLOWED_EMAILS` on every Google sign-in. It rejects missing or unverified addresses and mismatches with the linked account.
- Google sign-in reuses an existing password account with the same email. Google-only users have no password form in Settings.
- Password registration requires `ALLOW_PASSWORD_SIGNUP=true`, an approved email and a matching private `PASSWORD_SETUP_CODE` of at least 24 characters. Use a password manager to generate it. Anyone with that code could register an unclaimed approved address. Limit the allowlist during setup and remove both settings after registration.
- The landing page and `/docs` are public. The interactive setup guide, device status and backup data require an approved account. Device API requests use separate bearer tokens.

## Configure Google login

1. In Google Auth Platform, choose External if accounts span organizations. For an app in Testing, add the approved accounts to Test users.
2. Create a Web application client. Register the deployment's `CONVEX_SITE_URL` followed by `/oauth/google/callback` as its redirect URI.
3. Set `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET` in that Convex deployment. Keep both out of the client bundle. Use separate credentials for development.
4. Set `SITE_URL` to the exact frontend origin without a path. Set `ALLOWED_EMAILS` to the comma-separated list of permitted addresses. The backend checks this list even if Google lets someone else through the consent screen.
5. Deploy the backend, then the frontend. Open `/signin` on that origin and choose **Continue with Google**.

## Secrets and the repo

- Backend secrets live only on the Convex deployment, set with `npx convex env set`. That covers Google credentials, `RESEND_API_KEY` and the allowlist.
- The optional alert webhook URL is the exception. It's saved in the database as you typed it, and anyone holding a Slack or Discord webhook URL can post to that channel.
- `.gitignore` covers `.env`, `.env.local` and every `.env.*` file except the two examples. Never force-add them.
- `VITE_` variables are compiled into the public site. Never put a secret in one.
- Deploy keys (`CONVEX_DEPLOY_KEY`) give full write access. Keep them in your CI secret store, never in the repo.
- Anyone on your Convex team can read the data in the dashboard. Keep the team to people you trust.

## Device tokens

- `lps_` plus 32 random bytes, base64url. Shown once in the UI. Only the SHA-256 hash and a 12-character prefix are stored.
- One token per device. Rotate or revoke from Devices. Revoked tokens get 401 on the next request.
- A token can only call `/api/sync/*`. It can't sign in to the UI or reach Convex admin APIs.
- Day to day, a token uploads. It can also fetch its own queued prompts and task changes, its counts, and the names and hashes of its own files, which the nightly backup compares. It can't read saved chats, file contents or settings.
- To restore, choose **Allow restore** for that device on Devices. For one hour its token can read every device's backup, so a new Lapis can restore an old one. **Stop restore**, rotating or revoking the token ends it early.
- On the device: `~/projects/lapis-sync/.env` with `chmod 600`. The Lapis agent runs as the same user, so it can read this file. Scripts never print the token and redact `Authorization` headers and `lps_` strings from errors.

## What the key filter does

The filter runs on the Lapis before upload. The server runs it again on chats, chat titles, settings snapshots, scheduled tasks and prompt answers, in case a Lapis has older scripts. It replaces what it finds with `[REDACTED]`.

- Known key formats: OpenAI, Anthropic, GitHub, AWS, Stripe, Resend, Slack, Discord, Google, Notion, ElevenLabs, GitLab, npm, Hugging Face, SendGrid, Telegram, Convex deploy keys and more. Also JSON web tokens, `Bearer` and `Basic` headers, private key blocks and passwords inside URLs.
- Values assigned to a name such as `api_key`, `token` or `password`, and `ALL_CAPS=value` lines from env files with names such as `DB_PASS` or `SESSION_COOKIE`.
- In chats, titles, tasks and answers only: phrases such as "the wifi password is" followed by a value with a digit, and unlabeled random strings of 32 characters or more. These are guesses, so files don't get them. A wrong guess would break the restored copy.

Prompts and task changes you type on the site are refused if they hold a key, because hiding part of one would make the Lapis do the wrong thing.

Whole files the backup skips:

- `.env*`, `.envrc`, `*.pem`, `*.key`, `id_rsa*`, `auth.json`, token and credential files, password vaults, and lists such as `passwords.txt` or `api-keys.md`.
- `.ssh`, `.aws`, `.kube`, `.docker`, `.git`, `secrets/`, keyrings, browser profiles and cookies.
- `lapis-memory`, the Lapis memory folder, even if you pass it with `--root`.
- `lapis-face` and `lapis-voice-recovery`, where the Voice app keeps its keys, notes and drafts. The backup never opens them.
- A zip, Word or Excel file, or another binary, that holds a known key format or a secret file.

The manifest and the Sync log give the reason for each one.

### What it can't catch

- A password with nothing around it that says so, or a plain hex key with no label. It looks the same as a commit hash.
- Anything in a picture, audio or video.
- PDFs, `.gz`, `.7z` and similar files, and zips with a password. They're saved, and the Sync log lists them as not checked.

Keep keys in a password manager and out of chats. Run `--files --dry-run` and read the manifest before the first real upload.

### Settings and connectors

Settings snapshots come from `~/.config/lapis/selection.json`, hardware readings and notes the Lapis agent writes. Any value under a name such as `token`, `password`, `cookie` or `agent_id` is dropped. Connector snapshots carry account labels and status, never OAuth tokens.

### Clean up older data

Data saved before a rule existed keeps its original text. Count what today's filter would change, then apply it:

```bash
npx convex run admin:refilter '{"apply":false}' --prod
npx convex run admin:refilter '{"apply":true}' --prod
```

It prints counts, never the text. Files aren't covered. The next nightly backup replaces any text file the filter now changes, but a file that's now skipped stays saved until you delete it in Files.

## Server-side guards

- Bodies over 2 MB get 413. Bad shapes get 422. Paths with `..`, a leading `/` or `~`, or backslashes are rejected.
- Uploaded files are measured from storage, not trusted from the client, and deleted if over the cap.
- 120 requests per minute per device.
- No endpoint runs arbitrary queries or functions.

## File downloads

The UI asks for a storage URL only when you click Download. Convex storage URLs work for anyone who has them until the file is deleted, so don't paste them anywhere.

## Coding agents

Agents connect at `/mcp` with OAuth (PKCE, rotating refresh tokens) or a token you create in Settings. Tokens are stored as hashes. Every tool is read-only and rechecks `ALLOWED_EMAILS` on each call. A token lasts until you disconnect it, unless you pick an end date of 30 days, 90 days or 1 year when you create it, and MCP calls have no rate limit of their own yet.

The approval page refuses to load inside a frame and labels agent names as unverified. If you didn't start the connection, deny it. See [MCP.md](MCP.md).

Convex's command-line MCP server is separate. Use it on dev only, and never pass `--dangerously-enable-production-deployments`.

## Deleting data

- One file or chat: choose Delete on it in the dashboard. The file's bytes go at once, so its storage URL stops working. A chat's messages are cleared in the seconds after. The server keeps the file's path or the chat's ID and start date, so the next backup can't add it again. It doesn't keep the chat's title. Settings lists these and can allow them again.
- Deleting here doesn't touch the Lapis, including the chat batches it keeps in `outbox/sent/`. Exports you made earlier still hold the item too.
- One device: revoke it, then delete its rows in the dashboard. Remove in the UI only works on a device with no backed-up chats or files, so a misclick can't wipe a backup.
- Everything: `npx convex export --prod --include-file-storage --path lapis-sync-backup.zip` first if you want a copy, then delete the project in the Convex dashboard.
