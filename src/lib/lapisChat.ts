import { SITE_URL } from "./siteUrl";

// Wraps shell commands as a message for a Lapis chat. The Lapis agent runs
// shell commands for you, so no terminal is needed. The first line keeps the
// chat out of the backup (the sync prompt skips these chats).
export function lapisChatMessage(commands: string) {
  return `[[LAPIS_SYNC_INTERNAL]]
Run these shell commands exactly as written, then show me the output. Don't change them.

\`\`\`sh
${commands}
\`\`\``;
}

const DEVICE_FILES = ["checkin.py", "push.py", "backup.py", "restore.py", "lapis_common.py", "tasks.py", "sync_prompt.md", "device_prompt.md"];

/**
 * Downloads the device scripts. One line with no loop, on purpose: a pasted
 * multi-line loop lost its line breaks on a real Lapis and failed with a
 * syntax error.
 */
export const INSTALL_COMMAND = `mkdir -p ~/projects/lapis-sync/scripts ~/projects/lapis-sync/outbox && cd ~/projects/lapis-sync/scripts && curl -fsSL --remote-name-all ${DEVICE_FILES.map((f) => `"${SITE_URL}/device/${f}"`).join(" ")} && ls`;

/** Updates the scripts, turns on the nightly file and settings timer, and runs it once now. */
export const DAILY_BACKUP_COMMAND = `${INSTALL_COMMAND} > /dev/null && mkdir -p ~/.config/systemd/user && cd ~/.config/systemd/user && curl -fsSL --remote-name-all "${SITE_URL}/device/lapis-backup.service" "${SITE_URL}/device/lapis-backup.timer" && systemctl --user daemon-reload && systemctl --user enable --now lapis-backup.timer && systemctl --user start --no-block lapis-backup.service && echo started`;

/**
 * Brings one project folder back. Without --yes the script fills in missing
 * files and keeps any file that already exists with different contents. The
 * empty input stops it waiting for an answer nobody can type.
 * Null when a name isn't safe to put in a shell command.
 */
export function restoreFolderMessage(workspace: string, deviceSlug: string): string | null {
  if (!/^workspace-[\w-]+$/.test(workspace) || !/^[\w-]+$/.test(deviceSlug)) return null;
  return lapisChatMessage(
    `${INSTALL_COMMAND} > /dev/null && python3 ~/projects/lapis-sync/scripts/restore.py --files --workspace ${workspace} --device ${deviceSlug} < /dev/null`,
  );
}

// Manual and scheduled sync use the same instructions after setup.
export const SYNC_MESSAGE = `[[LAPIS_SYNC_INTERNAL]]
Follow the instructions in ~/projects/lapis-sync/scripts/sync_prompt.md silently in this run. Keep required approvals. Never send progress updates or short replies like "ok". On a silent scheduled run call scheduler_report_outcome with outcome "no_change" only and send no chat reply. Report failures or optional "Sync completed." confirmations only as directed in that file.`;

/**
 * Asks the Lapis to run the device check: answer prompts, apply queued task
 * changes and report its tasks and connectors. It refreshes the scripts
 * first, so a Lapis with old scripts never silently skips new kinds of work.
 */
export const APPLY_MESSAGE = `[[LAPIS_SYNC_INTERNAL]]
Work silently. Keep required approvals. First run this one shell command exactly as written. It is a single line. Don't change it.

\`\`\`sh
${INSTALL_COMMAND} > /dev/null
\`\`\`

If it fails, stop and report the download error only through scheduler_report_outcome for a scheduled run, or once in chat for a manual run. Otherwise follow ~/projects/lapis-sync/scripts/device_prompt.md in this run. On a scheduled success call scheduler_report_outcome with outcome "no_change" only and send no chat reply or "ok".`;
