// The row at the top of every settings sheet (engine spec section 40): the four ready-made presets, the person's own saved
// presets for this engine, and "Your own" once something was set by hand. Choosing one fills the settings below; nothing
// is saved or started by it. The server works the presets out (lib/features/startpresets.js).
//   const sp = SBStartPresets.state(r)            what is chosen; r: the answer of GET engines/<id>/options
//   sp.body()                                     { preset: … } for a Save or a Start
//   settingsPanel({ …, preset: { sp, model, running, layers, values(), extra(), apply(values, extra) } })
//                                                 draws the row; layers: where sourceOf looks for what a value comes from
(() => {
  const P = () => (typeof window === 'object' ? window.SBSettings : require('./settings-list.js'));
  const F = () => (typeof window === 'object' ? window.SBFit : require('./estimate-sum.js'));
  const S0 = typeof S === 'object' ? S : null;                 // the page's state (S below is the settings rules)
  const query = o => { const q = Object.entries(o).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&'); return q ? `?${q}` : ''; };

  // chosen: { id, level, shown: { flag: value } } or null; before: what the sheet held before a preset was chosen
  function state(r, given) {
    const p = given || (r && r.preset); const sp = { id: p ? p.id : null, level: p ? p.level || 'model' : null, shown: p ? { ...(p.values || p.shown || {}) } : {}, out: {}, before: null, data: null, at: 0, told: !!p, box: null };
    // told: only a sheet where a preset is or was chosen says so; an untouched one sends what it always sent
    sp.body = () => (sp.told ? { preset: sp.id ? { id: sp.id, shown: sp.shown, level: sp.level } : { id: null } } : {});
    // Reset: back to the engine's startup settings, with the preset chosen there
    sp.reset = own => {
      const e = sp.data && sp.data.engineChoice && sp.data.presets.find(x => x.id === sp.data.engineChoice); sp.before = null; sp.out = {};
      if (!e) { sp.id = null; sp.shown = {}; return { ...own }; }
      sp.id = e.id; sp.level = 'engine'; sp.shown = Object.fromEntries(Object.entries(e.values).filter(([k]) => !P().set(own[k]))); sp.told = true;
      return { ...e.values, ...own };
    };
    return sp;
  }

  // Which settings differ from what the chosen preset gave: set, changed or emptied by hand. under: what the engine and the
  // model have for the settings a preset leaves alone; keeps: settings no preset speaks for (files, addresses, names).
  function byHand(values, shown, under = {}, keeps = []) {
    const S = P(); const skip = new Set(keeps); const out = [];
    for (const [k, v] of Object.entries(values)) if (S.set(v) && !skip.has(k) && !(S.set(shown[k]) && S.same(v, shown[k])) && !(!S.set(shown[k]) && S.same(v, under[k]))) out.push(k);
    for (const k of Object.keys(shown)) if (S.set(shown[k]) && !S.set(values[k])) out.push(k);
    return out;
  }

  // Values of the chosen preset that cannot stand beside a setting that is on now (section 43.6): taken out while it is, and
  // back when it is not. p: the preset; st: { values, extra, shown, out }, out: { flag: the setting in its way }. Gives the
  // same three anew, or null when nothing changes. A value set by hand is never touched.
  function makeRoom(p, { values, extra, shown, out }) {
    const S = P(); const no = F().ruledOut(p.unless, { values, extra }); const v = { ...values }, s = { ...shown }, o = {}; let moved = false;
    for (const { flag } of p.unless || []) {
      const mine = p.values[flag]; if (!S.set(mine) && !(p.depends || []).some(d => d.flag === flag) && !(p.each || {})[flag]) continue;
      if (no[flag]) {
        if (S.set(v[flag]) && !(S.set(s[flag]) && S.same(v[flag], s[flag]))) continue;
        o[flag] = no[flag]; if (S.set(v[flag]) || S.set(s[flag]) || out[flag] !== no[flag]) moved = true; delete v[flag]; delete s[flag];
      } else if (out[flag]) { moved = true; if (S.set(mine) && !S.set(v[flag])) { v[flag] = mine; s[flag] = mine; } }
    }
    return moved || Object.keys(out).some(f => !o[f]) ? { values: v, shown: s, out: o } : null;
  }

  // how many settings a preset sets, in one line: the others keep the engine's own values
  function reach(p, engine, out = {}) {
    const n = Object.keys(p.values || {}).filter(f => !out[f]).length; const own = `keep${n || p.depends.length ? '' : 's'} ${engine}'s own value${n || p.depends.length ? 's' : ''}`;
    if (!n) return p.depends.length ? `Sets nothing that is the same for every model; the other settings ${own}.` : `Sets nothing: every setting ${own}.`;
    return `Sets ${n === 1 ? 'one setting' : `${n} settings`}; the others ${own}.`;
  }

  function row(engine, r, c, repaint) {
    const { sp, model, running, layers } = c; const S = P();
    const el = h('div', { class: 'sp' }); sp.box = el; let failed = null, focusOn = null;
    const under = () => ({ ...(((r.layers || {}).engine || {}).values || {}), ...((r.layers || {}).shared || {}), ...((sp.data && sp.id && sp.fillOf && sp.fillOf(sp.id)) || {}) });
    const saved = () => ((S0 && S0.presets && S0.presets.presets) || []).filter(p => p.engine === engine.id && (!p.model || !model || p.model === model.id));
    const mark = () => {
      const p = sp.id && sp.data && sp.data.presets.find(x => x.id === sp.id);
      if (sp.id) layers.preset = { id: sp.id, label: p ? p.label : (r.preset || {}).label, values: sp.shown, from: p ? p.from : (r.preset || {}).from || {}, depends: (p ? p.depends : (r.preset || {}).depends || []).filter(d => !sp.out[d.flag]), each: Object.fromEntries(Object.entries((p && p.each) || {}).filter(([f]) => !sp.out[f])) };
      else delete layers.preset;
    };
    const load = async () => {
      const d = await api(`engines/${encodeURIComponent(engine.id)}/presets${query({ model: model && model.id, running })}`);
      sp.data = d; sp.at = Date.now(); return d;
    };
    sp.fillOf = id => { const p = sp.data && sp.data.presets.find(x => x.id === id); return p && p.fill ? p.fill.values : null; };
    const now = () => {
      const v = c.values(); const keeps = (sp.data && sp.data.keeps) || [];
      const hand = sp.id ? byHand(v, sp.shown, under(), keeps) : [];
      if (sp.id && !hand.length) return { on: sp.id, hand };
      const same = !sp.id && saved().find(p => window.SBSaved.same(window.SBSaved.canon(p.values || {}, r.options), v) && (p.extra || '') === (c.extra() || ''));
      if (same) return { on: `saved:${same.id}`, hand };
      const any = Object.entries(v).some(([k, x]) => S.set(x) && !keeps.includes(k));
      return { on: sp.id || any ? 'own' : null, hand };
    };
    async function choose(id) {
      const cur = now(); const v = c.values();
      if (cur.on === id) return;
      if (!sp.id || cur.hand.length) sp.before = { values: { ...v }, extra: c.extra(), id: sp.id, level: sp.level, shown: sp.shown, out: sp.out };
      focusOn = id;
      if (id === 'own') {
        const b = sp.before; sp.told = true;
        if (b) { sp.id = b.id; sp.level = b.level; sp.shown = b.shown; sp.out = b.out; sp.before = null; mark(); c.apply({ ...b.values }, b.extra); }
        else { sp.id = null; sp.shown = {}; sp.out = {}; mark(); c.apply({ ...v }, c.extra()); }
        repaint(); return;
      }
      if (id.startsWith('saved:')) {
        const p = saved().find(x => `saved:${x.id}` === id); if (!p) return;
        sp.told = sp.told || !!sp.id; sp.id = null; sp.shown = {}; sp.out = {}; mark(); c.apply(window.SBSaved.canon(p.values || {}, r.options), p.extra || ''); repaint(); return;
      }
      if (Date.now() - sp.at > 10000) await load();              // what is free may have changed since the sheet opened
      const p = sp.data.presets.find(x => x.id === id); if (!p) return;
      const next = { ...p.fill.values }; for (const { flag } of p.unless || []) if (!S.set(next[flag]) && S.set(p.values[flag])) next[flag] = p.values[flag];   // (makeRoom decides, by what the sheet holds now)
      for (const [k, x] of Object.entries(v)) if (S.set(x) && sp.data.keeps.includes(k) && !p.rules.includes(k)) next[k] = x;
      sp.id = id; sp.told = true; sp.level = sp.data.chosen && sp.data.chosen.level === 'engine' && sp.data.chosen.id === id && model ? 'engine' : 'model'; sp.shown = { ...p.values }; sp.out = {};
      const fit = makeRoom(p, { values: next, extra: c.extra(), shown: sp.shown, out: {} }); if (fit) { sp.shown = fit.shown; sp.out = fit.out; }
      mark(); c.apply(fit ? fit.values : next, c.extra()); repaint();
    }
    const nameOf = flag => { const o = (r.options || []).find(x => x.flag === flag || (x.aliases || []).includes(flag)); const f = (r.featured || []).find(x => x.flag === (o ? o.flag : flag)); return (f && f.label) || flag; };
    const outLines = p => (p.unless || []).filter(u => sp.out[u.flag]).map(u => h('p', { class: 'sp-out' }, `Leaves out ${u.label}: ${engine.name} does not take it together with ${nameOf(sp.out[u.flag])}, which is set.`));
    // what a value left out would have taken is not counted
    const memoryOf = p => { const m = p.memory; return m.kept && m.kept.flags.every(f => sp.out[f] || p.values[f] === undefined) ? m.text.replace(m.kept.text, '') : m.text; };
    // the list drawn again, with the focus where it was
    const redraw = () => {
      const a = document.activeElement; const at = a && a.closest ? a.closest('[data-flag]') : null; const flag = at && at.getAttribute('data-flag'); repaint();
      if (flag && !a.isConnected) { const x = document.querySelector(`[data-flag="${CSS.escape(flag)}"] :is(input, select, button)`); if (x) x.focus({ preventScroll: true }); }
    };
    function paint() {
      const chosen = sp.id && sp.data && sp.data.presets.find(x => x.id === sp.id);
      const room = chosen && makeRoom(chosen, { values: c.values(), extra: c.extra(), shown: sp.shown, out: sp.out });
      if (room) { sp.shown = room.shown; sp.out = room.out; mark(); const v = c.values(); if ((chosen.unless || []).some(u => !P().same(v[u.flag], room.values[u.flag]))) c.apply(room.values, c.extra()); redraw(); }
      const presets = (sp.data && sp.data.presets) || []; const mine = saved();
      if (sp.data && !presets.length && !mine.length) { put(el, null); el.hidden = true; return; }
      el.hidden = false; const st = now();
      const items = [...presets.map(p => ({ id: p.id, text: p.label })), ...mine.map(p => ({ id: `saved:${p.id}`, text: p.name, small: p.model || !model ? 'saved' : 'saved, any model' })), ...(st.on === 'own' || sp.id ? [{ id: 'own', text: 'Your own' }] : [])];
      const at0 = el.contains(document.activeElement) ? document.activeElement.getAttribute('data-preset') || st.on : null; const back = focusOn || at0; const tab = items.some(i => i.id === st.on) ? st.on : (items[0] || {}).id;
      const chip = i => h('button', { type: 'button', class: `pz-chip sp-chip${i.id === st.on ? ' on' : ''}`, role: 'radio', 'data-preset': i.id, 'aria-checked': i.id === st.on ? 'true' : 'false', tabIndex: i.id === tab ? 0 : -1, onclick: attempt(() => choose(i.id)),
        onkeydown: ev => {
          const at = items.findIndex(x => x.id === i.id); const to = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[ev.key]; if (to === undefined) return;
          ev.preventDefault(); const all = [...el.querySelectorAll('.sp-chip')]; const b = all[(to + items.length) % items.length]; all.forEach(x => { x.tabIndex = -1; }); b.tabIndex = 0; b.focus();
        } }, i.text, i.small ? h('small', {}, i.small) : null);
      const p = sp.id && presets.find(x => x.id === sp.id); const saidOf = presets.find(x => x.id === st.on); const later = saidOf ? saidOf.depends.filter(d => !sp.out[d.flag]) : [];
      const link = saidOf && saidOf.source ? h('a', { href: saidOf.source, target: '_blank', rel: 'noopener noreferrer' }, 'Where they say so') : null;
      const moreBtn = h('button', { type: 'button', class: 'linkish', 'aria-expanded': String(!!sp.more), onclick: ev => { sp.more = !sp.more; const box = el.querySelector('.sp-more'); if (box) box.hidden = !sp.more; ev.currentTarget.textContent = sp.more ? 'Less' : 'What it sets'; ev.currentTarget.setAttribute('aria-expanded', String(sp.more)); } }, sp.more ? 'Less' : 'What it sets');
      const lines = failed ? [h('p', {}, failed)] : !sp.data ? [h('p', {}, 'Working out the ready-made presets…')]
        : saidOf ? [h('p', {}, saidOf.say, link ? [' ', link, '.'] : null, ' ', moreBtn), ...outLines(saidOf), h('div', { class: 'sp-more', hidden: !sp.more }, h('p', { class: 'sp-reach' }, reach(saidOf, engine.name, sp.out)), saidOf.memory ? h('p', { class: `sp-memory${saidOf.memory.fits === false && !saidOf.memory.part ? ' warn' : ''}` }, memoryOf(saidOf)) : null,
          later.length ? h('p', {}, `${later.length === 1 ? 'One setting depends' : `${later.length} settings depend`} on the model: `, later.map(d => { const o = (r.options || []).find(x => x.flag === d.flag); const f = (r.featured || []).find(x => x.flag === d.flag); return `${(f && f.label) || (o && prettyFlag(o.flag)) || d.flag} (${d.text.charAt(0).toLowerCase()}${d.text.slice(1)})`; }).join(', '), '.') : null,
          saidOf.each && Object.keys(saidOf.each).length ? h('p', {}, 'A setting that depends on the model shows below what your models get.') : null)]
        : st.on === 'own' && p ? [h('p', {}, `${p.label}, with ${st.hand.length === 1 ? 'one setting' : `${st.hand.length} settings`} changed by hand. What you set by hand always wins. `,
          h('button', { type: 'button', class: 'linkish', onclick: attempt(() => choose(p.id)) }, `Back to ${p.label}`)), ...outLines(p)]
        : st.on === 'own' ? [h('p', {}, 'These settings stay as they are until you change them.')] : [];
      put(el, sheetHead('Preset'), h('div', { class: 'pz-chips sp-row', role: 'radiogroup', 'aria-label': `Presets for ${engine.name}` }, items.map(chip)), h('div', { class: 'sp-say', role: 'status' }, lines));
      if (back) { const b = [...el.querySelectorAll('.sp-chip')].find(x => x.getAttribute('data-preset') === back); if (b) b.focus(); focusOn = null; }   // drawn again: the focus stays where it was
    }
    mark(); paint();
    // the numbers for each model arrive after the sheet is drawn: its rows are drawn again, with the focus where it was
    const late = () => { mark(); if (!layers.preset || !Object.keys(layers.preset.each).length) { paint(); return; }
      redraw(); paint(); };
    if (!sp.data) load().then(late, e => { failed = `The ready-made presets could not be worked out: ${e.message}`; paint(); });
    return { el, paint };
  }

  const out = { state, byHand, makeRoom, reach, row };
  if (typeof module === 'object' && module.exports) module.exports = out; else window.SBStartPresets = out;
})();
