// Explain what went wrong: inside an opened run that ended by itself or never became ready (public/features/history.js),
// first what RoundHouse can tell by itself (the lines that look like the trouble, what was different from the last time
// the model worked), then one button that has a chat model on this computer read the run's log and say why it stopped.
// Its answer arrives as it is written, its quoted lines are checked against the real log, and it is kept with the run.
// Any other finished run offers the quieter "Ask about this run". The server side is lib/features/explain.js.
(() => {
  const XP = { view: {}, loading: {}, error: {}, pick: {}, choose: {}, els: {}, live: {}, polls: {}, open: {}, draft: {}, sending: {}, misses: {}, sig: '' };
  const POLL_MS = 350;
  const ask_ = (id, body) => api(`explain/run/${encodeURIComponent(id)}`, 'POST', body);
  const dur = ms => (ms == null ? null : ms < 1500 ? '1 second' : ms < 60000 ? `${Math.round(ms / 1000)} seconds` : ms < 3600000 ? `${Math.round(ms / 60000)} minute${Math.round(ms / 60000) === 1 ? '' : 's'}` : `${Math.round(ms / 3600000)} hours`);
  const short = ms => (ms == null ? '' : ms < 60000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`);
  const ago = ms => { if (!ms) return 'some time ago'; const m = (Date.now() - ms) / 60000; return m < 2 ? 'a minute ago' : m < 60 ? `${Math.round(m)} minutes ago` : m < 1440 ? `${Math.round(m / 60)} hours ago` : m < 2880 ? 'yesterday' : `${Math.round(m / 1440)} days ago`; };
  const day = ms => new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const failedHow = x => x.how === 'ended-by-itself' || x.how === 'never-ready';
  const PRIVATE = 'The log is read by a model on this computer. Nothing is sent anywhere else.';

  // ---- data ----
  async function load(id, quiet) {
    if (XP.loading[id]) return; XP.loading[id] = true;
    try { XP.view[id] = await api(`explain/run/${encodeURIComponent(id)}`); XP.error[id] = null; }
    catch (e) { if (!quiet || !XP.view[id]) XP.error[id] = e.message; }
    XP.loading[id] = false;
    const j = XP.view[id] && XP.view[id].job;
    if (j && !/^(done|failed|cancelled)$/.test(j.state)) follow(id);
    paint(id);
    if (XP.scrollTo === id) setTimeout(() => inView(id), 150);
  }
  // "See what happened": once the run is drawn, what went wrong and the Explain button in view
  function inView(id) {
    const el = XP.els[id]; if (XP.scrollTo !== id || !el || !el.isConnected || !XP.view[id]) return;
    XP.scrollTo = null; el.scrollIntoView({ block: 'start' });
  }
  // the explanation as it arrives: the text is added in place, the rest drawn again when its state changes
  function follow(id) {
    if (XP.polls[id]) return;
    const tick = async () => {
      const v = XP.view[id]; const j = v && v.job; if (!j) { XP.polls[id] = null; return; }
      let got, failed = false; try { got = (await api(`explain/run/${encodeURIComponent(id)}/job?since=${j.length || 0}`)).job; } catch { failed = true; }
      // a moment without an answer is waited out; a job RoundHouse no longer has (it was restarted), or one that cannot be
      // asked about several times in a row, ends the waiting: the block is drawn again from what RoundHouse has now
      if (failed && (XP.misses[id] = (XP.misses[id] || 0) + 1) < 5) { XP.polls[id] = setTimeout(tick, POLL_MS * 3); return; }
      XP.misses[id] = 0;
      if (!got || got.id !== j.id) { XP.polls[id] = null; v.job = null; await load(id, true); return; }
      const before = j.state;
      v.job = { ...got, text: (j.text || '') + got.text };
      const live = XP.live[id];
      if (live && live.isConnected && got.text) live.append(got.text);
      if (/^(done|failed|cancelled)$/.test(got.state)) { XP.polls[id] = null; if (got.state === 'done') XP.choose[id] = false; await load(id, true); if (got.startedModel) poll(); return; }
      if (got.state !== before || !live || !live.isConnected) paint(id);
      XP.polls[id] = setTimeout(tick, POLL_MS);
    };
    XP.polls[id] = setTimeout(tick, POLL_MS);
  }

  // ---- drawing ----
  // The block is one element per run, kept while the run is open, so the run history can draw the run again around it
  // without losing what is in it. Its own parts are drawn again with the keyboard's focus kept where it was.
  // A button that goes away as the state changes hands the focus on: to Cancel while the model works, then to what follows.
  const NEXT = { explain: ['cancel'], again: ['cancel'], retry: ['cancel'], send: ['cancel', 'q'], cancel: ['again', 'retry', 'explain', 'q'], stop: ['again', 'explain', 'q'], keep: ['again', 'explain', 'q'] };
  function paint(id) {
    const el = XP.els[id]; if (!el) return;
    const a = document.activeElement, fk = a && el.contains(a) && a.dataset ? a.dataset.xf : null;
    const draft = el.querySelector('.xp-follow input'); if (draft) XP.draft[id] = draft.value;
    put(el, body(id));
    if (fk) for (const k of [fk, ...(NEXT[fk] || [])]) { const b = el.querySelector(`[data-xf="${CSS.escape(k)}"]`); if (b && !b.disabled) { b.focus({ preventScroll: true }); break; } }
  }
  const btn = (xf, cls, label, onclick, extra = {}) => h('button', { class: `btn ${cls}`, type: 'button', 'data-xf': xf, onclick, ...extra }, label);
  function body(id) {
    const v = XP.view[id], x = XP.run[id];
    if (!v) return XP.error[id] ? h('div', { class: 'notice warn' }, XP.error[id]) : h('p', { class: 'hist-quiet', role: 'status' }, 'Looking through its logs…');
    if (!v.failed) return quietAsk(id, v, x);
    return [h('div', { class: 'xp-self' }, selfPart(id, v, x)), h('div', { class: 'xp-model' }, modelPart(id, v, x))];
  }

  // ---- 1. what RoundHouse can tell by itself ----
  function selfPart(id, v, x) {
    const ex = v.exit || {};
    const exitLine = ex.code != null ? h('p', { class: 'xp-exit' }, h('b', {}, `Exit code ${ex.code}${ex.hex ? ` (${ex.hex})` : ''}`), ex.words ? `: ${ex.words}` : ': the engine ended with this number. RoundHouse knows no particular meaning for it.') : null;
    const where = l => (l.kind === 'roundhouse' ? "RoundHouse's log" : `${x.engineName}'s own log`);
    const lines = v.trouble.length ? h('ul', { class: 'xp-lines' }, v.trouble.map((l, n) => h('li', {},
      h('code', { class: 'mono' }, l.text),
      h('div', { class: 'xp-lrow' }, h('span', { class: 'xp-where' }, where(l), l.count > 1 ? ` · ${l.count} times` : ''),
        btn(`line:${n}`, 'quiet', 'Show in the log', () => window.SBHistory.showLine(id, l.log, l.offset, l.text))))))
      : h('p', { class: 'hist-quiet' }, 'No line in its logs looks like an error. The end of its log, below, may still say more.');
    const g = v.lastGood;
    const diffs = !g ? h('p', { class: 'hist-quiet' }, 'There is no earlier run of this model that worked, to compare with.')
      : [h('p', { class: 'xp-small' }, `Compared with its run of ${day(g.at)}${g.sameEngine ? '' : ` on ${g.engineName}`}, which answered requests and was stopped on purpose.`),
        v.diffs.length ? h('ul', { class: 'xp-diffs' }, v.diffs.map(d => h('li', {}, h('b', {}, d.what), ` ${d.now}`, h('span', { class: 'xp-then' }, ` — last time it worked: ${d.then}`))))
          : h('p', { class: 'hist-quiet' }, 'Nothing RoundHouse records was different: the same settings, engine and version.')];
    return [h('h4', { class: 'xp-title' }, 'What RoundHouse can tell by itself'), exitLine,
      h('div', { class: 'hist-label' }, 'Lines that look like the trouble', v.troubleTotal > v.trouble.length ? ` (${v.trouble.length} of ${v.troubleTotal})` : ''), lines,
      h('div', { class: 'hist-label' }, 'What was different from the last time it worked'), diffs];
  }

  // ---- which model ----
  const allOf = v => [...v.choice.running, ...v.choice.start, ...v.choice.slow];
  const pickOf = (id, v) => allOf(v).find(c => c.key === XP.pick[id]) || v.choice.best;
  // a model's name with its size, so the person sees why it was chosen: "Qwen3-30B (30B)"
  const named = c => `${c.modelName}${c.paramsText && !c.modelName.toLowerCase().includes(c.paramsText.toLowerCase()) ? ` (${c.paramsText})` : ''}`;
  // a very small model explains a log thinly: said when a larger one is in the list
  const thin = (c, v) => (c.params != null && c.params < (v.choice.small || 3) && allOf(v).some(o => o.params != null && o.params > c.params)
    ? ' This is a small model, so its explanation may be thin. Choose another lists larger ones.' : '');
  function pickLine(c, v) {
    if (!c) return null;
    if (c.kind === 'running') return [`Uses ${named(c)} on ${c.engineName}, which is running now.`, c.busy ? ' It is answering another app at the moment, so this may take longer.' : '', thin(c, v)];
    const what = [c.at ? `it last ran fine ${ago(c.at)}` : null, c.tps != null ? `at about ${tps(c.tps)}` : null, c.loadMs != null ? `and loads in about ${dur(c.loadMs)}` : null].filter(Boolean).join(', ').replace(', and', ' and');
    const lead = v.choice.running.length ? `RoundHouse can start ${named(c)} on ${c.engineName} to read this log` : `No model is running. RoundHouse can start ${named(c)} on ${c.engineName} to read this log`;
    return [`${lead}${what ? `: ${what}` : ''}.`, c.fits == null ? ' RoundHouse cannot tell whether it fits in the memory free now.' : '', c.tps != null && c.tps < v.choice.decent ? ' It is slow here, so the answer takes a while.' : '', c === v.choice.best && v.choice.note ? ` ${v.choice.note}` : '', thin(c, v)];
  }
  function chooser(id, v) {
    const all = allOf(v); const cur = pickOf(id, v);
    const desc = c => (c.paramsText ? `${c.paramsText} · ` : 'size not known · ') + (c.kind === 'running' ? 'running now' : [c.tps != null ? tps(c.tps) : 'speed not measured', c.loadMs != null ? `loads in about ${dur(c.loadMs)}` : null, c.at ? `ran fine ${ago(c.at)}` : null].filter(Boolean).join(' · '))
      + (c.tps != null && c.tps < v.choice.decent ? ' · slow' : '') + (c.kind === 'start' && c.fits == null ? ' · RoundHouse cannot tell whether it fits' : '') + (c.sameEngine ? ' · same engine as the failed run' : '');
    return h('div', { class: 'xp-choices', role: 'group', 'aria-label': 'Models that can read this log' },
      all.map(c => h('button', { class: `xp-choice${cur && c.key === cur.key ? ' on' : ''}`, type: 'button', 'data-xf': `pick:${c.key}`, 'aria-pressed': String(!!cur && c.key === cur.key),
        onclick: () => { XP.pick[id] = c.key; paint(id); } }, h('b', {}, `${c.modelName} on ${c.engineName}`), h('small', {}, desc(c)))));
  }
  // the button, the line under it saying exactly what will happen, and "Choose another"
  function askPart(id, v, { again = false } = {}) {
    const c = pickOf(id, v); const all = allOf(v);
    const label = !c ? 'Explain what went wrong' : c.kind === 'start' ? 'Start it and explain' : again ? 'Explain with this model' : 'Explain what went wrong';
    const go_ = btn('explain', 'primary', label, () => sending(id, async () => {
      XP.choose[id] = false;
      const { job } = await ask_(id, { pick: c.kind === 'running' ? { kind: 'running', instance: c.instance } : { kind: 'start', engine: c.engine, model: c.model }, start: c.kind === 'start' });
      v.job = { ...job, pick: c };
    }), { disabled: !c || !!XP.sending[id] });
    const others = all.length > 1 || (!c && all.length);
    const more = others ? h('button', { class: 'linkish', type: 'button', 'data-xf': 'choose', 'aria-expanded': String(!!XP.choose[id]), onclick: () => { XP.choose[id] = !XP.choose[id]; paint(id); } }, 'Choose another') : null;
    const line = c ? pickLine(c, v) : ['There is no model RoundHouse can use for this yet. Start any chat model, then press Explain.', all.length ? ' Slower ones are under Choose another.' : ''];
    return [h('div', { class: 'xp-go' }, go_, h('p', { class: 'xp-line' }, line, more ? [' ', more] : null)), XP.choose[id] && all.length ? chooser(id, v) : null];
  }

  // ---- 2. the model's reading ----
  function modelPart(id, v, x) {
    const j = v.job, saved = v.saved && v.saved.explanation;
    const out = [h('h4', { class: 'xp-title' }, 'Explain what went wrong')];
    // what RoundHouse can tell by itself: something is missing from the engine's install
    const broke = v.incomplete && engineById(x.engine);
    if (broke) out.push(h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, `${broke.name}'s install is incomplete`), `In this run, ${v.incomplete}.`),
      btn('repair', 'primary', `Repair ${broke.name}…`, async () => { if (await repairEngine(broke)) go('engines'); })));
    const going = j && !/^(done|failed|cancelled)$/.test(j.state);
    if (going && j.kind === 'explain') out.push(progress(id, v, j));
    else {
      if (j && j.kind === 'explain' && j.state === 'failed') out.push(failure(id, v, j));
      if (saved) out.push(answer(id, v, x, saved), XP.choose[id] ? askPart(id, v, { again: true }) : null);
      else if (!(j && j.kind === 'explain' && j.state === 'failed')) out.push(askPart(id, v));
      else if (XP.choose[id]) out.push(askPart(id, v, { again: true }));
      if (j && j.kind === 'explain' && j.state === 'cancelled' && !saved) out.push(h('p', { class: 'hist-quiet', role: 'status' }, 'Cancelled.'));
    }
    out.push(offer(id, v));
    if (saved || (j && j.kind === 'followup')) out.push(followUp(id, v));
    out.push(h('p', { class: 'xp-private' }, PRIVATE));
    return out;
  }
  const STATES = { starting: (c, n) => `Starting ${n} on ${c}…`, loading: (c, n) => `Loading ${n} on ${c}…`, reading: (c, n) => `${n} is reading the log…`, answering: (c, n) => `${n} is answering…` };
  function progress(id, v, j) {
    const p = j.pick || pickOf(id, v) || {}; const n = (j.model && j.model.modelName) || p.modelName || 'The model', e = (j.model && j.model.engineName) || p.engineName || 'its engine';
    const live = XP.live[id] = h('div', { class: 'xp-stream', 'aria-live': 'polite', 'aria-atomic': 'false', 'aria-label': 'The answer as it is written' }, j.text || '');
    return h('div', { class: 'xp-progress' },
      h('p', { class: 'xp-state', role: 'status' }, h('span', { class: 'xp-spin', 'aria-hidden': 'true' }), (STATES[j.state] || STATES.reading)(e, n),
        j.state === 'loading' && p.loadMs != null ? ` It loaded in about ${dur(p.loadMs)} last time.` : '', j.busy ? ' It is answering another app too, so this may take longer.' : ''),
      j.text || j.state === 'answering' || j.state === 'reading' ? live : null,
      h('div', { class: 'hist-acts' }, btn('cancel', '', 'Cancel', attempt(async () => { await api(`explain/run/${encodeURIComponent(id)}/cancel`, 'POST'); }))));
  }
  function failure(id, v, j) {
    return h('div', { class: 'notice warn xp-fail', role: 'alert' }, h('div', { class: 'grow' },
      h('b', {}, 'The model could not explain it'), j.error || 'It stopped before it was done.',
      h('p', { class: 'xp-small' }, 'Ask again, or choose another model. What RoundHouse can tell by itself, above, does not need a model.'),
      j.text ? [h('div', { class: 'hist-label' }, 'What it wrote before it stopped'), h('div', { class: 'xp-stream' }, j.text)] : null,
      h('div', { class: 'hist-acts' }, btn('retry', 'primary', 'Ask again', () => reask(id, v), { disabled: !!XP.sending[id] }), btn('another', '', 'Choose another model', () => { XP.choose[id] = true; paint(id); }))));
  }
  async function reask(id, v) {
    const c = pickOf(id, v); if (!c) { XP.choose[id] = true; paint(id); return; }
    await sending(id, async () => {
      const { job } = await ask_(id, { pick: c.kind === 'running' ? { kind: 'running', instance: c.instance } : { kind: 'start', engine: c.engine, model: c.model }, start: c.kind === 'start' });
      v.job = { ...job, pick: c };
    });
  }
  // one request to ask at a time per run: the buttons that send one are off until it has an answer (a double click
  // never asks twice)
  async function sending(id, fn) {
    if (XP.sending[id]) return; XP.sending[id] = true; paint(id);
    try { await attempt(fn)(); } finally { XP.sending[id] = false; paint(id); if (XP.view[id] && XP.view[id].job && !/^(done|failed|cancelled)$/.test(XP.view[id].job.state)) follow(id); }
  }
  // a quoted line: "Show in the log" when it is really there, else said plainly
  const quote = (id, q, n) => h('li', { class: q.found ? '' : 'xp-missing' }, h('code', { class: 'mono' }, q.quote),
    h('div', { class: 'xp-lrow' }, q.found ? btn(`q:${n}`, 'quiet', 'Show in the log', () => window.SBHistory.showLine(id, q.log, q.offset, q.line))
      : h('span', { class: 'xp-miss' }, h('span', { 'aria-hidden': 'true' }, '! '), 'not found in the log')));
  function answer(id, v, x, e) {
    const p = e.parsed; const acts = e.actions || [];
    const plainText = p ? [`Most likely cause: ${p.cause}`, e.evidence.length ? `Lines it points to:\n${e.evidence.map(q => `> ${q.quote}${q.found ? '' : ' (not found in the log)'}`).join('\n')}` : '', p.steps.length ? `What to try:\n${p.steps.map((s, k) => `${k + 1}. ${s}`).join('\n')}` : '', p.sure ? `How sure: ${p.sure}` : ''].filter(Boolean).join('\n\n') : e.text;
    return h('div', { class: 'xp-answer' },
      p ? [h('div', { class: 'hist-label' }, 'Most likely cause'), h('p', { class: 'xp-cause' }, p.cause || '(it did not say)'),
        h('div', { class: 'hist-label' }, 'The lines it points to'),
        e.evidence.length ? h('ul', { class: 'xp-lines' }, e.evidence.map((q, n) => quote(id, q, n))) : h('p', { class: 'hist-quiet' }, 'It quoted no line from the log.'),
        p.steps.length ? [h('div', { class: 'hist-label' }, 'What to try'), h('ol', { class: 'xp-steps' }, p.steps.map((s, n) => h('li', {}, h('span', {}, s), actionBtn(id, x, acts[n], n))))] : null,
        p.sure ? [h('div', { class: 'hist-label' }, 'How sure'), h('p', {}, p.sure)] : null]
        : [h('div', { class: 'hist-label' }, 'What it said'), h('div', { class: 'xp-stream' }, e.text || '(nothing)'),
          e.evidence.length ? [h('div', { class: 'hist-label' }, 'The lines it quoted'), h('ul', { class: 'xp-lines' }, e.evidence.map((q, n) => quote(id, q, n)))] : null],
      e.cut ? h('p', { class: 'xp-small' }, e.cut) : null,
      e.complete === false ? h('p', { class: 'xp-small' }, 'Its answer may have been cut short.') : null,
      h('p', { class: 'xp-foot' }, `Read by ${e.model.modelName} on ${e.model.engineName} · ${short(e.ms)}. A model's reading of the log can be wrong: check the lines it points to.`),
      h('div', { class: 'hist-acts' }, btn('again', '', 'Ask again', () => reask(id, v), { disabled: !!XP.sending[id] }), btn('another', '', 'Ask another model', () => { XP.choose[id] = !XP.choose[id]; paint(id); }, { 'aria-expanded': String(!!XP.choose[id]) }),
        btn('copy', 'quiet', [icon(I.copy), 'Copy'], () => copy(plainText))));
  }

  // ---- the fixed list of things RoundHouse understands: each button only opens the screen for it ----
  const CTX = ['-c', '--ctx-size', '--n-ctx', '--context', '--context-size', '--contextsize', '--context-length', '--max-model-len', '--max-seq-len', '--max_seq_len', '--num-ctx', '--max-context', '--max-total-tokens'];
  function actionBtn(id, x, a, n) {
    if (!a) return null;
    const e = engineById(x.engine), model = S.lib.models.find(m => m.id === x.model), v = XP.view[id];
    const run = (label, fn, title) => btn(`act:${n}`, 'xp-act', label, attempt(fn), title ? { title } : {});
    if ((a.id === 'smaller-context' || a.id === 'change-settings') && e && model) {
      const values = { ...(x.values || {}) }; let note = 'with this run\'s settings';
      if (a.id === 'smaller-context') {
        const flag = Object.keys(values).find(k => CTX.includes(k));
        const d = v && v.diffs.find(y => y.what === 'Context length');
        const then = d && /^[\d,]+$/.test(d.then) ? +d.then.replace(/,/g, '') : null;
        const now = flag ? Number(String(values[flag]).replace(/,/g, '')) : NaN;
        // the length of the last time it worked, when that was smaller; else half, never below 512; else left to the person
        const to = !Number.isFinite(now) || now <= 0 ? null : then && then < now ? then : Math.floor(now / 2) >= 512 ? Math.floor(now / 2) : null;
        if (to) { values[flag] = String(to); note = `with a context length of ${to.toLocaleString('en-US')}`; }
        else note = 'with this run\'s settings: set a smaller context length there';
      }
      return run(a.id === 'smaller-context' ? 'Start again with a smaller context length…' : 'Start again with these settings changed…', async () => {
        // the run's settings as they were typed (the history shows a secret-looking value masked; the sheet needs the real one)
        const real = x.secret && window.SBHistory && window.SBHistory.realOf ? await window.SBHistory.realOf(x) : x;
        const filled = { ...(real.values || {}) }; for (const k of Object.keys(values)) if (CTX.includes(k)) filled[k] = values[k];
        XP.prefill = { model: model.id, engine: e.id, values: filled, extra: real.extra || '', note, until: Date.now() + 20000 };
        openRun(model, e.id, { from: 'again' });
      }, 'Opens the start sheet, filled in. Nothing starts until you press Start.');
    }
    if (a.id === 'free-memory') {
      const i = a.instance && S.status.instances.find(y => y.id === a.instance);
      return run(i ? `Show ${i.modelName} on the Running page…` : 'Show what is running…', () => { go('running'); if (i) requestAnimationFrame(() => setTimeout(() => {
        const card = [...document.querySelectorAll('.run-card')].find(c => (c.querySelector('h3') || {}).textContent === i.modelName);
        if (card) { card.scrollIntoView({ block: 'center', behavior: 'smooth' }); const stop = card.querySelector('.btn.danger'); if (stop) stop.focus({ preventScroll: true }); }
      }, 50)); }, 'Stopping a model frees its graphics memory. Nothing is stopped until you press Stop there.');
    }
    if ((a.id === 'reread-options' || a.id === 'update-engine') && e) {
      return run(a.id === 'reread-options' ? `Read ${e.name}'s settings again…` : `Update or repair ${e.name}…`, () => {
        go('engines'); requestAnimationFrame(() => setTimeout(() => {
          toggleEngine(e.id, { open: true });       // its buttons are in the opened line
          const card = document.querySelector(`.engine-card[data-hist-engine="${CSS.escape(e.id)}"]`); if (!card) return;
          card.scrollIntoView({ block: 'center', behavior: 'smooth' });
          const want = a.id === 'reread-options' ? /^Read settings again$/ : /update|repair|set it up|install/i;
          const b = [...card.querySelectorAll('button')].find(y => want.test(y.textContent.trim())); (b || card.querySelector('button')).focus({ preventScroll: true });
        }, 50));
      }, 'Opens the engine on the Engines page. Nothing changes until you press a button there.');
    }
    if (a.id === 'repair-engine' && e) return run(`Repair ${e.name}…`, async () => { if (await repairEngine(e)) go('engines'); }, 'Says first what it will download. Nothing changes until you press Repair there.');
    if (a.id === 'engine-setup' && e && model) return run(`Run ${e.name}'s one-time setup…`, () => setUpModel(e, model, ''), 'Asks first and shows the steps.');
    return null;
  }
  // the start sheet filled in with what the action chose, once it has read the engine's options (nothing starts by itself)
  HOOKS.modelSheet.push(({ model, st, apply }) => {
    const p = XP.prefill; if (!p || p.model !== model.id || Date.now() > p.until) return null;
    XP.prefill = null;
    const wait = (n = 0) => { if (st.engine && st.engine.id === p.engine && st.options && st.options.length) { apply(p.values, p.extra); toast(`Filled in ${p.note}. Check it, then press Start.`); } else if (n < 100) setTimeout(() => wait(n + 1), 150); };
    wait();
    return null;
  });

  // ---- a model started for this ----
  function offer(id, v) {
    const s = (v.started || []).find(m => m.run === id); if (!s) return null;
    return h('div', { class: 'notice xp-offer' }, h('div', { class: 'grow' },
      h('b', {}, `RoundHouse started ${s.modelName} for this.`),
      `If you do neither, it stops by itself after ${dur(s.idleMs)} without use through RoundHouse.`),
      h('div', { class: 'hist-acts' },
        btn('stop', '', 'Stop it', attempt(async () => { await api(`explain/started/${encodeURIComponent(s.id)}/stop`, 'POST'); toast(`${s.modelName} stopped`); await poll(); await load(id, true); })),
        btn('keep', '', 'Keep it running', attempt(async () => { await api(`explain/started/${encodeURIComponent(s.id)}/keep`, 'POST'); toast(`${s.modelName} keeps running. Stop it on the Running page when you are done.`); await load(id, true); }))));
  }

  // ---- follow-up questions ----
  // who answers a question: the model chosen under "Choose another", else the one that gave the explanation while it
  // runs, else RoundHouse's first choice. The line under the box names it, and the question goes to it and no other.
  const answerer = (id, v) => {
    if (XP.pick[id]) return pickOf(id, v);
    const was = v.saved && v.saved.explanation && v.saved.explanation.model && v.saved.explanation.model.instance;
    return v.choice.running.find(r => r.instance === was) || v.choice.best;
  };
  function followUp(id, v) {
    const turns = (v.saved && v.saved.turns) || []; const j = v.job;
    const going = j && j.kind === 'followup' && !/^(done|failed|cancelled)$/.test(j.state);
    const c = answerer(id, v); const all = allOf(v);
    const input = h('input', { class: 'field', type: 'text', maxlength: 1000, 'aria-label': 'Ask about this run', 'data-xf': 'q', placeholder: 'For example: why did it run out of memory?', value: XP.draft[id] || '',
      onkeydown: ev => { if (ev.key === 'Enter') { ev.preventDefault(); if (!going && !XP.sending[id]) send(); } } });
    const needsStart = !!c && c.kind === 'start';
    async function send() {
      const q = input.value.trim(); if (!q) { input.focus(); return; }
      const body_ = { question: q };
      if (!c) { toast('There is no model RoundHouse can use for this yet. Start any chat model first.', true); return; }
      body_.pick = c.kind === 'running' ? { kind: 'running', instance: c.instance } : { kind: 'start', engine: c.engine, model: c.model }; body_.start = c.kind === 'start';
      if (XP.sending[id]) return; XP.sending[id] = true; paint(id);
      try { const { job } = await ask_(id, body_); XP.draft[id] = ''; input.value = ''; v.job = { ...job, pick: c }; }
      catch (e) { toast(e.message, true); }
      finally { XP.sending[id] = false; paint(id); if (v.job && !/^(done|failed|cancelled)$/.test(v.job.state)) follow(id); }
    }
    const turnEl = t => h('div', { class: 'xp-turn' }, h('p', { class: 'xp-q' }, t.q),
      t.error ? h('p', { class: 'xp-miss' }, t.error) : h('div', { class: 'xp-stream' }, t.evidence && t.evidence.length ? t.a.split('\n').filter(l => !/^\s*>\s?\S/.test(l)).join('\n').trim() : t.a),
      t.evidence && t.evidence.length ? h('ul', { class: 'xp-lines' }, t.evidence.map((q, n) => quote(id, q, `${t.at}:${n}`))) : null,
      t.model ? h('p', { class: 'xp-small' }, `${t.model.modelName} on ${t.model.engineName}${t.ms ? ` · ${short(t.ms)}` : ''}`) : null);
    return h('div', { class: 'xp-follow' },
      h('div', { class: 'hist-label' }, 'Ask about this run'),
      turns.map(turnEl),
      going ? [h('p', { class: 'xp-q' }, j.question), progress(id, v, j)] : null,
      j && j.kind === 'followup' && j.state === 'failed' && !turns.some(t => t.at === j.at) ? h('p', { class: 'xp-miss' }, j.error) : null,
      h('div', { class: 'xp-askrow' }, input, btn('send', '', needsStart ? 'Start it and ask' : 'Ask', send, { disabled: going || !c || !!XP.sending[id] })),
      h('p', { class: 'xp-line' }, c ? pickLine(c, v) : 'There is no model RoundHouse can use for this yet. Start any chat model, then ask.',
        all.length > 1 || (!c && all.length) ? [' ', h('button', { class: 'linkish', type: 'button', 'data-xf': 'choose-q', 'aria-expanded': String(!!XP.choose[id]), onclick: () => { XP.choose[id] = !XP.choose[id]; paint(id); } }, 'Choose another')] : null));
  }
  // any other run: the follow-up box alone, behind a quiet button
  function quietAsk(id, v) {
    const open = !!XP.open[id];
    const toggle = h('button', { class: 'btn quiet', type: 'button', 'data-xf': 'open', 'aria-expanded': String(open), onclick: () => { XP.open[id] = !open; paint(id); if (!open) requestAnimationFrame(() => { const i = XP.els[id] && XP.els[id].querySelector('.xp-follow input'); if (i) i.focus(); }); } }, 'Ask about this run');
    if (!open) return h('div', { class: 'hist-acts' }, toggle);
    return [h('div', { class: 'hist-acts' }, toggle),
      XP.choose[id] ? chooser(id, v) : null, offer(id, v), followUp(id, v), h('p', { class: 'xp-private' }, PRIVATE)];
  }

  // ---- the slot in an opened run ----
  XP.run = {};
  (window.SBRunExtra = window.SBRunExtra || []).push((x, d) => {
    if (!x || x.how === 'running' || !d || d.error) return null;
    XP.run[x.id] = x;
    const failed = failedHow(x);
    let el = XP.els[x.id];
    if (!el) { el = XP.els[x.id] = h('section', { class: `xp${failed ? ' xp-failed' : ' xp-other'}`, 'aria-label': failed ? 'What went wrong' : 'Ask about this run' }); paint(x.id); }
    if (!XP.view[x.id] && !XP.loading[x.id]) load(x.id);
    // "See what happened" from a notice or the Running page: this part in view
    if (window.SBHistory && window.SBHistory.focusRun === x.id && failed) { window.SBHistory.focusRun = null; XP.scrollTo = x.id; if (XP.view[x.id]) setTimeout(() => inView(x.id), 150); }
    return el;
  });
  // what can read a log changes as models start and stop: the open blocks ask again (not while one is being explained)
  HOOKS.poll.push(st => {
    const sig = JSON.stringify((st.instances || []).filter(i => i.status === 'ready').map(i => i.id));
    if (sig === XP.sig) return; XP.sig = sig;
    for (const [id, el] of Object.entries(XP.els)) {
      if (!el.isConnected) { delete XP.els[id]; continue; }
      const j = XP.view[id] && XP.view[id].job; if (j && !/^(done|failed|cancelled)$/.test(j.state)) continue;
      load(id, true);
    }
  });
})();
