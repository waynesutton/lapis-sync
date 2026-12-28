import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { lapisChatMessage } from "../lib/lapisChat";
import { Plus } from "lucide-react";
import type { Id } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { CodeBlock, ConfirmDialog, Dialog, Empty, ErrorBanner, Note, PageHead, Pill, Skeleton, Time } from "../components/ui";
import { RestoreSwitch } from "../components/AllowRestore";
import { InfoTip } from "../components/Tooltip";
import { formatClock } from "../lib/format";
import { isLate, syncOption } from "../lib/schedule";
import { useNow } from "../lib/useNow";
import { SITE_URL } from "../lib/siteUrl";


// Ready to send in a Lapis chat. The marker line keeps this chat (and the
// token in it) out of the backup; the server also scrubs lps_ tokens from chats.
function envMessage(token: string) {
  // One line, no heredoc: a paste that drops line breaks must still work.
  return lapisChatMessage(
    `mkdir -p ~/projects/lapis-sync && printf '%s\\n' 'CONVEX_HTTP_URL=${SITE_URL}/api' 'LAPIS_SYNC_TOKEN=${token}' > ~/projects/lapis-sync/.env && chmod 600 ~/projects/lapis-sync/.env && echo saved`,
  );
}

type Confirm = { kind: "rotate" | "revoke" | "remove"; id: Id<"devices">; name: string };

export function Devices() {
  const now = useNow();
  const devices = useQuery(api.devices.list);
  const alertSettings = useQuery(api.alerts.getSettings);
  const staleDays = alertSettings?.enabled === false ? 0 : (alertSettings?.staleDays ?? 5);
  const create = useMutation(api.devices.create);
  const rotate = useMutation(api.devices.rotateToken);
  const revoke = useMutation(api.devices.revoke);
  const remove = useMutation(api.devices.remove);

  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("Lapis One");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [token, setToken] = useState<{ name: string; token: string } | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await create({ name, platform: "lapis" });
      setAdding(false);
      setToken({ name, token: res.token });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead
        eyebrow="Device"
        title="Devices and tokens"
        sub="Each device gets its own sync token. It is shown once; only a hash is stored."
        actions={
          <button className="btn primary" onClick={() => setAdding(true)}>
            <Plus size={14} /> Add device
          </button>
        }
      />

      <section className="panel" aria-label="Devices">
        {!devices ? (
          <Skeleton lines={4} />
        ) : devices.length === 0 ? (
          <Empty title="No devices yet">
            <p>Add your Lapis to get a sync token.</p>
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Device</th>
                  <th>
                    <span className="with-tip">
                      Status
                      <InfoTip about="Status">Late means a chat sync is overdue. Error means the last backup failed.</InfoTip>
                    </span>
                  </th>
                  <th>
                    <span className="with-tip">
                      Syncs
                      <InfoTip about="Syncs">How often chats back up. Files and settings have their own schedule in Settings.</InfoTip>
                    </span>
                  </th>
                  <th>Token</th>
                  <th>
                    <span className="with-tip">
                      Last check-in
                      <InfoTip about="Last check-in">The last time this device contacted the site for any reason, even with nothing to back up.</InfoTip>
                    </span>
                  </th>
                  <th>
                    <span className="with-tip">
                      Last sync
                      <InfoTip about="Last sync">The last successful chat backup.</InfoTip>
                    </span>
                  </th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {devices.map((d) => {
                  return (
                    <tr key={d._id}>
                      <td data-label="Device">
                        <div className="title-line">{d.name}</div>
                        <div className="meta" style={{ marginTop: 2 }}>
                          <span>{d.slug}</span>
                        </div>
                      </td>
                      <td data-label="Status">
                        <div className="row" style={{ gap: 6 }}>
                          {d.revokedAt ? (
                            <Pill tone="err">REVOKED</Pill>
                          ) : d.status === "error" ? (
                            <Pill tone="err">ERROR</Pill>
                          ) : d.status === "never" ? (
                            <Pill>NEVER SYNCED</Pill>
                          ) : (
                            <Pill tone="ok">OK</Pill>
                          )}
                          {!d.revokedAt && d.status !== "never" && isLate(d.syncEvery, d.lastSyncAt, now, staleDays) && <Pill tone="warn">LATE</Pill>}
                        </div>
                        {!d.revokedAt && (d.restoreUntil ?? 0) > now && (
                          <div className="small" style={{ marginTop: 4 }}>Restores open until {formatClock(d.restoreUntil!)}</div>
                        )}
                        {d.lastError && !d.revokedAt && <div className="small" style={{ color: "var(--err)", marginTop: 4 }}>{d.lastError}</div>}
                      </td>
                      <td data-label="Syncs">
                        {d.revokedAt ? (
                          <span className="muted">-</span>
                        ) : (
                          <Link to="/guide#step-8">{syncOption(d.syncEvery).short}</Link>
                        )}
                      </td>
                      <td data-label="Token" className="mono" style={{ whiteSpace: "nowrap" }}>{d.tokenPrefix}…</td>
                      <td data-label="Last check-in">
                        <Time ts={d.lastSeenAt} now={now} />
                      </td>
                      <td data-label="Last sync">
                        <Time ts={d.lastSyncAt} now={now} />
                      </td>
                      <td>
                        <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                          {!d.revokedAt && <RestoreSwitch device={d} note={false} />}
                          <button className="btn sm" data-tip="Make a new token. The old one stops working." onClick={() => setConfirm({ kind: "rotate", id: d._id, name: d.name })}>
                            {d.revokedAt ? "New token" : "Rotate"}
                          </button>
                          {!d.revokedAt && (
                            <button className="btn sm danger" data-tip="Block this device. Its backups stay." onClick={() => setConfirm({ kind: "revoke", id: d._id, name: d.name })}>
                              Revoke
                            </button>
                          )}
                          {d.revokedAt && (
                            <button className="btn sm danger" onClick={() => setConfirm({ kind: "remove", id: d._id, name: d.name })}>
                              Remove
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div style={{ marginTop: 16 }}>
        <Note>
          A token can upload backups and fetch its own queued work. It can't read saved chats or files unless you choose Allow restore,
          and that turns itself off after an hour. It can't sign in to this site. Never paste a token into a normal chat.
        </Note>
      </div>

      {adding && (
        <Dialog title="Add device" onClose={() => setAdding(false)}>
          <form onSubmit={onCreate} className="stack" style={{ gap: 14 }}>
            <div className="field">
              <label htmlFor="device-name">Device name</label>
              <input id="device-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
            </div>
            {error != null && <ErrorBanner error={error} />}
            <div className="dialog-actions" style={{ marginTop: 0 }}>
              <button type="button" className="btn" onClick={() => setAdding(false)}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
                {busy ? "Creating…" : "Create device and token"}
              </button>
            </div>
          </form>
        </Dialog>
      )}

      {token && (
        <Dialog
          title={`Token for ${token.name}`}
          onClose={() => setToken(null)}
          actions={
            <button className="btn primary" onClick={() => setToken(null)}>
              I saved it
            </button>
          }
        >
          <div className="stack" style={{ gap: 12 }}>
            <div className="callout">This is the only time the token is shown. Close this and it's gone; rotate to get a new one.</div>
            <p>
              Copy this, start a <strong>new chat in the Lapis app</strong>, paste it and send. The Lapis saves the token to{" "}
              <code>~/projects/lapis-sync/.env</code> and locks the file. This is step 4 of the <Link to="/guide">Setup guide</Link>.
            </p>
            <CodeBlock code={envMessage(token.token)} />
            <p className="small muted">
              Keep the first line, [[LAPIS_SYNC_INTERNAL]]. It keeps this chat, and your token, out of the backup. Don't paste the token
              anywhere else.
            </p>
          </div>
        </Dialog>
      )}

      {confirm && (
        <ConfirmDialog
          title={
            confirm.kind === "rotate" ? `Rotate token for ${confirm.name}?` : confirm.kind === "revoke" ? `Revoke ${confirm.name}?` : `Remove ${confirm.name}?`
          }
          body={
            confirm.kind === "rotate"
              ? "The old token stops working right away. You'll see the new one once."
              : confirm.kind === "revoke"
                ? "Sync from this device stops right away. Its backed-up data stays."
                : "Removes the device row. Only works when it has no backed-up chats or files."
          }
          confirmLabel={confirm.kind === "rotate" ? "Rotate token" : confirm.kind === "revoke" ? "Revoke" : "Remove"}
          danger={confirm.kind !== "rotate"}
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            if (confirm.kind === "rotate") {
              const res = await rotate({ deviceId: confirm.id });
              setToken({ name: confirm.name, token: res.token });
            } else if (confirm.kind === "revoke") {
              await revoke({ deviceId: confirm.id });
            } else {
              await remove({ deviceId: confirm.id });
            }
          }}
        />
      )}
    </>
  );
}
