const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {create} = require('../backend/lib/save-integrity');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'oo-integrity-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  return {root,a:create(root,'backend-A'),b:create(root,'backend-B')};
}
test('two independent backend registries detect foreign editors without a local job', t => {
  const {a,b} = fixture(t);
  a.enter('doc','window-A');
  assert.equal(a.snapshot('doc',['window-A']).complete,true);
  b.enter('doc','window-B');
  for (const [owner,window] of [[a,'window-A'],[b,'window-B']]) {
    const state = owner.snapshot('doc',[window]);
    assert.equal(state.complete,false);
    assert.equal(state.forked,true);
    assert.ok(state.unconfirmed.some(r=>r.windowId === 'window-A'));
    assert.ok(state.unconfirmed.some(r=>r.windowId === 'window-B'));
  }
  a.leave('doc','window-A');
  assert.equal(b.snapshot('doc',['window-B']).complete,false,'departing branch is not a merge');
  b.leave('doc','window-B');
  a.enter('doc','reopened');
  assert.equal(a.snapshot('doc',['reopened']).complete,false,'reopen is not fork resolution');
});
test('clean single backend close and reopen works, stale owners never expire into success', t => {
  const {a,b} = fixture(t);
  a.enter('clean','a'); a.leave('clean','a');
  b.enter('clean','b');
  assert.equal(b.snapshot('clean',['b']).complete,true);
  a.enter('crashed','old');
  const state = b.snapshot('crashed',[]);
  assert.equal(state.complete,false);
  assert.equal(state.unconfirmed[0].windowId,'old');
});
test('missing local registration, corrupt records and unwritable ledger fail closed', t => {
  const {root,a} = fixture(t);
  assert.equal(a.snapshot('doc',['missing']).complete,false);
  a.enter('doc','a');
  assert.equal(a.snapshot('doc',[]).complete,false);
  const folder = fs.readdirSync(root)[0];
  fs.writeFileSync(path.join(root,folder,'bad.json'),'{');
  assert.equal(a.snapshot('doc',['a']).complete,false);
  const file = path.join(root,'file'); fs.writeFileSync(file,'x');
  const broken = create(file); broken.enter('doc','x');
  assert.equal(broken.snapshot('doc',['x']).complete,false);
});
