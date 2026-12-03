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
  const {docs} = await api('/api/docs');
  $('documents').replaceChildren();
  for (const doc of docs) {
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
    row.append(type, info, open, second); $('documents').append(row);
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
operation(async () => {
  const health = await api('/api/health');
  if (!health.ok) throw new Error('文档服务尚未就绪');
  $('connection').textContent = `本机服务已连接 · ${health.version}`;
  await refresh();
});
