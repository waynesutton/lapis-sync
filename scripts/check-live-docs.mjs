// Compare published docs with docs/cloud in this checkout.
//   npm run docs:live -- https://you.github.io/lapis-sync https://your-site.example
// Prints nothing but a summary when every page matches. Reads only.
import { readFileSync, readdirSync } from "node:fs";

const sites = process.argv.slice(2).map((site) => site.replace(/\/+$/, ""));
if (!sites.length) {
  console.error("Pass one or more site addresses.");
  process.exit(2);
}
// The GitHub Pages copy rewrites link addresses, so compare the words only.
const words = (text) => text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*/g, "").trim();
const pages = readdirSync("docs/cloud").filter((name) => name.endsWith(".md"));

for (const site of sites) {
  const results = await Promise.all(
    pages.map(async (name) => {
      try {
        const response = await fetch(`${site}/docs/${name}`, { signal: AbortSignal.timeout(30000), cache: "no-store" });
        if (!response.ok) return `${name} (${response.status})`;
        return words(await response.text()) === words(readFileSync(`docs/cloud/${name}`, "utf8")) ? null : name;
      } catch {
        return `${name} (no response)`;
      }
    }),
  );
  const behind = results.filter(Boolean);
  if (behind.length) {
    console.error(`${site}: ${behind.length} of ${pages.length} pages differ from this checkout: ${behind.join(", ")}`);
    process.exitCode = 1;
  } else console.log(`${site}: all ${pages.length} pages match this checkout.`);
}
