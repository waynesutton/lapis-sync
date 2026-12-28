#!/usr/bin/env python3
"""Restore a Lapis Sync backup onto this device.

Usage:
  python3 restore.py --list                    counts per workspace from the server manifest
  python3 restore.py --dry-run                 show where each file would go
  python3 restore.py --files [--yes]           download files into --target (default ~/projects)
  python3 restore.py --snapshots               write restore/snapshots/*.json, scheduler-tasks.json, README.txt
  python3 restore.py --chats                   write restore/chats-export.json and .md
  --workspace <name>                           only this project folder (with --list, --dry-run or --files)
  --device <slug>                              restore another device's backup (default: this device)

Lapis Heap is read-only, so chats come back as export files, not as live chats.
"""

import argparse
import hashlib
import json
import os
import sys
import tempfile
import time
from collections import OrderedDict
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lapis_common import (  # noqa: E402
    ApiError,
    Client,
    human_bytes,
    sync_home,
    write_json,
)


def fetch_manifest(client, device):
    files, cursor = [], None
    while True:
        page = client.get("/sync/restore/files", device=device, cursor=cursor, limit=500)
        files.extend(page.get("files") or [])
        if page.get("isDone") or not page.get("continueCursor"):
            return page.get("device"), files
        cursor = page["continueCursor"]


def safe_target(target_root, rel):
    """Return the absolute destination for rel under target_root, or (None, reason)."""
    if not isinstance(rel, str) or not rel or len(rel) > 1024:
        return None, "bad path"
    if rel.startswith(("/", "~")) or "\\" in rel or "\x00" in rel or (len(rel) > 1 and rel[1] == ":"):
        return None, "absolute or invalid path"
    parts = rel.split("/")
    if any(p in ("", ".", "..") for p in parts):
        return None, "path traversal"
    root_real = os.path.realpath(str(target_root))
    dest = os.path.join(root_real, *parts)
    # Resolve symlinks in any existing parent folders; the result must stay inside the target.
    real = os.path.realpath(dest)
    if real != dest and os.path.islink(dest):
        return None, "destination is a symlink"
    if os.path.commonpath([root_real, real]) != root_real:
        return None, "resolves outside target"
    return real, None


def sha_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def plan(files, target):
    out = []
    for f in files:
        dest, reason = safe_target(target, f.get("path"))
        if reason:
            out.append((f, None, "reject: " + reason))
        elif os.path.isdir(dest):
            out.append((f, dest, "reject: a folder exists there"))
        elif os.path.exists(dest):
            out.append((f, dest, "identical" if sha_file(dest) == f["sha256"] else "overwrite"))
        else:
            out.append((f, dest, "new"))
    return out


def cmd_list(client, device, files, slug):
    by_ws = OrderedDict()
    for f in sorted(files, key=lambda f: f["path"]):
        ws = f.get("workspace") or f["path"].split("/")[0]
        e = by_ws.setdefault(ws, {"files": 0, "bytes": 0, "kinds": {}})
        e["files"] += 1
        e["bytes"] += f.get("size") or 0
        e["kinds"][f.get("kind")] = e["kinds"].get(f.get("kind"), 0) + 1
    print("Backup for device %s: %d files, %s" % (
        slug, len(files), human_bytes(sum(f.get("size") or 0 for f in files))))
    for ws, e in by_ws.items():
        kinds = ", ".join("%s %d" % kv for kv in sorted(e["kinds"].items()))
        print("  %-40s %6d files %10s  (%s)" % (ws, e["files"], human_bytes(e["bytes"]), kinds))
    try:
        snaps = client.get("/sync/restore/snapshots", device=device)
        kinds = sorted((snaps.get("snapshots") or {}).keys())
        print("Snapshots: %s; scheduler tasks: %d" % (", ".join(kinds) or "none", len(snaps.get("tasks") or [])))
    except ApiError as e:
        print("Snapshots: unavailable (%s)" % e)


def ask(question):
    if not sys.stdin.isatty():
        return False
    try:
        return input(question + " [y/N] ").strip().lower() in ("y", "yes")
    except EOFError:
        return False


def download(client, f, dest):
    status, headers, data = client.raw("GET", client.base + "/sync/restore/file?id=" + f["id"])
    got = hashlib.sha256(data).hexdigest()
    header_sha = {k.lower(): v for k, v in headers.items()}.get("x-content-sha256")
    if got != f["sha256"] or (header_sha and header_sha != got):
        raise ValueError("sha256 mismatch")
    d = os.path.dirname(dest)
    os.makedirs(d, exist_ok=True)
    # Check again after creating parents: a symlinked folder must not lead outside the target.
    fd, tmp = tempfile.mkstemp(prefix=".restore-", dir=d)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        os.chmod(tmp, 0o644)
        os.replace(tmp, dest)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
    return len(data)


def cmd_files(client, files, target, dry_run, yes):
    target.mkdir(parents=True, exist_ok=True)
    rows = plan(files, target)
    counts = {}
    failures = 0
    written = 0
    for f, dest, action in rows:
        if dry_run:
            print("%-10s %s" % (action, dest or f.get("path")))
            counts[action.split(":")[0]] = counts.get(action.split(":")[0], 0) + 1
            continue
        if action.startswith("reject"):
            print("SKIP %s (%s)" % (f.get("path"), action))
            counts["rejected"] = counts.get("rejected", 0) + 1
            continue
        if action == "identical":
            counts["identical"] = counts.get("identical", 0) + 1
            continue
        if action == "overwrite" and not yes and not ask("Overwrite %s?" % dest):
            print("kept %s (rerun with --yes to overwrite)" % dest)
            counts["kept"] = counts.get("kept", 0) + 1
            continue
        # Re-check right before writing in case a parent became a symlink.
        again, reason = safe_target(target, f["path"])
        if reason or again != dest:
            print("SKIP %s (%s)" % (f["path"], reason or "target changed"))
            counts["rejected"] = counts.get("rejected", 0) + 1
            continue
        try:
            n = download(client, f, dest)
            written += n
            counts[action] = counts.get(action, 0) + 1
            print("%-10s %s" % ("restored", dest))
        except (ApiError, ValueError, OSError) as e:
            failures += 1
            print("FAIL %s: %s" % (f["path"], e), file=sys.stderr)
    summary = ", ".join("%s %d" % kv for kv in sorted(counts.items()))
    print("%s: %s%s" % ("dry run" if dry_run else "restore", summary or "nothing to do",
                         "" if dry_run else "; %s written" % human_bytes(written)))
    return 1 if failures else 0


README = """Lapis Sync restore notes ({slug}, written {when})

These files are the last settings snapshots backed up from the device.
Secrets were redacted before upload, so nothing here contains keys or tokens.
Restore them by hand:

1. Settings: open snapshots/settings.json. Compare "selection" with
   ~/.config/lapis/selection.json. Voice settings are not in the backup.
   Copy back only the values you want. Re-enter any redacted values in the
   Lapis app (the redactedFields list shows which ones were removed).
2. Voice: the ElevenLabs key and agent id are never backed up. Enter them again
   in the Lapis app.
3. Connectors: open snapshots/connectors.json. Reconnect Google, GitHub and
   Notion in the Lapis app with the same accounts. Tokens are never restored.
4. Scheduled tasks: scheduler-tasks.json lists every task with its name,
   schedule, timezone and message. Recreate each one in the Lapis scheduler.
   Recreate the Lapis Convex Sync task last, after the new .env is in place.
5. WiFi: passwords are never backed up. Join your networks again.
6. System: snapshots/system.json is for reference only (OS, storage, battery).
7. Files: run python3 restore.py --dry-run, then --files.
8. Chats: Lapis Heap is read-only, so old chats cannot be put back into Lapis.
   Run python3 restore.py --chats to get chats-export.md and chats-export.json,
   and use the web dashboard to read and search the full archive.
9. When everything checks out, archive the old device in the dashboard.
"""


def cmd_snapshots(client, device, out_dir):
    res = client.get("/sync/restore/snapshots", device=device)
    snaps = res.get("snapshots") or {}
    for kind, snap in snaps.items():
        write_json(out_dir / "snapshots" / ("%s.json" % kind), snap)
        print("wrote %s" % (out_dir / "snapshots" / ("%s.json" % kind)))
    write_json(out_dir / "scheduler-tasks.json", res.get("tasks") or [])
    print("wrote %s (%d tasks)" % (out_dir / "scheduler-tasks.json", len(res.get("tasks") or [])))
    readme = out_dir / "README.txt"
    readme.write_text(README.format(slug=res.get("device"), when=time.strftime("%Y-%m-%d %H:%M")), encoding="utf-8")
    print("wrote %s" % readme)
    return 0


def paged(client, kind, device):
    items, cursor = [], None
    while True:
        page = client.get("/sync/restore/chats", kind=kind, device=device, cursor=cursor)
        items.extend(page.get("items") or [])
        if page.get("isDone") or not page.get("continueCursor"):
            return items
        cursor = page["continueCursor"]


def fmt_ts(ms):
    try:
        return time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(ms / 1000))
    except (TypeError, ValueError, OverflowError):
        return "unknown time"


def cmd_chats(client, device, out_dir, slug):
    sessions = paged(client, "sessions", device)
    messages = paged(client, "messages", device)
    by_session = {}
    for m in messages:
        by_session.setdefault(m["session_id"], []).append(m)
    for msgs in by_session.values():
        msgs.sort(key=lambda m: (m.get("seq") or 0, m.get("created_at") or 0))
    known = {s["id"] for s in sessions}
    for sid in by_session:
        if sid not in known:
            sessions.append({"id": sid, "title": None, "cwd": None, "workspace": None, "archived": False,
                             "created_at": by_session[sid][0].get("created_at"), "updated_at": None})
    sessions.sort(key=lambda s: (s.get("created_at") or 0, s["id"]))
    export = {
        "device": slug,
        "exportedAt": int(time.time() * 1000),
        "sessions": [dict(s, messages=by_session.get(s["id"], [])) for s in sessions],
    }
    write_json(out_dir / "chats-export.json", export)
    lines = ["# Lapis chats export (%s)" % slug, "",
             "Exported %s. %d sessions, %d messages." % (fmt_ts(export["exportedAt"]), len(sessions), len(messages)),
             ""]
    for s in sessions:
        lines.append("## %s" % (s.get("title") or "Untitled session"))
        lines.append("")
        meta = ["id `%s`" % s["id"], "started %s" % fmt_ts(s.get("created_at"))]
        if s.get("workspace") or s.get("cwd"):
            meta.append("workspace %s" % (s.get("workspace") or s.get("cwd")))
        if s.get("archived"):
            meta.append("archived")
        lines.append(", ".join(meta))
        lines.append("")
        for m in by_session.get(s["id"], []):
            lines.append("### %s, %s" % (m.get("role", "unknown"), fmt_ts(m.get("created_at"))))
            lines.append("")
            lines.append(m.get("text") or "")
            lines.append("")
    md = out_dir / "chats-export.md"
    md.parent.mkdir(parents=True, exist_ok=True)
    md.write_text("\n".join(lines), encoding="utf-8")
    print("wrote %s and %s (%d sessions, %d messages)" % (
        out_dir / "chats-export.json", md, len(sessions), len(messages)))
    return 0


def main():
    ap = argparse.ArgumentParser(description="Restore a Lapis Sync backup.")
    ap.add_argument("--list", action="store_true", help="show counts per workspace")
    ap.add_argument("--dry-run", action="store_true", help="show target paths, write nothing")
    ap.add_argument("--files", action="store_true", help="download files into --target")
    ap.add_argument("--snapshots", action="store_true", help="write settings snapshots and task list")
    ap.add_argument("--chats", action="store_true", help="write chat export files")
    ap.add_argument("--device", help="device slug to restore from (default: this device)")
    ap.add_argument("--workspace", help="only this project folder, for example workspace-1a2b3c")
    ap.add_argument("--target", default=None, help="where files go (default ~/projects)")
    ap.add_argument("--yes", action="store_true", help="overwrite changed files without asking")
    args = ap.parse_args()

    if not (args.list or args.dry_run or args.files or args.snapshots or args.chats):
        ap.print_help()
        return 2
    client = Client(timeout=120)
    target = Path(args.target).expanduser() if args.target else Path("~/projects").expanduser()
    out_dir = sync_home() / "restore"
    rc = 0
    try:
        slug = args.device
        if not slug:
            slug = (client.get("/sync/state").get("device") or {}).get("slug")
        if args.list or args.dry_run or args.files:
            slug, files = fetch_manifest(client, args.device)
            if args.workspace:
                files = [f for f in files if f.get("workspace") == args.workspace]
                if not files:
                    print("error: no backed-up files in %s for device %s" % (args.workspace, slug), file=sys.stderr)
                    return 1
            if args.list:
                cmd_list(client, args.device, files, slug)
            if args.dry_run or args.files:
                print("target: %s" % target)
                rc |= cmd_files(client, files, target, args.dry_run, args.yes)
        if args.dry_run and (args.snapshots or args.chats):
            print("dry run: would write %s/{snapshots/,scheduler-tasks.json,README.txt,chats-export.*}" % out_dir)
        else:
            if args.snapshots:
                rc |= cmd_snapshots(client, args.device, out_dir)
            if args.chats:
                rc |= cmd_chats(client, args.device, out_dir, slug)
    except ApiError as e:
        print("error: %s" % e, file=sys.stderr)
        return 1
    return rc


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
