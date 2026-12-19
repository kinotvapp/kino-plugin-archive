import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { contract } from "../contract.mjs";
import { serve } from "./rpc.mjs";
import { readTools, readResources } from "./tools-read.mjs";
import { kitTools } from "./tools-kit.mjs";
import { prompts } from "./prompts.mjs";

export function start(io) {
  serve({
    name: "kino-plugin-sdk",
    version: "api-" + contract.maxApiVersion,
    tools: [...readTools, ...kitTools],
    resources: readResources,
    prompts,
  }, io);
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) start();
