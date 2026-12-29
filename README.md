# Lapis Sync

![The Lapis Sync dashboard in a browser, showing sync history and recent chats, beside the UI gallery on a phone. Sample data.](docs/images/lapis-sync-mockup.webp)

[Lapis Sync](https://github.com/waynesutton/lapis-sync) is a community app by [Wayne Sutton](https://github.com/waynesutton). It isn't made by, affiliated with or supported by the official Pamir team. Pamir's own [Lapis Cloud](https://docs.pamir.ai/) is the account and AI model balance in the Lapis app. This project has nothing to do with it.

[Lapis Sync docs](https://waynesutton.github.io/lapis-sync/docs) · [UI gallery](https://waynesutton.github.io/lapis-sync/docs/gallery) · [Official Pamir docs](https://docs.pamir.ai/)

Back up a Lapis One to your own Convex deployment: visible chats, workspace files, redacted settings, scheduler tasks and connector inventory, with a private web UI to search and restore them.

Lapis Heap stays the source of truth. Convex is an off-device mirror you can search, export and restore from. If your Lapis loses its connection during a sync, unsent chats stay on the device and upload on the next one.

```text
Lapis One                                   Your Convex deployment
 Heap (via agent chat) ─┐                   ┌────────────────────────────────┐
 ~/projects files ──────┼── push.py ───────▶│ /api/sync/*  (device token)    │
 settings snapshots ────┤   backup.py       │ tables + file storage          │
 connectors, tasks ─────┘   restore.py ◀────│ Convex Auth (allowlisted)      │
                                            │ React UI on static hosting     │
                                            └────────────────────────────────┘
```

Fork this template and deploy it to your Convex account. Anyone can read the docs or browse the [UI gallery](https://waynesutton.github.io/lapis-sync/docs/gallery). The dashboard and interactive setup guide require an approved account. All approved users share the same backups.

## What you get

- Chats: every visible session and message from Lapis Heap, full-text search, transcript view.
- Files: workspace files and `.outputs` deliverables, secrets skipped and text redacted before upload, deduped by SHA-256.
- Device: redacted settings and system snapshots, scheduler tasks, Google, GitHub and Notion connector status.
- Restore: `restore.py` pulls files, settings and a chat export onto a reset or new Lapis.
- Alerts: an in-app reminder when a device hasn't synced in 5 days (you can change it) and on sync failures. Email through Resend is optional.
- AI agents: connect Claude, ChatGPT, Cursor or another MCP client with OAuth or a token. Read-only. See [docs/MCP.md](docs/MCP.md).
- Access: Google sign-in, password sign-in, or both. Either way only emails in `ALLOWED_EMAILS` get in. Devices use separate per-device tokens.

## Fork setup (about 15 minutes)

You need Node 20 or newer and a free Convex account.

1. Fork this repo on GitHub, clone your fork, and install:
   ```bash
   npm install
   npx convex login
   ```
2. Create your dev deployment:
   ```bash
   npx convex dev --once --configure new --dev-deployment cloud --project lapis-sync
   ```
   This writes `.env.local` with your deployment URL. It's gitignored. Keep it that way.
3. Set your allowlist. Use your real email. Add more, separated by commas, only for people who should see the backup:
   ```bash
   npx convex env set ALLOWED_EMAILS "you@example.com"
   ```
4. Pick a login method and set its variables. See [Choose how you sign in](#choose-how-you-sign-in) below.
5. Push the backend, then put the site on your dev deployment:
   ```bash
   npx convex dev --once
   npm run upload:dev
   ```
   It prints `https://<deployment>.convex.site`. Open it and sign in.
6. Open Devices, add your Lapis, and copy the two `.env` lines it shows once.
7. On the Lapis, follow [device/README.md](device/README.md) or the Setup guide in the app: save the `.env` with `chmod 600`, copy the scripts, review the first sync instructions and choose your schedule.
8. Run `backup.py --settings`, then `backup.py --files --dry-run`, check the manifest, then `--files --yes`.
9. Check Overview, Chats, Files and Snapshots in the UI. The backup counts only once you've seen your data there.

For day-to-day UI work, run `npx convex dev` and `npm run dev` side by side.

## Choose how you sign in

The deploy needs `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET` set to something, because the Google login component is always installed. Set them to real Google credentials, or to the word `off` to turn Google login off. The sign-in screen shows only what you turned on.

### Option A: password only (fastest)

Generate a random setup code of at least 24 characters with a password manager. Save it as `PASSWORD_SETUP_CODE` in the Convex dashboard for this deployment. Keep it private. It allows registration for any unclaimed address on the allowlist. Start with only your own email.

```bash
npx convex env set AUTH_GOOGLE_CLIENT_ID off
npx convex env set AUTH_GOOGLE_CLIENT_SECRET off
npx convex env set ALLOW_PASSWORD_SIGNUP true
npx convex dev --once
```

Open `/signin`, choose **First time here? Create an account**, and enter your approved email, private setup code and a separate password of at least 10 characters. Close registration right away.

```bash
npx convex env remove ALLOW_PASSWORD_SIGNUP
npx convex env remove PASSWORD_SETUP_CODE
```

Sign-up only accepts allowlisted emails, and an email can only be registered once. It doesn't check that you own the inbox, so don't leave sign-up open with an email on the list that hasn't registered yet.

### Option B: Google login

1. In Google Auth Platform, create an OAuth client of type Web application. While the app is in Testing, add each allowlisted account under Test users.
2. Register this redirect URI, using your deployment's site URL:
   ```text
   https://<deployment>.convex.site/oauth/google/callback
   ```
3. Set the credentials and the frontend origin on the deployment:
   ```bash
   npx convex env set AUTH_GOOGLE_CLIENT_ID "<client ID from Google>"
   npx convex env set AUTH_GOOGLE_CLIENT_SECRET "<client secret from Google>"
   npx convex env set SITE_URL "https://<deployment>.convex.site"
   npx convex dev --once
   ```
   `SITE_URL` is the exact origin you open the site from, with no path. Use `http://localhost:5173` while you work against `npm run dev`.
4. Open `/signin` and choose **Continue with Google**.

To use both, create your password account first, close registration, then enable Google. A Google sign-in reuses the password account with the same email. More detail in [docs/SECURITY.md](docs/SECURITY.md#configure-google-login).

## Lock it down

Your Convex deployment is on the public internet. These are what keep it yours.

- `ALLOWED_EMAILS` is required. A deploy fails without it, and an empty list lets nobody in. Protected dashboard functions check the signed-in email against it on every request, so removing an address cuts access right away.
- Close password sign-up after you create your account: `npx convex env remove ALLOW_PASSWORD_SIGNUP`.
- Keep Google in Testing with only your accounts as test users, or keep the consent screen limited to your organization. The allowlist still blocks anyone else who gets through.
- Device tokens are shown once and stored as a hash. A token only uploads until you choose **Allow restore** on Devices, which lets it read the backup for one hour. Revoke a lost device there too.
- Never commit secrets. `.env`, `.env.local` and every other `.env.*` file except the examples are gitignored. Don't paste deploy keys, Google secrets, Resend keys or device tokens into issues, docs or commits.
- Keep your Convex team to people you trust. Anyone on the team can read the data in the dashboard, whatever the allowlist says.
- Use separate Google credentials and device tokens for dev and production.

The full model is in [docs/SECURITY.md](docs/SECURITY.md).

## Email alerts with Resend (optional)

In-app alerts work with no setup. To also get an email when a reminder or sync failure fires:

1. Sign up for Resend on the free plan and create an API key.
2. Add it to your deployment:
   ```bash
   npx convex env set RESEND_API_KEY "<your Resend API key>"
   ```
3. In the app, open Settings, turn on alerts, and enter the email you signed up to Resend with.

Without a custom domain, mail comes from `onboarding@resend.dev`, and Resend only delivers it to your own Resend account email. To send from your domain or to another address, verify the domain in Resend, then:

```bash
npx convex env set RESEND_FROM "Lapis Sync <alerts@yourdomain.com>"
```

## Going to production

Set every variable again on production. Dev and production don't share env vars.

```bash
npx convex env set ALLOWED_EMAILS "you@example.com" --prod
npx convex env set AUTH_GOOGLE_CLIENT_ID off --prod
npx convex env set AUTH_GOOGLE_CLIENT_SECRET off --prod
npm run deploy
```

For Google login on production, register the production `convex.site` callback URL, and set production Google credentials and `SITE_URL` with `--prod` instead of `off`. For password login, set a fresh `PASSWORD_SETUP_CODE` and `ALLOW_PASSWORD_SIGNUP=true` in the production dashboard, create your account and remove both settings.

`npm run deploy` deploys the backend to production, then builds the UI against production and uploads it. It skips the confirm prompt, so check you mean production first. Then create a new device token on the production site, update the Lapis `.env`, and run one push to confirm.

## Environment variables

Set backend variables with `npx convex env set NAME value` (add `--prod` for production). Never put them in the repo.

| Where | Name | Required | What it does |
| --- | --- | --- | --- |
| Convex deployment | `ALLOWED_EMAILS` | yes | Comma-separated emails allowed to sign up and sign in. Checked on every request. |
| Convex deployment | `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET` | yes | Google web client credentials, or `off` for password only. |
| Convex deployment | `SITE_URL` | for Google | Frontend origin allowed to receive the Google sign-in response. Also linked in alert emails, and where agents send you to approve access. |
| Convex deployment | `PASSWORD_SETUP_CODE` | During registration | Private random code of at least 24 characters. Remove it after registration. |
| Convex deployment | `ALLOW_PASSWORD_SIGNUP` | no | `true` opens password sign-up for allowlisted emails. Remove it after you sign up. |
| Convex deployment | `RESEND_API_KEY` | no | Sends alert emails through Resend. |
| Convex deployment | `RESEND_FROM` | no | Sender for alert emails. Default `Lapis Sync <onboarding@resend.dev>`. |
| Convex deployment | `MAX_FILE_BYTES` | no | Per-file upload cap in bytes. Default 10485760 (10 MB). |
| `.env.local` (written by `convex dev`) | `VITE_CONVEX_URL`, `VITE_CONVEX_SITE_URL` | yes | Where the UI connects. |
| `.env.local` | `VITE_PUBLIC_SITE_URL` | no | Your site origin, for share previews and a canonical link. |
| `.env.local` | `VITE_GALLERY_URL` | no | Optional More resources link for forks. The original gallery URL now uses the built-in gallery. |
| `.env.local` | `VITE_LOGIN_NOTE` | no | The line under the landing page buttons. |
| Lapis `~/projects/lapis-sync/.env` | `CONVEX_HTTP_URL`, `LAPIS_SYNC_TOKEN` | yes | Device sync endpoint and token. `chmod 600`. Never commit. |

The `VITE_` values end up in the public site bundle. Don't put secrets in them.

## Costs and limits

The Convex free plan includes about 0.5 GB of database storage and 1 GB of file storage. Chats and snapshots are small. Files are not: a Lapis with 2.2 GB of workspaces won't fit, so `backup.py` caps each file at 10 MB, skips caches, build output and media, and lets you choose roots. Upgrade to a paid plan if you want everything. Check current pricing on convex.dev before you upload large trees.

### Other file storage (not tested)

Files go to Convex file storage by default. Two Convex components could keep them in your own bucket instead:

- [Cloudflare R2](https://www.convex.dev/components/cloudflare-r2) (`@convex-dev/r2`)
- [Convex S3](https://www.convex.dev/components/hasoo/convex-s3) (`@hasoo/convex-s3`) for Amazon S3 and S3-compatible services

Neither is installed or tested with Lapis Sync, and both need code changes to uploads, downloads, deletes and restore. Chats, settings and search stay in Convex either way. See [File storage options](https://waynesutton.github.io/lapis-sync/docs/storage) for what would change.

## Export, delete and restore

- Full export of everything in the deployment: `npx convex export --prod --include-file-storage --path lapis-sync-backup.zip`. Leave out `--prod` for your dev deployment. Without `--include-file-storage`, the zip has no files.
- Download a project folder, or every folder, as a zip from Files. **Restore to Lapis** on a folder copies a message that puts its missing files back.
- Restore onto a Lapis: choose **Allow restore** on Devices, then see the checklist in Settings in the UI and in [device/README.md](device/README.md). Lapis Heap is read-only, so chats come back as `chats-export.md` and `.json` files plus this UI, not as a re-import.
- Delete one file or chat from the dashboard. Your Lapis keeps its own copy, and new backups leave it out until you allow it again in Settings.
- Delete everything: delete the project in the Convex dashboard.

## Troubleshooting

- Deploy fails with a missing env var: set `ALLOWED_EMAILS`, `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET` on that deployment first. Use `off` for the Google pair if you don't want Google.
- No Google button: Google is set to `off`, or `SITE_URL` isn't set.
- No create account option: check that `ALLOW_PASSWORD_SIGNUP=true` and `PASSWORD_SETUP_CODE` has at least 24 characters on that deployment.
- "This email can't create an account here": the email isn't in `ALLOWED_EMAILS`.
- Google login fails: check the registered callback URI, `SITE_URL`, the test users and the allowlist.
- Signed in but see No access: your email was removed from `ALLOWED_EMAILS`.
- No alert emails: check `RESEND_API_KEY`, and that the alert email matches your Resend account email if you haven't set `RESEND_FROM`.
- Device gets 401: the token was rotated or revoked. Rotate it on Devices and update the Lapis `.env`.
- Device gets 413: a request was over 2 MB or a file over the cap. `push.py` splits batches; raise `MAX_FILE_BYTES` if you need bigger files.

## Build web apps for your Lapis

[skills/lapis-webapps](skills/lapis-webapps) is an agent skill for web apps that run on a Lapis and open on your phone from **Settings > Web apps**. Its [design file](skills/lapis-webapps/DESIGN.md) has the Lapis Sync look, the Lapis runtime and security rules, and a starter app that needs only Python. You don't need to deploy Lapis Sync to use it.

1. You: Open **Terminal** in the Lapis app and run this command.
   ```bash
   mkdir -p ~/.agents/skills/lapis-webapps && cd ~/.agents/skills/lapis-webapps && curl -fsSO https://raw.githubusercontent.com/waynesutton/lapis-sync/main/skills/lapis-webapps/SKILL.md && curl -fsSO https://raw.githubusercontent.com/waynesutton/lapis-sync/main/skills/lapis-webapps/DESIGN.md && ls -l
   ```
2. You: Start a new chat and send: `Use the lapis-webapps skill in ~/.agents/skills/lapis-webapps. Build me a small web app that keeps a shopping list.`
3. Agent: Build the app, start it and tell you its name and port.
4. You: Open it from **Settings > Web apps**.

To try it without installing, attach `DESIGN.md` to a Lapis chat. The [web app design guide](https://waynesutton.github.io/lapis-sync/docs/webapps) covers updates, changing the look and fixes for common problems.

## Public docs

The docs are on [GitHub Pages](https://waynesutton.github.io/lapis-sync/docs), with the [UI gallery](https://waynesutton.github.io/lapis-sync/docs/gallery). `.github/workflows/docs.yml` builds them from `docs/cloud/` and the app's own docs pages on every push to `main`, so they share one source and one design. The Pages copy has no backend or sign-in.

To publish them from your fork, open **Settings > Pages** and choose **GitHub Actions** as the source. Then open **Actions** and run the **Docs** workflow. It builds for your own address. Until you do that, the workflow skips itself.

Each deployment also serves its own `/docs` and [Markdown index](docs/cloud/index.md) at `/docs.md`. Every topic has a raw link, such as `/docs/buttons.md`. The gallery shows simulated 1-bit frames. The original device scheduler names and script paths stay the same.

Edit public articles in `docs/cloud/`. Add links to the article and its Markdown file in `index.md`. Run `node --test scripts/cloud-docs.test.mjs scripts/docs-site.test.mjs` to check the index, links, screen assets and Pages build. A push updates GitHub Pages. Your own site updates when you deploy, so check both with `npm run docs:live -- <Pages address> <your site>`.

Run `npm run docs:check` to compare the [Pamir index](https://docs.pamir.ai/llms.txt) and individual pages in its [full reference](https://docs.pamir.ai/llms-full.txt) with the last review. If a page changed, review the source and revise the affected guides. Run `node scripts/check-pamir.mjs --accept` after that review to refresh the directory and fingerprints. The check never publishes changes.

## More docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): sync protocol, idempotency, routes
- [docs/SCHEMA.md](docs/SCHEMA.md): tables and indexes
- [docs/SECURITY.md](docs/SECURITY.md): auth, tokens, redaction
- [docs/MCP.md](docs/MCP.md): connect AI agents with OAuth or a token
- [skills/lapis-webapps](skills/lapis-webapps): agent skill and design file for Lapis web apps
- [device/README.md](device/README.md): device scripts, install and restore

## Stack

React, Vite and TypeScript, Convex, Convex Auth (Google and username and password), `@convex-dev/static-hosting`, `@convex-dev/mcp`, react-router-dom, lucide-react. Device scripts are Python 3 standard library.

MIT licensed. See [LICENSE](LICENSE).
