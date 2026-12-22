'use strict';
// Which value a start setting gets, and where it came from (spec section 26, "Which value wins"). One place, used by
// every way of starting: the start sheet, one click, a model asked for by name, presets, start with the computer,
// Compare and the model tests.
//
//   given for this start  >  this model on this engine  >  this model's shared load settings (section 28)
//     >  the engine's startup settings  >  the engine's own default
//
// config.defaults["<engine>"]           { values, extra }: the engine's startup settings, for every model started with it
// config.launches["<engine>::<model>"]  { values, extra, at?, base?, shared?, early?, saved? }: what the model last started
//                                       with on that engine (or was saved with, "saved", without a start).
//   base    the engine's startup settings at that moment. Only what differs from them is this model's own; the rest
//           follows the engine, so a startup setting saved later reaches models started before.
//   shared  the flags whose value was the model's shared load setting (config.loads), so not this engine's own.
//   early   a record from before "base" was kept, given one when the engine's startup settings were first changed.
//
// A ready-made preset (section 40) chosen for an engine or for a model on it is kept as a choice beside those values:
//   preset  'recommended' | 'maximum' | 'minimum' | 'best'; on a model also 'own': none, whatever the engine's is
//   left    flags that preset sets and the person emptied
// "values" then holds only what was set by hand, which always wins. What the preset gives is worked out again at every
// start (lib/startpresets.js) and laid under it: under everything of the engine's level when chosen for the engine, over the
// engine's own and the shared settings when chosen for the model.
// A record with no base (from an older RoundHouse) counts as made with today's startup settings: it gives exactly the
// values it holds, as it always did, until somebody changes something.
const roles = require('./roles');
const { ruledOut } = require('../public/features/estimate-sum.js');

const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const set = v => v !== undefined && v !== null && v !== '' && v !== false;
const same = (a, b) => (set(a) ? String(a) : '') === (set(b) ? String(b) : '');
const clean = s => ({ values: plain(s && s.values) ? s.values : {}, extra: s && typeof s.extra === 'string' ? s.extra : '' });
const keyOf = (engine, model) => `${engine}::${model}`;
const engineOf = (config, engine) => { const d = config.defaults && config.defaults[engine]; return plain(d) ? clean(d) : null; };
const recordOf = (config, engine, model) => { const r = model && config.launches && config.launches[keyOf(engine, model)]; return plain(r) ? r : null; };

const READY = ['recommended', 'maximum', 'minimum', 'best'];
const listOf = x => (Array.isArray(x) ? x.filter(f => typeof f === 'string') : []);
// The ready-made preset a start on this engine uses: { id, level: 'model' | 'engine', left } or null.
function choiceOf(config, engine, model) {
  const rec = recordOf(config, engine, model); const d = plain(config.defaults && config.defaults[engine]) ? config.defaults[engine] : null;
  if (rec && rec.preset === 'own') return null;
  if (rec && READY.includes(rec.preset)) return { id: rec.preset, level: 'model', left: listOf(rec.left) };
  if (!d || !READY.includes(d.preset)) return null;
  const without = rec && plain(rec.base) ? Object.keys(clean(rec.base).values).filter(k => set(rec.base.values[k]) && !set(clean(rec).values[k])) : [];
  return { id: d.preset, level: 'engine', left: [...listOf(d.left), ...listOf(rec && rec.left), ...without] };
}

// Whether a record holds its own value for a flag (one that is not simply the engine's startup setting at that time).
const owns = (rec, base, flag) => !(Array.isArray(rec.shared) && rec.shared.includes(flag)) && !same((rec.values || {})[flag], base.values[flag]);

// What is remembered for a model on an engine, before the model's shared load settings: its own values over the
// engine's startup settings of today. Gives { values, extra, from: 'last' | 'default' | 'none' }.
function remembered(config, engine, model) {
  const now = engineOf(config, engine); const rec = recordOf(config, engine, model);
  if (!rec) return now ? { values: { ...now.values }, extra: now.extra, from: 'default' } : { values: {}, extra: '', from: 'none' };
  if (READY.includes(rec.preset)) {                        // only what was set by hand is in the record
    const left = listOf(rec.left); const under = Object.fromEntries(Object.entries((now || clean(null)).values).filter(([k, v]) => set(v) && !left.includes(k)));
    const b = plain(rec.base) ? clean(rec.base).extra : ''; const mine = clean(rec);
    return { values: { ...under, ...mine.values }, extra: mine.extra === b ? (now || clean(null)).extra : mine.extra, from: 'last' };
  }
  const D = now || clean(null); const base = plain(rec.base) ? clean(rec.base) : D; const mine = clean(rec);
  const values = {};
  for (const [k, v] of Object.entries(mine.values)) {
    const x = owns(rec, base, k) ? v : D.values[k];
    if (set(x)) values[k] = x;
  }
  for (const [k, v] of Object.entries(D.values)) {
    if (k in mine.values || !set(v)) continue;
    if (owns(rec, base, k)) continue;                       // the engine had it then, and it was left out for this model
    values[k] = v;
  }
  return { values, extra: mine.extra === base.extra ? D.extra : mine.extra, from: 'last' };
}

// The shared roles whose value for this model on this engine stands above its shared load setting: one that means
// something only on this engine ("0" for the model's own limit), so it was never shared.
function ownRoles(config, engine, model, resolved) {
  const rec = recordOf(config, engine, model); if (!rec || !plain(rec.base) || rec.early) return [];
  const base = clean(rec.base); const values = clean(rec).values;
  return roles.SHARED.filter(id => { const e = resolved && resolved[id]; if (!e || e.state !== 'option') return false;
    const names = e.options.flatMap(o => [o.flag, ...(o.aliases || [])]);
    return names.some(n => set(values[n]) && owns(rec, base, n)) && roles.fromValues({ [id]: e }, values)[id] === undefined; });
}

// The flags among values that the engine no longer offers: known only from a good reading of its settings (o: what
// engines.options gives, with the featured floor in options). They are shown, and not sent.
function gone(o, values) {
  if (!o || o.helpError || o.notInstalled || !Array.isArray(o.options) || !o.options.length) return [];
  const known = new Set(o.options.flatMap(x => [x.flag, ...(x.aliases || []), ...(x.negate ? [x.negate] : [])]));
  return Object.keys(values || {}).filter(k => !k.startsWith('@') && set(values[k]) && !known.has(k));
}

// whether two names are the same setting (one may be the other's alias)
const sameSetting = o => { const at = new Map(); ((o && o.options) || []).forEach((x, i) => { for (const n of [x.flag, ...(x.aliases || [])]) if (!at.has(n)) at.set(n, i); }); return (a, b) => a === b || (at.has(a) && at.get(a) === at.get(b)); };
// unless (a preset's, section 43.6): what the preset gives, without the values that cannot stand beside a setting given here.
function beside(given, unless, st) {
  const no = ruledOut(unless, st); return Object.fromEntries(Object.entries(given || {}).filter(([k]) => !(k in no)));
}
// What a sheet sends with a preset chosen: { values: all it shows, shown: what of them came from the preset }. Gives the
// two apart: { own: set by hand, left: emptied }. now: what the preset gives at this moment (a start uses that).
function apart(values, shown) {
  const V = values || {}, P = shown || {};
  return { own: Object.fromEntries(Object.entries(V).filter(([k, v]) => set(v) && !(set(P[k]) && same(v, P[k])))), left: Object.keys(P).filter(k => set(P[k]) && !set(V[k])) };
}
// The same settings with the preset's as they are now: "Best for this computer" may have changed since it was shown.
function renew(values, shown, now, o = null) {
  const { own, left } = apart(values, shown); const same1 = sameSetting(o); const out = { ...own };
  for (const [k, v] of Object.entries(now || {})) if (!left.some(f => same1(f, k)) && !Object.keys(own).some(f => same1(f, k))) out[k] = v;
  return out;
}

// The settings a start gets. given: { values, extra } chosen for this start, used whole, or null. loads: the model's
// shared load settings. also: values a feature adds to the remembered ones (a vision projector). o: the reading of the
// engine's settings. preset: what the ready-made preset of choiceOf gives now, { values, rules, unless? }.
// Gives { values, extra, from, fromLoads, gone: { flag: value }, preset?: { id, level, flags: [what the preset gave] } }.
function settle({ config, engine, model, resolved, loads = null, given = null, also = null, o = null, preset = null }) {
  if (given) return { ...roles.prepare({ resolved, sheet: given }), gone: {} };
  const mem = also ? { ...clean(also), from: 'last' } : remembered(config, engine, model);
  const values = { ...roles.expand(resolved, mem.values) }; const lost = {};
  for (const k of gone(o, values)) { lost[k] = values[k]; delete values[k]; }
  const choice = preset ? choiceOf(config, engine, model) : null; const keep = ownRoles(config, engine, model, resolved); let laid = null;
  if (choice) {
    const same1 = sameSetting(o); const own = clean(recordOf(config, engine, model)).values; const memo = also ? remembered(config, engine, model).values : null;
    if (choice.level === 'model') {
      // the settings the preset decides are its own here, but not one set by hand or added for this start
      for (const k of Object.keys(values)) if (preset.rules.includes(k) && !set(own[k]) && !(memo && !same(values[k], memo[k]))) delete values[k];
      for (const id of roles.SHARED) { const e = resolved && resolved[id]; if (e && e.state === 'option' && e.flags.some(f => preset.rules.includes(f))) keep.push(id); }
    }
    const L = roles.expand(resolved, Object.fromEntries(Object.entries(loads || {}).filter(([id]) => !keep.includes(id)).map(([id, v]) => [`@${id}`, v])));
    laid = Object.keys(beside(preset.values, preset.unless, { values: { ...values, ...L }, extra: mem.extra })).filter(k => !choice.left.some(f => same1(f, k)) && !Object.keys(values).some(f => same1(f, k)));
    for (const k of laid) values[k] = preset.values[k];
  }
  const last = mem.from === 'last' ? { values, extra: mem.extra } : null;
  const p = roles.prepare({ resolved, loads, last, engineDefault: last || (mem.from === 'none' && !laid) ? null : { values, extra: mem.extra }, keep });
  return { ...p, gone: lost, ...(choice ? { preset: { id: choice.id, level: choice.level, flags: laid.filter(k => same(p.values[k], preset.values[k])) } } : {}) };
}

// Remember what a model was started (or saved) with on an engine. at: when it started; without it the record is a
// save, and one that says nothing of its own is not kept. Values the engine no longer offers stay, unless dropped.
// choice: the ready-made preset chosen in the sheet, { id, shown, rules, inherited } (shown: what of values came from it;
// inherited: it is the engine's own choice, which this model only follows), or none ({ id: null }).
function keep({ config, engine, model, values, extra = '', resolved, at = 0, o = null, dropped = [], choice = null }) {
  if (!plain(config.launches)) config.launches = {};
  const key = keyOf(engine, model); const was = recordOf(config, engine, model);
  const all = { ...(values || {}) };
  if (was && o) { const mem = remembered(config, engine, model).values; for (const k of gone(o, mem)) if (!(k in all) && !dropped.includes(k)) all[k] = mem[k]; }
  const base = engineOf(config, engine) || clean(null);
  const loads = plain(config.loads) && plain(config.loads[model]) ? config.loads[model] : null; const shared = [];
  if (loads) for (const id of roles.SHARED) {
    const e = resolved && resolved[id]; if (!e || e.state !== 'option' || loads[id] === undefined) continue;
    if (roles.fromValues({ [id]: e }, all)[id] !== loads[id]) continue;
    for (const f of e.options.flatMap(x => [x.flag, ...(x.aliases || [])])) if (set(all[f])) shared.push(f);
  }
  const when = at || (was && was.at) || 0;
  const engineHas = plain(config.defaults && config.defaults[engine]) && READY.includes(config.defaults[engine].preset);
  const time = when ? { at: when } : { saved: true };
  if (choice && READY.includes(choice.id) && !choice.inherited) {
    const { own, left } = apart(all, choice.shown); const rules = listOf(choice.rules); const L = loads ? roles.expand(resolved, Object.fromEntries(Object.entries(loads).map(([k, v]) => [`@${k}`, v]))) : {};
    // a value that is the engine's own or the shared one, for a setting the preset leaves alone, goes on following it
    for (const k of Object.keys(own)) if (!rules.includes(k) && (same(own[k], base.values[k]) || same(own[k], L[k]))) delete own[k];
    for (const [k, v] of Object.entries(base.values)) if (set(v) && !rules.includes(k) && !set(all[k])) left.push(k);
    config.launches[key] = { values: own, extra: String(extra || ''), ...time, base: { values: { ...base.values }, extra: base.extra }, preset: choice.id, ...(left.length ? { left } : {}) };
    return;
  }
  let left = [];
  if (choice && choice.inherited && engineHas) { const a = apart(all, choice.shown); left = a.left; for (const k of Object.keys(all)) if (!(k in a.own) && !set(base.values[k])) delete all[k]; }
  const mark = engineHas && !(choice && choice.inherited) ? { preset: 'own' } : left.length ? { left } : {};
  const rec = { values: all, extra: String(extra || ''), ...(when ? { at: when } : { saved: true }), base: { values: { ...base.values }, extra: base.extra }, ...(shared.length ? { shared } : {}), ...mark };
  const own = left.length > 0 || mark.preset === 'own' || [...new Set([...Object.keys(all), ...Object.keys(base.values)])].some(k => owns(rec, rec.base, k)) || rec.extra !== base.extra;
  if (!when && !own) delete config.launches[key]; else config.launches[key] = rec;
}

// The engine's startup settings, saved or (null) reset. Records made before "base" existed get today's first, so what
// each model already had stays, and only what it never set follows the change.
function saveEngine(config, engine, next) {
  if (!plain(config.defaults)) config.defaults = {};
  const now = engineOf(config, engine) || clean(null);
  for (const [k, rec] of Object.entries(config.launches || {})) {
    const i = k.lastIndexOf('::'); if (i < 0 || k.slice(0, i) !== engine || !plain(rec) || plain(rec.base)) continue;
    rec.base = { values: { ...now.values }, extra: now.extra }; rec.early = true;
  }
  if (next && READY.includes(next.preset)) { const { own, left } = apart(next.values, next.shown); config.defaults[engine] = { values: own, extra: String(next.extra || ''), preset: next.preset, ...(left.length ? { left } : {}) }; }
  else if (next) config.defaults[engine] = { values: Object.fromEntries(Object.entries(next.values || {}).filter(([, v]) => set(v))), extra: String(next.extra || '') };
  else delete config.defaults[engine];
}

// ---- checking values before they are saved ----
const NUMBER = /^[-+]?(\d+(\.\d*)?|\.\d+)(e[-+]?\d+)?$/i;
const SIZE = /^\d+(\.\d+)?\s*[kmgt]i?b?$/i;
const word = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Why a value would be refused, in plain words, or null. Only what the engine's own list says for sure is held against
// a value: a word the option's text names ("auto", "all") is fine for an option that otherwise takes a number.
function problem(o, v) {
  if (!set(v)) return null;
  if (typeof v === 'object') return `${o.flag} takes one value.`;
  const s = String(v);
  if (s.length > 4000) return `The value for ${o.flag} is too long.`;
  if (/[\u0000-\u001f]/.test(s)) return `The value for ${o.flag} has a line break or a hidden character in it. Type it on one line.`;
  if (o.type === 'unknown') return `RoundHouse cannot tell what ${o.flag} takes yet. Use the extra arguments for it.`;
  if (o.type === 'bool') return v === true || v === 'on' || v === 'off' ? null : `${o.flag} is a switch: turn it on or off.`;
  if (v === true) return `${o.flag} needs a value.`;
  const list = o.choices || (o.only && o.words);
  if (list) return list.map(String).includes(s) ? null : `${o.flag} takes one of ${list.join(', ')}. "${s}" is not one of them.`;
  if (o.type === 'number' && !NUMBER.test(s)) {
    const hints = [...(o.words || []), ...(o.suggest || []), ...(o.typical || []).map(t => t[0]), o.default].filter(x => x != null).map(String);
    if (hints.includes(s)) return null;
    if (SIZE.test(s) && (hints.some(x => SIZE.test(x)) || /\d\s?[KMG]i?B?\b/.test(o.desc || ''))) return null;
    if (/^[\w.-]+$/.test(s) && new RegExp(`(^|[^\\w-])${word(s)}([^\\w-]|$)`).test(o.desc || '')) return null;
    return `${o.flag} takes a number. "${s}" is not one.`;
  }
  return null;
}
// Values as the window sends them, checked against what the engine offers: { values } or { error, flag }. A flag the
// engine no longer offers may stay as it was stored (stored: the values kept until now), never be new.
function check(o, values, stored = {}, name = 'This engine') {
  if (values !== undefined && values !== null && !plain(values)) return { error: 'Send the settings as { "values": { "--flag": value } }.' };
  const list = (o && o.options) || []; const out = {};
  for (const [k, v] of Object.entries(values || {})) {
    if (!set(v)) continue;
    const opt = list.find(x => x.flag === k) || list.find(x => (x.aliases || []).includes(k));
    if (!opt) { if (same(stored[k], v)) { out[k] = v; continue; } return { error: `${name} has no setting called ${k}.`, flag: k }; }
    const why = same(stored[k], v) ? null : problem(opt, v);
    if (why) return { error: why, flag: opt.flag };
    out[k] = v;
  }
  return { values: out };
}
const checkExtra = s => (s == null || s === '' ? null : typeof s !== 'string' ? 'The extra arguments must be text.' : s.length > 8000 ? 'The extra arguments are too long.' : /[\u0000-\u001f]/.test(s) ? 'The extra arguments must be on one line.' : null);

module.exports = { READY, choiceOf, beside, apart, renew, remembered, ownRoles, settle, keep, saveEngine, gone, check, checkExtra, problem, engineOf, recordOf, same, set };
