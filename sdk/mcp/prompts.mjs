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
  {
    name: "new-game",
    description: "Build a Kino Games (Kino Juegos) game: a local canvas page that runs offline, from scaffold to run on a device.",
    arguments: [
      { name: "idea", description: "The game idea, e.g. a platformer where a cat collects fish", required: true },
      { name: "genre", description: 'Genre, e.g. "platformer", "puzzle", "first-person maze"', required: false },
      { name: "dimension", description: '"2D" (canvas, the default) or "3D" (three.js)', required: false },
    ],
    render: ({ idea, genre, dimension }) => `Build a Kino Games game: ${idea}${genre ? ` (${genre})` : ""}${dimension ? `, ${dimension}` : ""}. Follow these steps:\n` + steps([
      'Read the resource kino://AGENTS.md, then call kino_docs_search for "Kino Games" and for "screen.web" and read the web-canvas guide; call kino_contract { topic: "games" } for the manifest limits (files, bytes, extensions).',
      `Decide ${dimension || "2D or 3D"}: 2D uses the canvas and the game kit in game/kit/; 3D uses three.js (vendored under game/lib/, loaded through an import map) with glb/gltf models. Respect the limits: 64 MB per file and 128 MB in all.`,
      'Call kino_create_plugin with kind "game" (apiVersion 41, Kino 1.1.0+), a folder, id and name. Add with ["rigid"] for rigid-body physics (planck.js) or with ["raycast"] for first-person raycasting only if the game needs them.',
      "If you have other MCP servers for art, use them: a Piskel MCP for sprites (its export_atlas JSON loads with Sheet.fromAtlas), a Tiled MCP for maps (the kit's loadTiled reads orthogonal Tiled JSON maps, .tmj or .json with .tsj tilesets; never .tmx), a three.js docs or models MCP for 3D (check each model's license and keep files under the limits).",
      "Write the game under game/ (game/main.js, sprites, sounds). Every user-facing text goes through t({ es, en }) so it shows in Spanish and English. Run npm run build in the folder after any change under game/ to refresh screen.web.files.",
      "Respect the rules: the page has no network at all (network wall), no frames, object or embed, no <link> elements, no inline on* handlers; rooms (kino.room) work only with codes the person types.",
      "Run the engine check in sdk/game/check if you need to see how a feature behaves on Kino (its README has the commands), and fix what it shows.",
      "Call kino_validate on the game folder and fix every finding.",
      "Call kino_run for the functions the manifest declares, if any.",
      "Optional: try it on a device with kino_push (developer mode; Kino 1.1.0+, the person must have it on in Kino and adb debugging on). Tell the person to run `node sdk/dev.mjs push --watch` in a terminal in the game folder to reload the open game on every save.",
    ]),
  },
];
