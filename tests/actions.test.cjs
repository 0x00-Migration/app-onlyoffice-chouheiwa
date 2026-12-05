const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const id = '00000000-0000-0000-0000-000000000001';

async function fixture(state, job, overrides = {}) {
  const handlers = {};
  let clock = 0;
  if (!(state instanceof Error)) state = {coverage:{complete:true,backendId:'backend',windows:['w']}, ...state};
  if (job) job = {backendId:'backend', ...job};
  const source = fs.readFileSync(path.join(__dirname, '../src/shell/actions.js'), 'utf8')
    .replace("await import('acde:actions')", '({actions:globalThis.actions})');
  vm.runInNewContext(source, {
    actions:{handle:(name, handler) => { handlers[name] = handler; }},
    AbortSignal, console, setTimeout, Date:{now:() => (clock += 200000)},
    fetch:async (url, options) => {
      if (state instanceof Error) throw state;
      const result = overrides.fetch ? overrides.fetch(url, options, state, job) : url.endsWith('/save-status') ? state : job;
      return {ok:true, json:async () => result};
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

test('single backend unchanged and genuinely advanced persisted saves pass', async () => {
  for (const changed of [false, true]) {
    let reads = 0;
    const call = await fixture({editors:1,pending:false,lastSave:{at:'baseline',bytes:10}}, {token:'t',windows:['w'],acks:{w:{}}}, {
      fetch:(url, opts, state, job) => url.endsWith('/save-status') ? (++reads > 1 && changed ? {...state,lastSave:{at:'new',bytes:20}} : state) : job,
    });
    const result = await call({id});
    assert.equal(result.ok,true);
    assert.equal(result.output.unchanged,!changed);
    assert.equal(result.output.confirmation.platformWide,false);
    assert.equal(result.output.confirmation.scope,'registered sessions in shared app data');
  }
});

test('missing task, changed backend, empty or narrowed task never succeed', async () => {
  for (const current of [null, {backendId:'other'}, {windows:[]}, {windows:['other']}]) {
    const call = await fixture({editors:1,pending:false,lastSave:{at:'baseline',bytes:10}}, {token:'t',windows:['w'],acks:{w:{}}}, {
      fetch:(url, opts, state, job) => url.endsWith('/save-status') ? state : opts.method === 'POST' ? job : current === null ? null : {...job,...current},
    });
    assert.equal((await call({id})).error.code,'save_coverage_incomplete');
  }
});

test('foreign and unverifiable sessions fail before creating a save task', async () => {
  for (const coverage of [undefined, {complete:false,unconfirmed:[{backendId:'A',windowId:'window-A'}]}, {complete:true,backendId:'B',windows:['w','unknown']}]) {
    let posts = 0;
    const call = await fixture({editors:1,pending:false,coverage,lastSave:{at:'baseline',bytes:10}}, null, {
      fetch:(url,opts,state) => { if(opts.method) posts++; return state; },
    });
    const result = await call({id});
    assert.equal(result.error.code,'save_coverage_incomplete');
    assert.equal(posts,0);
  }
});

test('fork discovered after ACK and partial ACK cannot reuse an old baseline', async () => {
  let reads = 0;
  const call = await fixture({editors:1,pending:false,lastSave:{at:'baseline',bytes:10}}, {token:'t',windows:['w'],acks:{w:{}}}, {
    fetch:(url,opts,state,job) => url.endsWith('/save-status') ? (++reads > 1 ? {...state,coverage:{complete:false,unconfirmed:[{backendId:'A',windowId:'a'}]}} : state) : job,
  });
  assert.equal((await call({id})).error.code,'save_coverage_incomplete');
  const partial = await fixture({editors:2,pending:false,coverage:{complete:true,backendId:'backend',windows:['w','a']},lastSave:{at:'baseline',bytes:10}}, {token:'t',windows:['w','a'],acks:{w:{}}});
  const result = await partial({id});
  assert.equal(result.error.code,'save_timeout');
  assert.match(result.error.message,/a/);
});
