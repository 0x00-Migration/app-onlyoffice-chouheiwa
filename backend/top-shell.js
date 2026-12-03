// Backend fallback integration shell (used when OO_TOPSHELL points here, e.g. server-side
// verification). Reads window.__OO_DOC_ID__ / __OO_EDITOR_QUERY__ injected by the backend at
// the original editor path. Never patches upstream editor/Gateway code.
(() => {
  'use strict';
  const docId = window.__OO_DOC_ID__ || (new URLSearchParams(location.search)).get('id');
  if (!docId) return;
  const q = window.__OO_EDITOR_QUERY__ || {};
  const userId = q.userId || 'u1';
  const userName = q.userName || 'Verifier';
  const mode = q.mode || 'edit';
  const windowId = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()));
  window.__ooVerify = { events: [], docId, windowId };
  const base = '/api/docs/' + encodeURIComponent(docId);
  async function j(p, body) {
    const r = await fetch(p, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return r.json();
  }
  window.addEventListener('message', ev => {
    if (ev.origin !== location.origin) return;
    let m; try { m = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data; } catch { return; }
    if (!m || !m.event) return;
    window.__ooVerify.events.push(m.event);
    if (m.event === 'onAppReady') {
      j(base + '/config?' + new URLSearchParams({ userId, userName, mode })).then(cfg => {
        window.__ooVerify.config = cfg;
        window.postMessage(JSON.stringify({ command: 'init', data: { config: cfg.editorConfig } }), location.origin);
        window.postMessage(JSON.stringify({ command: 'openDocument', data: { doc: cfg.document } }), location.origin);
        j('/api/session/enter', { docId, windowId });
      });
    }
    if (m.event === 'onDocumentReady') window.__ooVerify.ready = true;
  });
  window.addEventListener('pagehide', () => {
    try { navigator.sendBeacon('/api/session/leave', new Blob([JSON.stringify({ docId, windowId })], { type: 'application/json' })); } catch {}
  });
})();