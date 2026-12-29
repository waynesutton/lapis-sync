import { useEffect, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useQuery } from "convex/react";
import { Globe, Laptop, Monitor } from "lucide-react";
import syncPrompt from "../../device/sync_prompt.md?raw";
import { api } from "../../convex/_generated/api";
import { CodeBlock, CopyButton, LapisMessage, Note, PageHead } from "../components/ui";
import { SITE_URL } from "../lib/siteUrl";
import { APPLY_MESSAGE, DAILY_BACKUP_COMMAND, INSTALL_COMMAND, SYNC_MESSAGE, lapisChatMessage } from "../lib/lapisChat";
import { SyncSchedule } from "../components/SyncSchedule";

type Where = "site" | "lapis-chat" | "site-then-lapis" | "mac";

const WHERE: Record<Where, { label: string; icon: typeof Globe }> = {
  site: { label: "This website", icon: Globe },
  "lapis-chat": { label: "Lapis app: new chat", icon: Monitor },
  "site-then-lapis": { label: "This website, then the Lapis app", icon: Globe },
  mac: { label: "Your Mac: Terminal", icon: Laptop },
};

function Step({ n, title, where, done, children }: { n: number; title: string; where: Where; done?: boolean; children: ReactNode }) {
  const W = WHERE[where];
  return (
    <section className="panel step" aria-labelledby={`step-${n}`}>
      <div className="step-head">
        <span className={`step-num ${done ? "done" : ""}`} aria-hidden="true">
          {done ? "✓" : n}
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 id={`step-${n}`}>
            <span className="sr-only">Step {n}: </span>
            {title}
          </h2>
          <span className={`where where-${where.split("-")[0]}`}>
            <W.icon size={12} aria-hidden="true" /> {W.label}
          </span>
          {done && (
            <span className="pill ok" style={{ marginLeft: 8 }}>
              DONE
            </span>
          )}
        </div>
      </div>
      <div className="step-body">{children}</div>
    </section>
  );
}

function Expect({ children }: { children: ReactNode }) {
  return (
    <p className="expect">
      <strong>You should see:</strong> {children}
    </p>
  );
}

/** A shell command, wrapped as a Lapis chat message, with a Copy button. */
function LapisCommand({ cmd }: { cmd: string }) {
  return (
    <>
      <p className="small muted">Start a new chat in the Lapis app, paste this, and send it.</p>
      <CodeBlock code={lapisChatMessage(cmd)} />
    </>
  );
}

export function Guide() {
  const devices = useQuery(api.devices.list);
  const stats = useQuery(api.dashboard.stats);
  const device = devices?.find((d) => !d.revokedAt);
  const snapshots = useQuery(api.device.latestSnapshots, device ? { deviceId: device._id } : "skip");
  const hasDevice = !!device;
  // The Lapis has called the server at least once, so the scripts and token are in place.
  const connected = !!device?.lastSeenAt;
  const synced = !!stats?.sessions;
  const scheduled = device?.syncEvery !== undefined;
  const hasSettings = !!snapshots?.length;
  const hasFiles = !!stats?.files;

  // Steps 1 to 11 tick themselves off from what the Lapis has sent.
  const tracked = [true, hasDevice, connected, connected, connected, synced, synced, scheduled, hasSettings, hasFiles, hasFiles];
  const doneCount = tracked.filter(Boolean).length;
  const nextStep = tracked.findIndex((d) => !d) + 1;
  const { hash } = useLocation();

  // Links like /guide#step-8 jump to that step once the page has rendered.
  useEffect(() => {
    if (!hash) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [hash]);

  const install = INSTALL_COMMAND;

  return (
    <>
      <PageHead
        eyebrow="Start here"
        title="Setup guide"
        sub="Back up your Lapis in 13 steps, in order. Each step says where to do it. Click Copy, paste it in a Lapis chat, send."
      />

      <div className="stack" style={{ marginBottom: 20 }}>
        <Note>
          You'll switch between <strong>this website</strong> and the <strong>Lapis app</strong>. You don't need a terminal on the Lapis:
          each Lapis step is a chat message that asks the Lapis to run the commands for you. Every one starts with{" "}
          <code>[[LAPIS_SYNC_INTERNAL]]</code>, which keeps that chat out of your backup. Leave that line in. Always use the Copy button:
          selecting the text by hand can drop part of it.
        </Note>
        <section className="panel guide-progress" aria-label="Your progress">
          <div className="row spread">
            <div>
              <strong>{doneCount} of 11</strong> setup steps done
              <div className="small muted">Steps tick themselves off as your Lapis reports in. Steps 12 and 13 are optional safety copies.</div>
            </div>
            {nextStep > 0 ? (
              <a className="btn primary" href={`#step-${nextStep}`} onClick={(e) => {
                  e.preventDefault();
                  document.getElementById(`step-${nextStep}`)?.scrollIntoView({ block: "start", behavior: "smooth" });
                }}
              >
                Go to step {nextStep}
              </a>
            ) : (
              <span className="pill ok">ALL SET</span>
            )}
          </div>
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={11} aria-valuenow={doneCount} aria-label="Setup steps done">
            <span style={{ width: `${(doneCount / 11) * 100}%` }} />
          </div>
        </section>
      </div>

      <div className="stack">
        <h2 className="phase">Part 1. Connect your Lapis</h2>

        <Step n={1} title="Sign in" where="site" done>
          <p>
            You're signed in. Bookmark <code>{SITE_URL}</code>.
          </p>
        </Step>

        <Step n={2} title="Add your Lapis and get its token" where="site" done={hasDevice}>
          <ol>
            <li>
              Open <Link to="/devices">Devices and tokens</Link> (left menu).
            </li>
            <li>
              Click <strong>Add device</strong>. Keep the name <em>Lapis One</em>. Click <strong>Create device and token</strong>.
            </li>
            <li>
              A box opens with a message that holds your token. Leave that box open. It's shown only once. You'll copy it in step 4.
            </li>
          </ol>
          <Expect>a row named Lapis One with the status NEVER SYNCED.</Expect>
        </Step>

        <Step n={3} title="Install the sync scripts" where="lapis-chat" done={connected}>
          <p>This downloads the eight sync files from this website onto the Lapis.</p>
          <LapisCommand cmd={install} />
          <Expect>
            the Lapis lists eight files: <code>backup.py checkin.py device_prompt.md lapis_common.py push.py restore.py sync_prompt.md tasks.py</code>.
          </Expect>
        </Step>

        <Step n={4} title="Save your token on the Lapis" where="lapis-chat" done={connected}>
          <ol>
            <li>Go back to the token box from step 2 and click its Copy button.</li>
            <li>Start a new chat in the Lapis app, paste, and send.</li>
            <li>
              Back here, click <strong>I saved it</strong> to close the box.
            </li>
          </ol>
          <p className="small muted">
            Closed the box already? On Devices, click <strong>Rotate</strong> next to Lapis One. You get a new token box.
          </p>
          <Expect>
            the Lapis replies <code>saved</code>.
          </Expect>
        </Step>

        <Step n={5} title="Check the connection" where="lapis-chat" done={connected}>
          <LapisCommand cmd="python3 ~/projects/lapis-sync/scripts/push.py --state" />
          <Expect>your device name (Lapis One) and zero counts. "HTTP 401" means the token didn't save: redo step 4.</Expect>
        </Step>

        <h2 className="phase">Part 2. Back up your chats</h2>

        <Step n={6} title="Run the first full chat backup" where="lapis-chat" done={synced}>
          <p>This sends every chat on the Lapis to your backup. A long history can take a few minutes. Let it finish.</p>
          <p className="small muted">Start a new chat in the Lapis app, paste this, and send it.</p>
          <CodeBlock code={SYNC_MESSAGE} />
          <details>
            <summary className="small">The Lapis says it can't find or read that file</summary>
            <div className="stack" style={{ gap: 8, marginTop: 8 }}>
              <p className="small">
                Send step 3 again first. If it still can't, copy the whole job and paste that as the message. It's long (
                {syncPrompt.split("\n").length} lines), so paste all of it.
              </p>
              <div>
                <CopyButton text={syncPrompt} label="Copy the whole sync job" />
              </div>
            </div>
          </details>
          <Expect>the backup appears in <Link to="/sync-log">Sync log</Link>. Successful backups finish without a chat reply.</Expect>
        </Step>

        <Step n={7} title="Check your chats arrived" where="site" done={synced}>
          <p>
            Open <Link to="/chats">Chats</Link>. Search for a word from an old chat and open it.
          </p>
          <Expect>
            your chats with their titles, and counts above zero on <Link to="/">Overview</Link>, which now shows the last sync time.
          </Expect>
        </Step>

        <Step n={8} title="Choose how often chats sync" where="site-then-lapis" done={scheduled}>
          <p>
            Choose a frequency or turn sync off. Once the task is set up, you can change it here. Lapis keeps a record of
            scheduled runs in its app. Sync skips those records when backing up chats.
          </p>
          <SyncSchedule />
          <p>
            <strong>Don't archive the chat that created this task.</strong> Archiving it stops the sync. Restoring the chat leaves the
            task off, so ask the Lapis to resume <code>Lapis Convex Sync</code> too. Your agent can also archive chats and delete
            scheduled task chats, so tell it to leave this one alone when you ask it to tidy up.
          </p>
          <Expect>
            a new entry in <Link to="/sync-log">Sync log</Link> when the Lapis uploads new or changed chats.
          </Expect>
        </Step>

        <h2 className="phase">Part 3. Back up settings and files</h2>

        <Step n={9} title="Back up settings" where="lapis-chat" done={hasSettings}>
          <LapisCommand cmd="python3 ~/projects/lapis-sync/scripts/backup.py --settings" />
          <Expect>
            your settings on <Link to="/device">Snapshots</Link> and accounts on <Link to="/connectors">Connectors</Link>. Keys and tokens are
            listed as redacted, never shown.
          </Expect>
        </Step>

        <section className="panel" aria-labelledby="storage-timer">
          <h2 id="storage-timer">Optional silent check-ins</h2>
          <p>
            After installing the scripts, enable this timer once on Lapis. It looks for storage requests every minute
            and reports disk sizes every 15 minutes and on request. It never opens a chat or processes queued work.
          </p>
          <LapisCommand cmd={`mkdir -p ~/.config/systemd/user && cd ~/.config/systemd/user && curl -fsSL --remote-name-all "${SITE_URL}/device/lapis-check-in.service" "${SITE_URL}/device/lapis-check-in.timer" && systemctl --user daemon-reload && systemctl --user enable --now lapis-check-in.timer`} />
          <p>
            Check the result in <Link to="/settings#device">Settings</Link>. To stop the timer, run <code>systemctl --user disable --now lapis-check-in.timer</code> on Lapis.
          </p>
        </section>

        <Step n={10} title="Preview the file backup" where="lapis-chat" done={hasFiles}>
          <p>This uploads nothing. It counts what would be backed up and what gets skipped.</p>
          <LapisCommand cmd="python3 ~/projects/lapis-sync/scripts/backup.py --files --dry-run --quiet" />
          <Expect>a count of included and skipped files and a total size. Check your Convex plan for its cloud storage limit. Need to reduce the upload? Add <code>--max-file-mb 2</code> to both commands to skip bigger files, or upgrade your Convex plan.</Expect>
        </Step>

        <Step n={11} title="Upload the files" where="lapis-chat" done={hasFiles}>
          <LapisCommand cmd="python3 ~/projects/lapis-sync/scripts/backup.py --files --yes --quiet" />
          <Expect>
            your workspaces on <Link to="/files">Files</Link>. Click the download icon on one file to check it opens.
          </Expect>
        </Step>

        <section className="panel" aria-labelledby="daily-backup">
          <h2 id="daily-backup">Optional nightly file and settings backup</h2>
          <p>
            Steps 9 and 11 run once. This timer repeats them every night around 3:30 AM, or when Lapis next wakes if it was
            off. It sends the same folders you previewed in step 10, including new workspaces. Only new and changed files
            upload. It opens no chat and uses no AI.
          </p>
          <LapisCommand cmd={DAILY_BACKUP_COMMAND} />
          <Expect>
            <code>started</code>, then a files run in <Link to="/sync-log">Sync log</Link> within a few minutes.
          </Expect>
          <p>
            Turn it on or off, or change how often it runs, in <Link to="/settings#device">Settings</Link>. To remove the
            timer itself, run <code>systemctl --user disable --now lapis-backup.timer</code> on Lapis.
          </p>
        </section>

        <h2 className="phase">Part 4. Optional: keep a copy off Convex too</h2>

        <Step n={12} title="Download a full export to your Mac" where="mac">
          <p>
            Your backup already lives in your Convex account. This step saves one more copy as a zip on your Mac. Open the Terminal app,
            go to the folder where you keep this project, and run:
          </p>
          <CodeBlock code="npx convex export --prod --include-file-storage --path ~/Downloads/lapis-sync-backup.zip" />
          <Expect>lapis-sync-backup.zip in your Downloads folder.</Expect>
        </Step>

        <Step n={13} title="Before you ever reset the Lapis" where="site">
          <ol>
            <li>Overview counts look right and a few old chats open on Chats.</li>
            <li>The workspaces you care about are on Files.</li>
            <li>Snapshots and Connectors show your setup.</li>
            <li>The zip from step 12 is on your Mac.</li>
          </ol>
          <p>
            After a reset, follow <strong>Restore and export</strong> on <Link to="/settings">Settings</Link>.
          </p>
        </Step>

        <h2 className="phase">Part 5. Use it</h2>

        <section className="panel" aria-labelledby="use-h">
          <div className="panel-head">
            <h2 id="use-h">What you can do now</h2>
          </div>
          <ul className="guide-links">
            <li>
              <Link to="/chats">Chats</Link>
              <span>Search and read every backed-up chat.</span>
            </li>
            <li>
              <Link to="/weekly">Weekly summary</Link>
              <span>See what you worked on each week and ask the Lapis to write it up.</span>
            </li>
            <li>
              <Link to="/send">Send to Lapis</Link>
              <span>Type a prompt here and read the Lapis's answer on this site.</span>
            </li>
            <li>
              <Link to="/tasks">Scheduled tasks</Link>
              <span>See your Lapis's scheduled tasks on a calendar and add, change or pause them.</span>
            </li>
          </ul>
          <p className="small muted" style={{ margin: "12px 0 6px" }}>
            Refresh device in Settings updates storage only. Send to Lapis, Scheduled tasks and Weekly summary wait for the next chat sync. To process them now, send this one message. It also updates the scripts on the Lapis, so use it after this site gets new features:
          </p>
          <LapisMessage message={APPLY_MESSAGE} label="Copy the message to process queued work" />
        </section>

        <section className="panel" aria-labelledby="trouble-h">
          <div className="panel-head">
            <h2 id="trouble-h">If something goes wrong</h2>
          </div>
          <div className="table-wrap">
            <table>
              <tbody>
                <tr>
                  <td>HTTP 401</td>
                  <td>The token is wrong or was rotated. On Devices click Rotate, then redo step 4 with the new box.</td>
                </tr>
                <tr>
                  <td>The Lapis won't run the commands</td>
                  <td>Check the message still starts with [[LAPIS_SYNC_INTERNAL]] and the commands are inside the ``` block. Send it again.</td>
                </tr>
                <tr>
                  <td>Something on this site stays WAITING</td>
                  <td>
                    The Lapis picks up queued work at the next sync. If sync is paused, use the message above to process queued work.
                  </td>
                </tr>
                <tr>
                  <td>The Lapis asks "Do you authorize these changes and uploads?"</td>
                  <td>
                    That's normal. It lists what's waiting on this site (task changes, prompts, a summary) before doing it. Read the list
                    and choose yes if it matches what you queued here.
                  </td>
                </tr>
                <tr>
                  <td>"Syntax error" from the Lapis</td>
                  <td>Part of the message was lost in the paste. Click the Copy button again and paste it into a brand new chat.</td>
                </tr>
                <tr>
                  <td>curl error in step 3</td>
                  <td>The Lapis couldn't reach this website. Check its WiFi and send step 3 again.</td>
                </tr>
                <tr>
                  <td>No chats after step 6</td>
                  <td>Check <Link to="/sync-log">Sync log</Link> and <Link to="/devices">Devices</Link> for errors. A successful sync sends no chat reply.</td>
                </tr>
                <tr>
                  <td>Chats stopped syncing after you archived a chat</td>
                  <td>
                    Restore the chat in the Lapis app under Settings, Archived chats. Then ask the Lapis to resume{" "}
                    <code>Lapis Convex Sync</code>. Restoring the chat doesn't turn the task back on.
                  </td>
                </tr>
                <tr>
                  <td>Device shows ERROR</td>
                  <td>
                    The reason is under the status on <Link to="/devices">Devices</Link>. Each run is on <Link to="/sync-log">Sync log</Link>.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}
