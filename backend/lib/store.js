'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const P = require('./paths');

const INDEX = path.join(P.docs, 'index.json');
const EMPTY = path.join(P.converterBin, 'empty');
const OOXML = { docx: 'docx', xlsx: 'xlsx', pptx: 'pptx' };
const LEGACY_TO_OOXML = {
  doc: 'docx', dot: 'docx', docm: 'docx', odt: 'docx', ott: 'docx', rtf: 'docx', txt: 'docx', html: 'docx', htm: 'docx',
  xls: 'xlsx', xlt: 'xlsx', xlsm: 'xlsx', ods: 'xlsx', ots: 'xlsx', csv: 'xlsx',
  ppt: 'pptx', pot: 'pptx', pptm: 'pptx', odp: 'pptx', otp: 'pptx',
};

let index = { docs: {} };

function load() {
  try { index = JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch { index = { docs: {} }; }
  if (!index.docs) index.docs = {};
}
function flush() {
  const tmp = INDEX + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(index, null, 1));
  fs.renameSync(tmp, INDEX);
}
function dir(id) { return path.join(P.docs, id); }
function currentPath(meta) { return path.join(dir(meta.id), 'current.' + meta.fileType); }
function originalPath(meta) { return path.join(dir(meta.id), 'original.' + meta.fileType); }
function key(meta) { return meta.id + '.' + meta.version; }
function setOpenKey(id, k) { const m = get(id); if (m && m.openKey !== k) { m.openKey = k; flush(); } }
function activeKey(meta) { return meta.openKey || key(meta); }

function writeFileSync(file, buf) {
  const fd = fs.openSync(file, 'w');
  try { fs.writeSync(fd, buf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function newMeta(id, title, fileType, buf) {
  const now = new Date().toISOString();
  return {
    id, title, fileType,
    createdAt: now, updatedAt: now,
    version: 1,
    sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    lastSave: { at: now, status: 'created', bytes: buf.length },
  };
}

function create(fileType, title) {
  if (!OOXML[fileType]) throw Object.assign(new Error('unsupported fileType ' + fileType), { status: 400 });
  const id = crypto.randomUUID();
  const tpl = path.join(EMPTY, 'new.' + fileType);
  const buf = fs.readFileSync(tpl);
  fs.mkdirSync(dir(id), { recursive: true });
  writeFileSync(path.join(dir(id), 'original.' + fileType), buf);
  writeFileSync(path.join(dir(id), 'current.' + fileType), buf);
  const meta = newMeta(id, title || ('Untitled.' + fileType), fileType, buf);
  index.docs[id] = meta; flush();
  return meta;
}

function adopt(id, title, fileType, buf) {
  fs.mkdirSync(dir(id), { recursive: true });
  writeFileSync(path.join(dir(id), 'original.' + fileType), buf);
  writeFileSync(path.join(dir(id), 'current.' + fileType), buf);
  const meta = newMeta(id, title, fileType, buf);
  index.docs[id] = meta; flush();
  return meta;
}

function importBuffer(filename, buf, title) {
  const ext = String(filename.split('.').pop() || '').toLowerCase();
  const id = crypto.randomUUID();
  if (OOXML[ext]) {
    return { meta: adopt(id, title || filename, ext, buf), converted: false };
  }
  const target = LEGACY_TO_OOXML[ext];
  if (!target) throw Object.assign(new Error('unsupported import extension ' + ext), { status: 400 });
  return { meta: null, id, ext, target, title: title || filename, buf, converted: true };
}

function list() {
  return Object.values(index.docs)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(m => ({ id: m.id, title: m.title, fileType: m.fileType, size: m.lastSave ? m.lastSave.bytes : 0, createdAt: m.createdAt, updatedAt: m.updatedAt }));
}
function get(id) { return index.docs[id] || null; }
function rename(id, title) {
  const m = get(id); if (!m) return null;
  m.title = title; m.updatedAt = new Date().toISOString(); flush(); return m;
}
function remove(id) {
  const m = get(id); if (!m) return false;
  delete index.docs[id]; flush();
  fs.rmSync(dir(id), { recursive: true, force: true });
  return true;
}
function readCurrent(id) {
  const m = get(id); if (!m) return null;
  const f = currentPath(m);
  if (!fs.existsSync(f)) return null;
  return { meta: m, buf: fs.readFileSync(f) };
}
function persistSave(id, buf, status) {
  const m = get(id); if (!m) return null;
  writeFileSync(currentPath(m), buf);
  m.sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  m.version += 1;
  m.updatedAt = new Date().toISOString();
  m.lastSave = { at: m.updatedAt, status: status || 'saved', bytes: buf.length };
  flush();
  return m;
}

module.exports = {
  load, flush, create, adopt, importBuffer, list, get, rename, remove,
  readCurrent, persistSave, currentPath, originalPath, key, setOpenKey, activeKey, dir,
  OOXML, LEGACY_TO_OOXML,
};