# Preview a restore

Check the file paths before writing anything to a new or reset Lapis. You’ll need the device scripts and a valid token for the deployment that holds the backup.

## Allow the restore

Open [Devices & tokens](/devices) and choose **Allow restore** for the Lapis you’re restoring onto. Its token can read the backup for one hour. The rest of the time it can only upload. If the hour runs out, choose it again and rerun the command. Files that already match are skipped.

## Inspect the manifest

From the scripts directory on Lapis, list the workspaces and file counts.

```sh
python3 restore.py --list
```

Preview each destination and check for files you changed locally.

```sh
python3 restore.py --dry-run
```

## Choose what to recover

Run `python3 restore.py --files` to restore files. Review the confirmation before proceeding. The default destination is `~/projects`. Use `--target` to pick a separate directory if you need to compare copies.

Run `python3 restore.py --chats` for JSON and Markdown exports. Restored conversations stay in export files. Run `python3 restore.py --snapshots` for saved settings and scheduler data. Review these before applying changes.

## Recover one project

Each chat on the Lapis works in its own folder, named `workspace-` plus an ID. Open [Files](/files) to find a folder by its chat title. **Download zip** saves a copy to your computer. **Restore to Lapis** gives you a message to paste into a new Lapis chat.

You can run the same restore from the scripts directory. Copy the folder name from Files.

```sh
python3 restore.py --files --workspace <folder-name>
```

Missing files come back, and you’re asked before a changed file is replaced. Keys and passwords were removed before upload, so you may need to add them again.

## If you lost a device

Revoke its token in [Devices & tokens](/devices) and issue a new one. A lost token can’t read your backup unless you had just chosen Allow restore. Revoking it ends that too.
