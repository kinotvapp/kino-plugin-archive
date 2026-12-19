import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

export const DOCS_URL = "https://kinotvapp.github.io/kino-plugins/llms-full.txt";
export const AGENTS_URL = "https://kinotvapp.github.io/kino-plugins/AGENTS.md";

export async function loadText(url, {
  cacheDir = join(tmpdir(), "kino-plugin-sdk-mcp-" + (process.getuid?.() ?? userInfo().username)), ttlMs = 86400000, fetchImpl = fetch, now = Date.now,
  file = process.env.KINO_MCP_DOCS_FILE,
} = {}) {
  if (file && url === DOCS_URL) return readFile(file, "utf8");
  // Test-only: points the docs download at a dead address.
  if (url === DOCS_URL && process.env.KINO_MCP_DOCS_URL_OVERRIDE) url = process.env.KINO_MCP_DOCS_URL_OVERRIDE;
  const path = join(cacheDir, url.split("/").filter(Boolean).pop());
  let mtime = null;
  try { mtime = (await stat(path)).mtimeMs; } catch {}
  if (mtime !== null && now() - mtime <= ttlMs) return readFile(path, "utf8");
  try {
    const res = await fetchImpl(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    try { await mkdir(cacheDir, { recursive: true }); await writeFile(path, text); }
    catch (e) { console.error(`kino-mcp: cannot write docs cache: ${e.message}`); }
    return text;
  } catch (e) {
    if (mtime !== null) return readFile(path, "utf8");
    throw new Error(`cannot reach ${url} and there is no cached copy; set KINO_MCP_DOCS_FILE to a local llms-full.txt`);
  }
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export function splitSections(text) {
  const out = [];
  const pre = text.split(/<!-- page: /)[0].match(/^Source:\s*(\S+)/m);
  let page = pre ? pre[1] : DOCS_URL, cur = null, fence = false;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^<!-- page: (\S+) /);
    if (m) { page = m[1]; cur = null; continue; }
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const h = !fence && line.match(/^(#{1,3}) (.*)$/);
    if (h) {
      const attr = h[2].match(/\s*\{[^}]*#([\w-]+)[^}]*\}\s*$/);
      const heading = (attr ? h[2].slice(0, attr.index) : h[2]).trim();
      cur = { heading, url: h[1] === "#" ? page : `${page}#${attr ? attr[1] : slug(heading)}`, body: "", page };
      out.push(cur);
    } else if (cur) cur.body += line + "\n";
  }
  return out;
}

// The reference dumps are served by kino_contract and the kino:// resources.
const DUMP = /^`?(contract\.json|kino\.d\.ts)`?$/i;

export function search(sections, query, limit = 5) {
  const terms = query.toLowerCase().split(/\s+/).filter((t) => t.length >= 2);
  const hits = (s, t) => { let n = 0, i = -1; while (n < 2 && (i = s.indexOf(t, i + 1)) !== -1) n++; return n; };
  const scored = [];
  sections.forEach((s, idx) => {
    if (DUMP.test(s.heading)) return;
    const h = s.heading.toLowerCase(), b = s.body.toLowerCase();
    let score = 0, first = -1, inHeading = 0;
    for (const t of terms) {
      const hh = h.includes(t);
      if (hh) { score += 10; inHeading++; }
      score += hits(b, t);
      const p = b.indexOf(t);
      if (p !== -1 && (first === -1 || p < first)) first = p;
    }
    if (terms.length && inHeading === terms.length) score += 10;
    if (!score) return;
    const from = Math.max(0, first === -1 ? 0 : first - 100);
    scored.push({ heading: s.heading, url: s.url, snippet: s.body.slice(from, from + 300).trim(), score, idx });
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, limit).map(({ idx, ...r }) => r);
}

export function findSection(sections, heading) {
  const l = heading.toLowerCase();
  return sections.find((s) => s.heading === heading) || sections.find((s) => s.heading.toLowerCase() === l)
    || sections.find((s) => s.heading.toLowerCase().includes(l));
}
