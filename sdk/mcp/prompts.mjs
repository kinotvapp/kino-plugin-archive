// Guided workflows: each renders numbered steps naming the MCP tools verbatim.
const steps = (list) => list.map((s, i) => `${i + 1}. ${s}`).join("\n");

export const prompts = [
  {
    name: "new-plugin",
    description: "Build a new Kino plugin for a site, from scaffold to validated and run.",
    arguments: [
      { name: "site", description: "The site's URL", required: true },
      { name: "content", description: 'Kind of content: "movies and series", "live TV", "music" or "podcasts"', required: false },
    ],
    render: ({ site, content }) => `Build a Kino plugin for ${site}${content ? ` (${content})` : ""}. Follow these steps:\n` + steps([
      `Read the resource kino://AGENTS.md, then call kino_docs_search for ${content || "the content kind you are building"} to find the matching guide.`,
      `Look at ${site}: how it lists, searches and plays items, and which hosts it calls.`,
      `Call kino_create_plugin with the host of ${site} as the plugin's host.`,
      "Write plugin.js and kino-plugin.json: declare every export you implement and every host you fetch.",
      "Call kino_validate on the plugin folder.",
      "Call kino_run for each export the manifest declares.",
      "Fix every dropped entry: read its drop reason, correct the plugin, and re-run until nothing is dropped.",
      'For each secret, ask the person to write the value themselves in .kino-secrets.json ({ "<name>": "…" }); never ask for the value and never type it yourself. Then call kino_sign { action: "seal", name }.',
      "Optional: try it on a device with kino_push (developer mode; the person must have it on in Kino and adb debugging on).",
    ]),
  },
  {
    name: "debug-plugin",
    description: "Find and fix why a plugin function returns nothing or drops entries.",
    arguments: [
      { name: "folder", description: "Path of the plugin folder", required: true },
      { name: "fn", description: "The export to debug, e.g. search", required: true },
    ],
    render: ({ folder, fn }) => `Debug the function "${fn}" of the plugin in ${folder}. Follow these steps:\n` + steps([
      `Call kino_validate on ${folder} and read every finding.`,
      `Call kino_validate with { run: "${fn}" } on ${folder} to run it.`,
      "Read each drop reason in the output; they say which field or entry was rejected and why.",
      'Call kino_docs_read { url: "https://kinotvapp.github.io/kino-plugins/en/engine-limits/" }: its section "What the kit cannot copy" lists where the kit differs from the app.',
      `Fix the plugin, then re-run kino_validate { run: "${fn}" } until no entry is dropped.`,
      `Optional: try it on a device with kino_push { folder: "${folder}" } (developer mode; the person must have it on in Kino and adb debugging on).`,
    ]),
  },
  {
    name: "upgrade-api-version",
    description: "Move a plugin to a newer apiVersion and apply what changed.",
    arguments: [
      { name: "folder", description: "Path of the plugin folder", required: true },
      { name: "target", description: "The apiVersion to upgrade to", required: true },
    ],
    render: ({ folder, target }) => `Upgrade the plugin in ${folder} to apiVersion ${target}. Follow these steps:\n` + steps([
      `Read the apiVersion in ${folder}'s kino-plugin.json manifest.`,
      'Call kino_contract { topic: "apiVersionFromApp" } to see which Kino app version carries each apiVersion.',
      `Call kino_docs_read { url: "https://kinotvapp.github.io/kino-plugins/en/changelog/" } and read what changed for each version between the current one and ${target}.`,
      "List what changes for this plugin: new capabilities, renamed or removed behavior.",
      `Change apiVersion to ${target} in the manifest and apply the code changes you listed.`,
      `Call kino_validate on ${folder}.`,
    ]),
  },
];
