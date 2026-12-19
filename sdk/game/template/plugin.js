// Kino requires an entry script. The game is the page in game/ (see game/main.js); this script is what the page can ask for
// anything a plugin does (kino.fetch on your hosts, kino.ai, kino.identity...): kino.script.call("hello", arg) in the page runs
// web_hello(arg, ctx) here. ctx.action is true when the person pressed something on the page in the last 2 seconds.
// Declaring another capability needs "hosts" in kino-plugin.json, like any plugin. Docs: web-canvas.md, section kino.script.
export async function web_hello(arg, ctx) {
  const name = arg && typeof arg.name === "string" ? arg.name.slice(0, 40) : "";
  return { text: name ? `Hola, ${name}` : "Hola", action: ctx.action };
}
