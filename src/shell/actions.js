(async () => {
const {actions} = await import('acde:actions');

const fail = (code, message) => { throw Object.assign(new Error(message), {code}); };
const baseline = s => s?.at && Number.isFinite(s.bytes) && s.bytes > 0;
for (const name of ['create_document', 'save_document', 'export_document_pdf']) {
  actions.handle(name, async (args, call) => {
    const signal = AbortSignal.any([call.signal, AbortSignal.timeout(180000)]);
    const request = async (path, body) => {
      const response = await fetch(path, {signal, ...(body ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)} : {})});
      const data = await response.json();
      if (!response.ok) fail(response.status === 404 ? 'not_found' : 'operation_failed', data.error || 'Document request failed');
      return data;
    };
    try {
      if (!args || typeof args !== 'object' || Array.isArray(args)) fail('invalid_input', 'Expected an object');
      const allowed = name === 'create_document' ? ['title', 'fileType'] : ['id'];
      if (Object.keys(args).some(k => !allowed.includes(k))) fail('invalid_input', 'Unknown input field');
      if (name === 'create_document') {
        if (typeof args.title !== 'string' || !args.title.trim() || args.title.length > 180) fail('invalid_input', 'Invalid title');
        if (!['docx','xlsx','pptx'].includes(args.fileType)) fail('invalid_input', 'Unsupported fileType');
        return {ok:true, output:await request('/api/docs/create', args)};
      }
      if (typeof args.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(args.id)) fail('invalid_input', 'Invalid document ID');
      const path = `/api/docs/${args.id}`;
      const before = await request(path + '/save-status');
      if (name === 'save_document') {
        if (!before.editors) fail('no_active_editor', 'Open the document in an editor before saving');
        const job = await request(path + '/action-save', {});
        const deadline = Date.now() + 145000;
        for (;;) {
          const current = await request(path + '/action-save');
          if (!current || current.token !== job.token) fail('save_failed', 'Save request expired');
          const errors = Object.values(current.acks).filter(a => a.error);
          if (errors.length) fail('save_failed', errors[0].error);
          if (current.windows.every(w => current.acks[w])) {
            const state = await request(path + '/save-status');
            if (!state.pending && baseline(state.lastSave)) return {ok:true, output:{id:args.id, unchanged:state.lastSave.at === before.lastSave?.at, lastSave:state.lastSave}};
          }
          if (Date.now() >= deadline) fail('save_timeout', 'No persisted save acknowledgement');
          signal.throwIfAborted();
          await new Promise(resolve => setTimeout(resolve, 250));
        }
      }
      call.progress(0, 'Converting persisted document to PDF');
      const output = await request(path + '/export', {format:'pdf'});
      if (!/^\/api\/exports\/[^/]+\.pdf$/.test(output.url) || !(output.bytes > 0)) fail('export_failed', 'Invalid PDF result');
      call.progress(1, 'PDF ready');
      return {ok:true, output};
    } catch (error) {
      return {error:{code:signal.aborted ? 'cancelled' : (typeof error.code === 'string' ? error.code : 'operation_failed'), message:error.message}};
    }
  });
}

})().catch(console.error);
