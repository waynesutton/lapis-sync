// Turns the docs-only Vite build into files GitHub Pages can serve: one HTML
// file per page, so a shared link has its own title and returns 200.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";

const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const plain = (s) => s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[`*]/g, "").replace(/\s+/g, " ").trim();

/** Raw Markdown is read away from the site, so its links need full addresses. */
export function pagesMarkdown(text, site) {
  return text.replace(/(!?)\[([^\]]*)\]\((\/(?!\/)[^)]*)\)/g, (_, image, label, path) =>
    /^\/(docs|icons)\//.test(path) ? `${image}[${label}](${site}${path})` : `**${label}**`,
  );
}

export function writePages(out, site) {
  const template = readFileSync(`${out}/pages.html`, "utf8");
  const page = (id) => {
    const [heading, summary] = readFileSync(`docs/cloud/${id}.md`, "utf8").split("\n\n", 2);
    const title = escape(`${plain(heading.slice(2))} | Lapis Sync`);
    const description = escape(plain(summary));
    const path = id === "index" ? "/docs" : `/docs/${id}`;
    const image = `${site}/lapis-sync-og.png`;
    const head = [
      `<title>${title}</title>`,
      `<meta name="description" content="${description}" />`,
      `<link rel="canonical" href="${site}${path}" />`,
      `<link rel="alternate" type="text/markdown" href="${site}${path}.md" />`,
      `<meta property="og:type" content="website" />`,
      `<meta property="og:url" content="${site}${path}" />`,
      `<meta property="og:title" content="${title}" />`,
      `<meta property="og:description" content="${description}" />`,
      `<meta property="og:image" content="${image}" />`,
      `<meta property="og:image:width" content="1200" />`,
      `<meta property="og:image:height" content="630" />`,
      `<meta name="twitter:card" content="summary_large_image" />`,
    ].join("\n    ");
    return template
      .replace("<!-- page head -->", () => head)
      .replace("<!-- page body -->", () => `<noscript><a href="${site}${path}.md">Read this page as Markdown</a></noscript>`);
  };
  mkdirSync(`${out}/docs`, { recursive: true });
  for (const file of readdirSync("docs/cloud").filter((name) => name.endsWith(".md"))) {
    const id = file.slice(0, -3);
    if (id !== "index") writeFileSync(`${out}/docs/${id}.html`, page(id));
  }
  // GitHub Pages can resolve /docs to either of these, so write both.
  for (const path of ["index.html", "docs.html", "docs/index.html"]) writeFileSync(`${out}/${path}`, page("index"));
  writeFileSync(
    `${out}/404.html`,
    template
      .replace("<!-- page head -->", '<title>Page not found | Lapis Sync</title>\n    <meta name="robots" content="noindex" />')
      .replace("<!-- page body -->", ""),
  );
  // These belong to the app: private setup files, its crawler rules and landing photos.
  for (const path of ["pages.html", "robots.txt", "icons.html", "device", "landing/lapis-one.webp", "landing/lapis-one-portrait.webp"])
    rmSync(`${out}/${path}`, { recursive: true, force: true });
}
