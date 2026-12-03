'use strict';
const fs = require('node:fs');
const path = require('node:path');
const P = require('./paths');
const store = require('./store');
const convert = require('./convert');
const life = require('./lifecycle');
const { MIME } = require('./routes');

function readBody(req) {
  return new Promise((resolve, reject) => {
    const c = []; req.on('data', x => c.push(x)); req.on('end', () => resolve(Buffer.concat(c))); req.on('error', reject);
  });
}
function ack(res, obj) {
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': b.length }); res.end(b);
}

// Local file adapter served on files.sock; DocService reaches it via requestDefaults.socketPath.
// No TCP, no HTTP self-call over the network: download reads disk, callback writes disk then ACKs.
async function handle(req, res) {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;
  try {
    const content = p.match(/^\/api\/docs\/([^/]+)\/content$/);
    if (content && req.method === 'GET') {
      const cur = store.readCurrent(decodeURIComponent(content[1]));
      if (!cur) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': MIME[cur.meta.fileType] || 'application/octet-stream', 'content-length': cur.buf.length });
      res.end(cur.buf); return;
    }
    const tmp = p.match(/^\/api\/tmp\/([^/]+)$/);
    if (tmp && req.method === 'GET') {
      const f = path.join(P.tmp, path.basename(tmp[1]));
      if (!fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
      const b = fs.readFileSync(f);
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': b.length }); res.end(b); return;
    }
    const cb = p.match(/^\/api\/docs\/([^/]+)\/callback$/);
    if (cb && req.method === 'POST') {
      const id = decodeURIComponent(cb[1]);
      const d = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if ((d.status === 2 || d.status === 6) && d.url) {
        const buf = await convert.fetchStorage(d.url);
        const meta = store.persistSave(id, buf, d.status === 6 ? 'forcesave' : 'saved');
        if (meta) life.saved(id, meta);
        ack(res, { error: 0 }); return;
      }
      ack(res, { error: 0 }); return;
    }
    res.writeHead(404); res.end();
  } catch (e) {
    ack(res, { error: 1, message: String(e.message || e) });
  }
}

module.exports = { handle };