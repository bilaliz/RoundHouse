// What the settings sheets show (engine spec section 26), with nothing of the page in it, so the window and the tests use
// the same functions: which settings are listed and in what order, what a search or "Changed only" leaves, where each
// value comes from and what clearing it brings back, and what is said when there are none.
(() => {
  const set = v => v !== undefined && v !== null && v !== '' && v !== false;
  const same = (a, b) => (set(a) ? String(a) : '') === (set(b) ? String(b) : '');
  const namesOf = o => [o.flag, ...(o.aliases || [])];
  const pick = (vals, o) => { const k = namesOf(o).find(n => set((vals || {})[n])); return k ? vals[k] : undefined; };

  // The rows: the plug-in's featured settings first, then all the others in their groups. hide: flags shown elsewhere in
  // the sheet (How it loads). A search or "Changed only" looks through every setting, those included.
  function rows(options, featured, { q = '', changedOnly = false, values = {}, hide = new Set() } = {}) {
    const list = options || []; const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const feat = []; const seen = new Set();
    for (const f of featured || []) { const o = list.find(x => namesOf(x).includes(f.flag)); if (o && !seen.has(o.flag)) { seen.add(o.flag); feat.push([o, f]); } }
    const label = o => (feat.find(([x]) => x === o) || [null, null])[1];
    const filtering = !!words.length || changedOnly;
    const hit = o => { const f = label(o); const text = `${namesOf(o).join(' ')} ${o.desc || ''} ${f ? `${f.label || ''} ${f.hint || ''}` : ''} ${o.section || ''}`.toLowerCase();
      return words.every(w => text.includes(w)) && (!changedOnly || set(pick(values, o))); };
    const groupsOf = arr => { const m = new Map(); for (const o of arr) { const s = o.section || 'General'; if (!m.has(s)) m.set(s, []); m.get(s).push(o); } return [...m].map(([name, options]) => ({ name, options })); };
    if (filtering) { const hits = [...feat.map(([o]) => o), ...list.filter(o => !seen.has(o.flag))].filter(hit); return { filtering, featured: [], groups: groupsOf(hits), label, shown: hits.length, total: list.length }; }
    const top = feat.filter(([o]) => !hide.has(o.flag)); const rest = list.filter(o => !hide.has(o.flag) && !seen.has(o.flag));
    return { filtering, featured: top, groups: groupsOf(rest), label, shown: top.length + rest.length, total: list.length };
  }

  // Where a row's value comes from, in a few words, and what its Clear button brings back.
  // layers: { engine: { values }, shared: { flag: value }, from: 'model' | 'earlier' } from GET engines/<id>/options;
  // scope: 'engine' (its startup settings), 'start' or 'model'; everywhere: the flag is one of the shared load settings.
  // layers.preset: { id, label, values, from, depends } of a ready-made preset chosen here (public/features/start-presets.js);
  // scope 'live': only that is said.
  // Gives null, or { from, text, url?, clear?: { label, value } } (value undefined: empty again).
  function sourceOf(o, values, layers, { scope = 'start', engine = 'the engine', everywhere = false } = {}) {
    const cur = (values || {})[o.flag]; const L = layers || {};
    // a ready-made preset chosen in this sheet (section 40): what it gave says so, with the page it is from
    const R = L.preset;
    if (R) {
      const v = (R.values || {})[o.flag], f = (R.from || {})[o.flag] || {}; const dep = !set(cur) && (R.depends || []).find(d => d.flag === o.flag);
      if (set(v) && same(cur, v)) return { from: 'preset', text: f.text || R.label, ...(f.url ? { url: f.url } : {}), clear: { label: 'Clear', value: undefined } };
      if (set(v)) return { from: 'hand', text: `${set(cur) ? 'Set by hand' : 'Emptied by hand'}. ${R.label} says ${v === true ? 'on' : v}.`, clear: { label: `Back to ${v === true ? 'on' : v}`, value: v } };
      if (dep) return { from: 'preset', text: `${R.label}: ${dep.text.charAt(0).toLowerCase()}${dep.text.slice(1)}` };
    }
    if (scope === 'live') return null;
    if (scope === 'engine') return set(cur) ? { from: 'engine', text: `For every model started with ${engine}`, clear: { label: 'Clear', value: undefined } } : null;
    const eng = pick((L.engine || {}).values, o); const shared = pick(L.shared, o);
    const show = v => (v === true ? 'on' : String(v));
    if (!set(cur)) {
      if (set(shared)) return { from: 'off', text: `Emptied here. This model's load settings say ${show(shared)}.`, clear: { label: 'Put it back', value: shared } };
      if (set(eng)) return { from: 'off', text: `Left out for this model. ${engine}'s startup settings say ${show(eng)}.`, clear: { label: `Use ${show(eng)}`, value: eng } };
      return null;
    }
    if (set(shared) && same(cur, shared)) return { from: 'shared', text: L.from === 'earlier' ? 'From this model\'s earlier starts' : 'From this model\'s load settings, used on every engine', clear: { label: 'Clear', value: eng } };
    if (set(eng) && same(cur, eng)) return { from: 'engine', text: `From ${engine}'s startup settings`, clear: { label: 'Leave out', value: undefined } };
    const under = set(shared) ? shared : eng;
    return { from: 'model', text: everywhere ? 'For this model, on every engine that has it' : `For this model on ${engine}`, clear: { label: set(under) ? `Back to ${show(under)}` : 'Clear', value: under } };
  }

  // For a service (spec section 28.1): when it takes a setting.
  const timing = (o, engine) => (engine && engine.kind === 'service' ? (o.everyRequest ? { chip: 'with each request', title: `RoundHouse sends it when the model loads and with every request, because ${engine.name} asks for it each time.` } : { chip: 'when it loads', title: `${engine.name} takes it when it loads the model.` }) : null);

  // What a sheet says above its settings when there are none, or not all of them. r: the answer of
  // GET engines/<id>/options. Gives null, or { tone, title, text, act } (act: 'read' offers Read settings again,
  // 'engines' the Engines page). A sheet that shows no setting always gets one.
  function notice(engine, r) {
    const name = engine.name; const n = ((r && r.options) || []).length; const s = (r && r.state) || {};
    if (s.state === 'broken') return { tone: 'warn', title: `${name}'s plug-in file has a mistake in it`, text: s.why || r.error || '', act: 'engines' };
    // there, but something it needs is missing (spec section 38): what is known is shown, and Repair is offered
    const bad = (r && r.install) || (engine.incomplete ? engine : null);
    if (bad) return { tone: 'warn', title: `${name} is installed, but not complete`, act: bad.repair ? 'repair' : 'read', text: [bad.problem,
      !n ? 'Its settings can be read once it is complete.' : r.helpError || r.notInstalled ? (r.from === 'earlier' ? `The settings below were read on ${new Date(r.readAt).toLocaleDateString()}.` : 'The settings below are the ones its plug-in lists; the rest appear once it is complete.') : 'What you set here is used once it is complete.',
      bad.repair ? 'Repair says first what it will put back.' : ''].filter(Boolean).join(' ') };
    if (s.state === 'absent') return n
      ? { tone: '', title: `${name} is not installed yet`, text: engine.kind === 'service' ? 'These are the settings its plug-in lists.' : `These are the ${n === 1 ? 'one setting' : `${n} settings`} its plug-in lists. The rest appear once it is installed, when RoundHouse can ask the program itself.`, act: 'engines' }
      : { tone: '', title: `${name} is not installed yet`, text: engine.kind === 'service' ? s.why || `Its plug-in lists no settings: ${name} loads models with its own.` : 'Its settings appear once it is installed, when RoundHouse can ask the program for them.', act: 'engines' };
    const e = r && r.helpError;
    if (e) return { tone: 'warn', title: `RoundHouse could not read ${name}'s settings`, act: 'read',
      text: [e.why, e.fix, !n ? 'You can still pass any option in the extra arguments box.' : r.from === 'earlier' ? `The settings below were read on ${new Date(r.readAt).toLocaleDateString()}.` : 'Only the settings its plug-in lists are shown.'].filter(Boolean).join(' ') };
    if (n) return null;
    return { tone: '', title: `${name} has no start settings`, text: s.why || engine.noOptions || (engine.kind === 'service' ? `${name} loads models with its own settings. RoundHouse asks it for the model by name only, so there is nothing to set here.` : 'The program listed none. You can still pass any option in the extra arguments box.'), act: engine.kind === 'service' ? null : 'read' };
  }

  // The engines a model's Settings can show, the usable ones first, or why there is none. Every model has an answer.
  function enginesOf(model, engines) {
    const cannot = Object.entries((model && model.cannot) || {})[0];
    if (engines.length) { const order = [...engines].sort((a, b) => (b.found ? 1 : 0) - (a.found ? 1 : 0)); return { engines: order, first: order[0], why: null }; }
    if (cannot) return { engines: [], first: null, why: cannot[1] };
    if (model && model.category === 'projector') return { engines: [], first: null, why: 'This is a helper file that lets a chat model read pictures. Start the chat model and choose this file as its vision projector; it has no settings of its own.' };
    return { engines: [], first: null, why: `No engine in RoundHouse runs ${String((model && model.format) || 'this kind of').toUpperCase()} models yet, so there is nothing to set. Add one on the Engines page.` };
  }

  const api = { rows, sourceOf, timing, notice, enginesOf, set, same };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.SBSettings = api;
})();
