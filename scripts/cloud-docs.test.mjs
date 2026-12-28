import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import test from "node:test";

const docs = new URL("../docs/cloud/", import.meta.url);
const read = (name) => readFileSync(new URL(name, docs), "utf8");
const pages = readdirSync(docs).filter((name) => name.endsWith(".md"));
// Vite serves these from the skill folder.
const skillFiles = {
  "/docs/lapis-webapps-design.md": "../skills/lapis-webapps/DESIGN.md",
  "/docs/lapis-webapps-skill.md": "../skills/lapis-webapps/SKILL.md",
};
const targets = (md) =>
  Array.from(md.matchAll(/\]\((\/[^)]+)\)/g), (m) => m[1]);
const index = targets(read("index.md"));

test("Every public topic has a page and a Markdown link", () => {
  for (const name of pages) {
    assert.match(read(name), /^# [^\n]+\n\n.+/);
    if (name === "index.md") continue;
    assert.ok(index.includes("/docs/" + name), name);
    assert.ok(index.includes("/docs/" + name.slice(0, -3)), name);
  }
});

test("Internal links, device icons and pixel frames resolve", () => {
  for (const name of pages) {
    for (const link of targets(read(name))) {
      if (skillFiles[link]) {
        assert.ok(existsSync(new URL(skillFiles[link], import.meta.url)), link);
      } else if (/^\/docs\/[\w-]+(\.md)?$/.test(link)) {
        assert.ok(
          pages.includes(link.split("/")[2].replace(/\.md$/, "") + ".md"),
          link,
        );
      } else if (link.startsWith("/docs/") || link.startsWith("/icons")) {
        const file = new URL("../public" + link, import.meta.url);
        assert.ok(existsSync(file), link);
        if (link.startsWith("/docs/screens/")) {
          const png = readFileSync(file);
          assert.deepEqual(
            [png.readUInt32BE(16), png.readUInt32BE(20), png[24]],
            [400, 240, 1],
            link,
          );
        }
      } else {
        assert.ok(
          [
            "/devices",
            "/guide",
            "/sync-log",
            "/chats",
            "/files",
            "/device",
            "/settings#device",
          ].includes(link),
          link,
        );
      }
    }
  }
});

test("Each gallery example has a preview and both code languages", () => {
  // Web apps open in a browser, so they have no 1-bit frame or Rust sample.
  const examples = targets(read("gallery.md")).filter(
    (t) => t.endsWith(".md") && t !== "/docs/webapps.md",
  );
  assert.equal(new Set(examples).size, 30);
  for (const url of examples) {
    const md = read(url.split("/")[2]);
    assert.ok(
      md.includes(
        url.replace("/docs/", "/docs/screens/").replace(".md", "-1.png"),
      ),
      url,
    );
    assert.match(md, /```python\n[^]+?```rust\n/);
  }
});

test("Device icon downloads match the shared standalone page", () => {
  const standalone = readFileSync(new URL("../public/icons.html", import.meta.url), "utf8");
  const downloads = targets(read("device-icons.md"));
  assert.equal(new Set(downloads).size, 9);
  for (const path of downloads) {
    assert.ok(standalone.includes(`href="${path}" download`), path);
    if (path.endsWith(".png")) assert.ok(standalone.includes(`src="${path}"`));
  }
});

test("The hosting guide links directly to the current GitHub template", () => {
  assert.ok(read("hosting.md").includes("(https://github.com/waynesutton/lapis-sync)"));
  for (const page of pages) {
    assert.doesNotMatch(read(page), /github\.com\/waynesutton\/lapis-cloud/i, page);
  }
});

test("The web app starter CSS, theme table and frontmatter use the same colors", () => {
  const design = readFileSync(new URL("../skills/lapis-webapps/DESIGN.md", import.meta.url), "utf8");
  const pick = (re) => Object.fromEntries(Array.from(design.matchAll(re), ([, name, ...values]) => [name, values.join(" ")]));
  const css = pick(/--([\w-]+): light-dark\((#\w+), (#\w+)\)/g);
  assert.equal(Object.keys(css).length, 22);
  assert.deepEqual(pick(/^\| `([\w-]+)` \| `(#\w+)` \| `(#\w+)` \|$/gm), css);
  assert.deepEqual(
    pick(/^ {2}([\w-]+): "(#\w+)"$/gm),
    Object.fromEntries(Object.entries(css).map(([name, value]) => [name, value.split(" ")[0]])),
  );
});
