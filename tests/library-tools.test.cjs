const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'oo-library-'));
process.env.OO_DATA_DIR=root;
const P=require('../backend/lib/paths'); P.ensureDirs();
const store=require('../backend/lib/store'); store.load();
const tools=require('../backend/lib/library-tools');
const doc = text => tools.zip([{name:'[Content_Types].xml',data:Buffer.from('<Types/>')},{name:'_rels/.rels',data:Buffer.from('<Relationships/>')},{name:'word/document.xml',data:Buffer.from(text)}]);
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
test('audit retains saved baseline, detects changed bytes, and never blesses legacy files',()=>{
  const a=store.adopt('audit','audit.docx','docx',doc('original'));
  assert.equal(tools.audit(a.id).status,'verified');
  fs.writeFileSync(store.currentPath(a),'corruption');
  assert.equal(tools.audit(a.id).status,'changed');
  store.load(); assert.equal(tools.audit(a.id).status,'changed');
  store.persistSave(a.id,doc('saved'),'saved');
  assert.equal(tools.audit(a.id).status,'verified');
  delete store.get(a.id).sha256;
  assert.equal(tools.audit(a.id).status,'unbaselined');
});
test('duplicate lookup ignores names, distinguishes changed copies and reports unreadable files',()=>{
  store.adopt('dup1','same.docx','docx',Buffer.from('same'));
  store.adopt('dup2','renamed.docx','docx',Buffer.from('same'));
  store.adopt('dup3','same.docx','docx',Buffer.from('different'));
  assert.deepEqual(tools.duplicates(['dup1','dup2','dup3']).groups.map(g=>g.map(d=>d.id)),[['dup1','dup2']]);
  fs.unlinkSync(store.currentPath(store.get('dup2')));
  assert.equal(tools.duplicates(['dup1','dup2']).errors.length,1);
});
test('deadlines survive reload, validate calendar days and preserve document bytes',()=>{
  const a=store.adopt('deadline','合同.docx','docx',Buffer.from('unchanged'));
  const value={date:'2026-12-01',note:'提交合同',done:false};
  tools.deadline(a.id,value); store.load();
  assert.deepEqual(tools.deadline(a.id),value);
  assert.equal(store.readCurrent(a.id).buf.toString(),'unchanged');
  assert.throws(()=>tools.deadline(a.id,{...value,date:'2026-02-31'}));
  assert.throws(()=>tools.deadline(a.id,{...value,note:'x'.repeat(181)}));
  assert.deepEqual(tools.deadline(a.id),value);
});
test('ZIP is independently readable with correct CRC and Unicode entry names',()=>{
  const file=path.join(root,'result.zip');
  fs.writeFileSync(file,tools.zip([{name:'01-合同.pdf',data:Buffer.from('%PDF-1.7\nexample')},{name:'manifest.json',data:Buffer.from('{}')} ]));
  const r=spawnSync('python3',['-c','import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert z.read("01-合同.pdf").startswith(b"%PDF-"); assert z.read("manifest.json")==b"{}"',file],{encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
});
test('OOXML rejects plain text, missing parts, bad CRC and forged directory sizes',()=>{
  const valid=doc('<document/>');
  tools.validateOOXML(valid,'docx');
  assert.throws(()=>tools.validateOOXML(Buffer.from('pretend docx'),'docx'));
  assert.throws(()=>tools.validateOOXML(valid,'xlsx'));
  const corrupt=Buffer.from(valid);corrupt[50]^=1;
  assert.throws(()=>tools.validateOOXML(corrupt,'docx'));
  const forged=Buffer.from(valid);forged.writeUInt32LE(0xffffffff,forged.length-6);
  assert.throws(()=>tools.validateOOXML(forged,'docx'));
});
