// Convert: make a GGUF from a Hugging Face model folder, or a smaller copy of a full-size GGUF, with llama.cpp's own
// tools. The sheet opens from a model's start sheet and from the Storage page (window.SBConvert.open).
const cvGb = n => (n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : gb(n));
const CV = { active: null, last: null, open: null };          // the job running now, the last one that ended, the open sheet's repaint
const cvConvertible = m => !!m && !!m.file && m.category !== 'media' && m.category !== 'projector'
  && ((m.format === 'safetensors' && (!m.quant || ['BF16', 'F16', 'F32', 'FP16', 'FP32'].includes(m.quant))) || (m.format === 'gguf' && ['F32', 'F16', 'BF16', 'Q8_0'].includes(m.quant)));

function cvProgress(job) {
  const step = job.steps[job.step];
  return h('div', { class: 'cv-job' },
    h('div', { class: 'cv-steps' }, job.steps.map((s, i) => h('div', { class: i < job.step || job.status === 'done' ? 'done' : i === job.step ? 'now' : '' },
      h('span', { class: 'cv-mark' }, i < job.step || job.status === 'done' ? icon('m5 12 5 5 9-10') : String(i + 1)), s.label))),
    h('div', { class: 'bar' }, h('i', { style: { width: `${job.pct}%` } })),
    h('div', { class: 'cv-line' }, h('b', {}, `${Math.floor(job.pct)}%`), h('span', {}, step ? step.label : ''), h('span', { 'data-since': job.startedAt, title: 'Time so far' }, clock(Date.now() - job.startedAt))),
    job.line ? h('div', { class: 'cv-last mono', title: job.line }, job.line) : null);
}

async function cvOpen(model) {
  const st = { plan: null, direct: null, smaller: null, keep: false, job: null, log: '', logFrom: 0, showLog: false, error: null, done: null };
  const bodyEl = h('div', {}), footNote = h('div', { class: 'grow' });
  const goBtn = h('button', { class: 'btn primary big', disabled: true, onclick: attempt(start) }, 'Convert');
  const cancelBtn = h('button', { class: 'btn', onclick: closeSheet }, 'Close');
  const logEl = h('pre', { class: 'log cv-log' });
  let timer = null, open = true;
  const isGguf = model.format === 'gguf';
  sheet({ title: `Convert ${model.name}`, sub: isGguf ? 'Make a smaller copy of this GGUF with llama.cpp\'s llama-quantize' : 'Make a GGUF that llama.cpp and the engines like it can run',
    body: bodyEl, foot: [footNote, cancelBtn, goBtn], onclose: () => { open = false; clearTimeout(timer); CV.open = null; } });
  CV.open = () => paint();

  const est = b => (b ? `about ${cvGb(b)}` : 'size not known');
  const pick = (list, id) => list.find(x => x.id === id);
  function need() {
    const p = st.plan; let n = 0;
    if (st.direct) n += (pick(p.direct, st.direct) || {}).bytes || 0;
    if (st.smaller) n += (pick(p.smaller, st.smaller) || {}).bytes || 0;
    return n;
  }
  const resultName = () => `${st.plan.base}-${st.smaller || st.direct}.gguf`;

  function setupCard(p) {
    const t = p.tools;
    return h('section', { class: 'cv-setup' },
      h('h3', {}, 'One thing to set up first'),
      h('p', {}, `The converter comes with llama.cpp's source code, not with the program you installed, and runs in Python. RoundHouse can fetch the one that matches your llama.cpp${t.build ? ` (build ${t.build.build})` : ''} and the Python packages it needs, into a folder of its own. Nothing else on this computer changes.`),
      h('div', { class: 'cv-facts' }, h('span', {}, 'Folder'), h('span', { class: 'mono', title: t.dir }, t.dir), h('span', {}, 'Python'), h('span', { class: 'mono', title: t.basePython || '' }, t.basePython || 'None found')),
      t.build && t.basePython ? h('button', { class: 'btn primary', onclick: attempt(setup) }, `Set up conversion tools (about ${t.setup.downloadMb} MB, one time)`)
        : h('div', { class: 'notice warn' }, t.build ? 'No Python 3.10 to 3.13 was found to set it up with.' : 'llama.cpp\'s version could not be read. Check llama.cpp on the Engines page.'));
  }
  async function setup() {
    const t = st.plan.tools;
    const ok = await ask({ title: 'Set up the conversion tools?', action: 'Set up',
      text: `RoundHouse downloads llama.cpp's converter (build ${t.build.build}) and the Python packages it uses, about ${t.setup.downloadMb} MB, into ${t.dir}. Once installed it takes about ${t.setup.diskMb} MB, and stays for every later conversion.` });
    if (!ok) return;
    const r = await api('convert/setup', 'POST', { confirm: true }); follow(r.job);
  }

  function choice(label, list, cur, set, none) {
    const name = `cv-${none === undefined ? 'direct' : 'smaller'}`;
    const line = (id, on, title, usual, text, size) => h('label', {}, h('input', { type: 'radio', name, checked: on, onchange: () => { set(id); const again = bodyEl.querySelector(`input[name="${name}"]:checked`); if (again) again.focus(); } }),
      h('b', {}, title), h('span', { class: 'cv-what' }, usual && !/^the usual choice/i.test(text) ? h('strong', {}, 'The usual choice. ') : null, text), h('span', { class: 'size' }, size));
    return h('div', { class: 'cv-list', role: 'radiogroup', 'aria-label': label }, none ? line(null, !cur, none[0], false, none[1], '') : null, list.map(x => line(x.id, cur === x.id, x.id, x.usual, x.text, est(x.bytes))));
  }

  function others(p) {
    if (!p.others || !p.others.length || isGguf) return null;
    return [h('div', { class: 'label' }, 'Other engines\' formats'),
      h('div', { class: 'rows cv-others' }, p.others.map(o => h('div', {},
        h('div', { class: 'grow' }, h('div', {}, h('b', {}, o.name)), h('small', { title: o.text }, o.text), !o.available && o.needs ? h('small', {}, `Needs ${o.needs}.`) : null),
        o.available ? h('button', { class: 'btn', onclick: attempt(async () => {
          if (!await ask({ title: `Convert to ${o.name}?`, text: `Makes ${o.types[0]} weights for ${o.name} beside your models, in ${p.outDir}.`, action: 'Convert' })) return;
          follow((await api('convert/start', 'POST', { model: model.id, engine: o.id, type: o.types[0] })).job); }) }, 'Convert') : null)))];
  }

  function paint() {
    if (!open) return;
    const p = st.plan;
    if (!p) { put(bodyEl, h('div', { class: 'empty cv-reading' }, 'Reading the model…')); return; }
    const job = st.job;
    if (job) {
      const mine = job.kind === 'setup' ? 'Setting up the conversion tools' : `Converting ${job.name}`;
      const doneModel = job.status === 'done' && job.kind === 'convert' ? S.lib.models.find(m => m.file && job.out && m.file.toLowerCase() === job.out.toLowerCase()) : null;
      put(bodyEl,
        job.status === 'running' ? h('div', { class: 'label' }, mine) : null,
        job.status === 'running' ? cvProgress(job) : null,
        job.status === 'done' && job.kind === 'convert' ? h('div', { class: 'notice' }, h('div', { class: 'grow' }, h('b', {}, `${job.outName} is ready`),
          `${job.bytes ? `${gb(job.bytes)}, ` : ''}saved in ${job.out.replace(/[\\/][^\\/]+$/, '')}.${job.kept ? ' The in-between file was kept too.' : ''} ${doneModel ? 'It is in your library now.' : 'Add that folder on the Settings page to see it in your library.'}`),
          doneModel ? h('button', { class: 'btn primary', onclick: () => openRun(doneModel) }, 'Start it') : null) : null,
        job.status === 'failed' ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, job.kind === 'setup' ? 'The tools could not be set up' : 'The conversion did not finish'), job.error, h('div', { class: 'cv-small' }, 'Nothing half-made was left behind. The log has the details.'))) : null,
        job.status === 'cancelled' ? h('div', { class: 'notice' }, h('div', { class: 'grow' }, h('b', {}, 'Cancelled'), 'What it had made so far was removed.')) : null,
        h('button', { class: 'btn quiet cv-showlog', onclick: () => { st.showLog = !st.showLog; paint(); } }, st.showLog ? 'Hide log' : 'Show log'),
        st.showLog ? logEl : null);
      if (st.showLog) logEl.scrollTop = logEl.scrollHeight;
      footNote.textContent = job.status === 'running' ? 'It carries on if you close this.' : '';
      if (job.status === 'running') { goBtn.hidden = false; goBtn.className = 'btn danger big'; goBtn.disabled = false; goBtn.textContent = 'Stop converting'; }
      else if (job.kind === 'setup' && job.status === 'done') { st.job = null; return paint(); }
      else { goBtn.className = 'btn primary big'; goBtn.textContent = 'Convert another way'; goBtn.disabled = false; }
      cancelBtn.textContent = 'Close';
      return;
    }
    goBtn.className = 'btn primary big'; goBtn.textContent = 'Convert';
    const ready = isGguf || p.tools.ready;
    const free = p.free, n = need();
    const tight = free != null && n && free < n * 1.05;
    put(bodyEl,
      p.problem ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'This model cannot be converted here'), p.problem)) : null,
      !p.problem && !ready ? setupCard(p) : null,
      !p.problem && ready ? [
        isGguf ? null : [h('div', { class: 'label' }, 'Make a GGUF in'), choice('Make a GGUF in', p.direct, st.direct, v => { st.direct = v; paint(); })],
        h('div', { class: 'label' }, isGguf ? `Make a smaller copy of this ${p.model.quant} file` : 'Then make it smaller'),
        choice('How small', p.smaller, st.smaller, v => { st.smaller = v; paint(); }, isGguf ? null : ['No, keep it as it is', `Only the ${st.direct || 'GGUF'} file is made.`]),
        !p.tools.quantize && st.smaller ? h('div', { class: 'notice warn cv-gap' }, 'llama-quantize was not found beside llama.cpp, so a smaller copy cannot be made.') : null,
        st.smaller && !isGguf ? h('label', { class: 'cv-keep' }, h('input', { type: 'checkbox', class: 'switch', checked: st.keep, onchange: e => { st.keep = e.target.checked; paint(); } }), `Also keep the ${st.direct} file (${est((pick(p.direct, st.direct) || {}).bytes)})`) : null,
        st.smaller && (st.direct === 'Q8_0' || (isGguf && p.model.quant === 'Q8_0')) ? h('p', { class: 'cv-small' }, isGguf ? 'Making it from Q8_0 loses a little more quality than from a BF16 or F16 file of the same model.' : `Making it from Q8_0 loses a little more quality than from BF16. Choose BF16 above for the best ${st.smaller}.`) : null,
        h('div', { class: 'label' }, 'Result'),
        h('dl', { class: 'facts-row cv-result' },
          h('div', {}, h('dt', {}, 'File'), h('dd', {}, resultName())),
          h('div', {}, h('dt', {}, 'Size'), h('dd', {}, est((st.smaller ? pick(p.smaller, st.smaller) : pick(p.direct, st.direct) || {}).bytes))),
          h('div', {}, h('dt', {}, 'Free space it needs while it works'), h('dd', { class: tight ? 'warn' : '' }, est(n))),
          h('div', {}, h('dt', {}, 'Free on that disk'), h('dd', { class: tight ? 'warn' : '' }, free != null ? `${cvGb(free)}${tight ? ', not enough' : ''}` : 'Not known')),
          h('div', {}, h('dt', {}, 'Saved in'), h('dd', { title: p.outDir }, p.outDir))),
      ] : null,
      others(p));
    footNote.textContent = ready && !p.problem ? 'It runs in the background. You can close this and keep working.' : '';
    goBtn.hidden = !!p.problem || !ready; goBtn.disabled = tight || (isGguf && !st.smaller) || (!!st.smaller && !p.tools.quantize);
    cancelBtn.textContent = 'Cancel';
  }

  async function start() {
    if (st.job && st.job.status === 'running') {
      if (!await ask({ title: 'Stop converting?', text: 'What it has made so far is removed. The original model is not touched.', action: 'Stop converting', danger: true, safe: true })) return;
      await api(`convert/jobs/${st.job.id}/cancel`, 'POST'); return tick();
    }
    if (st.job) { st.job = null; st.log = ''; st.logFrom = 0; put(logEl, ); return paint(); }
    const r = await api('convert/start', 'POST', { model: model.id, direct: st.direct, smaller: st.smaller, keep: st.keep });
    follow(r.job);
  }
  function follow(job) { st.job = job; st.logFrom = 0; put(logEl, ); CV.active = job; paint(); clearTimeout(timer); timer = setTimeout(tick, 600); }
  async function tick() {
    if (!open || !st.job) return;
    try {
      const r = await api(`convert/jobs/${st.job.id}/log?from=${st.logFrom}`);
      if (r.text) { const stick = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 60; logEl.append(r.text.replace(/\r(?!\n)/g, '\n')); st.logFrom = r.next; if (stick) logEl.scrollTop = logEl.scrollHeight; }
      const was = st.job.status; st.job = r.job;
      if (was === 'running' && r.job.status !== 'running') {
        if (r.job.kind === 'convert' && r.job.status === 'done') S.lib = await api('library');
        if (r.job.kind === 'setup' && r.job.status === 'done') { toast('The conversion tools are ready'); st.plan = await api(`convert/plan?model=${encodeURIComponent(model.id)}`); }
      }
      paint();
      if (st.job && st.job.status === 'running') timer = setTimeout(tick, 1000);
    } catch (e) { put(bodyEl, h('div', { class: 'notice warn' }, e.message)); }
  }

  paint();
  try {
    st.plan = await api(`convert/plan?model=${encodeURIComponent(model.id)}`);
    st.direct = st.plan.direct.length ? 'Q8_0' : null;
    if (isGguf) st.smaller = 'Q4_K_M';
    const running = (S.status.features && S.status.features.convert && S.status.features.convert.active) || null;
    if (st.plan.job) follow(st.plan.job);
    else if (running && running.kind === 'setup' && !st.plan.tools.ready) follow(running);
    else paint();
  } catch (e) { put(bodyEl, h('div', { class: 'notice warn' }, e.message)); }
}
window.SBConvert = { open: cvOpen, convertible: cvConvertible };

// In a model's start sheet: an offer to convert it, for models llama.cpp's tools can convert
HOOKS.modelSheet.push(({ model }) => {
  if (!cvConvertible(model)) return null;
  const gguf = model.format === 'gguf';
  return h('div', { class: 'cv-offer' }, h('div', { class: 'grow' }, h('b', {}, gguf ? 'Make a smaller copy' : 'Make a GGUF of this model'),
    h('small', {}, gguf ? `A ${model.quant} file is large. A Q4_K_M copy is about a third of the size and runs faster.` : 'GGUF files run on llama.cpp, KoboldCpp and Ollama, and can be made smaller to fit your graphics card.')),
  h('button', { class: 'btn', onclick: () => cvOpen(model) }, 'Convert…'));
});
// On the Models page while a conversion runs
HOOKS.modelsHead.push(() => {
  const j = CV.active; if (!j || j.status !== 'running') return null;
  const model = S.lib.models.find(m => m.id === j.model);
  return h('div', { class: 'notice cv-strip' }, h('div', { class: 'grow' }, h('b', {}, j.kind === 'setup' ? 'Setting up the conversion tools' : `Converting ${j.name}`),
    h('div', { class: 'bar' }, h('i', { style: { width: `${j.pct}%` } })), h('small', {}, `${Math.floor(j.pct)}%, ${(j.steps[j.step] || {}).label || ''}`)),
  model ? h('button', { class: 'btn', onclick: () => cvOpen(model) }, 'Show') : null);
});
HOOKS.poll.push(st => {
  const f = st.features && st.features.convert; if (!f) return;
  const was = CV.active;
  CV.active = f.active; CV.last = f.last;
  if (was && (!f.active || f.active.id !== was.id) && f.last && f.last.id === was.id && !CV.open) {
    if (f.last.status === 'done' && f.last.kind === 'convert') { toast(`${f.last.outName} is ready in your library`); api('library').then(l => { S.lib = l; if ((S.view === 'models' || S.view === 'disk') && !sheetClose) renderMain(); }).catch(() => {}); }
    else if (f.last.status === 'failed') toast(f.last.kind === 'setup' ? 'The conversion tools could not be set up' : `${f.last.name} was not converted: ${f.last.error}`, true);
  }
  const strip = document.querySelector('.cv-strip');
  if (S.view === 'models' && !sheetClose && (!!strip !== !!(f.active && f.active.status === 'running') || (strip && f.active))) {
    if (strip && f.active) { const bar = strip.querySelector('.bar i'); if (bar) bar.style.width = `${f.active.pct}%`; const s = strip.querySelector('small'); if (s) s.textContent = `${Math.floor(f.active.pct)}%, ${(f.active.steps[f.active.step] || {}).label || ''}`; }
    else renderMain();
  }
});
