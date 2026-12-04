const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const id = '00000000-0000-0000-0000-000000000001';

async function fixture(state, job) {
  const handlers = {};
  let clock = 0;
  const source = fs.readFileSync(path.join(__dirname, '../src/shell/actions.js'), 'utf8')
    .replace("await import('acde:actions')", '({actions:globalThis.actions})');
  vm.runInNewContext(source, {
    actions:{handle:(name, handler) => { handlers[name] = handler; }},
    AbortSignal, console, setTimeout, Date:{now:() => (clock += 200000)},
    fetch:async url => {
      if (state instanceof Error) throw state;
      return {ok:true, json:async () => url.endsWith('/save-status') ? state : job};
    },
  });
  await Promise.resolve();
  return args => handlers.save_document(args, {signal:new AbortController().signal, progress(){}});
}

test('save action rejects acknowledged jobs without a persisted baseline', async () => {
  const call = await fixture({editors:1,pending:false}, {token:'t',windows:['w'],acks:{w:{}}});
  const result = await call({id});
  assert.equal(result.error.code, 'save_timeout');
});

test('save action does not accept old baseline while an editor has not acknowledged', async () => {
  const call = await fixture({editors:1,pending:false,lastSave:{at:'baseline',bytes:10}}, {token:'t',windows:['w'],acks:{}});
  assert.equal((await call({id})).error.code, 'save_timeout');
});

test('save action rejects editor synchronization failure', async () => {
  const call = await fixture({editors:1}, {token:'t',windows:['w'],acks:{w:{error:'Editor is busy'}}});
  assert.equal((await call({id})).error.code, 'save_failed');
});

test('save action requires an active editor and validates document ID', async () => {
  const call = await fixture({editors:0}, null);
  assert.equal((await call({id})).error.code, 'no_active_editor');
  assert.equal((await call({id:'../private'})).error.code, 'invalid_input');
});

test('DOM errors keep the official action error code a string', async () => {
  const call = await fixture(new DOMException('Aborted', 'AbortError'), null);
  assert.equal((await call({id})).error.code, 'operation_failed');
});
