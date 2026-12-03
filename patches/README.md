# Patches

**No upstream patches are required.** The integration is implemented entirely as a middleware
/ adapter layer around the unmodified official DocService and editor:

- The official `pkg` DocService binary runs unmodified in project mode; the adapter
  (`backend/main.js` + `backend/lib/*`) mounts document APIs, editor routing, the save-callback
  file adapter and lifecycle around it.
- Editor HTML is served unmodified except for injecting `<script src="/top-shell.js">` and two
  `window.__OO_*` globals at the original editor path (response-level injection, not a source edit).
- `vendor/acdev/acde-listen.js` is the official acdev preload (AGPL), copied unmodified.
- Generated font/theme artifacts in `vendor/onlyoffice` are outputs of the official generators
  (`allfontsgen`, `allthemesgen`, `x2t -create-js-cache`), not JS source modifications.

If a future upstream change requires a patch, place it here with a description and prefer a
middleware approach first.