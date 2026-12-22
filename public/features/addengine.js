// "Add an engine" (lib/features/addengine.js): one sheet with three ways in, none of which asks for JSON.
//   A server that is already running · A program on this computer · A project on GitHub
// Anything that runs, downloads or sends a request is shown first, in a dialog naming the exact command or address.
// The engine card of a plug-in added here says "Added by you", and offers a copy to share and its own Remove.
const AE = { way: 'running', root: null, w1: {}, w2: {}, w3: {}, helper: null, poll: null };
const aeAdded = () => ((S.status.features && S.status.features.addengine && S.status.features.addengine.added) || []);
const aeMb = n => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
const aeLines = (list, cls = 'ae-cmds') => h('ul', { class: cls }, list.map(x => h('li', {}, typeof x === 'string' ? h('code', {}, x) : x)));
// a button that says what it is doing while it waits, and gives its label back after
// (not disabled: a disabled button loses the keyboard focus, and the person would have to find their place again)
async function aeWork(btn, busy, fn) {
  if (btn.getAttribute('aria-busy') === 'true') return null;
  const was = btn.textContent; btn.dataset.label = was; btn.setAttribute('aria-busy', 'true'); btn.textContent = busy;
  try { return await fn(); } catch (e) { toast(e.message, true); return null; }
  finally {
    btn.removeAttribute('aria-busy'); btn.textContent = was;
    // a dialog that closed, or the sheet drawn again, leaves the keyboard where it was: on this button
    if (AE.root && !AE.root.contains(document.activeElement) && !document.querySelector('.dialog')) { if (btn.isConnected) btn.focus({ preventScroll: true }); else aeRefocus({ text: was }); }
  }
}
function aeOpen(way) {
  if (way) AE.way = way;
  AE.root = h('div', { class: 'ae' });
  sheet({ title: 'Add an engine', sub: 'Three ways in. Nothing runs or downloads before you see it and say yes.', wide: true, body: AE.root, onclose: () => { clearInterval(AE.poll); AE.poll = null; } });
  aePaint();
  api('addengine/helper').then(x => { AE.helper = x; }, () => {});
}
const WAYS = [['running', 'A server that is already running', 'One you started yourself, such as a llama.cpp server, vLLM or llama-swap.'],
  ['program', 'A program on this computer', 'Choose the engine\'s program. RoundHouse reads its help and works out how to start it.'],
  ['github', 'A project on GitHub', 'Type owner/name or paste a link. RoundHouse finds the download for this computer.']];
// The sheet is drawn again after each step; the control that had the keyboard keeps it (found again by what it is)
function aeFocusKey(el) {
  if (!el || !AE.root || !AE.root.contains(el)) return null;
  if (el.name) return `[name="${CSS.escape(el.name)}"][value="${CSS.escape(el.value)}"]`;
  if (el.getAttribute('aria-label')) return `[aria-label="${CSS.escape(el.getAttribute('aria-label'))}"]`;
  return el.tagName === 'BUTTON' ? { text: el.dataset.label || el.textContent } : null;
}
function aeRefocus(k) {
  if (!k || !AE.root) return;
  const el = typeof k === 'string' ? AE.root.querySelector(k) : [...AE.root.querySelectorAll('button')].find(b => b.textContent === k.text || b.dataset.label === k.text);
  if (el) el.focus({ preventScroll: true });
}
function aePaint() {
  if (!AE.root) return;
  const keep = aeFocusKey(document.activeElement);
  aeDraw(); aeRefocus(keep);
}
function aeDraw() {
  const ways = h('div', { class: 'ae-ways', role: 'radiogroup', 'aria-label': 'How to add it' }, WAYS.map(([id, t, d]) => h('button', { class: `ae-way${AE.way === id ? ' on' : ''}`, role: 'radio', 'aria-checked': String(AE.way === id),
    onclick: () => { AE.way = id; aePaint(); AE.root.querySelector('.ae-way.on').focus(); } }, h('b', {}, t), h('small', {}, d))));
  put(AE.root, ways, AE.way === 'running' ? aeRunning() : AE.way === 'program' ? aeProgram() : aeGithub());
}

// ---------- way 1: a server that is already running ----------
function aeRunning() {
  const w = AE.w1; const box = h('div', { class: 'ae-panel' });
  if (!w.found && !w.looking) { w.looking = true; api('addengine/found').then(r => { w.found = r.found; }, e => { w.found = []; w.foundError = e.message; }).finally(() => { w.looking = false; if (AE.way === 'running') aePaint(); }); }
  const addr = h('input', { class: 'field mono', value: w.address || '', placeholder: '127.0.0.1:8000', spellcheck: false, 'aria-label': 'Address', oninput: e => { w.address = e.target.value; },
    onkeydown: e => { if (e.key === 'Enter') readBtn.click(); } });
  const readBtn = h('button', { class: 'btn primary', onclick: () => aeWork(readBtn, 'Reading…', () => aeRead(w.address)) }, 'Read its models');
  const found = w.looking ? h('small', { class: 'ae-note' }, 'Looking at the ports on this computer…')
    : (w.found || []).length ? h('div', { class: 'card rows' }, w.found.map(f => h('div', {},
      h('div', { class: 'grow' }, h('div', { class: 'mono' }, f.address), h('small', {}, `${f.models} model${f.models === 1 ? '' : 's'}: ${f.sample.join(', ')}${f.models > f.sample.length ? '…' : ''}`), f.known ? h('small', {}, `Already in RoundHouse as ${f.known}`) : null),
      h('button', { class: 'btn', disabled: !!f.known, onclick: ev => aeWork(ev.currentTarget, 'Reading…', () => { w.address = f.address; return aeRead(f.address); }) }, 'Use this'))))
      : h('small', { class: 'ae-note' }, w.foundError || 'Nothing on this computer answers like an OpenAI-style server right now. Start yours, then look again, or type its address below.');
  put(box,
    h('div', { class: 'label' }, h('span', { class: 'grow' }, 'Found on this computer'), h('button', { class: 'btn quiet', disabled: !!w.looking, onclick: () => { w.found = null; aePaint(); } }, 'Look again')),
    found,
    h('div', { class: 'label' }, 'Or type its address'),
    h('div', { class: 'pathline' }, addr, readBtn),
    h('small', { class: 'ae-note' }, 'RoundHouse asks it GET /v1/models and GET /health only. It sends nothing else until you press Try it.'),
    w.read ? aeRunningRead() : null);
  return box;
}
async function aeRead(address, confirm) {
  const w = AE.w1;
  try { w.read = await api('addengine/server/read', 'POST', { address, confirm: !!confirm }); w.name = w.read.name; w.pick = (w.read.models.find(m => m.kind === 'chat') || w.read.models[0] || {}).id; w.tried = w.read.tried; aePaint(); }
  catch (e) {
    if (e.body && e.body.confirm && !confirm) { if (await ask({ title: 'Read a server on another computer?', text: e.message, action: 'Read it', safe: true })) return aeRead(address, true); return; }
    throw e;
  }
}
function aeRunningRead() {
  const w = AE.w1; const r = w.read;
  const nameIn = h('input', { class: 'field', value: w.name || '', 'aria-label': 'Name', oninput: e => { w.name = e.target.value; } });
  const models = h('div', { class: 'ae-choices', role: 'radiogroup', 'aria-label': 'Model to try' }, r.models.slice(0, 50).map(m => h('label', { class: 'ae-choice' },
    h('input', { type: 'radio', name: 'ae-w1-model', value: m.id, checked: w.pick === m.id, onchange: () => { w.pick = m.id; } }), h('span', { class: 'mono' }, m.id), m.kind !== 'chat' ? h('span', { class: 'chip' }, m.kind) : null)));
  const tryBtn = h('button', { class: 'btn', onclick: () => aeWork(tryBtn, 'Asking…', async () => {
    const m = r.models.find(x => x.id === w.pick); if (!m) return toast('Choose a model to try.', true);
    const kind = m.kind === 'embedding' ? 'embedding' : 'chat';
    const what = kind === 'embedding' ? `POST ${r.base}${r.openai}/embeddings  {"model": "${m.id}", "input": "Hello."}` : `POST ${r.base}${r.openai}/chat/completions  {"model": "${m.id}", "messages": [{"role": "user", "content": "Say hello in one word."}], "max_tokens": 8}`;
    if (!await ask({ title: `Send one request to ${m.id}?`, text: 'It uses the server\'s own compute for a moment. Nothing else is sent.', detail: aeLines([what]), action: 'Send it', wide: true })) return;
    w.tried = await api('addengine/server/try', 'POST', { address: r.address, confirm: !r.loopback, model: m.id, kind }); aePaint(); }) }, 'Try it');
  const addBtn = h('button', { class: 'btn primary big', onclick: () => aeWork(addBtn, 'Adding…', async () => {
    const s = await api('addengine/server/save', 'POST', { address: r.address, confirm: !r.loopback, name: w.name });
    await aeDone(s, `${s.name} added. Its models are in your library.`); AE.w1 = {}; }) }, 'Add engine');
  return h('div', {},
    h('div', { class: 'label' }, `What answers at ${r.address}`),
    r.known ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, `${r.known} already answers here in RoundHouse.`)) : null,
    h('p', { class: 'ae-note' }, `${r.models.length} model${r.models.length === 1 ? '' : 's'}${r.health === 200 ? '; its /health answers' : ''}. Choose one to try:`),
    models,
    h('div', { class: 'ae-row' }, tryBtn, aeTried(w.tried)),
    h('div', { class: 'form-row' }, h('label', {}, 'Name'), h('div', {}, nameIn, h('small', {}, 'Shown on its engine card. RoundHouse never starts, stops or updates this server; it uses it where it runs.'))),
    h('div', { class: 'ae-foot' }, h('small', { class: 'ae-note' }, w.tried && w.tried.ok ? 'It answered, so its card records that it worked.' : 'Not tried yet: its card says "Not yet run by RoundHouse" until one of its models has answered.'), addBtn));
}
const aeTried = t => (!t ? null : t.ok ? h('span', { class: 'ae-ok', role: 'status' }, `It answered "${t.said}"${t.ms ? ` in ${t.ms} ms` : ''}.`) : h('span', { class: 'ae-bad', role: 'status' }, t.why || 'It did not answer.'));
async function aeDone(s, say) {
  closeSheet(); S.engines = (await api('engines')).engines; try { S.lib = await api('library'); } catch { /* shown on the next poll */ }
  if (S.status.features && S.status.features.addengine) S.status.features.addengine.added = [...new Set([...aeAdded(), s.engine])];
  go('engines'); toast(say);
}

// ---------- way 2: a program on this computer ----------
function aeProgram() {
  const w = AE.w2; const box = h('div', { class: 'ae-panel' });
  const canBrowse = !(S.status.system && S.status.system.canPick === false);
  const exeIn = h('input', { class: 'field mono', value: w.exe || '', placeholder: onLinux() ? '~/llama.cpp/build/bin/llama-server' : 'C:\\path\\to\\engine.exe', spellcheck: false, 'aria-label': 'Program', oninput: e => { w.exe = e.target.value; }, onkeydown: e => { if (e.key === 'Enter') readBtn.click(); } });
  const argsIn = h('input', { class: 'field mono', value: w.args || '', placeholder: 'serve.py', spellcheck: false, 'aria-label': 'Words before its options', oninput: e => { w.args = e.target.value; } });
  const readBtn = h('button', { class: 'btn primary', onclick: () => aeWork(readBtn, 'Reading…', () => aePlanRead({ exe: w.exe, args: w.args })) }, 'Read its help');
  put(box,
    h('div', { class: 'label' }, 'The program'),
    h('div', { class: 'pathline' }, exeIn, canBrowse ? h('button', { class: 'btn', onclick: attempt(async () => { const r = await api('pick', 'POST', { kind: 'file' }); if (r.path) { w.exe = r.path; exeIn.value = r.path; } else if (r.manual) { toast('RoundHouse cannot open a file chooser here. Type the path in the box.'); exeIn.focus(); } }) }, 'Browse') : null, readBtn),
    h('details', { class: 'ae-more', open: !!w.args }, h('summary', {}, 'Is it a Python or Node script?'),
      h('div', { class: 'form-row' }, h('label', {}, 'Words before its options'), h('div', {}, argsIn, h('small', {}, 'For python.exe or node.exe: the script, such as serve.py, or -m and the module. They come first every time it runs.')))),
    h('small', { class: 'ae-note' }, 'RoundHouse only ever runs its help and version to read it, and shows you those commands first.'),
    w.view ? aeProgramView() : null);
  return box;
}
// the help commands, shown and confirmed once for this program; then read
async function aePlanRead(body, way) {
  const w = AE.w2;
  const plan = body.session ? body : await api('addengine/program/plan', 'POST', body);
  const ok = await ask({ title: `Run ${plan.name}'s help?`, text: `RoundHouse runs these to read its settings, at most, and nothing else. ${plan.limits}`, wide: true, action: 'Run them',
    detail: h('ul', { class: 'ae-cmds' }, plan.runs.map(r => h('li', {}, h('code', {}, r.command), r.when !== 'always' ? h('small', {}, ` ${r.when}`) : null))) });
  if (!ok) return;
  w.session = plan.session; w.exe = plan.exe; w.answers = {}; w.job = null; w.way = way || 'program';
  w.view = await api('addengine/program/read', 'POST', { session: plan.session, confirm: true });
  w.name = w.view.name; w.tagline = w.view.tagline || '';
  if (AE.way !== 'program' && way !== 'github') AE.way = 'program';
  aePaint();
}
async function aeAnswer(id, value) {
  const w = AE.w2; w.answers = { ...w.answers }; if (value == null || value === '') delete w.answers[id]; else w.answers[id] = value;
  w.view = await api('addengine/program/answer', 'POST', { session: w.session, answers: w.answers }); aePaint();
}
function aeQuestion(q) {
  const w = AE.w2; const cur = w.answers[q.id]; const prop = (w.proposals || {})[q.id] || [];
  const list = [...q.choices]; for (const p of prop) if (!list.some(c => c.value === p)) list.push({ value: p, label: p === '{positional}' ? 'On its own, with no setting name' : p, desc: '' });
  const other = h('input', { class: 'field mono', placeholder: q.id === 'formats' ? 'gguf, safetensors' : '--setting', spellcheck: false, 'aria-label': `${q.text} Another`, value: cur && !list.some(c => c.value === cur) ? (Array.isArray(cur) ? cur.join(', ') : cur) : '' });
  const helperBtn = AE.helper && AE.helper.on ? h('button', { class: 'btn quiet', onclick: ev => aeWork(ev.currentTarget, 'Asking…', () => aePropose(q.id)) }, AE.helper.ask ? `Ask ${AE.helper.ask.modelName}` : 'Ask a model on this computer') : null;
  const inputs = q.many
    ? list.map(c => h('label', { class: 'ae-choice' }, h('input', { type: 'checkbox', checked: Array.isArray(cur) && cur.includes(c.value), onchange: () => { const now = new Set(Array.isArray(cur) ? cur : []); if (now.has(c.value)) now.delete(c.value); else now.add(c.value); aeAnswer(q.id, [...now]).catch(e => toast(e.message, true)); } }), h('span', {}, c.label)))
    : list.map(c => h('label', { class: 'ae-choice' }, h('input', { type: 'radio', name: `ae-q-${q.id}`, value: c.value, checked: cur === c.value, onchange: () => aeAnswer(q.id, c.value).catch(e => toast(e.message, true)) }),
      h('span', { class: c.value.startsWith('-') ? 'mono' : '' }, c.label), prop.includes(c.value) ? h('span', { class: 'chip', title: 'Proposed by a model on this computer. Try it proves it or not.' }, 'proposed') : null, c.desc ? h('small', {}, c.desc) : null));
  return h('fieldset', { class: 'ae-q' }, h('legend', {}, q.text, q.required ? null : h('small', {}, ' (if it has one)')),
    h('div', { class: 'ae-choices' }, inputs),
    q.free ? h('div', { class: 'pathline ae-other' }, other, h('button', { class: 'btn', onclick: attempt(() => aeAnswer(q.id, q.many ? other.value.split(/[,\s]+/).filter(Boolean) : other.value.trim())) }, 'Use this')) : null,
    helperBtn);
}
async function aePropose(id, start) {
  const w = AE.w2;
  try {
    const r = await api('addengine/helper/propose', 'POST', { session: w.session, question: id, start: !!start });
    w.proposals = { ...(w.proposals || {}), [id]: r.candidates }; toast(r.say, !r.candidates.length); aePaint();
  } catch (e) {
    if (e.body && e.body.start && await ask({ title: `Start ${e.body.start.modelName} to ask it?`, text: `${e.message.replace(/ Press .*$/, '')} RoundHouse stops it again once it has answered.`, action: 'Start it and ask' })) return aePropose(id, true);
    if (e.body && e.body.download && AE.helper && AE.helper.download) return aeOfferDownload();
    throw e;
  }
}
async function aeOfferDownload() {
  const d = AE.helper.download;
  if (!await ask({ title: `Download ${d.name}?`, text: `There is no chat model on this computer to ask. ${d.name} (${d.size}, ${d.repo} on Hugging Face) is the smallest RoundHouse finds good enough to pick a setting out of a help text. It goes into your model folder; start it with ${d.engineName}, then ask again. You can always answer the question yourself instead.`, action: 'Download it', safe: true })) return;
  await api('hub/download', 'POST', { engine: d.engine, source: 'huggingface', repo: d.repo, label: d.name, files: [{ path: d.file, size: d.bytes }] });
  toast(`Downloading ${d.name}`);
}
function aeProgramView() {
  const w = AE.w2; const v = w.view;
  const models = S.lib.models.filter(m => v.formats.includes(m.format) && !m.service && m.category !== 'projector');
  if (!w.model || !models.some(m => m.id === w.model)) w.model = (models.find(m => m.category === 'chat') || models[0] || {}).id || '';
  const modelSel = h('select', { class: 'field', 'aria-label': 'Model to try it with', onchange: e => { w.model = e.target.value; } }, models.map(m => h('option', { value: m.id, selected: m.id === w.model }, `${m.name}${m.size ? ` (${gb(m.size)})` : ''}`)));
  const tryBtn = h('button', { class: 'btn', disabled: !v.command || !models.length, onclick: () => aeWork(tryBtn, 'Preparing…', () => aeTry()) }, 'Try it');
  const nameIn = h('input', { class: 'field', value: w.name || '', 'aria-label': 'Name', oninput: e => { w.name = e.target.value; } });
  const tagIn = h('input', { class: 'field', value: w.tagline || '', 'aria-label': 'Description', placeholder: 'One line about what it is good at', oninput: e => { w.tagline = e.target.value; } });
  const job = w.job; const running = job && !job.done;
  const addBtn = h('button', { class: 'btn primary big', disabled: !v.command || running, onclick: () => aeWork(addBtn, 'Adding…', async () => {
    if (!(v.tried && v.tried.ok) && !await ask({ title: 'Add it without a try that worked?', text: 'It is saved, and its card says "Not yet run by RoundHouse" until it starts a model. Try it first to be sure the command works.', action: 'Add it anyway', safe: true })) return;
    const s = await api('addengine/program/save', 'POST', { session: w.session, answers: w.answers, name: w.name, tagline: w.tagline });
    await aeDone(s, `${s.name} added${s.verified ? ', with the record of the try that worked' : ''}.`); AE.w2 = {}; AE.w3 = {}; }) }, 'Add engine');
  const STATE = { starting: 'Starting it…', loading: `Waiting for it to load ${job ? job.model : ''}…`, asking: 'Sending it one short request…', stopping: 'Stopping it…' };
  return h('div', {},
    h('div', { class: 'label' }, `What RoundHouse found${v.version ? ` · ${v.version}` : ''}`),
    h('div', { class: 'card rows ae-found' }, v.found.map(f => h('div', {}, h('div', { class: 'grow' }, h('div', {}, h('b', {}, `${f.what}: `), f.value || h('span', { class: 'ae-bad' }, 'not settled yet')), f.how ? h('small', {}, `Because ${f.how}`) : null)))),
    v.questions.length ? [h('div', { class: 'label' }, 'Your answers'), v.questions.map(aeQuestion)] : null,
    h('div', { class: 'label' }, 'Start command'),
    v.command ? h('pre', { class: 'ae-pre mono' }, v.command.join(' ')) : h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, 'Answer the questions above first.')),
    h('div', { class: 'label' }, 'Try it'),
    models.length ? h('div', { class: 'ae-row' }, modelSel, tryBtn) : h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, `There is no ${v.formats.map(f => f.toUpperCase()).join(' or ')} model in your library to try it with. Add one on the Models page, or change the model file types above.`)),
    job ? h('div', { class: `ae-job${job.state === 'worked' ? ' ok' : job.state === 'failed' ? ' bad' : ''}`, role: 'status' },
      running ? [h('span', {}, STATE[job.state] || 'Working…'), h('button', { class: 'btn quiet', onclick: attempt(async () => { w.job = await api(`addengine/job/${job.id}/cancel`, 'POST'); aePaint(); }) }, 'Cancel')]
        : job.result && job.result.ok ? h('span', {}, `It worked: ready after ${Math.max(1, Math.round(job.result.readyMs / 1000))} s, and it answered "${job.result.said}". RoundHouse stopped it again.`)
          : h('div', {}, h('span', {}, job.result ? job.result.why : 'It did not work.'), job.result && job.result.log ? h('pre', { class: 'ae-pre mono' }, job.result.log) : null)) : null,
    h('div', { class: 'label' }, 'On its card'),
    h('div', { class: 'form-row' }, h('label', {}, 'Name'), h('div', {}, nameIn)),
    h('div', { class: 'form-row' }, h('label', {}, 'Description'), h('div', {}, tagIn)),
    h('div', { class: 'ae-foot' }, h('small', { class: 'ae-note' }, v.tried && v.tried.ok ? 'Saved with the record of the try that worked.' : 'Try it first: the plug-in then records that it worked.'), addBtn));
}
async function aeTry() {
  const w = AE.w2;
  const shown = await api('addengine/program/try', 'POST', { session: w.session, answers: w.answers, model: w.model });
  if (!await ask({ title: `Start it once with ${shown.model}?`, text: 'RoundHouse runs this, as it runs any engine, waits until it answers, sends it one short request, and stops it.', wide: true, action: 'Start it',
    detail: aeLines([shown.command]) })) return;
  w.job = (await api('addengine/program/try', 'POST', { session: w.session, answers: w.answers, model: w.model, confirm: true })).job; aePaint();
  clearInterval(AE.poll);
  AE.poll = setInterval(async () => {
    try { w.job = await api(`addengine/job/${w.job.id}`); } catch { return; }
    if (w.job.done) { clearInterval(AE.poll); AE.poll = null; w.view = await api('addengine/program/answer', 'POST', { session: w.session, answers: w.answers }); }
    aePaint();
  }, 700);
}

// ---------- way 3: a project on GitHub ----------
function aeGithub() {
  const w = AE.w3; const box = h('div', { class: 'ae-panel' });
  if (AE.w2.way === 'github' && AE.w2.view) return put(box, h('div', { class: 'notice' }, h('div', { class: 'grow' }, h('b', {}, `Installed from ${w.read ? w.read.repo : 'GitHub'}`), 'Now RoundHouse works out how to start it, as for a program on this computer.')), aeProgramView()), box;
  const repoIn = h('input', { class: 'field mono', value: w.repo || '', placeholder: 'ggml-org/llama.cpp', spellcheck: false, 'aria-label': 'GitHub project', oninput: e => { w.repo = e.target.value; }, onkeydown: e => { if (e.key === 'Enter') readBtn.click(); } });
  const readBtn = h('button', { class: 'btn primary', onclick: () => aeWork(readBtn, 'Reading…', async () => { w.read = await api('addengine/github/read', 'POST', { repo: w.repo }); w.asset = w.read.picked; w.use = w.read.kind === 'release' ? 'release' : (w.read.offers || [])[0] || null; w.plan = null; w.job = null; aePaint(); }) }, 'Read the project');
  put(box, h('div', { class: 'label' }, 'The project'), h('div', { class: 'pathline' }, repoIn, readBtn),
    h('small', { class: 'ae-note' }, 'RoundHouse reads its releases and README from api.github.com, without a key. Nothing downloads until you press Install.'),
    w.read ? aeGithubRead() : null);
  return box;
}
function aeGithubRead() {
  const w = AE.w3; const r = w.read;
  const head = [h('div', { class: 'label' }, r.repo), r.description ? h('p', { class: 'ae-note' }, r.description) : null];
  if (r.kind !== 'release') {
    const offers = r.offers || [];
    return h('div', {}, head, h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, r.why),
      offers.includes('pip') ? h('div', {}, `Its README installs it with: `, h('code', {}, r.pip.line)) : null,
      offers.includes('docker') ? h('div', {}, 'Its README runs it in Docker as ', h('code', {}, r.docker.image), '.') : null,
      !offers.length ? h('div', {}, 'Build it yourself by its own instructions, then use "A program on this computer".') : null)),
    offers.length ? h('div', { class: 'ae-row' }, offers.map(o => h('button', { class: 'btn', onclick: ev => aeWork(ev.currentTarget, 'Reading…', async () => { w.use = o; w.plan = await api('addengine/github/plan', 'POST', { session: r.session, use: o }); aePaint(); }) }, o === 'pip' ? 'Show the Python install' : 'Show the Docker download'))) : null,
    w.plan ? aeGithubPlan() : null);
  }
  const cands = h('div', { class: 'ae-choices', role: 'radiogroup', 'aria-label': 'Download' }, r.candidates.map((c, i) => h('label', { class: 'ae-choice' },
    h('input', { type: 'radio', name: 'ae-asset', value: c.name, checked: w.asset === c.name, onchange: () => { w.asset = c.name; w.plan = null; aePaint(); } }),
    h('span', { class: 'mono' }, c.name), h('small', {}, `${c.says} · ${aeMb(c.size)}${i === 0 ? ' · picked for this computer' : ''}${c.why.length ? ` · ${c.why.join('; ')}` : ''}`))));
  const planBtn = h('button', { class: 'btn', onclick: () => aeWork(planBtn, 'Reading…', async () => { w.plan = await api('addengine/github/plan', 'POST', { session: r.session, use: 'release', asset: w.asset }); aePaint(); }) }, 'Show the install steps');
  return h('div', {}, head,
    h('p', { class: 'ae-note' }, `${r.release.pre ? 'Pre-release' : 'Release'} ${r.release.tag}, ${new Date(r.release.at).toLocaleDateString()}.${r.note ? ` ${r.note}` : ''}`),
    cands,
    (r.others || []).length ? h('details', { class: 'ae-more' }, h('summary', {}, `Not for this computer (${r.others.length})`), h('ul', { class: 'ae-cmds' }, r.others.map(o => h('li', {}, h('code', {}, o.name), h('small', {}, ` ${o.why}`))))) : null,
    h('div', { class: 'ae-row' }, planBtn), w.plan ? aeGithubPlan() : null);
}
function aeGithubPlan() {
  const w = AE.w3; const p = w.plan; const r = w.read; const j = w.job;
  const installBtn = h('button', { class: 'btn primary', disabled: !!(j && !j.job.endedAt), onclick: () => aeWork(installBtn, 'Starting…', async () => {
    if (!await ask({ title: `Install ${r.repo.split('/').pop()}?`, text: `RoundHouse runs these steps, into ${p.dir}, a folder of its own.`, wide: true, action: 'Install', detail: aeLines(p.steps.map(s => h('span', {}, s.say, h('br'), h('code', {}, s.command)))) })) return;
    await api('addengine/github/install', 'POST', { session: r.session, use: w.use, asset: w.asset, confirm: true }); aeWatchInstall(); }) }, 'Install');
  return h('div', {}, h('div', { class: 'label' }, 'Install steps'),
    h('ol', { class: 'ae-steps' }, p.steps.map(s => h('li', {}, h('div', {}, s.say), h('code', {}, s.command)))),
    (p.notes || []).map(n => h('small', { class: 'ae-note' }, n)), h('small', { class: 'ae-note' }, p.after),
    j ? aeInstallState() : h('div', { class: 'ae-row' }, installBtn));
}
function aeWatchInstall() {
  const w = AE.w3; clearInterval(AE.poll);
  const tick = async () => { try { w.job = await api(`addengine/github/install/${w.read.session}`); } catch { return; } if (w.job.job && w.job.job.endedAt) { clearInterval(AE.poll); AE.poll = null; } aePaint(); };
  tick(); AE.poll = setInterval(tick, 1200);
}
function aeInstallState() {
  const w = AE.w3; const s = w.job; const j = s.job || {};
  if (!j.endedAt) return h('div', { class: 'ae-job', role: 'status' }, h('span', {}, j.say || 'Installing…', j.bytesTotal ? ` ${aeMb(j.bytesDone)} of ${aeMb(j.bytesTotal)}` : '', j.message ? ` ${j.message}` : ''),
    h('button', { class: 'btn quiet', onclick: attempt(async () => { await api(`updates/jobs/${j.id}/cancel`, 'POST'); }) }, 'Cancel'));
  if (j.step !== 'done') return h('div', { class: 'ae-job bad', role: 'status' }, j.step === 'cancelled' ? 'Cancelled.' : `The install did not finish: ${j.error || 'no reason given'}`);
  if (s.use === 'docker') return h('div', { class: 'ae-job ok', role: 'status' }, 'The image is downloaded. RoundHouse cannot yet work out by itself how to start an engine in Docker.');
  return h('div', {}, h('div', { class: 'ae-job ok', role: 'status' }, `Installed into ${s.dir}. Which program runs the server?`),
    s.programs.length ? h('div', { class: 'card rows' }, s.programs.map((p, i) => h('div', {}, h('div', { class: 'grow' }, h('div', { class: 'mono' }, p.exe.split(/[\\/]/).slice(-2).join('/')), i === 0 ? h('small', {}, 'Most likely the server, by its name') : null),
      h('button', { class: `btn${i === 0 ? ' primary' : ''}`, onclick: ev => aeWork(ev.currentTarget, 'Reading…', async () => { const plan = await api('addengine/github/program', 'POST', { session: w.read.session, exe: p.exe }); AE.w2 = {}; await aePlanRead(plan, 'github'); }) }, 'Use this'))))
      : h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, 'No program was found in it. Look in the folder, then use "A program on this computer".')));
}

// ---------- the engine card of an engine added here ----------
HOOKS.engineCardEl.push((e, card) => {
  if (!aeAdded().includes(e.id)) return;
  const tag = card.querySelector('.tag'); if (tag) tag.after(h('span', { class: 'chip ae-yours', title: 'You added it with Add an engine. Its plug-in is in your own engines folder.' }, 'Added by you'));
  const acts = card.querySelector('.actions'); if (!acts) return;
  const old = [...acts.querySelectorAll('.btn.danger')].pop();
  const remove = h('button', { class: 'btn danger', onclick: attempt(async () => {
    const plan = await api('addengine/remove', 'POST', { engine: e.id });
    if (plan.running.length) return toast(`Stop ${plan.running.join(' and ')} first.`, true);
    let copy = false; const box = plan.copy ? h('label', { class: 'ae-choice' }, h('input', { type: 'checkbox', onchange: ev => { copy = ev.target.checked; } }), h('span', {}, `Also move the copy RoundHouse installed (${plan.copy}${plan.copySize ? `, ${aeMb(plan.copySize)}` : ''}) to the ${onLinux() ? 'bin' : 'Recycle Bin'}`)) : null;
    if (!await ask({ title: `Remove ${e.name}?`, text: plan.say, detail: box, action: 'Remove', danger: true })) return;
    await api('addengine/remove', 'POST', { engine: e.id, copy, confirm: true }); toast(`${e.name} removed`); await reloadEngines(); }) }, 'Remove');
  if (old) old.replaceWith(remove); else acts.append(remove);
  acts.insertBefore(h('button', { class: 'btn', title: 'A copy of its plug-in without this computer\'s paths, to send to the engine\'s project', onclick: attempt(() => aeShare(e)) }, 'Save a copy to share'), remove);
});
async function aeShare(e) {
  const r = await api('addengine/share', 'POST', { engine: e.id });
  const ok = await ask({ title: `Save a copy of ${e.name} to share`, text: 'This copy leaves out this computer\'s folders, your name and any address beyond 127.0.0.1. Choose the folder to save it in. Nothing is uploaded.', wide: true, action: 'Choose a folder', detail: h('pre', { class: 'ae-pre mono ae-share' }, r.text) });
  if (!ok) return;
  const folder = await choosePath('folder'); if (!folder) return;
  try { const w = await api('addengine/share', 'POST', { engine: e.id, folder }); toast(`Saved ${w.file}`); }
  catch (x) { if (x.status === 409 && await ask({ title: 'Replace the file?', text: x.message, action: 'Replace', danger: true })) { const w = await api('addengine/share', 'POST', { engine: e.id, folder, replace: true }); toast(`Saved ${w.file}`); } else if (x.status !== 409) throw x; }
}
// Settings: the helper on or off
HOOKS.settings.push(() => {
  const on = !(AE.helper && AE.helper.on === false);
  if (!AE.helper) api('addengine/helper').then(x => { AE.helper = x; if (S.view === 'settings') renderMain(); }, () => {});
  return [h('div', { class: 'section-title' }, 'Add an engine'),
    h('div', { class: 'card rows' }, h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Let a chat model on this computer propose answers'),
      h('small', { class: 'ae-wrap' }, `When RoundHouse cannot tell which of an engine's settings is the port or the model, a model already on this computer may propose one. It only proposes: you choose, and Try it shows the command first.${AE.helper && AE.helper.ask ? ` It would ask ${AE.helper.ask.modelName}.` : ''}`)),
      h('input', { type: 'checkbox', class: 'switch', checked: on, 'aria-label': 'Let a chat model on this computer propose answers', onchange: attempt(async () => { AE.helper = await api('addengine/helper/settings', 'POST', { on: !on }); toast(AE.helper.on ? 'The helper is on' : 'The helper is off'); renderMain(); }) })))];
});
window.SBAddEngine = { open: aeOpen };
