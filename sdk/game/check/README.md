# Engine check

A game for [Kino](https://kinotvapp.github.io/kino-plugins/): a local HTML/canvas page (`game/`) that runs offline.

## Develop

```
# once: copy sdk/ (without sdk/test/) and contract.json into this folder
npm run build      # lists game/ into kino-plugin.json (screen.web.files) with sizes and hashes
node sdk/validate.mjs .
npm run sign       # build + sign (v2): needs kino-author-key.pem (node sdk/seal.mjs --keygen) and your repo in package.json
```

- `game/main.js` is the game, `game/kit/` the game kit (copied: the page has no network), `game/sprites/` your art.
- Every text goes through `t({ es, en })` so it shows in Spanish and English.

## Why validate lists game/probe/

`game/probe/` holds markup Kino must refuse with 403 (link tags, frames, srcdoc, XML entities, xml-stylesheet, an ESC
byte); the Network 2 tile fetches each file. `node sdk/validate.mjs .` lists exactly those 13 files and nothing else:
any other ✗ line is a real problem. A real game has none of them: no `<link>` tags (CSS in `<style>` or `@import`, fonts
in `@font-face`), no frames, no inline `on*` handlers, no `javascript:` URLs, no `document.write`.

## The 3D tile

`game/lib/` is three.js r185 (MIT, `game/lib/LICENSE.txt`), vendored unmodified and loaded through the import map in
`game/index.html`. `game/assets/model.glb` is made by `node make-model.mjs` (no third-party asset).
