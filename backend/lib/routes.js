'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const P = require('./paths');
const store = require('./store');
const convert = require('./convert');
const life = require('./lifecycle');
const sharp = require('./sharp');
const multipart = require('./multipart');
// Coordination only: document persistence remains in the existing lifecycle API.
const actionSaves = new Map();
const integrity = require('./save-integrity').create(path.join(P.DATA, 'save-integrity'));
function coverage(id) { return integrity.snapshot(id, life.editorWindows(id)); }
function coverageError(res, state) {
  sendJson(res, 409, {code:'save_coverage_incomplete', error:'Save coverage is unconfirmed; no claim that all editors were saved. Sessions: ' + JSON.stringify(state.unconfirmed), coverage:state});
}
function jobCoverage(id, job) {
  const state = coverage(id);
  if (job && (job.backendId !== state.backendId || JSON.stringify(job.windows.slice().sort()) !== JSON.stringify(state.windows.slice().sort()))) {
    state.complete = false;
    state.unconfirmed.push({backendId:state.backendId, reason:'Active editor set changed during save', expected:job.windows, actual:state.windows});
  }
  return state;
}

const MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf',
};
const DOCTYPE = { docx: 'word', xlsx: 'cell', pptx: 'slide' };
const EDITOR = { docx: 'documenteditor', xlsx: 'spreadsheeteditor', pptx: 'presentationeditor' };

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function sendJson(res, code, obj) {
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': b.length });
  res.end(b);
}
function sendBuf(res, code, buf, type, filename) {
  const h = { 'content-type': type || 'application/octet-stream', 'content-length': buf.length };
  if (filename) h['content-disposition'] = 'attachment; filename="' + encodeURIComponent(filename) + '"';
  res.writeHead(code, h); res.end(buf);
}
function err(res, e) { sendJson(res, e.status || 500, { error: String(e.message || e) }); }

function editorConfig(meta, q) {
  const mode = q.get('mode') === 'view' ? 'view' : 'edit';
  const userId = q.get('userId') || 'local-user';
  const userName = q.get('userName') || '本机编辑者';
  // A forcesave advances the persisted version while existing editors still
  // share the old live key. Joining windows must join that live session.
  const key = life.editorCount(meta.id) > 0 ? store.activeKey(meta) : store.key(meta);
  // The active coauthoring session keeps this key until it closes; forcesave must target it
  // even after a save ACK bumps the content version used for the next open.
  store.setOpenKey(meta.id, key);
  return {
    documentType: DOCTYPE[meta.fileType],
    type: 'desktop',
    document: {
      fileType: meta.fileType,
      key,
      title: meta.title,
      url: 'http://localhost/api/docs/' + meta.id + '/content?v=' + meta.version,
      permissions: { edit: mode === 'edit', download: true, print: true },
    },
    editorConfig: {
      mode, lang: 'en',
      callbackUrl: 'http://localhost/api/docs/' + meta.id + '/callback',
      user: { id: userId, name: userName },
      customization: { forcesave: true },
    },
  };
}

function serveEditor(req, res, id, q) {
  const meta = store.get(id);
  if (!meta) return sendJson(res, 404, { error: 'unknown document' });
  const editor = EDITOR[meta.fileType];
  // acde's page-worker ignores <base href> and resolves relative scripts against the page
  // URL, so the editor must live at its original path. Redirect there, carrying the doc id
  // and user in the query; the original-path handler injects top-shell + globals.
  const params = new URLSearchParams({ id, userId: q.get('userId') || '', userName: q.get('userName') || '', mode: q.get('mode') || 'edit' });
  const loc = '/web-apps/apps/' + editor + '/main/index.html?' + params.toString();
  // 1.2.3 follows HTTP redirects for the response body but keeps the old page
  // URL, breaking the official editor's relative scripts. Navigate explicitly
  // before installing the editor shell/close guard.
  const html = '<!doctype html><meta charset="utf-8"><title>Opening ONLYOFFICE</title><script>location.replace(' + JSON.stringify(loc) + ')</script>';
  sendBuf(res, 200, Buffer.from(html), 'text/html; charset=utf-8');
}

function serveEditorHtml(req, res, editor, q) {
  const file = path.join(P.VENDOR, 'web-apps', 'apps', editor, 'main', 'index.html');
  if (!fs.existsSync(file)) return false;
  let html = fs.readFileSync(file, 'utf8');
  const id = q.get('id') || '';
  const globals = '<script>window.__OO_DOC_ID__=' + JSON.stringify(id) + ';window.__OO_EDITOR_QUERY__=' +
    JSON.stringify({ userId: q.get('userId') || '', userName: q.get('userName') || '', mode: q.get('mode') || 'edit' }) + ';</script>';
  html = html.replace('<head>', '<head>' + globals + '<script src="/top-shell.js"></script>');
  const b = Buffer.from(html);
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': b.length });
  res.end(b);
  return true;
}

function serveTopShell(req, res) {
  const file = process.env.OO_TOPSHELL || (fs.existsSync(P.webTopShell) ? P.webTopShell : P.backendTopShell);
  if (!fs.existsSync(file)) return sendJson(res, 404, { error: 'top-shell.js not found' });
  const b = Buffer.concat([fs.readFileSync(path.join(__dirname, "../../src/shell/actions.js")), Buffer.from(";\n"), fs.readFileSync(file)]);
  res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'content-length': b.length });
  res.end(b);
}

async function doExport(res, meta, format) {
  if (format !== 'pdf') throw Object.assign(new Error('only pdf export supported'), { status: 400 });
  const key = meta.id + '.export.' + crypto.randomBytes(4).toString('hex');
  const url = 'http://localhost/api/docs/' + meta.id + '/content?v=' + meta.version;
  const r = await convert.convert({ filetype: meta.fileType, outputtype: 'pdf', key, title: meta.title, url });
  if (r.error || !r.fileUrl) throw new Error('convert failed: ' + JSON.stringify(r).slice(0, 200));
  const buf = await convert.fetchStorage(r.fileUrl);
  const name = meta.id + '-' + Date.now() + '.pdf';
  fs.writeFileSync(path.join(P.exports, name), buf);
  sendJson(res, 200, { url: '/api/exports/' + name, bytes: buf.length });
}

async function doImport(req, res) {
  const body = await readBody(req);
  const ct = req.headers['content-type'] || '';
  let filename, buf, title;
  if (ct.includes('multipart/form-data')) {
    const parts = multipart.parse(body, ct) || [];
    const filePart = parts.find(p => p.filename) || parts.find(p => p.name === 'file');
    if (!filePart) throw Object.assign(new Error('no file field'), { status: 400 });
    filename = filePart.filename; buf = filePart.data;
    const t = parts.find(p => p.name === 'title'); if (t) title = t.data.toString('utf8');
  } else {
    const u = new URL(req.url, 'http://localhost');
    filename = u.searchParams.get('filename') || 'upload.docx';
    buf = body; title = u.searchParams.get('title');
  }
  const imp = store.importBuffer(filename, buf, title);
  if (!imp.converted) return sendJson(res, 200, { id: imp.meta.id, title: imp.meta.title, fileType: imp.meta.fileType });
  // legacy -> OOXML via official x2t ConvertService
  const srcName = imp.id + '.' + imp.ext;
  fs.writeFileSync(path.join(P.tmp, srcName), imp.buf);
  try {
    const key = imp.id + '.import.' + crypto.randomBytes(4).toString('hex');
    const url = 'http://localhost/api/tmp/' + srcName;
    const r = await convert.convert({ filetype: imp.ext, outputtype: imp.target, key, title: imp.title, url });
    if (r.error || !r.fileUrl) throw new Error('import convert failed: ' + JSON.stringify(r).slice(0, 200));
    const out = await convert.fetchStorage(r.fileUrl);
    const meta = store.adopt(imp.id, imp.title, imp.target, out);
    sendJson(res, 200, { id: meta.id, title: meta.title, fileType: meta.fileType, converted: true });
  } finally { fs.rmSync(path.join(P.tmp, srcName), { force: true }); }
}

// Returns true if the request was handled here; false -> proxy to DocService.
async function handle(req, res) {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;
  const q = u.searchParams;
  try {
    // 1.2.3's backend-rendered entry routes navigations (including redirects) to
    // DocService. Serve our small library shell from the same packaged backend.
    const library = {
      '/': ['index.html', 'text/html; charset=utf-8'],
      '/src/shell/actions.js': ['src/shell/actions.js', 'application/javascript; charset=utf-8'],
      '/src/shell/library.js': ['src/shell/library.js', 'application/javascript; charset=utf-8'],
      '/src/ui/library.css': ['src/ui/library.css', 'text/css; charset=utf-8'],
    }[p];
    if (library && req.method === 'GET') {
      sendBuf(res, 200, fs.readFileSync(path.join(P.REPO, library[0])), library[1]);
      return true;
    }
    if (p === '/top-shell.js') { serveTopShell(req, res); return true; }
    const edHtml = p.match(/^\/web-apps\/apps\/(documenteditor|spreadsheeteditor|presentationeditor)\/main\/index\.html$/);
    if (edHtml && req.method === 'GET') { if (serveEditorHtml(req, res, edHtml[1], q)) return true; }
    if (p === '/api/health') {
      sendJson(res, 200, { ok: true, version: '10.0.0-169', sharp: sharp.status(), editors: life.totalEditors() });
      return true;
    }
    const ed = p.match(/^\/editor\/([^/]+)$/);
    if (ed) { serveEditor(req, res, decodeURIComponent(ed[1]), q); return true; }

    if (p === '/api/docs' && req.method === 'GET') { sendJson(res, 200, { docs: store.list() }); return true; }
    if (p === '/api/docs/create' && req.method === 'POST') {
      const b = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const meta = store.create(b.fileType, b.title);
      sendJson(res, 201, { id: meta.id, title: meta.title, fileType: meta.fileType }); return true;
    }
    if (p === '/api/docs/import' && req.method === 'POST') { await doImport(req, res); return true; }
    if (p === '/api/session/enter' && req.method === 'POST') {
      const b = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const windowId = b.windowId || crypto.randomUUID();
      const result = life.enter(b.docId, windowId);
      integrity.enter(b.docId, windowId);
      sendJson(res, 200, result); return true;
    }
    if (p === '/api/session/leave' && req.method === 'POST') {
      const b = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const result = await life.leave(b.docId, b.windowId);
      if (!result.error) integrity.leave(b.docId, b.windowId);
      sendJson(res, 200, result); return true;
    }
    const ex = p.match(/^\/api\/exports\/([^/]+)$/);
    if (ex && req.method === 'GET') {
      const f = path.join(P.exports, path.basename(ex[1]));
      if (!fs.existsSync(f)) { sendJson(res, 404, { error: 'not found' }); return true; }
      sendBuf(res, 200, fs.readFileSync(f), MIME.pdf, path.basename(f)); return true;
    }

    const m = p.match(/^\/api\/docs\/([^/]+)(\/.*)?$/);
    if (m) {
      const id = decodeURIComponent(m[1]); const sub = m[2] || '';
      const meta = store.get(id);
      if (!meta) { sendJson(res, 404, { error: 'unknown document' }); return true; }
      if (sub === '/action-save' && req.method === 'POST') {
        const state = coverage(id);
        if (!state.complete) { coverageError(res, state); return true; }
        const previous = actionSaves.get(id);
        if (previous && previous.expires > Date.now() && previous.windows.some(w => !previous.acks[w])) {
          sendJson(res, 409, {error:'A save action is already running'}); return true;
        }
        const windows = life.editorWindows(id);
        if (!windows.length) { sendJson(res, 409, {error:'No active editor'}); return true; }
        const job = {token:crypto.randomUUID(), backendId:state.backendId, windows, acks:{}, expires:Date.now()+150000};
        actionSaves.set(id, job);
        const cleanup = setTimeout(() => { if (actionSaves.get(id) === job) actionSaves.delete(id); }, 150000);
        cleanup.unref();
        sendJson(res, 200, {token:job.token, backendId:job.backendId, windows:job.windows}); return true;
      }
      if (sub === '/action-save' && req.method === 'GET') {
        const job = actionSaves.get(id);
        const state = jobCoverage(id, job);
        if (!state.complete) { coverageError(res, state); return true; }
        sendJson(res, 200, job && job.expires > Date.now() ? job : null); return true;
      }
      if (sub === '/action-save/ack' && req.method === 'POST') {
        const b = JSON.parse((await readBody(req)).toString('utf8'));
        const job = actionSaves.get(id);
        const state = jobCoverage(id, job);
        if (!state.complete) { coverageError(res, state); return true; }
        if (!job || job.token !== b.token || !job.windows.includes(b.windowId) || job.expires <= Date.now()) {
          sendJson(res, 409, {error:'Expired or unknown save request'}); return true;
        }
        job.acks[b.windowId] = {error:typeof b.error === 'string' ? b.error.slice(0,300) : null};
        sendJson(res, 200, {ok:true}); return true;
      }
      if (sub === '/config' && req.method === 'GET') { sendJson(res, 200, editorConfig(meta, q)); return true; }
      if (sub === '/download' && req.method === 'GET') {
        const cur = store.readCurrent(id);
        sendBuf(res, 200, cur.buf, MIME[meta.fileType], meta.title); return true;
      }
      if (sub === '/save-status' && req.method === 'GET') {
        const state = coverage(id);
        sendJson(res, 200, { editors: life.editorCount(id), pending: state.complete ? life.isPending(id) : null, localPending:life.isPending(id), coverage:state, lastSave: meta.lastSave }); return true;
      }
      if (sub === '/forcesave' && req.method === 'POST') { sendJson(res, 200, await life.forcesaveAsync(id)); return true; }
      if (sub === '/rename' && req.method === 'POST') {
        const b = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const r = store.rename(id, String(b.title || '').trim());
        sendJson(res, 200, { id: r.id, title: r.title }); return true;
      }
      if (sub === '/export' && req.method === 'POST') {
        const b = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        await doExport(res, meta, b.format || 'pdf'); return true;
      }
      if (sub === '' && req.method === 'DELETE') { store.remove(id); sendJson(res, 200, { ok: true }); return true; }
    }
    return false;
  } catch (e) { err(res, e); return true; }
}

module.exports = { handle, editorConfig, MIME };
