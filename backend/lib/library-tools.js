'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const P = require('./paths');
const store = require('./store');
const hash = buf => crypto.createHash('sha256').update(buf).digest('hex');
const bad = message => Object.assign(new Error(message), {status:400});
function atomic(file, value) {
  const tmp = file + '.' + crypto.randomUUID();
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
function deadline(id, value) {
  if (!store.get(id)) throw bad('Unknown document');
  const file = path.join(store.dir(id), 'deadline.json');
  if (value !== undefined) {
    if (!value || typeof value.date !== 'string' || typeof value.note !== 'string' || value.note.length > 180 || typeof value.done !== 'boolean') throw bad('Invalid deadline');
    if (value.date && (!/^\d{4}-\d{2}-\d{2}$/.test(value.date) || !Number.isFinite(Date.parse(value.date)) || new Date(value.date).toISOString().slice(0,10) !== value.date)) throw bad('Invalid calendar date');
    atomic(file, {date:value.date, note:value.note.trim(), done:value.done});
  }
  if (!fs.existsSync(file)) return {date:'', note:'', done:false};
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function read(id) {
  const meta = store.get(id);
  if (!meta) throw bad('Unknown document');
  if (fs.statSync(store.currentPath(meta)).size > 100 * 1024 * 1024) throw bad('File exceeds 100 MiB limit');
  return store.readCurrent(id);
}
function audit(id) {
  const {meta, buf} = read(id);
  const actual = hash(buf);
  let structureError=null;
  try { validateOOXML(buf,meta.fileType); } catch(e) { structureError=e.message; }
  return {id, title:meta.title, bytes:buf.length, expected:meta.sha256 || null, actual,
    structureError, status:meta.sha256 && actual !== meta.sha256 ? 'changed' : structureError ? 'invalid' : !meta.sha256 ? 'unbaselined' : 'verified'};
}
function duplicates(ids) {
  const groups = new Map(), errors = [];
  for (const id of ids) {
    try {
      const {meta,buf} = read(id), digest = hash(buf);
      const key = buf.length + ':' + digest;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({id, title:meta.title, bytes:buf.length, sha256:digest});
    } catch(e) { errors.push({id,error:e.message}); }
  }
  return {groups:[...groups.values()].filter(g=>g.length>1), errors, scanned:ids.length};
}
// ZIP store method, UTF-8 filenames, CRC-32. No shell or external zip executable.
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) { c ^= b; for(let i=0;i<8;i++) c = (c>>>1) ^ ((c&1) ? 0xedb88320 : 0); }
  return (c ^ 0xffffffff) >>> 0;
}
function validateOOXML(buf, type) {
  const fail=()=>{throw bad('Invalid OOXML ZIP, CRC or required parts');};
  if(buf.length<22) fail();
  let end=-1;
  for(let i=buf.length-22;i>=Math.max(0,buf.length-65557);i--) {
    if(buf.readUInt32LE(i)===0x06054b50 && i+22+buf.readUInt16LE(i+20)===buf.length){end=i;break;}
  }
  if(end<0 || buf.readUInt16LE(end+4) || buf.readUInt16LE(end+6)) fail();
  const count=buf.readUInt16LE(end+10), size=buf.readUInt32LE(end+12), start=buf.readUInt32LE(end+16);
  if(!count || count>5000 || buf.readUInt16LE(end+8)!==count || start+size!==end)fail();
  let pos=start,total=0; const names=new Set();
  for(let i=0;i<count;i++) {
    if(pos+46>end || buf.readUInt32LE(pos)!==0x02014b50)fail();
    const flags=buf.readUInt16LE(pos+8),method=buf.readUInt16LE(pos+10),crc=buf.readUInt32LE(pos+16),compressed=buf.readUInt32LE(pos+20),uncompressed=buf.readUInt32LE(pos+24);
    const len=buf.readUInt16LE(pos+28),extra=buf.readUInt16LE(pos+30),comment=buf.readUInt16LE(pos+32),offset=buf.readUInt32LE(pos+42);
    if(flags&1 || ![0,8].includes(method) || pos+46+len+extra+comment>end || offset+30>start || buf.readUInt32LE(offset)!==0x04034b50) fail();
    const name=buf.subarray(pos+46,pos+46+len).toString('utf8');
    if(names.has(name))fail(); names.add(name);
    const localLen=buf.readUInt16LE(offset+26),localExtra=buf.readUInt16LE(offset+28), dataStart=offset+30+localLen+localExtra;
    if(dataStart+compressed>start || buf.subarray(offset+30,offset+30+localLen).toString('utf8')!==name || buf.readUInt16LE(offset+8)!==method)fail();
    total+=uncompressed;
    if(total>200*1024*1024) throw bad('OOXML expanded data exceeds 200 MiB');
    let data=buf.subarray(dataStart,dataStart+compressed);
    if(method===8) data=zlib.inflateRawSync(data,{maxOutputLength:Math.max(1,uncompressed)});
    if(data.length!==uncompressed || crc32(data)!==crc)fail();
    pos+=46+len+extra+comment;
  }
  const main={docx:'word/document.xml',xlsx:'xl/workbook.xml',pptx:'ppt/presentation.xml'}[type];
  if(pos!==end || !main || !names.has('[Content_Types].xml') || !names.has('_rels/.rels') || !names.has(main))fail();
}
function zip(entries) {
  const chunks=[], central=[]; let offset=0;
  for(const entry of entries) {
    const name=Buffer.from(entry.name), data=entry.data, crc=crc32(data);
    const h=Buffer.alloc(30); h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20,4); h.writeUInt16LE(0x800,6);
    h.writeUInt32LE(crc,14); h.writeUInt32LE(data.length,18); h.writeUInt32LE(data.length,22); h.writeUInt16LE(name.length,26);
    const c=Buffer.alloc(46); c.writeUInt32LE(0x02014b50); c.writeUInt16LE(20,4); c.writeUInt16LE(20,6); c.writeUInt16LE(0x800,8);
    c.writeUInt32LE(crc,16); c.writeUInt32LE(data.length,20); c.writeUInt32LE(data.length,24); c.writeUInt16LE(name.length,28); c.writeUInt32LE(offset,42);
    chunks.push(h,name,data); central.push(c,name); offset+=h.length+name.length+data.length;
  }
  const directory=Buffer.concat(central), end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length,8); end.writeUInt16LE(entries.length,10); end.writeUInt32LE(directory.length,12); end.writeUInt32LE(offset,16);
  return Buffer.concat([...chunks,directory,end]);
}
module.exports={hash,atomic,deadline,read,audit,duplicates,zip,validateOOXML,bad};
