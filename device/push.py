#!/usr/bin/env python3
"""Push chat batches from outbox/*.json to Lapis Sync (POST /sync/ingest).

Each outbox file is {"sessions": [...], "messages": [...]} as written by the
sync prompt. Files are split into batches of at most 200 messages and about
1.8 MB, each with a batchId derived from its content, so a resend is a no-op.
A file moves to outbox/sent/ only after every batch got HTTP 200, and
state.json lastCursor (max message created_at) moves forward only then.

Usage:
  python3 push.py            push everything in the outbox
  python3 push.py --dry-run  show the batches without sending
  python3 push.py --state    print server counts for this device
"""

import argparse
import json
import os
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lapis_common import (  # noqa: E402
    ApiError,
    Client,
    content_id,
    wire_len,
    human_bytes,
    redact_text,
    scrub,
    sync_home,
    write_json,
)

MAX_MESSAGES = 200
MAX_BATCH_BYTES = int(1.8 * 1024 * 1024)
# One message becomes one Convex document, and a document is capped at 1 MiB.
# The server truncates by characters (700k), which can still be over 1 MiB in
# UTF-8, so cut here by bytes with room to spare.
MAX_MESSAGE_BYTES = 900 * 1024
TRUNC_NOTE = "\n\n[truncated by push.py: message over the batch size limit]"

_SURROGATE = re.compile("[\ud800-\udfff]")


def clean_text(s):
    if not isinstance(s, str):
        s = "" if s is None else str(s)
    return _SURROGATE.sub("\ufffd", s.replace("\x00", ""))


def to_num(x, field, where):
    if isinstance(x, bool):
        return int(x)
    if isinstance(x, (int, float)):
        return x
    if isinstance(x, str) and re.fullmatch(r"-?\d+(\.\d+)?", x.strip()):
        return float(x) if "." in x else int(x)
    raise ValueError("%s: %s must be a number" % (where, field))


def normalize(doc, where):
    if not isinstance(doc, dict):
        raise ValueError("%s: top level must be an object with sessions and messages" % where)
    sessions = []
    for s in doc.get("sessions") or []:
        sid = s.get("id", s.get("session_id"))
        if sid is None:
            raise ValueError("%s: session without id" % where)
        out = {
            "id": clean_text(sid),
            "title": redact_text(clean_text(s["title"]), chat=True) if s.get("title") is not None else None,
            "cwd": clean_text(s["cwd"]) if s.get("cwd") is not None else None,
            "archived": bool(s.get("archived")),
            "created_at": to_num(s.get("created_at"), "created_at", where),
            "updated_at": to_num(s.get("updated_at", s.get("created_at")), "updated_at", where),
        }
        if s.get("workspace"):
            out["workspace"] = clean_text(s["workspace"])
        sessions.append(out)
    messages = []
    for m in doc.get("messages") or []:
        if m.get("session_id") is None:
            raise ValueError("%s: message without session_id" % where)
        msg = {
            "id": None if m.get("id") is None else clean_text(m["id"]),
            "session_id": clean_text(m["session_id"]),
            "seq": to_num(m.get("seq"), "seq", where),
            "role": clean_text(m.get("role") or "assistant"),
            # Same filter as file backups, so a key pasted into a chat stays on the device.
            "text": redact_text(clean_text(m.get("text")), chat=True),
            "created_at": to_num(m.get("created_at"), "created_at", where),
        }
        size = wire_len(msg)
        if size > MAX_MESSAGE_BYTES:
            # Cut the text until the message fits, then mark it as truncated.
            text = msg["text"]
            while wire_len(dict(msg, text=text + TRUNC_NOTE)) > MAX_MESSAGE_BYTES:
                text = text[: int(len(text) * 0.8)]
            msg["text"] = text + TRUNC_NOTE
        messages.append(msg)
    return sessions, messages


def split_batches(sessions, messages):
    """Yield (sessions, messages) chunks within the count and size caps.

    Each session rides with the first chunk that carries one of its messages.
    Sessions with no messages in this file go in the first chunk.
    """
    chunks = []
    cur, cur_bytes = [], 0
    for m in messages:
        size = wire_len(m) + 1
        if cur and (len(cur) >= MAX_MESSAGES or cur_bytes + size > MAX_BATCH_BYTES):
            chunks.append(cur)
            cur, cur_bytes = [], 0
        cur.append(m)
        cur_bytes += size
    if cur or not chunks:
        chunks.append(cur)

    by_id = {s["id"]: s for s in sessions}
    placed = set()
    out = []
    for msgs in chunks:
        sess = []
        for m in msgs:
            sid = m["session_id"]
            if sid in by_id and sid not in placed:
                sess.append(by_id[sid])
                placed.add(sid)
        out.append([sess, msgs])
    leftovers = [s for s in sessions if s["id"] not in placed]
    # Put leftover sessions in the first chunk, or in extra chunks if that would overflow.
    for s in leftovers:
        target = out[0]
        size = wire_len({"sessions": target[0], "messages": target[1]})
        if size + wire_len(s) > MAX_BATCH_BYTES or len(target[0]) >= 1000:
            out.insert(0, [[], []])
            target = out[0]
        target[0].append(s)
    return [(s, m) for s, m in out if s or m]


def make_body(sessions, messages):
    payload = {"schemaVersion": 1, "sessions": sessions, "messages": messages}
    body = dict(payload, batchId=content_id(payload))
    return body


def load_state(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def print_state(client):
    st = client.get("/sync/state")
    dev = st.get("device") or {}
    c = st.get("counts") or {}
    print("device:      %s (%s), status %s" % (dev.get("name"), dev.get("slug"), dev.get("status")))
    print("sessions:    %s" % c.get("sessions"))
    print("messages:    %s" % c.get("messages"))
    print("files:       %s (%s)" % (c.get("files"), human_bytes(c.get("fileBytes") or 0)))
    print("cursor:      %s" % st.get("cursor"))
    last = st.get("lastSyncAt")
    print("last sync:   %s" % (time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(last / 1000)) if last else "never"))
    if c.get("capped"):
        print("note: counts are capped at 10000")
    local = load_state(sync_home() / "state.json")
    if local:
        print("local state: lastCursor %s" % local.get("lastCursor"))


def main():
    ap = argparse.ArgumentParser(description="Push outbox chat batches to Lapis Sync.")
    ap.add_argument("--state", action="store_true", help="print server counts and exit")
    ap.add_argument("--dry-run", action="store_true", help="show batches, send nothing")
    args = ap.parse_args()

    home = sync_home()
    outbox = home / "outbox"
    sent_dir = outbox / "sent"
    state_path = home / "state.json"

    if args.state:
        try:
            print_state(Client())
        except ApiError as e:
            print("error: %s" % e, file=sys.stderr)
            return 1
        return 0

    files = sorted(p for p in outbox.glob("*.json") if p.is_file()) if outbox.is_dir() else []
    if not files:
        print("outbox empty")
        return 0

    client = None if args.dry_run else Client()
    failures = 0
    total_sent = 0
    state = load_state(state_path)
    for path in files:
        rel = path.name
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
            sessions, messages = normalize(doc, rel)
        except (OSError, ValueError) as e:
            print("FAIL %s: %s" % (rel, scrub(e)), file=sys.stderr)
            failures += 1
            continue
        batches = split_batches(sessions, messages)
        ok = True
        accepted = {"sessions": 0, "inserted": 0, "updated": 0, "unchanged": 0}
        dupes = 0
        for sess, msgs in batches:
            body = make_body(sess, msgs)
            if args.dry_run:
                print("dry-run %s: batch %s, %d sessions, %d messages, %s" % (
                    rel, body["batchId"], len(sess), len(msgs), human_bytes(wire_len(body))))
                continue
            try:
                res = client.post("/sync/ingest", body)
            except ApiError as e:
                print("FAIL %s batch %s: %s" % (rel, body["batchId"], e), file=sys.stderr)
                ok = False
                if e.status == 401:
                    print("token rejected; stopping", file=sys.stderr)
                    return 1
                break
            if res.get("duplicate"):
                dupes += 1
                continue
            for k in accepted:
                accepted[k] += int((res.get("accepted") or {}).get(k) or 0)
        if args.dry_run:
            continue
        if not ok:
            failures += 1
            continue
        # All batches for this file got 200: archive it, then move the cursor.
        sent_dir.mkdir(parents=True, exist_ok=True)
        dest = sent_dir / rel
        if dest.exists():
            dest = sent_dir / ("%s.%d.json" % (path.stem, int(time.time() * 1000)))
        os.replace(str(path), str(dest))
        if messages:
            new_cursor = max(m["created_at"] for m in messages)
            if new_cursor > (state.get("lastCursor") or 0):
                state["lastCursor"] = new_cursor
        state["lastPushAt"] = int(time.time() * 1000)
        write_json(state_path, state)
        total_sent += len(messages)
        print("sent %s: %d batches%s, sessions %d, messages inserted %d, updated %d, unchanged %d" % (
            rel, len(batches), (" (%d duplicate)" % dupes) if dupes else "",
            accepted["sessions"], accepted["inserted"], accepted["updated"], accepted["unchanged"]))

    if failures:
        print("%d outbox file(s) failed; they stay in the outbox for the next run" % failures, file=sys.stderr)
        return 1
    if not args.dry_run:
        print("done: %d messages from %d file(s); lastCursor %s" % (total_sent, len(files), state.get("lastCursor")))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
