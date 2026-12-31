#!/usr/bin/env python3
"""Scheduled task changes, prompts and connector status for Lapis Sync.

Only the Lapis agent can read or change its scheduler and its connected
accounts, so the agent does that part (see device_prompt.md) and this script
moves the data to and from the server.

Usage:
  python3 tasks.py pending   fetch task changes and prompts queued on the site,
                             save them to task-commands.json and print them
  python3 tasks.py report    send prompt-replies/<id>.md (answers to prompts),
                             task-results.json (what the agent applied),
                             snapshots/scheduler.json (the full task list) and
                             snapshots/connectors.json (connected accounts)
"""

import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lapis_common import ApiError, Client, content_id, redact_text, scrub, sync_home, write_json  # noqa: E402
from backup import PROVIDERS, load_agent_connectors, load_tasks, read_json_file  # noqa: E402


def commands_path():
    return sync_home() / "task-commands.json"


def results_path():
    return sync_home() / "task-results.json"


def notify_path():
    return sync_home() / "sync-notify.json"


def normalize_notify(raw):
    if not isinstance(raw, dict):
        return {"onFail": True, "onComplete": False}
    return {
        "onFail": raw.get("onFail", True) is not False,
        "onComplete": raw.get("onComplete") is True,
    }


def notify_file(sync_notify):
    # The agent copies any reply text it can see in its instructions, so the
    # confirmation wording reaches it only when the owner turned it on.
    if sync_notify["onComplete"]:
        return dict(sync_notify, finalReply="Sync completed.")
    return sync_notify


def describe(c):
    what = {
        "create": "create",
        "update": "change",
        "pause": "pause",
        "resume": "turn back on",
        "delete": "delete",
    }[c["op"]]
    target = c.get("name") or c.get("externalId") or "?"
    if c["op"] == "create" or c["op"] == "update":
        extra = []
        if c.get("schedule"):
            extra.append("runs: %s" % c["schedule"])
        if c.get("notify") is not None:
            extra.append("notify: %s" % ("yes" if c["notify"] else "no"))
        return "%s %r%s" % (what, target, (" (" + ", ".join(extra) + ")") if extra else "")
    return "%s task id %s" % (what, c.get("externalId"))


def replies_dir():
    return sync_home() / "prompt-replies"


def do_pending(client):
    pending = client.get("/sync/tasks/pending")
    cmds = pending.get("commands") or []
    sync_notify = normalize_notify(pending.get("syncNotify"))
    try:
        prompts = client.get("/sync/prompts/pending").get("prompts") or []
    except ApiError as e:
        # An older server has no prompts endpoint. Task changes still work.
        print("skip prompts: %s" % e, file=sys.stderr)
        prompts = []
    # Keep notification preferences in their own file so do_report never deletes them.
    write_json(notify_path(), notify_file(sync_notify))
    write_json(commands_path(), {"commands": cmds, "prompts": prompts, "syncNotify": sync_notify})
    if not cmds:
        print("no pending task changes")
    else:
        print("%d pending task change(s):" % len(cmds))
        for c in cmds:
            print("- %s: %s" % (c["id"], describe(c)))
    if not prompts:
        print("no pending prompts")
    else:
        print("%d pending prompt(s):" % len(prompts))
        for p in prompts:
            print("- %s" % p["id"])
    if cmds or prompts:
        print("saved to %s" % commands_path())
        print()
        print(json.dumps({"commands": cmds, "prompts": prompts}, indent=2, ensure_ascii=False))
    return 0


def send_replies(client):
    """Send prompt-replies/<id>.md files. A first line starting with FAILED: marks a failure."""
    d = replies_dir()
    files = sorted(d.glob("*.md")) if d.is_dir() else []
    failures = 0
    for i in range(0, len(files), 5):
        chunk = files[i:i + 5]
        results = []
        for f in chunk:
            text = f.read_text(encoding="utf-8", errors="replace").strip()
            failed = text.upper().startswith("FAILED:")
            results.append({"id": f.stem, "ok": not failed, "reply": redact_text(text, chat=True)[:60000] or "(empty reply)"})
        try:
            out = client.post("/sync/prompts/results", {"results": results})
            print("prompt replies: %d stored, %d ignored" % (out["stored"], out["ignored"]))
            for f in chunk:
                f.unlink()
        except ApiError as e:
            print("FAIL prompt replies: %s" % e, file=sys.stderr)
            failures += 1
    return failures


def do_report(client):
    failures = send_replies(client)
    rp = results_path()
    if rp.exists():
        data = read_json_file(rp)
        results = data.get("results", []) if isinstance(data, dict) else data
        clean = []
        for r in results if isinstance(results, list) else []:
            if isinstance(r, dict) and r.get("id"):
                item = {"id": str(r["id"]), "ok": r.get("ok") is True}
                if not item["ok"]:
                    item["error"] = scrub(str(r.get("error") or "failed"))[:500]
                clean.append(item)
        if clean:
            try:
                out = client.post("/sync/tasks/results", {"results": clean})
                print("task changes: %d applied, %d failed, %d ignored" % (out["applied"], out["failed"], out["ignored"]))
                rp.unlink()
                if commands_path().exists():
                    commands_path().unlink()
            except ApiError as e:
                print("FAIL task results: %s" % e, file=sys.stderr)
                failures += 1

    sched = sync_home() / "snapshots" / "scheduler.json"
    if sched.exists():
        tasks = load_tasks(sched)
        body = {"replaceAll": True, "tasks": tasks}
        body["batchId"] = "tasks-" + content_id(dict(body, at=int(time.time())))
        try:
            client.post("/sync/tasks", body)
            print("task list sent: %d task(s)" % len(tasks))
        except ApiError as e:
            print("FAIL task list: %s" % e, file=sys.stderr)
            failures += 1
    else:
        print("skip: no snapshots/scheduler.json")

    conn = load_agent_connectors(sync_home() / "snapshots" / "connectors.json")
    if conn:
        body = {"connectors": [conn[p] for p in PROVIDERS if p in conn]}
        body["batchId"] = "conn-" + content_id(dict(body, at=int(time.time())))
        try:
            client.post("/sync/connectors", body)
            print("connectors sent: %s" % ", ".join(
                "%s=%s" % (c["provider"], "connected" if c["connected"] else "not connected") for c in body["connectors"]))
        except ApiError as e:
            print("FAIL connectors: %s" % e, file=sys.stderr)
            failures += 1
    else:
        print("skip: no snapshots/connectors.json")
    return 1 if failures else 0


def main():
    ap = argparse.ArgumentParser(description="Scheduled task changes and connector status for Lapis Sync.")
    ap.add_argument("action", choices=["pending", "report"])
    args = ap.parse_args()
    try:
        client = Client()
        return do_pending(client) if args.action == "pending" else do_report(client)
    except ApiError as e:
        print("error: %s" % e, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
