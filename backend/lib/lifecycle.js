'use strict';
const { EventEmitter } = require('node:events');
const store = require('./store');
const convert = require('./convert');

const bus = new EventEmitter();
const sessions = new Map();          // id -> Set(windowId)
const waiters = new Map();           // id -> [{resolve, timer}]
const pendingFlags = new Map();      // id -> bool (a forcesave callback is awaited)

const FORCE_SAVE_ACK_TIMEOUT = 60000; // generous bound; never a fixed 3s loss budget
const IDLE_GRACE = 20000;             // exit grace after the last window leaves

let idleTimer = null;
let shuttingDown = false;
let onIdle = null;

function enter(id, windowId) {
  if (!sessions.has(id)) sessions.set(id, new Set());
  sessions.get(id).add(windowId);
  cancelIdle();
  return { ok: true, editors: sessions.get(id).size };
}
function editorCount(id) { return sessions.has(id) ? sessions.get(id).size : 0; }
function totalEditors() { let n = 0; for (const s of sessions.values()) n += s.size; return n; }

function notifySave(id, meta) {
  pendingFlags.delete(id);
  const list = waiters.get(id) || [];
  waiters.delete(id);
  for (const w of list) { clearTimeout(w.timer); w.resolve(meta); }
  bus.emit('save', id, meta);
}
function isPending(id) { return pendingFlags.has(id); }

// Called by the files.sock callback adapter AFTER the file is persisted and before ACK.
function saved(id, meta) { notifySave(id, meta); }

function waitAck(id, timeout) {
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      const list = (waiters.get(id) || []).filter(w => w.timer !== timer);
      if (list.length) waiters.set(id, list); else waiters.delete(id);
      resolve(null);
    }, timeout);
    const list = waiters.get(id) || [];
    list.push({ resolve, timer });
    waiters.set(id, list);
  });
}

async function forcesave(id) {
  const meta = store.get(id);
  if (!meta) return { requested: false, error: 'unknown document' };
  const key = store.activeKey(meta);
  const ackP = waitAck(id, FORCE_SAVE_ACK_TIMEOUT);
  let res;
  try { res = await convert.forcesave(key); }
  catch (e) { return { requested: false, error: String(e.message || e) }; }
  if (res && res.error === 0) {
    pendingFlags.set(id, true);
    const savedMeta = await ackP;
    if (!savedMeta) return { requested: true, pending: true, error: 'save acknowledgement timed out', lastSave: store.get(id).lastSave };
    pendingFlags.delete(id);
    return { requested: true, pending: false, lastSave: savedMeta.lastSave };
  }
  // error 4 = no changes; no callback will arrive.
  const cur = store.get(id);
  if (res && res.error === 4) {
    if (isPending(id)) {
      const savedMeta = await ackP;
      if (!savedMeta) return { requested: false, pending: true, error: 'save acknowledgement timed out', lastSave: cur.lastSave };
      return { requested: false, unchanged: true, lastSave: savedMeta.lastSave };
    }
    return { requested: false, unchanged: true, lastSave: cur.lastSave };
  }
  return { requested: false, error: res ? res.error : -1, lastSave: cur.lastSave };
}

// Quick-return variant for the HTTP API: the frontend polls save-status for the ACK.
async function forcesaveAsync(id) {
  const meta = store.get(id);
  if (!meta) return { requested: false, error: 'unknown document' };
  const key = store.activeKey(meta);
  let res;
  try { res = await convert.forcesave(key); }
  catch (e) { return { requested: false, error: String(e.message || e) }; }
  if (res && res.error === 0) {
    pendingFlags.set(id, true);
    waitAck(id, FORCE_SAVE_ACK_TIMEOUT); // clears pending on callback or timeout
    return { requested: true, pending: true, lastSave: meta.lastSave };
  }
  const cur = store.get(id);
  if (res && res.error === 4) return { requested: false, unchanged: true, lastSave: cur.lastSave };
  return { requested: false, error: res ? res.error : -1, lastSave: cur.lastSave };
}

async function leave(id, windowId) {
  const s = sessions.get(id);
  const last = !s || s.size === 0 || (s.size === 1 && s.has(windowId));
  let result = { ok: true };
  if (last) {
    const fs = await forcesave(id);
    if (fs.error) return Object.assign(result, fs, { saved:false, editors:editorCount(id) });
    result = Object.assign(result, fs, { saved: !fs.error });
  }
  if (s) { s.delete(windowId); if (s.size === 0) sessions.delete(id); }
  result.editors = editorCount(id);
  if (result.editors === 0) armIdle();
  return result;
}

function armIdle() {
  cancelIdle();
  if (totalEditors() > 0) return;
  idleTimer = setTimeout(() => { idleTimer = null; if (onIdle) onIdle(); }, IDLE_GRACE);
  idleTimer.unref?.();
}
function cancelIdle() { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } }
function setIdleHandler(fn) { onIdle = fn; }

async function flushAll() {
  // Force-save every document that has an active/opened coauthoring key, not only the
  // session-tracked ones: the editor's session/enter may race a shutdown, and DocService
  // still holds unsaved changes keyed by openKey. Awaiting the ACK persists them.
  const ids = new Set([...sessions.keys()]);
  for (const m of store.list()) {
    const full = store.get(m.id);
    if (full && full.openKey) ids.add(m.id);
  }
  const results = {};
  for (const id of ids) {
    try { results[id] = await forcesave(id); }
    catch (e) { results[id] = { error: String(e.message || e) }; }
  }
  return results;
}

function beginShutdown() { shuttingDown = true; cancelIdle(); }
function isShuttingDown() { return shuttingDown; }

module.exports = {
  editorWindows: id => Array.from(sessions.get(id) || []),
  bus, enter, leave, editorCount, totalEditors, forcesave, forcesaveAsync, isPending, saved,
  flushAll, beginShutdown, isShuttingDown, setIdleHandler, armIdle,
  FORCE_SAVE_ACK_TIMEOUT, IDLE_GRACE,
};
