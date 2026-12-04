const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync, spawn} = require('node:child_process');
const root = path.resolve(__dirname, '..');
const build = spawnSync(process.execPath, ['scripts/build-converter.mjs'], {cwd:root, encoding:'utf8'});
assert.equal(build.status, 0, build.stderr);
const exe = path.join(root, 'backend/bin/fonts-convert');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oo-fonts-test-'));
test.after(()=>fs.rmSync(dir, {recursive:true, force:true}));
const probe = path.join(dir, 'probe');
fs.writeFileSync(probe, '#!/bin/sh\nprintf "%s\\n" "$$" "$1" "$2"\nexit 37\n', {mode:0o700});
const env = {...process.env, OO_ALLFONTS:'/private/空 格/&<>"\'/AllFonts.js', OO_X2T:probe};
test('preserves task and hidden parameters, escapes relocatable font path, propagates exit', ()=>{
  const task = path.join(dir, 'params.xml');
  fs.writeFileSync(task, '<TaskQueueDataConvert/>');
  const hidden = '<TaskQueueDataConvert><m_sPassword>secret&amp;value</m_sPassword></TaskQueueDataConvert>';
  const result = spawnSync(exe, [task, hidden], {env, encoding:'utf8'});
  assert.equal(result.status, 37);
  assert.equal(Number(result.stdout.split('\n')[0]), result.pid);
  assert.equal(result.stdout.split('\n')[1], task);
  assert.match(result.stdout, /<m_sPassword>secret&amp;value<\/m_sPassword><m_sAllFontsPath>/);
  assert.match(result.stdout, /空 格\/&amp;&lt;&gt;&quot;&apos;\/AllFonts.js/);
  assert.equal(fs.readFileSync(task, 'utf8'), '<TaskQueueDataConvert/>');
});
test('rejects malformed supplemental XML without exposing passwords', ()=>{
  const result = spawnSync(exe, ['params.xml', 'secret-value'], {env, encoding:'utf8'});
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stderr, /secret-value/);
});
test('parallel invocations have separate overlays', async()=>{
  await Promise.all(Array.from({length:8}, (_,i)=>new Promise((resolve,reject)=>{
    const child = spawn(exe, [`task-${i}.xml`], {env:{...env, OO_ALLFONTS:`/private/${i}/AllFonts.js`}});
    let output=''; child.stdout.on('data',b=>output+=b);
    child.on('error', reject);
    child.on('close',code=>{try {
      assert.equal(code,37); assert.match(output,new RegExp(`/private/${i}/AllFonts.js`)); resolve();
    } catch(e){reject(e);}});
  })));
});
test('exec preserves PID and SIGTERM reaches the converter directly', async()=>{
  const wait = path.join(dir,'wait');
  fs.writeFileSync(wait, '#!/bin/sh\nprintf "ready\\n"\nexec /bin/sleep 30\n', {mode:0o700});
  const child = spawn(exe,['params.xml'],{env:{...env, OO_X2T:wait}});
  await new Promise((resolve,reject)=>{child.stdout.once('data',resolve);child.once('error',reject);});
  const ended = new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
  child.kill('SIGTERM');
  assert.deepEqual(await ended,{code:null,signal:'SIGTERM'});
});
