// Copies the device scripts into public/device/ so the hosted site serves them
// and a Lapis can install with one curl command. No secrets live in these files.
import { cpSync, mkdirSync, rmSync } from "node:fs";

const FILES = ["checkin.py", "lapis-check-in.service", "lapis-check-in.timer", "lapis-backup.service", "lapis-backup.timer", "push.py", "backup.py", "restore.py", "lapis_common.py", "sync_prompt.md", "tasks.py", "device_prompt.md", ".env.example", "README.md"];
rmSync("public/device", { recursive: true, force: true });
mkdirSync("public/device", { recursive: true });
for (const f of FILES) cpSync(`device/${f}`, `public/device/${f === ".env.example" ? "env.example" : f}`);
// Finder drops this in folders it opens, and Vite would publish it with the site.
rmSync("public/.DS_Store", { force: true });
console.log(`copied ${FILES.length} device files to public/device/`);
