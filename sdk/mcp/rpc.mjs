import { createInterface } from "node:readline";

export const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS =
  "Start with kino_docs_search and kino_contract to learn what the Kino plugin SDK allows.\n" +
  "Run kino_validate after every change to a plugin.\n" +
  "Kino Games (Kino Juegos, apiVersion 41, Kino 1.1.0+): local canvas games. Use the prompt new-game, kino_create_plugin with kind \"game\", and kino_contract { topic: \"games\" }.";

class RpcError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function serve(spec, { input = process.stdin, output = process.stdout } = {}) {
  const send = (msg) => output.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  const tools = new Map(spec.tools.map((t) => [t.name, t]));
  const resources = new Map(spec.resources.map((r) => [r.uri, r]));
  const prompts = new Map(spec.prompts.map((p) => [p.name, p]));

  const methods = {
    initialize: (p) => ({
      protocolVersion: SUPPORTED_PROTOCOLS.includes(p?.protocolVersion) ? p.protocolVersion : SUPPORTED_PROTOCOLS[0],
      capabilities: { tools: {}, resources: {}, prompts: {} },
      serverInfo: { name: spec.name, version: spec.version },
      instructions: INSTRUCTIONS,
    }),
    ping: () => ({}),
    "tools/list": () => ({
      tools: spec.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    }),
    "tools/call": async (p) => {
      const tool = tools.get(p?.name);
      if (!tool) return { content: [{ type: "text", text: `unknown tool ${p?.name}` }], isError: true };
      try {
        const r = await tool.handler(p.arguments ?? {});
        return { content: [{ type: "text", text: r.text }], isError: !!r.isError };
      } catch (e) {
        return { content: [{ type: "text", text: String(e?.message ?? e) }], isError: true };
      }
    },
    "resources/list": () => ({
      resources: spec.resources.map(({ uri, name, description, mimeType }) => ({ uri, name, description, mimeType })),
    }),
    "resources/read": async (p) => {
      const r = resources.get(p?.uri);
      if (!r) throw new RpcError(-32602, `unknown resource ${p?.uri}`);
      return { contents: [{ uri: r.uri, mimeType: r.mimeType, text: await r.read() }] };
    },
    "prompts/list": () => ({
      prompts: spec.prompts.map(({ name, description, arguments: args }) => ({ name, description, arguments: args })),
    }),
    "prompts/get": (p) => {
      const pr = prompts.get(p?.name);
      if (!pr) throw new RpcError(-32602, `unknown prompt ${p?.name}`);
      const args = p.arguments ?? {};
      for (const a of pr.arguments ?? []) {
        if (a.required && args[a.name] === undefined) throw new RpcError(-32602, `missing argument ${a.name}`);
      }
      return { description: pr.description, messages: [{ role: "user", content: { type: "text", text: pr.render(args) } }] };
    },
  };

  const handle = async (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return send({ id: null, error: { code: -32700, message: "parse error" } }); }
    if (!isObj(msg)) return send({ id: null, error: { code: -32600, message: "invalid request" } });
    const hasId = msg.id !== undefined && msg.id !== null;
    const fn = Object.hasOwn(methods, msg.method) ? methods[msg.method] : undefined;
    if (!hasId) return; // notification: no reply
    try {
      if (!fn) throw new RpcError(-32601, `method not found: ${msg.method}`);
      send({ id: msg.id, result: await fn(msg.params) });
    } catch (e) {
      send({ id: msg.id, error: { code: e instanceof RpcError ? e.code : -32603, message: String(e?.message ?? e) } });
    }
  };

  // Replies match by id, so a slow tools/call must not block later requests.
  createInterface({ input }).on("line", (l) => { handle(l).catch((e) => console.error(e)); });
}
