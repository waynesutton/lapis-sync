import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { pagesMarkdown } from "./docs-site.mjs";

const site = "https://example.github.io/my-fork";

test("Raw Markdown links work away from the site", () => {
  assert.equal(
    pagesMarkdown("[Gallery](/docs/gallery) ![A](/docs/screens/a-1.png) [Files](/files) [Pamir](https://docs.pamir.ai/)", site),
    `[Gallery](${site}/docs/gallery) ![A](${site}/docs/screens/a-1.png) **Files** [Pamir](https://docs.pamir.ai/)`,
  );
});

test("The GitHub Pages build has every page, its own address and no backend", () => {
  execFileSync("npm", ["run", "build:docs"], { env: { ...process.env, DOCS_URL: site }, stdio: "pipe" });
  const titles = new Set();
  const pages = readdirSync("docs/cloud").filter((name) => name.endsWith(".md") && name !== "index.md");
  for (const name of pages) {
    const id = name.slice(0, -3);
    const html = readFileSync(`dist-docs/docs/${id}.html`, "utf8");
    assert.ok(html.includes(`<link rel="canonical" href="${site}/docs/${id}" />`), id);
    assert.doesNotMatch(html, /(?:src|href)="\/(?!my-fork\/)/, id);
    titles.add(html.match(/<title>(.*?)<\/title>/)[1]);
  }
  assert.equal(titles.size, pages.length);
  for (const path of ["index.html", "docs.html", "docs/index.html", "404.html", "docs.md"])
    assert.ok(existsSync(`dist-docs/${path}`), path);
  // The app's private pages, crawler rules and Convex address stay out.
  for (const path of ["device", "robots.txt", "icons.html", "pages.html"]) assert.ok(!existsSync(`dist-docs/${path}`), path);
  for (const file of readdirSync("dist-docs/assets")) {
    if (file.endsWith(".js")) assert.doesNotMatch(readFileSync(`dist-docs/assets/${file}`, "utf8"), /\.convex\.(?:cloud|site)"/);
  }
});
