const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function fixture() {
  const listeners = {};
  const nodes = [];
  const element = () => {
    const node = {attributes:{result:{}}, children:[], handlers:{}, setAttribute(){},
      append(...children){ this.children.push(...children); },
      addEventListener(type, fn){ this.handlers[type] = fn; },
      remove(){ this.removed = true; }, focus(){ this.handlers.focus?.(); },
      click(){ this.handlers.click?.(); }, showModal(){},
      querySelectorAll(){ return this.children.filter(child => child.handlers?.click); },
    };
    nodes.push(node); return node;
  };
  const context = {
    URL, URLSearchParams, AbortController, crypto:require('node:crypto').webcrypto,
    setTimeout, clearTimeout, console, Date,
    location:{pathname:'/editor/test',search:'',origin:'https://local',href:'https://local/editor/test'},
    document:{createElement:element,body:element(),querySelectorAll:()=>[],querySelector:()=>null},
    fetch:async()=>({ok:true,arrayBuffer:async()=>new Uint8Array([1,2,3]).buffer}),
    addEventListener:(name, fn)=>{ (listeners[name] ||= []).push(fn); },
  };
  context.window = context;
  const source = fs.readFileSync(path.join(__dirname,'../web/top-shell.js'),'utf8').replace(
    "if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, {once:true}); else mount();",
    `statusNode = document.createElement('span'); errorNode = document.createElement('div');
     window.testShell = {run,save,download,showRecovery,requestClose,
       setup(close) { nativeWindow = {close}; entered = true; },
       get status(){return statusNode.textContent;},get dialog(){return recoveryNode;},
       get busy(){return busy;}, get leaving(){return leaving;}};`);
  vm.runInNewContext(source, context);
  return {shell:context.testShell, context, listeners, nodes};
}

test('failed work releases busy, retains document and offers a named recovery dialog', async()=>{
  const {shell} = fixture();
  await shell.run(async()=>{throw new Error('forcesave rejected');});
  assert.equal(shell.busy,false);
  assert.equal(shell.leaving,false);
  assert.match(shell.status,/操作失败/);
  assert.match(shell.dialog.children[1].textContent,/尚未同步/);
});

test('discard needs two explicit actions and cancel retains the document', ()=>{
  const {shell} = fixture();
  let closes = 0;
  shell.setup(async()=>{closes++;});
  shell.showRecovery(new Error('failed'));
  shell.dialog.children.find(n=>n.textContent==='放弃修改并关闭…').click();
  assert.equal(closes,0);
  assert.equal(shell.dialog.children[0].textContent,'确认放弃未保存修改');
  shell.dialog.children.find(n=>n.textContent==='取消，保留窗口').click();
  assert.equal(shell.dialog,null);
  assert.equal(shell.leaving,false);
});

test('modal Enter is consumed before editor keyboard handlers', ()=>{
  const {shell,listeners} = fixture();
  shell.showRecovery(new Error('failed'));
  let stopped = false, prevented = false;
  listeners.keydown[0]({key:'Enter',stopImmediatePropagation(){stopped=true;},preventDefault(){prevented=true;}});
  assert.equal(stopped,true); assert.equal(prevented,true);
  assert.equal(shell.dialog,null);
});

test('backup success waits for write and close, rejects empty or failed writes', async()=>{
  const {shell,context} = fixture();
  let finish;
  const completion = new Promise(resolve=>{finish=resolve;});
  let closed = false;
  const target = {name:'backup.docx',handle:{createWritable:async()=>({
    write:async()=>completion,close:async()=>{closed=true;},abort:async()=>{},
  })}};
  const writing = shell.download('/backup', target);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(closed,false); assert.doesNotMatch(shell.status || '',/已下载/);
  finish(); await writing;
  assert.equal(closed,true); assert.match(shell.status,/已下载/);
  context.fetch = async()=>({ok:true,arrayBuffer:async()=>new ArrayBuffer(0)});
  await assert.rejects(shell.download('/backup',target),/备份为空/);
  context.fetch = async()=>({ok:true,arrayBuffer:async()=>new ArrayBuffer(10)});
  target.handle.createWritable = async()=>({write:async()=>{throw new Error('disk full');},abort:async()=>{}});
  await assert.rejects(shell.download('/backup',target),/disk full/);
});

test('repeated close requests during active work do not create additional work', async()=>{
  const {shell} = fixture();
  let finish, count = 0;
  const running = shell.run(async()=>{count++; await new Promise(resolve=>{finish=resolve;}); throw new Error('conversion failed');});
  shell.requestClose(); shell.requestClose(); shell.requestClose();
  assert.equal(count,1); assert.equal(shell.busy,true);
  finish(); await running;
  assert.equal(shell.busy,false); assert.ok(shell.dialog); assert.equal(shell.leaving,false);
});

test('EditingError warning refuses an unchanged server baseline as proof of client recovery', async()=>{
  const {shell,listeners,context} = fixture();
  listeners.message[0]({origin:context.location.origin,source:null,
    data:{event:'onWarning',data:{warningCode:-25,warningDescription:'Editing error'}}});
  await assert.rejects(shell.save(),/无法确认当前客户端修改已保存/);
  assert.equal(shell.leaving,false);
});

test('critical document errors remain blocked across retry attempts', async()=>{
  const {shell,listeners,context} = fixture();
  listeners.message[0]({origin:context.location.origin,source:null,
    data:{event:'onError',data:{errorCode:-1,errorDescription:'broken client'}}});
  await assert.rejects(shell.save(),/broken client/);
  await assert.rejects(shell.save(),/broken client/);
  assert.equal(shell.leaving,false);
});
