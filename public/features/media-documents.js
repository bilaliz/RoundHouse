// Try: the Documents tab, for engines that read a PDF or a picture into text (POST /v1/documents, spec section 36).
// media.js shows it while a running model does that. The text is shown as text, never as a page.
(() => {
  const MAX = 45 << 20;                                     // sent as base64, which is a third larger, within the shared address's 64 MB
  const problem = f => (!f ? 'Choose a PDF or a picture first.' : !f.size ? 'That file is empty. Choose another.' : f.size > MAX ? 'That file is larger than 45 MB. Choose a smaller one, or split it.' : null);
  const saveName = name => `${String(name || 'document').replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N} ._-]+/gu, '-').slice(0, 80) || 'document'}.md`;
  function request(model, V) {
    const pages = String(V.pages || '').trim();
    if (pages && !/^\d+(\s*-\s*\d+)?(\s*,\s*\d+(\s*-\s*\d+)?)*$/.test(pages)) throw new Error('Pages must be numbers, such as 1-5,8.');
    return { model, file: V.data, name: V.name, ...(pages ? { pages } : {}), ...(V.ocr ? { ocr: 'ocr' } : {}) };
  }
  if (typeof module === 'object' && module.exports) { module.exports = { problem, saveName, request }; return; }
  const V = { data: null, name: '', pages: '', ocr: false, out: null };
  const base64 = file => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, '')); r.onerror = () => no(new Error('The file could not be read.')); r.readAsDataURL(file); });
  const panel = (inst, { run, post, ms }) => {
    const out = h('div', {}), err = h('div', {}); let file = null;
    const save = () => { const url = URL.createObjectURL(new Blob([V.out.text], { type: 'text/markdown' })); const a = h('a', { href: url, download: saveName(V.out.name) }); a.click(); setTimeout(() => URL.revokeObjectURL(url), 10000); };
    const paint = () => put(out, V.out ? h('div', { class: 'try-result' },
      h('div', { class: 'try-facts' }, h('span', {}, h('b', {}, ms(V.out.ms)), ' to read'), h('span', {}, V.out.name), V.out.pieces.length ? h('span', {}, `${V.out.pieces.length} picture${V.out.pieces.length > 1 ? 's' : ''} found`) : null),
      h('textarea', { class: 'field', rows: 22, readOnly: true, value: V.out.text, 'aria-label': 'Text of the document' }),
      V.out.pieces.length ? h('div', { class: 'try-pieces' }, V.out.pieces.slice(0, 24).map(p => h('img', { src: `data:${p.type};base64,${p.data}`, alt: p.name, title: p.name, loading: 'lazy' }))) : null,
      h('div', { class: 'try-actions' }, h('button', { class: 'btn', onclick: () => copy(V.out.text) }, 'Copy'), h('button', { class: 'btn', onclick: save }, 'Download'))) : null);
    const read = async () => {
      if (file || !V.data) { const why = problem(file); if (why) throw new Error(why); V.data = await base64(file); V.name = file.name; file = null; }
      const body = request(inst.alias, V); const t0 = performance.now();
      const j = await (await post('documents', body)).json();
      V.out = { text: String(j.text || ''), pieces: (Array.isArray(j.pieces) ? j.pieces : []).filter(p => /^image\/(png|jpeg|webp|gif|bmp)$/.test(p.type)), name: V.name, ms: performance.now() - t0 }; paint();
    };
    const go_ = h('button', { class: 'btn primary' }, 'Read document'); go_.addEventListener('click', run(go_, 'Reading…', err, read));
    paint();
    return [h('div', { class: 'try-form' },
      h('label', { class: 'try-field' }, 'PDF or picture', h('input', { type: 'file', class: 'field', accept: '.pdf,.png,.jpg,.jpeg,.webp,.docx,.pptx,.xlsx', onchange: e => { file = e.target.files[0] || null; } })),
      V.data ? h('small', { class: 'try-note' }, `Last chosen: ${V.name}`) : null,
      h('label', { class: 'try-field' }, 'Pages', h('input', { class: 'field', value: V.pages, placeholder: 'All pages', oninput: e => { V.pages = e.target.value; } })),
      h('label', { class: 'try-check' }, h('input', { type: 'checkbox', checked: V.ocr, onchange: e => { V.ocr = e.target.checked; } }), 'Read pages as pictures (for scans)'),
      h('div', { class: 'try-go' }, go_),
      h('small', { class: 'try-note' }, 'The document stays on this computer.')), h('div', { class: 'try-out' }, err, out, h('p', { class: 'try-empty' }, 'The text of the document appears here, ready to copy or download.'))];
  };
  (window.SBTryTabs = window.SBTryTabs || []).push({ id: 'documents', label: 'Documents', what: 'read documents', path: 'documents', how: 'Start MinerU. It installs in one click on the Engines page.', panel });
})();
