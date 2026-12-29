import { useState } from "react";
import { Copy } from "lucide-react";
import { Link } from "react-router-dom";
import { asset, DOCS_ONLY } from "../lib/docsSite";

// The public guides use a small Markdown subset. Never interpret HTML or arbitrary URL schemes.
function inline(text: string) {
  return text
    .split(
      /(\[[^\]]+\]\((?:https:\/\/|\/(?!\/))[^)]+\)|`[^`]+`|\*\*[^*]+\*\*|https:\/\/[^\s),]+[\w/])/g,
    )
    .map((s, i) => {
      if (s.startsWith("`") && s.endsWith("`"))
        return <code key={i}>{s.slice(1, -1)}</code>;
      if (s.startsWith("**") && s.endsWith("**"))
        return <strong key={i}>{s.slice(2, -2)}</strong>;
      const link = s.match(/^\[([^\]]+)\]\(((?:https:\/\/|\/(?!\/))[^)]+)\)$/);
      if (!link && !s.startsWith("https://")) return s;
      const [, label, url] = link ?? ["", s, s];
      // These open a page in the reader's own dashboard, which the Pages copy doesn't have.
      if (DOCS_ONLY && /^\/(?!docs\/|icons\/)/.test(url))
        return <strong key={i}>{label}</strong>;
      return url.startsWith("/docs/") && !url.endsWith(".md") ? (
        <Link key={i} to={url}>
          {label}
        </Link>
      ) : (
        <a key={i} href={asset(url)} download={url.startsWith("/icons/") || undefined}>
          {label}
        </a>
      );
    });
}

export function Sample({ samples }: { samples: { lang: string; code: string }[] }) {
  const [choice, setChoice] = useState(0);
  const [status, setStatus] = useState("Copy");
  async function copy() {
    try {
      await navigator.clipboard.writeText(samples[choice].code);
      setStatus("Copied");
    } catch {
      setStatus("Select code to copy");
    }
  }
  return (
    <div className="doc-code">
      <div>
        {samples.map(({ lang }, i) =>
          samples.length === 1 ? (
            <span key={lang}>{lang}</span>
          ) : (
            <button
              key={lang}
              aria-pressed={choice === i}
              onClick={() => {
                setChoice(i);
                setStatus("Copy");
              }}
            >
              {lang}
            </button>
          ),
        )}
        <button onClick={() => void copy()} aria-live="polite">
          <Copy size={15} />
          {status}
        </button>
      </div>
      <pre tabIndex={0} className={samples[choice].lang === "Message" ? "doc-wrap" : undefined}>
        <code>{samples[choice].code}</code>
      </pre>
    </div>
  );
}

function Table({ lines }: { lines: string[] }) {
  const cells = (line: string) =>
    line
      .trim()
      .slice(1, -1)
      .split("|")
      .map((x) => x.trim());
  // Use the same download list for the Markdown table and the visual gallery.
  if (lines[0] === "| Icon | PNG | SVG |") {
    const icons = lines.slice(2).map((row) => {
      const [name, png, svg] = cells(row);
      const path = png?.match(/^\[PNG\]\((\/icons\/[\w-]+)\.png\)$/)?.[1];
      return path && svg === `[SVG](${path}.svg)` ? { name, path } : null;
    });
    if (icons.length && icons.every((icon) => icon !== null)) {
      return (
        <div className="doc-icons">
          {icons.map(({ name, path }) => (
            <figure key={path}>
              <img src={asset(path + ".png")} width={180} height={180} alt="" />
              <figcaption>{name}</figcaption>
              {["PNG", "SVG"].map((format) => (
                <a key={format} href={asset(path + "." + format.toLowerCase())} download
                  aria-label={`Download ${name} as ${format}`}>
                  {format}
                </a>
              ))}
            </figure>
          ))}
        </div>
      );
    }
  }
  return (
    <div className="doc-table">
      <table>
        <thead>
          <tr>
            {cells(lines[0]).map((v, i) => (
              <th key={i}>{inline(v)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.slice(2).map((line, i) => (
            <tr key={i}>
              {cells(line).map((v, j) => (
                <td key={j}>{inline(v)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DocArticle({ body }: { body: string }) {
  // Split fenced examples first so blank lines and punctuation in programs survive.
  const parts = body
    .split(/(^```\w*\n[\s\S]*?^```$)/gm)
    .flatMap((part) =>
      part.startsWith("```") ? [part] : part.split(/\n\s*\n/),
    )
    .map((s) => s.trim())
    .filter(Boolean);
  const headings = new Map<string, number>();
  return parts.map((part, i) => {
    if (part.startsWith("```")) {
      if (parts[i - 1]?.startsWith("```")) return null;
      const samples = [];
      for (let j = i; parts[j]?.startsWith("```"); j++) {
        const [name, ...lines] = parts[j].split("\n");
        samples.push({
          lang: name.endsWith("python")
            ? "Python"
            : name.endsWith("rust")
              ? "Rust"
              : name.endsWith("sh")
                ? "Shell"
                : name.endsWith("prompt")
                  ? "Message"
                  : "Frame sequence",
          code: lines.slice(0, -1).join("\n"),
        });
      }
      return <Sample key={i} samples={samples} />;
    }
    const lines = part.split("\n");
    const picture = part.match(/^!\[(.*?)\]\((\/docs\/images\/[\w-]+\.png)\)$/);
    if (picture)
      return (
        <img key={i} className="doc-picture" width={1280} height={768} src={asset(picture[2])} alt={picture[1]} />
      );
    if (part.startsWith("!["))
      return (
        <div key={i} className="doc-frames">
          {lines.map((line) => {
            const m = line.match(
              /^!\[(.*?)\]\((\/docs\/screens\/[\w-]+\.png)\)$/,
            );
            return (
              m && (
                <figure key={m[2]}>
                  <img
                    loading="lazy"
                    width={400}
                    height={240}
                    src={asset(m[2])}
                    alt={m[1]}
                  />
                  <figcaption>{m[1]}</figcaption>
                </figure>
              )
            );
          })}
        </div>
      );
    if (part.startsWith("## ")) {
      const heading = part.slice(3);
      const key = heading
        .toLowerCase()
        .replace(/\]\(.+?\)/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      const n = (headings.get(key) ?? 0) + 1;
      headings.set(key, n);
      const id = n === 1 ? key : key + "-" + n;
      return (
        <h2 id={id} key={i}>
          {inline(heading)}{" "}
          <a
            href={"#" + id}
            className="doc-anchor"
            aria-label={"Link to " + heading}
          >
            #
          </a>
        </h2>
      );
    }
    if (part.startsWith("###"))
      return <h3 key={i}>{inline(part.replace(/^#+ /, ""))}</h3>;
    if (part.startsWith("|")) return <Table key={i} lines={lines} />;
    if (/^(?:- |\d+\. )/.test(part)) {
      const List = part.startsWith("-") ? "ul" : "ol";
      return (
        <List key={i}>
          {part
            .split(/^(?:- |\d+\. )/m)
            .filter(Boolean)
            .map((li, j) => (
              <li key={j}>{inline(li.trim())}</li>
            ))}
        </List>
      );
    }
    return <p key={i}>{inline(part)}</p>;
  });
}
