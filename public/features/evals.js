// Tests: score models on standard kinds of tests, graded by program (lib/features/evals.js). Choose models and test
// suites, start, and read a table of each suite's pass rate per model, with the range the true rate probably lies in.
// Every answer can be opened to see what was asked, what was expected, what came back and why it failed, and every
// test can be opened (before or after a run) to see exactly what it is: where its questions come from, what the model
// is sent, how an answer is graded, real examples and how far to trust its score.
I.tests = 'M9 3h6|M10 3v5L5 18a2 2 0 0 0 1.8 3h10.4A2 2 0 0 0 19 18l-5-10V3|M8.5 14h7';
NAV.push(['tests', 'Tests']);
(() => {
  const T = { meta: null, runs: null, open: null, run: null, preset: 'quick', pick: {}, models: {}, engines: {}, opts: { seed: '', maxTokens: 2048, parallel: 1, temperature: 0, runCode: false }, timer: null };
  const pct = x => (x == null ? '–' : `${Math.round(x * 100)}%`);
  const when = t => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const keep = x => { T.run = x.run; T.runMeta = x.meta; T.grader = x.grader; T.publish = x.publish; };   // one run as the server sends it, with the grading rules' current number
  const load = async () => { const [m, r] = await Promise.all([T.meta ? T.meta : api('evals/suites'), api('evals/runs')]); T.meta = m; T.runs = r.runs; T.running = r.running; };
  const refresh = () => { if (S.view === 'tests' && !sheetClose) renderMain(); };
  const applyPreset = id => { const p = T.meta.presets.find(x => x.id === id); T.preset = id; if (p) T.pick = { ...p.suites }; };
  const tone = r => (r == null ? '' : r >= 0.8 ? 'good' : r >= 0.5 ? 'mid' : 'low');
  const fmt = n => Number(n || 0).toLocaleString();
  const secs = s => { s = Math.max(1, Math.round(s)); if (s < 90) return `${s} second${s === 1 ? '' : 's'}`; const m = Math.round(s / 60); return m < 90 ? `${m} minutes` : `${(s / 3600).toFixed(1)} hours`; };
  const ext = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
  // a cell or row that acts on click also acts on Enter and Space, and can be reached with Tab
  const pressable = fn => ({ tabindex: 0, role: 'button', onclick: fn, onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(e); } } });

  // ---------- what a test is ----------
  // The details come from the server (GET /api/evals/suites/:id), which works them out from the code a run uses.
  function aboutTest(id, from) {
    const back = from || document.activeElement;
    const body = h('div', { class: 'ev-about' }, h('div', { class: 'empty' }, 'Loading…'));
    const { el } = sheet({ title: 'About this test', wide: true, body, onclose: () => { if (back && back.isConnected) back.focus({ preventScroll: true }); } });
    const get = seed => api(`evals/suites/${encodeURIComponent(id)}${seed != null ? `?seed=${seed}` : ''}`);
    get().then(d => { el.querySelector('.sheet-head h2').textContent = d.name; el.setAttribute('aria-label', d.name); put(body, about(d, get)); })
      .catch(e => put(body, h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'The details could not be loaded'), e.message))));
  }
  const sec = (title, ...kids) => h('section', { class: 'ev-sec' }, h('h3', {}, title), ...kids);
  const pre = text => h('pre', { class: 'ev-pre' }, text);
  function exampleList(ex) {
    if (!ex.items.length) return h('p', { class: 'ev-note' }, ex.note || 'No examples.');
    return [ex.note ? h('p', { class: 'ev-note' }, ex.note) : null, ex.items.map((x, i) => h('div', { class: 'ev-ex' },
      h('div', { class: 'ev-ex-head' }, h('b', {}, `Example ${i + 1}`), x.tag ? h('span', { class: 'chip' }, x.tag) : null, x.twice ? h('span', { class: 'chip' }, 'asked twice') : null),
      x.system ? [h('div', { class: 'label' }, 'System prompt'), pre(x.system)] : null,
      h('div', { class: 'label' }, 'Question, exactly as sent'), pre(x.prompt),
      x.tools ? h('small', { class: 'ev-facts' }, `Functions offered: ${x.tools.join(', ')}`) : null,
      x.expected != null ? [h('div', { class: 'label' }, 'Expected'), pre(`${typeof x.expected === 'object' ? JSON.stringify(x.expected) : x.expected}${x.options ? (o => (o ? ` (${o.text})` : ''))(x.options.find(o => o.letter === x.expected)) : ''}`)] : null,
      h('p', { class: 'ev-rule' }, x.rule)))];
  }
  function about(d, get) {
    const src = d.source, sent = d.sent, g = d.grading;
    const exBox = h('div', {}, exampleList(d.examples));
    const other = d.examples.items.length ? h('button', { class: 'btn', onclick: attempt(async () => { other.disabled = true; try { const x = await get(Math.floor(Math.random() * 1e6)); put(exBox, exampleList(x.examples)); } finally { other.disabled = false; other.focus({ preventScroll: true }); } }) }, 'Show other examples') : null;
    const kind = { generated: 'Made fresh by RoundHouse', written: 'Written for RoundHouse', public: 'Public test set' }[d.kind];
    const S2 = sent.settings;
    return [
      h('div', { class: 'ev-about-kind' }, h('span', { class: 'chip' }, kind), d.kind !== 'public' ? h('span', { class: 'chip' }, d.group) : null, d.follows ? h('small', {}, d.kind === 'public' ? src.dataset : `in the style of ${d.follows}`) : null),
      sec('What it measures', h('p', {}, d.measures.what), d.measures.why ? h('p', {}, d.measures.why) : null),
      sec('Where the questions come from', h('p', {}, src.text),
        src.made && src.made.kinds ? h('div', { class: 'ev-chips' }, src.made.kinds.map(k => h('span', { class: 'chip' }, k))) : null,
        src.tags && src.tags.length ? h('div', { class: 'ev-chips' }, src.tags.map(t => h('span', { class: 'chip' }, `${t.tag} ${t.n}`))) : null,
        d.kind === 'public' ? h('p', {}, ext(src.url, `${src.dataset} on Hugging Face`), ' · ', ext(src.home, 'the test\'s own page'), src.held ? ` · ${fmt(src.held.rows)} of ${fmt(src.held.total)} questions downloaded` : ' · not downloaded yet') : null,
        src.follows.length && d.kind !== 'public' ? h('ul', { class: 'ev-list' }, src.follows.map(f => h('li', {}, ext(f.url, f.name), ` (licence: ${f.license})`))) : null,
        !src.follows.length && d.kind !== 'public' ? h('p', { class: 'ev-note' }, 'It does not follow one particular public test.') : null),
      sec('Exactly what the model is sent',
        sent.system.length ? [h('div', { class: 'label' }, sent.system.length > 1 ? 'System prompts (one per question)' : 'System prompt'), sent.system.map(pre)] : h('p', {}, 'No system prompt: only the question is sent.'),
        sent.instructions.length ? [h('div', { class: 'label' }, 'Answer format added to the question'), sent.instructions.map(t => [pre(t.text), t.share < 100 ? h('small', { class: 'ev-facts' }, `on ${t.share}% of questions`) : null])]
          : h('p', {}, 'No answer format is added: what to do is part of each question.'),
        sent.tools ? h('p', {}, `The functions offered with each question: ${sent.tools.join(', ')}. The model chooses whether to call them.`) : null,
        sent.twice ? h('p', {}, 'Each question is asked twice.') : null,
        sent.shape ? [h('div', { class: 'label' }, 'How a row becomes a question'), h('p', { class: 'ev-note' }, sent.shape.note), pre(JSON.stringify(sent.shape.row, null, 1)), pre(sent.shape.prompt), h('small', { class: 'ev-facts' }, `Expected: ${sent.shape.expected}`)] : null,
        h('div', { class: 'label' }, 'Settings'),
        h('table', { class: 'ev-kv' }, h('tbody', {}, [['Temperature', S2.temperature], ['Seed', S2.seed], ['Top-p', S2.top_p], ['Answer length', S2.maxTokens.join('; ')], ['Thinking', S2.thinking], ['Time limit', S2.timeout]].map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, String(v)))))),
        h('p', { class: 'ev-note' }, 'Temperature, seed and answer length can be changed under Options when you start a run.'),
        sent.answerSettings ? h('p', { class: 'ev-note' }, sent.answerSettings) : null),
      sec('How an answer is graded',
        g.rules.map(r => h('div', { class: 'ev-grade' }, g.rules.length > 1 ? h('small', { class: 'ev-facts' }, `${r.share}% of questions`) : null, h('p', {}, r.rule), h('p', {}, h('b', {}, r.pass)), r.partial ? h('p', {}, r.partial) : null)),
        h('p', {}, g.always), g.loose ? h('p', {}, g.loose) : null, g.code ? h('p', {}, h('b', {}, g.code)) : null, h('p', {}, g.score)),
      sec('Examples', h('p', { class: 'ev-note' }, d.examples.items.length ? `Real questions from the same code a run uses, with seed ${d.examples.seed}.` : ''), exBox, other,
        d.kind === 'public' && !src.held ? h('p', {}, ext(src.url, `See ${d.name}'s questions on Hugging Face`)) : null),
      sec('Reading the score', h('p', {}, d.limits.text),
        h('ul', { class: 'ev-list' }, d.limits.typical.map(t => h('li', {}, `${t.preset ? `${t.preset}: ` : 'A usual run: '}${t.n} questions${t.margin == null ? '' : `, about ±${t.margin} points`}`))),
        d.limits.weak.length ? [h('div', { class: 'label' }, 'Keep in mind'), h('ul', { class: 'ev-list' }, d.limits.weak.map(w => h('li', {}, w)))] : null),
    ];
  }

  // keep a run in progress up to date while the page is open
  function watch() {
    clearInterval(T.timer);
    T.timer = setInterval(async () => {
      if (S.view !== 'tests') return clearInterval(T.timer);
      try {
        const r = await api('evals/runs'); T.runs = r.runs; T.running = r.running;
        if (T.open) keep(await api(`evals/runs/${T.open}`));
        refresh();
        if (!T.running) clearInterval(T.timer);
      } catch { /* try again */ }
    }, 2500);
  }

  // ---------- one run ----------
  const again = async () => { const id = T.open; if (!id) return; const x = await api(`evals/runs/${id}`); if (T.open === id) { keep(x); refresh(); } };
  function cell(m, sid, meta) {
    const s = m.scores && m.scores[sid];
    if (!s) { const rs = (m.results || {})[sid]; return h('td', { class: 'ev-cell empty' }, rs && rs.some(x => x && x.skipped) ? 'Not run' : m.state === 'testing' || m.state === 'starting' || m.state === 'waiting' ? '…' : '–'); }
    if (meta && meta.speed) {
      const open = { ...pressable(() => items(m, sid, meta)), 'aria-label': `${meta.name || sid}, ${m.modelName}: speed. Open the answers.` };
      const figures = [h('div', { class: 'ev-speed' }, s.pp ? `${Math.round(s.pp)} in` : '–', h('small', {}, 'tokens/s reading')), h('div', { class: 'ev-speed' }, s.tg ? `${s.tg} out` : '–', h('small', {}, 'tokens/s writing'))];
      // "Publish this speed", its reason or "Published" (public/features/community.js); nothing while the collection is not open
      const k = T.run.models.indexOf(m), pub = T.publish && T.publish.models[k] && window.SBPublish ? window.SBPublish({ test: T.run.id, k, m, view: T.publish.models[k], site: T.publish.site, changed: again }) : null;
      return pub ? h('td', { class: 'ev-cell ev-pub' }, h('div', open, figures), pub) : h('td', { class: 'ev-cell', ...open }, figures);
    }
    return h('td', { class: `ev-cell ${tone(s.rate)}`, title: `${s.passed} of ${s.n} passed. The true rate is probably between ${pct(s.lo)} and ${pct(s.hi)}.${s.flexible ? ` ${s.flexible} answers were read loosely (no "Answer:" line).` : ''}${s.errors ? ` ${s.errors} requests failed.` : ''} Click to see every answer.`, ...pressable(() => items(m, sid, meta)), 'aria-label': `${(meta && meta.name) || sid}, ${m.modelName}: ${pct(s.rate)}, ${s.passed} of ${s.n} passed. Open the answers.` },
      h('div', { class: 'ev-pct' }, pct(s.rate)),
      h('div', { class: 'ev-ci' }, h('i', { style: { left: `${s.lo * 100}%`, width: `${Math.max(1, (s.hi - s.lo) * 100)}%` } }), h('b', { style: { left: `${s.rate * 100}%` } })),
      h('div', { class: 'ev-n' }, `${s.passed}/${s.n}`));
  }

  // A speed answer is a measurement, neither passed nor failed. Runs saved before RoundHouse knew that have a pass or a
  // failure on these rows; they are shown as measurements too, as long as the engine gave anything back.
  const measured = (x, meta) => !x.error && !x.skipped && (x.measured || !!(meta && meta.speed && (x.answer || x.thinking || x.tokens)));
  const speedOf = x => (x.tag === 'pp512' ? (x.ttftMs && x.promptTokens ? `read ${Math.round(x.promptTokens / (x.ttftMs / 1000))} tokens/s` : 'reading speed not known') : x.tps ? `wrote ${x.tps} tokens/s` : 'writing speed not known');
  const wasText = w => `was ${w.pass == null ? 'not graded' : w.pass ? 'passed' : 'failed'}${!w.pass && w.score > 0 ? ` with ${pct(w.score)} partial credit` : ''}${w.why ? `: ${w.why}` : ''}`;

  function items(m, sid, meta) {
    const speed = !!(meta && meta.speed);
    const rs = (m.results || {})[sid] || []; const defs = new Map(((T.run.suites.find(s => s.id === sid) || {}).items || []).map(x => [x.id, x]));
    let only = speed ? 'all' : 'failed'; const shown = x => x && (only === 'all' || (!x.pass && !measured(x, meta)));
    const list = h('div', { class: 'ev-items' });
    const paint = () => put(list, rs.filter(shown).map(x => {
      const speedRow = measured(x, meta); const note = x.error ? `Request failed: ${x.error}` : speedRow ? speedOf(x) : x.why;
      const d = defs.get(x.id) || {};
      const exp = d.expect == null ? null : typeof d.expect === 'object' ? JSON.stringify(d.expect) : String(d.expect);
      return h('details', { class: `ev-item ${speedRow ? 'measured' : x.pass ? 'pass' : 'fail'}` },
        h('summary', {}, h('span', { class: 'ev-mark' }, speedRow ? '–' : x.pass ? '✓' : '✗'), h('span', { class: 'ev-sum' }, h('span', { class: 'ev-q' }, x.tag ? h('span', { class: 'chip' }, x.tag) : null, ' ', (d.prompt || x.id).replace(/\s+/g, ' ').slice(0, 160)),
          note ? h('small', {}, note) : null, x.was ? h('small', { class: 'ev-was' }, wasText(x.was)) : null)),
        d.system ? [h('div', { class: 'label' }, 'System prompt'), h('pre', { class: 'ev-pre' }, d.system)] : null,
        h('div', { class: 'label' }, 'Question'), h('pre', { class: 'ev-pre' }, d.prompt || ''),
        exp ? [h('div', { class: 'label' }, 'Expected'), h('pre', { class: 'ev-pre' }, exp)] : null,
        x.toolCalls ? [h('div', { class: 'label' }, 'Tool calls'), h('pre', { class: 'ev-pre' }, x.toolCalls.map(c => `${c.name}(${JSON.stringify(c.args)})`).join('\n'))] : null,
        h('div', { class: 'label' }, x.error ? 'Error' : 'Answer'), h('pre', { class: 'ev-pre' }, x.error || x.answer || '(empty)'),
        x.thinking ? h('details', { class: 'ev-think' }, h('summary', {}, 'Thinking'), h('pre', { class: 'ev-pre' }, x.thinking)) : null,
        h('div', { class: 'ev-facts' }, [x.ms != null && `${(x.ms / 1000).toFixed(1)} s`, x.tokens && `${x.tokens} tokens`, x.tps && `${x.tps} tokens/s`, x.how === 'flexible' && 'answer read loosely', x.finish === 'length' && 'hit the length limit'].filter(Boolean).join(' · ')));
    }), rs.some(shown) ? null : h('div', { class: 'empty' }, only === 'all' ? 'No answers yet.' : speed ? 'Nothing failed: every speed was measured.' : 'Every answer passed.'));
    const seg = h('div', { class: 'seg' }, [['failed', 'Failed'], ['all', 'All']].map(([v, t]) => h('button', { class: only === v ? 'on' : '', onclick: e => { only = v; [...seg.children].forEach(b => b.classList.toggle('on', b === e.currentTarget)); paint(); } }, t)));
    paint();
    const s = m.scores && m.scores[sid];
    sheet({ title: `${(meta && meta.name) || sid}: ${m.modelName}`, sub: s && speed ? `${[s.pp && `Reads ${Math.round(s.pp)} tokens/s`, s.tg && `writes ${s.tg} tokens/s`].filter(Boolean).join(', ') || 'No speed measured'} · a speed has no score` : s ? `${s.passed} of ${s.n} passed (${pct(s.rate)}, probably ${pct(s.lo)} to ${pct(s.hi)})${meta && meta.follows ? ` · follows ${meta.follows}` : ''}` : '', wide: true,
      body: [meta && meta.what ? h('p', { class: 'ev-what' }, meta.what, ' ', h('button', { class: 'linkish', onclick: () => aboutTest(sid) }, 'About this test')) : null, seg, list] });
  }

  function runView() {
    const run = T.run; if (!run) return h('div', { class: 'page' }, head('Tests'), h('div', { class: 'empty' }, 'Loading…'));
    const meta = T.runMeta || {};
    const groups = []; for (const s of run.suites) { const g = (meta[s.id] || {}).group || 'Other'; let x = groups.find(y => y.g === g); if (!x) groups.push(x = { g, list: [] }); x.list.push(s); }
    const going = run.state === 'running';
    const old = !going && (run.grader || 1) < (T.grader || 1); const many = n => `${n} grade${n === 1 ? '' : 's'}`;   // runs from before the rules had a number count as 1
    const regrade = attempt(async e => {
      const b = e.currentTarget; b.disabled = true;
      try {
        const r = await api(`evals/runs/${run.id}/regrade`, 'POST'); toast(r.changed ? `${many(r.changed)} changed` : 'No grades changed');
        const [x] = await Promise.all([api(`evals/runs/${run.id}`), load()]); if (T.open === run.id) keep(x); refresh();
      } finally { b.disabled = false; }
    });
    const setUp = m => h('button', { class: 'btn quiet', onclick: attempt(() => offerSetup({ setup: m.setup, message: m.error })) }, 'Set up…');
    const table = h('table', { class: 'ev-table' },
      h('thead', {}, h('tr', {}, h('th', {}, ''), run.models.map(m => h('th', {}, h('div', { class: 'ev-model' }, m.modelName), h('small', {}, [m.engineName, m.state === 'done' ? null : m.state === 'testing' ? `testing, ${m.done} of ${run.total}` : m.state].filter(Boolean).join(' · ')),
        m.error ? h('small', { class: 'ev-err', title: m.error }, m.error.length > 160 ? `${m.error.slice(0, 160)}…` : m.error) : null, m.setup ? setUp(m) : null)))),
      h('tbody', {},
        h('tr', { class: 'ev-overall' }, h('th', {}, 'Overall', h('small', {}, 'average of the suites below')), run.models.map(m => h('td', { class: `ev-cell big ${tone(m.overall)}` }, h('div', { class: 'ev-pct' }, pct(m.overall)), m.tps ? h('div', { class: 'ev-n' }, `${m.tps} tokens/s`) : null))),
        groups.map(g => [h('tr', { class: 'ev-group' }, h('th', { colspan: run.models.length + 1 }, g.g)),
          g.list.map(s => { const x = meta[s.id] || {}; return h('tr', {}, h('th', {}, h('button', { class: 'linkish ev-sname-btn', title: 'What this test is, how it is graded, and examples', onclick: e => aboutTest(s.id, e.currentTarget) }, x.name || s.id), h('small', {}, [x.follows && `like ${x.follows}`, `${s.n} items`].filter(Boolean).join(' · '))), run.models.map(m => cell(m, s.id, x))); })])));
    const acts = [
      going ? h('button', { class: 'btn danger', onclick: attempt(async () => { await api(`evals/runs/${run.id}/cancel`, 'POST'); toast('Cancelling…'); }) }, 'Cancel run') : null,
      h('a', { class: 'btn', href: `/api/evals/runs/${run.id}/export?format=csv`, onclick: e => { e.preventDefault(); download(run, 'csv'); } }, 'Export CSV'),
      h('a', { class: 'btn', href: '#', onclick: e => { e.preventDefault(); download(run, 'json'); } }, 'Export JSON'),
      !going ? h('button', { class: 'btn quiet', onclick: attempt(async () => { if (!await ask({ title: 'Delete this test run?', text: 'Its scores and answers are deleted for good.', action: 'Delete', danger: true })) return; await api(`evals/runs/${run.id}`, 'DELETE'); T.open = null; T.run = null; await load(); renderMain(); }) }, 'Delete') : null];
    return h('div', { class: 'page ev' },
      h('button', { class: 'linkish ev-back', onclick: () => { T.open = null; T.run = null; renderMain(); } }, '← All test runs'),
      head(run.name || `Test run, ${when(run.at)}`, `${run.total} questions per model · seed ${run.seed} · temperature ${run.temperature} · up to ${run.maxTokens} tokens per answer${run.parallel > 1 ? ` · ${run.parallel} at a time` : ''}`, ...acts),
      going ? h('div', { class: 'notice' }, h('div', { class: 'grow' }, h('b', {}, 'Running'), 'Models are tested one after another. You can leave this page; the run carries on.')) : null,
      run.state === 'interrupted' ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'This run did not finish'), run.error || 'RoundHouse stopped while it was going.')) : null,
      run.state === 'cancelled' ? h('div', { class: 'notice' }, h('div', { class: 'grow' }, h('b', {}, 'Cancelled'), 'The answers given before it was cancelled are kept and scored below.')) : null,
      run.state === 'failed' && run.error ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'This run failed'), run.error)) : null,
      old ? h('p', { class: 'ev-regrade' }, 'The grading rules have changed since this run. ', h('button', { class: 'btn quiet', title: 'Grade the saved answers again with the current rules. No model is started.', onclick: regrade }, 'Regrade')) : null,
      run.regraded ? h('p', { class: 'ev-regrade' }, `Regraded on ${when(run.regraded.at)}: ${run.regraded.changed ? `${many(run.regraded.changed)} changed` : 'no grades changed'}.${run.regraded.kept ? ` ${many(run.regraded.kept)} could not be worked out again from what was saved, and stayed as ${run.regraded.kept === 1 ? 'it was' : 'they were'}.` : ''}`) : null,
      h('div', { class: 'card ev-wrap' }, table),
      h('p', { class: 'ev-foot' }, 'Each cell is the share of answers graded right. The bar shows where the true rate probably lies (95% Wilson range): with few items it is wide, so small differences between models may mean nothing. Click a cell to read every answer, or a test\'s name to see what it is.'));
  }

  async function download(run, f) {
    const r = await fetch(`/api/evals/runs/${run.id}/export?format=${f}`, { headers: session ? { 'X-RoundHouse-Session': session } : {} });
    if (!r.ok) return toast('The export did not work', true);
    const a = h('a', { href: URL.createObjectURL(await r.blob()), download: `roundhouse-tests-${run.id}.${f}` }); document.body.append(a); a.click(); a.remove();
  }

  // ---------- starting a run ----------
  function newRun() {
    const M = T.meta;
    // a public set chosen before but since deleted is dropped from the choice, and a count is never above the rows held
    for (const d of M.datasets) { const k = `ds:${d.id}`; if (!(k in T.pick)) continue; if (!d.have) delete T.pick[k]; else T.pick[k] = Math.min(T.pick[k], d.have.rows); }
    // models that can chat (the Chat page's rule, public/features/media-kinds.js) on the engine they would start with
    const runnable = S.lib.models.filter(m => window.SBMediaKinds.chatModel(m) && (p => !!p && window.SBMediaKinds.canChat(null, m, p.engine))(pickEngine(m)));
    const groups = []; for (const s of M.suites) { let g = groups.find(x => x.g === s.group); if (!g) groups.push(g = { g, list: [] }); g.list.push(s); }
    const countEl = h('b', {});
    const startBtn = h('button', { class: 'btn primary big', onclick: attempt(start) }, 'Start tests');
    const sync = () => {
      const q = Object.values(T.pick).reduce((a, n) => a + (+n || 0), 0); const nm = Object.values(T.models).filter(Boolean).length;
      countEl.textContent = `${q} question${q === 1 ? '' : 's'} × ${nm} model${nm === 1 ? '' : 's'}`; startBtn.disabled = !q || !nm || !!T.running;
    };
    T.sync = sync;
    const suiteRow = s => {
      const on = s.id in T.pick;
      const n = h('input', { class: 'field ev-n-in', type: 'number', min: 1, max: s.max, value: T.pick[s.id] || s.n, 'aria-label': `How many ${s.name} items`, disabled: !on, oninput: e => { T.pick[s.id] = Math.max(1, Math.min(s.max, +e.target.value || 1)); T.preset = 'custom'; sync(); } });
      return h('label', { class: `ev-suite${on ? ' on' : ''}` },
        h('input', { type: 'checkbox', checked: on, onchange: e => { if (e.target.checked) T.pick[s.id] = +n.value || s.n; else delete T.pick[s.id]; n.disabled = !e.target.checked; e.target.closest('.ev-suite').classList.toggle('on', e.target.checked); T.preset = 'custom'; syncSeg(); sync(); } }),
        h('div', { class: 'grow' }, h('div', { class: 'ev-sname' }, s.name, h('span', { class: 'ev-follows' }, `like ${s.follows}`), s.gen ? h('span', { class: 'chip', title: 'New questions from every seed: no model can have trained on them' }, 'fresh') : null),
          h('small', {}, s.what), h('button', { class: 'linkish ev-details', type: 'button', 'aria-label': `About ${s.name}`, onclick: e => { e.preventDefault(); aboutTest(s.id, e.currentTarget); } }, 'What this test is')),
        h('div', { class: 'ev-count' }, n, h('small', {}, s.gen ? 'items' : `of ${s.max}`)));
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
      T.open = run.id; keep(await api(`evals/runs/${run.id}`)); T.running = run.id; watch(); renderMain();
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
      h('p', { class: 'ev-note' }, 'The original public questions, downloaded from Hugging Face when you ask. Models are often trained on these, so a high score here proves less than on the fresh generated tests above. ',
        M.hf && M.hf.signedIn ? 'Downloads use your Hugging Face sign-in.' : ['Signing in to Hugging Face on the ', h('button', { class: 'linkish', type: 'button', onclick: () => go('accounts') }, 'Accounts page'), ' lets downloads go twice as fast.']),
      T.dsBox = h('div', { class: 'ev-ds-list' }, M.datasets.map(dsRow)),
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

  // ---------- public test sets ----------
  const going = d => d.job && !d.job.finished;
  const dsAct = (d, path, body) => attempt(async e => { e.preventDefault(); await api(`evals/datasets/${d.id}/${path}`, 'POST', body); T.meta = await api('evals/suites'); paintDs(); watchDs(); });
  function dsRow(d) {
    const id = `ds:${d.id}`; const have = d.have; const job = d.job; const run = going(d);
    const on = !!have && id in T.pick;
    const state = [];
    if (run) {
      const p = job.want ? Math.floor(job.got / job.want * 100) : 0;
      state.push(h('div', { class: 'bar ev-dl-bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': p, 'aria-label': `Downloading ${d.name}` }, h('i', { style: { width: `${p}%` } })),
        h('small', { class: `ev-dl-state${job.state === 'waiting' ? ' wait' : ''}` }, job.state === 'waiting'
          ? (job.waitWhy === 'slow' ? `Hugging Face asked RoundHouse to slow down; continuing in ${job.waitSeconds} seconds. ${fmt(job.got)} of ${fmt(job.want)} questions so far.` : `${job.message} Trying again in ${job.waitSeconds} seconds. ${fmt(job.got)} of ${fmt(job.want)} questions so far.`)
          : `Downloading: ${fmt(job.got)} of ${fmt(job.want)} questions (${p}%)${job.eta ? `, about ${secs(job.eta)} left` : ''}.`));
    } else if (job && job.state === 'failed') state.push(h('small', { class: 'ev-err', role: 'alert' }, job.error));
    else if (job && job.message) state.push(h('small', { class: 'ev-dl-state' }, job.message));
    else if (have && !have.complete) state.push(h('small', { class: 'ev-dl-state' }, `Has ${fmt(have.rows)} of ${fmt(have.total)} questions. Tests can use them now.`));
    // what is left to fetch, the plan of a stopped download first, since "Continue" is the likely next step
    const enough = d.sizes.find(x => x.plan === 'enough');
    const resume = x => !!have && (job ? job.plan === x.plan && job.state !== 'done' : x.plan === 'all' && (!enough || have.rows > enough.rows));   // after a restart there is no job: carry on with everything
    const open = d.sizes.filter(x => x.left > 0).sort((a, b) => resume(b) - resume(a));
    if (!run && open.length) state.push(h('small', {}, open.map(x => `${x.plan === 'enough' ? `Enough for most runs: ${fmt(x.rows)} questions spread over the set` : have ? `Everything: ${fmt(x.missing)} more questions` : `Everything: ${fmt(x.rows)} questions`}, about ${secs(x.seconds)}`).join('. ') + '.'));
    const buttons = run ? [h('button', { class: 'btn', 'data-k': `cancel-${d.id}`, onclick: dsAct(d, 'cancel') }, 'Cancel download')]
      : [...open.map(x => h('button', { class: `btn${x === open[0] ? ' primary' : ''}`, 'data-k': `${x.plan}-${d.id}`, title: `${x.left} request${x.left === 1 ? '' : 's'} to Hugging Face`, onclick: dsAct(d, 'download', { plan: x.plan }) },
          have ? (resume(x) ? 'Continue' : x.plan === 'all' ? 'Download the rest' : `Download ${fmt(x.rows)}`) : x.plan === 'all' ? (open.length > 1 ? 'Download all' : 'Download') : `Download ${fmt(x.rows)}`)),
        have ? h('button', { class: 'btn quiet', 'data-k': `delete-${d.id}`, onclick: attempt(async e => { e.preventDefault();
          if (!await ask({ title: `Delete the downloaded ${d.name}?`, text: `Its ${fmt(have.rows)} questions are removed from this computer. You can download it again later.`, action: 'Delete', danger: true })) return;
          await api(`evals/datasets/${d.id}`, 'DELETE'); delete T.pick[id]; T.meta = await api('evals/suites'); paintDs(); if (T.sync) T.sync(); }) }, 'Delete') : null];
    const count = have ? h('div', { class: 'ev-count' }, h('input', { class: 'field ev-n-in', type: 'number', min: 1, max: have.rows, value: T.pick[id] || Math.min(T.meta.runN || 100, have.rows), disabled: !on, 'aria-label': `How many ${d.name} items`,
      oninput: e => { T.pick[id] = Math.max(1, Math.min(have.rows, +e.target.value || 1)); T.preset = 'custom'; if (T.sync) T.sync(); } }), h('small', {}, `of ${fmt(have.rows)}`)) : null;
    return h('div', { class: `ev-suite ev-ds${on ? ' on' : ''}` },
      h('input', { type: 'checkbox', checked: on, disabled: !have, 'aria-label': `Use ${d.name}`, onchange: e => { if (e.target.checked) T.pick[id] = Math.min(T.meta.runN || 100, have.rows); else delete T.pick[id]; T.preset = 'custom'; renderMain(); } }),
      h('div', { class: 'grow' }, h('div', { class: 'ev-sname' }, d.name, h('span', { class: 'ev-follows' }, d.dataset)), h('small', {}, `${d.what}. ${fmt(d.size)} questions, ${d.license}.`),
        h('button', { class: 'linkish ev-details', type: 'button', 'aria-label': `About ${d.name}`, onclick: e => aboutTest(id, e.currentTarget) }, 'What this test is'),
        state, h('div', { class: 'ev-dl-acts' }, buttons)), count);
  }
  // Only the public set rows are drawn again while a download runs, so the rest of the page (and a focused button) stays put.
  function paintDs() {
    if (!T.dsBox || !T.dsBox.isConnected || sheetClose) return refresh();
    const k = document.activeElement && T.dsBox.contains(document.activeElement) ? document.activeElement.getAttribute('data-k') : null;
    put(T.dsBox, T.meta.datasets.map(dsRow));
    if (k) { const b = T.dsBox.querySelector(`[data-k="${k}"]`) || T.dsBox.querySelector(`[data-k$="-${k.split('-').slice(1).join('-')}"]`); if (b) b.focus({ preventScroll: true }); }
  }
  let dsTimer = null;
  function watchDs() {
    clearInterval(dsTimer);
    dsTimer = setInterval(async () => {
      if (S.view !== 'tests') return clearInterval(dsTimer);
      try { T.meta = await api('evals/suites'); paintDs(); if (!T.meta.datasets.some(going)) clearInterval(dsTimer); } catch { /* try again next time */ }
    }, 1500);
  }

  VIEWS.tests = () => {
    if (!T.meta || !T.runs) { load().then(() => { if (!Object.keys(T.pick).length) applyPreset('quick'); if (T.running) watch(); if (T.meta.datasets.some(going)) watchDs(); refresh(); }).catch(e => toast(e.message, true)); return h('div', { class: 'page' }, head('Tests'), h('div', { class: 'empty' }, 'Loading…')); }
    if (T.open) { if (!T.run || T.run.id !== T.open) api(`evals/runs/${T.open}`).then(x => { keep(x); refresh(); }).catch(e => { toast(e.message, true); T.open = null; refresh(); }); return runView(); }
    return h('div', { class: 'page ev' },
      head('Tests', 'Score your models on the kinds of tests model makers and leaderboards use: maths, reasoning, knowledge, instructions, tool calls, code, long context, other languages and honesty. A program grades every answer, so the score is the same whoever runs it.'),
      T.runs.length ? [h('div', { class: 'section-title' }, 'Test runs'), h('div', { class: 'card list' }, T.runs.map(r => h('button', { class: 'ev-run', onclick: () => { T.open = r.id; T.run = null; if (r.state === 'running') watch(); renderMain(); } },
        h('span', { class: `dot ${r.state === 'running' ? 'starting' : r.state === 'done' ? 'ready' : 'failed'}` }),
        h('span', { class: 'grow' }, h('b', {}, r.name || when(r.at)), h('small', {}, `${r.total} questions · ${r.suites.length} suites · seed ${r.seed}${{ running: ' · running', cancelled: ' · cancelled', failed: ' · failed', interrupted: ' · did not finish' }[r.state] || ''}`)),
        h('span', { class: 'ev-run-models' }, r.models.map(m => h('span', { class: `ev-chip ${tone(m.overall)}` }, `${m.modelName} ${pct(m.overall)}`))))))] : null,
      newRun());
  };
})();
