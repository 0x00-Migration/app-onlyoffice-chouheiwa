'use strict';
const http = require('node:http');
const P = require('./paths');

// In-process IPC to the official DocService over its private unix socket. No TCP.
function request(method, urlPath, body, headers) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)));
    const h = Object.assign({ host: 'localhost' }, headers || {});
    if (data) { h['content-type'] = h['content-type'] || 'application/json'; h['content-length'] = data.length; }
    const req = http.request({ socketPath: P.serviceSock, path: urlPath, method, headers: h }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.setTimeout(180000, () => req.destroy(new Error('convert request timeout')));
    if (data) req.write(data);
    req.end();
  });
}
function json(r) { try { return JSON.parse(r.buf.toString('utf8')); } catch { return { error: -1, raw: r.buf.toString('utf8').slice(0, 200) }; } }

async function command(c, key, extra) {
  const r = await request('POST', '/coauthoring/CommandService.ashx', Object.assign({ c, key }, extra || {}));
  return json(r);
}
async function forcesave(key) { return command('forcesave', key); }
async function meta(key) { return command('meta', key); }

async function convert(opts) {
  const r = await request('POST', '/ConvertService.ashx', Object.assign({ async: false }, opts));
  const text = r.buf.toString('utf8');
  if (text.trimStart().startsWith('<')) {
    const url = /<FileUrl>([\s\S]*?)<\/FileUrl>/.exec(text);
    const err = /<Error>([\s\S]*?)<\/Error>/.exec(text);
    const ec = err ? parseInt(err[1], 10) : 0;
    return { error: ec || (url ? 0 : -1), fileUrl: url ? url[1].replace(/&amp;/g, '&') : null, raw: text.slice(0, 300) };
  }
  return json(r);
}

// Fetch a DocService storage URL (callback d.url / convert fileUrl) over the private socket.
function fetchStorage(url) {
  const u = new URL(url);
  return request('GET', u.pathname + u.search, null).then(r => {
    if (r.status !== 200) throw new Error('storage fetch ' + r.status + ' for ' + url);
    return r.buf;
  });
}

module.exports = { request, command, forcesave, meta, convert, fetchStorage };