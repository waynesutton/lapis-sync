import { Fragment, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Empty, PageHead, Skeleton, StatusPill, Time } from "../components/ui";
import { InfoTip } from "../components/Tooltip";
import { formatBytes, formatDateTime, formatDuration, formatNumber } from "../lib/format";
import { useNow } from "../lib/useNow";

const KINDS = ["chats", "settings", "files", "connectors", "tasks", "full"] as const;
type Kind = (typeof KINDS)[number];

export function SyncLog() {
  const now = useNow();
  const [kind, setKind] = useState<Kind | "">("");
  const runs = useQuery(api.runs.listRecent, { limit: 100, kind: kind || undefined });
  const [open, setOpen] = useState<string | null>(null);

  return (
    <>
      <PageHead
        eyebrow="Device"
        title="Sync log"
        sub="Every chat push, snapshot and file backup run."
        actions={
          <>
            <label className="sr-only" htmlFor="kind">
              Run kind
            </label>
            <select
              id="kind"
              className="select"
              style={{ width: "auto" }}
              value={kind}
              onChange={(e) => setKind(e.target.value as Kind | "")}
            >
              <option value="">All runs</option>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {k[0].toUpperCase() + k.slice(1)}
                </option>
              ))}
            </select>
          </>
        }
      />
      <section className="panel" aria-label="Runs">
        {!runs ? (
          <Skeleton lines={6} />
        ) : runs.length === 0 ? (
          <Empty title="No runs yet" />
        ) : (
          <div className="table-wrap log-table">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Device</th>
                  <th>
                    <span className="with-tip">
                      Kind
                      <InfoTip about="Kind">What this run saved: chats, files, settings, scheduled tasks or connectors.</InfoTip>
                    </span>
                  </th>
                  <th>Status</th>
                  <th className="num">Chats</th>
                  <th className="num">Messages</th>
                  <th className="num">
                    <span className="with-tip">
                      Files
                      <InfoTip about="Files">New and changed files only. Unchanged files aren’t sent again.</InfoTip>
                    </span>
                  </th>
                  <th className="num">Size</th>
                  <th className="num">Duration</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => {
                  const expanded = open === r._id;
                  return (
                    <Fragment key={r._id}>
                      <tr className="log-entry" data-expanded={expanded}>
                        <td data-label="Time">
                          <Time ts={r.startedAt} now={now} />
                          <span className="log-extra muted">
                            {new Date(r.startedAt).toLocaleTimeString(undefined, {
                              hour: "numeric",
                              minute: "2-digit",
                            })}
                          </span>
                        </td>
                        <td data-label="Device">{r.deviceName}</td>
                        <td data-label="Kind" className="log-kind">
                          {r.kind}
                          <span className="log-extra muted">
                            {r.messages != null
                              ? formatNumber(r.messages) + (r.messages === 1 ? " message" : " messages")
                              : r.files != null
                                ? formatNumber(r.files) + (r.files === 1 ? " file" : " files")
                                : r.deviceName}
                          </span>
                        </td>
                        <td data-label="Status">
                          <div className="row" style={{ gap: 6 }}>
                            <StatusPill status={r.status} />
                            <button
                              className="btn ghost sm"
                              aria-label={
                                (expanded ? "Hide" : "Details for") + " " + r.kind + ", " + formatDateTime(r.startedAt)
                              }
                              aria-expanded={expanded}
                              onClick={() => setOpen(open === r._id ? null : r._id)}
                            >
                              <span>{expanded ? "Hide" : "Details"}</span>
                              <ChevronDown size={18} aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                        <td data-label="Chats" className={r.sessions == null ? "num empty" : "num"}>
                          {r.sessions ?? ""}
                        </td>
                        <td data-label="Messages" className={r.messages == null ? "num empty" : "num"}>
                          {r.messages ?? ""}
                        </td>
                        <td data-label="Files" className={r.files == null ? "num empty" : "num"}>
                          {r.files ?? ""}
                        </td>
                        <td data-label="Size" className={r.bytes != null ? "num" : "num empty"}>
                          {r.bytes != null ? formatBytes(r.bytes) : ""}
                        </td>
                        <td data-label="Duration" className="num">
                          {r.finishedAt
                            ? formatDuration(r.finishedAt - r.startedAt)
                            : r.status === "running"
                              ? "running"
                              : ""}
                        </td>
                      </tr>
                      {open === r._id && (
                        <tr>
                          <td colSpan={9}>
                            <div className="log-detail">
                              <strong>{r.deviceName}</strong>
                              <span>{formatDateTime(r.startedAt)}</span>
                              {r.finishedAt != null && <span>{formatDuration(r.finishedAt - r.startedAt)}</span>}
                              {r.sessions != null && <span>{r.sessions} chats</span>}
                              {r.messages != null && <span>{r.messages} messages</span>}
                              {r.files != null && <span>{r.files} files</span>}
                              {r.bytes != null && <span>{formatBytes(r.bytes)}</span>}
                            </div>
                            {r.error && (
                              <div className="alert" style={{ marginBottom: 8 }}>
                                {r.error}
                              </div>
                            )}
                            {r.skipped && r.skipped.length > 0 && (
                              <pre className="json">
                                {r.skipped.map((s) => `${s.reason.padEnd(16)} ${s.path}`).join("\n")}
                              </pre>
                            )}
                            {r.unchecked && r.unchecked.length > 0 && (
                              <>
                                <p style={{ margin: "12px 0 6px" }}>
                                  Saved without a key check, because the backup can’t look inside them. Delete any that hold a password.
                                </p>
                                <pre className="json">{r.unchecked.map((s) => `${s.path}\n  ${s.reason}`).join("\n")}</pre>
                              </>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
