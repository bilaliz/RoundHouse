// Tests: score models on standard kinds of tests, graded by program (lib/features/evals.js). Choose models and test
// suites, start, and read a table of each suite's pass rate per model, with the range the true rate probably lies in.
// Every answer can be opened to see what was asked, what was expected, what came back and why it failed.
I.tests = 'M9 3h6|M10 3v5L5 18a2 2 0 0 0 1.8 3h10.4A2 2 0 0 0 19 18l-5-10V3|M8.5 14h7';
NAV.push(['tests', 'Tests']);
(() => {
  const T = { meta: null, runs: null, open: null, run: null, preset: 'quick', pick: {}, models: {}, engines: {}, opts: { seed: '', maxTokens: 2048, parallel: 1, temperature: 0, runCode: false }, timer: null };
  const pct = x => (x == null ? '–' : `${Math.round(x * 100)}%`);
  const when = t => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const load = async () => { const [m, r] = await Promise.all([T.meta ? T.meta : api('evals/suites'), api('evals/runs')]); T.meta = m; T.runs = r.runs; T.running = r.running; };
  const refresh = () => { if (S.view === 'tests' && !sheetClose) renderMain(); };
  const applyPreset = id => { const p = T.meta.presets.find(x => x.id === id); T.preset = id; if (p) T.pick = { ...p.suites }; };
  const tone = r => (r == null ? '' : r >= 0.8 ? 'good' : r >= 0.5 ? 'mid' : 'low');

  // keep a run in progress up to date while the page is open
  function watch() {
    clearInterval(T.timer);
    T.timer = setInterval(async () => {
      if (S.view !== 'tests') return clearInterval(T.timer);
      try {
        const r = await api('evals/runs'); T.runs = r.runs; T.running = r.running;
        if (T.open) { const x = await api(`evals/runs/${T.open}`); T.run = x.run; T.runMeta = x.meta; }
        refresh();
        if (!T.running) clearInterval(T.timer);
      } catch { /* try again */ }
    }, 2500);
  }

  // ---------- one run ----------
  function cell(m, sid, meta) {
    const s = m.scores && m.scores[sid];
    if (!s) { const rs = (m.results || {})[sid]; return h('td', { class: 'ev-cell empty' }, rs && rs.some(x => x && x.skipped) ? 'Not run' : m.state === 'testing' || m.state === 'starting' || m.state === 'waiting' ? '…' : '–'); }
    if (meta && meta.speed) return h('td', { class: 'ev-cell', onclick: () => items(m, sid, meta) },
      h('div', { class: 'ev-speed' }, s.pp ? `${Math.round(s.pp)} in` : '–', h('small', {}, 'tokens/s reading')), h('div', { class: 'ev-speed' }, s.tg ? `${s.tg} out` : '–', h('small', {}, 'tokens/s writing')));
    return h('td', { class: `ev-cell ${tone(s.rate)}`, title: `${s.passed} of ${s.n} passed. The true rate is probably between ${pct(s.lo)} and ${pct(s.hi)}.${s.flexible ? ` ${s.flexible} answers were read loosely (no "Answer:" line).` : ''}${s.errors ? ` ${s.errors} requests failed.` : ''} Click to see every answer.`, onclick: () => items(m, sid, meta) },
      h('div', { class: 'ev-pct' }, pct(s.rate)),
      h('div', { class: 'ev-ci' }, h('i', { style: { left: `${s.lo * 100}%`, width: `${Math.max(1, (s.hi - s.lo) * 100)}%` } }), h('b', { style: { left: `${s.rate * 100}%` } })),
      h('div', { class: 'ev-n' }, `${s.passed}/${s.n}`));
  }

  function items(m, sid, meta) {
    const rs = (m.results || {})[sid] || []; const defs = new Map(((T.run.suites.find(s => s.id === sid) || {}).items || []).map(x => [x.id, x]));
    let only = 'failed';
    const list = h('div', { class: 'ev-items' });
    const paint = () => put(list, rs.filter(x => x && (only === 'all' || !x.pass)).map(x => {
      const d = defs.get(x.id) || {};
      const exp = d.expect == null ? null : typeof d.expect === 'object' ? JSON.stringify(d.expect) : String(d.expect);
      return h('details', { class: `ev-item ${x.pass ? 'pass' : 'fail'}` },
        h('summary', {}, h('span', { class: 'ev-mark' }, x.pass ? '✓' : '✗'), h('span', { class: 'ev-sum' }, h('span', { class: 'ev-q' }, x.tag ? h('span', { class: 'chip' }, x.tag) : null, ' ', (d.prompt || x.id).replace(/\s+/g, ' ').slice(0, 160)),
          (x.error || x.why) ? h('small', {}, x.error ? `Request failed: ${x.error}` : x.why) : null)),
        d.system ? [h('div', { class: 'label' }, 'System prompt'), h('pre', { class: 'ev-pre' }, d.system)] : null,
        h('div', { class: 'label' }, 'Question'), h('pre', { class: 'ev-pre' }, d.prompt || ''),
        exp ? [h('div', { class: 'label' }, 'Expected'), h('pre', { class: 'ev-pre' }, exp)] : null,
        x.toolCalls ? [h('div', { class: 'label' }, 'Tool calls'), h('pre', { class: 'ev-pre' }, x.toolCalls.map(c => `${c.name}(${JSON.stringify(c.args)})`).join('\n'))] : null,
        h('div', { class: 'label' }, x.error ? 'Error' : 'Answer'), h('pre', { class: 'ev-pre' }, x.error || x.answer || '(empty)'),
        x.thinking ? h('details', { class: 'ev-think' }, h('summary', {}, 'Thinking'), h('pre', { class: 'ev-pre' }, x.thinking)) : null,
        h('div', { class: 'ev-facts' }, [x.ms != null && `${(x.ms / 1000).toFixed(1)} s`, x.tokens && `${x.tokens} tokens`, x.tps && `${x.tps} tokens/s`, x.how === 'flexible' && 'answer read loosely', x.finish === 'length' && 'hit the length limit'].filter(Boolean).join(' · ')));
    }), rs.some(x => x && (only === 'all' || !x.pass)) ? null : h('div', { class: 'empty' }, only === 'all' ? 'No answers yet.' : 'Every answer passed.'));
    const seg = h('div', { class: 'seg' }, [['failed', 'Failed'], ['all', 'All']].map(([v, t]) => h('button', { class: only === v ? 'on' : '', onclick: e => { only = v; [...seg.children].forEach(b => b.classList.toggle('on', b === e.currentTarget)); paint(); } }, t)));
    paint();
    const s = m.scores && m.scores[sid];
    sheet({ title: `${(meta && meta.name) || sid}: ${m.modelName}`, sub: s ? `${s.passed} of ${s.n} passed (${pct(s.rate)}, probably ${pct(s.lo)} to ${pct(s.hi)})${meta && meta.follows ? ` · follows ${meta.follows}` : ''}` : '', wide: true,
      body: [meta && meta.what ? h('p', { class: 'ev-what' }, meta.what) : null, seg, list] });
  }

  function runView() {
    const run = T.run; if (!run) return h('div', { class: 'page' }, head('Tests'), h('div', { class: 'empty' }, 'Loading…'));
    const meta = T.runMeta || {};
    const groups = []; for (const s of run.suites) { const g = (meta[s.id] || {}).group || 'Other'; let x = groups.find(y => y.g === g); if (!x) groups.push(x = { g, list: [] }); x.list.push(s); }
    const going = run.state === 'running';
    const table = h('table', { class: 'ev-table' },
      h('thead', {}, h('tr', {}, h('th', {}, ''), run.models.map(m => h('th', {}, h('div', { class: 'ev-model' }, m.modelName), h('small', {}, [m.engineName, m.state === 'done' ? null : m.state === 'testing' ? `testing, ${m.done} of ${run.total}` : m.state].filter(Boolean).join(' · ')),
        m.error ? h('small', { class: 'ev-err', title: m.error }, m.error.slice(0, 80)) : null)))),
      h('tbody', {},
        h('tr', { class: 'ev-overall' }, h('th', {}, 'Overall', h('small', {}, 'average of the suites below')), run.models.map(m => h('td', { class: `ev-cell big ${tone(m.overall)}` }, h('div', { class: 'ev-pct' }, pct(m.overall)), m.tps ? h('div', { class: 'ev-n' }, `${m.tps} tokens/s`) : null))),
        groups.map(g => [h('tr', { class: 'ev-group' }, h('th', { colspan: run.models.length + 1 }, g.g)),
          g.list.map(s => { const x = meta[s.id] || {}; return h('tr', {}, h('th', {}, h('div', {}, x.name || s.id), h('small', {}, [x.follows && `like ${x.follows}`, `${s.n} items`].filter(Boolean).join(' · '))), run.models.map(m => cell(m, s.id, x))); })])));
    const acts = [
      going ? h('button', { class: 'btn danger', onclick: attempt(async () => { await api(`evals/runs/${run.id}/cancel`, 'POST'); toast('Cancelling…'); }) }, 'Cancel run') : null,
      h('a', { class: 'btn', href: `/api/evals/runs/${run.id}/export?format=csv`, onclick: e => { e.preventDefault(); download(run, 'csv'); } }, 'Export CSV'),
      h('a', { class: 'btn', href: '#', onclick: e => { e.preventDefault(); download(run, 'json'); } }, 'Export JSON'),
      !going ? h('button', { class: 'btn quiet', onclick: attempt(async () => { if (!await ask({ title: 'Delete this test run?', text: 'Its scores and answers are deleted for good.', action: 'Delete', danger: true })) return; await api(`evals/runs/${run.id}`, 'DELETE'); T.open = null; T.run = null; await load(); renderMain(); }) }, 'Delete') : null];
    return h('div', { class: 'page ev' },
      h('button', { class: 'linkish ev-back', onclick: () => { T.open = null; T.run = null; renderMain(); } }, '← All test runs'),
      head(run.name || `Test run, ${when(run.at)}`, `${run.total} questions per model · seed ${run.seed} · temperature ${run.temperature} · up to ${run.maxTokens} tokens per answer${run.parallel > 1 ? ` · ${run.parallel} at a time` : ''}`, ...acts),
      going ? h('div', { class: 'notice' }, h('div', { class: 'grow' }, h('b', {}, 'Running'), 'Models are tested one after another. You can leave this page; the run carries on.')) : null,
      h('div', { class: 'card ev-wrap' }, table),
      h('p', { class: 'ev-foot' }, 'Each cell is the share of answers graded right. The bar shows where the true rate probably lies (95% Wilson range): with few items it is wide, so small differences between models may mean nothing. Click a cell to read every answer.'));
  }

  async function download(run, f) {
    const r = await fetch(`/api/evals/runs/${run.id}/export?format=${f}`, { headers: session ? { 'X-Switchboard-Session': session } : {} });
    if (!r.ok) return toast('The export did not work', true);
    const a = h('a', { href: URL.createObjectURL(await r.blob()), download: `switchboard-tests-${run.id}.${f}` }); document.body.append(a); a.click(); a.remove();
  }

  // ---------- starting a run ----------
  function newRun() {
    const M = T.meta; const runnable = S.lib.models.filter(m => !/^(projector|media|embedding|speech)$/.test(m.category) && pickEngine(m));
    const groups = []; for (const s of M.suites) { let g = groups.find(x => x.g === s.group); if (!g) groups.push(g = { g, list: [] }); g.list.push(s); }
    const countEl = h('b', {});
    const startBtn = h('button', { class: 'btn primary big', onclick: attempt(start) }, 'Start tests');
    const sync = () => {
      const q = Object.values(T.pick).reduce((a, n) => a + (+n || 0), 0); const nm = Object.values(T.models).filter(Boolean).length;
      countEl.textContent = `${q} question${q === 1 ? '' : 's'} × ${nm} model${nm === 1 ? '' : 's'}`; startBtn.disabled = !q || !nm || !!T.running;
    };
    const suiteRow = s => {
      const on = s.id in T.pick;
      const n = h('input', { class: 'field ev-n-in', type: 'number', min: 1, max: s.max, value: T.pick[s.id] || s.n, 'aria-label': `How many ${s.name} items`, disabled: !on, oninput: e => { T.pick[s.id] = Math.max(1, Math.min(s.max, +e.target.value || 1)); T.preset = 'custom'; sync(); } });
      return h('label', { class: `ev-suite${on ? ' on' : ''}` },
        h('input', { type: 'checkbox', checked: on, onchange: e => { if (e.target.checked) T.pick[s.id] = +n.value || s.n; else delete T.pick[s.id]; n.disabled = !e.target.checked; e.target.closest('.ev-suite').classList.toggle('on', e.target.checked); T.preset = 'custom'; syncSeg(); sync(); } }),
        h('div', { class: 'grow' }, h('div', { class: 'ev-sname' }, s.name, h('span', { class: 'ev-follows' }, `like ${s.follows}`), s.gen ? h('span', { class: 'chip', title: 'New questions from every seed: no model can have trained on them' }, 'fresh') : null),
          h('small', {}, s.what)), h('div', { class: 'ev-count' }, n, h('small', {}, s.gen ? 'items' : `of ${s.max}`)));
    };
    const dsRow = d => {
      const id = `ds:${d.id}`; const on = id in T.pick; const have = d.have; const job = d.job && !d.job.finished ? d.job : null;
      const right = job ? h('small', {}, `Downloading ${d.job.done} of ${d.job.total}…`)
        : have ? h('div', { class: 'ev-count' }, h('input', { class: 'field ev-n-in', type: 'number', min: 1, max: have.rows, value: T.pick[id] || Math.min(100, have.rows), disabled: !on, 'aria-label': `How many ${d.name} items`, oninput: e => { T.pick[id] = Math.max(1, Math.min(have.rows, +e.target.value || 1)); sync(); } }), h('small', {}, `of ${have.rows}`))
        : h('button', { class: 'btn', title: `Downloads ${d.size} questions from Hugging Face (${d.dataset})`, onclick: attempt(async e => { e.preventDefault(); await api(`evals/datasets/${d.id}/download`, 'POST', {}); T.meta = null; await load(); watchDs(); renderMain(); }) }, 'Download');
      return h('label', { class: `ev-suite${on ? ' on' : ''}` },
        h('input', { type: 'checkbox', checked: on, disabled: !have, onchange: e => { if (e.target.checked) T.pick[id] = Math.min(100, have.rows); else delete T.pick[id]; T.preset = 'custom'; renderMain(); } }),
        h('div', { class: 'grow' }, h('div', { class: 'ev-sname' }, d.name, h('span', { class: 'ev-follows' }, d.dataset)), h('small', {}, `${d.what}. ${d.size.toLocaleString()} questions, ${d.license}.`),
          d.job && d.job.error ? h('small', { class: 'ev-err' }, d.job.error) : null), right);
    };
    const seg = h('div', { class: 'seg' });
    const syncSeg = () => put(seg, [...M.presets.map(p => [p.id, p.name]), ['custom', 'Custom']].map(([id, t]) => h('button', { class: T.preset === id ? 'on' : '', title: (M.presets.find(p => p.id === id) || {}).what || 'Choose the suites yourself',
      onclick: () => { if (id !== 'custom') applyPreset(id); else T.preset = 'custom'; renderMain(); } }, t)));
    syncSeg();
    const o = T.opts;
    const num = (label, key, attrs, hint) => h('label', { class: 'ev-opt' }, h('span', {}, label), h('input', { class: 'field', type: 'number', value: o[key], ...attrs, oninput: e => { o[key] = e.target.value; } }), hint ? h('small', {}, hint) : null);
    async function start() {
      const models = Object.entries(T.models).filter(([, v]) => v).map(([id]) => ({ model: id, engine: T.engines[id] || undefined }));
      const suites = Object.entries(T.pick).map(([id, n]) => ({ id, n }));
      if (o.runCode === false && suites.some(s => s.id === 'code-write') && !await ask({ title: 'Writing code will not be graded', text: 'Running the code models write is off, so the "Writing code" suite is skipped. Turn it on under Options to grade it.', action: 'Start anyway' })) return;
      const { run } = await api('evals/runs', 'POST', { models, suites, seed: o.seed === '' ? undefined : +o.seed, maxTokens: +o.maxTokens, parallel: +o.parallel, temperature: +o.temperature, runCode: !!o.runCode });
      T.open = run.id; const x = await api(`evals/runs/${run.id}`); T.run = x.run; T.runMeta = x.meta; T.running = run.id; watch(); renderMain();
    }
    sync();
    return h('div', { class: 'card ev-new' },
      h('h2', {}, 'New test run'),
      h('div', { class: 'label' }, 'Models'),
      runnable.length ? h('div', { class: 'ev-models' }, runnable.map(m => { const engs = enginesFor(m).filter(e => e.found); const pick = pickEngine(m);
        return h('label', { class: `ev-mrow${T.models[m.id] ? ' on' : ''}` }, h('input', { type: 'checkbox', checked: !!T.models[m.id], onchange: e => { T.models[m.id] = e.target.checked; e.target.closest('.ev-mrow').classList.toggle('on', e.target.checked); sync(); } }),
          h('span', { class: 'grow' }, m.name, h('small', {}, `${gb(m.size)}${m.quant ? ` · ${m.quant}` : ''}`)),
          engs.length > 1 ? h('select', { class: 'field', 'aria-label': `Engine for ${m.name}`, onchange: e => { T.engines[m.id] = e.target.value; } }, h('option', { value: '' }, `Usual engine (${pick.engine.name})`), engs.map(e => h('option', { value: e.id, selected: T.engines[m.id] === e.id }, e.name))) : h('small', {}, pick.engine.name)); }))
        : h('div', { class: 'notice' }, 'No chat model can run here yet. Add one on the Models page.'),
      h('div', { class: 'label ev-tests-label' }, h('span', { class: 'grow' }, 'Tests'), seg),
      groups.map(g => [h('div', { class: 'ev-group-name' }, g.g), g.list.map(suiteRow)]),
      h('div', { class: 'ev-group-name' }, 'Public test sets'),
      h('p', { class: 'ev-note' }, 'The original public questions, downloaded from Hugging Face when you ask. Models are often trained on these, so a high score here proves less than on the fresh generated tests above.'),
      M.datasets.map(dsRow),
      h('details', { class: 'ev-opts' }, h('summary', {}, 'Options'),
        h('div', { class: 'ev-opt-grid' },
          num('Seed', 'seed', { placeholder: 'New each run', min: 0 }, 'Use the same seed to give another model the very same questions.'),
          num('Answer length (tokens)', 'maxTokens', { min: 64, max: 32768, step: 256 }, 'Thinking models need 4,000 or more.'),
          num('Questions at a time', 'parallel', { min: 1, max: 8 }, 'More is faster when the engine has several slots.'),
          num('Temperature', 'temperature', { min: 0, max: 2, step: 0.1 }, '0 gives the same answer every time.')),
        h('label', { class: 'ev-code' }, h('input', { type: 'checkbox', class: 'switch', checked: !!o.runCode, onchange: e => { o.runCode = e.target.checked; } }),
          h('span', {}, h('b', {}, 'Run the code models write'), h('small', {}, 'Needed to grade "Writing code". Each answer runs alone in a locked-down Node process that cannot read or write files or start programs, and is stopped after 10 seconds.')))),
      h('div', { class: 'ev-go' }, h('span', { class: 'grow' }, countEl, T.running ? h('small', {}, ' · a run is going; wait for it to finish') : null), startBtn));
  }

  let dsTimer = null;
  function watchDs() { clearInterval(dsTimer); dsTimer = setInterval(async () => { try { T.meta = await api('evals/suites'); if (!T.meta.datasets.some(d => d.job && !d.job.finished)) clearInterval(dsTimer); refresh(); } catch { clearInterval(dsTimer); } }, 1500); }

  VIEWS.tests = () => {
    if (!T.meta || !T.runs) { load().then(() => { if (!Object.keys(T.pick).length) applyPreset('quick'); if (T.running) watch(); refresh(); }).catch(e => toast(e.message, true)); return h('div', { class: 'page' }, head('Tests'), h('div', { class: 'empty' }, 'Loading…')); }
    if (T.open) { if (!T.run || T.run.id !== T.open) api(`evals/runs/${T.open}`).then(x => { T.run = x.run; T.runMeta = x.meta; refresh(); }).catch(e => { toast(e.message, true); T.open = null; refresh(); }); return runView(); }
    return h('div', { class: 'page ev' },
      head('Tests', 'Score your models on the kinds of tests model makers and leaderboards use: maths, reasoning, knowledge, instructions, tool calls, code, long context, other languages and honesty. A program grades every answer, so the score is the same whoever runs it.'),
      T.runs.length ? [h('div', { class: 'section-title' }, 'Test runs'), h('div', { class: 'card list' }, T.runs.map(r => h('button', { class: 'ev-run', onclick: () => { T.open = r.id; T.run = null; if (r.state === 'running') watch(); renderMain(); } },
        h('span', { class: `dot ${r.state === 'running' ? 'starting' : r.state === 'done' ? 'ready' : 'failed'}` }),
        h('span', { class: 'grow' }, h('b', {}, r.name || when(r.at)), h('small', {}, `${r.total} questions · ${r.suites.length} suites · seed ${r.seed}${r.state === 'running' ? ' · running' : r.state === 'cancelled' ? ' · cancelled' : ''}`)),
        h('span', { class: 'ev-run-models' }, r.models.map(m => h('span', { class: `ev-chip ${tone(m.overall)}` }, `${m.modelName} ${pct(m.overall)}`))))))] : null,
      newRun());
  };
})();
