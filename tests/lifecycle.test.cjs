const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Fault-inject the service response to cover a missing callback without waiting
// a minute. These are failure-path unit tests, not document/UI acceptance data.
function fixture(response) {
  const meta = {id:'test', openKey:'test.1', lastSave:{at:'baseline', bytes:10}};
  const module = {exports:{}};
  const store = {get:()=>meta, activeKey:()=>meta.openKey, list:()=>[meta]};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/lib/lifecycle.js'), 'utf8'), {
    module,
    require(name) {
      if (name === './store') return store;
      if (name === './convert') return {forcesave:async()=>response};
      return require(name);
    },
    setTimeout:(fn,ms)=>setTimeout(fn, ms === 60000 ? 30 : ms),
    clearTimeout,
  });
  return {life:module.exports, meta};
}

test('missing save callback refuses last-window exit and retains the session', async()=>{
  const {life} = fixture({error:0});
  life.enter('test','window');
  const result = await life.leave('test','window');
  assert.equal(result.saved,false);
  assert.match(result.error,/timed out/);
  assert.equal(result.pending,true);
  assert.equal(life.editorCount('test'),1);
  assert.equal(life.isPending('test'),true);
});

test('last-window exit resolves only after persisted callback', async()=>{
  const {life,meta} = fixture({error:0});
  life.enter('test','window');
  const waiting = life.leave('test','window');
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(life.editorCount('test'),1);
  meta.lastSave = {at:'new-ack',bytes:20};
  life.saved('test',meta);
  const result = await waiting;
  assert.equal(result.saved,true);
  assert.equal(result.lastSave.at,'new-ack');
  assert.equal(life.editorCount('test'),0);
  assert.equal(life.isPending('test'),false);
  life.beginShutdown();
});
