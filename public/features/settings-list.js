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

  // What a preset chosen for every model gives the models here, for a box that stays empty because it differs per model:
  // one number when all get the same, else the lowest to the highest. list: [{ id, name, value }]
  const shownValue = v => (v === true ? 'on' : /^-?\d{4,}$/.test(String(v)) ? Number(v).toLocaleString('en-US') : String(v));
  function eachShort(list) {
    const all = [...new Set((list || []).map(x => String(x.value)))]; if (!all.length) return null;
    if (all.length === 1) return shownValue(list[0].value);
    const n = all.map(Number); return n.every(Number.isFinite) ? `${shownValue(Math.min(...n))} to ${shownValue(Math.max(...n))}` : 'Differs by model';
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
      const each = !set(cur) && (R.each || {})[o.flag];
      if (dep || each) return { from: 'preset', text: `${R.label}: ${dep ? `${dep.text.charAt(0).toLowerCase()}${dep.text.slice(1)}` : 'set for each model'}`, ...(each ? { each } : {}) };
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

  // Values offered for a setting (spec section 41). A box's text as a number, sizes like "32K" and "4G" included.
  const MULT = { k: 1024, m: 1048576, g: 1073741824 };
  const numberOf = v => { const m = String(v ?? '').trim().match(/^(-?(?:\d+\.?\d*|\.\d+))\s*([kmg])?(?:i?b)?$/i); return m ? +m[1] * (m[2] ? MULT[m[2].toLowerCase()] : 1) : null; };
  // The list with the value set now in its place, when it is not one of them.
  function withCurrent(list, value) {
    const v = String(value ?? '').trim(); if (!v || (list || []).some(([x]) => x === v)) return list || [];
    const n = numberOf(v); const now = [v, 'set now']; if (n == null) return [now, ...list];
    let at = list.findIndex(x => x[2] !== 'special' && numberOf(x[0]) != null && numberOf(x[0]) > n);
    if (at < 0) { at = list.length; while (at > 0 && list[at - 1][2] === 'special') at--; }
    return [...list.slice(0, at), now, ...list.slice(at)];
  }
  // What is said under a box whose value passes a limit the engine documents, or one the model or this computer sets.
  // It is information only: the value is kept and used. Gives null when there is nothing to say.
  function limitNote(o, value, engine) {
    const r = o && o.range; if (!r) return null; const v = String(value ?? '').trim(); const n = numberOf(v); if (n == null) return null;
    if ((r.special && r.special[v] !== undefined) || (o.typical || []).some(([x]) => x === v)) return null;
    const f = x => Number(x).toLocaleString('en-US', { maximumFractionDigits: 6 }); const u = r.unit && !['share', 'layers', 'threads', 'bytes', 'percent'].includes(r.unit) ? ` ${r.unit}` : r.unit === 'bytes' ? ' bytes' : '';
    const still = ' You can still use this value.';
    if (r.min != null && (r.minOpen ? n <= r.min : n < r.min)) return r.minOpen ? `${engine} documents that it must be more than ${f(r.min)}${u}.${still}` : `The lowest value ${engine} documents is ${f(r.min)}${u}.${still}`;
    if (r.max == null || !(r.maxOpen ? n >= r.max : n > r.max)) return null;
    if (r.maxFrom === 'plugin' || r.maxFrom === 'help') return r.maxOpen ? `${engine} documents that it must be less than ${f(r.max)}${u}.${still}` : `The highest value ${engine} documents is ${f(r.max)}${u}.${still}`;
    if (r.why === 'context') return `This model was trained for up to ${f(r.max)} tokens. Longer can work, but its answers may get worse.`;
    if (r.why === 'layers') return `This model has ${f(r.max)} layers, so this means all of them.`;
    if (r.why === 'threads') return `This computer's processor has ${f(r.max)} threads. More is usually slower.`;
    if (r.why === 'cores') return `This computer's processor has about ${f(r.max)} real cores. More is usually slower.`;
    if (r.why === 'gpus' || r.why === 'gpuIndex') { const c = r.max + (r.why === 'gpuIndex' ? 1 : 0); return `This computer has ${c === 1 ? 'one graphics card' : `${f(c)} graphics cards`}${r.why === 'gpuIndex' ? ', counted from 0' : ''}.`; }
    if (r.why === 'vram' || r.why === 'ram') return `${r.why === 'vram' ? 'The graphics card' : 'This computer'} has ${f(r.max)}${u} of memory.`;
    return `${f(r.max)}${u} is the highest that fits ${r.maxFrom === 'model' ? 'this model' : 'this computer'}.${still}`;
  }

  // What the engine uses when nobody sets a setting (spec section 42): { value?, text, from, url? }, always with a text.
  const usualOf = (o, engine) => (o && o.usual && o.usual.text ? o.usual : { text: `${engine} does not say`, from: 'none' });
  // Whether a value set here is that one. A switch's values are true, 'on' and 'off'.
  function isUsual(u, v) {
    if (!u || u.value === undefined || !set(v)) return false;
    return typeof u.value === 'boolean' ? (v === true || v === 'on') === u.value : same(v, u.value);
  }
  // Whether something under this sheet's values says another value: the engine's startup settings, the model's own, or a
  // preset. Choosing the usual value then has to be set, or the other one would be used.
  function saidBelow(o, layers, scope) {
    const L = layers || {}; const R = L.preset || {};
    return set(pick(R.values, o)) || namesOf(o).some(n => (R.each || {})[n]) || (scope !== 'engine' && (set(pick((L.engine || {}).values, o)) || set(pick(L.shared, o))));
  }
  // The line under a setting nobody set, or null when its box says it all.
  function usualLine(o, engine) {
    const u = usualOf(o, engine); if (u.from === 'none') return o.type === 'bool' ? { from: 'usual', text: u.text } : null;
    if (u.from === 'file') return { from: 'usual', text: `From ${engine}'s settings for this model` };
    const long = u.value === undefined && (o.type === 'bool' || u.text.length > 20); const low = t => (/^[A-Z][a-z']*(?=[\s:,]|$)/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);
    const who = u.from === 'model' ? 'From the model\'s makers' : `${engine}'s default`;
    return { from: 'usual', text: long ? `${who}: ${low(u.text)}` : who, ...(u.url ? { url: u.url } : {}) };
  }
  // The values offered in a box's list, with the usual one marked, and in its place when the list lacks it.
  function withUsual(list, u, engine) {
    if (!u || u.value === undefined || typeof u.value === 'boolean') return list || [];
    const v = String(u.value); const note = u.from === 'model' ? 'from the model\'s makers' : `${engine}'s default`;
    return withCurrent(list, v).map(x => (x[0] !== v || /\bdefault\b/.test(x[1] || '') ? x : [v, x[1] && x[1] !== 'set now' ? `${x[1]}, ${note}` : note, ...x.slice(2)]));
  }

  const api = { rows, usualOf, isUsual, saidBelow, usualLine, withUsual, sourceOf, timing, notice, enginesOf, set, same, withCurrent, numberOf, limitNote, eachShort, shownValue };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.SBSettings = api;
})();
