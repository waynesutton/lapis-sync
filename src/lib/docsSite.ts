/** True in the docs-only build that GitHub Pages serves (`npm run build:docs`). */
export const DOCS_ONLY = import.meta.env.MODE === "pages";

/** Prefix a site path with the folder the build is served from. Other URLs pass through. */
export const asset = (path: string) =>
  path.startsWith("/") ? import.meta.env.BASE_URL + path.slice(1) : path;
