'use strict';
// What a model ran with, in the closed words and numbers a published speed may carry (lib/features/community.js):
// { context: 8192, layers: 'all', cache: '16', … }. Each value comes from the first of these that says it: what the engine
// reported back, what it was given at the start (its whole command line, so extra arguments too, or a service's load
// settings), and its own documented value when it was given nothing (section 42 of the spec). A setting none of them
// proves is left out: a likely value is never given as a known one.
const path = require('path');
const roles = require('./roles');
const usual = require('./usual');
const platform = require('./platform');

const ALLOWED = {
  context: [2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144, 1048576],
  parallel: [1, 2, 4, 8, 16, 32, 64],
  layers: ['all', 'most', 'half', 'some', 'none'],
  cache: ['16', '8', '4', 'other'],
  flash: ['on', 'off'],
  batch: [128, 256, 512, 1024, 2048, 4096, 8192],
  draft: ['off', 'draft', 'mtp', 'ngram'],
  cards: [1, 2, 3, 4, 8],
  place: ['direct', 'wsl', 'docker'],
};
// Only allowed values, in the agreed order, whatever the test's file says.
const clean = s => Object.fromEntries(Object.keys(ALLOWED).filter(k => s && ALLOWED[k].includes(s[k])).map(k => [k, s[k]]));

const ON = /^(true|on|yes|1|enabled?)$/i, OFF = /^(false|off|no|0|none|disabled?|not used)$/i;
const text = v => String(v).trim().toLowerCase();
const num = v => (typeof v === 'number' ? v : /^-?\d+(\.\d+)?$/.test(String(v).trim()) ? Number(v) : null);

// What a command line gives one option: the value of its last mention, true or false for a switch, undefined when it is
// not there. args: the words of the command. For a service: values, its load settings by name.
function given(o, args, values) {
  const names = [o.flag, ...(o.aliases || [])];
  if (values) { const k = names.find(n => values[n] !== undefined && values[n] !== null && values[n] !== ''); return k ? values[k] : undefined; }
  let found;
  args.forEach((w, i) => {
    if (o.negate && w === o.negate) found = false;
    for (const n of names) {
      if (w === n && !n.endsWith('=')) { const next = args[i + 1]; found = o.type === 'bool' ? true : next !== undefined && (!/^-/.test(next) || num(next) !== null) ? next : true; }
      else if (w.startsWith(n.endsWith('=') ? n : `${n}=`)) found = w.slice(n.length + (n.endsWith('=') ? 0 : 1));
    }
  });
  return found;
}
// a file that sets things RoundHouse does not read: what the engine does by itself then says nothing
const FILE_OF_SETTINGS = /^--?(config|config-file|config-path|preset|presets|models-preset|profile|settings|settings-file|args-file)(=|$)/i;

// ---- one setting each: a raw value to an allowed word, or undefined ----
const step = v => { const n = num(v); return n >= ALLOWED.context[0] ? ALLOWED.context.filter(x => x <= n).pop() : undefined; };
const share = x => (!(x >= 0) ? undefined : x === 0 ? 'none' : x >= 0.999 ? 'all' : x > 2 / 3 ? 'most' : x >= 1 / 3 ? 'half' : 'some');
// The bits of a cache format ("q8_0", "fp8_e4m3", "bf16", "8,8"). One with other bits, or a scheme of its own, is "other";
// a word that names no format ("auto", "native") says nothing.
function bits(v) {
  const s = text(v);
  if (/^(b?f16|fp16|b?float16|16(,16)?)$/.test(s)) return '16';
  if (/^(q8(_0)?|u?int8(_sym)?|u8|f(p|loat)?8(_?e\dm\d(fn)?)?|8(,8)?|k8v8)$/.test(s)) return '8';
  if (/^(q4(_0)?|int4|nvfp4|4(,4)?|k4v4)$/.test(s)) return '4';
  return /\d/.test(s) && /^[\w.,-]{2,20}$/.test(s) ? 'other' : undefined;
}
const DRAFTS = [[/^(mtp|draft-mtp)$/, 'mtp'], [/^(ngram|lookup)(-|$)/, 'ngram'], [/^(draft-)?dflash\d?$/, 'draft'], [/^(draft|draft-simple|draft-model|model)$/, 'draft?']];
const DRAFTING = /draft|spec(?!ial|ific)|mtp|ngram|lookup|eagle|medusa/i;

// The settings of a run. inst: the running model; m: its plug-in; options: that engine's settings; model: the library's;
// cards: how many graphics cards held it (0: none, null: not known); parallel: requests the test sent at once.
function settingsOf({ inst, m, options, model = null, cards = null, parallel = null }) {
  const out = { parallel, cards, place: placeOf(inst, m) };
  const reported = inst.reported || {}, theirs = !!inst.attached;      // another app loaded it: nothing was asked of it here
  const service = inst.kind === 'service', args = (inst.args || []).map(String), values = inst.values || {};
  const list = options || [], known = { ...roles.resolve(m, list), ...roles.extra(m, list) };
  const own = theirs || args.some(a => FILE_OF_SETTINGS.test(a)) ? () => undefined
    : o => { const u = usual.usualOf(o, { usual: m.usual || null, model, name: m.name }); return ['none', 'kind'].includes(u.from) ? undefined : u.value !== undefined ? u.value : u.text; };
  // what an option was: { v, set } (set: it was given), or null when nothing is known of it
  const was = o => { const g = theirs ? undefined : given(o, args, service ? values : null); if (g !== undefined) return { v: g, set: true }; const u = own(o); return u === undefined ? null : { v: u, set: false }; };
  const all = id => { const e = known[id]; return e && e.state === 'option' ? e.options.map(o => ({ o, w: e.setting && (theirs || given(o, args, service ? values : null) === undefined) ? null : was(o) })) : []; };
  const one = id => { const [x] = all(id); return x && x.w ? x.w.v : undefined; };

  out.context = step(reported.context !== undefined ? reported.context : one('context') !== undefined ? one('context') : (inst.asked || {}).context);
  if (reported.memory) out.layers = share(reported.memory.gpu / reported.memory.total);
  else if (all('gpuLayers').length) out.layers = layersOf(one('gpuLayers'), all('gpuLayers')[0].o, m, ((model || {}).meta || {}).layers);
  else { const v = one('gpuOffload'); if (v !== undefined) out.layers = /^(max|all)$/i.test(v) ? 'all' : /^off$/i.test(v) ? 'none' : num(v) !== null && num(v) <= 1 ? share(num(v)) : undefined; }
  if (cards === 0 && out.layers !== 'none') delete out.layers;        // asked for, but the card did not hold it
  const kv = all('kvType').map(x => (x.w ? bits(x.w.v) : undefined));
  if (kv.length && kv.every(Boolean)) out.cache = kv.every(x => x === kv[0]) ? kv[0] : 'other';
  const f = all('flash')[0];
  if (f && f.w) { const v = f.w.v === true || ON.test(f.w.v) ? 'on' : f.w.v === false || OFF.test(f.w.v) ? 'off' : undefined; out.flash = v && f.o.flag && /^-*no/i.test(f.o.flag) ? (v === 'on' ? 'off' : 'on') : v; }
  out.batch = num(reported.batch !== undefined ? reported.batch : one('batch') === undefined ? '' : one('batch')) || undefined;
  out.draft = Object.keys(DRAFT_ROLES).some(id => known[id].state === 'unsure') ? undefined : draftOf(all, list, args, service ? values : null);
  return clean(out);
}
// "all" and "none" as the plug-in explains the option's own numbers; a count against the model's layers. As many as it has
// is left out: some engines count one more for the output.
function layersOf(v, o, m, total) {
  if (v === undefined || v === true) return undefined;
  const n = num(v), special = (((m.ranges || {})[o.flag] || {}).special || {})[text(v)] || '';
  if (/^(every|all) .*(graphics|gpu)/i.test(special) || text(v) === 'all') return 'all';
  if (n === 0) return 'none';
  if (n === null || n < 0) return undefined;
  if (total > 0) return n > total ? 'all' : n < total ? share(n / total) : undefined;
  return n >= 999 ? 'all' : undefined;
}
// How words were guessed ahead. "off" only when everything the engine has for it is known to be off.
const DRAFT_ROLES = { draftModel: 1, drafting: 1, mtp: 1, ngram: 1 };
function draftOf(all, list, args, values) {
  const file = all('draftModel').map(x => (!x.w ? null : x.w.v === false || OFF.test(x.w.v) ? 'off' : x.w.set ? 'draft' : null))[0];
  const mode = all('drafting').map(x => { if (!x.w) return null; const v = text(x.w.v); if (OFF.test(v)) return 'off'; const hit = DRAFTS.find(([re]) => re.test(v)); return hit ? hit[1] : null; })[0];
  const mtp = all('mtp').map(x => (!x.w ? null : x.w.v === true || ON.test(x.w.v) ? 'mtp' : x.w.v === false || OFF.test(x.w.v) ? 'off' : null))[0];
  const ngram = all('ngram').map(x => { const n = x.w ? num(x.w.v) : null; return n > 0 ? 'ngram' : n === 0 ? 'off' : null; })[0];
  // a mode that needs a draft model says nothing without one
  const said = [file, mode === 'draft?' ? (file === undefined ? null : file) : mode, mtp, ngram].filter(x => x !== undefined);
  if (mode && !['off', 'draft?'].includes(mode)) return mode;
  if (!said.length || said.includes(null)) return undefined;
  const on = [...new Set(said.filter(x => x !== 'off'))];
  // what was given stands above a mode that is off only by itself
  const offByHand = mode === 'off' && all('drafting')[0].w.set;
  if (on.length === 1 && !offByHand) return on[0];
  // "off", unless something about drafting was given that is none of the settings above
  const placed = new Set(Object.keys(DRAFT_ROLES).flatMap(id => all(id).flatMap(x => [x.o.flag, x.o.negate, ...(x.o.aliases || [])])));
  const odd = (values ? Object.keys(values) : args.filter(a => /^-/.test(a)).map(a => a.split('=')[0])).some(a => DRAFTING.test(a) && !placed.has(a) && !list.some(o => o.flag === a && placed.has(o.flag)));
  return on.length || odd ? undefined : 'off';
}

// ---- where it ran ----
const HERE = /^(127\.0\.0\.1|localhost|\[?::1\]?)$/;
const elsewhere = inst => !!(inst && inst.upstream && !HERE.test(inst.upstream.host));
// A service RoundHouse only asks can be in a container or not without showing it, unless its program is Docker's.
function placeOf(inst, m) {
  if (elsewhere(inst)) return undefined;
  const exe = path.basename(String(inst.exe || '').replace(/\\/g, '/')).replace(/\.exe$/i, '').toLowerCase();
  if (exe === 'docker' || (inst.kind === 'service' && /-docker$/.test((m && m.id) || ''))) return 'docker';
  if (inst.kind === 'service') return undefined;
  return exe === 'wsl' || platform.WSL ? 'wsl' : exe ? 'direct' : undefined;
}

// ---- what it took ----
// Load time, and from readings of the cards during the test: the most graphics memory it held and the mean power, for the
// cards that held it. readings: [[{ usedMb, watts }, …one per card]]; base: each card's use before the model; used: the
// places of its cards. A whole number each, left out when it is not known.
const whole = (x, hi) => (Number.isFinite(x) && x >= 1 && x <= hi ? Math.round(x) : undefined);
const LIMITS = { loadMs: 36e5, peakMb: 4e6, watts: 2e4 };
function measuresOf({ loadMs = null, readings = [], base = null, used = [] }) {
  const per = f => readings.map(r => used.reduce((a, i) => (a === null || !r[i] || f(r[i], i) == null ? null : a + f(r[i], i)), used.length ? 0 : null)).filter(x => x !== null);
  const mb = base ? per((g, i) => (base[i] == null ? null : Math.max(0, g.usedMb - base[i]))) : [], w = per(g => g.watts);
  return cleanMeasures({ loadMs, peakMb: mb.length ? Math.max(...mb) : null, watts: w.length ? w.reduce((a, b) => a + b, 0) / w.length : null });
}
const cleanMeasures = x => Object.fromEntries(Object.keys(LIMITS).map(k => [k, whole((x || {})[k] == null ? NaN : +x[k], LIMITS[k])]).filter(([, v]) => v !== undefined));

module.exports = { ALLOWED, clean, cleanMeasures, settingsOf, measuresOf, elsewhere, placeOf, _test: { given, bits, step } };
