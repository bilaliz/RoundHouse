// Tests: how good a model is (Quality, here) and how fast it runs on each engine (Speed, compare.js), with the results of
// both in one list. Quality scores models on standard kinds of tests, graded by program (lib/features/evals.js). Choose models and test
// suites, start, and read a table of each suite's pass rate per model, with the range the true rate probably lies in.
// Every answer can be opened to see what was asked, what was expected, what came back and why it failed, and every
// test can be opened (before or after a run) to see exactly what it is: where its questions come from, what the model
// is sent, how an answer is graded, real examples and how far to trust its score.
I.tests = 'M6 20V10|M12 20V4|M18 20v-6';
NAV.push(['tests', 'Tests']);
(() => {
  const TABS = [['quality', 'Quality'], ['speed', 'Speed'], ['results', 'Past results']];
  const kept = localStorage.getItem('sb.testsTab');   // Quality or Speed, whichever was used last
  const T = { tab: kept === 'speed' ? 'speed' : 'quality', meta: null, runs: null, open: null, run: null, preset: 'quick', pick: {}, models: {}, engines: {}, opts: { seed: '', maxTokens: null, parallel: 1, temperature: 0, runCode: false }, timer: null };
  const pct = x => (x == null ? '–' : `${Math.round(x * 100)}%`);
  const when = t => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const keep = x => { T.run = x.run; T.runMeta = x.meta; T.grader = x.grader; T.publish = x.publish; };   // one run as the server sends it, with the grading rules' current number
  const load = async () => { const [m, r] = await Promise.all([T.meta ? T.meta : api('evals/suites'), api('evals/runs'), window.SBCompare.load()]); T.meta = m; T.runs = r.runs; T.running = r.running; };
  const refresh = () => { if (S.view === 'tests' && !sheetClose) renderMain(); };
  const applyPreset = id => { const p = T.meta.presets.find(x => x.id === id); T.preset = id; if (p) T.pick = { ...p.suites }; };
  const fmt = n => Number(n || 0).toLocaleString();
  const secs = s => { s = Math.max(1, Math.round(s)); if (s < 90) return `${s} second${s === 1 ? '' : 's'}`; const m = Math.round(s / 60); return m < 90 ? `${m} minutes` : `${(s / 3600).toFixed(1)} hours`; };
  const ext = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);

  const show = tab => { T.tab = tab; if (tab !== 'results') localStorage.setItem('sb.testsTab', tab); renderMain(); };
  // one result is open at a time: a quality or standard speed test (T.open), or a prompt run on several engines (SBCompare.run)
  const openTest = id => { window.SBCompare.close(); T.open = id; T.run = null; T.tab = 'results'; };
  const back = () => h('button', { class: 'linkish ev-back', onclick: () => { T.open = null; T.run = null; window.SBCompare.close(); show('results'); } }, '← Past results');
  // the standard speed test, started from Speed: each pair is a model on an engine
  async function speedTest(pairs) {
    const { run } = await api('evals/runs', 'POST', { models: pairs.map(p => ({ model: p.model, engine: p.engine, settings: p.settings })), suites: [{ id: 'gen-speed', n: 6 }] });
    openTest(run.id); keep(await api(`evals/runs/${run.id}`)); T.running = run.id; watch(); renderMain();
  }
  // the test that is going, of either kind: { test } or { prompt }, its id
  const busy = () => { const f = S.status.features || {}, test = T.running || (f.evals || {}).running, prompt = (f.compare || {}).running; return test ? { test } : prompt ? { prompt } : null; };
  window.SBTests = { speed: speedTest, busy };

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
  const facts = list => list.filter(Boolean).map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)));
  const sec = (title, ...kids) => h('section', { class: 'ev-sec' }, h('h3', {}, title), ...kids);
  const pre = text => h('pre', { class: 'ev-pre' }, text);
  function exampleList(ex) {
    if (!ex.items.length) return h('p', { class: 'ev-note' }, ex.note || 'No examples.');
    return [ex.note ? h('p', { class: 'ev-note' }, ex.note) : null, ex.items.map((x, i) => h('div', { class: 'ev-ex' },
      h('div', { class: 'ev-ex-head' }, h('b', {}, `Example ${i + 1}`), x.tag ? h('small', {}, x.tag) : null, x.twice ? h('small', {}, 'Asked twice') : null),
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
      h('dl', { class: 'facts-row ev-about-kind' }, facts([['Questions', kind], d.kind !== 'public' ? ['Kind of skill', d.group] : null, d.follows ? (d.kind === 'public' ? ['Set', src.dataset] : ['In the style of', d.follows]) : null])),
      sec('What it measures', h('p', {}, d.measures.what), d.measures.why ? h('p', {}, d.measures.why) : null),
      sec('Where the questions come from', h('p', {}, src.text),
        src.made && src.made.kinds ? h('p', { class: 'ev-kinds' }, `Kinds: ${src.made.kinds.join(', ')}.`) : null,
        src.tags && src.tags.length ? h('p', { class: 'ev-kinds' }, `Kinds: ${src.tags.map(t => `${t.tag} (${t.n})`).join(', ')}.`) : null,
        d.kind === 'public' ? h('p', {}, ext(src.url, `${src.dataset} on Hugging Face`), ' and ', ext(src.home, 'the test\'s own page'), src.held ? `. ${fmt(src.held.rows)} of ${fmt(src.held.total)} questions are downloaded.` : '. It is not downloaded yet.') : null,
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
  // the one highest figure of a column (lowest, for a wait), when there is something to be better than
  const bestOf = (list, low) => { const v = list.filter(x => x != null); if (v.length < 2) return null; const b = low ? Math.min(...v) : Math.max(...v); return v.filter(x => x === b).length === v.length ? null : b; };
  function cell(m, sid, meta, best) {
    const s = m.scores && m.scores[sid];
    if (!s) { const rs = (m.results || {})[sid]; return h('td', { class: 'ev-cell empty' }, rs && rs.some(x => x && x.skipped) ? 'Not run' : ['testing', 'starting', 'waiting'].includes(m.state) ? '…' : '–'); }
    const top = best != null && s.rate === best;
    return h('td', { class: 'ev-cell' }, h('button', { class: `ev-open${top ? ' best' : ''}`, title: `${s.passed} of ${s.n} passed. The true rate is probably between ${pct(s.lo)} and ${pct(s.hi)}.${s.flexible ? ` ${s.flexible} answers were read loosely (no "Answer:" line).` : ''}${s.errors ? ` ${s.errors} requests failed.` : ''} Click to see every answer.`,
      onclick: () => items(m, sid, meta), 'aria-label': `${(meta && meta.name) || sid}, ${m.modelName}: ${pct(s.rate)}, ${s.passed} of ${s.n} passed${top ? ', the best' : ''}. Open the answers.` },
    h('span', { class: 'ev-ci' }, h('i', { style: { left: `${s.lo * 100}%`, width: `${Math.max(1, (s.hi - s.lo) * 100)}%` } }), h('b', { style: { left: `${s.rate * 100}%` } })),
    h('span', { class: 'ev-pct' }, pct(s.rate)), h('span', { class: 'ev-n' }, `${s.passed}/${s.n}`)));
  }

  // The first table of a run: one line for each model. Its overall score, and its speeds when the run measured them.
  function modelTable(run, scored, speeds, setUp) {
    const some = k => !scored && run.models.some(m => m.ran && m.ran[k] != null), load = some('loadMs'), mem = some('peakMb');   // a speed test: also the load time and graphics memory, when they are known
    const sp = speeds[0], sm = sp && sp.meta; const of = m => (sp && m.scores && m.scores[sp.s.id]) || {};
    const color = seriesOf(run.models.map(m => m.engineName)); const engines = new Set(run.models.map(m => m.engineName)).size;
    const B = { score: bestOf(run.models.map(m => m.overall)), pp: bestOf(run.models.map(m => of(m).pp)), tg: bestOf(run.models.map(m => of(m).tg)), ttft: bestOf(run.models.map(m => of(m).ttft), true), tps: bestOf(run.models.map(m => m.tps)), load: bestOf(run.models.map(m => m.ran && m.ran.loadMs), true), mem: bestOf(run.models.map(m => m.ran && m.ran.peakMb), true) };
    const most = Math.max(0, ...run.models.map(m => of(m).tg || 0));
    const fig = (label, v, best, text, cls = '') => h('td', { class: `num ${cls}`, 'data-l': label }, v == null ? '–' : [best != null && v === best ? h('small', { class: 'ev-best' }, 'Best') : null, h(best != null && v === best ? 'b' : 'span', { class: 'ev-fig' }, text)]);
    const state = m => (m.state === 'testing' ? `Testing, ${m.done} of ${run.total}` : { waiting: 'Waiting', starting: 'Starting', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Did not finish' }[m.state] || (m.state === 'done' ? null : m.state));
    const publishes = sp && T.publish && window.SBPublish;
    const row = (m, k) => {
      const s = of(m), said = state(m), busy = ['testing', 'starting'].includes(m.state);
      // "Publish this speed", its reason or "Published" (public/features/community.js); nothing while the collection is not open
      const pub = publishes && s.tg !== undefined && T.publish.models[k] ? window.SBPublish({ test: run.id, k, m, view: T.publish.models[k], site: T.publish.site, changed: again }) : null;
      return h('tr', {}, h('th', { scope: 'row', class: 'ev-model' }, m.modelName,
        said ? h('small', { class: `ev-state${m.state === 'failed' ? ' ev-err' : ''}` }, busy ? h('span', { class: 'dot starting' }) : null, said) : null,
        m.state === 'testing' ? h('span', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: { width: `${Math.round(m.done / (run.total || 1) * 100)}%` } })) : null,
        m.error ? h('small', { class: 'ev-err', title: m.error }, m.error.length > 160 ? `${m.error.slice(0, 160)}…` : m.error) : null, m.setup ? setUp(m) : null),
      h('td', { class: 'soft ev-engine', 'data-l': 'Engine' }, sp && engines > 1 ? h('span', { class: 'key', style: { '--mark': color(m.engineName) } }) : null, m.engineName),
      scored ? fig('Score', m.overall, B.score, pct(m.overall), 'ev-overall') : null,
      sp ? [fig('Reads, tokens/s', s.pp, B.pp, Math.round(s.pp || 0).toLocaleString()), fig('First word', s.ttft, B.ttft, `${Math.round(s.ttft || 0).toLocaleString()} ms`), fig('Writes, tokens/s', s.tg, B.tg, s.tg),
        h('td', { class: 'ev-speed-cell' }, s.tg ? h('button', { class: 'ev-open ev-speed', title: `Writes ${s.tg} tokens a second. Click to see every answer.`, 'aria-label': `${sm.name || sp.s.id}, ${m.modelName}: speed. Open the answers.`, onclick: () => items(m, sp.s.id, sm) },
          h('span', { class: 'vbar' }, h('i', { style: { width: `${s.tg / most * 100}%`, '--mark': engines > 1 ? color(m.engineName) : null } }))) : null),
          load ? fig('Load', (m.ran || {}).loadMs, B.load, `${((m.ran || {}).loadMs / 1000).toFixed(1)} s`) : null, mem ? fig('GPU memory', (m.ran || {}).peakMb, B.mem, mb((m.ran || {}).peakMb)) : null,
        publishes ? h('td', { class: 'ev-pub' }, pub) : null]
        : fig('Tokens/s', m.tps, B.tps, `${m.tps}`));
    };
    const th = (t, cls = '', title = null) => h('th', { class: cls, scope: 'col', title }, t);
    return h('div', { class: 'card tb-wrap ev-wrap' }, h('table', { class: 'tb ev-table ev-byrun' },
      h('thead', {}, h('tr', {}, th('Model'), th('Engine'), scored ? th('Score', 'num', 'The average of the tests below') : null,
        sp ? [th('Reads, tokens/s', 'num'), th('First word', 'num'), th('Writes, tokens/s', 'num'), th(''), load ? th('Load', 'num') : null, mem ? th('GPU memory', 'num') : null, publishes ? th('Community site') : null] : th('Tokens/s', 'num'))),
      h('tbody', {}, run.models.map(row))));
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
        h('summary', {}, h('span', { class: 'ev-mark' }, speedRow ? 'Measured' : x.pass ? 'Passed' : x.error ? 'No answer' : 'Failed'), h('span', { class: 'ev-tag' }, x.tag || ''), h('span', { class: 'ev-sum' }, h('span', { class: 'ev-q' }, (d.prompt || x.id).replace(/\s+/g, ' ').slice(0, 160)),
          note ? h('small', {}, note) : null, x.was ? h('small', { class: 'ev-was' }, wasText(x.was)) : null)),
        d.system ? [h('div', { class: 'label' }, 'System prompt'), h('pre', { class: 'ev-pre' }, d.system)] : null,
        h('div', { class: 'label' }, 'Question'), h('pre', { class: 'ev-pre' }, d.prompt || ''),
        exp ? [h('div', { class: 'label' }, 'Expected'), h('pre', { class: 'ev-pre' }, exp)] : null,
        x.toolCalls ? [h('div', { class: 'label' }, 'Tool calls'), h('pre', { class: 'ev-pre' }, x.toolCalls.map(c => `${c.name}(${JSON.stringify(c.args)})`).join('\n'))] : null,
        h('div', { class: 'label' }, x.error ? 'Error' : 'Answer'), h('pre', { class: 'ev-pre' }, x.error || x.answer || '(empty)'),
        x.thinking ? h('details', { class: 'ev-think' }, h('summary', {}, 'Thinking'), h('pre', { class: 'ev-pre' }, x.thinking)) : null,
        h('dl', { class: 'facts-row' }, facts([x.ms != null && ['Time', `${(x.ms / 1000).toFixed(1)} s`], x.tokens && ['Length', `${x.tokens} tokens`], x.tps && ['Speed', `${x.tps} tokens/s`], x.how === 'flexible' && ['Graded', 'Answer read loosely'], x.finish === 'length' && ['Ended', 'At the length limit']])));
    }), rs.some(shown) ? null : h('div', { class: 'empty' }, only === 'all' ? 'No answers yet.' : speed ? 'Nothing failed: every speed was measured.' : 'Every answer passed.'));
    const n = { failed: rs.filter(x => x && !x.pass && !measured(x, meta)).length, all: rs.filter(Boolean).length };
    const seg = h('div', { class: 'seg' }, [['failed', 'Failed'], ['all', 'All']].map(([v, t]) => h('button', { class: only === v ? 'on' : '', 'aria-pressed': String(only === v), onclick: e => { only = v; [...seg.children].forEach(b => { b.classList.toggle('on', b === e.currentTarget); b.setAttribute('aria-pressed', String(b === e.currentTarget)); }); paint(); } }, `${t} ${n[v]}`)));
    paint();
    const s = m.scores && m.scores[sid];
    sheet({ title: `${(meta && meta.name) || sid}: ${m.modelName}`, sub: s && speed ? `${[s.pp && `Reads ${Math.round(s.pp)} tokens/s`, s.tg && `writes ${s.tg} tokens/s`].filter(Boolean).join(', ') || 'No speed measured'}. A speed has no score.` : s ? `${s.passed} of ${s.n} passed (${pct(s.rate)}, probably ${pct(s.lo)} to ${pct(s.hi)})${meta && meta.follows ? `. In the style of ${meta.follows}.` : ''}` : '', wide: true,
      body: [meta && meta.what ? h('p', { class: 'ev-what' }, meta.what, ' ', h('button', { class: 'linkish', onclick: () => aboutTest(sid) }, 'About this test')) : null, seg, list] });
  }

  function runView() {
    const run = T.run; if (!run) return h('div', { class: 'page' }, head('Tests'), h('div', { class: 'empty' }, 'Loading…'));
    const meta = T.runMeta || {};
    const rows = run.suites.map(s => ({ s, meta: meta[s.id] || {} })); const speeds = rows.filter(r => r.meta.speed), scored = rows.filter(r => !r.meta.speed);
    const groups = []; for (const r of scored) { const g = r.meta.group || 'Other'; let x = groups.find(y => y.g === g); if (!x) groups.push(x = { g, list: [] }); x.list.push(r); }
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
    const sp0 = speeds[0];
    // the second table: a line for each test, a column for each model
    const byTest = scored.length ? [h('h2', { class: 'section-title' }, 'Score on each test'),
      h('div', { class: 'card tb-wrap ev-wrap' }, h('table', { class: 'tb ev-table ev-tests' },
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Test'), h('th', { class: 'num', scope: 'col' }, 'Questions'), run.models.map(m => h('th', { class: 'ev-col', scope: 'col', title: `${m.modelName} on ${m.engineName}` }, h('span', {}, m.modelName), new Set(run.models.map(x => x.modelName)).size < run.models.length ? h('span', {}, m.engineName) : null)))),
        groups.map(g => h('tbody', {}, h('tr', { class: 'ev-group' }, h('th', { colspan: run.models.length + 2, scope: 'rowgroup' }, g.g)),
          g.list.map(({ s, meta: x }) => { const best = bestOf(run.models.map(m => m.scores && m.scores[s.id] && m.scores[s.id].rate));
            return h('tr', {}, h('th', { scope: 'row' }, h('button', { class: 'linkish ev-sname-btn', title: `What this test is, how it is graded, and examples${x.follows ? `. In the style of ${x.follows}` : ''}`, onclick: e => aboutTest(s.id, e.currentTarget) }, x.name || s.id)),
              h('td', { class: 'num soft' }, s.n), run.models.map(m => cell(m, s.id, x, best))); })))))] : null;
    const acts = [
      going ? h('button', { class: 'btn danger', onclick: attempt(async () => { await api(`evals/runs/${run.id}/cancel`, 'POST'); toast('Cancelling…'); }) }, 'Cancel run') : null,
      !going && window.SBShareCore.ofTests(run, meta) ? window.SBShare.button(() => window.SBShareCore.ofTests(run, meta)) : null,
      h('a', { class: 'btn', href: `/api/evals/runs/${run.id}/export?format=csv`, onclick: e => { e.preventDefault(); download(run, 'csv'); } }, 'Export CSV'),
      h('a', { class: 'btn', href: '#', onclick: e => { e.preventDefault(); download(run, 'json'); } }, 'Export JSON'),
      !going ? h('button', { class: 'btn quiet', onclick: attempt(async () => { if (!await ask({ title: 'Delete this test run?', text: 'Its scores and answers are deleted for good.', action: 'Delete', danger: true })) return; await api(`evals/runs/${run.id}`, 'DELETE'); T.open = null; T.run = null; await load(); show('results'); }) }, 'Delete') : null];
    return h('div', { class: 'page ev' },
      back(),
      head(run.name || `${scored.length ? 'Quality test' : 'Speed test'}, ${when(run.at)}`, null, ...acts),
      h('dl', { class: 'facts-row ev-run-facts' }, facts(!scored.length ? [['Test', 'Reads about 512 tokens and writes 128'], ['Measurements for each', run.total]] : [['Started', when(run.at)], ['Questions per model', run.total], ['Seed', run.seed], ['Temperature', run.temperature], ['Longest answer', run.maxTokens ? `${fmt(run.maxTokens)} tokens` : ROOMY], run.parallel > 1 ? ['At a time', run.parallel] : null])),
      going ? h('div', { class: 'notice' }, h('div', { class: 'grow' }, h('b', {}, 'Running'), 'Models are tested one after another. You can leave this page; the run carries on.')) : null,
      run.state === 'interrupted' ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'This run did not finish'), run.error || 'RoundHouse stopped while it was going.')) : null,
      run.state === 'cancelled' ? h('div', { class: 'notice' }, h('div', { class: 'grow' }, h('b', {}, 'Cancelled'), 'The answers given before it was cancelled are kept and scored below.')) : null,
      run.state === 'failed' && run.error ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'This run failed'), run.error)) : null,
      old ? h('p', { class: 'ev-regrade' }, 'The grading rules have changed since this run. ', h('button', { class: 'btn quiet', title: 'Grade the saved answers again with the current rules. No model is started.', onclick: regrade }, 'Regrade')) : null,
      run.regraded ? h('p', { class: 'ev-regrade' }, `Regraded on ${when(run.regraded.at)}: ${run.regraded.changed ? `${many(run.regraded.changed)} changed` : 'no grades changed'}.${run.regraded.kept ? ` ${many(run.regraded.kept)} could not be worked out again from what was saved, and stayed as ${run.regraded.kept === 1 ? 'it was' : 'they were'}.` : ''}`) : null,
      modelTable(run, scored.length > 0, speeds, setUp), byTest,
      scored.length ? h('p', { class: 'ev-foot' }, 'A score is the share of answers graded right. The line beside it shows where the true rate probably lies (95% Wilson range): with few questions it is wide, so small differences between models may mean nothing. The best score on a test is in bold. Press a score to read every answer, or a test\'s name to see what it is.')
        : h('p', { class: 'ev-foot' }, 'Reading is how fast the engine takes in a prompt of about 512 tokens, writing how fast it answers with 128. Press a bar to see every measurement.'),
      sp0 ? h('button', { class: 'linkish ev-more', title: 'What this test is, how it is graded, and examples', onclick: e => aboutTest(sp0.s.id, e.currentTarget) }, 'How speed is measured') : null);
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
    const groups = []; for (const s of M.suites.filter(x => !x.speed)) { let g = groups.find(x => x.g === s.group); if (!g) groups.push(g = { g: s.group, list: [] }); g.list.push(s); }
    const countEl = h('div', { class: 'grow', 'aria-live': 'polite' });
    const startBtn = h('button', { class: 'btn primary big', onclick: attempt(start) }, 'Start quality test');
    const sum = p => Object.values(p).reduce((a, n) => a + (+n || 0), 0); const some = (n, w) => `${fmt(n)} ${w}${n === 1 ? '' : 's'}`;
    const sync = () => {
      const q = sum(T.pick), nm = Object.values(T.models).filter(Boolean).length;
      put(countEl, busy() ? 'Wait for the test that is running, or cancel it.' : !nm ? [h('b', {}, some(q, 'question')), '. Choose a model to test.'] : !q ? 'Choose at least one test.'
        : [h('b', {}, some(q, 'question')), nm > 1 ? ` for each of ${nm} models, ${fmt(q * nm)} in all.` : ' for 1 model.']);
      startBtn.disabled = !q || !nm || !!busy();
      if (customN) customN.textContent = T.preset === 'custom' ? `${some(q, 'question')}, chosen by you.` : 'Choose the tests and how many questions yourself.';
    };
    T.sync = sync;
    // a row is ticked by pressing anywhere on it but its other controls
    const rowPress = { onclick: e => { if (e.target.closest('input, select, button, a, label')) return; const b = e.currentTarget.querySelector('.tick input'); if (b && !b.disabled) b.click(); } };
    const touched = () => { T.preset = 'custom'; syncPreset(); sync(); };
    const suiteRow = s => {
      const on = s.id in T.pick;
      const n = h('input', { class: 'field ev-n-in', type: 'number', min: 1, max: s.max, value: T.pick[s.id] || s.n, 'aria-label': `How many ${s.name} questions`, disabled: !on, oninput: e => { T.pick[s.id] = Math.max(1, Math.min(s.max, +e.target.value || 1)); touched(); } });
      return h('tr', { class: 'ev-suite', ...rowPress },
        h('td', { class: 'tick' }, h('input', { type: 'checkbox', checked: on, 'aria-label': s.name, onchange: e => { if (e.target.checked) T.pick[s.id] = +n.value || s.n; else delete T.pick[s.id]; n.disabled = !e.target.checked; touched(); } })),
        h('td', { class: 'ev-t' }, h('div', { class: 'name' }, s.name), h('small', {}, `Like ${s.follows}`)),
        h('td', { class: 'soft ev-w' }, s.what),
        h('td', { class: 'num ev-count' }, n, h('small', { title: s.gen ? 'New questions from every seed: no model can have trained on them' : null }, s.gen ? 'New each run' : `of ${s.max}`)),
        h('td', { class: 'ev-d' }, h('button', { class: 'linkish', type: 'button', title: 'What this test is', 'aria-label': `About ${s.name}`, onclick: e => aboutTest(s.id, e.currentTarget) }, 'Details')));
    };
    const suiteBox = h('table', { class: 'tb picks ev-suites' });
    const paintSuites = () => put(suiteBox, h('thead', {}, h('tr', {}, h('th', { class: 'tick' }), h('th', {}, 'Test'), h('th', { class: 'ev-w' }, 'What it measures'), h('th', { class: 'num' }, 'Questions'), h('th', { class: 'ev-d' }))),
      groups.map(g => h('tbody', {}, h('tr', { class: 'ev-group' }, h('th', { colspan: 5, scope: 'rowgroup' }, g.g)), g.list.map(suiteRow))));
    // Quick check, Standard, Full or Custom: real radio buttons, so the arrow keys work
    let customN = null;
    const choice = h('div', { class: 'card choice', role: 'radiogroup', 'aria-label': 'How thorough' }, [...M.presets, { id: 'custom', name: 'Custom' }].map(p => h('label', {},
      h('input', { type: 'radio', name: 'ev-preset', value: p.id, checked: T.preset === p.id, onchange: () => { if (p.id === 'custom') T.preset = 'custom'; else applyPreset(p.id); paintSuites(); paintDs(); sync(); } }),
      h('b', {}, p.name), p.suites ? h('small', {}, some(sum(p.suites), 'question')) : customN = h('small', {}), p.what ? h('small', {}, p.what) : null)));
    const syncPreset = () => { for (const r of choice.querySelectorAll('input')) r.checked = r.value === T.preset; };
    T.touched = touched; paintSuites();
    const o = T.opts;
    const num = (label, key, attrs, hint) => h('label', { class: 'ev-opt' }, h('span', {}, label), h('input', { class: 'field', type: 'number', value: o[key], ...attrs, oninput: e => { o[key] = e.target.value; } }), hint ? h('small', {}, hint) : null);
    async function start() {
      const models = Object.entries(T.models).filter(([, v]) => v).map(([id]) => ({ model: id, engine: T.engines[id] || undefined }));
      const suites = Object.entries(T.pick).map(([id, n]) => ({ id, n }));
      if (o.runCode === false && suites.some(s => s.id === 'code-write') && !await ask({ title: 'Writing code will not be graded', text: 'Running the code models write is off, so the "Writing code" test is skipped. Turn it on under Options to grade it.', action: 'Start anyway' })) return;
      const { run } = await api('evals/runs', 'POST', { models, suites, seed: o.seed === '' ? undefined : +o.seed, maxTokens: o.maxTokens || undefined, parallel: +o.parallel, temperature: +o.temperature, runCode: !!o.runCode });
      openTest(run.id); keep(await api(`evals/runs/${run.id}`)); T.running = run.id; watch(); renderMain();
    }
    sync();
    const modelRow = m => { const engs = enginesFor(m).filter(e => e.found), pick = pickEngine(m);
      return h('tr', { class: 'ev-mrow', ...rowPress },
        h('td', { class: 'tick' }, h('input', { type: 'checkbox', checked: !!T.models[m.id], 'aria-label': m.name, onchange: e => { T.models[m.id] = e.target.checked; sync(); } })),
        h('td', { class: 'name' }, nameEl(m.name)), h('td', { class: 'num soft' }, gb(m.size)), h('td', { class: 'soft ev-fit' }, fitTag(fitOf(m))),
        h('td', { class: 'ev-eng' }, engs.length > 1 ? h('select', { class: 'field', 'aria-label': `Engine for ${m.name}`, onchange: e => { T.engines[m.id] = e.target.value; } }, h('option', { value: '' }, `${pick.engine.name}, the usual one`), engs.filter(e => e.id !== pick.engine.id).map(e => h('option', { value: e.id, selected: T.engines[m.id] === e.id }, e.name))) : pick.engine.name)); };
    return h('section', { class: 'ev-new', 'aria-label': 'New quality test' }, choice,
      h('h3', { class: 'ev-h3' }, 'Models'),
      runnable.length ? h('div', { class: 'card tb-wrap' }, h('table', { class: 'tb picks ev-models' }, h('thead', {}, h('tr', {}, h('th', { class: 'tick' }), h('th', {}, 'Model'), h('th', { class: 'num' }, 'Size'), h('th', { class: 'ev-fit' }, 'Graphics card'), h('th', { class: 'ev-eng' }, 'Engine'))), h('tbody', {}, runnable.map(modelRow))))
        : h('div', { class: 'notice' }, 'No chat model can run here yet. Add one on the Models page.'),
      h('h3', { class: 'ev-h3' }, 'Tests'), h('div', { class: 'card tb-wrap' }, suiteBox),
      h('h3', { class: 'ev-h3' }, 'Public test sets'),
      h('p', { class: 'ev-note' }, 'The original public questions, downloaded from Hugging Face when you ask. Models are often trained on these, so a high score here proves less than on the fresh generated tests above. ',
        M.hf && M.hf.signedIn ? 'Downloads use your Hugging Face sign-in.' : ['Signing in to Hugging Face on the ', h('button', { class: 'linkish', type: 'button', onclick: () => go('accounts') }, 'Accounts page'), ' lets downloads go twice as fast.']),
      h('div', { class: 'card tb-wrap' }, h('table', { class: 'tb picks ev-suites' }, h('thead', {}, h('tr', {}, h('th', { class: 'tick' }), h('th', {}, 'Set'), h('th', { class: 'ev-w' }, 'What it measures'), h('th', { class: 'num' }, 'Questions'), h('th', { class: 'ev-d' }))), T.dsBox = h('tbody', { class: 'ev-ds-list' }, M.datasets.map(dsRow)))),
      h('details', { class: 'ev-opts' }, h('summary', {}, 'Options'),
        h('div', { class: 'ev-opt-grid' },
          num('Seed', 'seed', { placeholder: 'New each run', min: 0 }, 'Use the same seed to give another model the very same questions.'),
          h('label', { class: 'ev-opt' }, h('span', {}, 'Longest answer (tokens)'), lengthBox(M.lengths || [], o.maxTokens, n => { o.maxTokens = n; }), h('small', {}, 'Left as it is, each model gets all the room its context has, so a thinking model can finish.')),
          num('Questions at a time', 'parallel', { min: 1, max: 8 }, 'More is faster when the engine has several slots.'),
          num('Temperature', 'temperature', { min: 0, max: 2, step: 0.1 }, '0 gives the same answer every time.')),
        h('label', { class: 'ev-code' }, h('input', { type: 'checkbox', class: 'switch', checked: !!o.runCode, onchange: e => { o.runCode = e.target.checked; } }),
          h('span', {}, h('b', {}, 'Run the code models write'), h('small', {}, 'Needed to grade "Writing code". Each answer runs alone in a locked-down Node process that cannot read or write files or start programs, and is stopped after 10 seconds.')))),
      h('div', { class: 'go-bar' }, countEl, startBtn));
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
      : [...open.map(x => h('button', { class: 'btn', 'data-k': `${x.plan}-${d.id}`, title: `${x.left} request${x.left === 1 ? '' : 's'} to Hugging Face`, onclick: dsAct(d, 'download', { plan: x.plan }) },
          have ? (resume(x) ? 'Continue' : x.plan === 'all' ? 'Download the rest' : `Download ${fmt(x.rows)}`) : x.plan === 'all' ? (open.length > 1 ? 'Download all' : 'Download') : `Download ${fmt(x.rows)}`)),
        have ? h('button', { class: 'btn quiet', 'data-k': `delete-${d.id}`, onclick: attempt(async e => { e.preventDefault();
          if (!await ask({ title: `Delete the downloaded ${d.name}?`, text: `Its ${fmt(have.rows)} questions are removed from this computer. You can download it again later.`, action: 'Delete', danger: true })) return;
          await api(`evals/datasets/${d.id}`, 'DELETE'); delete T.pick[id]; T.meta = await api('evals/suites'); paintDs(); if (T.sync) T.sync(); }) }, 'Delete') : null];
    const touched = () => { if (T.touched) T.touched(); };
    const count = have ? [h('input', { class: 'field ev-n-in', type: 'number', min: 1, max: have.rows, value: T.pick[id] || Math.min(T.meta.runN || 100, have.rows), disabled: !on, 'aria-label': `How many ${d.name} questions`,
      oninput: e => { T.pick[id] = Math.max(1, Math.min(have.rows, +e.target.value || 1)); touched(); } }), h('small', {}, `of ${fmt(have.rows)}`)] : h('small', {}, 'Not downloaded');
    return h('tr', { class: 'ev-suite ev-ds', onclick: e => { if (!e.target.closest('input, button, a')) { const b = e.currentTarget.querySelector('.tick input'); if (!b.disabled) b.click(); } } },
      h('td', { class: 'tick' }, h('input', { type: 'checkbox', checked: on, disabled: !have, 'data-k': `use-${d.id}`, 'aria-label': `Use ${d.name}`, onchange: e => { if (e.target.checked) T.pick[id] = Math.min(T.meta.runN || 100, have.rows); else delete T.pick[id]; touched(); paintDs(); } })),
      h('td', { class: 'ev-t' }, h('div', { class: 'name' }, d.name), h('small', {}, d.dataset)),
      h('td', { class: 'soft ev-w' }, h('div', {}, `${d.what}. ${fmt(d.size)} questions, ${d.license}.`), state, h('div', { class: 'ev-dl-acts' }, buttons)),
      h('td', { class: 'num ev-count' }, count),
      h('td', { class: 'ev-d' }, h('button', { class: 'linkish', type: 'button', title: 'What this test is', 'data-k': `about-${d.id}`, 'aria-label': `About ${d.name}`, onclick: e => aboutTest(id, e.currentTarget) }, 'Details')));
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

  // Past results of both kinds as one table, newest first: one opens by pressing its line
  function pastList() {
    const SHOW = 20, word = { running: 'Running', done: 'Done', cancelled: 'Cancelled', failed: 'Failed', interrupted: 'Did not finish' };
    const top = (list, of) => list.reduce((b, m) => (of(m) != null && (!b || of(m) > of(b)) ? m : b), null);
    const tests = T.runs.map(r => { const speed = r.suites.every(s => s === 'gen-speed'), engines = [...new Set(r.models.map(m => m.engineName).filter(Boolean))], of = m => (speed ? m.tg : m.overall), b = top(r.models, of), alone = b && r.models.filter(m => of(m) === of(b)).length === 1;   // a shared best names nobody
      return { at: r.at, state: r.state, kind: speed ? 'Speed' : 'Quality', name: r.name, about: speed ? 'Standard speed test' : `${fmt(r.total)} questions`, models: [...new Set(r.models.map(m => m.modelName))], engines,
        best: !b ? '–' : speed ? `${b.tg} tokens/s` : pct(b.overall), who: !alone || r.models.length < 2 ? null : engines.length > 1 && speed ? b.engineName : b.modelName,
        open: () => { openTest(r.id); if (r.state === 'running') watch(); renderMain(); } }; });
    const prompts = (window.SBCompare.runs || []).map(r => ({ at: r.at, state: r.state, kind: 'Speed', about: r.prompt === 'Your own prompt' ? r.prompt : `Prompt: ${r.prompt}`, models: r.models, engines: [...new Set(r.engines)],
      best: r.fastestTps ? `${r.fastestTps} tokens/s` : '–', who: r.engines.length > 1 ? r.fastest : null, open: () => { T.open = null; T.run = null; T.tab = 'results'; window.SBCompare.open(r.id); } }));
    const all = [...tests, ...prompts].sort((a, b) => b.at - a.at), list = T.allRuns ? all : all.slice(0, SHOW);
    if (!all.length) return h('div', { class: 'card empty' }, h('h3', {}, 'No results yet'), h('p', {}, 'Every quality and speed test you run is kept here.'), h('button', { class: 'btn primary', onclick: () => show('quality') }, 'Start a test'));
    return [h('div', { class: 'card ev-runs' }, h('div', { class: 'ev-runs-head', 'aria-hidden': 'true' }, ['Test', 'When', 'Models', 'Best result', 'State'].map(t => h('span', {}, t))),
      list.map(r => h('button', { class: 'ev-run', onclick: r.open },
        h('span', { class: 'ev-rn' }, h('b', {}, r.name || r.kind), h('small', {}, r.name ? `${r.kind}, ${r.about}` : r.about)), h('span', { class: 'ev-rt' }, when(r.at)),
        h('span', { class: 'ev-rm', title: r.models.join(', ') }, r.models.length > 1 ? `${r.models[0]} and ${r.models.length - 1} more` : r.models[0], r.models.length === 1 && r.engines.length ? h('small', {}, r.engines.length > 1 ? `On ${r.engines.length} engines` : `On ${r.engines[0]}`) : null),
        h('span', { class: 'ev-rb' }, r.best, r.who ? h('small', { title: r.who }, r.who) : null),
        h('span', { class: 'ev-rs' }, h('span', { class: `dot ${r.state === 'running' ? 'starting' : r.state === 'done' ? 'ready' : r.state === 'cancelled' ? '' : 'failed'}` }), word[r.state] || r.state)))),
    all.length > SHOW && !T.allRuns ? h('button', { class: 'linkish ev-more', onclick: () => { T.allRuns = true; renderMain(); } }, `Show all ${all.length}`) : null];
  }

  // a test that is going, of either kind: said on the page that would start another
  function goingNow() {
    const b = busy();
    return b ? h('div', { class: 'notice ev-going' }, h('div', { class: 'grow' }, h('b', {}, 'A test is running'), 'Only one runs at a time, so they never share the graphics card.'),
      h('button', { class: 'btn', onclick: () => { if (b.test) { openTest(b.test); watch(); renderMain(); } else { T.open = null; T.tab = 'results'; window.SBCompare.open(b.prompt); } } }, 'Show progress')) : null;
  }

  const SAY = { quality: 'How good a model is: maths, reasoning, knowledge, tool calls, code and more. A program grades every answer, so the score is the same whoever runs it.', speed: 'How fast a model runs: the same model on each engine you choose, one after another.', results: null };
  VIEWS.tests = () => {
    if (!T.meta || !T.runs) { load().then(() => { if (!Object.keys(T.pick).length) applyPreset('quick'); if (T.running) watch(); if (T.meta.datasets.some(going)) watchDs(); refresh(); }).catch(e => toast(e.message, true)); return h('div', { class: 'page' }, head('Tests'), h('div', { class: 'empty' }, 'Loading…')); }
    if (window.SBCompare.run) return h('div', { class: 'page ev' }, back(), window.SBCompare.results(window.SBCompare.run));
    if (T.open) { if (!T.run || T.run.id !== T.open) api(`evals/runs/${T.open}`).then(x => { keep(x); refresh(); }).catch(e => { toast(e.message, true); T.open = null; refresh(); }); return runView(); }
    const seg = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Kind of test' }, TABS.map(([id, t]) => h('button', { class: T.tab === id ? 'on' : '', role: 'tab', 'aria-selected': String(T.tab === id), onclick: () => show(id) }, t)));
    return h('div', { class: 'page ev' }, head('Tests', 'Find out how good your models are, and which engine runs them fastest.'), h('div', { class: 'ev-bar' }, seg),
      T.tab === 'results' ? pastList() : [h('p', { class: 'ev-say' }, SAY[T.tab]), goingNow(), T.tab === 'speed' ? window.SBCompare.setup() : newRun()]);
  };
  // the old address of the Compare page
  VIEWS.compare = () => { T.tab = 'speed'; queueMicrotask(() => go('tests')); return h('div', { class: 'page' }); };
})();
