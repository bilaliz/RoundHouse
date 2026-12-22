// Start with Windows: the Settings section for opening at sign-in, the icon next to the clock, and the models to
// start whenever RoundHouse starts.
{
  const A = { data: null, box: null, paint: null, sig: '' };
  const STATE = { waiting: 'Waiting its turn', starting: 'Starting…', ready: 'Started', failed: 'Did not start', skipped: 'Was already running' };
  const flagsText = (values, extra) => { const v = Object.entries(values || {}); const t = v.map(([k, x]) => (x === true ? k : `${k} ${x}`)).join(' '); return [t, extra].filter(Boolean).join(' '); };

  // ---- choosing a model for the list ----
  function addModel(done) {
    const models = S.lib.models.filter(m => (m.category === 'chat' || m.category === 'embedding') && enginesFor(m).some(e => e.found));
    if (!models.length) { toast('No model in your library has an installed engine yet.', true); return; }
    const st = { model: null, engine: null, settings: 'last', saved: null, preset: null, presets: null };
    api('presets').then(r => { st.presets = r.presets || []; if (st.engine) pickEngine(st.engine); }).catch(() => { st.presets = []; });   // only when the presets feature is here
    const enginesEl = h('div', {}), settingsEl = h('div', {});
    const addBtn = h('button', { class: 'btn primary big', disabled: true, onclick: attempt(async () => {
      addBtn.disabled = true;
      try {
        const body = { model: st.model.id, engine: st.engine.id, settings: st.settings };
        if (st.settings === 'saved') Object.assign(body, { values: (st.saved && st.saved.values) || {}, extra: (st.saved && st.saved.extra) || '' });
        if (st.settings === 'preset') body.preset = st.preset;
        done(await api('autostart/models', 'POST', body)); closeSheet(); toast(`${st.model.name} will start with RoundHouse`);
      } finally { addBtn.disabled = false; }
    }) }, 'Add to the list');

    async function pickEngine(e) {
      st.engine = e; [...enginesEl.querySelectorAll('.engine-opt')].forEach(b => b.classList.toggle('on', b.dataset.id === e.id));
      put(settingsEl, h('small', { class: 'as-muted' }, 'Reading the settings…')); addBtn.disabled = true;
      try {
        const r = await api(`engines/${e.id}/options?model=${encodeURIComponent(st.model.id)}`);
        if (st.engine !== e) return;
        st.saved = r.start || r.last || r.defaults || { values: {}, extra: '' };
        const now = flagsText(st.saved.values, st.saved.extra);
        const presets = (st.presets || []).filter(x => x.engine === e.id && (!x.model || x.model === st.model.id));
        if (st.settings === 'preset' && !presets.some(x => x.id === st.preset)) st.settings = 'last';
        if (!presets.some(x => x.id === st.preset)) st.preset = presets[0] ? presets[0].id : null;
        const preview = h('div', { class: 'cmd' });
        const showPreview = () => { const pr = presets.find(x => x.id === st.preset);
          put(preview, st.settings === 'preset' && pr ? (flagsText(pr.values, pr.extra) || `${e.name}'s own defaults. Nothing changed.`) : (now || `${e.name}'s own defaults. Nothing changed.`));
          previewLabel.textContent = st.settings === 'preset' && pr ? `In ${pr.name}` : r.last ? 'Used last time' : r.defaults ? `${e.name}'s startup settings` : 'Today'; };
        const previewLabel = h('div', { class: 'label' });
        const presetSel = presets.length ? h('select', { class: 'field as-model', 'aria-label': 'Preset', onchange: ev => { st.preset = ev.target.value; showPreview(); } }, presets.map(x => h('option', { value: x.id, selected: x.id === st.preset }, x.name))) : null;
        const choice = (id, title, text) => h('button', { class: `engine-opt${st.settings === id ? ' on' : ''}`, 'data-id': id, onclick: ev => { st.settings = id; [...ev.currentTarget.parentNode.children].forEach(b => b.classList.toggle('on', b === ev.currentTarget)); if (presetSel) presetSel.hidden = id !== 'preset'; showPreview(); } },
          h('b', {}, title), h('small', {}, text));
        put(settingsEl, h('div', { class: 'label' }, 'Settings'),
          h('div', { class: 'engine-pick as-choices' },
            choice('last', 'The settings I used last', `Whatever you last started this model with on ${e.name}. Changes when you start it differently.`),
            choice('saved', 'Keep these settings', 'The settings as they are today, even if you start it differently later.'),
            presets.length ? choice('preset', 'A preset', `One of your saved presets for ${e.name}. Changes when you change the preset.`) : null),
          presetSel, previewLabel, preview);
        if (presetSel) presetSel.hidden = st.settings !== 'preset';
        if (presetSel) presetSel.style.marginTop = '10px';
        showPreview();
        addBtn.disabled = false;
      } catch (err) { put(settingsEl, h('div', { class: 'notice warn' }, err.message)); }
    }
    function pickModel(id) {
      st.model = models.find(m => m.id === id); st.engine = null; put(settingsEl, ); addBtn.disabled = true;
      const usable = enginesFor(st.model).filter(e => e.found);
      put(enginesEl, h('div', { class: 'label' }, 'Engine'),
        h('div', { class: 'engine-pick' }, usable.map(e => h('button', { class: 'engine-opt', style: { '--tint': e.tint }, 'data-id': e.id, onclick: () => pickEngine(e) }, h('b', {}, e.name), h('small', {}, e.tagline)))));
      if (usable[0]) pickEngine(usable[0]);
    }
    const select = h('select', { class: 'field as-model', 'aria-label': 'Model', onchange: e => pickModel(e.target.value) },
      models.map(m => h('option', { value: m.id }, `${m.name}${m.quant && !m.name.includes(m.quant) ? ` · ${m.quant}` : ''}${m.size ? ` · ${gb(m.size)}` : ''}`)));
    sheet({ title: 'Start a model with RoundHouse', sub: 'It starts each time RoundHouse starts, after the ones above it are ready',
      body: [h('div', { class: 'label' }, 'Model'), select, enginesEl, settingsEl],
      foot: [h('div', { class: 'grow' }), h('button', { class: 'btn', onclick: closeSheet }, 'Cancel'), addBtn] });
    pickModel(models[0].id);
  }

  function section() {
    const box = h('div', { class: 'autostart' }); A.box = box;
    const apply = r => { A.data = r; paint(); };
    function paint() {
      const D = A.data; const linux = onLinux();
      const title = linux ? 'Start when you sign in' : 'Start with Windows';
      if (!D) { put(box, h('div', { class: 'section-title' }, title), h('div', { class: 'card rows' }, h('div', {}, h('div', { class: 'grow' }, h('small', {}, 'Reading…'))))); return; }
      const signIn = h('input', { type: 'checkbox', class: 'switch', checked: D.signIn.on, 'aria-label': linux ? 'Open RoundHouse when I sign in' : 'Open RoundHouse when I sign in to Windows',
        onchange: attempt(async e => { const want = e.target.checked; try { apply(await api('autostart/signin', 'POST', { on: want })); toast(want ? 'RoundHouse will open when you sign in' : 'RoundHouse will no longer open when you sign in'); } catch (err) { e.target.checked = !want; throw err; } }) });
      const modeSeg = h('div', { class: 'seg', role: 'tablist' }, [['window', 'Open the window'], ['hidden', 'Start in the background']].map(([id, label]) =>
        h('button', { class: D.signIn.mode === id ? 'on' : '', onclick: attempt(async () => apply(await api('autostart/signin', 'POST', { mode: id }))) }, label)));
      const rows = [
        h('div', {}, h('div', { class: 'grow' }, h('div', {}, linux ? 'Open RoundHouse when I sign in' : 'Open RoundHouse when I sign in to Windows'),
          h('small', { title: D.signIn.path }, onMac() ? 'Adds a small settings file to LaunchAgents in your Library folder. macOS tells you about it, and lists it in System Settings under General, Login Items.' : linux ? 'Adds RoundHouse to the programs your desktop starts when you sign in.' : 'Adds a shortcut to your Startup folder. You can also turn it off in Windows Settings, under Startup apps.')), signIn),
        D.signIn.on ? h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'When it opens'),
          h('small', {}, D.signIn.mode === 'hidden' ? 'RoundHouse starts quietly. Open it from its shortcut, or from the icon next to the clock.' : 'RoundHouse starts and shows its window.')), modeSeg) : null,
        D.signIn.on && D.signIn.custom ? h('div', {}, h('div', { class: 'grow' }, h('small', { class: 'mono', title: D.signIn.path }, `Kept in ${D.signIn.folder}`))) : null,
        D.tray.available ? h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Show an icon next to the clock'),
          h('small', {}, D.tray.on && !D.tray.running ? 'On, but the icon is not showing. Turn it off and on again.' : 'Right-click it to open RoundHouse, see the running models and stop them, or quit. It closes when RoundHouse quits.')),
        h('input', { type: 'checkbox', class: 'switch', checked: D.tray.on, 'aria-label': 'Show an icon next to the clock', onchange: attempt(async e => { const want = e.target.checked; try { apply(await api('autostart/tray', 'POST', { on: want })); } catch (err) { e.target.checked = !want; throw err; } }) }))
          : h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Icon next to the clock'), h('small', {}, onMac() ? 'Not available on macOS. Open RoundHouse.command in its folder instead.' : 'Not available on Linux. Open RoundHouse from the applications menu instead.'))),
      ];

      const res = new Map((D.boot.results || []).map(r => [r.id, r]));
      const busy = D.boot.phase === 'running' || D.boot.phase === 'waiting';
      const list = D.models.map((m, n) => {
        const r = res.get(m.id);
        const how = m.settings === 'preset' ? (m.presetGone ? `With the settings of ${m.presetName || 'a preset'}, which was deleted` : `With the preset ${m.presetName}`) : m.settings === 'saved' ? (flagsText(m.values, m.extra) ? 'With the settings kept when it was added' : `With ${m.engineName}'s own defaults`) : 'With the settings you used last';
        const detail = m.missing ? h('small', { class: 'as-bad' }, 'This model or engine is no longer here, so it is skipped.')
          : h('small', {}, how, r ? [' · ', h('span', { class: r.state === 'failed' ? 'as-bad' : r.state === 'ready' ? 'as-good' : '' }, STATE[r.state] || r.state, r.reason && r.state === 'failed' ? `: ${r.reason}` : '')] : null);
        return h('div', { class: 'as-row' }, h('span', { class: 'as-num' }, n + 1),
          h('div', { class: 'grow' }, h('div', { class: 'as-name' }, h('span', { class: 't' }, m.modelName), h('span', { class: 'chip engine', style: { '--tint': (engineById(m.engine) || {}).tint } }, m.engineName)), detail),
          h('button', { class: 'btn quiet as-move', 'aria-label': `Move ${m.modelName} up`, title: 'Start earlier', disabled: n === 0, onclick: attempt(async () => apply(await api(`autostart/models/${m.id}/move`, 'POST', { by: -1 }))) }, icon('m6 15 6-6 6 6')),
          h('button', { class: 'btn quiet as-move', 'aria-label': `Move ${m.modelName} down`, title: 'Start later', disabled: n === D.models.length - 1, onclick: attempt(async () => apply(await api(`autostart/models/${m.id}/move`, 'POST', { by: 1 }))) }, icon('m6 9 6 6 6-6')),
          h('button', { class: 'btn danger', onclick: attempt(async () => { if (await ask({ title: `Stop starting ${m.modelName} with RoundHouse?`, text: 'It leaves this list only. The model and its settings stay as they are.', action: 'Remove', danger: true })) apply(await api(`autostart/models/${m.id}`, 'DELETE')); }) }, 'Remove'));
      });
      const ready = (D.boot.results || []).filter(r => r.state === 'ready' || r.state === 'skipped' || r.state === 'failed').length;
      const foot = h('div', {}, h('div', { class: 'grow' }, h('small', {}, busy ? `Starting them now: ${ready} of ${D.boot.results.length} done.`
        : D.models.length ? 'They start one at a time, in this order. Each waits until the one before it is ready.' : 'Nothing yet. Add a model and it starts by itself each time RoundHouse starts, for example after you sign in.')),
        D.models.length ? h('button', { class: 'btn', disabled: busy, title: 'Start the models in this list now, in order. Ones already running are left as they are.', onclick: attempt(async () => { apply(await api('autostart/run', 'POST', {})); toast('Starting the list'); }) }, 'Start them now') : null,
        h('button', { class: 'btn primary', onclick: () => addModel(apply) }, icon(I.plus), 'Add a model'));

      put(box, h('div', { class: 'section-title' }, title), h('div', { class: 'card rows' }, rows),
        h('div', { class: 'section-title' }, 'Models to start with RoundHouse'), h('div', { class: 'card rows' }, list, foot));
    }
    A.paint = paint; paint();
    attempt(async () => apply(await api('autostart')))();
    return box;
  }
  HOOKS.settings.push(() => section());
  // while the list is being started, keep the section up to date
  HOOKS.poll.push(st => {
    const b = st.features && st.features.autostart; if (!b) return;
    const sig = JSON.stringify([b.boot, b.tray]);
    if (sig === A.sig) return; A.sig = sig;
    if (S.view === 'settings' && A.box && A.box.isConnected) api('autostart').then(r => { A.data = r; if (A.box.isConnected) A.paint(); }).catch(() => {});
  });
}
