// Saved presets (one-click settings in a model's start sheet, a list on Settings) and each engine's default model
// (on the engine's card). Server side: lib/features/presets.js.
S.presets = { presets: [], defaults: {}, aliases: [] };
const pzLoad = async () => { try { S.presets = await api('presets'); } catch { /* shown when used */ } };
const pzSet = r => { if (r && r.presets) S.presets = { presets: r.presets, defaults: r.defaults, priority: r.priority || (S.presets && S.presets.priority) || [], aliases: r.aliases || (S.presets && S.presets.aliases) || [] }; };
const pzEngineName = id => (engineById(id) || {}).name || id;
const pzModelName = id => { const m = S.lib.models.find(x => x.id === id); return m ? m.name : 'A model no longer in the library'; };
const pzCount = p => { const n = Object.keys(p.values || {}).length + (p.extra ? 1 : 0); return n ? `${n} setting${n === 1 ? '' : 's'}` : 'Engine defaults'; };
// a preset may name an option by another of its spellings (--n-gpu-layers for --gpu-layers): use the one the sheet shows
const pzCanon = (values, options) => { const out = {}; for (const [k, v] of Object.entries(values)) { const o = (options || []).find(x => x.flag === k || (x.aliases || []).includes(k)); out[o ? o.flag : k] = v; } return out; };
const pzSame = (a, b) => JSON.stringify(Object.entries(a || {}).sort()) === JSON.stringify(Object.entries(b || {}).sort());
window.SBSaved = { canon: pzCanon, same: pzSame };   // for the row of presets (start-presets.js)

// A small dialog with a name box (and, when asked, a "only for this model" switch). Gives { name, only } or null.
function pzAskName({ title, text, action, value = '', only }) {
  return new Promise(resolve => {
    const done = v => { wrap.remove(); resolve(v); };
    const submit = () => { const name = input.value.trim(); if (!name) { input.focus(); err.hidden = false; return; } done({ name, only: box ? box.checked : undefined }); };
    const input = h('input', { class: 'field', value, maxLength: 80, style: { width: '100%' }, spellcheck: false, 'aria-label': 'Name', placeholder: 'For example: Long context, CPU only', onkeydown: e => { if (e.key === 'Enter') submit(); }, oninput: () => { err.hidden = true; } });
    const err = h('small', { class: 'pz-err', hidden: true }, 'Give it a name.');
    const box = only ? h('input', { type: 'checkbox', class: 'switch', checked: only.checked, 'aria-label': only.label }) : null;
    const wrap = h('div', {}, h('div', { class: 'backdrop', style: { zIndex: 30 }, onclick: () => done(null) }),
      h('div', { class: 'dialog card', role: 'dialog', 'aria-label': title }, h('h3', {}, title), text ? h('p', {}, text) : null,
        h('div', { class: 'pz-name' }, input, err),
        box ? h('label', { class: 'pz-only' }, h('span', { class: 'grow' }, h('b', {}, only.label), h('small', {}, only.hint)), box) : null,
        h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'), h('button', { class: 'btn primary', onclick: submit }, action))));
    document.body.append(wrap); input.focus(); input.select();
  });
}
const pzRename = p => attempt(async () => {
  const r = await pzAskName({ title: 'Rename preset', text: `Apps that ask for "${p.name}" by name will need the new name.`, action: 'Rename', value: p.name });
  if (!r || r.name === p.name) return;
  pzSet(await api(`presets/${encodeURIComponent(p.id)}`, 'POST', { name: r.name })); toast('Preset renamed'); pzRefresh();
});
const pzDelete = p => attempt(async () => {
  const usedBy = Object.entries(S.presets.defaults).filter(([, d]) => d && d.preset === p.id).map(([e]) => pzEngineName(e));
  if (!await ask({ title: `Delete the preset "${p.name}"?`, danger: true, action: 'Delete preset',
    text: `Its settings are forgotten. No model or engine is touched.${usedBy.length ? ` ${listNames(usedBy)} will start ${usedBy.length > 1 ? 'their' : 'its'} default model with the last settings used instead.` : ''}` })) return;
  pzSet(await api(`presets/${encodeURIComponent(p.id)}`, 'DELETE')); toast(`"${p.name}" deleted`); pzRefresh();
});
// Redraw whatever shows presets: the page behind, and an open start sheet (it repaints itself).
const pzRefresh = () => { if (!sheetClose && (S.view === 'settings' || S.view === 'engines')) renderMain(); };

// ---- in a model's start sheet: keeping the settings below as a preset, and the ones kept (chosen in the
// row at the top of the settings, start-presets.js) ----
HOOKS.modelSheet.push(({ model, st, engine }) => {
  const box = h('div', { class: 'pz' });
  let sig = '', editing = false, eng = null, optsAt = null, lastOpts = st.options, seen = false;
  const fits = () => S.presets.presets.filter(p => eng && p.engine === eng.id && (!p.model || p.model === model.id));
  const paint = () => {
    if (!eng) { put(box, null); return; }
    const list = fits(); const loaded = st.options !== optsAt;
    const saveBtn = h('button', { class: 'btn quiet', disabled: !loaded, title: 'Keep the settings above under a name, to start this way again in one click', onclick: attempt(async () => {
      const r = await pzAskName({ title: 'Save as preset', text: `The settings in this sheet for ${eng.name}, under a name you choose.`, action: 'Save preset',
        only: { checked: true, label: `Only for ${model.name}`, hint: 'Apps can then start this model by the preset name. Turn off to offer it for every model this engine runs.' } });
      if (!r) return;
      const out = await api('presets', 'POST', { name: r.name, engine: eng.id, values: st.values, extra: st.extra, model: r.only ? model.id : null });
      pzSet(out); toast(`Saved as "${r.name}"`); sig = ''; tick(); if (st.redrawPresets) st.redrawPresets();
    }) }, 'Save as preset…');
    const editBtn = list.length ? h('button', { class: 'btn quiet', onclick: () => { editing = !editing; sig = ''; tick(); } }, editing ? 'Done' : 'Edit') : null;
    put(box, sheetHead('Your saved presets', editBtn, saveBtn),
      editing ? h('div', { class: 'card rows pz-edit' }, list.map(p => h('div', {}, h('div', { class: 'grow' }, h('div', {}, p.name), h('small', {}, `${pzCount(p)}, for ${p.model ? 'this model only' : `any model on ${eng.name}`}`)),
        h('button', { class: 'btn', onclick: async () => { await pzRename(p)(); sig = ''; tick(); } }, 'Rename'), h('button', { class: 'btn danger', onclick: async () => { await pzDelete(p)(); if (!fits().length) editing = false; sig = ''; tick(); } }, 'Delete'))))
        : h('div', { class: 'pz-none' }, list.length ? 'The ones you saved are in the row of presets, above the settings.' : `None for ${eng.name} yet. Save the settings above under a name, and they are one of the choices next time.`));
  };
  // the sheet chooses its engine after this is drawn, and again whenever the user picks another: follow it
  const tick = () => {
    if (box.isConnected) seen = true; else if (seen) { clearInterval(timer); return; }
    // the options the previous engine had: once st.options is another list, this engine's settings have arrived
    const e = engine();
    if (e !== eng) { eng = e; optsAt = lastOpts; editing = false; }
    lastOpts = st.options;
    const now = [eng && eng.id, st.options !== optsAt, JSON.stringify(st.values), st.extra, editing, S.presets.presets.length, S.presets.presets.map(p => p.name).join('|')].join('¦');
    if (now !== sig) { sig = now; paint(); }
  };
  const timer = setInterval(tick, 250); tick();
  return box;
});

// ---- on an installed engine's card: its default model ----
function pzChooseDefault(e) {
  const d = S.presets.defaults[e.id] || {};
  const st = { model: d.model && S.lib.models.some(m => m.id === d.model) ? d.model : null, preset: d.preset || '', q: '' };
  const models = S.lib.models.filter(m => (m.runs ? m.runs.includes(e.id) : e.formats.includes(m.format)) && m.category !== 'media' && m.category !== 'projector');
  const listEl = h('div', { class: 'card pz-models', role: 'listbox', 'aria-label': 'Models' }); const setEl = h('div', {});
  const saveBtn = h('button', { class: 'btn primary big', disabled: !st.model, onclick: attempt(async () => {
    pzSet(await api(`presets/defaults/${encodeURIComponent(e.id)}`, 'POST', { model: st.model, preset: st.preset || null }));
    closeSheet(); toast(`${pzModelName(st.model)} is now ${e.name}'s default`); renderMain(); }) }, 'Set as default');
  const paintList = () => {
    const q = st.q.trim().toLowerCase(); const rows = models.filter(m => !q || `${m.name} ${m.quant || ''} ${m.repo || ''}`.toLowerCase().includes(q));
    put(listEl, rows.length ? rows.map(m => h('button', { class: `pz-model${st.model === m.id ? ' on' : ''}`, role: 'option', 'aria-selected': st.model === m.id ? 'true' : 'false',
      onclick: () => { st.model = m.id; if (st.preset) { const p = S.presets.presets.find(x => x.id === st.preset); if (p && p.model && p.model !== m.id) st.preset = ''; } saveBtn.disabled = false; paintList(); paintSet(); } },
      h('span', { class: 'pz-radio' }), h('span', { class: 'grow' }, h('b', {}, m.name), h('small', {}, [m.quant, m.meta && m.meta.params, gb(m.size)].filter(Boolean).join(', ')))))
      : h('div', { class: 'empty', style: { padding: '24px' } }, models.length ? 'Nothing matches.' : `No model in your library runs on ${e.name}.`));
  };
  const paintSet = () => {
    if (!st.model) { put(setEl, null); return; }
    const also = Object.entries(S.presets.defaults).filter(([en, x]) => en !== e.id && x && x.model === st.model).map(([en]) => en);
    const order = S.presets.priority || []; const first = [e.id, ...also].sort((a, b) => order.indexOf(a) - order.indexOf(b))[0];
    const shared = also.length ? h('div', { class: 'notice pz-shared' }, h('div', { class: 'grow' }, h('b', {}, `Also the default for ${listNames(also.map(pzEngineName))}`),
      `When an app asks for this model, ${pzEngineName(first)} is tried first, because it is higher in the engine order. Change the order in Settings, under Which engine runs a model.`)) : null;
    const ps = S.presets.presets.filter(p => p.engine === e.id && (!p.model || p.model === st.model));
    put(setEl, shared, h('div', { class: 'label' }, 'Start it with'),
      h('select', { class: 'field', style: { width: '100%' }, 'aria-label': 'Settings to start it with', onchange: ev => { st.preset = ev.target.value; } },
        h('option', { value: '' }, 'The settings it was last started with'), ps.map(p => h('option', { value: p.id, selected: st.preset === p.id }, `Preset: ${p.name}`))),
      h('small', { class: 'pz-hint' }, ps.length ? 'A preset keeps the same settings every time.' : `Save a preset from ${pzModelName(st.model)}'s start sheet to choose it here.`));
  };
  paintList(); paintSet();
  const search = h('label', { class: 'search', style: { maxWidth: 'none', display: 'block', margin: '0 0 10px' } }, icon(I.search), h('input', { class: 'field', type: 'search', placeholder: `Search ${models.length} models`, 'aria-label': 'Search models', oninput: ev => { st.q = ev.target.value; paintList(); } }));
  const clearBtn = d.model ? h('button', { class: 'btn danger', onclick: attempt(async () => { pzSet(await api(`presets/defaults/${encodeURIComponent(e.id)}`, 'POST', { model: null })); closeSheet(); toast(`${e.name} has no default model now`); renderMain(); }) }, 'Clear default') : null;
  sheet({ title: `Default model for ${e.name}`, sub: 'Start it from the engine\'s line in one click. Apps that name it at the shared address start it too.',
    body: [h('div', { class: 'label' }, 'Model'), models.length > 8 ? search : null, listEl, setEl],
    foot: [h('div', { class: 'grow' }), clearBtn, h('button', { class: 'btn', onclick: closeSheet }, 'Cancel'), saveBtn] });
}
function pzDefaultOf(e) {
  if (e.broken || !e.found) return null;
  const d = S.presets.defaults[e.id], has = d && d.model && S.lib.models.some(m => m.id === d.model);
  return { d, has, p: has && d.preset ? S.presets.presets.find(x => x.id === d.preset) : null };
}
HOOKS.engineCard.push(e => {
  const x = pzDefaultOf(e); if (!x) return null; const { d, has, p } = x;
  return h('div', { class: 'eng-set pz-default' },
    h('div', { class: 'grow' }, h('b', {}, 'Default model'),
      h('p', {}, has ? `${pzModelName(d.model)}, with ${p ? `the preset "${p.name}"` : 'the settings it was last started with'}` : 'None chosen. Choose one to start it from this line in one click.')),
    h('button', { class: 'btn', onclick: () => pzChooseDefault(e) }, has ? 'Change' : 'Choose…'));
});
// its line's own button, when a default is chosen
HOOKS.engineMain.push(e => {
  const x = pzDefaultOf(e); if (!x || !x.has) return null; const { d, p } = x;
  const running = live().find(i => i.model === d.model && i.engine === e.id);
  return h('button', { class: 'btn starts', disabled: !!running, title: running ? `${pzModelName(d.model)} is ${running.status === 'ready' ? 'running' : 'starting'}` : `Start ${pzModelName(d.model)} with ${p ? `the preset "${p.name}"` : 'the settings it was last started with'}`,
      onclick: attempt(async ev => { const b = ev.currentTarget; b.disabled = true; try { await api(`presets/start/${encodeURIComponent(e.id)}`, 'POST'); toast(`Starting ${pzModelName(d.model)}`); await poll(); go('running'); } catch (err) { b.disabled = false; throw err; } }) },
      running ? (running.status === 'ready' ? 'Running' : 'Starting…') : 'Start default');
});

// ---- Models page row: which engine starts it by default (only shown once the core calls the modelRow hook) ----
HOOKS.modelRow.push(m => {
  const engs = Object.entries(S.presets.defaults).filter(([, d]) => d && d.model === m.id).map(([e]) => pzEngineName(e));
  return engs.length ? h('small', { class: 'pz-def-chip', title: `The default model for ${listNames(engs)}` }, 'Default') : null;
});

// ---- Settings: the order engines are tried in ----
HOOKS.settings.push(() => {
  const order = (S.presets.priority || []).map(engineById).filter(e => e && e.found && !e.broken);
  if (!order.length) return null;
  const move = (i, by) => attempt(async () => {
    const ids = (S.presets.priority || []).slice(); const a = ids.indexOf(order[i].id), b = ids.indexOf(order[i + by].id); [ids[a], ids[b]] = [ids[b], ids[a]];
    pzSet(await api('presets/priority', 'POST', { order: ids })); renderMain(); });
  const why = e => { const d = S.presets.defaults[e.id]; return d && d.model ? `Default model: ${pzModelName(d.model)}` : 'No default model'; };
  return [h('div', { class: 'section-title' }, 'Which engine runs a model'),
    h('div', { class: 'card rows pz-order' },
      h('div', {}, h('div', { class: 'grow' }, h('small', {}, 'When an app asks for a model that more than one engine is set up to run (as its default model, a preset, or where it last ran), the engine higher in this list is tried first. If it cannot start the model, the next one is tried.'))),
      order.map((e, i) => h('div', {}, h('span', { class: 'pz-rank' }, String(i + 1)), h('div', { class: 'grow' }, h('div', {}, e.name), h('small', {}, why(e))),
        h('button', { class: 'btn quiet', disabled: i === 0, 'aria-label': `Move ${e.name} up`, onclick: move(i, -1) }, 'Up'),
        h('button', { class: 'btn quiet', disabled: i === order.length - 1, 'aria-label': `Move ${e.name} down`, onclick: move(i, 1) }, 'Down'))))];
});

// ---- Settings: every preset ----
HOOKS.settings.push(() => {
  const list = S.presets.presets.slice().sort((a, b) => pzEngineName(a.engine).localeCompare(pzEngineName(b.engine)) || a.name.localeCompare(b.name));
  return [h('div', { class: 'section-title' }, 'Presets'),
    h('div', { class: 'card rows' },
      list.map(p => h('div', {}, h('div', { class: 'grow' }, h('div', {}, p.name), h('small', {}, [pzEngineName(p.engine), p.model ? pzModelName(p.model) : 'Any model', pzCount(p), p.note].filter(Boolean).join(', '))),
        h('button', { class: 'btn', onclick: pzRename(p) }, 'Rename'), h('button', { class: 'btn danger', onclick: pzDelete(p) }, 'Delete'))),
      h('div', {}, h('div', { class: 'grow' }, h('small', {}, list.length
        ? 'Named settings you saved from a model\'s start sheet. Apps can ask for a preset by its name at the shared address, and it starts with these settings.'
        : 'No presets yet. Open a model, choose its settings, and press Save as preset. It then starts that way in one click.')))) ];
});

// ---- Settings: aliases, one name that tries a list of presets and models in order ----
const pzEntryName = t => { if (t.kind === 'preset') { const p = S.presets.presets.find(x => x.id === t.id); return p ? `Preset: ${p.name}` : 'A preset that was deleted'; } return pzModelName(t.id); };
function pzEditAlias(a) {
  const st = { name: a ? a.name : '', targets: a ? a.targets.map(t => ({ ...t })) : [] };
  const listEl = h('div', {}); const err = h('small', { class: 'pz-err', hidden: true });
  const models = S.lib.models.filter(m => m.category !== 'projector' && m.category !== 'media').slice().sort((x, y) => x.name.localeCompare(y.name));
  const nameIn = h('input', { class: 'field mono', value: st.name, maxLength: 80, spellcheck: false, style: { width: '100%' }, 'aria-label': 'Alias name', placeholder: 'For example: coder',
    oninput: e => { st.name = e.target.value.trim(); err.hidden = true; } });
  const picker = h('select', { class: 'field', style: { flex: '1', minWidth: '0' }, 'aria-label': 'Model or preset to add' });
  const fillPicker = () => {
    const has = new Set(st.targets.map(t => `${t.kind}:${t.id}`));
    const ps = S.presets.presets.filter(p => !has.has(`preset:${p.id}`)); const ms = models.filter(m => !has.has(`model:${m.id}`));
    put(picker, h('option', { value: '' }, 'Choose a model or preset…'),
      ps.length ? h('optgroup', { label: 'Presets' }, ps.map(p => h('option', { value: `preset:${p.id}` }, `${p.name}, on ${pzEngineName(p.engine)}`))) : null,
      h('optgroup', { label: 'Models' }, ms.map(m => h('option', { value: `model:${m.id}` }, m.name))));
  };
  const paint = () => {
    put(listEl, st.targets.length ? h('div', { class: 'card rows pz-order' }, st.targets.map((t, i) => h('div', {}, h('span', { class: 'pz-rank' }, String(i + 1)),
      h('div', { class: 'grow' }, h('div', {}, pzEntryName(t)), h('small', {}, i === 0 ? 'Tried first' : 'If the ones above cannot answer')),
      h('button', { class: 'btn quiet', disabled: i === 0, 'aria-label': `Move ${pzEntryName(t)} up`, onclick: () => { [st.targets[i - 1], st.targets[i]] = [st.targets[i], st.targets[i - 1]]; paint(); } }, 'Up'),
      h('button', { class: 'btn quiet', disabled: i === st.targets.length - 1, 'aria-label': `Move ${pzEntryName(t)} down`, onclick: () => { [st.targets[i + 1], st.targets[i]] = [st.targets[i], st.targets[i + 1]]; paint(); } }, 'Down'),
      h('button', { class: 'btn quiet', 'aria-label': `Take ${pzEntryName(t)} out`, onclick: () => { st.targets.splice(i, 1); paint(); } }, 'Remove'))))
      : h('div', { class: 'pz-none' }, 'Nothing in it yet. Add the models or presets to try, best first.'));
    fillPicker(); saveBtn.disabled = !st.targets.length;
  };
  const addBtn = h('button', { class: 'btn', onclick: () => { const v = picker.value; if (!v) { picker.focus(); return; } const at = v.indexOf(':'); st.targets.push({ kind: v.slice(0, at), id: v.slice(at + 1) }); paint(); } }, icon(I.plus), 'Add');
  const saveBtn = h('button', { class: 'btn primary big', onclick: attempt(async () => {
    if (!st.name) { err.textContent = 'Give the alias a name.'; err.hidden = false; nameIn.focus(); return; }
    try { pzSet(await api(a ? `presets/aliases/${encodeURIComponent(a.id)}` : 'presets/aliases', 'POST', { name: st.name, targets: st.targets })); }
    catch (e) { err.textContent = e.message; err.hidden = false; nameIn.focus(); return; }
    closeSheet(); toast(a ? `"${st.name}" saved` : `"${st.name}" added`); renderMain();
  }) }, a ? 'Save' : 'Add alias');
  sheet({ title: a ? `Edit "${a.name}"` : 'New alias', sub: 'One name an app can ask for, that tries several models in order.',
    body: [h('div', { class: 'label' }, 'Name'), nameIn, err,
      h('small', { class: 'pz-hint' }, 'Apps send this as the model name. It cannot be the name of a model or preset.'),
      h('div', { class: 'label' }, 'Try in this order'), listEl,
      h('div', { class: 'pz-add' }, picker, addBtn),
      h('small', { class: 'pz-hint' }, 'The first one that is running answers. If none is running, RoundHouse starts the first one it can, and moves to the next if a start fails. If a model fails before its answer begins, the request is sent on to the next one.')],
    foot: [h('div', { class: 'grow' }), h('button', { class: 'btn', onclick: closeSheet }, 'Cancel'), saveBtn] });
  paint(); nameIn.focus();
}
const pzRenameAlias = a => attempt(async () => {
  const r = await pzAskName({ title: 'Rename alias', text: `Apps that ask for "${a.name}" will need the new name.`, action: 'Rename', value: a.name });
  if (!r || r.name === a.name) return;
  pzSet(await api(`presets/aliases/${encodeURIComponent(a.id)}`, 'POST', { name: r.name })); toast('Alias renamed'); renderMain();
});
const pzDeleteAlias = a => attempt(async () => {
  if (!await ask({ title: `Delete the alias "${a.name}"?`, danger: true, action: 'Delete alias', text: `Apps that ask for "${a.name}" will get an error. The models and presets in it are not touched.` })) return;
  pzSet(await api(`presets/aliases/${encodeURIComponent(a.id)}`, 'DELETE')); toast(`"${a.name}" deleted`); renderMain();
});
// the note on an alias's entry that is set aside for now (public/features/ondemand.js), or null
const pzAside = e => { const p = e.kind === 'preset' ? (S.presets.presets || []).find(x => x.id === e.id) : null; const all = ((odState() || {}).aside || []);
  return (p ? all.find(a => a.engine === p.engine && a.model === p.model) : e.kind === 'model' ? all.find(a => a.model === e.id) : null) || null; };
HOOKS.settings.push(() => {
  const list = (S.presets.aliases || []).slice().sort((x, y) => x.name.localeCompare(y.name));
  return [h('div', { class: 'section-title' }, 'Aliases'),
    h('div', { class: 'card rows' },
      list.map(a => { const bad = (a.entries || []).filter(e => e.error); const away = (a.entries || []).map(e => ({ e, a: pzAside(e) })).filter(x => x.a);
        return h('div', {}, h('div', { class: 'grow' }, h('div', { class: 'mono' }, a.name),
          h('small', { title: (a.entries || []).map((e, i) => `${i + 1}. ${e.label}${e.error ? ` (${e.error})` : ''}`).join('\n') }, a.targets.map((t, i) => `${i + 1}. ${pzEntryName(t).replace(/^Preset: /, '')}`).join('   ')),
          away.length ? h('small', { class: 'pz-warn' }, `Set aside until ${odClock(away[0].a.until)}: ${away[0].e.label}, ${away[0].a.why}.${away.length > 1 ? ` ${away.length - 1} more too.` : ''}`) : null,
          bad.length ? h('small', { class: 'pz-warn' }, `${bad.length === a.targets.length ? 'None' : `${bad.length} of ${a.targets.length}`} can start: ${bad[0].error}`) : null),
          h('button', { class: 'btn', onclick: () => pzEditAlias(a) }, 'Edit'), h('button', { class: 'btn', onclick: pzRenameAlias(a) }, 'Rename'), h('button', { class: 'btn danger', onclick: pzDeleteAlias(a) }, 'Delete')); }),
      h('div', {}, h('div', { class: 'grow' }, h('small', {}, list.length
        ? 'Names apps can ask for at the shared address. Each tries its models and presets in order, so a request still gets an answer when the first one is not there.'
        : 'An alias is one name, such as coder, that tries a list of models and presets in order. Give apps the alias, and change what it means here without touching the apps.')),
        h('button', { class: 'btn', onclick: () => pzEditAlias(null) }, 'New alias'))) ];
});

// the engine lines say whether the default model is running: redraw them when that changes
let pzLiveSig = '';
HOOKS.poll.push(() => {
  const sig = JSON.stringify(live().map(i => [i.model, i.engine, i.status]));
  if (sig === pzLiveSig) return; const first = !pzLiveSig; pzLiveSig = sig;
  if (!first && S.view === 'engines' && !sheetClose && !document.querySelector('.dialog')) { const main = document.getElementById('main'); const top = main.scrollTop; renderMain(); main.scrollTop = top; }
});

HOOKS.boot.push(() => { pzLoad().then(() => { if (!sheetClose && (S.view === 'engines' || S.view === 'settings')) renderMain(); }); });
