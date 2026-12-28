#!/usr/bin/env python3
"""Back up Lapis settings snapshots and workspace files to Lapis Sync.

Usage:
  python3 backup.py --settings              push redacted settings/system snapshots,
                                            connectors and scheduler tasks
  python3 backup.py --files --dry-run       print and save the file manifest, upload nothing
  python3 backup.py --files --yes           upload new or changed files
  python3 backup.py --state                 print server counts for this device

File options: --root DIR (repeatable), --max-file-mb N (default 10), --max-files N.
Secrets are kept back in three ways: secret-looking paths are skipped, text files are
redacted before hashing and upload, and a zip or other binary that holds a known key
format is skipped. The manifest records all three, plus files nobody could check.
"""

import argparse
import fnmatch
import glob
import io
import json
import locale
import mimetypes
import os
import platform
import re
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lapis_common import (  # noqa: E402
    ApiError,
    Client,
    content_id,
    dumps,
    find_key,
    human_bytes,
    projects_dir,
    redact_text,
    scrub,
    sha256_bytes,
    sync_home,
    write_json,
)

MAX_SNAPSHOT_BYTES = 500 * 1024  # server cap is 512 KB of JSON
SNAPSHOT_KINDS = ("settings", "system", "scheduler", "connectors", "browser", "inventory")
PROVIDERS = ("google", "github", "notion")
CHECK_CHUNK = 500
COMMIT_CHUNK = 100

# ---------------------------------------------------------------------------
# Secret detection
# ---------------------------------------------------------------------------

SECRET_KEY = re.compile(
    r"(?i)(api[_-]?key|apikey|^key$|[_-]key$|secret|token|password|passwd|cookie|credential|"
    r"private|^auth$|authorization|session[_-]?id|^agent$|agent[_-]?id|wifi[_-]?(psk|pass)|^psk$)"
)

PRUNE_DIRS = {
    "node_modules": "dependency folder",
    ".git": "git internals",
    "__pycache__": "cache",
    ".cache": "cache",
    ".next": "build output",
    ".turbo": "cache",
    "dist": "build output",
    "build": "build output",
    ".venv": "virtualenv",
    "venv": "virtualenv",
    ".pytest_cache": "cache",
    ".mypy_cache": "cache",
    ".parcel-cache": "cache",
    ".svelte-kit": "build output",
    ".convex": "cache",
}
SECRET_DIRS = {".ssh", "secrets", "keyring", "keyrings", ".gnupg", ".password-store",
               ".aws", ".azure", ".docker", ".kube", ".gcloud",
               # The Voice app keeps its keys, notes and drafts here. Never list or read them.
               "lapis-face", "lapis-voice-recovery"}
# The Lapis memory stays on the Lapis, even if someone passes its folder as --root.
MEMORY_DIR = "lapis-memory"

SECRET_FILE_GLOBS = [
    ".env", ".env.*", "*.env", "*.pem", "*.key", "*.p12", "*.pfx", "*.keystore", "*.jks",
    "id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*", "*.ppk",
    "cookies", "cookies.*", "*cookies*", "Login Data*", "Local State", "Web Data", "History",
    "*keyring*", "*.keychain*", "credentials", "credentials.*", "*credentials*.json",
    ".netrc", ".npmrc", ".pypirc", ".git-credentials", ".htpasswd",
    "token", "token.*", "tokens", "tokens.*", "*.token", "*_token", "*-token", "*_token.*", "*-token.*",
    "*secret*", "voice.json*", "openai.json*", "voice-request.json", "*.cred", "*.cred.*", "setup-code*",
    "service-account*.json", "*.sqlite-wal", ".DS_Store",
    "auth.json", ".envrc", ".dev.vars", "dev.vars", "service_account*.json", "*adminsdk*.json",
    "*.kdbx", "*.kdb", "*.1pux", "*.agilekeychain", "*.opvault", "*.keychain-db", "wallet.dat",
] + [
    # Lists people write by hand. Code such as passwords.py or api-keys.tsx is still backed up.
    name + ext
    for name in ("password", "passwords", "passcodes", "logins", "api-keys", "api_keys", "apikeys", "keys")
    for ext in (".txt", ".md", ".csv", ".rtf", ".pdf", ".docx", ".xlsx", ".numbers")
]
# Too broad for names inside a zip, where one match drops the whole zip.
LOOSE_GLOBS = {"*secret*", "history", "token.*", "tokens.*", "*_token.*", "*-token.*", "*cookies*", ".ds_store"}

# Compressed in a way this script can't open.
SEALED = (".gz", ".tgz", ".bz2", ".xz", ".zst", ".7z", ".rar", ".pdf")
MAX_ZIP_ENTRY = 20 * 1024 * 1024
MAX_ZIP_TOTAL = 100 * 1024 * 1024

CONFIG_GLOBS = [
    "package.json", "tsconfig*.json", "jsconfig*.json", "*.toml", "*.ini", "*.cfg", "*.conf",
    "*.yaml", "*.yml", ".gitignore", ".gitattributes", ".editorconfig", ".prettierrc*",
    ".eslintrc*", "eslint.config.*", "vite.config.*", "next.config.*", "Makefile", "Dockerfile",
    "requirements*.txt", "pyproject.toml", "setup.cfg", ".nvmrc", ".tool-versions",
]


def secret_path_reason(parts):
    """parts: path segments relative to the root. Returns a reason or None."""
    for seg in parts[:-1]:
        low = seg.lower()
        if seg in SECRET_DIRS or "chromium" in low or "google-chrome" in low:
            return "secret path (%s)" % seg
    name = parts[-1]
    for pat in SECRET_FILE_GLOBS:
        if fnmatch.fnmatchcase(name, pat) or fnmatch.fnmatchcase(name.lower(), pat.lower()):
            return "secret file pattern (%s)" % pat
    joined = "/".join(parts)
    if joined.endswith(".git/config"):
        return "git config"
    return None


def prune_reason(dirname):
    if dirname in PRUNE_DIRS:
        return PRUNE_DIRS[dirname]
    if dirname == MEMORY_DIR:
        return "Lapis memory stays on the Lapis"
    low = dirname.lower()
    if dirname in SECRET_DIRS or "chromium" in low or "google-chrome" in low:
        return "secret folder"
    return None


def root_reason(root):
    """A folder passed as --root must not lead into the memory or a secret folder."""
    for part in root.resolve().parts:
        if part == MEMORY_DIR or part in SECRET_DIRS:
            return prune_reason(part)
    return None


def check_zip(raw):
    """Look inside a zip, or a docx or xlsx, which are zips too. Returns (skip, unchecked) reasons."""
    try:
        total = 0
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            for info in z.infolist():
                if info.is_dir():
                    continue
                name = info.filename
                base = name.split("/")[-1].lower()
                if any(fnmatch.fnmatchcase(base, p.lower()) for p in SECRET_FILE_GLOBS if p.lower() not in LOOSE_GLOBS):
                    return "zip holds a secret file (%s)" % name, None
                total += info.file_size
                if info.flag_bits & 1:
                    return None, "zip has a password"
                if info.file_size > MAX_ZIP_ENTRY or total > MAX_ZIP_TOTAL:
                    return None, "zip too large to look inside"
                if base.endswith(SEALED + (".zip",)):
                    return None, "zip holds another archive (%s)" % name
                rule = find_key(z.read(info))
                if rule:
                    return "zip holds a key (%s in %s)" % (rule, name), None
    except (zipfile.BadZipFile, NotImplementedError, RuntimeError, EOFError, OSError, ValueError):
        return None, "zip could not be opened"
    except Exception as e:  # zlib.error and friends: a damaged zip must not stop the backup.
        return None, "zip could not be opened (%s)" % e.__class__.__name__
    return None, None


def check_binary(raw, name):
    """Binary files can't be edited safely, so one that holds a key is left out. Returns (skip, unchecked)."""
    # Nobody pastes a key into the bytes of a photo or a song, and these are most of the data.
    if (mimetypes.guess_type(name)[0] or "").startswith(("image/", "audio/", "video/")):
        return None, None
    rule = find_key(raw)
    if rule:
        return "holds a key (%s)" % rule, None
    if raw[:4] == b"PK\x03\x04":
        return check_zip(raw)
    if name.lower().endswith(SEALED):
        return None, "compressed, not checked for keys"
    return None, None


def redact_json(obj, path="", fields=None, drop=True):
    """Return a copy with secret-looking keys dropped (or masked) and secret strings redacted."""
    if fields is None:
        fields = []
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            p = "%s.%s" % (path, k) if path else str(k)
            if SECRET_KEY.search(str(k)) and not isinstance(v, (bool, int, float)) and v not in (None, "", [], {}):
                fields.append(p)
                if not drop:
                    out[k] = "[REDACTED]"
                continue
            out[k] = redact_json(v, p, fields, drop)[0]
        return out, fields
    if isinstance(obj, list):
        return [redact_json(v, "%s[%d]" % (path, i), fields, drop)[0] for i, v in enumerate(obj)], fields
    if isinstance(obj, str):
        hits = []
        red = redact_text(obj, hits)
        if hits:
            fields.append(path or "$")
        return red, fields
    return obj, fields


# ---------------------------------------------------------------------------
# Settings, system, connectors, tasks
# ---------------------------------------------------------------------------


def run_cmd(argv, timeout=20):
    """Run a read-only command. Returns (ok, output) and never raises."""
    if not shutil.which(argv[0]):
        return False, "%s not installed" % argv[0]
    try:
        p = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout,
                           stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError) as e:
        return False, "%s failed: %s" % (" ".join(argv), e)
    out = (p.stdout + b"\n" + p.stderr).decode("utf-8", "replace").strip()
    return p.returncode == 0, out


def parse_output(text):
    try:
        return json.loads(text)
    except ValueError:
        return text[:20000]


def read_json_file(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        return {"_error": "could not read %s: %s" % (Path(path).name, e.__class__.__name__)}


def lapis_hw(what, notes):
    ok, out = run_cmd(["lapis", "hw", what])
    if not ok:
        notes.append("lapis hw %s: %s" % (what, out.splitlines()[0] if out else "no output"))
        return None
    return parse_output(out)


def os_info():
    tz = None
    try:
        link = os.readlink("/etc/localtime")
        tz = link.split("zoneinfo/")[-1] if "zoneinfo/" in link else link
    except OSError:
        pass
    if not tz and Path("/etc/timezone").exists():
        tz = Path("/etc/timezone").read_text().strip()
    loc = None
    try:
        loc = ".".join(x for x in locale.getlocale() if x) or None
    except ValueError:
        pass
    return {
        "system": platform.system(),
        "release": platform.release(),
        "version": platform.version(),
        "arch": platform.machine(),
        "hostname": platform.node(),
        "python": platform.python_version(),
        "timezone": tz or os.environ.get("TZ"),
        "tzname": list(time.tzname),
        "utcOffsetMinutes": -(time.altzone if time.daylight and time.localtime().tm_isdst else time.timezone) // 60,
        "locale": loc,
        "lang": os.environ.get("LANG") or os.environ.get("LC_ALL"),
    }


def collect_snapshots():
    """Returns (snapshots, notes). Each snapshot: kind, data, redactedFields."""
    notes = []
    cfg = Path(os.environ.get("LAPIS_CONFIG_DIR") or "~/.config").expanduser()
    snapdir = sync_home() / "snapshots"
    now = int(time.time() * 1000)

    settings = {"os": os_info()}
    fields = []
    sel = cfg / "lapis" / "selection.json"
    if sel.exists():
        settings["selection"], _ = redact_json(read_json_file(sel), "selection", fields)
    else:
        notes.append("no %s" % sel)
    # ~/.config/lapis-face is left alone on purpose. It holds the Voice app's keys,
    # and hiding them after reading the files is weaker than not opening them.
    audio = lapis_hw("audio", notes)
    if audio is not None:
        settings["audio"], _ = redact_json(audio, "audio", fields)

    system = {"os": settings["os"]}
    sys_fields = []
    # The bare hardware CLI prints its help text. Use the same readings as Settings.
    try:
        from checkin import storage_reading
        system["storage"] = storage_reading()
    except (ImportError, OSError):
        notes.append("Storage reading unavailable")
    for what in ("battery", "power"):
        val = lapis_hw(what, notes)
        if val is not None:
            system[what], _ = redact_json(val, what, sys_fields)

    by_kind = {
        "settings": {"data": settings, "fields": fields},
        "system": {"data": system, "fields": sys_fields},
    }
    # Agent-written snapshots/<kind>.json (scheduler, connectors, browser, inventory, or extra settings).
    for kind in SNAPSHOT_KINDS:
        p = snapdir / ("%s.json" % kind)
        if not p.exists():
            continue
        extra_fields = []
        data, _ = redact_json(read_json_file(p), kind, extra_fields)
        if kind in by_kind:
            by_kind[kind]["data"]["agent"] = data
            by_kind[kind]["fields"].extend(extra_fields)
        else:
            by_kind[kind] = {"data": data, "fields": extra_fields}

    snaps = []
    for kind, v in by_kind.items():
        snap = {"kind": kind, "schemaVersion": 1, "capturedAt": now, "data": v["data"],
                "redactedFields": sorted(set(v["fields"]))[:500]}
        if len(dumps(snap["data"])) > MAX_SNAPSHOT_BYTES:
            notes.append("snapshot %s over 500 KB, not sent" % kind)
            continue
        snaps.append(snap)
    return snaps, notes


def norm_provider(name):
    n = str(name or "").lower()
    if "google" in n or n in ("gws", "gmail", "workspace"):
        return "google"
    if "github" in n or n == "gh":
        return "github"
    if "notion" in n:
        return "notion"
    return None


def detect_connectors(notes):
    found = {}
    ok, out = run_cmd(["gh", "auth", "status"])
    if out and "not installed" not in out:
        m = re.search(r"Logged in to (\S+) (?:account|as) ([A-Za-z0-9-]+)", out)
        scopes = re.search(r"Token scopes:\s*(.+)", out)
        services = re.findall(r"'([^']+)'", scopes.group(1)) if scopes else []
        found["github"] = {
            "provider": "github",
            "connected": bool(m),
            "accountLabel": m.group(2) if m else None,
            "services": services,
            "status": ("logged in to %s" % m.group(1)) if m else "not logged in",
        }
    else:
        notes.append("gh not installed")
    ok, out = run_cmd(["lapis", "gws", "list"])
    if ok and out:
        parsed = parse_output(out)
        email = re.search(r"[\w.+-]+@[\w-]+\.[\w.-]+", out if isinstance(parsed, str) else json.dumps(parsed))
        services = sorted(set(s for s in ("gmail", "calendar", "drive", "docs", "sheets", "slides", "contacts", "tasks")
                              if re.search(r"\b%s\b" % s, out, re.I)))
        found["google"] = {
            "provider": "google",
            "connected": bool(email),
            "accountLabel": email.group(0) if email else None,
            "services": services,
            "status": "connected" if email else "no account listed",
        }
    else:
        notes.append("lapis gws list: %s" % (out.splitlines()[0] if out else "no output"))
    return found


def load_agent_connectors(path):
    if not path.exists():
        return {}
    data = read_json_file(path)
    if isinstance(data, dict):
        data = data.get("connectors", data.get("items", [data] if "provider" in data else []))
    out = {}
    for c in data if isinstance(data, list) else []:
        if not isinstance(c, dict):
            continue
        prov = norm_provider(c.get("provider") or c.get("name"))
        if not prov:
            continue
        services = c.get("services") or []
        if isinstance(services, str):
            services = [s.strip() for s in services.split(",") if s.strip()]
        label = c.get("accountLabel") or c.get("account") or c.get("email") or c.get("login")
        out[prov] = {
            "provider": prov,
            "connected": bool(c.get("connected", True)),
            "accountLabel": redact_text(str(label))[:200] if label else None,
            "services": [str(s) for s in services][:50],
            "status": redact_text(str(c.get("status")))[:200] if c.get("status") is not None else None,
        }
    return out


def load_tasks(path):
    data = read_json_file(path)
    if isinstance(data, dict):
        data = data.get("tasks", data.get("items", []))
    tasks = []
    for t in data if isinstance(data, list) else []:
        if not isinstance(t, dict):
            continue
        name = t.get("name") or t.get("title")
        schedule = t.get("schedule") or t.get("cron") or t.get("interval") or t.get("every")
        ext = t.get("externalId") or t.get("id") or t.get("task_id") or name
        if not name or schedule is None or ext is None:
            continue
        msg = t.get("message") or t.get("prompt") or ""
        tasks.append({
            "externalId": str(ext),
            "name": str(name),
            "schedule": str(schedule) if not isinstance(schedule, (dict, list)) else json.dumps(schedule),
            "tz": t.get("tz") or t.get("timezone"),
            "enabled": t.get("enabled", True) is not False,
            "message": redact_text(str(msg), chat=True),
        })
    return tasks


def do_settings(client, snapshots_only=False):
    snaps, notes = collect_snapshots()
    for n in notes:
        print("skip: %s" % scrub(n))
    failures = 0
    for s in snaps:
        body = {"snapshots": [s]}
        body["batchId"] = "snap-" + content_id(body)
        try:
            res = client.post("/sync/snapshots", body)
            print("snapshot %-10s stored (%s, %d redacted field(s))" % (
                s["kind"], human_bytes(len(dumps(s["data"]))), len(s["redactedFields"])))
            if res.get("duplicate"):
                print("  (duplicate batch, already stored)")
        except ApiError as e:
            print("FAIL snapshot %s: %s" % (s["kind"], e), file=sys.stderr)
            failures += 1
    if snapshots_only:
        return 1 if failures else 0

    conn = detect_connectors([])
    conn.update(load_agent_connectors(sync_home() / "snapshots" / "connectors.json"))
    if conn:
        body = {"connectors": [conn[p] for p in PROVIDERS if p in conn]}
        body["batchId"] = "conn-" + content_id(dict(body, at=int(time.time())))
        try:
            client.post("/sync/connectors", body)
            print("connectors stored: %s" % ", ".join(
                "%s=%s" % (c["provider"], "connected" if c["connected"] else "not connected") for c in body["connectors"]))
        except ApiError as e:
            print("FAIL connectors: %s" % e, file=sys.stderr)
            failures += 1
    else:
        print("skip: no connector info found")

    sched = sync_home() / "snapshots" / "scheduler.json"
    if sched.exists():
        tasks = load_tasks(sched)
        body = {"replaceAll": True, "tasks": tasks}
        body["batchId"] = "tasks-" + content_id(dict(body, at=int(time.time())))
        try:
            client.post("/sync/tasks", body)
            print("tasks stored: %d (replaceAll)" % len(tasks))
        except ApiError as e:
            print("FAIL tasks: %s" % e, file=sys.stderr)
            failures += 1
    else:
        print("skip: no snapshots/scheduler.json, server task list left as is")
    return 1 if failures else 0


# ---------------------------------------------------------------------------
# Files
# ---------------------------------------------------------------------------


def default_roots():
    roots = sorted(Path(p) for p in glob.glob(str(projects_dir() / "workspace-*")) if os.path.isdir(p))
    snap = sync_home() / "snapshots"
    if snap.is_dir():
        roots.append(snap)
    return roots


def root_prefix(root):
    """Relative prefix for paths under this root: relative to ~/projects when inside it."""
    r = root.resolve()
    try:
        rel = r.relative_to(projects_dir())
        if str(rel) not in ("", "."):
            return rel.as_posix()
    except ValueError:
        pass
    return r.name


def file_kind(rel_parts, is_snapshot_root):
    if is_snapshot_root:
        return "config"
    if ".outputs" in rel_parts[:-1]:
        return "output"
    name = rel_parts[-1]
    if any(fnmatch.fnmatchcase(name, g) for g in CONFIG_GLOBS):
        return "config"
    return "workspace"


def guess_mime(name, is_text):
    mime, _ = mimetypes.guess_type(name)
    if mime:
        return mime
    return "text/plain; charset=utf-8" if is_text else "application/octet-stream"


def prepare_bytes(path, cap):
    """Read a file, redact it if it is text. Returns (bytes, is_text, redactions)."""
    raw = path.read_bytes()
    if len(raw) > cap:
        return raw, False, []
    if b"\x00" in raw:
        return raw, False, []
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw, False, []
    hits = []
    red = redact_text(text, hits)
    return (red.encode("utf-8") if hits else raw), True, hits


def scan(roots, cap, max_files):
    included, skipped = [], []
    snap_root = (sync_home() / "snapshots").resolve()
    for root in roots:
        root = Path(root).expanduser()
        if not root.is_dir():
            skipped.append({"path": str(root), "reason": "root not found"})
            continue
        blocked = root_reason(root)
        if blocked:
            skipped.append({"path": root.name + "/", "reason": blocked})
            continue
        prefix = root_prefix(root)
        is_snap = root.resolve() == snap_root
        for dirpath, dirnames, filenames in os.walk(str(root), followlinks=False):
            rel_dir = os.path.relpath(dirpath, str(root))
            rel_dir_parts = [] if rel_dir == "." else rel_dir.split(os.sep)
            keep = []
            for d in sorted(dirnames):
                full = os.path.join(dirpath, d)
                reason = prune_reason(d)
                if not reason and os.path.islink(full):
                    reason = "symlink"
                if reason:
                    skipped.append({"path": "/".join([prefix] + rel_dir_parts + [d]) + "/", "reason": reason})
                else:
                    keep.append(d)
            dirnames[:] = keep
            for fname in sorted(filenames):
                parts = rel_dir_parts + [fname]
                rel = "/".join([prefix] + parts)
                full = Path(dirpath) / fname
                reason = secret_path_reason(parts)
                if not reason and full.is_symlink():
                    reason = "symlink"
                if not reason and not full.is_file():
                    reason = "not a regular file"
                size = None
                if not reason:
                    try:
                        size = full.stat().st_size
                    except OSError as e:
                        reason = "unreadable (%s)" % e.__class__.__name__
                if not reason and size > cap:
                    reason = "over %s cap" % human_bytes(cap)
                if not reason and any(s in ("..", ".") for s in rel.split("/")):
                    reason = "unsafe path"
                if reason:
                    entry = {"path": rel, "reason": reason}
                    if size is not None:
                        entry["size"] = size
                    skipped.append(entry)
                    continue
                try:
                    data, is_text, hits = prepare_bytes(full, cap)
                except OSError as e:
                    skipped.append({"path": rel, "reason": "unreadable (%s)" % e.__class__.__name__})
                    continue
                skip, unchecked = (None, None) if is_text else check_binary(data, fname)
                if skip:
                    skipped.append({"path": rel, "reason": skip, "size": size})
                    continue
                first = rel.split("/")[0]
                included.append({
                    "path": rel,
                    "local": str(full),
                    "name": fname,
                    "size": len(data),
                    "sourceSize": size,
                    "sha256": sha256_bytes(data),
                    "mime": guess_mime(fname, is_text),
                    "kind": file_kind(parts, is_snap),
                    "workspace": first if first.startswith("workspace-") else None,
                    "redactions": hits,
                    "unchecked": unchecked,
                })
    included.sort(key=lambda f: f["path"])
    if max_files is not None and len(included) > max_files:
        for f in included[max_files:]:
            skipped.append({"path": f["path"], "reason": "over --max-files %d" % max_files, "size": f["size"]})
        included = included[:max_files]
    return included, skipped


def write_manifest(included, skipped, roots, cap, mode, daily=False):
    # The nightly run reuses one file so manifests do not pile up on the device.
    ts = "daily" if daily else time.strftime("%Y%m%d-%H%M%S")
    out = sync_home() / "exports" / ("manifest-%s.json" % ts)
    manifest = {
        "createdAt": int(time.time() * 1000),
        "mode": mode,
        "roots": [str(r) for r in roots],
        "maxFileBytes": cap,
        "totals": {
            "includedFiles": len(included),
            "includedBytes": sum(f["size"] for f in included),
            "skipped": len(skipped),
            "redactedFiles": sum(1 for f in included if f["redactions"]),
            "uncheckedFiles": sum(1 for f in included if f["unchecked"]),
        },
        "included": [{k: v for k, v in f.items() if k != "local"} for f in included],
        "skipped": skipped,
    }
    write_json(out, manifest)
    return out, manifest


def print_manifest(included, skipped, verbose=True):
    if verbose:
        print("Included:")
        for f in included:
            note = ""
            if f["redactions"]:
                note = "  [%d redaction(s): %s]" % (
                    len(f["redactions"]), ", ".join(sorted(set(r["rule"] for r in f["redactions"]))))
            if f["unchecked"]:
                note = "  [not checked: %s]" % f["unchecked"]
            print("  %-60s %10s  %-9s%s" % (f["path"], human_bytes(f["size"]), f["kind"], note))
        print("Skipped:")
        for s in skipped:
            print("  %-60s %s" % (s["path"], s["reason"]))
    total = sum(f["size"] for f in included)
    print("Total: %d files, %s included; %d skipped; %d redacted; %d not checked for keys" % (
        len(included), human_bytes(total), len(skipped), sum(1 for f in included if f["redactions"]),
        sum(1 for f in included if f["unchecked"])))


def own_manifest(client):
    """path -> sha256 for files the server already has for this device."""
    out, cursor = {}, None
    while True:
        page = client.get("/sync/restore/files", cursor=cursor, limit=500)
        for f in page.get("files") or []:
            out[f["path"]] = f["sha256"]
        if page.get("isDone") or not page.get("continueCursor"):
            return out
        cursor = page["continueCursor"]


def deleted_paths(client):
    """Files the owner deleted on the website. They stay out of the backup."""
    out, cursor = set(), None
    while True:
        try:
            page = client.get("/sync/files/deleted", cursor=cursor)
        except ApiError as e:
            if e.status == 404:  # An older server has no delete button.
                return out
            raise
        out.update(page.get("paths") or [])
        if page.get("isDone") or not page.get("continueCursor"):
            return out
        cursor = page["continueCursor"]


def do_files_upload(client, included, skipped, cap, quiet=False):
    run = client.post("/sync/runs/start", {"kind": "files"})
    run_id = run["runId"]
    errors = []
    uploaded_bytes = 0
    try:
        gone = deleted_paths(client)
        if gone:
            skipped.extend({"path": f["path"], "reason": "deleted from the backup on the website"}
                           for f in included if f["path"] in gone)
            included = [f for f in included if f["path"] not in gone]
        known = set()
        shas = sorted(set(f["sha256"] for f in included))
        for i in range(0, len(shas), CHECK_CHUNK):
            known.update(client.post("/sync/files/check", {"sha256s": shas[i:i + CHECK_CHUNK]}).get("known") or [])
        remote = own_manifest(client) if known else {}
        todo = []
        unchanged = 0
        for f in included:
            # files/check is per sha, not per path: only skip when this path already has these bytes.
            if f["sha256"] in known and remote.get(f["path"]) == f["sha256"]:
                unchanged += 1
            else:
                todo.append(f)
        print("server already has %d of %d files; uploading %d" % (unchanged, len(included), len(todo)))

        pending = []
        committed = 0

        def flush():
            nonlocal committed
            if not pending:
                return
            files = [{k: f[k] for k in ("path", "name", "mime", "size", "sha256", "storageId", "kind",
                                         "workspace", "capturedAt")} for f in pending]
            body = {"runId": run_id, "files": files}
            body["batchId"] = "files-" + content_id(body)
            res = client.post("/sync/files/commit", body)
            acc = res.get("accepted") or {}
            committed += int(acc.get("stored") or 0)
            pending.clear()

        for f in todo:
            try:
                data, is_text, _ = prepare_bytes(Path(f["local"]), cap)
            except OSError as e:
                skipped.append({"path": f["path"], "reason": "unreadable at upload (%s)" % e.__class__.__name__})
                continue
            if len(data) > cap:
                skipped.append({"path": f["path"], "reason": "grew over cap before upload"})
                continue
            changed = None if is_text else check_binary(data, f["name"])[0]
            if changed:
                skipped.append({"path": f["path"], "reason": changed})
                continue
            sha = sha256_bytes(data)
            try:
                up = client.post("/sync/files/upload-url", {"size": len(data)})
                _, _, raw = client.raw("POST", up["uploadUrl"], data=data,
                                       headers={"Content-Type": f["mime"]}, auth=False)
                storage_id = json.loads(raw.decode("utf-8"))["storageId"]
            except ApiError as e:
                if e.status == 401:
                    raise
                errors.append("%s: %s" % (f["path"], e))
                skipped.append({"path": f["path"], "reason": "upload failed: %s" % str(e)[:150]})
                print("FAIL upload %s: %s" % (f["path"], e), file=sys.stderr)
                continue
            except (ValueError, KeyError):
                errors.append("%s: bad upload response" % f["path"])
                skipped.append({"path": f["path"], "reason": "upload failed: bad response"})
                continue
            pending.append(dict(f, sha256=sha, size=len(data), storageId=storage_id,
                                capturedAt=int(time.time() * 1000)))
            uploaded_bytes += len(data)
            if not quiet:
                print("uploaded %s (%s)" % (f["path"], human_bytes(len(data))))
            if len(pending) >= COMMIT_CHUNK:
                flush()
        flush()
        print("committed %d file(s), %s uploaded; %d skipped" % (committed, human_bytes(uploaded_bytes), len(skipped)))
    except ApiError as e:
        errors.append(str(e))
        print("FAIL: %s" % e, file=sys.stderr)
    finally:
        body = {
            "runId": run_id,
            "status": "error" if errors else "ok",
            "skippedCount": len(skipped),
            "skipped": [{"path": s["path"][:1024], "reason": s["reason"][:200]} for s in skipped[:1000]],
            "unchecked": [{"path": f["path"][:1024], "reason": f["unchecked"][:200]} for f in included if f["unchecked"]][:200],
        }
        if errors:
            body["error"] = scrub("; ".join(errors))[:1000]
        try:
            client.post("/sync/runs/finish", body)
        except ApiError as e:
            print("FAIL runs/finish: %s" % e, file=sys.stderr)
            errors.append(str(e))
    return 1 if errors else 0


def main():
    ap = argparse.ArgumentParser(description="Back up Lapis settings and workspace files to Lapis Sync.")
    ap.add_argument("--settings", action="store_true", help="push settings/system snapshots, connectors, tasks")
    ap.add_argument("--files", action="store_true", help="back up workspace files")
    ap.add_argument("--dry-run", action="store_true", help="with --files: print and save the manifest only")
    ap.add_argument("--yes", action="store_true", help="with --files: upload")
    ap.add_argument("--auto", action="store_true",
                    help="daily timer run: settings snapshots, then new and changed files. Prints totals only")
    ap.add_argument("--state", action="store_true", help="print server counts for this device")
    ap.add_argument("--root", action="append", help="root folder to back up (repeatable)")
    ap.add_argument("--max-file-mb", type=float, default=10.0, help="skip files larger than this (default 10)")
    ap.add_argument("--max-files", type=int, help="upload at most this many files")
    ap.add_argument("--quiet", action="store_true", help="with --files: print totals only, not every file")
    args = ap.parse_args()

    if args.auto:
        if args.dry_run:
            ap.error("use --files --dry-run to preview; --auto uploads")
        # The website holds the on/off switch and how often to run.
        try:
            plan = Client().post("/sync/backup/due", {})
        except ApiError as e:
            if e.status != 404:  # An older server has no switch: run every night.
                print("error: %s" % e, file=sys.stderr)
                return 1
            plan = {"due": True}
        if not plan.get("due"):
            print("nightly backup is off" if plan.get("off") else "not due yet")
            return 0
        args.settings = args.files = args.yes = args.quiet = True
    if not (args.settings or args.files or args.state):
        ap.print_help()
        return 2
    if args.files and not (args.yes or args.dry_run):
        print("refusing --files without --dry-run (preview) or --yes (upload). Run --dry-run first.",
              file=sys.stderr)
        return 2

    rc = 0
    if args.state:
        from push import print_state

        try:
            print_state(Client())
        except ApiError as e:
            print("error: %s" % e, file=sys.stderr)
            rc = 1
    if args.settings:
        try:
            # The nightly chat job owns tasks and connectors. A timer has only the saved
            # copies, and sending those could put back an older list.
            rc |= do_settings(Client(), snapshots_only=args.auto)
        except ApiError as e:
            print("error: %s" % e, file=sys.stderr)
            rc = 1
    if args.files:
        cap = int(args.max_file_mb * 1024 * 1024)
        roots = [Path(r).expanduser() for r in args.root] if args.root else default_roots()
        if not roots:
            print("no roots found (~/projects/workspace-* or snapshots/); pass --root", file=sys.stderr)
            return 1
        included, skipped = scan(roots, cap, args.max_files)
        mode = "dry-run" if args.dry_run else "upload"
        print_manifest(included, skipped, verbose=not args.quiet)
        path, _ = write_manifest(included, skipped, roots, cap, mode, daily=args.auto)
        print("manifest written to %s" % path)
        if args.dry_run:
            return rc
        try:
            rc |= do_files_upload(Client(), included, skipped, cap, quiet=args.quiet)
        except ApiError as e:
            print("error: %s" % e, file=sys.stderr)
            rc = 1
    return rc


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
