import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useConvex, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowDown, ArrowLeft, ArrowUp, Download, FileArchive, FolderClosed, MessageSquare, RotateCcw, Settings2, Trash2 } from "lucide-react";
import type { Id } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { FilePreview, FileTile, type FileRow } from "../components/FilePreview";
import { InfoTip } from "../components/Tooltip";
import { ConfirmDialog, CopyButton, Dialog, Empty, ErrorBanner, LapisMessage, PageHead, Skeleton, StatusPill, Time } from "../components/ui";
import { NO_FOLDER, fetchFile, fileInfo, fileSlug, folderName, innerDir, saveBlob, zipFiles } from "../lib/files";
import { formatBytes, formatNumber } from "../lib/format";
import { AllowRestore } from "../components/AllowRestore";
import { restoreFolderMessage } from "../lib/lapisChat";
import { useDebounced, useNow } from "../lib/useNow";

const TYPES = [
  { id: "image", label: "Images" },
  { id: "document", label: "Documents" },
  { id: "code", label: "Code and text" },
  { id: "media", label: "Audio and video" },
  { id: "other", label: "Other" },
] as const;
type Type = (typeof TYPES)[number]["id"];

// "Kind" on the server. It says how the file came to be on the Lapis.
const KINDS = [
  { id: "workspace", label: "Project files" },
  { id: "output", label: "Lapis outputs" },
  { id: "artifact", label: "Artifacts" },
  { id: "config", label: "Settings and config" },
  { id: "export", label: "Exports" },
] as const;
type Kind = (typeof KINDS)[number]["id"];

// The server counts at most this many files.
const COUNT_CAP = 5000;

type Folder = FunctionReturnType<typeof api.files.workspaces>[number];
type Zip =
  | { state: "running"; name: string; done: number; total: number }
  | { state: "done"; name: string; files: number; missing: string[] };

const pick = <T extends string>(value: string | null, options: readonly { id: T }[]) => options.find((o) => o.id === value)?.id;
const count = (n: number, word: string) => `${formatNumber(n)} ${word}${n === 1 ? "" : "s"}`;

export function Files() {
  const convex = useConvex();
  const [params, setParams] = useSearchParams();
  const devices = useQuery(api.devices.list);
  const deviceId = (params.get("device") || undefined) as Id<"devices"> | undefined;
  const folderId = params.get("folder");
  const search = params.get("q") ?? "";
  const type = pick(params.get("type"), TYPES);
  const kind = pick(params.get("kind"), KINDS);
  const folders = useQuery(api.files.workspaces, { deviceId });
  const folder = folders?.find((f) => f.workspace === folderId);
  const browsing = !!(folderId || search.trim() || type || kind || params.get("view") === "all");

  const [zip, setZip] = useState<Zip | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [restoring, setRestoring] = useState<Folder | null>(null);
  const [deleting, setDeleting] = useState<FileRow | null>(null);
  const [deletedName, setDeletedName] = useState<string | null>(null);
  const deleteFile = useMutation(api.deletions.deleteFile);
  const zipping = useRef<AbortController | null>(null);
  useEffect(() => () => zipping.current?.abort(), []);

  function change(next: Record<string, string | undefined>) {
    const p = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      if (value) p.set(key, value);
      else p.delete(key);
    }
    setParams(p, { replace: true });
  }
  const linkTo = (next: Record<string, string>) => {
    const p = new URLSearchParams(next);
    if (deviceId && !next.device) p.set("device", deviceId);
    return p.size ? `/files?${p}` : "/files";
  };

  async function download(target: { deviceId: Id<"devices">; workspace?: string; total: number; name: string }) {
    const abort = new AbortController();
    zipping.current = abort;
    const root = fileSlug(target.name);
    const name = `${root}.zip`;
    setError(null);
    setZip({ state: "running", name, done: 0, total: target.total });
    try {
      const { blob, files, missing } = await zipFiles(
        convex,
        { deviceId: target.deviceId, workspace: target.workspace, root },
        (done) => setZip({ state: "running", name, done, total: Math.max(target.total, done) }),
        abort.signal,
      );
      if (abort.signal.aborted) return;
      if (!files) throw new Error("None of these files could be read. Try again.");
      saveBlob(blob, name);
      setZip({ state: "done", name, files, missing });
    } catch (e) {
      setZip(null);
      if (!abort.signal.aborted) setError(e);
    } finally {
      zipping.current = null;
    }
  }
  const downloadFolder = (f: Folder) =>
    download({ deviceId: f.deviceId, workspace: f.workspace, total: f.files, name: folderName(f.workspace, f.title) });

  const busy = zip?.state === "running";
  const only = deviceId ? devices?.find((d) => d._id === deviceId) : devices?.length === 1 ? devices[0] : undefined;
  const total = folders?.reduce((n, f) => n + f.files, 0) ?? 0;
  const bytes = folders?.reduce((n, f) => n + f.bytes, 0) ?? 0;

  return (
    <>
      <PageHead
        eyebrow="Backup"
        title="Files"
        sub="Each chat on your Lapis works in its own project folder. These are the saved copies, with keys and passwords removed."
        actions={
          only &&
          !folderId &&
          total > 0 && (
            <button
              className="btn"
              disabled={busy}
              data-tip="Every saved file from this device, in one zip"
              onClick={() => download({ deviceId: only._id, total, name: `${only.name} files` })}
            >
              <FileArchive size={16} aria-hidden="true" /> Download all
            </button>
          )
        }
      />

      {!folderId && <LastBackup />}

      {error != null && <ErrorBanner error={error} />}
      {zip && (
        <div className="zip-status" role="status">
          {zip.state === "running" ? (
            <>
              <span>
                Building {zip.name}: {formatNumber(zip.done)} of {formatNumber(zip.total)} files
              </span>
              <button className="btn sm" onClick={() => zipping.current?.abort()}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <span>
                Saved {zip.name} with {count(zip.files, "file")}.
                {zip.missing.length > 0 &&
                  ` ${count(zip.missing.length, "file")} couldn’t be read and ${zip.missing.length === 1 ? "isn’t" : "aren’t"} in it: ${zip.missing.slice(0, 3).join(", ")}${zip.missing.length > 3 ? "…" : ""}`}
              </span>
              <button className="btn sm" onClick={() => setZip(null)}>
                Dismiss
              </button>
            </>
          )}
        </div>
      )}

      {deletedName && (
        <div className="zip-status" role="status">
          <span>
            Deleted {deletedName} from the backup. <Link to="/settings#deleted">See deleted items</Link>
          </span>
          <button className="btn sm" onClick={() => setDeletedName(null)}>
            Dismiss
          </button>
        </div>
      )}

      {folderId ? (
        <div className="folder-head">
          <Link to={linkTo({})} className="action-link">
            <ArrowLeft size={16} aria-hidden="true" /> All folders
          </Link>
          <div className="folder-title">
            <h2>{folderName(folderId, folder?.title)}</h2>
            {folder && (
              <div className="row">
                {folder.workspace !== NO_FOLDER && (
                  <button
                    className="btn"
                    data-tip="Put missing files from this folder back on your Lapis"
                    onClick={() => setRestoring(folder)}
                  >
                    <RotateCcw size={16} aria-hidden="true" /> Restore to Lapis
                  </button>
                )}
                <button className="btn primary" disabled={busy} onClick={() => downloadFolder(folder)}>
                  <FileArchive size={16} aria-hidden="true" /> Download zip
                </button>
              </div>
            )}
          </div>
          <div className="meta">
            {folder && <span>{count(folder.files, "file")}</span>}
            {folder && <span>{formatBytes(folder.bytes)}</span>}
            {folder?.chatId && <Link to={`/chats/${folder.chatId}`}>Open its chat</Link>}
            {folderId !== NO_FOLDER && (
              <span className="folder-id">
                <code translate="no">~/projects/{folderId}</code>
                <CopyButton text={`~/projects/${folderId}`} label="Copy path" />
              </span>
            )}
          </div>
        </div>
      ) : (
        <div className="seg files-view" role="group" aria-label="Show">
          <button
            type="button"
            aria-pressed={!browsing}
            onClick={() => change({ view: undefined, q: undefined, type: undefined, kind: undefined })}
          >
            Folders
          </button>
          <button type="button" aria-pressed={browsing} onClick={() => change({ view: "all" })}>
            All files
          </button>
        </div>
      )}

      <div className="toolbar" role="search">
        <label className="sr-only" htmlFor="file-search">
          Search file names and paths
        </label>
        <input
          id="file-search"
          className="input"
          type="search"
          autoComplete="off"
          spellCheck={false}
          placeholder={folderId ? "Search this folder…" : "Search all files…"}
          value={search}
          onChange={(e) => change({ q: e.target.value || undefined })}
        />
        {devices && devices.length > 1 && (
          <select
            className="select"
            aria-label="Device"
            value={deviceId ?? ""}
            onChange={(e) => change({ device: e.target.value || undefined, folder: undefined })}
          >
            <option value="">All devices</option>
            {devices.map((d) => (
              <option key={d._id} value={d._id}>
                {d.name}
              </option>
            ))}
          </select>
        )}
        <select className="select" aria-label="File type" value={type ?? ""} onChange={(e) => change({ type: e.target.value || undefined })}>
          <option value="">All types</option>
          {TYPES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
        <select className="select" aria-label="Source" value={kind ?? ""} onChange={(e) => change({ kind: e.target.value || undefined })}>
          <option value="">Any source</option>
          {KINDS.map((k) => (
            <option key={k.id} value={k.id}>
              {k.label}
            </option>
          ))}
        </select>
      </div>

      <section className="panel" aria-label={browsing ? "Files" : "Folders"}>
        {browsing ? (
          <FileList
            filters={{ deviceId, workspace: folderId ?? undefined, type, kind }}
            search={search.trim()}
            folders={folders}
            linkTo={linkTo}
            onError={setError}
            onDelete={setDeleting}
          />
        ) : !folders ? (
          <Skeleton lines={6} />
        ) : folders.length === 0 ? (
          <Empty title="No files yet">
            <p>
              Follow steps 10 and 11 in the <Link to="/guide#step-10">Setup guide</Link> to back up your project folders.
            </p>
          </Empty>
        ) : (
          <>
            <FolderTable folders={folders} linkTo={linkTo} busy={busy} onZip={downloadFolder} />
            <p className="muted table-foot">
              {count(folders.length, "folder")}, {count(total, "file")}
              {total >= COUNT_CAP ? " (counted up to 5,000)" : ""}, {formatBytes(bytes)}
            </p>
          </>
        )}
      </section>

      {restoring && (
        <RestoreDialog
          folder={restoring}
          slug={devices?.find((d) => d._id === restoring.deviceId)?.slug ?? ""}
          onClose={() => setRestoring(null)}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.name}?`}
          danger
          confirmLabel="Delete from backup"
          body={
            <div className="confirm-words">
              <p>This deletes the saved copy for good. If the file is no longer on your Lapis, this may be the only copy left.</p>
              <p>Your Lapis keeps its own file. New backups leave it out until you allow it again in Settings.</p>
            </div>
          }
          onConfirm={async () => {
            await deleteFile({ fileId: deleting._id });
            setDeletedName(deleting.name);
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}

function LastBackup() {
  const now = useNow();
  const run = useQuery(api.runs.listRecent, { kind: "files", limit: 1 })?.[0];
  const [showSkipped, setShowSkipped] = useState(false);
  if (!run) return null;
  const skipped = run.skippedCount ?? run.skipped?.length ?? 0;
  return (
    <>
      <div className="last-backup">
        <StatusPill status={run.status} />
        <span>
          Last file backup <Time ts={run.startedAt} now={now} />
        </span>
        <span>
          {count(run.files ?? 0, "new or changed file")}, {formatBytes(run.bytes)}
        </span>
        {skipped > 0 && (
          <span className="with-tip">
            {run.skipped?.length ? (
              <button className="action-link" onClick={() => setShowSkipped(true)}>
                {formatNumber(skipped)} skipped
              </button>
            ) : (
              `${formatNumber(skipped)} skipped`
            )}
            <InfoTip about="skipped files">
              Left out on purpose: files that hold secrets, installed packages and caches, links, and files over the size limit.
            </InfoTip>
          </span>
        )}
      </div>
      {run.error && <div className="alert last-backup-error">{run.error}</div>}
      {showSkipped && (
        <Dialog
          title="Skipped in the last backup"
          wide
          onClose={() => setShowSkipped(false)}
          actions={
            <button className="btn" onClick={() => setShowSkipped(false)}>
              Close
            </button>
          }
        >
          <div className="table-wrap skipped-list" tabIndex={0} role="group" aria-label="Skipped files">
            <table>
              <thead>
                <tr>
                  <th>Path on the Lapis</th>
                  <th>Why</th>
                </tr>
              </thead>
              <tbody>
                {run.skipped!.map((s, i) => (
                  <tr key={i}>
                    <td data-label="Path">{s.path}</td>
                    <td data-label="Why">{s.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {skipped > run.skipped!.length && (
            <p className="muted">
              Showing {formatNumber(run.skipped!.length)} of {formatNumber(skipped)}.
            </p>
          )}
        </Dialog>
      )}
    </>
  );
}

type SortKey = "name" | "files" | "bytes" | "lastSavedAt";

function FolderTable({
  folders,
  linkTo,
  busy,
  onZip,
}: {
  folders: Folder[];
  linkTo: (next: Record<string, string>) => string;
  busy: boolean;
  onZip: (f: Folder) => void;
}) {
  const now = useNow();
  const [sort, setSort] = useState<{ key: SortKey; up: boolean }>({ key: "bytes", up: false });
  const rows = folders
    .map((f) => ({ ...f, name: folderName(f.workspace, f.title) }))
    .sort((a, b) => {
      const by = sort.key === "name" ? a.name.localeCompare(b.name) : a[sort.key] - b[sort.key];
      return (sort.up ? by : -by) || a.name.localeCompare(b.name);
    });
  const heading = (key: SortKey, label: string, num = false) => {
    const active = sort.key === key;
    return (
      <th className={num ? "num" : undefined} aria-sort={active ? (sort.up ? "ascending" : "descending") : "none"}>
        <button className="sort" onClick={() => setSort({ key, up: active ? !sort.up : key === "name" })}>
          {label}
          {active && (sort.up ? <ArrowUp size={14} aria-hidden="true" /> : <ArrowDown size={14} aria-hidden="true" />)}
        </button>
      </th>
    );
  };
  return (
    <div className="table-wrap files-table folder-table">
      <table>
        <colgroup>
          <col />
          <col className="col-count" />
          <col className="col-size" />
          <col className="col-saved" />
          <col className="col-actions" />
        </colgroup>
        <thead>
          <tr>
            {heading("name", "Folder")}
            {heading("files", "Files", true)}
            {heading("bytes", "Size", true)}
            {heading("lastSavedAt", "Last saved")}
            <th>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((f) => (
            <tr key={f.deviceId + f.workspace}>
              <td className="file-name">
                <Link to={linkTo({ folder: f.workspace, device: f.deviceId })}>
                  <span className="file-tile" aria-hidden="true">
                    {f.workspace === NO_FOLDER ? <Settings2 size={18} /> : <FolderClosed size={18} />}
                  </span>
                  <span className="file-words">
                    <strong>{f.name}</strong>
                    {!f.title && f.workspace !== NO_FOLDER && <span>No saved chat for this folder</span>}
                  </span>
                </Link>
              </td>
              <td className="num file-count">
                {formatNumber(f.files)}
                <span className="phone-only">{f.files === 1 ? " file" : " files"}</span>
              </td>
              <td className="num">{formatBytes(f.bytes)}</td>
              <td className="file-saved">
                <Time ts={f.lastSavedAt} now={now} />
              </td>
              <td className="file-actions">
                {f.chatId && (
                  <Link className="icon-btn" to={`/chats/${f.chatId}`} aria-label={`Open the chat for ${f.name}`} data-tip="Open the chat">
                    <MessageSquare size={16} aria-hidden="true" />
                  </Link>
                )}
                <button
                  className="icon-btn"
                  disabled={busy}
                  onClick={() => onZip(f)}
                  aria-label={`Download ${f.name} as a zip`}
                  data-tip="Download as a zip"
                >
                  <Download size={16} aria-hidden="true" />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FileList({
  filters,
  search,
  folders,
  linkTo,
  onError,
  onDelete,
}: {
  filters: { deviceId?: Id<"devices">; workspace?: string; type?: Type; kind?: Kind };
  search: string;
  folders?: Folder[];
  linkTo: (next: Record<string, string>) => string;
  onError: (e: unknown) => void;
  onDelete: (f: FileRow) => void;
}) {
  const now = useNow();
  const convex = useConvex();
  const q = useDebounced(search, 300);
  const { results, status, loadMore } = usePaginatedQuery(
    api.files.list,
    { ...filters, search: q || undefined },
    { initialNumItems: 50 },
  );
  const [openId, setOpenId] = useState<Id<"files"> | null>(null);
  const open = results.findIndex((f) => f._id === openId);
  const titles = new Map(folders?.map((f) => [f.deviceId + f.workspace, f.title]));
  const folderOf = (f: FileRow) => folderName(f.workspace ?? NO_FOLDER, titles.get(f.deviceId + (f.workspace ?? NO_FOLDER)));
  const where = (f: FileRow) => {
    const dir = innerDir(f.path, f.workspace);
    return filters.workspace ? dir : [folderOf(f), dir].filter(Boolean).join(" / ");
  };

  // A narrow filter can return an empty page with more files still to check.
  useEffect(() => {
    if (status === "CanLoadMore" && results.length === 0) loadMore(50);
  }, [status, results.length, loadMore]);

  async function download(f: FileRow) {
    onError(null);
    try {
      saveBlob(await fetchFile(convex, f._id), f.name);
    } catch (e) {
      onError(e);
    }
  }

  if (results.length === 0 && status !== "Exhausted") return <Skeleton lines={6} />;
  if (results.length === 0) {
    const filtered = q || filters.type || filters.kind;
    return (
      <Empty title={q ? `No files match “${q}”` : filtered ? "No files match these filters" : "No files here"}>
        {filtered && (
          <Link to={linkTo(filters.workspace ? { folder: filters.workspace } : { view: "all" })} className="action-link">
            Clear search and filters
          </Link>
        )}
      </Empty>
    );
  }
  const shown = results[open];
  return (
    <>
      <div className="table-wrap files-table">
        <table>
          <colgroup>
            <col />
            <col className="col-type" />
            <col className="col-size" />
            <col className="col-saved" />
            <col className="col-actions" />
          </colgroup>
          <thead>
            <tr>
              <th>Name</th>
              <th className="type-cell">Type</th>
              <th className="num">Size</th>
              <th>
                <span className="with-tip">
                  Saved
                  <InfoTip about="Saved">When this version was copied from the Lapis. Unchanged files keep their first date.</InfoTip>
                </span>
              </th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {results.map((f) => (
              <tr key={f._id}>
                <td className="file-name">
                  <button onClick={() => setOpenId(f._id)} aria-label={`Preview ${f.name}`}>
                    <FileTile key={f.sha256} file={f} />
                    <span className="file-words" data-tip={f.path}>
                      <strong translate="no">{f.name}</strong>
                      {where(f) && <span>{where(f)}</span>}
                    </span>
                  </button>
                </td>
                <td className="type-cell">{fileInfo(f.name, f.mime).label}</td>
                <td className="num">{formatBytes(f.size)}</td>
                <td className="file-saved">
                  <Time ts={f.capturedAt} now={now} />
                </td>
                <td className="file-actions">
                  <button className="icon-btn" onClick={() => download(f)} aria-label={`Download ${f.name}`} data-tip="Download">
                    <Download size={16} aria-hidden="true" />
                  </button>
                  <button className="icon-btn" onClick={() => onDelete(f)} aria-label={`Delete ${f.name} from the backup`} data-tip="Delete from the backup">
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {status === "CanLoadMore" && (
        <button className="btn table-foot" onClick={() => loadMore(50)}>
          Load more
        </button>
      )}
      {status === "LoadingMore" && (
        <p className="muted table-foot" role="status">
          Loading more…
        </p>
      )}
      {shown && (
        <FilePreview
          key={shown._id}
          file={shown}
          folder={[folderOf(shown), innerDir(shown.path, shown.workspace)].filter(Boolean).join(" / ")}
          onClose={() => setOpenId(null)}
          onDelete={() => {
            // One dialog at a time, so Escape and Tab only act on the question.
            setOpenId(null);
            onDelete(shown);
          }}
          onPrevious={open > 0 ? () => setOpenId(results[open - 1]._id) : undefined}
          onNext={open < results.length - 1 ? () => setOpenId(results[open + 1]._id) : undefined}
        />
      )}
    </>
  );
}

function RestoreDialog({ folder, slug, onClose }: { folder: Folder; slug: string; onClose: () => void }) {
  const message = restoreFolderMessage(folder.workspace, slug);
  return (
    <Dialog
      title={`Restore ${folderName(folder.workspace, folder.title)}`}
      wide
      onClose={onClose}
      actions={
        <button className="btn" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="stack restore-steps">
        <p>
          This puts missing files back in <code translate="no">~/projects/{folder.workspace}</code>. If a file is already there and has
          changed, your Lapis keeps its own version.
        </p>
        {message ? (
          <>
            <p>First, let your Lapis read the backup. This turns itself off after an hour.</p>
            <AllowRestore />
            <LapisMessage message={message} />
            <p>The Lapis replies with what it restored and what it kept.</p>
          </>
        ) : (
          <p className="alert">This folder’s name can’t go in a command safely. Download the zip instead.</p>
        )}
        <p className="muted">
          Keys and passwords were removed before upload, so a restored file may need them added again.
        </p>
      </div>
    </Dialog>
  );
}
