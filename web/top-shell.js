// Local integration for ONLYOFFICE 10.0.0-169. Never patch the upstream editor.
// Gateway messages match the release's api/documents/api.js and common/Gateway.js.
(() => {
  'use strict';
  // acde 1.1.9 exposes getNamedItem but omits named access on NamedNodeMap.
  // Official dialog buttons read attributes['result'].value. Supply that DOM
  // property only when a real feature probe fails; upstream handlers stay untouched.
  const attributeProbe = document.createElement('button');
  attributeProbe.setAttribute('result', 'ok');
  if (!attributeProbe.attributes.result && typeof NamedNodeMap !== 'undefined' &&
      typeof NamedNodeMap.prototype.getNamedItem === 'function') {
    Object.defineProperty(NamedNodeMap.prototype, 'result', {
      configurable:true, get() { return this.getNamedItem('result'); }
    });
  }
  const match = location.pathname.match(/^\/editor\/([^/]+)/);
  const query = new URLSearchParams(location.search);
  const injectedQuery = window.__OO_EDITOR_QUERY__ || {};
  const docId = window.__OO_DOC_ID__ || query.get('id') || (match && decodeURIComponent(match[1]));
  if (!docId) return;
  const base = '/api/docs/' + encodeURIComponent(docId);
  const windowId = crypto.randomUUID();
  const userId = injectedQuery.userId || query.get('userId') || crypto.randomUUID();
  const userName = injectedQuery.userName || query.get('userName') || '本机编辑者';
  const mode = injectedQuery.mode || query.get('mode') || 'edit';
  let config, appReady = false, initialized = false, ready = false;
  let dirty = false, busy = false, leaving = false, entered = false;
  let lastChangeAt = 0;
  let closeRequested = false, nativeWindow, recoveryNode, recoveryError, editorFailure;
  let recoveryFocus, swallowRecoveryKey = false;
  let documentFailure;
  let statusNode, errorNode, participantsNode, titleInput;
  const trace = [];
  // Event names/state only: do not retain document text, URLs, or tokens.
  function record(event, detail = {}) {
    trace.push({at:new Date().toISOString(), event, ...detail});
    if (trace.length > 200) trace.shift();
    if (['native-close-request','save-ack','save-unchanged-ack','leave-ack'].includes(event)) {
      console.info('[onlyoffice-shell]', JSON.stringify(trace[trace.length - 1]));
    }
  }
  Object.defineProperty(window, 'onlyofficeShell', {value:{
    version:'10.0.0-169', get state() { return {appReady, ready, dirty, busy, entered, leaving, windowId}; },
    get protocol() { return trace.slice(); }
  }});
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function request(path, body) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 130000);
    try {
    const response = await fetch(path, body === undefined ? {signal:controller.signal} : {
      signal:controller.signal,
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
    });
    if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('文档服务没有返回有效数据，请检查本机服务。');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '请求失败 (' + response.status + ')');
    return data;
    } finally { clearTimeout(timeout); }
  }
  function status(text) { if (statusNode) statusNode.textContent = text; }
  function fail(error) {
    status('操作失败，窗口和未确认的修改已保留。');
    if (errorNode) { errorNode.textContent = error.message || String(error); errorNode.hidden = false; }
    record('error', {message:String(error.message || error).slice(0,180)});
  }
  function send(command, data) {
    record('command', {command});
    window.postMessage(JSON.stringify({command, data}), location.origin);
  }
  function initialize() {
    if (!appReady || !config || initialized) return;
    initialized = true;
    const editorConfig = {...config.editorConfig, canRequestClose:true, canRename:true,
      coEditing:{mode:'fast', change:true},
      customization:{...config.editorConfig.customization, forcesave:true,
        close:{visible:true}, goback:{requestClose:true, text:'保存并返回'}}};
    send('init', {config:editorConfig});
    send('openDocument', {doc:config.document});
    status('正在打开真实文件…');
  }
  async function run(work) {
    if (busy) return;
    busy = true;
    errorNode.hidden = true;
    updateButtons();
    let succeeded = false;
    try { await work(); succeeded = true; } catch (error) { fail(error); showRecovery(error); }
    finally {
      busy = false; updateButtons();
      if (succeeded && closeRequested && !leaving) requestClose();
    }
  }
  function dismissRecovery() {
    recoveryNode?.remove(); recoveryNode = null; recoveryFocus = null;
  }
  // The canvas editor can reclaim focus through its hidden textarea. Handle modal
  // navigation before its document handlers so Enter never edits the document.
  for (const type of ['keydown', 'keypress', 'keyup']) window.addEventListener(type, event => {
    if (!recoveryNode && !swallowRecoveryKey) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (type === 'keyup') { swallowRecoveryKey = false; return; }
    if (type !== 'keydown' || !recoveryNode) return;
    swallowRecoveryKey = true;
    const buttons = Array.from(recoveryNode.querySelectorAll('button')).filter(button => !button.disabled);
    if (event.key === 'Escape') { closeRequested = false; dismissRecovery(); }
    else if (event.key === 'Tab') {
      const current = buttons.indexOf(recoveryFocus);
      recoveryFocus = buttons[(current + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length];
      recoveryFocus?.focus();
    } else if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) recoveryFocus?.click();
  }, true);
  function showRecovery(error, confirmDiscard = false) {
    recoveryError = error;
    dismissRecovery();
    const panel = document.createElement('dialog');
    recoveryNode = panel;
    panel.id = 'shell-recovery';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', confirmDiscard ? '确认放弃未保存修改' : '文档保存未完成');
    const title = document.createElement('h2');
    title.textContent = confirmDiscard ? '确认放弃未保存修改' : '文档保存未完成';
    const explanation = document.createElement('p');
    explanation.textContent = confirmDiscard
      ? '关闭后，尚未同步到服务的修改可能永久丢失。备份仅包含已落盘版本，不保证完整恢复。确定放弃并关闭？'
      : String(error.message || error) + ' 窗口保持打开。下载备份仅包含最近已落盘版本；尚未同步的文字、格式和其他客户端修改可能不在其中。请同时尝试编辑器的 Download as 保存当前内容。';
    panel.append(title, explanation);
    const add = (name, action) => {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = name;
      button.addEventListener('focus', () => { recoveryFocus = button; });
      button.addEventListener('click', action); panel.append(button); return button;
    };
    const back = add(confirmDiscard ? '取消，保留窗口' : '返回编辑', () => { closeRequested = false; dismissRecovery(); });
    if (confirmDiscard) {
      add('确认放弃并关闭', () => {
        if (busy) return;
        // Explicit second confirmation only. Keep backend files/openKey for recovery.
        run(async () => {
          leaving = true;
          try { if (nativeWindow) await nativeWindow.close(); else location.assign('/'); }
          catch (e) { leaving = false; throw e; }
        });
      });
    } else {
      add('重试保存', () => { if (!busy) { dismissRecovery(); run(save); } });
      add('下载已落盘备份', () => {
        if (busy) return;
        run(async () => {
          const target = await chooseDownload(config.document.fileType);
          if (!target.handle) throw new Error('当前环境无法确认备份写入，请使用编辑器的 Download as 并检查下载文件。');
          await download(base + '/download', target);
        });
      });
      add('放弃修改并关闭…', () => { if (!busy) showRecovery(error, true); });
    }
    panel.addEventListener('cancel', event => { event.preventDefault(); closeRequested = false; dismissRecovery(); });
    document.body.append(panel);
    if (typeof panel.showModal === 'function') panel.showModal(); else panel.setAttribute('open', '');
    recoveryFocus = back; back.focus();
  }
  function requestClose() {
    closeRequested = true;
    if (recoveryNode) { showRecovery(recoveryError); return; }
    if (busy) { status('当前操作结束后将等待保存确认再关闭。'); return; }
    run(async () => { await leave(false); await nativeWindow.close(); });
  }
  function updateButtons() {
    document.querySelectorAll('#local-shell button[data-ready]').forEach(button => button.disabled = busy || !ready);
    const returnButton = document.querySelector('#local-shell button[data-leave]');
    if (returnButton) returnButton.disabled = busy || !entered;
    if (titleInput) titleInput.disabled = busy || !ready;
  }
  function editorAPI() {
    // Official SDK entry point, used only to flush edits before a server forcesave.
    return window.Asc?.editor || window.editor;
  }
  async function save() {
    if (documentFailure) throw documentFailure;
    status('正在同步并保存…');
    const api = editorAPI();
    if (!api || typeof api.asc_Save !== 'function') throw new Error('编辑器保存接口尚未就绪，请使用官方保存按钮后重试。');
    editorFailure = null;
    api.asc_Save();
    const deadline = Date.now() + 120000;
    while (dirty) {
      if (editorFailure) throw editorFailure;
      if (Date.now() > deadline) throw new Error('编辑器仍有未同步内容，文件尚未确认保存。');
      await sleep(200);
    }
    const before = await request(base + '/save-status');
    const result = await request(base + '/forcesave', {});
    if (result.requested === false && result.unchanged === true) {
      // asc_Save may start its own forcesave before this request receives error 4.
      // The backend and page run on this machine; an older persisted timestamp
      // cannot acknowledge edits observed after it, even when pending is false.
      while (Date.now() < deadline) {
        if (editorFailure) throw editorFailure;
        const current = await request(base + '/save-status');
        if (editorFailure) throw editorFailure;
        // Interactive save/close retains its local-backend semantics. Only the
        // Action claims coverage of every registered editor and enforces it.
        if ((current.localPending ?? current.pending) === false && result.lastSave?.at && result.lastSave.bytes > 0 &&
            current.lastSave?.bytes > 0 && Date.parse(current.lastSave.at) >= lastChangeAt && !dirty) {
          record('save-unchanged-ack', {bytes:current.lastSave.bytes, status:current.lastSave.status});
          status('已保存到本机');
          return current;
        }
        await sleep(500);
      }
      throw new Error('无新增修改，但尚未确认有效落盘版本，请保留窗口并重试。');
    }
    if (result.requested !== true) throw new Error('服务未接受保存请求，请保留窗口并重试。');
    record('forcesave-requested');
    while (Date.now() < deadline) {
      if (editorFailure) throw editorFailure;
      const current = await request(base + '/save-status');
      if (editorFailure) throw editorFailure;
      participantsNode.textContent = '在线编辑者：' + current.editors;
      if ((current.localPending ?? current.pending) === false && current.lastSave?.at && current.lastSave.at !== before.lastSave?.at &&
          Date.parse(current.lastSave.at) >= lastChangeAt && !dirty) {
        record('save-ack', {bytes:current.lastSave.bytes, status:current.lastSave.status});
        status('已保存到本机 · ' + new Date(current.lastSave.at).toLocaleTimeString());
        return current;
      }
      await sleep(500);
    }
    throw new Error('未收到新的保存落盘确认，请保留窗口并重试。');
  }
  async function leave(navigate = true) {
    if (leaving) return;
    // A failed open has no editable model to flush; session/leave still must ACK.
    if (ready) await save();
    else if (dirty) throw new Error('编辑器仍有未同步内容，无法安全返回。');
    status('正在等待退出保存确认…');
    const result = await request('/api/session/leave', {docId, windowId});
    if (result.saved !== true && !(result.ok === true && result.editors > 0 && ready && !dirty)) throw new Error('服务尚未确认退出保存，窗口保持打开。');
    leaving = true; entered = false;
    record('leave-ack');
    if (navigate) location.assign('/');
  }
  async function rename(title) {
    title = String(title || '').trim();
    if (!title) throw new Error('文件名称不能为空。');
    const result = await request(base + '/rename', {title});
    config.document.title = result.title;
    titleInput.value = result.title;
    document.title = result.title + ' · ONLYOFFICE';
    status('文件名已保存');
  }
  async function chooseDownload(extension) {
    const name = config.document.title.replace(/\.[^.]+$/, '') + '.' + extension;
    if (typeof window.showSaveFilePicker !== 'function') return {name};
    const handle = await window.showSaveFilePicker({suggestedName:name});
    return {name,handle};
  }
  async function download(url, target) {
    const parsed = new URL(url, location.href);
    if (parsed.origin !== location.origin) throw new Error('下载地址不是本机服务地址。');
    if (target.handle) {
      const response = await fetch(parsed.href);
      if (!response.ok) throw new Error('下载失败 (' + response.status + ')');
      const bytes = await response.arrayBuffer();
      if (!bytes.byteLength) throw new Error('备份为空，未写入文件。请保留窗口并重试。');
      const writable = await target.handle.createWritable();
      try { await writable.write(bytes); await writable.close(); }
      catch (error) { await writable.abort().catch(() => {}); throw error; }
      status('已下载到本机：' + target.name);
      record('download-written', {bytes:bytes.byteLength});
      return;
    }
    const link = document.createElement('a');
    link.href = parsed.href; link.download = target.name; document.body.append(link); link.click(); link.remove();
    status('已请求浏览器下载：' + target.name);
  }
  window.addEventListener('message', event => {
    if (event.origin !== location.origin) return;
    let message;
    try { message = typeof event.data === 'string' ? JSON.parse(event.data) : event.data; } catch { return; }
    if (!message?.event) return;
    // acde's top-level self-postMessage source can be null; same-origin is
    // still mandatory. Reject messages from an identifiable different window.
    if (event.source != null && event.source !== window) {
      record('gateway-source-rejected', {name:message.event});
      return;
    }
    record(message.event);
    switch (message.event) {
      case 'onAppReady': appReady = true; initialize(); break;
      case 'onDocumentReady': ready = true; documentFailure = null; status('已打开 · 可编辑'); updateButtons(); break;
      case 'onDocumentStateChange': dirty = !!message.data; if (dirty) lastChangeAt = Date.now(); if (!busy) status(dirty ? '有未同步的修改' : '内容已同步，等待保存落盘'); break;
      case 'onRequestClose': run(leave); break;
      case 'onRequestRename': run(() => rename(message.data)); break;
      case 'onError':
        documentFailure = editorFailure = new Error('编辑器错误：' + (message.data?.errorDescription || message.data?.errorCode || '未知错误'));
        fail(editorFailure);
        break;
      case 'onWarning':
        // ONLYOFFICE 10.0.0-169 EditingError is reported as a warning (-25).
        // An old unchanged server version cannot prove that this broken client
        // model has been saved. Never convert that response into permission to close.
        if (message.data?.warningCode === -25) {
          documentFailure = new Error('文档编辑状态发生错误，无法确认当前客户端修改已保存。请先下载备份并保留窗口。');
          editorFailure = documentFailure;
          fail(documentFailure);
        } else status('编辑器提示：' + (message.data?.warningDescription || message.data?.warningCode || '请查看编辑器'));
        break;
    }
  });
  // Observe real IME lifecycle without rewriting composition/input or clipboard events.
  for (const name of ['compositionstart','compositionupdate','compositionend']) {
    window.addEventListener(name, event => record(name, {trusted:event.isTrusted, length:event.data?.length || 0}), true);
  }
  window.addEventListener('paste', event => record('paste', {trusted:event.isTrusted, types:Array.from(event.clipboardData?.types || [])}), true);
  window.addEventListener('beforeunload', event => {
    if (!leaving && entered) { event.preventDefault(); event.returnValue = ''; }
  });
  async function mount() {
    const style = document.createElement('style');
    style.textContent = '#viewport{top:52px!important}#local-shell{position:fixed;inset:0 0 auto 0;height:52px;box-sizing:border-box;background:#f5f7fb;color:#25354a;display:flex;gap:8px;align-items:center;padding:6px 12px;font:13px system-ui;z-index:100;overflow-x:auto;white-space:nowrap;border-bottom:1px solid #c8d3e2}#local-shell button,#local-shell a,#local-shell input{font:inherit;box-sizing:border-box;padding:6px 9px;border:1px solid #aabbd1;border-radius:4px;background:white;color:#204f98}#local-shell button:disabled{opacity:.5}#local-shell input{width:180px}#local-shell :focus-visible{outline:3px solid #2875df;outline-offset:1px}#shell-error{position:fixed;left:16px;bottom:38px;max-width:620px;background:#fff0f0;color:#8c2020;border:1px solid #c66;padding:12px;z-index:1001}#shell-status{min-width:150px}';
    // acde's hit-test can select the ribbon's painted parent over its controls.
    // Keep the structural surface transparent to pointers; real controls remain interactive.
    style.textContent += '#viewport .box-controls{pointer-events:none!important}#viewport .box-controls button,#viewport .box-controls input,#viewport .box-controls .btn,#viewport .box-controls [role=combobox],#viewport .box-controls .dropdown-menu,#viewport .box-controls .dropdown-menu *{pointer-events:auto!important}';
    document.head.append(style);
    style.textContent += '#shell-recovery{position:fixed;inset:15% auto auto 50%;transform:translateX(-50%);width:min(620px,85vw);box-sizing:border-box;padding:24px;background:white;color:#25354a;border:2px solid #aabbd1;z-index:2147483647;font:16px system-ui}#shell-recovery::backdrop{background:rgba(0,0,0,.35)}#shell-recovery button{margin:8px;padding:10px;font:inherit}';
    const nav = document.createElement('nav'); nav.id = 'local-shell'; nav.setAttribute('aria-label','本机文档操作');
    const label = document.createElement('label'); label.textContent = '文件名 ';
    titleInput = document.createElement('input'); titleInput.setAttribute('aria-label','文件名称'); titleInput.maxLength = 180; label.append(titleInput); nav.append(label);
    function button(text, action) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.dataset.ready = 'true'; b.addEventListener('click', () => run(action)); nav.append(b); return b;
    }
    button('重命名', () => rename(titleInput.value));
    button('保存', save);
    button('保存并返回', leave).dataset.leave = 'true';
    button('下载原格式', async () => { const target = await chooseDownload(config.document.fileType); await save(); await download(base + '/download', target); });
    button('导出 PDF', async () => { const target = await chooseDownload('pdf'); await save(); status('正在转换 PDF，请稍候…'); const result = await request(base + '/export', {format:'pdf'}); await download(result.url, target); });
    const second = document.createElement('a');
    const url = new URL('/editor/' + encodeURIComponent(docId), location.origin); url.searchParams.set('userId',crypto.randomUUID()); url.searchParams.set('userName','第二位编辑者'); url.searchParams.set('mode',mode); url.searchParams.set('lang',query.get('lang') || 'zh');
    second.href = url.href; second.target = '_blank'; second.rel = 'noopener'; second.textContent = '第二窗口'; second.setAttribute('aria-label','以另一位编辑者在第二窗口打开同一文件'); nav.append(second);
    if (/acde\//i.test(navigator.userAgent)) second.addEventListener('click', event => {
      event.preventDefault();
      run(async () => { const {open} = await import('acde:open'); await open('onlyoffice', {kind:'edit-document', docId, userId:crypto.randomUUID(), userName:'第二位编辑者', mode}, {newWindow:true}); });
    });
    participantsNode = document.createElement('span'); participantsNode.setAttribute('aria-label','在线编辑者数量'); participantsNode.textContent = '在线编辑者：等待连接'; nav.append(participantsNode);
    statusNode = document.createElement('span'); statusNode.id = 'shell-status'; statusNode.setAttribute('role','status'); statusNode.setAttribute('aria-live','polite'); nav.append(statusNode);
    errorNode = document.createElement('div'); errorNode.id = 'shell-error'; errorNode.hidden = true; errorNode.setAttribute('role','alert');
    document.body.append(nav,errorNode); updateButtons();
    if (/acde\//i.test(navigator.userAgent)) {
      try {
        const {window:appWindow} = await import('acde:window');
        nativeWindow = appWindow;
        appWindow.on('beforeclose', () => {
          if (leaving || !entered) return true;
          record('native-close-request');
          // Return false synchronously: the host's three-second guard must never
          // become a save timeout. Close explicitly only after durable ACK.
          requestClose();
          return false;
        });
      } catch (error) { fail(error); }
    }
    try {
      status('正在连接文档服务…');
      config = await request(base + '/config?' + new URLSearchParams({userId,userName,mode}));
      await request('/api/session/enter', {docId,windowId}); entered = true; updateButtons();
      titleInput.value = config.document.title; document.title = config.document.title + ' · ONLYOFFICE';
      status('正在加载官方编辑器…');
      initialize();
      let actionToken;
      const actionSave = async () => {
        if (leaving) return;
        try {
          const job = await request(base + '/action-save');
          if (job && job.token !== actionToken && job.windows.includes(windowId)) {
            actionToken = job.token;
            let error;
            let acquired = false;
            try {
              if (!ready || busy || leaving) throw new Error('Editor is not ready or is busy');
              busy = true; acquired = true; updateButtons();
              await save();
            } catch (e) { error = e.message; }
            finally { if (acquired) { busy = false; updateButtons(); } }
            await request(base + '/action-save/ack', {token:job.token, windowId, error});
            if (closeRequested && !busy && !leaving) {
              if (error) showRecovery(new Error(error)); else requestClose();
            }
          }
        } catch (e) { console.warn('Save coordination failed', e.message); }
        if (!leaving) setTimeout(actionSave, 500);
      };
      actionSave();
      const presence = async () => {
        if (leaving) return;
        try {
          const current = await request(base + '/save-status');
          participantsNode.textContent = '在线编辑者：' + current.editors;
        } catch { participantsNode.textContent = '在线状态暂不可用'; }
        if (!leaving) setTimeout(presence, 5000);
      };
      presence();
    } catch (error) { fail(error); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, {once:true}); else mount();
})();
