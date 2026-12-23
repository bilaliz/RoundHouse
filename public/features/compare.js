// The Compare page: one prompt on one model with several engines, one at a time, measured on the server.
(() => {
  const C = { rows: [], settings: 'saved', prompt: 'story', text: '', maxTokens: null, prompts: null, run: null, runs: null, saved: {}, wasRunning: null };
  const at = NAV.findIndex(n => n[0] === 'chat');
  NAV.splice(at < 0 ? NAV.length : at + 1, 0, ['compare', 'Compare']);
  I.compare = 'M6 20V10|M12 20V4|M18 20v-6';

  const many = n => Number(n || 0).toLocaleString('en-US');
  const secs = ms => (ms == null ? '—' : ms < 100 ? `${Math.max(1, ms)} ms` : ms < 60000 ? `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s` : clock(ms));
  // the engines that can run this model as a chat model, and the models that have one (public/features/media-kinds.js)
  const usable = m => enginesFor(m).filter(e => e.found && !e.broken && window.SBMediaKinds.canChat(null, m, e));
  const chatModels = () => S.lib.models.filter(m => m.category === 'chat' && window.SBMediaKinds.chatModel(m) && usable(m).length);
  const STATE = { waiting: 'Waiting', starting: 'Loading the model', warming: 'Warming up', measuring: 'Measuring', stopping: 'Stopping it again', done: 'Done', failed: 'Did not finish', cancelled: 'Cancelled' };

  // what "saved settings" means for one model on one engine: what Start would use now
  async function savedFor(e, m) {
    const key = `${e.id}::${m.id}`; if (C.saved[key]) return C.saved[key];
    try {
      const r = await api(`engines/${e.id}/options?model=${encodeURIComponent(m.id)}`);
      const s = r.start || r.last || r.defaults; const label = f => { const o = (r.options || []).find(x => x.flag === f || (x.aliases || []).includes(f)); const names = o ? [o.flag, ...(o.aliases || [])] : [f];
        return ((r.featured || []).find(x => names.includes(x.flag)) || {}).label || prettyFlag(f); };
      const vals = s ? Object.entries(s.values || {}) : [];
      C.saved[key] = { from: r.last ? 'last' : r.defaults ? 'default' : null, text: vals.length ? vals.map(([f, v]) => (v === true ? label(f) : `${label(f)} ${v}`)).join(', ') : '' };
    } catch { C.saved[key] = { from: null, text: '' }; }
    return C.saved[key];
  }

  async function loadRuns() { try { const r = await api('compare/runs'); C.runs = r.runs; C.wasRunning = r.running; if (r.running && (!C.run || C.run.id === r.running)) await openRun(r.running, true); } catch (e) { toast(e.message, true); } }
  async function openRun(id, quiet) {
    try { C.run = (await api(`compare/runs/${id}`)).run; } catch (e) { if (!quiet) toast(e.message, true); C.run = null; }
    if (S.view === 'compare') renderMain();
  }

  // ---- setting up a comparison ----
  function setup() {
    if (!C.prompts) { api('compare/prompts').then(r => { C.prompts = r.prompts; C.lengths = r.lengths; if (S.view === 'compare' && !C.run) renderMain(); }).catch(() => {}); }
    const models = chatModels();
    if (!models.length) return h('div', { class: 'card empty' }, h('h3', {}, 'Nothing to compare yet'), h('p', {}, 'Compare needs a chat model and an engine that can run it.'), h('button', { class: 'btn primary', onclick: () => go('models') }, 'Choose a model'));
    if (!C.rows.length) { const run = live().find(i => i.status === 'ready'); const m = (run && models.find(x => x.id === run.model)) || null; C.rows.push({ model: m ? m.id : '', engines: new Set(m ? usable(m).map(e => e.id) : []) }); }

    const pairsEl = h('div', {}); const sumEl = h('div', { class: 'grow', 'aria-live': 'polite' }); const runBtn = h('button', { class: 'btn primary big', onclick: attempt(start) }, 'Run comparison');
    const countPairs = () => C.rows.reduce((n, r) => n + (r.model ? r.engines.size : 0), 0);
    const refresh = () => { const n = countPairs(); runBtn.disabled = n < 1; runBtn.textContent = n > 1 ? `Compare ${n} engines` : n === 1 ? 'Measure 1 engine' : 'Run comparison';
      put(sumEl, !C.rows.some(r => r.model) ? 'Choose a model first.' : n < 1 ? 'Choose at least one engine.' : 'You can close the window while it runs.'); };

    const rowEl = (r, k) => {
      const m = S.lib.models.find(x => x.id === r.model);
      const pick = h('select', { class: 'field cmp-model', 'aria-label': 'Model', onchange: e => { r.model = e.target.value; const mm = S.lib.models.find(x => x.id === r.model); r.engines = new Set(mm ? usable(mm).map(x => x.id) : []); paintPairs(); } },
        h('option', { value: '' }, 'Choose a model'), models.map(x => h('option', { value: x.id, selected: x.id === r.model }, `${x.name} (${x.format.toUpperCase()}, ${gb(x.size)})`)));
      const engs = m ? usable(m) : [];
      // each engine is a line: ticked or not, how it will run, and the settings it starts with
      const own = C.settings === 'saved' ? 'Nothing saved' : 'The engine decides';
      const line = e => {
        const with_ = h('td', { class: 'soft cmp-with' }, e.kind === 'service' ? `Set in ${e.name}` : C.settings === 'saved' ? '…' : own);
        if (e.kind !== 'service' && C.settings === 'saved') savedFor(e, m).then(s => put(with_, s.text || own, s.text && s.from === 'default' ? h('small', {}, ' (saved default)') : null));
        const tick = h('input', { type: 'checkbox', checked: r.engines.has(e.id), 'aria-label': e.name, onchange: ev => { if (ev.target.checked) r.engines.add(e.id); else r.engines.delete(e.id); refresh(); } });
        return h('tr', { onclick: ev => { if (ev.target !== tick) tick.click(); } }, h('td', { class: 'tick' }, tick), h('td', { class: 'name' }, e.name),
          h('td', { class: 'soft', 'data-saved': e.id }, live().some(i => i.model === m.id && i.engine === e.id && i.status === 'ready') ? 'Running now, used as it is' : e.kind === 'service' ? `Loaded through ${e.name}` : 'Started, measured, stopped'), with_);
      };
      return h('div', { class: 'cmp-row' },
        h('div', { class: 'cmp-row-head' }, pick, C.rows.length > 1 ? h('button', { class: 'x', 'aria-label': 'Remove this model', title: 'Remove this model', onclick: () => { C.rows.splice(k, 1); paintPairs(); } }, icon(I.x)) : null),
        m ? (engs.length ? h('div', { class: 'card tb-wrap' }, h('table', { class: 'tb picks cmp-pick' }, h('thead', {}, h('tr', {}, h('th', { class: 'tick' }), h('th', {}, 'Engine'), h('th', {}, 'How it runs'), h('th', {}, 'Settings it starts with'))), h('tbody', {}, engs.map(line))))
          : h('div', { class: 'notice warn' }, 'No installed engine runs this model.')) : h('p', { class: 'cmp-hint' }, 'Choose the model to run. The engines that can run it appear here.'));
    };
    function paintPairs() {
      put(pairsEl, C.rows.map(rowEl),
        h('button', { class: 'linkish cmp-add', onclick: () => { C.rows.push({ model: '', engines: new Set() }); paintPairs(); } }, 'Add the same model in another format'),
        C.rows.length > 1 ? null : h('p', { class: 'cmp-hint' }, 'For example the GGUF file on llama.cpp against the same model\'s safetensors folder on vLLM.'));
      refresh();
    }
    paintPairs();

    const settingsSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Settings' }, [['saved', 'Saved settings'], ['none', 'Engine defaults']].map(([v, t]) => h('button', { class: C.settings === v ? 'on' : '', 'aria-pressed': String(C.settings === v), onclick: ev => { C.settings = v; [...settingsSeg.children].forEach(b => { b.classList.toggle('on', b === ev.currentTarget); b.setAttribute('aria-pressed', String(b === ev.currentTarget)); }); put(settingsHint, settingsWords()); paintPairs(); } }, t)));
    const settingsWords = () => (C.settings === 'saved' ? 'Each engine starts with the settings it last used for this model, or its saved default; with nothing saved, the engine decides. Set GPU layers or a smaller context there first to keep memory low.' : 'Each engine starts with nothing set, so it decides everything itself.');
    const settingsHint = h('p', { class: 'cmp-hint' }, settingsWords());

    const prompts = C.prompts || [];
    const promptText = h('div', {});
    const maxBox = lengthBox(C.lengths || [], C.maxTokens, n => { C.maxTokens = n; });
    const paintPrompt = () => {
      const p = prompts.find(x => x.id === C.prompt);
      put(promptText, p ? h('p', { class: 'cmp-prompt' }, p.text)
        : h('textarea', { class: 'field', rows: 3, 'aria-label': 'Your own prompt', placeholder: 'Write the prompt every engine gets', oninput: e => { C.text = e.target.value; } }, C.text));
    };
    const promptSeg = h('div', { class: 'seg' }, [...prompts.map(p => [p.id, p.label]), ['custom', 'Your own']].map(([v, t]) => h('button', { class: C.prompt === v ? 'on' : '', 'aria-pressed': String(C.prompt === v), onclick: ev => { C.prompt = v; [...promptSeg.children].forEach(b => { b.classList.toggle('on', b === ev.currentTarget); b.setAttribute('aria-pressed', String(b === ev.currentTarget)); }); paintPrompt(); } }, t)));
    paintPrompt();

    async function start() {
      const pairs = C.rows.flatMap(r => (r.model ? [...r.engines].map(engine => ({ model: r.model, engine, settings: C.settings })) : []));
      if (!pairs.length) return toast('Choose a model and at least one engine.', true);
      if (C.prompt === 'custom' && !C.text.trim()) return toast('Write a prompt first.', true);
      runBtn.disabled = true;
      try { const r = await api('compare/runs', 'POST', { pairs, prompt: C.prompt, text: C.text, maxTokens: C.maxTokens || undefined }); C.run = r.run; C.wasRunning = r.run.id; renderMain(); }
      finally { runBtn.disabled = false; }
    }

    return h('div', { class: 'cmp-setup' },
      h('h2', { class: 'section-title' }, 'Model and engines'), pairsEl,
      h('div', { class: 'cmp-two' },
        h('section', {}, h('h2', { class: 'section-title' }, 'Prompt'), promptSeg, promptText, h('label', { class: 'cmp-maxl' }, 'Longest answer', maxBox), h('p', { class: 'cmp-hint' }, 'Left as it is, each model gets all the room its context has. Type a number of tokens to stop answers sooner.')),
        h('section', {}, h('h2', { class: 'section-title' }, 'Settings'), settingsSeg, settingsHint,
          h('p', { class: 'cmp-hint' }, 'Each engine answers a short greeting to warm up, then the prompt, which is measured. They run one at a time and are stopped again, so they never share the graphics card. Models already running are used as they are.'))),
      h('div', { class: 'go-bar' }, sumEl, runBtn));
  }

  // ---- results ----
  function results(run) {
    const active = run.state === 'running';
    const best = run.fastest, several = run.pairs.filter(x => x.timed).length > 1;
    const color = seriesOf(run.pairs.map(p => p.engine)); const key = p => h('span', { class: 'key', style: { '--mark': color(p.engine) } });
    const lead = (get, low) => { const v = run.pairs.filter(p => p.state === 'done' && p.timed).map(get).filter(x => x != null); return v.length < 2 ? null : low ? Math.min(...v) : Math.max(...v); };
    // the quickest to finish is only worth naming when the answers were about as long
    const lens = run.pairs.filter(p => p.state === 'done' && p.timed).map(p => p.timed.tokens), alike = !lens.length || Math.min(...lens) >= Math.max(...lens) * 0.9;
    const ended = t => (t.finish === 'length' ? `Cut off at ${many(t.tokens)} tokens` : t.finish === 'loop' ? `Stopped at ${many(t.tokens)} tokens, it kept repeating itself` : t.finish === 'time' ? `Stopped after 30 minutes, at ${many(t.tokens)} tokens` : `${many(t.tokens)} tokens`);
    const B = { load: lead(p => (p.reused ? null : p.loadMs), true), first: lead(p => p.timed.ttftMs, true), total: alike ? lead(p => p.timed.totalMs, true) : null, mem: lead(p => p.vramDeltaMb, true) }; const top = lead(p => p.timed.tps) || Math.max(1, ...run.pairs.map(p => (p.timed && p.timed.tps) || 0));
    const fig = (v, b, text, title) => h('td', { class: 'num', title: title || null }, b != null && v === b ? [h('small', {}, 'Best '), h('b', {}, text)] : text);
    const models = new Set(run.pairs.map(p => p.model)).size;
    const row = (p, k) => {
      const t = p.timed;
      const name = [h('td', { class: 'name' }, key(p), p.engineName, p.reused ? h('small', {}, 'Was running') : null), models > 1 ? h('td', { class: 'soft' }, p.modelName, h('small', {}, ` ${String(p.format || '').toUpperCase()}`)) : null];
      if (p.state !== 'done' || !t) {
        const busy = ['starting', 'warming', 'measuring', 'stopping'].includes(p.state);
        return h('tr', { class: busy ? 'busy' : '' }, name, h('td', { colspan: 7, class: `cmp-state ${p.state}` }, busy ? h('span', { class: 'dot starting' }) : null, STATE[p.state] || p.state,
          p.state === 'starting' && p.startedAt ? [' for ', h('span', { 'data-since': p.startedAt }, clock(Date.now() - p.startedAt))] : null, p.error ? h('small', {}, p.error) : null));
      }
      return h('tr', {}, name,
        h('td', { class: 'num cmp-speed', title: t.engineTps ? `The engine itself reported ${t.engineTps} tokens per second` : null }, k === best && several ? [h('small', {}, 'Fastest '), h('b', {}, t.tps || '–')] : t.tps || '–'),
        h('td', { class: 'cmp-bar' }, t.tps ? h('span', { class: 'vbar', 'aria-hidden': 'true' }, h('i', { style: { width: `${t.tps / top * 100}%`, '--mark': color(p.engine) } })) : null),
        fig(t.ttftMs, B.first, t.ttftMs < 1000 ? `${Math.max(1, Math.round(t.ttftMs))} ms` : secs(t.ttftMs)), fig(t.totalMs, B.total, secs(t.totalMs)),
        p.reused ? h('td', { class: 'num soft', title: 'It was already running' }, '–') : fig(p.loadMs, B.load, secs(p.loadMs)),
        p.vramDeltaMb != null ? fig(p.vramDeltaMb, B.mem, mb(p.vramDeltaMb), p.vramPeakMb ? `Peak ${mb(p.vramPeakMb)} in use on the graphics card, ${mb(p.vramBeforeMb)} before it started` : null) : h('td', { class: 'num soft', title: 'It was already loaded, so its share is unknown' }, '–'),
        h('td', { class: 'num soft', title: t.counted ? 'Counted from the answer; the engine did not report it' : null }, `${t.tokens}${t.counted ? '*' : ''}`));
    };
    const done = run.pairs.filter(p => p.state === 'done' && p.timed);
    const when = new Date(run.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    return [
      h('div', { class: 'cmp-result-head' }, h('h2', { class: 'section-title' }, active ? 'Comparing' : run.state === 'cancelled' ? 'Comparison cancelled' : run.state === 'failed' ? 'The comparison did not finish' : 'Results'),
        active ? h('button', { class: 'btn danger', onclick: attempt(async ev => { ev.currentTarget.disabled = true; await api(`compare/runs/${run.id}/cancel`, 'POST'); toast('Cancelling. Models it started are stopped.'); }) }, 'Cancel')
          : [run.pairs.some(p => p.state === 'done' && p.timed && p.timed.tps) ? window.SBShare.button(() => window.SBShareCore.ofCompare(run)) : null, h('button', { class: 'btn', onclick: () => { C.run = null; renderMain(); } }, 'New comparison')]),
      h('dl', { class: 'facts-row' }, [models === 1 && run.pairs[0] ? ['Model', `${run.pairs[0].modelName} (${String(run.pairs[0].format || '').toUpperCase()})`] : null, ['Prompt', run.prompt.label], ['Longest answer', run.maxTokens ? `${many(run.maxTokens)} tokens` : ROOMY], ['Started', when]].filter(Boolean).map(([a, b]) => h('div', {}, h('dt', {}, a), h('dd', {}, b)))),
      h('div', { class: 'card tb-wrap' }, h('table', { class: 'tb cmp-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Engine'), models > 1 ? h('th', {}, 'Model') : null, h('th', { class: 'num' }, 'Tokens/s'), h('th', {}, h('span', { class: 'cmp-hidden' }, 'Speed, drawn')), ['First word', 'Total', 'Load', 'GPU memory', 'Tokens'].map(x => h('th', { class: 'num' }, x)))),
        h('tbody', {}, run.pairs.map(row)))),
      h('p', { class: 'cmp-hint' }, 'Speed is tokens per second while the measured answer arrived. GPU memory is how much more the card held at its peak than before the model started.', alike ? '' : ' The answers differ in length, so compare the speed and the first word, not the total.',
        run.pairs.some(p => p.timed && p.timed.finish === 'length' && !run.maxTokens) ? ' An answer that was cut off filled the context its model runs with; start it with a longer one for more.' : ''),
      done.length ? [h('h2', { class: 'section-title' }, 'Answers'), h('div', { class: 'cmp-answers' }, done.map(p => h('section', { class: 'cmp-answer', 'aria-label': p.engineName },
        h('div', { class: 'cmp-answer-head' }, h('b', {}, key(p), p.engineName), h('small', {}, ended(p.timed))),
        p.thinking ? h('details', { class: 'think' }, h('summary', {}, 'Thinking'), h('div', {}, p.thinking)) : null,
        h('div', { class: 'msg bot' }, md(p.answer || (p.thinking ? '(It spent every token thinking.)' : '(No answer.)'))))))] : null,
      h('details', { class: 'cmp-prompt-shown' }, h('summary', {}, 'The prompt'), h('p', {}, run.prompt.text)),
    ];
  }

  function pastList() {
    if (!C.runs) return null;
    const rows = C.runs.filter(r => !C.run || r.id !== C.run.id);
    if (!rows.length) return null;
    return [h('h2', { class: 'section-title' }, 'Past comparisons'), h('div', { class: 'card tb-wrap' }, h('table', { class: 'tb cmp-past' },
      h('thead', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'Model'), h('th', { class: 'cmp-pe' }, 'Engines'), h('th', {}, 'Fastest'), h('th', {}))),
      h('tbody', {}, rows.slice(0, 40).map(r => h('tr', {}, h('td', { class: 'soft' }, new Date(r.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })),
        h('td', { class: 'name' }, r.models.join(' and ')), h('td', { class: 'soft cmp-pe' }, r.engines.join(', ')),
        h('td', {}, r.state === 'running' ? [h('span', { class: 'dot starting' }), ' Running now'] : r.fastest ? [r.fastest, r.fastestTps ? h('small', {}, ` ${r.fastestTps} tokens/s`) : null] : h('span', { class: 'soft' }, r.state === 'cancelled' ? 'Cancelled' : 'No result')),
        h('td', { class: 'num' }, h('button', { class: 'btn', onclick: () => openRun(r.id) }, 'Open'), ' ',
          r.state === 'running' ? null : h('button', { class: 'btn quiet', onclick: attempt(async () => { if (!await ask({ title: 'Delete this comparison?', text: `The results from ${new Date(r.at).toLocaleString()} for ${r.models.join(' and ')} are removed for good.`, action: 'Delete', danger: true })) return; await api(`compare/runs/${r.id}`, 'DELETE'); await loadRuns(); renderMain(); }) }, 'Delete')))))))];
  }

  VIEWS.compare = () => {
    if (!C.runs) loadRuns().then(() => { if (S.view === 'compare') renderMain(); });
    return h('div', { class: 'page' }, head('Compare', 'Run the same prompt on one model with different engines and see which answers fastest.'),
      C.run ? results(C.run) : setup(), pastList());
  };

  HOOKS.poll.push(st => {
    const f = st.features && st.features.compare; if (!f) return;
    const running = f.running;
    if (running && S.view === 'compare' && (!C.run || C.run.id === running)) {
      api(`compare/runs/${running}`).then(r => { const before = JSON.stringify(C.run && C.run.pairs.map(p => p.state)); C.run = r.run;
        if (S.view === 'compare' && !document.querySelector('.dialog')) { if (before !== JSON.stringify(C.run.pairs.map(p => p.state))) renderMain(); else for (const el of document.querySelectorAll('.cmp-table [data-since]')) el.textContent = clock(Date.now() - +el.dataset.since); } }).catch(() => {});
    }
    if (C.wasRunning && !running) {
      const id = C.wasRunning; C.wasRunning = null;
      loadRuns().then(() => { if (C.run && C.run.id === id) return openRun(id, true); if (S.view === 'compare') renderMain(); });
      toast('The comparison has finished');
    }
    if (running && !C.wasRunning) C.wasRunning = running;
  });
})();
