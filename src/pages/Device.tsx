import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "convex/react";
import type { Id } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { Empty, PageHead, Pill, Skeleton, Time } from "../components/ui";
import { InfoTip } from "../components/Tooltip";
import { useNow } from "../lib/useNow";

const KIND_LABEL: Record<string, string> = {
  settings: "App preferences",
  system: "System",
  scheduler: "Scheduler",
  connectors: "Connector inventory",
  browser: "Browser tabs",
  inventory: "Inventory",
};

/** Shared device picker; picks the first active device by default. */
export function useDevicePicker() {
  const devices = useQuery(api.devices.list);
  const [deviceId, setDeviceId] = useState<Id<"devices"> | null>(null);
  useEffect(() => {
    if (!deviceId && devices?.length) setDeviceId((devices.find((d) => !d.revokedAt) ?? devices[0])._id);
  }, [devices, deviceId]);
  const picker =
    devices && devices.length > 1 ? (
      <>
        <label className="sr-only" htmlFor="device-pick">
          Device
        </label>
        <select id="device-pick" className="select" style={{ width: "auto" }} value={deviceId ?? ""} onChange={(e) => setDeviceId(e.target.value as Id<"devices">)}>
          {devices.map((d) => (
            <option key={d._id} value={d._id}>
              {d.name}
            </option>
          ))}
        </select>
      </>
    ) : null;
  return { devices, deviceId, picker };
}

export function DevicePage() {
  const now = useNow();
  const { devices, deviceId, picker } = useDevicePicker();
  const snapshots = useQuery(api.device.latestSnapshots, deviceId ? { deviceId } : "skip");
  const tasks = useQuery(api.device.scheduledTasks, deviceId ? { deviceId } : "skip");

  if (devices && devices.length === 0) {
    return (
      <>
        <PageHead eyebrow="Device" title="Snapshots" />
        <div className="panel">
          <Empty title="No devices yet">
            <p>
              Add one on <Link to="/devices">Devices</Link>, then run <code>backup.py --settings</code> on the Lapis.
            </p>
          </Empty>
        </div>
      </>
    );
  }

  const redacted = snapshots?.flatMap((s) => s.redactedFields.map((f) => ({ kind: s.kind, field: f }))) ?? [];

  return (
    <>
      <PageHead
        eyebrow="Device"
        title="Snapshots"
        sub="Redacted settings and system state from backup.py --settings. Secrets are never uploaded."
        actions={picker}
      />
      {!snapshots ? (
        <div className="panel">
          <Skeleton lines={5} />
        </div>
      ) : snapshots.length === 0 ? (
        <div className="panel">
          <Empty title="No snapshots yet">
            <p>
              On the Lapis run <code>python3 ~/projects/lapis-sync/scripts/backup.py --settings</code>.
            </p>
          </Empty>
        </div>
      ) : (
        <div className="stack">
          <p className="muted" style={{ margin: 0 }}>
            These are saved snapshots. <Link to="/settings#device">Check current device storage</Link>
          </p>
          <div className="grid two">
            {snapshots.map((s) => (
              <section key={s._id} className="panel" aria-labelledby={`snap-${s.kind}`}>
                <div className="panel-head">
                  <h2 id={`snap-${s.kind}`}>{KIND_LABEL[s.kind] ?? s.kind}</h2>
                  <span className="small muted">
                    <Time ts={s.capturedAt} now={now} />
                  </span>
                </div>
                <pre className="json">{JSON.stringify(s.data, null, 2)}</pre>
                <div className="meta">
                  <span className="with-tip">
                    {s.redactedFields.length} redacted
                    <InfoTip about="redacted fields">Values such as keys and passwords, removed on the Lapis before upload.</InfoTip>
                  </span>
                  <span className="with-tip">
                    Fingerprint {s.sha256.slice(0, 10)}
                    <InfoTip about="the fingerprint">The start of this snapshot’s SHA-256. It changes only when the contents change.</InfoTip>
                  </span>
                  
                </div>
              </section>
            ))}
          </div>

          <section className="panel" aria-labelledby="tasks-h">
            <div className="panel-head">
              <h2 id="tasks-h">Scheduler tasks</h2>
              <span className="small muted">{tasks?.length ?? 0}</span>
            </div>
            {!tasks ? (
              <Skeleton />
            ) : tasks.length === 0 ? (
              <p className="muted">No scheduler tasks backed up.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Schedule</th>
                      <th>State</th>
                      <th>Prompt</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tasks.map((t) => (
                      <tr key={t._id}>
                        <td data-label="Name">{t.name}</td>
                        <td data-label="Schedule" className="mono">
                          {t.schedule}
                          {t.tz ? ` (${t.tz})` : ""}
                        </td>
                        <td data-label="State">{t.enabled ? <Pill tone="ok">ON</Pill> : <Pill>OFF</Pill>}</td>
                        <td data-label="Prompt">
                          <details>
                            <summary className="small">{t.message.slice(0, 60) || "(empty)"}</summary>
                            <pre className="json" style={{ marginTop: 6 }}>
                              {t.message}
                            </pre>
                          </details>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="panel" aria-labelledby="audit-h">
            <div className="panel-head">
              <h2 id="audit-h">Redaction audit</h2>
              <span className="small muted">{redacted.length} fields</span>
            </div>
            {redacted.length === 0 ? (
              <p className="muted">No fields were redacted in the latest snapshots.</p>
            ) : (
              <div className="row">
                {redacted.map((r) => (
                  <Pill key={`${r.kind}:${r.field}`}>
                    {r.kind}: {r.field}
                  </Pill>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}
