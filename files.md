# Lapis Sync files

## App icon and downloads

- `index.html` sets crawler rules and share metadata for `public/lapis-sync-og.png`.
- `public/favicon.ico` and `public/apple-touch-icon.png` support browser tabs and home screens.
- `docs/cloud/device-icons.md` supplies previews and downloads to `src/pages/DocArticle.tsx`. The shared page at `public/icons.html` still offers four PNG and SVG pairs and their ZIP in `public/icons/`.

- `public/favicon.svg` is the browser and sign-in icon. `public/lapis-sync.png` is the 512 px app icon.

## Silent device check-in

- `device/checkin.py` measures the shared data volume and detects the capacity of its NVMe member. `device/backup.py` uses the same measurements for new system snapshots.
- `device/lapis-check-in.timer` and `device/lapis-check-in.service` poll for refresh requests without a chat. `scripts/copy-device.mjs` publishes them.
- `convex/schema.ts`, `convex/devices.ts` and `convex/http.ts` store one reading and one pending request per device, with separate owner and device authentication.
- `src/components/DeviceSettings.tsx` shows check-in, backup and storage details in Settings. `src/lib/format.ts` formats decimal drive sizes.
- `scripts/check-in.test.mjs` exercises the routes, auth, polling, refresh, retry delays and backup isolation.

## Nightly file and settings backup

- `device/lapis-backup.timer` and `device/lapis-backup.service` run `device/backup.py --auto` at night. `convex/devices.ts` answers whether a run is due.
- `src/components/NightlyBackup.tsx` holds the on/off switch and frequency in Settings. `convex/lib/schedule.ts` has the due and late rules.
- `convex/lib/redact.ts` mirrors the redaction rules in `device/lapis_common.py`. `scripts/redact.test.mjs` keeps them equal and checks which files `backup.py` skips.
- `src/components/AllowRestore.tsx` opens restores for one hour, on Devices, Files and Settings. `convex/http.ts` refuses reads outside it.

## Signed-in dashboard

- `src/components/Layout.tsx` renders the compact VT323 wordmark, chat search, desktop sidebar and phone menu.
- `src/main.tsx` loads `src/index.css` for shared styles and `src/dashboard.css` for the signed-in theme, controls, charts, tables and responsive layouts.
- `public/fonts/` contains DM Sans regular and bold with the SIL Open Font License.
- `src/pages/Overview.tsx` shows status, the reported device schedule, recent chats, storage and run history. `src/components/LapisScreen.tsx` plots the latest eight chat syncs and opens individual run details.
- `src/pages/Weekly.tsx` links activity bars to daily chats. `src/pages/SyncLog.tsx` expands detailed results for each run.
- `src/components/ui.tsx` contains shared status labels and dialogs. `src/pages/Chats.tsx`, `Connectors.tsx` and `Guide.tsx` present the chat list, device connections and setup steps.

## Files and previews

- `src/pages/Files.tsx` lists project folders and files, with search, filters, zip downloads and the restore message. The URL holds the open folder and filters.
- `src/components/FilePreview.tsx` draws thumbnails, type labels and the preview dialog. `src/lib/files.ts` picks the type and fetches the bytes. Storage links never reach the page markup.
- `src/lib/zip.ts` writes zips in the browser without a package.
- `src/components/Tooltip.tsx` is the one tooltip for the app. Put `data-tip` on an element, or use `InfoTip` beside a word.
- `scripts/files.test.mjs` covers file types, folder names, the restore message and the zip format.

## Deleting from the backup

- `convex/deletions.ts` deletes one file or chat and remembers it in the `deletions` table. `convex/ingest.ts` checks that table on every upload.
- `device/backup.py` asks for deleted paths first, so it doesn't upload files the server would turn away.
- `src/components/DeletedItems.tsx` is the list in Settings. The buttons are in `src/pages/Files.tsx`, `FilePreview.tsx` and `ChatDetail.tsx`.

## AI agent access (MCP)

- `convex/agentTokens.ts` creates agent tokens with an optional end date and disconnects them when it comes.
- `convex/mcp.ts` defines the six read-only tools, their permissions, and the approval, connection and token functions. `convex/mcpTools.ts` holds the internal queries behind them and rechecks the allowlist.
- `convex/http.ts` serves `/mcp`, `/.well-known`, the device API under `/api` and the static site.
- `src/pages/Connect.tsx` is the approval page. `src/components/AgentAccess.tsx` is the Settings section.
- `scripts/mcp.test.mjs` checks tools and routes. `scripts/mcp-e2e.mjs` runs the live OAuth and token flow on dev.

## Public landing page

- `src/App.tsx` routes signed-out visits to `/` to the landing page. Signed-in owners still see the overview.
- `src/pages/Landing.tsx` links to login, the docs and the UI gallery. Forks can add an external resource.
- `src/lib/siteConfig.ts` reads the optional `VITE_GALLERY_URL` and `VITE_LOGIN_NOTE`. `vite.config.ts` adds absolute share URLs when `VITE_PUBLIC_SITE_URL` is set.
- `src/pages/landing.css` positions the text around the device on desktop and above and below it on phones.
- `public/landing/` contains two generated Lapis One images, the VT323 font and its SIL Open Font License.

## Sign-in

- `convex/convex.config.ts` mounts the Google callback. `convex/auth.ts` sets the allowed return origin.
- `convex/users.ts` and `convex/lib/google.ts` validate the email and match existing accounts.
- `convex/lib/owner.ts` checks access for each protected request.
- `src/pages/Docs.tsx` renders public search, the pinned Pamir link, guide navigation, screen previews and the gallery. `src/pages/DocArticle.tsx` renders Markdown, anchors and code samples. `src/pages/docs.css` styles light, dark and mobile layouts.
- `docs/cloud/*.md` supplies the public pages and raw Markdown emitted by `vite.config.ts`. The index defines navigation. `public/docs/screens/` holds the simulated 1-bit frames.
- `skills/lapis-webapps/` holds the agent skill and the only copy of the web app design file. `vite.config.ts` serves both files under `/docs/`, `docs/cloud/webapps.md` explains how to use them and `src/pages/Docs.tsx` shows the design file on that page.
- `scripts/check-pamir.mjs` compares the official index and full reference against `docs/pamir.json`. Accepting a review updates the fingerprints and official directory.
- `scripts/cloud-docs.test.mjs` checks the public page index, internal links, code languages and frame dimensions.
- `pages.html` and `src/pages.tsx` are the docs-only site for GitHub Pages. They reuse `src/pages/Docs.tsx` without Convex. `src/lib/docsSite.ts` prefixes paths with the repo folder. `scripts/docs-site.mjs` writes one HTML file per page, and `scripts/docs-site.test.mjs` checks that build.
- `.github/workflows/docs.yml` publishes that build on every push to `main` when the repo has Pages turned on.
- `scripts/check-live-docs.mjs` compares the published docs with `docs/cloud/`.
- `docs/images/lapis-sync-mockup.webp` is the README image. It shows the real UI with sample data.
- `src/pages/SignIn.tsx` shows Google login when it is configured, the password form, and account creation when registration and a private setup code are configured.
- `convex/access.ts` `signInOptions` tells the sign-in screen which options are on.
- `scripts/google-login.test.mjs` tests the access rules with local fixtures.

## Quiet sync

- `device/sync_prompt.md` filters internal chats and runs the backup. `device/device_prompt.md` sends queued results to the website.
- `src/lib/lapisChat.ts` shares the quiet instructions used by `src/pages/Guide.tsx` and `src/components/SyncSchedule.tsx`.
- `scripts/quiet-sync.test.mjs` runs both backup queries against sample chats in memory.
