import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cut, findKit, SERVER_SDK } from "./kit.mjs";
import { DOCS_URL, AGENTS_URL, loadText, splitSections, search, findSection } from "./docs.mjs";

const sections = async () => splitSections(await loadText(DOCS_URL));
const fail = (e) => ({ text: String(e.message || e), isError: true });

const DTS_MISSING = "kino.d.ts is not in this kit copy; it is in https://github.com/kinotvapp/kino-plugin-sdk";
const TEMPLATES = [
  "kinotvapp/kino-plugin-archive — the simplest start",
  "kinotvapp/kino-plugin-own-server — the complete API demo (settings, auth, own servers, downloads, live channels)",
  "Kino Games (Kino Juegos, apiVersion 41): scaffold a game with `node sdk/init.mjs <folder> --kind game [--with rigid,raycast]` (or kino_create_plugin { kind: \"game\" }); the engine check plugin is sdk/game/check (its `npm run build` and `node sdk/validate.mjs .`)",
];
const BINARY = /\.(png|jpg|webp|gif|apk|jar|zip)$/i;

const dtsOf = (kit) => {
  const p = kit.contractPath && join(dirname(kit.contractPath), "kino.d.ts");
  return p && existsSync(p) ? p : null;
};

// Blocks run from a matching code line to the next blank line; comments never match.
function dtsBlocks(text, topic) {
  const t = topic.toLowerCase(), out = [], lines = text.split(/\r?\n/);
  const code = [];
  let inComment = false;
  for (const l of lines) {
    const tr = l.trim();
    if (inComment) { code.push(false); if (tr.includes("*/")) inComment = false; continue; }
    if (tr.startsWith("/*")) { code.push(false); inComment = !tr.includes("*/"); continue; }
    code.push(!tr.startsWith("//"));
  }
  for (let i = 0; i < lines.length && out.length < 8; i++) {
    if (!code[i] || !lines[i].toLowerCase().includes(t)) continue;
    let j = i;
    while (j < lines.length && lines[j].trim()) j++;
    out.push(lines.slice(i, j).join("\n").slice(0, 3000));
    i = j;
  }
  return out;
}

const BIG = 20000;
const size = (v) => JSON.stringify(v, null, 2).length;
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);

// Renders one contract block, or only its keys with sizes when it is large.
function render(path, v) {
  if (size(v) <= BIG || !isObj(v)) return `${path}: ${JSON.stringify(v, null, 2)}`;
  const rows = Object.keys(v).map((k) => `  ${k} (${size(v[k])} chars)`).join("\n");
  return `${path}: ${size(v)} chars, too large to print; keys:\n${rows}\nask kino_contract { topic: "${path}.<key>" } or read kino://contract.json`;
}

function exampleDirs(sdkDir) {
  const found = new Map();
  for (const root of [resolve(sdkDir, "../examples"), resolve(sdkDir, "../../docs/plugins/examples")]) {
    if (!existsSync(root)) continue;
    for (const d of readdirSync(root, { withFileTypes: true })) {
      if (d.isDirectory() && !found.has(d.name)) found.set(d.name, join(root, d.name));
    }
  }
  return found;
}

function walk(dir, base = dir) {
  const files = [];
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "node_modules") files.push(...walk(p, base)); }
    else if (!BINARY.test(e.name) && statSync(p).size <= 200 * 1024) files.push(p);
  }
  return files;
}

export const readTools = [
  {
    name: "kino_docs_search",
    description: "Search the Kino plugin authoring docs (llms-full.txt, cached a day). Returns the best matching sections with their URLs.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 20 } }, required: ["query"] },
    handler: async ({ query, limit = 5 } = {}) => {
      if (typeof query !== "string" || !query.trim()) return { text: "query is required", isError: true };
      try {
        const hits = search(await sections(), query, Math.min(20, Math.max(1, limit | 0 || 5)));
        if (!hits.length) return { text: `no section matches "${query}"; try other words or kino_contract` };
        return { text: cut(hits.map((h, i) => `${i + 1}. ${h.heading} — ${h.url}\n  ${h.snippet.replace(/\s+/g, " ")}`).join("\n")) };
      } catch (e) { return fail(e); }
    },
  },
  {
    name: "kino_docs_read",
    description: "Read a docs section by heading (section) or by URL (url: a section URL or a whole page URL). One of them is required.",
    inputSchema: { type: "object", properties: { section: { type: "string" }, url: { type: "string" } } },
    handler: async ({ section, url } = {}) => {
      if (!section && !url) return { text: "give section or url", isError: true };
      try {
        const all = await sections();
        // A page URL (no #anchor) returns the whole page, every section in order.
        let found = section ? [findSection(all, section)] : all.filter((s) => (url.includes("#") ? s.url === url : s.page === url));
        found = found.filter(Boolean);
        if (!found.length) return { text: `no section found for ${section || url}; use kino_docs_search`, isError: true };
        return { text: cut(found.map((s) => `${s.heading}\n${s.url}\n\n${s.body.trim()}`).join("\n\n")) };
      } catch (e) { return fail(e); }
    },
  },
  {
    name: "kino_contract",
    description: "The plugin contract (contract.json) of the kit: no topic gives an overview (apiVersion range, capabilities, topics); a topic gives that block plus the matching kino.d.ts declarations (topic `games` or `screen.web`: the Kino Games blocks manifest.screen.web and kinoWeb). folder = a plugin folder whose own sdk/ should be used.",
    inputSchema: { type: "object", properties: { topic: { type: "string" }, folder: { type: "string" } } },
    handler: async ({ topic, folder } = {}) => {
      const kit = findKit(folder);
      if (!kit.contractPath) return { text: "contract.json not found in this kit", isError: true };
      let c;
      try { c = JSON.parse(readFileSync(kit.contractPath, "utf8")); } catch (e) { return fail(e); }
      const keys = Object.keys(c).filter((k) => k !== "$comment");
      if (!topic) {
        const caps = c.capabilities || {};
        const versions = caps.apiVersions || {};
        const names = Array.isArray(caps.names) ? caps.names : Object.keys(versions);
        const capLines = names.map((n) => `  ${n} (apiVersion ${versions[n] ?? "base"})`).join("\n");
        return { text: cut(`apiVersion ${c.apiVersion}..${c.maxApiVersion}\ncapabilities:\n${capLines}\ntopics: ${keys.join(", ")}\nAsk kino_contract { topic } for one block, or kino_docs_search for prose.`) };
      }
      const t = String(topic).toLowerCase();
      let blocks;
      if (t === "games" || t === "screen.web") blocks = [["manifest.screen.web", c.manifest?.screen?.web], ["kinoWeb", c.kinoWeb]]; // Kino Games
      else if (t.includes(".")) {
        let cur = c, path = "";
        for (const seg of t.split(".")) {
          const ks = isObj(cur) ? Object.keys(cur).filter((k) => k !== "$comment") : [];
          const k = ks.find((x) => x.toLowerCase() === seg);
          if (!k) return { text: `no contract topic "${topic}"${path ? ` under ${path}` : ""}; keys: ${ks.join(", ") || "(none, it is a value)"}`, isError: true };
          cur = cur[k]; path = path ? `${path}.${k}` : k;
        }
        blocks = [[path, cur]];
      } else {
        let hit = keys.filter((k) => k.toLowerCase() === t);
        if (!hit.length) hit = keys.filter((k) => k.toLowerCase().includes(t));
        if (!hit.length) return { text: `no contract topic "${topic}"; topics: ${keys.join(", ")}`, isError: true };
        blocks = hit.map((k) => [k, c[k]]);
      }
      const json = blocks.map(([k, v]) => render(k, v)).join("\n\n");
      const dts = dtsOf(kit);
      const decl = dts ? dtsBlocks(readFileSync(dts, "utf8"), String(topic).split(".").pop()).join("\n\n") : DTS_MISSING;
      return { text: cut(`${json}\n\nkino.d.ts:\n${decl || "(no declaration mentions it)"}`) };
    },
  },
  {
    name: "kino_examples",
    description: "List the example plugins of the kit (no name) or read every file of one example (name). The list also points at the Kino Games scaffold (`init --kind game`) and the engine check (sdk/game/check).",
    inputSchema: { type: "object", properties: { name: { type: "string" } } },
    handler: async ({ name } = {}) => {
      const dirs = exampleDirs(findKit().sdkDir);
      if (!dirs.size) return { text: `${TEMPLATES.join("\n")}\nexamples live in https://github.com/kinotvapp/kino-plugin-sdk/tree/main/examples` };
      if (!name) {
        const rows = [...dirs].map(([n, d]) => {
          let m = {};
          try { m = JSON.parse(readFileSync(join(d, "kino-plugin.json"), "utf8")); } catch {}
          return `${n} — ${m.name ?? "?"} — ${m.description ?? ""} — ${(m.capabilities || []).join(", ")} — ${m.apiVersion ?? "?"}`;
        });
        return { text: cut([...rows, ...TEMPLATES].join("\n")) };
      }
      const dir = dirs.get(name);
      if (!dir) return { text: `no example "${name}"; examples: ${[...dirs.keys()].join(", ")}`, isError: true };
      return { text: cut(walk(dir).map((p) => `--- ${p.slice(dir.length + 1).replace(/\\/g, "/")} ---\n${readFileSync(p, "utf8")}`).join("\n\n")) };
    },
  },
];

export const readResources = [
  {
    uri: "kino://AGENTS.md", name: "AGENTS.md", description: "Rules for AI assistants authoring Kino plugins.",
    mimeType: "text/markdown", read: () => loadText(AGENTS_URL),
  },
  {
    uri: "kino://contract.json", name: "contract.json", description: "The plugin contract of this server's kit.",
    mimeType: "application/json", read: () => readFileSync(findKit().contractPath, "utf8"),
  },
  {
    uri: "kino://kino.d.ts", name: "kino.d.ts", description: "TypeScript declarations of the plugin runtime API.",
    mimeType: "text/plain", read: () => { const p = dtsOf(findKit()); return p ? readFileSync(p, "utf8") : DTS_MISSING; },
  },
];
