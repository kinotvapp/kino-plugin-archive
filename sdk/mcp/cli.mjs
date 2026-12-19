#!/usr/bin/env node
// Entry point: `mcp` serves over stdio; init/validate/run/seal/push pass through to the kit scripts.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { SERVER_SDK } from "./kit.mjs";

const KIT = ["init", "validate", "run", "seal", "push"];

const USAGE = `kino-plugin-sdk

Usage: cli.mjs <command> [args]

Commands:
  mcp        Serve the Kino SDK MCP server over stdio
  init       Create a plugin (kit init.mjs)
  validate   Check a plugin (kit validate.mjs)
  run        Run a plugin on the host (kit run.mjs)
  seal       Seal a secret (kit seal.mjs)
  push       Install a plugin on a device in developer mode (kit dev.mjs push; --watch re-pushes on save)

MCP client config (from a clone):
  claude mcp add kino -- node /path/to/sdk/mcp/server.mjs
  { "mcpServers": { "kino": { "command": "node", "args": ["/path/to/sdk/mcp/server.mjs"] } } }
`;

const [cmd, ...rest] = process.argv.slice(2);

if (cmd === "mcp") {
  const { start } = await import("./server.mjs");
  start();
} else if (KIT.includes(cmd)) {
  const child = spawn(process.execPath, [join(SERVER_SDK, (cmd === "push" ? "dev" : cmd) + ".mjs"), ...(cmd === "push" ? ["push"] : []), ...rest], { stdio: "inherit", shell: false });
  child.on("error", (e) => { console.error(`spawn error: ${e.message}`); process.exit(1); });
  child.on("close", (code) => process.exit(code ?? 1));
} else if (!cmd || cmd === "help" || cmd === "--help") {
  process.stdout.write(USAGE);
} else {
  process.stderr.write(`Unknown command: ${cmd}\n\n${USAGE}`);
  process.exit(2);
}
