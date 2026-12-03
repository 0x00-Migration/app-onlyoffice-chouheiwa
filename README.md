# ONLYOFFICE for acde

Local DOCX, XLSX and PPTX editing using the unmodified official ONLYOFFICE
10.0.0-169 editors, a private DocService and native x2t conversion.

## Build (Linux amd64)

Use acdev 2.0.4, Node.js, Bun, curl, dpkg-deb and rsync. Run:

```sh
bun install --frozen-lockfile
bash vendor/setup.sh
bun run check
bun run build
```

`vendor/setup.sh` verifies the pinned official deb checksum and runs the official
font/theme generators. Generated vendor resources are excluded from Git and
assembled in CI. The resulting `.acde/` package includes their licenses and
provenance. It is approximately 1.4 GB and contains native Linux amd64 binaries.
The Actions artifact contains `onlyoffice-linux-amd64.tar.gz`; extract it with
`tar -xzf` to retain the executable permissions of DocService and x2t.

The acdev 2.0.4 native builder supports static projects only. `scripts/build.mjs`
uses that builder for the frontend, copies `backend.files` with executable modes,
and adds the backend/assets entries to the documented package manifest. It does
not bundle or modify upstream JavaScript. The backend starts at
`/onlyoffice-backend/backend/server.js`; all runtime resources are relative to
that packaged entry, without workspace dependencies.

## Run

```sh
acdev runtime app .acde
```

Standalone mode supports one window. For multiple windows, make the package
available through `ACDE_PATH` alongside an installed acde desktop and run
`acdev runtime desktop <desktop-id>`. The second-window action uses the native
`newWindow` option and a separate editor identity. Backend lifetime is `app`, so
host desktop windows share one backend. Guest sessions may have different
backend lifetime behavior and require their own acceptance test.

Documents, caches and the persistent storage signing secret live under
`${ACDE_APP_DATA}/onlyoffice`. Use a fresh `XDG_DATA_HOME` for isolated validation;
keep Unix socket paths short. Never package data directories or generated secrets.
The backend listens only on private Unix sockets. JWT is disabled for this local
instance. See `backend/README.md` for service and protocol details.

Explicit Save and Save and Return wait for durable save acknowledgement. Native
window close uses a beforeclose veto, waits for save/leave acknowledgement, then
closes. A forced process/window kill is not equivalent to this path.

The internal Gateway protocol is pinned to the official release and needs
regression testing on upgrades. IME, native desktop behavior and guest runtime
behavior must be assessed using real OS input, not synthetic composition events.
