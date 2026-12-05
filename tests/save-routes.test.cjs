const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {EventEmitter} = require('node:events');
const {createRequire} = require('node:module');
const routesPath = path.join(__dirname,'../backend/lib/routes.js');
function backend(root) {
  const windows = new Set();
  const module = {exports:{}};
  const realRequire = createRequire(routesPath);
  const meta = {id:'doc',lastSave:{at:'baseline',bytes:20}};
  vm.runInNewContext(fs.readFileSync(routesPath,'utf8'), {
    module, Buffer, URL, URLSearchParams, setTimeout, process, __dirname:path.dirname(routesPath),
    require(name) {
      if(name === './paths') return {DATA:root};
      if(name === './store') return {get:()=>meta};
      if(name === './lifecycle') return {
        editorWindows:()=>[...windows], editorCount:()=>windows.size,isPending:()=>false,
        enter:(id,w)=>{windows.add(w); return {ok:true};},
        leave:async(id,w)=>{windows.delete(w);return {ok:true,saved:true};},
      };
      if(['./sharp','./convert','./multipart'].includes(name))return {};
      return realRequire(name);
    },
  });
  return async(url,body) => {
    const req = new EventEmitter(); req.url=url;req.method=body === undefined?'GET':'POST';
    let status, data;
    const done = module.exports.handle(req,{writeHead:s=>{status=s;},end:b=>{data=JSON.parse(String(b));}});
    if(body !== undefined){req.emit('data',Buffer.from(JSON.stringify(body)));req.emit('end');}
    await done; return {status,data};
  };
}
test('routes reject split backend before creating jobs and never expose global pending=false', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'oo-routes-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const a=backend(root), b=backend(root);
  await a('/api/session/enter',{docId:'doc',windowId:'A'});
  const job=await a('/api/docs/doc/action-save',{});
  assert.equal(job.status,200);
  await a('/api/docs/doc/action-save/ack',{token:job.data.token,windowId:'A'});
  assert.equal((await a('/api/docs/doc/save-status')).data.pending,false);
  await b('/api/session/enter',{docId:'doc',windowId:'B'});
  for(const owner of [a,b]) {
    const state=(await owner('/api/docs/doc/save-status')).data;
    assert.equal(state.pending,null);
    assert.equal(state.localPending,false);
    assert.equal(state.coverage.complete,false);
    for(const body of [undefined,{}]) {
      const result=await owner('/api/docs/doc/action-save',body);
      assert.equal(result.status,409);
      assert.equal(result.data.code,'save_coverage_incomplete');
      assert.match(result.data.error,/A/); assert.match(result.data.error,/B/);
    }
  }
  assert.equal((await a('/api/docs/doc/action-save/ack',{token:job.data.token,windowId:'A'})).status,409);
  await b('/api/session/leave',{docId:'doc',windowId:'B'});
  assert.equal((await a('/api/docs/doc/action-save')).status,409);
});
test('local editor set changes invalidate the original job including already ACKed jobs', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'oo-routes-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const a=backend(root);
  await a('/api/session/enter',{docId:'doc',windowId:'A'});
  const job=(await a('/api/docs/doc/action-save',{})).data;
  await a('/api/docs/doc/action-save/ack',{token:job.token,windowId:'A'});
  await a('/api/session/enter',{docId:'doc',windowId:'late'});
  const result=await a('/api/docs/doc/action-save');
  assert.equal(result.status,409);
  assert.match(result.data.error,/late/);
});
