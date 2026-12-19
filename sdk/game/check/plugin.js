// The game is the page in game/ (see game/main.js). This script only answers the page's Script tile:
// kino.script.call("hello", arg) runs web_hello here, which also posts a message back with kino.web.post.
export async function web_hello(arg, ctx) {
  const posted = await kino.web.post({ line: "hello from plugin.js", action: !!ctx?.action });
  return { hello: arg?.from ?? null, at: Date.now(), action: !!ctx?.action, posted };
}
