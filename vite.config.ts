import { readFileSync, readdirSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { pagesMarkdown, writePages } from './scripts/docs-site.mjs'

// Share previews need absolute URLs. Set VITE_PUBLIC_SITE_URL to your site's
// origin to add a canonical link and absolute preview image URLs. Unset, the
// page keeps relative paths, so a fork never points at someone else's domain.
function siteUrlTags(origin: string | undefined): Plugin {
  const base = origin?.trim().replace(/\/+$/, '')
  return {
    name: 'lapis-site-url',
    transformIndexHtml(html) {
      if (!base) return html
      return html
        .replace(/content="\/lapis-sync-og\.png"/g, `content="${base}/lapis-sync-og.png"`)
        .replace(
          '<meta property="og:type"',
          `<link rel="canonical" href="${base}/" />\n    <meta property="og:url" content="${base}/" />\n    <meta property="og:type"`,
        )
    },
  }
}

// Only the public guides get raw URLs. The other project notes stay out of dist.
// `site` is set for GitHub Pages, where root-relative links would leave the docs.
function markdownPages(site?: string): Plugin {
  // The skill folder holds the only copy of these two, so the site can't fall behind it.
  const skill: Record<string, string> = {
    'lapis-webapps-design.md': 'skills/lapis-webapps/DESIGN.md',
    'lapis-webapps-skill.md': 'skills/lapis-webapps/SKILL.md',
  }
  const pages = () => [...readdirSync('docs/cloud').filter(name => name.endsWith('.md')), ...Object.keys(skill)]
  const source = (name: string) => {
    if (skill[name]) return readFileSync(skill[name], 'utf8')
    const text = readFileSync('docs/cloud/' + name, 'utf8')
    return site ? pagesMarkdown(text, site) : text
  }
  return {
    name: 'cloud-docs',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?')[0]
        const name = path === '/docs.md' ? 'index.md' : path?.match(/^\/docs\/([a-z0-9-]+\.md)$/)?.[1]
        if (!name || !pages().includes(name)) return next()
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8')
        res.end(source(name))
      })
    },
    generateBundle() {
      for (const name of pages()) {
        this.emitFile({ type: 'asset', fileName: 'docs/' + name, source: source(name) })
      }
      this.emitFile({ type: 'asset', fileName: 'docs.md', source: source('index.md') })
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  if (mode === 'pages') {
    // The workflow passes the real address, so a fork builds for its own Pages site.
    const site = (process.env.DOCS_URL || 'http://localhost:4173/lapis-sync').replace(/\/+$/, '')
    return {
      base: new URL(site).pathname.replace(/\/*$/, '/'),
      build: { outDir: 'dist-docs', rolldownOptions: { input: 'pages.html' } },
      plugins: [
        react(),
        markdownPages(site),
        { name: 'docs-site', writeBundle: ({ dir }) => writePages(dir ?? 'dist-docs', site) },
      ],
    }
  }
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  return { plugins: [react(), markdownPages(), siteUrlTags(env.VITE_PUBLIC_SITE_URL)] }
})
