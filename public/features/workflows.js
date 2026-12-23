// ---------- Your ComfyUI workflows (lib/features/comfyui.js, lib/comfy/workflows.js, engine spec section 35.5) ----------
// A page for the person's own workflows: add one from ComfyUI's Export (API) file or a picture ComfyUI saved, look over
// which of its inputs are the prompt, the seed, the size…, check it against the ComfyUI that runs, try it, and use it by
// name from the Try page and from apps. Reached from ComfyUI's cards on the Engines page and from Try, Images.
S.wf = { data: null, edit: null, checks: {}, tries: {}, asked: 0 };
const WF_SLOTS = [['prompt', 'Prompt'], ['negative', 'What to leave out'], ['image', 'Picture to start from'], ['width', 'Width'], ['height', 'Height'], ['seconds', 'Length (its number of frames)'], ['fps', 'Frames per second'],
  ['count', 'Pictures at once'], ['steps', 'Steps'], ['guidance', 'Prompt strength'], ['seed', 'Seed'], ['model', 'Model file']];
const WF_NUMBER = new Set(['width', 'height', 'seconds', 'fps', 'count', 'steps', 'guidance', 'seed']);
const WF_FOLDER = { ckpt_name: 'checkpoints', unet_name: 'diffusion_models' };
const wfApi = (p, body) => api(`comfyui/workflows${p ? `/${p}` : ''}`, body ? 'POST' : 'GET', body);
async function wfLoad() { S.wf.asked = Date.now(); const d = await wfApi(''); const same = JSON.stringify(d) === JSON.stringify(S.wf.data); S.wf.data = d; if (S.view === 'workflows') renderMain(); else if (S.view === 'try' && !same) window.SBMedia.refresh(); }   // Try redraws only when its choices changed
const wfRefresh = () => wfLoad().catch(e => { if (S.view === 'workflows') toast(e.message, true); });

window.SBWorkflows = {
  // the workflows as the Try page's model chooser takes them, while a ComfyUI answers
  instances(tab = 'images') {
    if (Date.now() - S.wf.asked > 15000) wfRefresh();
    const d = S.wf.data; if (!d || !d.up.length) return [];
    return d.yours.filter(t => t.makes === (tab === 'videos' ? 'videos' : 'pictures')).map(t => ({ id: t.model, alias: t.model, model: null, modelName: t.name, engine: 'comfyui', engineName: 'your workflow', endpoint: S.status.endpoint, workflow: true, ...(t.makes === 'pictures' ? { pictures: t.pictures } : {}), args: [] }));
  },
};

// ---- adding ----
const wfB64 = file => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1] || ''); r.onerror = () => reject(new Error('That file could not be read.')); r.readAsDataURL(file); });
async function wfRead(file, errBox) {
  put(errBox, null);
  try {
    if (file.size > 11 << 20) throw new Error('That file is larger than 11 MB. Add the workflow\'s Export (API) file instead of a large picture.');
    const r = await wfApi('read', { b64: await wfB64(file) });
    S.wf.edit = { id: null, from: r.from, inputs: r.inputs, draft: { ...r.draft, name: r.draft.name || file.name.replace(/\.[^.]+$/, '').slice(0, 80) } };
    renderMain();
  } catch (e) { put(errBox, h('div', { class: 'notice warn', role: 'alert' }, h('div', { class: 'grow' }, h('b', {}, 'This file was not added'), e.message))); }
}
function wfAdd() {
  const errBox = h('div', {});
  const input = h('input', { type: 'file', accept: '.json,.png,application/json,image/png', hidden: true, onchange: e => { const f = e.target.files[0]; if (f) wfRead(f, errBox); e.target.value = ''; } });
  const drop = h('div', { class: 'wf-drop',
    ondragover: e => { e.preventDefault(); drop.classList.add('over'); }, ondragleave: () => drop.classList.remove('over'),
    ondrop: e => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) wfRead(f, errBox); } },
  h('div', { class: 'grow' }, h('b', {}, 'Add a workflow'), h('small', {}, 'In ComfyUI, choose Export (API) in the workflow\'s menu, then drop the file here. A PNG picture ComfyUI saved works too. Adding a workflow does not run it.')),
  h('button', { class: 'btn primary', onclick: () => input.click() }, 'Choose a file'), input);
  return h('div', {}, drop, errBox);
}

// ---- looking over the inputs ----
const wfAt = i => JSON.stringify([i.node, i.input]);
function wfEditor() {
  const E = S.wf.edit, D = E.draft; const errBox = h('div', {});
  const fits = k => E.inputs.filter(i => (WF_NUMBER.has(k) ? i.type === 'number' : i.type === 'text' && (k !== 'model' || /\.(safetensors|sft|ckpt|pt|pth|bin|gguf)$/i.test(i.value))));
  const short = v => { const t = String(v).replace(/\s+/g, ' '); return t.length > 60 ? `${t.slice(0, 57)}…` : t || '(empty)'; };
  const row = ([k, label]) => {
    const s = D.slots[k]; const list = fits(k); if (!s && !list.length) return null;
    const now = s && s.at[0] ? JSON.stringify(s.at[0]) : ''; const cur = s && E.inputs.find(i => wfAt(i) === now);
    const choose = attempt(async e => {
      const v = e.target.value; if (!v) { delete D.slots[k]; return renderMain(); }
      const [node, input] = JSON.parse(v);
      try { const r = await wfApi('slot', { workflow: D.workflow, name: k, node, input }); D.slots[k] = { ...r.slot, ...(s && s.label ? { label: s.label } : {}) }; } finally { renderMain(); }
    });
    return h('div', { class: 'wf-slot' },
      h('div', { class: 'wf-name' }, h('b', {}, label), h('small', { title: cur ? String(cur.value) : null }, cur ? `Now: ${short(cur.value)}` : 'Not used')),
      h('label', {}, h('span', {}, 'Goes into'), h('select', { class: 'field', onchange: choose }, h('option', { value: '', selected: !s }, 'Leave it as it is in the workflow'),
        list.map(i => h('option', { value: wfAt(i), selected: wfAt(i) === now }, `${i.title}: ${i.input} (${short(i.value)})`)))),
      s ? h('label', {}, h('span', {}, 'Your name for it'), h('input', { class: 'field', value: s.label || '', maxLength: 60, placeholder: label, oninput: e => { if (e.target.value.trim()) s.label = e.target.value.trim(); else delete s.label; } })) : h('span', {}));
  };
  // which models it may be used with
  const mod = D.slots.model; const folder = mod && WF_FOLDER[mod.at[0][1]]; if (!mod) delete D.match;
  const plainName = D.match && D.match.name ? D.match.name.replace(/\\(.)/g, '$1') : '';
  const models = !mod || !folder ? h('p', { class: 'wf-note' }, mod ? 'It uses the model file inside the workflow.' : 'It uses the model files inside the workflow.') : h('div', { class: 'wf-models' },
    h('label', {}, h('input', { type: 'radio', name: 'wf-models', checked: !D.match, onchange: () => { delete D.match; renderMain(); } }), ' Only with the model file inside it'),
    h('label', {}, h('input', { type: 'radio', name: 'wf-models', checked: !!D.match, onchange: () => { D.match = { folders: [folder] }; if (!Number.isFinite(D.order)) D.order = 10; renderMain(); } }), ` Also with other models in ComfyUI's ${folder} folder: starting one of them then uses this workflow`),
    D.match ? h('label', { class: 'wf-only' }, h('span', {}, 'Only those whose file name contains'), h('input', { class: 'field', value: plainName, placeholder: 'any name', oninput: e => { const t = e.target.value.trim(); if (t) D.match.name = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); else delete D.match.name; } })) : null);
  const save = h('button', { class: 'btn primary' }, E.id ? 'Save changes' : 'Save workflow');
  save.addEventListener('click', async () => {
    save.disabled = true; put(errBox, null);
    try { const r = await wfApi('save', { ...D, id: E.id || undefined }); S.wf.edit = null; delete S.wf.checks[r.id]; if (S.vid) delete S.vid.limits[`workflow/${r.id}`]; await wfLoad(); toast('Workflow saved'); if (S.wf.data.up.length) wfCheck(r.id); }
    catch (e) { put(errBox, h('div', { class: 'notice warn', role: 'alert' }, h('div', { class: 'grow' }, h('b', {}, 'Not saved'), e.message))); save.disabled = false; }
  });
  return h('section', { class: 'wf-edit' },
    h('h2', { class: 'section-title' }, E.id ? `Edit ${D.name}` : 'Look over the new workflow'),
    h('p', { class: 'wf-note' }, `${Object.keys(D.workflow).length} nodes, makes ${D.makes}. RoundHouse worked out what goes where; change what it got wrong. Everything else in the workflow stays as it is.`),
    h('label', { class: 'wf-title' }, h('span', {}, 'Name'), h('input', { class: 'field', value: D.name, maxLength: 80, oninput: e => { D.name = e.target.value; } })),
    h('div', { class: 'wf-slots' }, WF_SLOTS.map(row)), h('h3', {}, 'Which models'), models, errBox,
    h('div', { class: 'wf-acts' }, h('button', { class: 'btn', onclick: () => { S.wf.edit = null; renderMain(); } }, 'Cancel'), save));
}

// ---- the list ----
async function wfCheck(id) {
  S.wf.checks[id] = { busy: true }; renderMain();
  try { S.wf.checks[id] = await wfApi(`${id}/check`, {}); } catch (e) { S.wf.checks[id] = { error: e.message }; }
  if (S.view === 'workflows') renderMain();
}
function wfChecked(t) {
  const c = S.wf.checks[t.id]; if (!c) return null;
  const note = (warn, title, ...x) => h('div', { class: `notice${warn ? ' warn' : ''}`, role: 'status' }, h('div', { class: 'grow' }, h('b', {}, title), ...x));
  if (c.busy) return h('div', { class: 'wf-note', role: 'status' }, 'Checking…');
  if (c.error) return note(true, 'The check did not finish', c.error);
  if (!c.up) return note(true, 'ComfyUI is not running', 'Open ComfyUI, or start a model on RoundHouse\'s copy, then check again.');
  const out = [];
  if (c.missing.length) out.push(note(true, `${c.where[0].toUpperCase()}${c.where.slice(1)} lacks something it needs`, h('ul', {}, c.missing.map(x => h('li', {}, x.text)))));
  if (c.others.length && !c.approved) out.push(h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'Allow these nodes before the first run?'),
    'They are not ComfyUI\'s own. Such a node is a program someone else wrote: it can read and write files, use the internet, and run other programs on this computer.',
    h('ul', {}, c.others.map(o => h('li', {}, h('span', { class: 'mono' }, o.class), o.paid ? ': sends your request to a paid online service' : o.from ? `: from ${o.from}` : ': ComfyUI does not say where it is from')))),
  h('button', { class: 'btn', onclick: attempt(async () => { await wfApi(`${t.id}/allow`, { nodes: c.others.map(o => o.class) }); await wfCheck(t.id); }) }, 'Allow for this workflow')));
  if (!out.length) out.push(note(false, 'Ready', `${c.where[0].toUpperCase()}${c.where.slice(1)} has everything it needs.${c.others.length ? ' You allowed its nodes that are not ComfyUI\'s own.' : ''}`));
  return out;
}
function wfTry(t) {
  const T = S.wf.tries[t.id]; if (!T) return null;
  const errBox = h('div', {}), out = h('div', { class: 'wf-out' }); const paint = () => put(out, T.url ? h('img', { src: T.url, alt: T.prompt || t.name }) : null); paint();
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: e => { T.file = e.target.files[0] || null; fileName.textContent = T.file ? T.file.name : ''; } }); const fileName = h('small', {}, T.file ? T.file.name : '');
  const make = async () => {
    if (t.slots.prompt && !T.prompt.trim()) throw new Error('Say what the picture should show.');
    if (t.slots.image && !T.file) throw new Error('Choose the picture to start from.');
    const body = { model: t.model, ...(t.slots.prompt ? { prompt: T.prompt.trim() } : {}), response_format: 'b64_json' };
    const prog = window.SBComfy.progress({ id: t.model }); errBox.before(prog.el);
    let j; try { j = await (await (t.slots.image ? window.SBMedia.form('images/edits', body, T.file) : window.SBMedia.post('images/generations', body))).json(); } finally { prog.stop(); }
    const d = (j.data || [])[0]; if (!d) throw new Error('ComfyUI gave no picture.');
    T.url = `data:image/png;base64,${d.b64_json}`; paint();
  };
  const btn = h('button', { class: 'btn primary' }, 'Make one picture'); btn.addEventListener('click', window.SBMedia.run(btn, 'Making it…', errBox, make));
  return h('div', { class: 'wf-try' }, t.slots.prompt ? h('textarea', { class: 'field', rows: 2, value: T.prompt, 'aria-label': 'Prompt', placeholder: 'Describe the picture', oninput: e => { T.prompt = e.target.value; } }) : null,
    h('div', { class: 'wf-acts' }, t.slots.image ? [h('button', { class: 'btn', onclick: () => file.click() }, 'Choose a picture'), file, fileName] : null, btn), errBox, out);
}
function wfRow(t) {
  const act = (label, fn, cls = '') => h('button', { class: `btn ${cls}`, onclick: attempt(fn), 'aria-label': `${label}: ${t.name}` }, label);
  const edit = async () => { const r = await wfApi(t.id); S.wf.edit = { id: t.id, inputs: r.inputs, draft: r.workflow }; renderMain(); };
  const download = async () => { const r = await wfApi(t.id); const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(r.workflow, null, 2)], { type: 'application/json' })), download: `${t.id}.json` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); };
  const remove = async () => {
    if (!await ask({ title: `Delete ${t.name}?`, text: `Apps that ask for ${t.model} will get an error. The file is kept beside the others as ${t.id}.json.removed.`, action: 'Delete workflow', danger: true })) return;
    await wfApi(`${t.id}/delete`, {}); delete S.wf.checks[t.id]; await wfLoad();
  };
  return h('div', { class: 'wf-row' },
    h('div', { class: 'wf-line' }, h('b', { class: 'wf-n' }, t.name), h('span', { class: 'wf-makes' }, t.makes === 'videos' ? 'Makes videos' : 'Makes pictures'),
      h('button', { class: 'wf-model mono', title: 'Copy', 'aria-label': `Copy the model name for apps, ${t.model}`, onclick: () => copy(t.model) }, t.model),
      h('div', { class: 'wf-acts' },
        t.makes === 'videos' ? (S.wf.data.up.length ? act('Try it', async () => { S.media.tab = 'videos'; S.media.inst.videos = t.model; go('try'); }) : null) : act('Try it', async () => { S.wf.tries[t.id] = S.wf.tries[t.id] ? null : { prompt: '', file: null, url: null }; renderMain(); }),
        act('Check', () => wfCheck(t.id)), act('Edit', edit),
        h('details', { class: 'wf-more', onkeydown: e => { if (e.key === 'Escape' && e.currentTarget.open) { e.stopPropagation(); e.currentTarget.open = false; e.currentTarget.querySelector('summary').focus(); } }, onfocusout: e => { if (!e.relatedTarget || !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; } },
          h('summary', { class: 'btn', 'aria-label': `More for ${t.name}` }, 'More'),
          h('div', { class: 'wf-menu' }, act('Duplicate', async () => { await wfApi(`${t.id}/duplicate`, {}); await wfLoad(); }, 'quiet'), act('Download', download, 'quiet'), act('Delete', remove, 'quiet danger'))))),
    wfChecked(t), wfTry(t));
}
VIEWS.workflows = () => {
  const d = S.wf.data; if (!d) wfRefresh();
  return h('div', { class: 'page wf' }, head('Your workflows', 'ComfyUI workflows of your own, used by name from the Try page and from your apps.',
    h('button', { class: 'btn', onclick: () => go('engines') }, 'Engines'), h('button', { class: 'btn', onclick: () => { S.media.tab = 'images'; go('try'); } }, 'Try, Images')),
  S.wf.edit ? wfEditor() : [wfAdd(),
    !d ? h('p', { class: 'wf-note' }, 'Reading your workflows…') : [
      d.yours.length ? h('div', { class: 'card wf-list' }, h('div', { class: 'wf-line wf-cols', 'aria-hidden': 'true' }, ['Workflow', 'Kind', 'Model name for apps', ''].map(x => h('span', {}, x))), d.yours.map(wfRow)) : h('p', { class: 'wf-note' }, 'You have not added any yet. Your workflows appear here with a name your apps can use.'),
      d.problems.length ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'Files that cannot be used'), h('ul', {}, d.problems.map(p => h('li', {}, p.why, ' ', h('span', { class: 'mono' }, p.file)))))) : null]]);
};
