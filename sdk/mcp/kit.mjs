// Finds the kit (the plugin's own sdk/ or this server's) and runs its CLI scripts safely.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SERVER_SDK = dirname(dirname(fileURLToPath(import.meta.url)));

const BLOCKED = ["KINO_SDK_NO_SANDBOX", "KINO_SEAL_PUBLIC_KEY", "KINO_VAULT_SECRET", "KINO_TMDB_KEY"];
const MAX_TIMEOUT = 600000;

function readContract(sdkDir) {
  for (const rel of ["../contract.json", "../../docs/plugins/contract.json"]) {
    const p = resolve(sdkDir, rel);
    if (!existsSync(p)) continue;
    try {
      const n = JSON.parse(readFileSync(p, "utf8")).maxApiVersion;
      return { contractPath: p, maxApiVersion: typeof n === "number" ? n : null };
    } catch { return { contractPath: p, maxApiVersion: null }; }
  }
  return { contractPath: null, maxApiVersion: null };
}

export function findKit(folder) {
  const own = folder ? join(folder, "sdk") : null;
  const plugin = own && existsSync(join(own, "validate.mjs"));
  const sdkDir = plugin ? own : SERVER_SDK;
  return { sdkDir, source: plugin ? "plugin" : "server", ...readContract(sdkDir) };
}

export function kitBanner(kit) {
  const which = kit.source === "plugin" ? "plugin's own sdk/" : "this server's sdk/";
  let s = `kit: ${which} (${kit.sdkDir}), apiVersion max ${kit.maxApiVersion}`;
  if (kit.source === "plugin") {
    const m = readContract(SERVER_SDK).maxApiVersion;
    if (m !== kit.maxApiVersion) {
      s += `\nwarning: this server's kit is at apiVersion ${m}; the plugin's sdk/ copy is at ${kit.maxApiVersion}. Update the older one.`;
    }
  }
  return s;
}

export function childEnv(extra = {}) {
  const env = { ...process.env };
  for (const [k, v] of Object.entries(extra)) if (/^KINO_[A-Z0-9_]+$/.test(k)) env[k] = v;
  for (const k of BLOCKED) delete env[k];
  // Secrets only work from the server's own environment, so re-add them if inherited.
  for (const k of ["KINO_VAULT_SECRET", "KINO_TMDB_KEY"]) if (process.env[k] !== undefined) env[k] = process.env[k];
  return env;
}

export function runKit(kit, script, args, { cwd, input, env, timeoutMs = 120000 } = {}) {
  const ms = Math.min(Math.max(Number(timeoutMs) || 120000, 1), MAX_TIMEOUT);
  return new Promise((done) => {
    let output = "", dropped = 0, timedOut = false, settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (dropped) output += `\n[output truncated: ${dropped} more characters]`;
      done({ code, output, timedOut, timeoutMs: ms });
    };
    const child = spawn(process.execPath, [join(kit.sdkDir, script + ".mjs"), ...args], { cwd, env: childEnv(env), shell: false });
    const timer = setTimeout(() => {
      timedOut = true; child.kill();
      // A trapped signal or a grandchild holding the pipes would keep 'close' from firing.
      setTimeout(() => { child.kill("SIGKILL"); finish(null); }, 2000).unref();
    }, ms);
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    // Cap the buffer: a runaway console.log loop must not exceed V8's string limit.
    const take = (d) => { const room = Math.max(0, 120000 - output.length); output += d.slice(0, room); dropped += d.length - Math.min(room, d.length); };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (e) => { output += `spawn error: ${e.message}`; finish(null); });
    child.on("close", (code) => finish(code));
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

export function cut(text, max = 60000) {
  return text.length <= max ? text : `${text.slice(0, max)}\n… [cut: ${text.length - max} more characters]`;
}

export function kitResult(kit, r) {
  let text = `${kitBanner(kit)}\n${cut(r.output)}`;
  if (r.timedOut) text += `\n[timed out after ${r.timeoutMs} ms; the process was stopped]`;
  return { text, isError: r.code !== 0 || !!r.timedOut };
}
