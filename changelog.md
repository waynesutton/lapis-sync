# Changelog

## [Unreleased]

### Security

- The key filter now knows Stripe, Resend, Slack, Discord, Google, Notion, ElevenLabs, GitLab, npm, Convex and other key formats, JSON web tokens, passwords in URLs and env file lines. Chats also hide spoken passwords and long random strings.
- Device tokens only upload. **Allow restore** on Devices, Files or Settings lets one read the backup for an hour.
- The server filters settings, scheduled tasks and prompt answers too, and refuses a prompt or task change that holds a key.
- Backups skip password lists, vaults, `auth.json`, `.envrc` and the Lapis memory folder. They look inside zips and leave out any that hold a key. The Sync log lists files that couldn't be checked.
- Backups no longer open `~/.config/lapis-face`, where the Voice app keeps its keys, so face and voice settings are not in the settings snapshot.
- AI agent tokens can have an end date. The default is still none.
- `admin:refilter` applies today's filter to data saved earlier.

### Added

- Docs page on Cloudflare R2 and Amazon S3 as possible file storage. Neither is built or tested with Lapis Sync.
- Docs and UI gallery build for GitHub Pages, published on every push to `main`, with `npm run docs:live` to compare the published copies with the repo.
- README mockup of the dashboard and UI gallery.
- Warning in the docs and setup guide that a Lapis agent can archive chats and delete scheduled task chats from Lapis software v1.2.0.
- Web app design guide in the docs and UI gallery, with a `lapis-webapps` agent skill, a design file and a Python starter app for web apps that run on a Lapis.
- Setup guide warning that archiving the chat behind the sync task stops chat sync, and that restoring the chat leaves the task off.
- Sync instructions no longer contain the confirmation text, so the Lapis agent can't copy it when the setting is off. A quiet run reports a short status instead of a chat message. If an older sync chat keeps replying, recreate the task so it starts in a new chat.
- Silent overnight sync on Lapis by default, with failure notifications on by default and an optional `Sync completed.` confirmation toggle in Settings (off by default).
- Delete a single saved file or chat. Later backups leave it out, and the copy on your Lapis isn’t touched. Settings lists what you deleted, with a button to allow it again.
- Files opens as a list of project folders, each named after the chat that made it. Open one to browse, download it as a zip, or copy a message that tells the Lapis to put it back.
- Image thumbnails and type labels such as md, png and py. Click a file to preview images, Markdown, code, text, audio and video.
- Download all saves the listed folders as one zip, up to 1 GB. The browser builds it.
- `restore.py --workspace <name>` restores a single project folder.
- Tooltips across the dashboard on hover, keyboard focus and tap.
- Optional nightly timer on the Lapis that backs up settings and new or changed files. It opens no chat. Settings has an on/off switch and a choice of every night, every 3 days or weekly.
- Overview shows separate dates for chats, files and settings. One reminder goes out when files stop backing up.
- Connect Claude, ChatGPT, Cursor and other MCP clients to the backup with OAuth or a token. Access is read-only. Settings lists connected agents and disconnects them.

- Device icon previews and downloads in the docs. The shared icons page stays available.

- Searchable docs with shareable URLs, Markdown files, backup guides and 30 gallery examples with Python and Rust.
- A Pamir directory and a check for changes in the official source pages.

- Public docs on the homepage and in the dashboard. The interactive setup guide stays private.
- Device requests keep authorization headers off redirects. Restored files download as attachments.

- Password-only setup. Set `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET` to `off` and the sign-in screen hides Google and shows the password form.
- A create account option on the sign-in screen while `ALLOW_PASSWORD_SIGNUP=true`. It requires a private setup code and an email in `ALLOWED_EMAILS`.
- Optional `VITE_PUBLIC_SITE_URL`, `VITE_GALLERY_URL` and `VITE_LOGIN_NOTE` for share URLs, the external link and the landing page note.

### Security

- Chats get the same key and password redaction as files, on the Lapis, on the server and in agent results.
- The sync folder on the Lapis is closed to accounts outside its group.

### Fixed

- Export instructions now add `--include-file-storage`. Without it, the zip left out backed-up files.
- File downloads save the file instead of opening it in the tab.
- Search and source filters on Files stay inside the open folder.
- Table headings no longer break in the middle of a word.
- Dropdowns and search boxes have room around their icons.
- The device API tells the Lapis to wait 60 seconds before retrying a rate-limited request.

### Changed

- A good file or settings backup no longer clears a failed chat sync.
- Redaction no longer stalls on minified or base64 text.
- `convex/http.ts` now serves the site root so agents can find sign-in details. Device `/api` URLs stay the same. Settings no longer shows the developer-only Convex MCP command, which moved to `docs/MCP.md`.
- README names Lapis Sync as a community app by Wayne Sutton and links to its docs and the official Pamir docs.

- Pinned Official Pamir docs below search in the docs sidebar on desktop and mobile.

- The app is called Lapis Sync everywhere, because Pamir has its own Lapis Cloud. That covers the site, share image, alert emails, docs, agent connection name and device scripts. The repo is now `waynesutton/lapis-sync`. Scheduled task names, file paths and API addresses stay the same.

- `SITE_URL` is optional when Google login is off.
- The landing page, sign-in screen and Settings use neutral copy. No personal names or domains ship in the template.
- The Resend note in Settings explains the free `onboarding@resend.dev` sender.

## 2026-12-20

### Added

- Settings shows the last check-in, last backup, NVMe SSD capacity and shared volume usage. Refresh device requests an early reading. An optional device timer reports sizes every 15 minutes and checks for requests every minute without starting chats or backups.

### Changed

- Overview labels cloud file storage separately from device storage. Last check-in replaces the ten-minute Offline label. Overdue backup warnings use the last successful sync.
- New system snapshots use local filesystem measurements instead of the storage command’s help text.
- Refreshed the signed-in dashboard in light and dark modes with the landing page’s pixel lettering, collapsible navigation, a chat search shortcut and a phone menu.
- Added selectable pixel bars for up to eight chat syncs and links from the weekly chart to each day’s conversations. The mobile sync log shows times, counts and expandable run details.
- Replaced the 1b mark in the browser tab and sign-in page with the Lapis device and Golden Gate Bridge.

### Added

- Added browser and Apple icons, a 1200 × 630 share card and four downloadable device icons. Existing crawler restrictions remain in place.
- A single-screen home page for signed-out visitors with login and an optional external link.
- A line under the landing page links that says who can sign in.
- Google sign-in for verified, approved accounts. Existing password access remains available. New password registration is closed by default.

### Changed

- The home page now says “Private cloud backup for Lapis One”.
- Sync and inbox checks now skip routine chat replies and send queued answers only to the website. Chat backups exclude both scheduled task threads.
