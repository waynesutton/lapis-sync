import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { AgentAccess } from "../components/AgentAccess";
import { AllowRestore } from "../components/AllowRestore";
import { AlertSettings } from "../components/AlertSettings";
import { DeletedItems } from "../components/DeletedItems";
import { DeviceSettings } from "../components/DeviceSettings";
import { ThemeToggle } from "../components/Layout";
import { CodeBlock, Note, PageHead } from "../components/ui";

const MIN_PASSWORD = 10;

function PasswordForm({ email }: { email: string }) {
  const changePassword = useMutation(api.auth.changePassword);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [others, setOthers] = useState(false);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  return (
    <form
      className="stack"
      style={{ gap: 12, maxWidth: 420 }}
      onSubmit={async (e) => {
        e.preventDefault();
        setStatus(null);
        if (next.length < MIN_PASSWORD) {
          setStatus({ ok: false, text: `New password must be at least ${MIN_PASSWORD} characters.` });
          return;
        }
        setPending(true);
        try {
          const r = await changePassword({ currentPassword: current, newPassword: next, signOutOtherSessions: others });
          if (r.success) {
            setCurrent("");
            setNext("");
            setStatus({ ok: true, text: "Password changed." });
          } else {
            const e = r.userError;
            const text =
              e.error === "INVALID_CREDENTIALS"
                ? "Current password is incorrect."
                : e.error === "RATE_LIMITED"
                  ? `Too many attempts. Try again in ${Math.ceil(e.retryAfterMs / 1000)} seconds.`
                  : e.error === "PASSWORD_TOO_COMMON"
                    ? "That password is too common."
                    : e.error === "NOT_LOGGED_IN"
                      ? "Your session ended. Sign in again."
                      : "Choose a different new password.";
            setStatus({ ok: false, text });
          }
        } catch {
          setStatus({ ok: false, text: "Something went wrong. Try again." });
        } finally {
          setPending(false);
        }
      }}
    >
      {/* Hidden username so password managers update the right login. */}
      <input id="username" name="username" type="text" value={email} autoComplete="username" readOnly hidden />
      <div className="field">
        <label htmlFor="current-password">Current password</label>
        <input id="current-password" className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required disabled={pending} />
      </div>
      <div className="field">
        <label htmlFor="new-password">New password</label>
        <input id="new-password" className="input" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} value={next} onChange={(e) => setNext(e.target.value)} required disabled={pending} />
      </div>
      <label className="check small">
        <input type="checkbox" checked={others} onChange={(e) => setOthers(e.target.checked)} disabled={pending} /> Sign out other sessions
      </label>
      {status && (
        <div className={status.ok ? "success" : "alert"} role="alert">
          {status.text}
        </div>
      )}
      <div>
        <button className="btn primary" type="submit" disabled={pending}>
          {pending ? "Changing…" : "Change password"}
        </button>
      </div>
    </form>
  );
}

export function Settings() {
  const me = useQuery(api.access.me);

  return (
    <>
      <PageHead eyebrow="Account" title="Settings" />
      <div className="stack">
        <DeviceSettings />
        <AlertSettings defaultEmail={me?.email} />
        <AgentAccess />
        <DeletedItems />
        <section className="panel" aria-labelledby="acct-h">
          <div className="panel-head">
            <h2 id="acct-h">Account</h2>
          </div>
          <dl className="kv">
            <dt>Signed in as</dt>
            <dd>{me?.email ?? "…"}</dd>
            <dt>Access</dt>
            <dd>
              Only emails in <code>ALLOWED_EMAILS</code> can sign in. Removing an address blocks access on the next
              request.
            </dd>
          </dl>
        </section>

        {me?.hasPassword && (
          <section className="panel" aria-labelledby="pw-h">
            <div className="panel-head">
              <h2 id="pw-h">Password</h2>
            </div>
            <PasswordForm email={me.email} />
          </section>
        )}

        <section className="panel" aria-labelledby="theme-h">
          <div className="panel-head">
            <h2 id="theme-h">Theme</h2>
          </div>
          <ThemeToggle />
        </section>

        <section className="panel" aria-labelledby="restore-h">
          <div className="panel-head">
            <h2 id="restore-h">Restore and export</h2>
          </div>
          <ol className="stack" style={{ gap: 8, paddingLeft: 20, margin: 0 }}>
            <li>On the new or reset Lapis, add it as a new device on Devices and save its token to ~/projects/lapis-sync/.env.</li>
            <li>
              <div className="stack" style={{ gap: 8 }}>
                <span>Let that Lapis read the backup. Restores stay off the rest of the time, and this turns itself off after an hour.</span>
                <AllowRestore />
              </div>
            </li>
            <li>
              Copy the <code>device/</code> scripts to <code>~/projects/lapis-sync/scripts/</code>.
            </li>
            <li>
              Preview: <code>python3 restore.py --list --device &lt;old-slug&gt;</code>, then <code>--dry-run</code>.
            </li>
            <li>
              Restore files: <code>python3 restore.py --files --device &lt;old-slug&gt;</code>.
            </li>
            <li>
              Settings and scheduler tasks: <code>--snapshots</code> writes them to <code>restore/</code> to re-apply by hand.
            </li>
            <li>
              Chats: <code>--chats</code> writes <code>chats-export.md</code> and <code>.json</code>. Lapis Heap is read-only, so chats can't be
              re-imported; this site keeps them searchable.
            </li>
            <li>Sign back in to Google, GitHub, Notion, voice keys and WiFi in the Lapis app. Then revoke the old device.</li>
          </ol>
          <p style={{ marginTop: 12 }}>Full off-device export, including files, run on your computer. Leave out --prod if this site runs on your dev deployment:</p>
          <CodeBlock code="npx convex export --prod --include-file-storage --path lapis-sync-backup.zip" />
          <div style={{ marginTop: 12 }}>
            <Note>
              To delete one file or chat, use Delete on it in Files or Chats. To delete everything, remove the Convex project in the dashboard. Convex is a backup only after you've checked the data here.
            </Note>
          </div>
        </section>

      </div>
    </>
  );
}
