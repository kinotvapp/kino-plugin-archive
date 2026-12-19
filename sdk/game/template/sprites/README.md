# Your sprites

Drop your own art here and load it in `game/main.js` with `loadAssets({ images: { name: "sprites/name.png" } })`.

- Formats that work: `png`, `webp`, `jpg`, `jpeg`, `gif`, `svg`. Audio: `ogg`, `mp3`, `wav`, `m4a`. Data: `json` (atlases).
- `box.png` and `player.png` are plain coloured squares (placeholders): replace them, keep or change the names.
- Use only letters, digits, `.`, `_` and `-` in file names. Each file up to 64 MB, 128 MB in total, 200 files.
- After adding or changing a file run `npm run build` so Kino learns its size and hash (never write them by hand).
