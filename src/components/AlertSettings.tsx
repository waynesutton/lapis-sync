import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { CodeBlock, Note, Pill, Skeleton, Time } from "./ui";
import { useNow } from "../lib/useNow";

type AlertDoc = {
  _id: Id<"alerts">;
  deviceName: string;
  kind: "stale" | "sync_failed" | "test";
  title: string;
  detail: string;
  createdAt: number;
  resolvedAt?: number;
  dismissedAt?: number;
  delivery?: string;
  deliveryError?: string;
};

type SettingsDoc = {
  enabled: boolean;
  staleDays: number;
  onSyncFail: boolean;
  confirmSyncComplete: boolean;
  emailTo?: string;
  webhookUrl?: string;
  updatedAt?: number;
  resendConfigured: boolean;
  resendFrom?: string;
};

function AlertSettingsForm({
  settings,
  defaultEmail,
}: {
  settings: SettingsDoc;
  defaultEmail?: string;
}) {
  const update = useMutation(api.alerts.updateSettings);
  const sendTest = useMutation(api.alerts.sendTest);

  const [enabled, setEnabled] = useState(settings.enabled);
  const [staleDays, setStaleDays] = useState(String(settings.staleDays));
  const [onSyncFail, setOnSyncFail] = useState(settings.onSyncFail);
  const [confirmSyncComplete, setConfirmSyncComplete] = useState(settings.confirmSyncComplete);
  const [emailTo, setEmailTo] = useState(settings.emailTo ?? defaultEmail ?? "");
  const [webhookUrl, setWebhookUrl] = useState(settings.webhookUrl ?? "");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  async function onSave(e: React.FormEvent) {
    e.preventDefault();
    setStatus(null);
    const days = Number(staleDays);
    if (!Number.isFinite(days) || days < 1 || days > 60) {
      setStatus({ ok: false, text: "Enter a whole number of days between 1 and 60." });
      return;
    }
    setSaving(true);
    try {
      await update({
        enabled,
        staleDays: Math.round(days),
        onSyncFail,
        confirmSyncComplete,
        emailTo: emailTo.trim() || undefined,
        webhookUrl: webhookUrl.trim() || undefined,
      });
      setStatus({ ok: true, text: "Alert settings saved." });
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : "Could not save alert settings." });
    } finally {
      setSaving(false);
    }
  }

  async function onTest() {
    setStatus(null);
    setTesting(true);
    try {
      await sendTest({});
      setStatus({ ok: true, text: "Test alert created. Check the recent alerts list below." });
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : "Could not send test alert." });
    } finally {
      setTesting(false);
    }
  }

  const daysNum = Math.max(1, Math.round(Number(staleDays) || 5));

  return (
    <form className="stack" style={{ gap: 12, maxWidth: 480 }} onSubmit={onSave}>
      <label className="check">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          disabled={saving}
        />
        Enable sync reminders and failure alerts
      </label>

      <div className="field">
        <label htmlFor="stale-days">Remind if not synced for (days)</label>
        <input
          id="stale-days"
          className="input"
          type="number"
          min={1}
          max={60}
          step={1}
          value={staleDays}
          onChange={(e) => setStaleDays(e.target.value)}
          disabled={saving || !enabled}
          style={{ maxWidth: 120 }}
        />
        <div className="small muted">
          Checks every 6 hours. Nights you do not plug in your Lapis will not trigger alerts until it reaches {daysNum}{" "}
          {daysNum === 1 ? "day" : "days"} without a sync, then reminds once every {daysNum}{" "}
          {daysNum === 1 ? "day" : "days"} until it syncs again.
        </div>
      </div>

      <div className="field">
        <label className="check">
          <input
            type="checkbox"
            checked={onSyncFail}
            onChange={(e) => setOnSyncFail(e.target.checked)}
            disabled={saving || !enabled}
          />
          Alert immediately when a sync fails
        </label>
        <div className="small muted">
          On by default. Notifies you in Lapis Sync and on Lapis when a scheduled sync fails.
        </div>
      </div>

      <div className="field">
        <label className="check">
          <input
            type="checkbox"
            checked={confirmSyncComplete}
            onChange={(e) => setConfirmSyncComplete(e.target.checked)}
            disabled={saving}
          />
          Send "Sync completed." confirmation on Lapis
        </label>
        <div className="small muted">
          Off by default so overnight syncs stay silent with no chat reply. Turn on only if you want Lapis to confirm each completed sync.
        </div>
      </div>

      <div className="field">
        <label htmlFor="alert-email">Email for alerts (optional, via Resend)</label>
        <input
          id="alert-email"
          className="input"
          type="email"
          value={emailTo}
          onChange={(e) => setEmailTo(e.target.value)}
          placeholder={defaultEmail || "you@example.com"}
          disabled={saving || !enabled}
        />
      </div>

      <div className="field">
        <label htmlFor="alert-webhook">Webhook URL (optional, Slack or custom HTTPS)</label>
        <input
          id="alert-webhook"
          className="input"
          type="url"
          value={webhookUrl}
          onChange={(e) => setWebhookUrl(e.target.value)}
          placeholder="https://hooks.slack.com/services/..."
          disabled={saving || !enabled}
        />
      </div>

      {status && (
        <div className={status.ok ? "success" : "alert"} role="alert">
          {status.text}
        </div>
      )}

      <div className="row" style={{ gap: 8 }}>
        <button className="btn primary" type="submit" disabled={saving}>
          {saving ? "Saving…" : "Save alert settings"}
        </button>
        <button className="btn" type="button" onClick={onTest} disabled={testing}>
          {testing ? "Sending…" : "Send test alert"}
        </button>
      </div>
    </form>
  );
}

export function AlertSettings({ defaultEmail }: { defaultEmail?: string }) {
  const now = useNow();
  const settings = useQuery(api.alerts.getSettings);
  const alertsData = useQuery(api.alerts.list, { limit: 15 }) as
    | { items: AlertDoc[]; active: AlertDoc[] }
    | undefined;
  const dismiss = useMutation(api.alerts.dismiss);
  const daysNum = settings?.staleDays ?? 5;

  return (
    <section className="panel" id="alerts" aria-labelledby="alerts-h">
      <div className="panel-head">
        <div>
          <h2 id="alerts-h">Sync reminders and alerts</h2>
          <div className="small muted">
            Remind every {daysNum} {daysNum === 1 ? "day" : "days"} only if your Lapis has not synced, and alert when a sync fails.
          </div>
        </div>
        {settings && (
          <Pill tone={settings.enabled ? "ok" : "warn"}>{settings.enabled ? "ON" : "PAUSED"}</Pill>
        )}
      </div>

      {!settings ? (
        <Skeleton lines={4} />
      ) : (
        <div className="stack" style={{ gap: 16 }}>
          <AlertSettingsForm
            key={settings.updatedAt ?? 0}
            settings={settings}
            defaultEmail={defaultEmail}
          />

          {!settings.resendConfigured && (
            <div className="stack" style={{ gap: 8 }}>
              <Note>
                In-app alerts are active right now. To also get an email when a reminder or failure fires, add your
                Resend API key to this deployment. Without a custom domain, Resend sends from onboarding@resend.dev
                and only delivers to the email on your Resend account.
              </Note>
              <CodeBlock code={'npx convex env set RESEND_API_KEY "<your Resend API key>"'} />
              <Note>Add <code>--prod</code> for production. Optional, once you verify a domain in Resend:</Note>
              <CodeBlock code={'npx convex env set RESEND_FROM "Lapis Sync <alerts@yourdomain.com>"'} />
            </div>
          )}

          {alertsData && alertsData.items.length > 0 && (
            <div className="stack" style={{ gap: 8 }}>
              <div className="small muted" style={{ fontWeight: 600 }}>
                Recent alerts
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Alert</th>
                      <th>Status</th>
                      <th>Delivery</th>
                      <th>When</th>
                      <th>
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {alertsData.items.map((a) => (
                      <tr key={a._id}>
                        <td data-label="Alert">
                          <div className="title-line">{a.title}</div>
                          <div className="small muted" style={{ marginTop: 2 }}>
                            {a.detail}
                          </div>
                        </td>
                        <td data-label="Status">
                          {a.resolvedAt ? (
                            <Pill tone="ok">RESOLVED</Pill>
                          ) : a.dismissedAt ? (
                            <Pill>DISMISSED</Pill>
                          ) : a.kind === "sync_failed" ? (
                            <Pill tone="err">FAILED</Pill>
                          ) : a.kind === "test" ? (
                            <Pill>TEST</Pill>
                          ) : (
                            <Pill tone="warn">REMINDER</Pill>
                          )}
                        </td>
                        <td data-label="Delivery">
                          <span className="small">{a.delivery ?? "pending"}</span>
                          {a.deliveryError && (
                            <div className="small" style={{ color: "var(--err)", marginTop: 2 }}>
                              {a.deliveryError}
                            </div>
                          )}
                        </td>
                        <td data-label="When">
                          <Time ts={a.createdAt} now={now} />
                        </td>
                        <td data-label="Actions">
                          {!a.resolvedAt && !a.dismissedAt && (
                            <button className="btn sm" type="button" onClick={() => dismiss({ alertId: a._id })}>
                              Dismiss
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
