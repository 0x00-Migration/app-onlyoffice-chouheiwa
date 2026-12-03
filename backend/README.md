# ONLYOFFICE single-process backend

Official ONLYOFFICE DocumentServer **v10.0.0-169** (amd64 deb) running as a **single main
Node process** with the integration adapter in the same process. No TCP is opened; all IPC
is over private Unix sockets. Upstream editor / DocService JS is **unmodified** (no patches).

## Process model

`backend/server.mjs` is the acde backend entry (run by the system node/bun). The official
DocService ships as a `pkg` binary whose own sources are V8 bytecode for its embedded Node
v20.20.0, so they cannot run in the system runtime. The launcher therefore hands off to the
official binary in **pkg project mode** (`PKG_EXECPATH=<execpath>`) executing `backend/main.js`.
That embedded runtime is the single long-lived main service process:

- official `DocService` (memory queue / memory SQL / memory pubsub, `editorDataMemory`)
- official **embedded converter** + native **x2t** subprocess
- this integration adapter (document API, editor routing, save callback, lifecycle)

The launcher stays alive only because acde monitors the pid it spawned; it forwards signals
and reaps the child. All listening sockets are created by the child.

## Sockets (all Unix, no TCP)

- acde backend port `3000` → `$ACDE_APP_SOCKETS/3000.sock` (or fd channel): the app-facing
  HTTP/WS server. Serves `/api/*`, `/editor/{id}`, `/top-shell.js`, the editor HTML, and
  proxies `/doc/*` (socket.io collaboration), static assets and `/healthcheck` to DocService.
- `<data>/run/service.sock`: official DocService internal socket (proxy + convert/command calls).
- `<data>/run/files.sock`: in-process local file adapter for document **download** and save
  **callback** (`requestDefaults.socketPath`). Reads/writes disk directly; no HTTP self-call
  over the network.

`<data>` = `${ACDE_APP_DATA}/onlyoffice`, derived explicitly by the launcher.
Custom terminal variables are filtered by 1.2.3. Missing `ACDE_APP_DATA` is an
error rather than a fallback to another data directory. Standalone backend tests
may still set `OO_DATA_DIR` when starting `main.js` directly.

## Reproducible setup

```sh
vendor/setup.sh          # fetch/verify deb (sha256 pinned), stage resources, generate fonts/themes
```

`vendor/setup.sh` excludes `help` and unused services (Metrics/welcome), keeps only `en_US`/
`en_GB` dictionaries (the deb ships no zh dictionary), and runs the official `allfontsgen` /
`allthemesgen` / `x2t -create-js-cache`. Generated artifacts (fonts, AllFonts.js, Images,
font_selection.bin) are official generator outputs, not source edits. Licenses:
`vendor/ONLYOFFICE-LICENSE.txt`, `vendor/acdev/LICENSE` (AGPL acde preload),
`vendor/onlyoffice/LICENSE.txt`. Provenance: `vendor/onlyoffice/PROVENANCE.json`.

## Run

acde app backend declaration (integration task owns `acde.config.jsonc`):
`backend: { entry: "backend/server.mjs", port: 3000, lifetime: "app" }`, assets map `backend/`,
`vendor/`, `web/`. Env: `OO_VENDOR` (path to `vendor/onlyoffice`), `OO_DATA_DIR` (standalone tests only),
`OO_WEB_TOPSHELL` (path to `web/top-shell.js`), `OO_APP_ORIGIN` (default `acde.local`).

Standalone verification (no acde):

```sh
OO_DATA_DIR=/tmp/oo-test PKG_EXECPATH="$PWD/vendor/onlyoffice/server/DocService/docservice" \
  vendor/onlyoffice/server/DocService/docservice backend/main.js
# then: curl --unix-socket /tmp/oo-test/run/3000.sock http://localhost/api/health
```

## Editor routing

acde's page-worker ignores `<base href>` and resolves relative scripts against the page URL,
so the editor must live at its original path. `GET /editor/{id}?userId&userName&mode` returns
**explicit navigation** to `/web-apps/apps/{editor}/main/index.html?id={id}&userId&userName&mode`; that handler
injects `window.__OO_DOC_ID__` / `window.__OO_EDITOR_QUERY__` and `<script src="/top-shell.js">`.
`/top-shell.js` serves the frontend `web/top-shell.js` (override `OO_TOPSHELL`).

## Save / exit protection

- `autoAssembly` enabled: `interval 5m`, `step 1m` (periodic forcesave callback ≤ every minute).
- forcesave targets the **active session key** (`openKey`), distinct from the bumped content
  version used for the next open. CommandService `error 4` = no changes → `{requested:false,
  unchanged:true, lastSave}`; `error 0` → callback ACK persists then `pending:false`.
- Last-window `POST /api/session/leave` forcesaves and **waits for the save ACK** before returning
  `saved:true`, then arms an idle grace (`IDLE_GRACE` 20s).
- `SIGTERM`/`SIGINT` → graceful `flushAll` forcesaves every opened document and waits for ACKs
  (bounded by `FORCE_SAVE_ACK_TIMEOUT` 60s, **not** a fixed 3s loss budget), then exits.
- On boot, `recoverForgotten` restores any `cache/forgotten/<key>/output.*` left by DocService.

## sharp

Optional native image helper (`lib/sharp.js`). If `sharp` cannot load it degrades gracefully
(thumbnails skipped); startup is never blocked.