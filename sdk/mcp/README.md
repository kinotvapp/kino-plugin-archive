# Kino SDK MCP server

## Español

Un servidor MCP (stdio, sin dependencias, Node 18+) para que tu asistente de IA escriba plugins de Kino con el kit del SDK.

### Qué ofrece

**9 herramientas**
- `kino_docs_search`: busca en la documentación de plugins de Kino.
- `kino_docs_read`: lee una página de la documentación.
- `kino_contract`: devuelve el contrato (capacidades y apiVersion) leído de `contract.json`; el tema `games` (o `screen.web`) devuelve los bloques de Kino Juegos (`manifest.screen.web` y `kinoWeb`).
- `kino_examples`: lista y muestra plugins de ejemplo.
- `kino_create_plugin`: crea un plugin nuevo con el kit (`init`). También crea un juego de Kino Juegos con `kind: "game"` (apiVersion 41, Kino 1.1.0+; `with` acepta `rigid` y `raycast`); tras tocar `game/` ejecuta `npm run build` para refrescar `screen.web.files`.
- `kino_validate`: valida un plugin con el kit.
- `kino_run`: ejecuta un plugin en el host de pruebas del kit.
- `kino_sign`: genera una llave de autor, firma un manifiesto o sella un secreto por su nombre.
- `kino_push`: instala el plugin en un aparato con Kino por el modo desarrollador (`sdk/dev.mjs push`) y devuelve la línea de resultado de Kino (instalado / pide permiso en el aparato / rechazado: motivo / modo desarrollador apagado). Necesita Kino 1.1.0 o posterior, Ajustes > Ajustes de todos los perfiles > Plugins > «Modo desarrollador de plugins» encendido, depuración adb encendida y `adb` en el PATH (o su ruta en la variable de entorno `ADB`). El primer envío pide el permiso a la persona en el aparato. No ofrece `--watch` (un proceso sin fin no cabe en una llamada): para reenviar en cada guardado, ejecuta `node sdk/dev.mjs push --watch` en una terminal. Tampoco `--build` ni `--adb`.

**3 recursos**: `kino://contract.json`, `kino://kino.d.ts`, `kino://AGENTS.md`.

**4 prompts**: `new-plugin`, `debug-plugin`, `upgrade-api-version`, `new-game` (Kino Games).

### Instalación (desde un clon)

Reemplaza `/ruta/a` por la ruta de tu clon de `kino-plugin-sdk`.

- **Claude Code:** `claude mcp add kino -- node /ruta/a/kino-plugin-sdk/sdk/mcp/server.mjs`; para pasar variables: `claude mcp add kino -e KINO_TMDB_KEY=… -- node /ruta/a/kino-plugin-sdk/sdk/mcp/server.mjs`
- **Claude Desktop y Cursor:**
  ```json
  { "mcpServers": { "kino": { "command": "node", "args": ["/ruta/a/kino-plugin-sdk/sdk/mcp/server.mjs"] } } }
  ```
- **VS Code** (`.vscode/mcp.json`):
  ```json
  { "servers": { "kino": { "type": "stdio", "command": "node", "args": ["/ruta/a/kino-plugin-sdk/sdk/mcp/server.mjs"] } } }
  ```
- **Copia propia de un plugin:** dentro de un plugin tuyo que ya trae `sdk/`, usa `node sdk/mcp/server.mjs`. `kino_validate` y `kino_run` usan los scripts del `sdk/` de la carpeta del plugin cuando los tiene (igual que su `npm test`); `kino_sign` siempre usa el kit del propio servidor.

También funciona como CLI: `node sdk/mcp/cli.mjs mcp | init | validate | run | seal | push`.

### Secretos y llaves

- Los secretos van en el archivo `.kino-secrets.json` del plugin, que escribes tú a mano. Nunca se los pases al asistente: `kino_sign` solo recibe un nombre y lee el valor de ese archivo.
- Tus llaves de autor viven en `~/.config/kino/`. Una llave dentro de un repositorio git se rechaza y el servidor nunca devuelve sus bytes.
- `KINO_TMDB_KEY` y `KINO_VAULT_SECRET` se ponen en el `env` de la configuración del cliente MCP.
- `KINO_MCP_DOCS_FILE` apunta a un archivo local con la documentación para trabajar sin conexión.

## English

A zero-dependency MCP server (stdio, Node 18+) that lets your AI assistant write Kino plugins with the SDK kit.

### What it offers

**9 tools**
- `kino_docs_search`: search the Kino plugin documentation.
- `kino_docs_read`: read a documentation page.
- `kino_contract`: return the contract (capabilities and apiVersion) read from `contract.json`.
- `kino_examples`: list and show example plugins.
- `kino_create_plugin`: create a new plugin with the kit (`init`).
- `kino_validate`: validate a plugin with the kit.
- `kino_run`: run a plugin on the kit's test host.
- `kino_sign`: generate an author key, sign a manifest, or seal a secret by name.
- `kino_push`: install the plugin on a device running Kino through developer mode (`sdk/dev.mjs push`) and return Kino's result line (installed / needs consent on the device / refused: why / developer mode off). Needs Kino 1.1.0 or later, Ajustes > Ajustes de todos los perfiles > Plugins > 'Modo desarrollador de plugins' on, adb debugging on, and `adb` in PATH (or its path in the `ADB` environment variable). The first push asks the person for consent on the device. It does not offer `--watch` (a process that never ends does not fit a tool call): to re-push on every save, run `node sdk/dev.mjs push --watch` in a terminal. Nor `--build` or `--adb`.

**3 resources**: `kino://contract.json`, `kino://kino.d.ts`, `kino://AGENTS.md`.

**4 prompts**: `new-plugin`, `debug-plugin`, `upgrade-api-version`, `new-game` (Kino Games).

### Install (from a clone)

Replace `/path/to` with the path of your `kino-plugin-sdk` clone.

- **Claude Code:** `claude mcp add kino -- node /path/to/kino-plugin-sdk/sdk/mcp/server.mjs`; to pass env vars: `claude mcp add kino -e KINO_TMDB_KEY=… -- node /path/to/kino-plugin-sdk/sdk/mcp/server.mjs`
- **Claude Desktop and Cursor:**
  ```json
  { "mcpServers": { "kino": { "command": "node", "args": ["/path/to/kino-plugin-sdk/sdk/mcp/server.mjs"] } } }
  ```
- **VS Code** (`.vscode/mcp.json`):
  ```json
  { "servers": { "kino": { "type": "stdio", "command": "node", "args": ["/path/to/kino-plugin-sdk/sdk/mcp/server.mjs"] } } }
  ```
- **A plugin's own copy:** inside a plugin you wrote that already ships `sdk/`, use `node sdk/mcp/server.mjs`. `kino_validate` and `kino_run` use the plugin folder's own `sdk/` scripts when it has them (same as its `npm test`); `kino_sign` always uses the server's own kit.

It also works as a CLI: `node sdk/mcp/cli.mjs mcp | init | validate | run | seal | push`.

### Secrets and keys

- Secrets go in the plugin's `.kino-secrets.json`, which you write by hand. Never give them to the assistant: `kino_sign` only takes a name and reads the value from that file.
- Your author keys live in `~/.config/kino/`. A key inside a git repository is refused and the server never returns its bytes.
- `KINO_TMDB_KEY` and `KINO_VAULT_SECRET` go in the `env` of your MCP client config.
- `KINO_MCP_DOCS_FILE` points to a local docs file for offline use.
