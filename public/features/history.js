// Run history: an engine card or a model on the Models page opens in place to show its last runs, one line each, newest
// first. A run opens in place too: why it ended in plain words, its numbers, the settings and command it was started
// with, and its logs (the last lines, with more on request). A model that ends by itself while the window is open gets
// a notice that leads to that run. The records come from lib/features/history.js.
(() => {
  const HS = { engine: null, model: null, run: null, data: {}, detail: {}, logs: {}, panels: {}, sum: null, sig: null, locks: new Map(), bootAt: Date.now(), real: {}, reveal: {}, copyAsk: {},
    seen: new Set((() => { try { return JSON.parse(sessionStorage.getItem('sb.histSeen') || '[]'); } catch { return []; } })()) };
  const PAGE = 10, TAIL = 8192;
  const keyOf = (kind, id) => `${kind}:${id}`;
  const WHY = {
    quit: ['RoundHouse quit', 'RoundHouse was quit, which stops every model it started.'],
    'make-room': ['to make room', 'RoundHouse stopped it to make room on the graphics card for another model an app asked for.'],
    idle: ['not used for a while', 'RoundHouse stopped it because no app had used it for a while.'],
    'not-ready-in-time': ['still loading after a long wait', 'An app asked for it and it was still loading after a long wait, so RoundHouse stopped it.'],
    'compare-done': ['comparison finished', 'It was started for a comparison and stopped when its turn was over.'],
    'test-done': ['test finished', 'It was started for a model test and stopped when the test was over.'],
    update: ['to update the engine', 'RoundHouse stopped it to update the engine, as you agreed.'],
    'vision-restart': ['to add its vision add-on', 'RoundHouse stopped it to start it again with its vision add-on.'],
    'explain-done': ['explanation finished', 'RoundHouse started it to explain why another run failed, and stopped it when that was over.'],
    'live-restart': ['to change its settings', 'RoundHouse stopped it to start it again with the settings you changed in Change settings.'],
    'add-engine-try': ['try finished', 'Add an engine started it once to try a new engine, and stopped it when the try was over.'],
    'add-engine-helper': ['question answered', 'Add an engine started it to ask it about a new engine\'s help text, and stopped it when it had answered.'],
    other: ['', 'RoundHouse stopped it.'],
  };
  const BY = { sheet: 'From the start sheet', 'one-click': 'With one click on the Models page', home: 'From Home', again: 'Started again from its run history',
    default: "As the engine's default model", ondemand: 'An app asked for it by name', assist: 'For Chat helpers', autostart: 'Automatically, when RoundHouse started',
    compare: 'For a comparison', tests: 'For a model test', explain: 'To explain why another run failed', live: 'Started again with the settings you changed', 'live-back': 'Started again with the settings it had, after changed settings did not come up', feature: 'By a RoundHouse feature', 'add-engine': 'To ask it about a new engine (Add an engine)', 'found-running': 'Already running when RoundHouse started', user: 'By you' };
  const byText = b => (!b ? 'Not recorded' : BY[b.from] || BY[b.by] || b.by);
  // how a run ended, as a short label and a kind for its colour (words always go with the colour)
  function howOf(r) {
    switch (r.how) {
      case 'running': return r.readyAt ? ['Running now', 'live'] : ['Loading', 'live'];
      case 'stopped-by-you': return ['Stopped by you', 'ok'];
      case 'stopped-by-roundhouse': { const w = (WHY[r.why] || WHY.other)[0]; return [`Stopped by RoundHouse${w ? `: ${w}` : ''}`, 'ok']; }
      case 'never-ready': return ['Never became ready', 'bad'];
      case 'ended-by-itself': return ['Ended by itself', 'bad'];
      case 'found-gone': return ['Found gone after RoundHouse was away', 'warn'];
      default: return ['Stopped', 'ok'];
    }
  }
  const pad = n => String(n).padStart(2, '0');
  function when(ms) {
    if (!ms) return '';
    const d = new Date(ms), now = new Date(), day = 864e5, t = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const start = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((start(now) - start(d)) / day);
    return diff === 0 ? `Today ${t}` : diff === 1 ? `Yesterday ${t}` : `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })} ${t}`;
  }
  const span = ms => { if (ms == null || ms < 0) return '—'; const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`; };
  const since = ms => { const m = (Date.now() - ms) / 60000; return m < 1 ? 'just now' : m < 60 ? `${Math.round(m)} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
  const speed = v => (v == null ? null : `${v >= 100 ? Math.round(v) : (+v).toFixed(1)} tokens/s`);
  const lasted = r => (r.how === 'running' ? (r.readyAt ? `running ${span(Date.now() - r.startedAt)}` : 'loading') : r.endedAt ? `ran ${span(r.endedAt - r.startedAt)}` : null);
  const tokens = r => r.tokensIn + r.tokensOut;

  // ---- data ----
  async function load(kind, id, older) {
    const k = keyOf(kind, id), d = HS.data[k];
    if (d && d.loading) return;
    const before = older && d && d.rows.length ? `&before=${d.rows[d.rows.length - 1].startedAt}` : '';
    HS.data[k] = { ...(d || { rows: [] }), loading: true, error: null };
    try {
      const r = await api(`history/${kind}/${encodeURIComponent(id)}?limit=${PAGE}${before}`);
      // a refresh keeps as many rows as were shown ("Show older" may have added some)
      let rows = r.runs;
      if (older) rows = [...d.rows, ...r.runs];
      else if (d && d.rows.length > PAGE) { const more = await api(`history/${kind}/${encodeURIComponent(id)}?limit=${Math.min(50, d.rows.length)}`); rows = more.runs; r.more = more.more; }
      HS.data[k] = { rows, more: r.more, summary: r.summary, loading: false };
    } catch (e) { HS.data[k] = { ...(d || { rows: [] }), loading: false, error: e.message }; }
    paint(kind, id);
  }
  async function loadDetail(id) {
    try { HS.detail[id] = await api(`history/run/${encodeURIComponent(id)}`); }
    catch (e) { HS.detail[id] = { error: e.message }; }
    const d = HS.detail[id];
    for (const l of (d && d.logs) || []) if (!l.gone && !HS.logs[`${id}:${l.index}`]) loadLog(id, l.index);
    repaintOpen();
  }
  async function loadLog(id, n, more) {
    const k = `${id}:${n}`, was = HS.logs[k];
    if (was && was.loading) return;
    HS.logs[k] = { ...(was || { text: '' }), loading: true };
    try {
      const r = await api(`history/run/${encodeURIComponent(id)}/log/${n}?max=${TAIL}${more && was ? `&before=${was.start}` : ''}`);
      HS.logs[k] = { text: more && was ? r.text + was.text : r.text, start: r.start, end: more && was ? was.end : r.end, atEnd: more && was ? was.atEnd !== false : true, more: r.more, loading: false, toEnd: !more,
        ...(more && was && was.mark ? { mark: was.mark } : {}) };   // the last lines in view, until "Show more" brings earlier ones
    } catch (e) { HS.logs[k] = { ...(was || { text: '' }), loading: false, error: e.message }; }
    repaintOpen();
  }
  const loadSummary = async () => { try { HS.sum = await api('history/summary'); } catch { /* the cards show without it */ } };
  // the open panels drawn again with what is known now
  function repaintOpen() { if (HS.engine) paint('engine', HS.engine); if (HS.model) paint('model', HS.model); }

  // ---- drawing ----
  function paint(kind, id) {
    const el = HS.panels[keyOf(kind, id)];
    if (!el || !el.isConnected) return;
    // what had the keyboard's focus inside the panel has it again after the panel is drawn anew
    const a = document.activeElement, fk = a && el.contains(a) && a.dataset ? a.dataset.focus : null;
    put(el, panelBody(kind, id));
    if (fk) { const b = el.querySelector(`[data-focus="${CSS.escape(fk)}"]`); if (b) b.focus(); }
    toEnd(el);
  }
  const toEnd = el => { for (const pre of el.querySelectorAll('.hist-tail[data-log]')) {
    const st = HS.logs[pre.dataset.log]; if (!st) continue;
    const hit = st.mark && pre.querySelector('mark');
    if (hit) { pre.scrollTop = Math.max(0, hit.offsetTop - pre.clientHeight / 3); if (st.jump) { st.jump = false; pre.focus({ preventScroll: true }); pre.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } }
    else if (st.toEnd) pre.scrollTop = pre.scrollHeight;
  } };
  // the text of a log with one line marked: the occurrence nearest to where the line starts in the file
  // A line written over itself with carriage returns (progress counters) is found by its last part, as a terminal shows it.
  function marked(st) {
    const want = String(st.mark.text || '').trim(); if (!want) return st.text;
    const near = st.mark.offset - (st.start || 0); let best = -1, len = want.length;
    const closer = i => best < 0 || Math.abs(i - near) < Math.abs(best - near);
    for (let i = st.text.indexOf(want); i >= 0; i = st.text.indexOf(want, i + 1)) if (closer(i)) best = i;
    if (best < 0) {
      let at = 0;
      for (const line of st.text.split('\n')) {
        const cut = line.lastIndexOf('\r', line.replace(/\r+$/, '').length - 1);
        const last = cut >= 0 ? line.slice(cut + 1).replace(/\r+$/, '') : '';
        const k = last.indexOf(want);
        if (cut >= 0 && k >= 0 && closer(at)) { best = at + cut + 1 + k; len = want.length; }
        at += line.length + 1;
      }
    }
    if (best < 0) return st.text;
    return [st.text.slice(0, best), h('mark', { class: 'hist-hit' }, st.text.slice(best, best + len)), st.text.slice(best + len)];
  }
  function panel(kind, id, name) {
    const k = keyOf(kind, id);
    const el = h('div', { class: `hist-panel hist-${kind}`, id: `hist-${kind}-${btoa(unescape(encodeURIComponent(id))).replace(/[^\w]/g, '')}`, role: 'region', 'aria-label': `Last runs of ${name}` });
    HS.panels[k] = el;
    put(el, panelBody(kind, id)); requestAnimationFrame(() => toEnd(el));
    if (!HS.data[k]) load(kind, id);
    return el;
  }
  function panelBody(kind, id) {
    const k = keyOf(kind, id), d = HS.data[k];
    const thing = kind === 'engine' ? engineById(id) : S.lib.models.find(m => m.id === id);
    const name = (thing && thing.name) || id;
    if (!d || (d.loading && !d.rows.length && !d.summary)) return h('p', { class: 'hist-quiet', role: 'status' }, 'Reading its runs…');
    if (d.error && !d.rows.length) return h('div', { class: 'notice warn' }, d.error);
    const settingsBtn = kind === 'model' && thing && typeof openAnswers === 'function' ? h('button', { class: 'btn quiet', title: 'Every start setting for this model on each engine, and how it answers', onclick: () => openAnswers(thing) }, 'Settings') : null;
    const withBtn = kind === 'model' && thing && typeof settingsStartBtn === 'function' ? settingsStartBtn(thing, (pickEngine(thing) || { engine: {} }).engine.id, { text: true })
      : kind === 'engine' && thing && !thing.broken && typeof openStartup === 'function' ? h('button', { class: 'btn quiet', onclick: () => openStartup(thing) }, 'Startup settings') : null;
    if (!d.rows.length) return [h('p', { class: 'hist-empty' }, kind === 'engine' ? `No runs yet. Start a model on ${name} and it shows here.` : 'No runs yet. Start it on any engine and it shows here.'),
      settingsBtn || withBtn ? h('div', { class: 'hist-foot' }, withBtn, settingsBtn) : null];
    const s = d.summary || {};
    const bits = [s.tried ? `${s.worked} of ${s.tried} start${s.tried === 1 ? '' : 's'} worked` : null, s.loadMs != null ? `loads in about ${span(s.loadMs)}` : null,
      s.tps != null ? `about ${speed(s.tps)}` : null, s.lastAt ? `last used ${since(s.lastAt)}` : null].filter(Boolean);
    return [
      h('p', { class: 'hist-sum' }, bits.join(' · '), s.crashed ? [' · ', h('span', { class: 'hist-how bad' }, `${s.crashed} ended by ${s.crashed === 1 ? 'itself' : 'themselves'}`)] : null),
      h('div', { class: 'hist-rows' }, d.rows.map(r => runRow(kind, r))),
      h('div', { class: 'hist-foot' },
        d.more ? h('button', { class: 'btn quiet', disabled: d.loading, onclick: () => load(kind, id, true) }, d.loading ? 'Reading…' : 'Show older') : null,
        kind === 'model' && window.SBPerf ? h('button', { class: 'btn quiet', title: 'Charts of every run of this model, and comparisons', onclick: () => window.SBPerf.open(id) }, 'Performance charts') : null,
        withBtn, settingsBtn,
        h('span', { class: 'grow' }),
        h('button', { class: 'btn quiet danger-text', onclick: attempt(() => clear(kind, id, name)) }, 'Clear history')),
    ];
  }
  async function clear(kind, id, name) {
    if (!await ask({ title: `Clear the run history of ${name}?`, text: 'The records of its runs go: how each one went and how it ended. The log files stay where they are, and a run still going is kept.', action: 'Clear history', danger: true })) return;
    const r = await api(`history/${kind}/${encodeURIComponent(id)}`, 'DELETE');
    toast(r.cleared ? `Cleared ${r.cleared} run${r.cleared === 1 ? '' : 's'}` : 'Nothing to clear');
    HS.run = null; await loadSummary(); await load(kind, id);
  }
  function runRow(kind, r) {
    const [label, tone] = howOf(r); const open = HS.run === r.id;
    const parts = kind === 'engine'
      ? [when(r.startedAt), r.modelName, lasted(r), speed(r.tps), r.requests ? `${r.requests} request${r.requests === 1 ? '' : 's'}, ${count(tokens(r))} tokens` : null]
      : [when(r.startedAt), `with ${r.engineName}`, speed(r.tps), tokens(r) ? `${count(tokens(r))} tokens` : null, lasted(r)];
    const btn = h('button', { class: `hist-row${open ? ' on' : ''}`, type: 'button', 'aria-expanded': String(open), onclick: () => { HS.run = open ? null : r.id; if (!open && !HS.detail[r.id]) loadDetail(r.id); repaintOpen(); focusRow(r.id); } },
      h('span', { class: 'hist-line' }, parts.filter(Boolean).flatMap((x, n) => [n ? ' · ' : '', x === r.modelName ? nameEl(x) : x])),
      h('span', { class: `hist-how ${tone}` }, tone === 'bad' ? h('span', { class: 'hist-mark', 'aria-hidden': 'true' }, '!') : null, label));
    btn.dataset.run = r.id; btn.dataset.focus = `run:${r.id}`;
    return open ? [btn, detail(r)] : btn;
  }
  const focusRow = id => requestAnimationFrame(() => { const b = document.querySelector(`.hist-row[data-run="${CSS.escape(id)}"]`); if (b) b.focus(); });

  function detail(r) {
    const d = HS.detail[r.id];
    if (!d) return h('div', { class: 'hist-detail' }, h('p', { class: 'hist-quiet', role: 'status' }, 'Reading this run…'));
    if (d.error) return h('div', { class: 'hist-detail' }, h('div', { class: 'notice warn' }, d.error));
    const x = d.run, e = engineById(x.engine), model = S.lib.models.find(m => m.id === x.model);
    const end = x.end || {}, est = 'Measured every few seconds while it ran, as the graphics card and Windows report it: an estimate.';
    const why = x.how === 'ended-by-itself' ? [h('b', { class: 'hist-how bad' }, h('span', { class: 'hist-mark', 'aria-hidden': 'true' }, '!'), 'It ended by itself.'), ' ', end.reason || x.reason || 'The engine gave no reason.']
      : x.how === 'never-ready' ? [h('b', { class: 'hist-how bad' }, h('span', { class: 'hist-mark', 'aria-hidden': 'true' }, '!'), 'It never became ready.'), ' ', end.reason || x.reason || 'The engine gave no reason.']
      : x.how === 'found-gone' ? [h('b', {}, 'It ended while RoundHouse was not running.'), ' ', end.reason || '']
      : x.how === 'stopped-by-you' ? 'You stopped it.'
      : x.how === 'stopped-by-roundhouse' ? (WHY[x.why] || WHY.other)[1]
      : x.how === 'running' ? (x.readyAt ? 'It is running now.' : 'It is loading now.') : 'It was stopped.';
    const row = (dt, dd, title) => (dd == null || dd === '' ? null : [h('dt', {}, dt), h('dd', title ? { title } : {}, dd)]);
    const ctxBits = [x.ctxSet ? `${kctx(x.ctxSet)} set` : null, x.reported && x.reported.context != null ? `${kctx(x.reported.context)} reported by the engine` : d.ctxEngine ? `${kctx(d.ctxEngine)} by the engine's log` : null, x.ctxUsed ? `largest request used ${count(x.ctxUsed)}` : null].filter(Boolean);
    // A value that looks like a key, token or password comes masked ("secret": true); the real ones are asked for on
    // their own, only for Show, Start again and a confirmed Copy command.
    const shown = x.secret && HS.reveal[x.id] && HS.real[x.id] ? { ...x, ...HS.real[x.id] } : x;
    const quoteCmd = c => c.map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
    const values = Object.entries(shown.values || {}).filter(([, v]) => v !== '' && v != null && v !== false).map(([k, v]) => (v === true ? k : `${k} ${v}`));
    const live = S.status.instances.some(i => i.engine === x.engine && i.model === x.model && (i.status === 'starting' || i.status === 'ready'));
    const again = e && e.found && model && !live ? h('button', { class: 'btn', onclick: attempt(async ev => {
      ev.currentTarget.disabled = true;
      const real = await realOf(x);
      const res = await api('launch', 'POST', { engine: x.engine, model: x.model, values: real.values || {}, extra: real.extra || '', from: 'again' });
      for (const w of (res && res.warnings) || []) toast(w, true);
      toast(`Starting ${model.name} with ${e.name}`); await poll();
    }) }, 'Start again with these settings') : null;
    return h('div', { class: 'hist-detail' },
      h('p', { class: 'hist-why' }, why),
      end.detail ? [h('div', { class: 'hist-label' }, "The engine's last words"), h('pre', { class: 'why-detail mono' }, end.detail)] : null,
      // what other features add to an opened run (public/features/explain.js: what went wrong)
      (window.SBRunExtra || []).map(f => { try { return f(x, d); } catch (err) { console.error('A feature failed in an opened run:', err); return null; } }),
      h('dl', { class: 'hist-facts' },
        row('Asked for', when(x.startedAt)), row('How', byText(x.startedBy)),
        row('Ready after', x.loadMs != null ? span(x.loadMs) : x.how === 'running' ? null : 'never', 'From the start until the engine answered that it was ready'),
        row('Ran for', x.endedAt ? span(x.endedAt - x.startedAt) : x.readyAt ? `${span(Date.now() - x.startedAt)} so far` : null),
        row('Ended', x.endedAt ? when(x.endedAt) : null), row('Exit code', end.exitCode != null ? String(end.exitCode) : null, 'The number the engine ended with. Most engines end with 1 when they are stopped, too.'),
        row('Engine', [x.engineName, x.engineVersion ? ` ${x.engineVersion}` : ''].join('')), row('Program', x.engineExe ? h('span', { class: 'mono' }, x.engineExe) : null),
        row('Model', x.modelFile ? h('span', { class: 'mono' }, x.modelFile) : x.modelName), row('Port', x.port ? String(x.port) : null),
        row('Requests', x.requestCount ? `${x.requestCount} answered${x.failedCount ? `, ${x.failedCount} failed` : ''}` : 'None through RoundHouse', 'Requests through RoundHouse\'s shared address. Requests sent straight to the engine\'s own port are not seen.'),
        row('Tokens', x.tokensIn || x.tokensOut ? `${count(x.tokensIn)} read, ${count(x.tokensOut)} written` : null, 'As the engine reported them. A streamed answer is counted only when the app asked for its counts.'),
        row('Speed', x.tps != null ? `${speed(x.tps)} typical, ${speed(x.avgTps ?? x.tps)} average, ${speed(x.bestTps)} best` : null, 'Tokens written per second while each answer arrived. An answer that came back in one piece counts its whole time, so reading the prompt is in it.'),
        row('Context', ctxBits.length ? ctxBits.join(' · ') : null, 'The context length it was started with, what the engine says it uses (asked once it was ready, else read from its log), and the most tokens one request used (prompt and answer).'),
        row('', x.reported && x.asked && x.asked.context != null && x.asked.context !== x.reported.context ? readbackLine({ ...x, engineName: x.engineName || (e && e.name) || x.engine }) : null),
        row('Graphics memory', x.peakVramMb != null ? `about ${mb(x.peakVramMb)} at most${x.shared ? ', with another model loaded too' : ''}` : null, est),
        row('Memory', x.peakRamMb != null ? `about ${mb(x.peakRamMb)} at most` : null, `${est}${x.viaVm ? ' For an engine in WSL or Docker, only the part on Windows.' : ''}`)),
      values.length || x.command ? [h('div', { class: 'hist-label' }, 'Settings and command',
          x.secret ? [' ', h('button', { class: 'linkish', type: 'button', 'data-focus': `reveal:${x.id}`, 'aria-pressed': String(!!HS.reveal[x.id]),
            title: 'A value that looks like a key, token or password is hidden', onclick: attempt(async () => { if (!HS.reveal[x.id]) await realOf(x); HS.reveal[x.id] = !HS.reveal[x.id]; repaintOpen(); }) }, HS.reveal[x.id] ? 'Hide' : 'Show')] : null),
        values.length ? h('div', { class: 'hist-values' }, values.map(v => h('code', { class: 'mono' }, v))) : null,
        shown.extra ? h('div', { class: 'hist-values' }, h('code', { class: 'mono' }, shown.extra)) : null,
        shown.command ? h('pre', { class: 'hist-cmd mono' }, quoteCmd(shown.command)) : null] : null,
      h('div', { class: 'hist-acts' }, again, x.command ? h('button', { class: 'btn quiet', 'data-focus': `copycmd:${x.id}`, onclick: attempt(async () => {
        if (!x.secret) return copy(quoteCmd(x.command));
        HS.copyAsk[x.id] = true; repaintOpen();
      }) }, icon(I.copy), 'Copy command') : null),
      x.secret && HS.copyAsk[x.id] ? h('div', { class: 'notice warn', role: 'alert' }, h('div', { class: 'grow' }, 'This command contains a secret (a key, token or password). Copying it puts the secret on the clipboard.'),
        h('div', { class: 'hist-acts' },
          h('button', { class: 'btn', 'data-focus': `copyyes:${x.id}`, onclick: attempt(async () => { const real = await realOf(x); HS.copyAsk[x.id] = false; repaintOpen(); copy(quoteCmd(real.command || x.command)); }) }, 'Copy with the secret'),
          h('button', { class: 'btn quiet', onclick: () => { HS.copyAsk[x.id] = false; repaintOpen(); } }, 'Cancel'))) : null,
      (d.logs || []).map(l => logBox(x, l)));
  }
  function logBox(x, l) {
    const k = `${x.id}:${l.index}`, st = HS.logs[k] || {};
    const title = l.kind === 'roundhouse' ? "RoundHouse's log for this start" : `${x.engineName}'s own log`;
    const act = (what, label) => h('button', { class: 'btn quiet', 'data-focus': `${what}:${k}`, onclick: attempt(async () => { await api(`history/run/${encodeURIComponent(x.id)}/log/${l.index}/${what}`, 'POST'); }) }, label);
    return h('div', { class: 'hist-log' },
      h('div', { class: 'hist-log-head' }, h('b', {}, title), h('span', { class: 'mono grow', title: l.path }, l.name)),
      l.gone ? h('p', { class: 'hist-quiet' }, l.note)
        : [st.error ? h('div', { class: 'notice warn' }, st.error) : null,
          st.more ? h('button', { class: 'btn quiet hist-more', 'data-focus': `more:${k}`, disabled: st.loading, onclick: () => loadLog(x.id, l.index, true) }, st.loading ? 'Reading…' : 'Show more') : null,
          h('pre', { class: 'log hist-tail', 'data-log': k, tabindex: 0, 'aria-label': st.mark ? `${title}, around the line shown` : `${title}, last lines` }, st.text != null ? (st.text ? (st.mark ? marked(st) : st.text) : '(nothing was written during this run)') : 'Reading…'),
          st.atEnd === false ? h('button', { class: 'btn quiet hist-more', 'data-focus': `end:${k}`, onclick: () => loadLog(x.id, l.index) }, 'Show the last lines') : null,
          h('div', { class: 'hist-acts' }, h('button', { class: 'btn quiet', 'data-focus': `copy:${k}`, disabled: !st.text, onclick: () => copy(st.text || '') }, icon(I.copy), 'Copy'), act('open', 'Open the full log'), act('reveal', 'Show in folder'))]);
  }

  // ---- engine cards ----
  // Opening one card makes only that card taller: the others in its grid keep the height they had, so nothing beside it moves.
  function lock(card) {
    const grid = card.parentElement; if (!grid) return;
    for (const c of grid.children) if (c !== card) { c.style.minHeight = `${c.offsetHeight}px`; c.dataset.histLock = '1'; if (c.dataset.histEngine) HS.locks.set(c.dataset.histEngine, c.offsetHeight); }
  }
  function unlock() { HS.locks.clear(); for (const c of document.querySelectorAll('[data-hist-lock]')) { c.style.minHeight = ''; delete c.dataset.histLock; } }
  const cardOf = id => document.querySelector(`.engine-card[data-hist-engine="${CSS.escape(id)}"]`);
  function redrawEngine(id, focus) {
    const old = cardOf(id), e = engineById(id); if (!old || !e) return;
    const fresh = engineCard(e); old.replaceWith(fresh);
    if (focus) { const t = fresh.querySelector('.hist-toggle'); if (t) t.focus(); }
  }
  function toggleEngine(id, focus) {
    const was = HS.engine; unlock();
    HS.engine = was === id ? null : id; HS.run = null;
    if (was && was !== id) redrawEngine(was);
    if (HS.engine) { const c = cardOf(id); if (c) lock(c); HS.data[keyOf('engine', id)] = null; }
    redrawEngine(id, focus);
  }
  const strip = s => {
    if (!HS.sum) return '';
    if (!s || !s.runs) return 'None yet';
    const bad = s.lastHow === 'ended-by-itself' || s.lastHow === 'never-ready';
    return [`${s.runs} recorded · last ${since(s.lastAt)}`, bad ? h('span', { class: 'hist-how bad' }, h('span', { class: 'hist-mark', 'aria-hidden': 'true' }, '!'), s.lastHow === 'ended-by-itself' ? 'Last one ended by itself' : 'Last one never became ready') : null];
  };
  HOOKS.engineCardEl.push((e, card) => {
    const open = HS.engine === e.id;
    card.dataset.histEngine = e.id; card.classList.add('hist-card'); card.classList.toggle('hist-open', open);
    if (HS.locks.has(e.id)) { card.style.minHeight = `${HS.locks.get(e.id)}px`; card.dataset.histLock = '1'; }
    const p = open ? panel('engine', e.id, e.name) : null;
    const toggle = h('button', { class: 'hist-toggle', type: 'button', 'aria-expanded': String(open), ...(p ? { 'aria-controls': p.id } : {}), onclick: ev => { ev.stopPropagation(); toggleEngine(e.id, true); } },
      icon(I.chev), h('b', {}, 'Last runs'), h('span', { class: 'hist-strip' }, strip(HS.sum && HS.sum.engines[e.id])));
    card.append(toggle); if (p) card.append(p);
    // a click on the card itself (not on a button, a link, a field, or the runs) opens or closes it
    card.addEventListener('click', ev => {
      if (ev.target.closest('button, a, input, select, textarea, label, summary, [role="button"], .hist-panel, .facts dd.mono') || String(getSelection() || '')) return;
      toggleEngine(e.id, false);
    });
  });

  // ---- model rows ----
  const rowOf = id => document.querySelector(`.model-row[data-hist-model="${CSS.escape(id)}"]`);
  function redrawModel(id, focus) {
    const old = rowOf(id), m = S.lib.models.find(x => x.id === id); if (!old || !m) return;
    const next = old.nextElementSibling; if (next && next.classList.contains('hist-panel')) next.remove();
    const [row, extra] = modelRow(m); old.replaceWith(row); if (extra) row.after(...[extra].flat(Infinity).filter(Boolean));
    if (focus) row.focus();
  }
  HOOKS.modelRowEl.push((m, row) => {
    const open = HS.model === m.id;
    row.dataset.histModel = m.id; row.setAttribute('aria-expanded', String(open)); row.setAttribute('aria-label', `${m.name}: last runs`);
    row.classList.toggle('hist-open', open);
    if (!open) return null;
    const p = panel('model', m.id, m.name); row.setAttribute('aria-controls', p.id);
    return p;
  });
  // the real settings and command of a run (asked for on their own; kept while the window is open)
  async function realOf(x) {
    if (!x.secret) return x;
    return HS.real[x.id] || (HS.real[x.id] = await api(`history/run/${encodeURIComponent(x.id)}/secrets`));
  }
  window.SBHistory = {
    realOf: x => realOf(x),
    toggleModel: m => { const was = HS.model; HS.model = was === m.id ? null : m.id; HS.run = null; if (HS.model) HS.data[keyOf('model', m.id)] = null; if (was && was !== m.id) redrawModel(was); redrawModel(m.id, true); },
    // a line of a run's log marked and scrolled into view; the part of the log around it is read when it is not shown
    showLine: async (id, n, offset, text) => {
      const k = `${id}:${n}`; let st = HS.logs[k];
      if (!st || st.text == null || st.start == null || offset < st.start || (st.end != null && offset >= st.end)) {
        try { const r = await api(`history/run/${encodeURIComponent(id)}/log/${n}?max=16384&before=${offset + 4096}`); st = { text: r.text, start: r.start, end: r.end, more: r.more, atEnd: r.end >= r.to, loading: false }; }
        catch (e) { toast(e.message, true); return; }
      }
      HS.logs[k] = { ...st, mark: { offset, text }, toEnd: false, jump: true };
      repaintOpen();
    },
    repaint: () => repaintOpen(),
    // the engine's card with this run open in it (from a notice, or the Running page); "See what happened" brings the
    // part that says what went wrong into view (public/features/explain.js)
    show: (engine, run) => {
      window.SBHistory.focusRun = run;
      const prev = HS.engine; unlock(); HS.engine = null; HS.run = null;
      if (S.view !== 'engines') go('engines'); else if (prev) redrawEngine(prev);
      // opened once the page is drawn closed, so the cards beside it keep the height they have
      requestAnimationFrame(() => {
        if (!cardOf(engine)) { toast('That engine is not on the Engines page any more.', true); return; }
        toggleEngine(engine, false); HS.run = run; loadDetail(run);
        const c = cardOf(engine); if (c) c.scrollIntoView({ block: 'start', behavior: 'smooth' });
      });
    },
  };

  // ---- notices: a model that ended by itself while the window was open ----
  const notices = () => document.getElementById('hist-notices') || document.body.appendChild(h('div', { id: 'hist-notices', class: 'hist-notices', 'aria-live': 'assertive' }));
  function notice(x) {
    HS.seen.add(x.id); try { sessionStorage.setItem('sb.histSeen', JSON.stringify([...HS.seen].slice(-50))); } catch { /* this page only */ }
    const box = h('div', { class: 'hist-notice', role: 'alert' },
      h('b', {}, h('span', { class: 'hist-mark', 'aria-hidden': 'true' }, '!'), x.how === 'never-ready' ? `${x.modelName} did not start on ${x.engineName}` : `${x.modelName} on ${x.engineName} ended by itself`),
      x.reason ? h('p', {}, x.reason) : null,
      h('div', { class: 'hist-acts' },
        h('button', { class: 'btn primary', onclick: () => { box.remove(); window.SBHistory.show(x.engine, x.id); } }, 'See what happened'),
        h('button', { class: 'btn quiet', onclick: () => box.remove() }, 'Dismiss')));
    notices().append(box);
  }
  // the Running page: an ended model leads to its run too
  HOOKS.runningCard.push(i => (i.status === 'failed' || i.status === 'stopped'
    ? h('button', { class: 'btn', title: 'Its run in the engine\'s history: why it ended, its numbers and its logs', onclick: () => window.SBHistory.show(i.engine, i.id) }, 'See what happened') : null));

  HOOKS.poll.push(async st => {
    const f = st.features && st.features.history; if (!f) return;
    for (const x of f.ended || []) if (!HS.seen.has(x.id) && x.endedAt >= HS.bootAt - 5000) notice(x);
    if (f.sig === HS.sig) return;
    HS.sig = f.sig; await loadSummary();
    for (const t of document.querySelectorAll('.engine-card[data-hist-engine] .hist-strip')) { const id = t.closest('.engine-card').dataset.histEngine; put(t, strip(HS.sum && HS.sum.engines[id])); }
    if (HS.engine) load('engine', HS.engine);
    if (HS.model) load('model', HS.model);
    if (HS.run && HS.detail[HS.run]) loadDetail(HS.run);
  });
  HOOKS.boot.push(() => { loadSummary().then(() => { if (S.view === 'engines' && !sheetClose) renderMain(); }); });
})();
