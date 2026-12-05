'use strict';
// A diagnostic ledger, never a save transport or a document merge. No liveness
// guesses: a crashed/unreachable owner remains unconfirmed until investigated.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function create(root, backendId = crypto.randomUUID()) {
  const faults = new Map();
  const dir = id => path.join(root, crypto.createHash('sha256').update(id).digest('hex'));
  const file = (id, windowId) => path.join(dir(id), crypto.createHash('sha256').update(backendId + ':' + windowId).digest('hex') + '.json');
  function records(id) {
    if (!fs.existsSync(dir(id))) return [];
    return fs.readdirSync(dir(id)).filter(n => n.endsWith('.json')).map(n => {
      const r = JSON.parse(fs.readFileSync(path.join(dir(id), n), 'utf8'));
      if (r.docId !== id || typeof r.backendId !== 'string' || typeof r.windowId !== 'string') throw new Error('Invalid session record: ' + n);
      return r;
    });
  }
  function detectFork(id, rows) {
    if (new Set(rows.map(r => r.backendId)).size > 1) {
      // Keep the evidence even after one branch leaves. A later local unchanged
      // ACK cannot prove that divergent edits were merged or recovered.
      fs.writeFileSync(path.join(dir(id), 'fork'), JSON.stringify(rows));
    }
  }
  function enter(id, windowId) {
    try {
      fs.mkdirSync(dir(id), {recursive:true});
      const target = file(id, windowId);
      if (!fs.existsSync(target)) {
        const tmp = target + '.' + crypto.randomUUID() + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify({docId:id, backendId, windowId}), {flag:'wx'});
        fs.renameSync(tmp, target);
      }
      detectFork(id, records(id));
    } catch (e) { faults.set(id, e.message); }
  }
  function leave(id, windowId) {
    try {
      detectFork(id, records(id));
      fs.unlinkSync(file(id, windowId));
    } catch (e) { faults.set(id, e.message); }
  }
  function snapshot(id, windows) {
    try {
      if (faults.has(id)) throw new Error(faults.get(id));
      const rows = records(id);
      detectFork(id, rows);
      const unconfirmed = rows.filter(r => r.backendId !== backendId || !windows.includes(r.windowId));
      for (const windowId of windows) {
        if (!rows.some(r => r.backendId === backendId && r.windowId === windowId)) unconfirmed.push({backendId, windowId});
      }
      const forked = fs.existsSync(path.join(dir(id), 'fork'));
      if (forked) {
        for (const r of JSON.parse(fs.readFileSync(path.join(dir(id), 'fork'), 'utf8'))) {
          if (!unconfirmed.some(u => u.backendId === r.backendId && u.windowId === r.windowId)) unconfirmed.push(r);
        }
      }
      return {complete:!forked && !unconfirmed.length, backendId, windows, unconfirmed, forked,
        scope:'registered sessions in shared app data'};
    } catch (e) {
      return {complete:false, backendId, windows, unconfirmed:[{backendId, reason:e.message}], scope:'unknown'};
    }
  }
  return {enter, leave, snapshot, backendId};
}
module.exports = {create};
