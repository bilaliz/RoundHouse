// Change settings: a running model's "How it loads" rows (engine spec section 29), each one changed now, by a restart,
// or as the start sheet says. The server side is lib/features/live.js; the rows are drawn by the start sheet's own
// howItLoads() and optionControl(), so they read the same in both sheets.
(() => {
  // the role's own name, for the run history and the log lines; the unit its value is counted in
  const LABEL = { context: 'Context length', gpuLayers: 'Layers on the graphics card', gpuMemory: 'Share of graphics memory', gpuOffload: 'Offload to the graphics card', gpuDevices: 'Which graphics cards',
    parallel: 'Requests at once', threads: 'CPU threads', batch: 'Batch size', kvType: 'KV cache', projector: 'Picture reader', draftModel: 'Draft model', thinkingBudget: 'Thinking budget', idleUnload: 'Unload when idle' };
  const UNIT = { context: 'tokens', thinkingBudget: 'tokens', idleUnload: 'seconds' };
  // an option name the dictionary explains, for a row the engine changes through its own address rather than a flag
  const FLAG = { context: '--ctx-size', thinkingBudget: '--reasoning-budget', idleUnload: '--idle-unload', parallel: '--parallel', threads: '--threads', kvType: '--cache-type-k', gpuLayers: '--n-gpu-layers', batch: '--batch-size' };
  const fmt = v => (typeof v === 'number' ? v.toLocaleString('en-US') : String(v));
  const withUnit = (key, v) => `${fmt(v)}${typeof v === 'number' && UNIT[key] ? ` ${UNIT[key]}` : ''}`;
  const secs = ms => { const n = ms >= 90000 ? Math.round(ms / 60000) : Math.max(1, Math.round(ms / 1000)); return `about ${n} ${ms >= 90000 ? 'minute' : 'second'}${n === 1 ? '' : 's'}`; };
  // after a restart the new card has its button once it is ready: focus goes there, unless the person moved it meanwhile
  let focusNext = null;
  HOOKS.poll.push(() => { if (!focusNext) return; const b = document.querySelector(`[data-live="${CSS.escape(focusNext.id)}"], [data-back="${CSS.escape(focusNext.id)}"]`);   // (ready, or the way back when it did not come up)
    if (b) { if (document.activeElement === document.body || !document.activeElement) b.focus(); focusNext = null; } else if (Date.now() > focusNext.until) focusNext = null; });

  HOOKS.runningCard.push(i => (i.status === 'ready' ? h('button', { class: 'btn', 'data-live': i.id, onclick: () => openLive(i) }, 'Change settings')
    // a restart with changed settings that did not come up: the way back, first among the card's buttons
    : i.liveNote && (i.restartFailed || i.previous) ? h('button', { class: 'btn primary live-back', 'data-back': i.id, onclick: attempt(ev => goBack(i, ev.currentTarget)) }, backLabel(i)) : null));
  const backLabel = i => (i.kind === 'service' ? 'Load again with the settings it had' : 'Start again with the settings it had');
  // the model started again with what the run before the change had; the new card's Change settings gets the focus once
  // it is ready
  async function goBack(i, btn) {
    if (btn) { btn.disabled = true; btn.textContent = i.kind === 'service' ? 'Loading again…' : 'Starting again…'; }
    try {
      const out = await api(`instances/${encodeURIComponent(i.id)}/live/back`, 'POST', {});
      toast(`${i.kind === 'service' ? 'Loading' : 'Starting'} ${i.modelName} again with the settings it had`);
      focusNext = { id: out.instance.id, until: Date.now() + 120000 }; await poll();
    } catch (e) { if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = backLabel(i); } throw e; }
  }

  // the run history: what was changed while it ran, or by the restart that started this run
  (window.SBRunExtra = window.SBRunExtra || []).push(x => {
    const list = Array.isArray(x.changes) ? x.changes : []; if (!list.length) return null;
    const never = x.how === 'never-ready' || (x.end && x.end.how === 'never-ready');
    const name = x.engineName || x.engine;
    const line = c => `${new Date(c.at).toLocaleTimeString()} · ${LABEL[c.role] || c.label || c.role}: ${c.from != null ? withUnit(c.role, c.from) : `${name}'s own`} to ${c.to != null ? withUnit(c.role, c.to) : `${name}'s own`}${c.restart ? '' : c.reported != null ? ` (${name} reports ${withUnit(c.role, c.reported)})` : ` (${name} did not say)`}`;
    const restart = list.filter(c => c.restart), now = list.filter(c => !c.restart);
    return h('div', { class: 'live-changes' },
      restart.length ? [h('div', { class: 'hist-label' }, 'Started again with changed settings'), h('ul', {}, restart.map(c => h('li', {}, line(c)))),
        never ? h('p', { class: 'hist-quiet' }, 'It did not come up with these settings. The model\'s load settings and last values were left as they were.') : null] : null,
      now.length ? [h('div', { class: 'hist-label' }, 'Changed while it ran'), h('ul', {}, now.map(c => h('li', {}, line(c))))] : null);
  });

  async function openLive(i) {
    const model = S.lib.models.find(m => m.id === i.model) || null;
    const e = engineById(i.engine) || { id: i.engine, name: i.engineName };
    const body = h('div', { class: 'live-sheet' }, h('div', { class: 'empty', role: 'status' }, 'Reading its settings…'));
    const footNote = h('div', { class: 'grow' });
    // a service's model is unloaded and loaded again rather than restarted; one another app loaded is not RoundHouse's to change
    const svc = i.kind === 'service'; const label0 = svc ? 'Load again with these settings' : 'Restart with these settings';
    const restartBtn = h('button', { class: 'btn primary', disabled: true, hidden: !!i.attached, onclick: attempt(() => restart()) }, label0);
    let returnTo = i.id, v = null;
    const vals = {}; const touched = new Set();
    sheet({ title: 'Change settings', sub: `${i.modelName} on ${i.engineName}`, body, foot: [footNote, h('button', { class: 'btn', onclick: closeSheet }, 'Close'), restartBtn],
      onclose: () => setTimeout(() => {
        if (returnTo !== i.id) { focusNext = { id: returnTo, until: Date.now() + 120000 }; return; }   // restarted: the new card's button, once it is ready
        const b = document.querySelector(`[data-live="${CSS.escape(i.id)}"]`); if (b) b.focus(); }, 0) });
    let r, su;
    try {
      [v, r, su] = await Promise.all([api(`instances/${encodeURIComponent(i.id)}/live`), api(`engines/${encodeURIComponent(i.engine)}/options${model ? `?model=${encodeURIComponent(model.id)}` : ''}`),
        e.setupSettings && model ? api(`engines/${encodeURIComponent(e.id)}/setup-settings?model=${encodeURIComponent(model.id)}`).catch(() => ({ settings: null })) : { settings: null }]);
    } catch (err) { if (body.isConnected) put(body, h('div', { class: 'notice warn' }, err.message)); return; }
    if (!body.isConnected) return;
    Object.assign(vals, v.values || {}); const before = { ...vals };
    const what = svc ? `unloads the model from ${v.engineName} and loads it again` : 'restarts the model';
    const restartNote = v.loadMs ? `Changing this ${what} (${secs(v.loadMs)}; anything it is answering is cut off).` : `Changing this ${what} (anything it is answering is cut off).`;
    const attachedNote = `${v.engineName} had this model loaded for another app, so RoundHouse did not set these and cannot change them here.`;
    if (v.attached) restartBtn.hidden = true;
    // the ready-made presets (section 40), in one place above both blocks of rows; a chosen one marks what it changes
    const layers = {}; const sp = window.SBStartPresets.state(null, v.preset); let ready = null;
    const mark = k => { if (window.SBSettings.same(vals[k], before[k])) touched.delete(k); else touched.add(k); };
    const refreshFoot = () => {
      restartBtn.disabled = !touched.size;
      footNote.textContent = touched.size ? `${touched.size} ${touched.size === 1 ? 'setting needs' : 'settings need'} a restart` : '';
    };

    // a row the engine changes while it runs: a value box, Apply, and what the engine now says it uses
    function nowRow(key, label) {
      const row = v.live[key]; const name = v.engineName;
      // what it is when nobody sets it (section 42): the start setting's own, else what the server knows of this one
      const start = r.loads && r.loads.roles && r.loads.roles[key]; const twin = start && (start.flags || []).map(x => find(x)).find(Boolean); const usual = window.SBSettings.usualOf(twin && twin.usual ? twin : row, name);
      const status = h('div', { class: 'live-now', role: 'status', 'aria-live': 'polite' });
      const show = (x, bad) => { status.className = `live-now${bad ? ' warn' : ''}`; status.textContent = x; };
      const said = x => (x.value != null ? (x.from === 'engine' ? `Now ${withUnit(key, x.value)} (as ${name} reports)` : `Asked for ${withUnit(key, x.value)}; ${name} has not said what it uses`) : `${name} did not say what it uses now${x.readError ? ` (${x.readError})` : ''}`);
      show(said(row));
      const range = row.type === 'enum' ? `One of ${row.choices.join(', ')}.` : row.min != null || row.max != null
        ? `${row.min != null && row.max != null ? `${fmt(row.min)} to ${fmt(row.max)}` : row.min != null ? `At least ${fmt(row.min)}` : `At most ${fmt(row.max)}`}${UNIT[key] ? ` ${UNIT[key]}` : ''}${row.also.length ? `, or ${row.also.join(' or ')}` : ''}.` : '';
      const takes = row.takes === 'reload' ? `${name} loads the model again with it, and refuses requests until it is back${v.loadMs ? ` (${secs(v.loadMs)})` : ''}.`
        : row.takes === 'next-request' ? 'It applies from the next request; one being answered keeps the old value.' : 'It applies at once.';
      const keeps = [row.saved ? `${name} keeps it in its own settings for this model.` : null, row.kept ? 'Also kept for this model\'s next start.' : null].filter(Boolean).join(' ');
      let ctl;
      const go = async () => {
        const typed = ctl.tagName === 'SELECT' ? ctl.value : input.value.trim();
        if (typed === '' || String(typed) === String(row.value)) { show(typed === '' ? `Type a value for ${label.toLowerCase()} first.` : `${said(row)}. That is the value it has already.`, typed === ''); return; }
        apply.disabled = true; apply.textContent = 'Applying…';
        show(row.takes === 'reload' ? `${name} is loading the model again with ${withUnit(key, typeof row.value === 'number' ? Number(String(typed).replace(/[,_\s]/g, '')) : typed)}…` : `Sending it to ${name}…`);
        try {
          const out = await api(`instances/${encodeURIComponent(i.id)}/live`, 'POST', { role: key, value: typed });
          Object.assign(row, out.row);
          if (out.ok) { show(`${said(out.row)}.${out.kept ? ' Also kept for this model\'s next start.' : ''}`); toast(`${label}: ${withUnit(key, out.change.to)}`); poll(); }
          else show(out.error, true);
        } catch (err) { show(err.message, true); }
        finally { if (apply.isConnected) { apply.disabled = false; apply.textContent = 'Apply'; } }
      };
      const input = h('input', { class: 'field', value: row.value ?? '', inputMode: row.type === 'enum' ? 'text' : 'numeric', spellcheck: false, 'aria-label': label, placeholder: usual.from !== 'none' && row.value == null ? usual.text : `${name} does not say`,
        onkeydown: ev => { if (ev.key === 'Enter') { ev.preventDefault(); attempt(go)(); } } });
      ctl = row.type === 'enum' ? h('select', { class: 'field', 'aria-label': label }, row.value == null ? h('option', { value: '', selected: true }, usual.text) : null, row.choices.map(c => h('option', { value: c, selected: String(row.value) === c }, c))) : input;
      const box = row.type !== 'enum' && row.typical && row.typical.length ? combo(input, () => window.SBSettings.withCurrent(row.typical, input.value), x => { input.value = x; }, { label }) : ctl;
      const apply = h('button', { class: 'btn', onclick: attempt(go) }, 'Apply');
      const el = h('div', { class: 'opt live-row' },
        h('div', { class: 'name' }, label, h('span', { class: 'chip fit', title: `${name} changes it while the model runs` }, 'changes now')),
        h('div', { class: 'ctl live-ctl' }, box, apply), status,
        h('div', { class: 'hint', title: 'Click to read all of it', onclick: ev => ev.currentTarget.classList.toggle('open') }, [range, takes, keeps].filter(Boolean).join(' ')));
      if (window.SBGlossary && FLAG[key]) window.SBGlossary.flag(el.querySelector('.name'), FLAG[key]);
      return el;
    }
    // a row the engine takes only at its start: the start sheet's own control, and what changing it does
    const rowInfo = new Map();
    function restartRow(o, f) {
      rowInfo.set(o.flag, f);
      const el = optionControl(o, f, { values: () => vals, engine: e, model, layers, scope: 'live', keep: k => window.SBSettings.set(before[k]), changed: k => { mark(k); if (ready) ready.paint(); refreshFoot(); } });
      el.classList.add('live-restart');
      if (f.role) el.append(h('div', { class: 'hint live-restart-note' }, restartNote));
      return el;
    }

    // the same rows, order and words as the start sheet's How it loads; the ones the engine changes now get a value
    // box and Apply instead of the start setting
    const find = flag => r.options.find(o => o.flag === flag || (o.aliases || []).includes(flag));
    const R = { ...((r.loads && r.loads.roles) || {}) };
    for (const [id, s] of Object.entries(v.states || {})) {
      if (s === 'now') R[id] = { state: 'option', flags: [`@live:${id}`], options: [{ flag: `@live:${id}`, aliases: [], type: 'number', desc: '' }] };
      else if (s !== 'restart' && R[id] && R[id].state === 'option') R[id] = { state: 'none', why: null };
    }
    // a model another app loaded: what the service reports for it, in place of the rows, and nothing to apply or restart
    const service = r.loads && r.loads.service ? { ...r.loads.service, attached: v.attached ? { id: v.serviceModel, reported: v.reported || {}, note: attachedNote } : null } : r.loads && r.loads.service;
    const how = howItLoads(e, { ...(r.loads || {}), roles: R, known: true, fromLoads: [], notApplied: [], ...(service ? { service } : {}) }, su.settings, find,
      (o, f, id) => (o.flag.startsWith('@live:') ? nowRow(id, f.label) : restartRow(o, { ...f, role: id })), r.featured || []);
    // every other start setting of the engine, the way the start sheet lists them; changing one needs a restart. The rows
    // above, and the ones the engine changes while it runs, are not repeated.
    const above = new Set([...(how ? how.flags : []), ...Object.entries(v.states || {}).filter(([, s]) => s === 'now').flatMap(([id]) => { const x = r.loads && r.loads.roles && r.loads.roles[id]; return (x && x.flags) || []; })]);
    const left = (r.options || []).filter(o => !above.has(o.flag) && !Object.keys(v.live).some(k => !LABEL[k] && (o.flag.replace(/^-+/, '') === k)));
    const all = !left.length && (r.options || []).length > 0;       // each one is a row above already
    const panel = v.attached || all ? null : settingsPanel({ engine: e, r: { ...r, options: left, featured: r.featured, gone: {} }, values: () => vals, row: (o, f) => restartRow(o, f), fold: true, reread: () => { closeSheet(); openLive(i); } });
    // an engine's own setting with no role that it changes while it runs (a "live" key with a "label")
    const others = Object.keys(v.live).filter(k => !LABEL[k]).map(k => nowRow(k, v.live[k].label));
    const answersLink = model ? h('button', { class: 'linkish', type: 'button', onclick: () => { closeSheet(); openAnswers(model, i.engine, { answers: true }); } }, 'Open this model\'s answer settings') : null;
    if (!v.attached && model && v.status === 'ready' && (r.options || []).length) ready = window.SBStartPresets.row(e, r, { sp, model, running: i.id, layers, values: () => vals, extra: () => v.extra || '',
      apply: next => { const live = new Set(Object.entries(v.states || {}).filter(([, s]) => s !== 'restart').flatMap(([id]) => { const x = r.loads && r.loads.roles && r.loads.roles[id]; return (x && x.flags) || []; }));
        for (const k of new Set([...Object.keys(vals), ...Object.keys(next)])) { if (live.has(k)) continue; if (window.SBSettings.set(next[k])) vals[k] = next[k]; else delete vals[k]; mark(k); }
        for (const o of r.options) { const row = body.querySelector(`[data-flag="${CSS.escape(o.flag)}"]`); if (row && !live.has(o.flag)) row.replaceWith(restartRow(o, rowInfo.get(o.flag) || {})); }
        refreshFoot(); } }, () => { if (ready) ready.paint(); });
    put(body,
      v.status !== 'ready' ? h('div', { class: 'notice warn' }, `${i.modelName} is not running now, so nothing here can be changed.`) : null,
      v.why ? h('div', { class: 'notice' }, v.why) : null,
      v.busy && !v.attached ? h('div', { class: 'notice' }, `${i.modelName} is answering ${v.busy === 1 ? 'a request' : `${v.busy} requests`} now. ${svc ? 'Loading it again' : 'A restart'} would cut ${v.busy === 1 ? 'it' : 'them'} off.`) : null,
      h('p', { class: 'live-answers' }, 'How it answers (temperature, top-p and the rest) is not here: those settings go with each request already. ', answersLink),
      ready ? ready.el : null,
      h('div', { class: 'label' }, 'How it loads'),
      how ? how.el : h('div', { class: 'notice' }, `RoundHouse does not know how ${e.name} loads a model yet.`),
      others.length ? [h('div', { class: 'label' }, `More ${e.name} settings`), h('div', { class: 'card opts' }, others)] : null,
      all && !v.attached ? h('p', { class: 'live-answers' }, `That is every start setting ${e.name} has.`) : null,
      panel ? [h('div', { class: 'label' }, 'The other start settings'), left.length ? h('p', { class: 'live-answers' }, restartNote) : null, panel.el] : null);
    refreshFoot();
    // the rows came after the sheet opened: the first one to change gets the focus, as in the start sheet
    if (!body.contains(document.activeElement)) { const first = body.querySelector('.opt input, .opt select, .opt button'); if (first) first.focus({ preventScroll: true }); }

    async function restart() {
      const values = Object.fromEntries([...touched].map(k => [k, vals[k] === undefined ? '' : vals[k]]));
      const send = confirm => api(`instances/${encodeURIComponent(i.id)}/live/restart`, 'POST', { values: sp.id ? Object.fromEntries(Object.entries(values).filter(([k, x]) => !(window.SBSettings.set(sp.shown[k]) && window.SBSettings.same(x, sp.shown[k])))) : values, ...sp.body(), ...(confirm ? { confirm: true } : {}) });
      restartBtn.disabled = true; restartBtn.textContent = svc ? 'Loading again…' : 'Restarting…';
      // stopped, and the new start refused: nothing runs now, so the sheet says so and offers the way back
      const refused = err => {
        if (!(err.body && err.body.back)) throw err;
        const bi = { id: err.body.back, kind: i.kind, modelName: i.modelName };
        body.prepend(h('div', { class: 'notice warn', role: 'alert' }, h('div', { class: 'grow' }, err.message),
          h('button', { class: 'btn primary', onclick: attempt(async ev => { await goBack(bi, ev.currentTarget); closeSheet(); }) }, backLabel(bi))));
        restartBtn.hidden = true; body.querySelector('.notice.warn .btn').focus(); poll();
        return null;
      };
      try {
        let out;
        try { out = await send(false); }
        catch (err) {
          if (err.status !== 409 || !/answering/.test(err.message)) out = refused(err);
          else {
            if (!await ask({ title: `${i.modelName} is answering now`, text: err.message, action: svc ? 'Load again anyway' : 'Restart anyway', danger: true, safe: true })) return;
            out = await send(true).catch(refused);
          }
        }
        if (!out) return;
        returnTo = out.instance.id;
        closeSheet(); toast(svc ? `Loading ${i.modelName} again in ${i.engineName} with the new settings` : `Restarting ${i.modelName} with the new settings`); await poll();
      } finally { if (restartBtn.isConnected) { restartBtn.textContent = label0; refreshFoot(); } }
    }
  }
})();
