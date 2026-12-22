// The Compare page: one prompt on one model with several engines, one at a time, measured on the server.
(() => {
  const C = { rows: [], settings: 'saved', prompt: 'short', text: '', maxTokens: '', prompts: null, run: null, runs: null, saved: {}, wasRunning: null };
  const at = NAV.findIndex(n => n[0] === 'chat');
  NAV.splice(at < 0 ? NAV.length : at + 1, 0, ['compare', 'Compare']);
  I.compare = 'M6 20V10|M12 20V4|M18 20v-6';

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
      C.saved[key] = { from: r.last ? 'last' : r.defaults ? 'default' : null, text: vals.length ? vals.map(([f, v]) => (v === true ? label(f) : `${label(f)} ${v}`)).join(' · ') : '' };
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
    if (!models.length) return h('div', { class: 'card empty' }, icon(I.compare), h('h3', {}, 'Nothing to compare yet'), h('p', {}, 'Compare needs a chat model and an engine that can run it.'), h('button', { class: 'btn primary', onclick: () => go('models') }, 'Choose a model'));
    if (!C.rows.length) { const run = live().find(i => i.status === 'ready'); const m = (run && models.find(x => x.id === run.model)) || null; C.rows.push({ model: m ? m.id : '', engines: new Set(m ? usable(m).map(e => e.id) : []) }); }

    const pairsEl = h('div', {}); const runBtn = h('button', { class: 'btn primary big', onclick: attempt(start) }, 'Run comparison');
    const countPairs = () => C.rows.reduce((n, r) => n + (r.model ? r.engines.size : 0), 0);
    const refresh = () => { const n = countPairs(); runBtn.disabled = n < 1; runBtn.textContent = n > 1 ? `Compare ${n} engines` : n === 1 ? 'Measure 1 engine' : 'Run comparison'; };

    const rowEl = (r, k) => {
      const m = S.lib.models.find(x => x.id === r.model);
      const pick = h('select', { class: 'field cmp-model', 'aria-label': 'Model', onchange: e => { r.model = e.target.value; const mm = S.lib.models.find(x => x.id === r.model); r.engines = new Set(mm ? usable(mm).map(x => x.id) : []); paintPairs(); } },
        h('option', { value: '' }, 'Choose a model'), models.map(x => h('option', { value: x.id, selected: x.id === r.model }, `${x.name} · ${x.format.toUpperCase()} · ${gb(x.size)}`)));
      const engs = m ? usable(m) : [];
      const notes = h('div', { class: 'cmp-saved' });
      const chips = h('div', { class: 'engine-pick cmp-engines' }, engs.map(e => h('button', { class: `engine-opt${r.engines.has(e.id) ? ' on' : ''}`, style: { '--tint': e.tint }, 'aria-pressed': String(r.engines.has(e.id)),
        onclick: ev => { if (r.engines.has(e.id)) r.engines.delete(e.id); else r.engines.add(e.id); ev.currentTarget.classList.toggle('on', r.engines.has(e.id)); ev.currentTarget.setAttribute('aria-pressed', String(r.engines.has(e.id))); paintSaved(); refresh(); } },
        h('b', {}, e.name), h('small', { 'data-saved': e.id }, live().some(i => i.model === m.id && i.engine === e.id && i.status === 'ready') ? 'Running now. Used as it is.' : e.kind === 'service' ? `Loaded through ${e.name}` : 'Started, measured, then stopped'))));
      const paintSaved = async () => {
        if (!m || C.settings !== 'saved') { put(notes, ); return; }
        const lines = [];
        for (const e of engs.filter(x => r.engines.has(x.id))) {
          if (e.kind === 'service') continue;
          const s = await savedFor(e, m);
          lines.push(h('div', {}, h('b', {}, e.name), ' ', s.text ? s.text : h('span', { class: 'quiet' }, 'nothing saved, so its own defaults'), s.from === 'default' ? h('span', { class: 'quiet' }, ' (saved default)') : null));
        }
        put(notes, lines.length ? lines : null);
      };
      paintSaved();
      return h('div', { class: 'cmp-row' },
        h('div', { class: 'cmp-row-head' }, pick, C.rows.length > 1 ? h('button', { class: 'x', 'aria-label': 'Remove this model', title: 'Remove this model', onclick: () => { C.rows.splice(k, 1); paintPairs(); } }, icon(I.x)) : null),
        m ? (engs.length ? chips : h('div', { class: 'notice warn' }, 'No installed engine runs this model.')) : h('p', { class: 'cmp-hint' }, 'Choose the model to run. The engines that can run it appear here.'),
        notes);
    };
    function paintPairs() {
      put(pairsEl, C.rows.map(rowEl),
        h('button', { class: 'linkish cmp-add', onclick: () => { C.rows.push({ model: '', engines: new Set() }); paintPairs(); } }, icon(I.plus), 'Add the same model in another format'),
        C.rows.length > 1 ? null : h('p', { class: 'cmp-hint' }, 'For example the GGUF file on llama.cpp against the same model\'s safetensors folder on vLLM.'));
      refresh();
    }
    paintPairs();

    const settingsSeg = h('div', { class: 'seg' }, [['saved', 'Saved settings'], ['none', 'Engine defaults']].map(([v, t]) => h('button', { class: C.settings === v ? 'on' : '', onclick: ev => { C.settings = v; [...settingsSeg.children].forEach(b => b.classList.toggle('on', b === ev.currentTarget)); paintPairs(); } }, t)));

    const prompts = C.prompts || [];
    const promptText = h('div', {});
    const maxIn = h('input', { class: 'field cmp-max', inputMode: 'numeric', value: C.maxTokens, 'aria-label': 'Longest answer, in tokens', oninput: e => { C.maxTokens = e.target.value.trim(); } });
    const maxBox = C.lengths && C.lengths.length ? combo(maxIn, () => window.SBSettings.withCurrent(C.lengths, maxIn.value), v => { maxIn.value = v; C.maxTokens = v; }, { label: 'the longest answer, in tokens' }) : maxIn;
    const paintPrompt = () => {
      const p = prompts.find(x => x.id === C.prompt);
      maxIn.placeholder = String(p ? p.maxTokens : 256);
      put(promptText, p ? h('p', { class: 'cmp-prompt' }, p.text)
        : h('textarea', { class: 'field', rows: 3, placeholder: 'Write the prompt every engine gets', oninput: e => { C.text = e.target.value; } }, C.text));
    };
    const promptSeg = h('div', { class: 'seg' }, [...prompts.map(p => [p.id, p.label]), ['custom', 'Your own']].map(([v, t]) => h('button', { class: C.prompt === v ? 'on' : '', onclick: ev => { C.prompt = v; [...promptSeg.children].forEach(b => b.classList.toggle('on', b === ev.currentTarget)); paintPrompt(); } }, t)));
    paintPrompt();

    async function start() {
      const pairs = C.rows.flatMap(r => (r.model ? [...r.engines].map(engine => ({ model: r.model, engine, settings: C.settings })) : []));
      if (!pairs.length) return toast('Choose a model and at least one engine.', true);
      if (C.prompt === 'custom' && !C.text.trim()) return toast('Write a prompt first.', true);
      runBtn.disabled = true;
      try { const r = await api('compare/runs', 'POST', { pairs, prompt: C.prompt, text: C.text, maxTokens: C.maxTokens ? +C.maxTokens : undefined }); C.run = r.run; C.wasRunning = r.run.id; renderMain(); }
      finally { runBtn.disabled = false; }
    }

    return h('div', { class: 'card cmp-setup' },
      h('div', { class: 'label' }, 'Model and engines'), pairsEl,
      h('div', { class: 'label' }, h('span', { class: 'grow' }, 'Settings'), settingsSeg),
      h('p', { class: 'cmp-hint' }, C.settings === 'saved' ? 'Each engine starts with the settings it last used for this model, or its saved default. Set GPU layers or a smaller context there first to keep memory low.' : 'Each engine starts with nothing set, so it decides everything itself.'),
      h('div', { class: 'label' }, 'Prompt'), promptSeg, promptText,
      h('div', { class: 'cmp-foot' }, h('label', { class: 'cmp-maxl' }, 'Longest answer', maxBox, h('span', {}, 'tokens')), h('div', { class: 'grow' }), runBtn),
      h('p', { class: 'cmp-hint' }, 'Each engine answers twice: once to warm up, then once measured. Models that are not running are started one at a time and stopped again afterwards, so they never share the graphics card. Models already running are used as they are. This runs in RoundHouse, so you can close the window.'));
  }

  // ---- results ----
  function results(run) {
    const active = run.state === 'running';
    const best = run.fastest;
    const row = (p, k) => {
      const t = p.timed;
      const name = h('td', {}, h('div', { class: 'cmp-eng' }, h('span', { class: 'chip engine', style: { '--tint': (engineById(p.engine) || {}).tint } }, p.engineName), k === best && run.pairs.filter(x => x.timed).length > 1 ? h('span', { class: 'chip fit' }, 'Fastest') : null),
        h('small', {}, `${p.modelName} · ${String(p.format || '').toUpperCase()}${p.reused ? ' · was running' : ''}`));
      if (p.state !== 'done' || !t) {
        const busy = ['starting', 'warming', 'measuring', 'stopping'].includes(p.state);
        return h('tr', { class: busy ? 'busy' : '' }, name, h('td', { colspan: 6, class: `cmp-state ${p.state}` }, busy ? h('span', { class: 'dot starting' }) : null, STATE[p.state] || p.state,
          p.state === 'starting' && p.startedAt ? [' · ', h('span', { 'data-since': p.startedAt }, clock(Date.now() - p.startedAt))] : null, p.error ? h('small', {}, p.error) : null));
      }
      return h('tr', { class: k === best ? 'best' : '' }, name,
        h('td', { class: 'num' }, p.reused ? h('span', { class: 'quiet', title: 'It was already running' }, '—') : secs(p.loadMs)),
        h('td', { class: 'num' }, secs(t.ttftMs)),
        h('td', { class: 'num strong', title: t.engineTps ? `The engine itself reported ${t.engineTps} tokens per second` : '' }, t.tps ? `${t.tps} tok/s` : '—'),
        h('td', { class: 'num' }, secs(t.totalMs)),
        h('td', { class: 'num', title: p.vramPeakMb ? `Peak ${mb(p.vramPeakMb)} in use on the graphics card, ${mb(p.vramBeforeMb)} before it started` : 'It was already loaded, so its share is unknown' }, p.vramDeltaMb != null ? `+${mb(p.vramDeltaMb)}` : h('span', { class: 'quiet' }, '—')),
        h('td', { class: 'num', title: t.counted ? 'Counted from the answer; the engine did not report it' : '' }, `${t.tokens}${t.counted ? '*' : ''}`));
    };
    const done = run.pairs.filter(p => p.state === 'done' && p.timed);
    const when = new Date(run.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    return [
      h('div', { class: 'card cmp-result' },
        h('div', { class: 'cmp-result-head' }, h('div', { class: 'grow' }, h('h2', {}, active ? 'Comparing…' : run.state === 'cancelled' ? 'Comparison cancelled' : run.state === 'failed' ? 'The comparison did not finish' : 'Results'),
          h('small', {}, `${run.prompt.label} · up to ${run.maxTokens} tokens · ${when}`)),
          active ? h('button', { class: 'btn danger', onclick: attempt(async ev => { ev.currentTarget.disabled = true; await api(`compare/runs/${run.id}/cancel`, 'POST'); toast('Cancelling. Models it started are stopped.'); }) }, 'Cancel')
            : h('button', { class: 'btn', onclick: () => { C.run = null; renderMain(); } }, 'New comparison')),
        h('div', { class: 'mx-table-wrap' }, h('table', { class: 'mx-table cmp-table' },
          h('thead', {}, h('tr', {}, ['Engine', 'Load', 'First word', 'Speed', 'Total', 'GPU memory', 'Tokens'].map((x, k) => h('th', { class: k ? 'num' : '' }, x)))),
          h('tbody', {}, run.pairs.map(row)))),
        h('p', { class: 'mx-foot' }, 'Speed is tokens per second while the measured answer arrived. GPU memory is how much more the card held at its peak than before the model started.')),
      done.length ? [h('div', { class: 'section-title' }, 'Answers'), h('div', { class: 'cmp-answers' }, done.map(p => h('div', { class: 'card cmp-answer' },
        h('div', { class: 'cmp-answer-head' }, h('span', { class: 'chip engine', style: { '--tint': (engineById(p.engine) || {}).tint } }, p.engineName), h('small', {}, `${p.timed.tokens} tokens`)),
        p.thinking ? h('details', { class: 'think' }, h('summary', {}, 'Thinking'), h('div', {}, p.thinking)) : null,
        h('div', { class: 'msg bot' }, md(p.answer || (p.thinking ? '(It spent every token thinking.)' : '(No answer.)'))))))] : null,
      h('details', { class: 'cmp-prompt-shown' }, h('summary', {}, 'The prompt'), h('p', {}, run.prompt.text)),
    ];
  }

  function pastList() {
    if (!C.runs) return null;
    const rows = C.runs.filter(r => !C.run || r.id !== C.run.id);
    if (!rows.length) return null;
    return [h('div', { class: 'section-title' }, 'Past comparisons'), h('div', { class: 'card rows' }, rows.slice(0, 40).map(r => h('div', {},
      h('div', { class: 'grow' }, h('div', {}, `${r.models.join(' and ')}`), h('small', {}, [new Date(r.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }), r.engines.join(', '),
        r.state === 'running' ? 'running now' : r.fastest ? `fastest ${r.fastest}${r.fastestTps ? ` at ${r.fastestTps} tok/s` : ''}` : r.state === 'cancelled' ? 'cancelled' : 'no result'].join(' · '))),
      h('button', { class: 'btn', onclick: () => openRun(r.id) }, 'Open'),
      r.state === 'running' ? null : h('button', { class: 'btn danger', onclick: attempt(async () => { if (!await ask({ title: 'Delete this comparison?', text: `The results from ${new Date(r.at).toLocaleString()} for ${r.models.join(' and ')} are removed for good.`, action: 'Delete', danger: true })) return; await api(`compare/runs/${r.id}`, 'DELETE'); await loadRuns(); renderMain(); }) }, 'Delete'))))];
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
