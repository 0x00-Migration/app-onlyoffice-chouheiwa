const $ = id => document.getElementById(id);
let busy = false;
let selectedImportFile;
const nativeRuntime = /acde\//i.test(navigator.userAgent);
if (nativeRuntime && typeof showOpenFilePicker === 'function') {
  $('import-label').hidden = true;
  $('import-file').required = false;
  $('choose-file').hidden = false;
  $('choose-file').addEventListener('click', () => operation(async () => {
    const [handle] = await showOpenFilePicker({multiple:false});
    selectedImportFile = await handle.getFile();
    $('selected-file').textContent = selectedImportFile.name;
  }));
}
if (nativeRuntime) {
  import('acde:window').then(({window:appWindow}) => appWindow.on('request', request => {
    if (request.kind !== 'edit-document' || typeof request.docId !== 'string') return;
    const query = new URLSearchParams({userId:request.userId || crypto.randomUUID(), userName:request.userName || '第二位编辑者', mode:request.mode === 'view' ? 'view' : 'edit'});
    location.assign(`/editor/${encodeURIComponent(request.docId)}?${query}`);
  })).catch(error => { $('error').textContent = error.message; $('error').hidden = false; });
}
async function api(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.method === 'POST' ? 130000 : 15000);
  try {
  const response = await fetch(path, {...options, signal:controller.signal});
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('文档服务没有返回有效数据，请检查本机服务是否启动。');
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `请求失败 (${response.status})`);
  return body;
  } finally { clearTimeout(timeout); }
}
function editorURL(id, second = false) {
  const query = new URLSearchParams({userId:crypto.randomUUID(), userName:second ? '第二位编辑者' : '本机编辑者', mode:'edit', lang:'zh'});
  return `/editor/${encodeURIComponent(id)}?${query}`;
}
async function operation(work) {
  if (busy) return;
  busy = true; $('error').hidden = true;
  document.querySelectorAll('button').forEach(button => button.disabled = true);
  try { await work(); }
  catch (error) { $('error').textContent = error.message; $('error').hidden = false; $('status').textContent = '操作未完成，请重试。'; if ($('connection').textContent === '正在连接服务…') $('connection').textContent = '文档服务未连接'; }
  finally { busy = false; document.querySelectorAll('button').forEach(button => button.disabled = false); }
}
async function refresh() {
  $('status').textContent = '正在读取文件…';
  const {docs} = await api('/api/library/deadlines');
  const today = new Date().toLocaleDateString('en-CA');
  const filter = $('deadline-filter').value;
  $('documents').replaceChildren();
  for (const doc of docs) {
    const d = doc.deadline;
    if (filter === 'pending' && (!d.date || d.done) || filter === 'overdue' && (!d.date || d.done || d.date > today) || filter === 'done' && !d.done) continue;
    const row = document.createElement('li'); row.className = 'document-row';
    const type = document.createElement('span'); type.className = 'document-type'; type.textContent = doc.fileType.toUpperCase();
    const info = document.createElement('div'); info.className = 'document-info';
    const title = document.createElement('div'); title.className = 'document-name'; title.textContent = doc.title;
    const meta = document.createElement('div'); meta.className = 'document-meta';
    meta.textContent = `${Math.ceil((doc.size || 0) / 1024)} KB · ${new Date(doc.updatedAt || doc.createdAt).toLocaleString()}`;
    info.append(title, meta);
    const open = document.createElement('a'); open.className = 'open-link'; open.href = editorURL(doc.id); open.textContent = '打开编辑'; open.setAttribute('aria-label', `打开编辑 ${doc.title}`);
    const second = document.createElement('a'); second.className = 'open-link'; second.href = editorURL(doc.id, true); second.target = '_blank'; second.rel = 'noopener'; second.textContent = '在第二窗口打开'; second.setAttribute('aria-label', `在第二窗口打开 ${doc.title}`);
    if (nativeRuntime) second.addEventListener('click', event => {
      event.preventDefault();
      operation(async () => { const {open} = await import('acde:open'); await open('onlyoffice', {kind:'edit-document', docId:doc.id, userId:crypto.randomUUID(), userName:'第二位编辑者', mode:'edit'}, {newWindow:true}); });
    });
    const selected = document.createElement('input'); selected.type = 'checkbox'; selected.value = doc.id; selected.className = 'batch-selection'; selected.setAttribute('aria-label', `选择导出 ${doc.title}`);
    const deadlineForm = document.createElement('form'); deadlineForm.className = 'deadline-form';
    const date = document.createElement('input'); date.type = 'text'; date.placeholder = 'YYYY-MM-DD'; date.pattern = '[0-9]{4}-[0-9]{2}-[0-9]{2}'; date.value = d.date; date.setAttribute('aria-label', `到期日期 ${doc.title}`);
    const note = document.createElement('input'); note.value = d.note; note.maxLength = 180; note.placeholder = '待办事项，例如提交合同'; note.setAttribute('aria-label', `待办事项 ${doc.title}`);
    const doneLabel = document.createElement('label'); const done = document.createElement('input'); done.type = 'checkbox'; done.checked = d.done; done.setAttribute('aria-label', `事项已完成 ${doc.title}`); doneLabel.append(done, '已完成');
    const save = document.createElement('button'); save.textContent = '保存事项'; save.setAttribute('aria-label', `保存事项 ${doc.title}`);
    deadlineForm.append(date, note, doneLabel, save);
    deadlineForm.addEventListener('submit', event => {event.preventDefault(); operation(async()=>{await post(`/api/docs/${doc.id}/deadline`, {date:date.value,note:note.value,done:done.checked}); await refresh(); $('report').textContent = `已保存事项：${doc.title}`;});});
    if(d.date) meta.textContent += ` · 到期 ${d.date} · ${d.done ? '已完成' : d.date <= today ? '已到期' : '待办'}`;
    info.append(deadlineForm);
    row.append(selected, type, info, open, second); $('documents').append(row);
  }
  $('status').textContent = docs.length ? `共 ${docs.length} 个文件` : '还没有文件。新建一份文档，或从本机导入。';
}
$('create-form').addEventListener('submit', event => {
  event.preventDefault();
  const fileType = event.submitter?.value || 'docx';
  operation(async () => {
    $('status').textContent = '正在创建文件…';
    const doc = await api('/api/docs/create', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({fileType, title:$('document-title').value.trim() || `未命名.${fileType}`})});
    location.assign(editorURL(doc.id));
  });
});
$('import-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  if (selectedImportFile) form.set('file', selectedImportFile, selectedImportFile.name);
  operation(async () => {
    if (!form.get('file')?.size) throw new Error('请先选择要导入的本机文件。');
    $('status').textContent = '正在导入并转换文件，请稍候…';
    const doc = await api('/api/docs/import', {method:'POST', body:form});
    location.assign(editorURL(doc.id));
  });
});
$('refresh').addEventListener('click', () => operation(refresh));
const post = (path, body={}) => api(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
function reportLines(lines) {
  $('report').replaceChildren();
  for(const line of lines) { const p=document.createElement('p');p.textContent=line;$('report').append(p); }
}
$('deadline-filter').addEventListener('change',()=>operation(refresh));
$('audit').addEventListener('click',()=>operation(async()=>{
  $('status').textContent='正在核对已保存时记录的 SHA-256…';
  const {results}=await post('/api/library/audit');
  const names={verified:'一致',changed:'内容已变化，勿覆盖原件',invalid:'OOXML 结构损坏',unbaselined:'旧文件无可信基线，未判定通过',unreadable:'无法读取'};
  reportLines([`完整性审计：${results.length} 个文件。检查摘要、ZIP CRC 与必需部件，不替代备份。`,...results.map(r=>`${r.title||r.id}：${names[r.status]}；${r.bytes??'?'} bytes；SHA-256 ${r.actual||r.error}${r.structureError?'；'+r.structureError:''}`)]);
  $('status').textContent='完整性检查结束';
}));
$('duplicates').addEventListener('click',()=>operation(async()=>{
  const r=await post('/api/library/duplicates');
  reportLines([`已扫描 ${r.scanned} 个文件，找到 ${r.groups.length} 组相同字节内容（不会自动删除）。`,...r.groups.map((g,i)=>`第 ${i+1} 组：${g.map(d=>`${d.title} [${d.id}]`).join('；')} · ${g[0].bytes} bytes · SHA-256 ${g[0].sha256}`),...r.errors.map(e=>`${e.id}：读取失败 ${e.error}`)]);
}));
$('batch').addEventListener('click',()=>operation(async()=>{
  const ids=[...document.querySelectorAll('.batch-selection:checked')].map(e=>e.value);
  let job=await post('/api/library/batches',{ids});
  while(job.state==='running') {
    $('status').textContent=`批量导出 ${job.results.length}/${job.total}：${job.current}。请保持库页打开。`;
    await new Promise(resolve=>setTimeout(resolve,1000));
    job=await api('/api/library/batches/'+job.id);
  }
  reportLines([`批次结果：${job.state==='complete'?'全部成功':job.state==='partial'?'部分失败':'失败'}`, ...job.results.map(r=>`${r.title}：${r.status==='exported'?`${r.bytes} bytes PDF`:r.error}`), ...(job.error?[job.error]:[])]);
  if(job.url) {const link=document.createElement('a');link.href=job.url;link.download='documents.zip';link.textContent='下载 PDF ZIP 与结果清单';$('report').append(link);}
  $('status').textContent='批量任务结束';
}));
operation(async () => {
  const health = await api('/api/health');
  if (!health.ok) throw new Error('文档服务尚未就绪');
  $('connection').textContent = `本机服务已连接 · ${health.version}`;
  await refresh();
});
