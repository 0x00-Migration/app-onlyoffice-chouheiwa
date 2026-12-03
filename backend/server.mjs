// acde backend entry (run by the system node/bun). The official DocService ships as a pkg
// binary whose own sources are V8 bytecode for its embedded Node v20, so they cannot run in
// the system runtime. We hand the work to the official binary running in pkg project mode
// (PKG_EXECPATH=execpath) executing backend/main.js: that embedded runtime is the single
// long-lived MAIN service process (DocService + embedded converter + integration adapter).
// This launcher stays alive only because acde monitors the pid it spawned; it forwards
// signals and reaps the child. All listening sockets are created by the child.
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const REPO = path.resolve(__dirname, '..');
const DS = process.env.OO_DOCSERVICE || path.join(process.env.OO_VENDOR || path.join(REPO, 'vendor', 'onlyoffice'), 'server', 'DocService', 'docservice');
const MAIN = path.join(__dirname, 'main.js');

if (!fs.existsSync(DS)) {
  console.error('backend: vendor DocService missing; run vendor/setup.sh first');
  process.exit(1);
}

const stdio = ['inherit', 'inherit', 'inherit'];
for (const fd of [3, 4]) {
  try { fs.fstatSync(fd); stdio[fd] = 'inherit'; } catch { /* fd not present */ }
}

const env = { ...process.env, PKG_EXECPATH: DS };
// 1.2.3 filters custom launch environment and does not package backend.env.
// Derive storage from the runtime's per-app directory, never the user's home.
if (!process.env.ACDE_APP_DATA) throw new Error('ACDE_APP_DATA is required');
env.OO_DATA_DIR = path.join(process.env.ACDE_APP_DATA, 'onlyoffice');
const child = spawn(DS, [MAIN], { env, stdio, cwd: REPO });

let shuttingDown = false;
child.on('error', (e) => { console.error('backend: handoff failed', e); process.exit(1); });
child.on('exit', (code, signal) => {
  if (shuttingDown) process.exit(code == null ? 0 : code);
  // unexpected child death: exit so acde can restart the backend cleanly
  console.error('backend: main service exited', code, signal);
  process.exit(code == null ? 1 : code);
});
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    shuttingDown = true;
    try { child.kill(sig); } catch {}
    setTimeout(() => process.exit(0), 65000).unref?.();
  });
}
