'use strict';
// Single main Node process: the official compiled DocService (embedded Node v20) runs this
// file in pkg project mode. DocService + embedded converter + this integration adapter all
// live in ONE process; x2t is a native subprocess. All IPC is private unix sockets, no TCP.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');

const P = require('./lib/paths');
const store = require('./lib/store');
const config = require('./lib/config');
const routes = require('./lib/routes');
const files = require('./lib/files');
const life = require('./lib/lifecycle');
const sharp = require('./lib/sharp');

const LOG = path.join(P.logs, 'backend.log');
function log(obj) {
  const line = JSON.stringify({ time: new Date().toISOString(), ...obj });
  try { fs.appendFileSync(LOG, line + '\n'); } catch {}
  console.log('[backend]', line);
}

P.ensureDirs();
store.load();
recoverForgotten();
config.generate();

// Remove stale private sockets from a previous run (single-instance deployment).
for (const s of [P.serviceSock, P.filesSock]) {
  try { fs.unlinkSync(s); } catch {}
}

process.env.NODE_ENV = 'production';
process.env.NODE_CONFIG_DIR = P.config;
if (!process.env.ACDE_APP_SOCKETS && !process.env.ACDE_APP_ID && !process.env.ACDE_APP_CHANNEL) {
  process.env.ACDE_APP_SOCKETS = P.run; // standalone verification fallback
}

// acde unix-socket / fd-channel listen shim (official acdev preload, unmodified).
require('./acde-listen.js');

// Boot the official DocService (memory queue/sql/pubsub, embedded converter) on service.sock.
require('/snapshot/server/DocService/sources/server.js');
log({ event: 'docservice-booted', serviceSock: P.serviceSock });

// In-process local file adapter for download + save callback (no TCP self-call).
const filesServer = http.createServer((req, res) => { files.handle(req, res); });
filesServer.listen(P.filesSock, () => log({ event: 'files-listen', sock: P.filesSock }));

// API + editor server on the acde backend port; everything else proxies to DocService.
const apiServer = http.createServer(async (req, res) => {
  let handled = false;
  try { handled = await routes.handle(req, res); }
  catch (e) { if (!res.headersSent) { res.writeHead(500); res.end('internal error'); } log({ event: 'api-error', error: String(e) }); return; }
  if (handled) return;
  proxyHttp(req, res);
});
apiServer.on('upgrade', (req, socket, head) => proxyUpgrade(req, socket, head));
apiServer.listen(3000, () => log({ event: 'api-listen', port: 3000 }));

const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection']);
const APP_ORIGIN = process.env.OO_APP_ORIGIN || 'acde.local';
function fwdHeaders(req) {
  const h = { ...req.headers };
  for (const k of Object.keys(h)) if (HOP.has(k.toLowerCase())) delete h[k];
  // DocService builds browser-facing URLs (Editor.bin, cache) from x-forwarded-host. Force the
  // app origin so those URLs route back through the acde transport to this backend.
  h.host = APP_ORIGIN;
  h['x-forwarded-host'] = APP_ORIGIN;
  h['x-forwarded-proto'] = 'http';
  return h;
}
function proxyHttp(req, res) {
  const up = http.request({ socketPath: P.serviceSock, path: req.url, method: req.method, headers: fwdHeaders(req) }, r => {
    // Connection framing belongs to this hop. Forwarding DocService keep-alive
    // made the native client wait for its idle timeout for each script batch.
    const headers = { ...r.headers };
    for (const key of Object.keys(headers)) if (HOP.has(key.toLowerCase())) delete headers[key];
    res.writeHead(r.statusCode, headers); r.pipe(res);
  });
  up.on('error', e => { log({ event: 'proxy-error', url: req.url, error: String(e) }); if (!res.headersSent) { res.writeHead(502); res.end('upstream unavailable'); } });
  req.pipe(up);
}
function proxyUpgrade(req, socket, head) {
  const remote = net.connect(P.serviceSock, () => {
    const h = { ...req.headers, host: APP_ORIGIN, 'x-forwarded-host': APP_ORIGIN, 'x-forwarded-proto': 'http' }; // keep Upgrade/Connection/sec-websocket-*
    remote.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries(h).map(([k, v]) => `${k}: ${v}\r\n`).join('') + '\r\n');
    if (head && head.length) remote.write(head);
    remote.pipe(socket); socket.pipe(remote);
  });
  remote.on('error', () => socket.destroy());
  socket.on('error', () => remote.destroy());
  socket.on('close', () => remote.destroy());
}

// ---- lifecycle / exit protection ----
life.setIdleHandler(() => log({ event: 'idle-grace-expired', editors: life.totalEditors() }));

function recoverForgotten() {
  const root = path.join(P.cache, 'forgotten');
  if (!fs.existsSync(root)) return;
  let recovered = 0;
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(full); continue; }
      if (!/^output\./.test(ent.name)) continue;
      const folder = path.basename(dir);
      const id = folder.split('.')[0];
      const meta = store.get(id);
      if (!meta) continue;
      try {
        const buf = fs.readFileSync(full);
        const cur = store.readCurrent(id);
        const st = fs.statSync(full);
        if (!cur || st.mtimeMs > new Date(meta.updatedAt).getTime()) {
          store.persistSave(id, buf, 'recovered');
          recovered++;
          log({ event: 'forgotten-recovered', id, bytes: buf.length });
        }
      } catch (e) { log({ event: 'recover-error', id, error: String(e) }); }
    }
  };
  try { walk(root); } catch (e) { log({ event: 'recover-scan-error', error: String(e) }); }
  if (recovered) log({ event: 'forgotten-recovery-done', recovered });
}

let exiting = false;
async function graceful(reason) {
  if (exiting) return; exiting = true;
  life.beginShutdown();
  log({ event: 'shutdown-start', reason });
  try {
    const r = await life.flushAll();
    log({ event: 'shutdown-flushed', results: r });
  } catch (e) { log({ event: 'shutdown-flush-error', error: String(e) }); }
  await new Promise(resolve => {
    let done = false; const fin = () => { if (!done) { done = true; resolve(); } };
    setTimeout(fin, 3000).unref?.();
    try { filesServer.close(fin); } catch { fin(); }
    try { apiServer.close(fin); } catch { fin(); }
  });
  log({ event: 'shutdown-complete', reason });
}

const realExit = process.exit;
process.exit = function (code) {
  if (exiting) return realExit(code);
  graceful('process.exit').finally(() => realExit(code));
};
process.on('SIGTERM', () => { graceful('SIGTERM').finally(() => realExit(0)); });
process.on('SIGINT', () => { graceful('SIGINT').finally(() => realExit(0)); });

log({ event: 'ready', sharp: sharp.status(), data: P.DATA, pid: process.pid, node: process.version });