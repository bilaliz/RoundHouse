'use strict';
// The four ready-made presets of an engine, for one model or for every model (spec section 40). Pure: the plug-in, the
// engine's list of settings, the model and what is free now go in; for each preset its values, where each comes from,
// the memory it needs against what is free, and the reasons come out. RoundHouse fills the settings that have a role
// (section 28) by itself for every engine; the plug-in's "presets" adds the engine's other ones.
const field = require('./startpresets/field');
const F = require('../public/features/estimate-sum.js');
const fit = require('./fit');
const roles = require('./roles');
const { advice: cardAdvice } = require('./startpresets/card');
const { problem, set } = require('./startsettings');
const { usualOf } = require('./usual');
const { reach, makes, maker } = require('./startpresets/reach');
const { IDS, LABELS, forbidden } = field;

const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const k = n => (n >= 1024 && n % 1024 === 0 ? `${(n / 1024).toLocaleString('en-US')}K` : n.toLocaleString('en-US'));
const gb = F.gbs;
// the roles every preset decides: chosen for a model, a setting one of them leaves out is the engine's own default again
const RULED = ['context', 'gpuLayers', 'gpuMemory', 'gpuOffload', 'parallel', 'threads', 'batch', 'kvType', 'thinkingBudget'];
// what a model's makers call their answer settings, and the names engines give the same thing at start
const SAMPLING = { temperature: ['temp', 'temperature'], top_k: ['top-k'], top_p: ['top-p'], min_p: ['min-p'], repetition_penalty: ['repeat-penalty', 'repetition-penalty'] };
const SAMPLE_OK = { temperature: v => v >= 0 && v <= 5, top_k: v => Number.isInteger(v) && v > 0, top_p: v => v > 0 && v <= 1, min_p: v => v >= 0 && v < 1, repetition_penalty: v => v > 0 && v <= 3 };
// switches that only make it faster, by the names engines share, for an engine whose plug-in says nothing
const SPEED = /^(flash-attn|flash-attention|flashattention|cont-batching|continuous-batching|enable-prefix-caching|prefix-caching)$/;
// one cache for all requests at once, which does not divide the context between them
const SHARES_CACHE = /^(max-num-seqs|max-running-requests|max-concurrent-requests|max-concurrency)$/;

// a recommendation the engine's own help states: "recommended: 4", "we recommend 0.9"
function fromHelp(o) {
  const m = /\brecommended(?:\s+(?:value|setting))?(?:\s+is)?\s*[:=]?\s*["'`]?(-?[\w.+-]*\w)/i.exec(o.desc || '') || /\bwe recommend\s+(?:using\s+)?["'`]?(-?[\w.+-]*\w)/i.exec(o.desc || '');
  if (!m) return null; const v = m[1]; const list = (o.choices || []).map(String);
  return list.length ? (list.includes(v) ? v : null) : o.type === 'number' && /^-?\d+(\.\d+)?$/.test(v) ? v : null;
}

// m: plug-in; options: the engine's settings with the featured floor; resolved: roles.resolve; model: { size, meta,
// category } or null; shape; cards: [{ totalMb, freeMb, guessed? }]; ram; cpu: { real, threads }; runs: for fit.learn, each
// { ok, oom, measured, freeMb, values, extra }; card: the model's page, { text, url }; setup: what the engine's own settings
// file for this model says, { context, kv }, or { missing: true } when the model has not been set up yet. own: { values,
// extra } set by hand, which stand over the preset: a cache type among them is the one "Best for this computer" counts with.
function build({ m, options, resolved, model = null, shape = null, cards = [], ram = null, cpu = {}, runs = [], card = null, setup = null, own = null }) {
  const service = m.kind === 'service'; const P = plain(m.presets) ? m.presets : {};
  const names = o => [o.flag, ...(o.aliases || [])];
  const find = flag => options.find(o => names(o).includes(flag)) || null;
  const byName = re => options.find(o => names(o).some(n => (re instanceof RegExp ? re.test(field.norm(n)) : re.includes(field.norm(n))))) || null;
  const usable = o => !!o && o.type !== 'unknown' && !forbidden(o.flag, o);
  const role = id => { const e = resolved[id]; return e && e.state === 'option' && usable(e.options[0]) ? e : null; };
  const flagsOf = Object.fromEntries(['context', 'kvType', 'gpuLayers', 'gpuMemory'].map(id => [id, resolved[id] && resolved[id].state === 'option' ? resolved[id].flags : []]));
  const trained = (shape && shape.ctxTrain) || (model && model.meta && model.meta.ctx) || null;
  const layers = (shape && shape.layers) || (model && model.meta && model.meta.layers) || null;
  // a model file that lists the cache types it takes (Basalt's): only those are ever chosen, whatever the engine lists
  const ownKv = (shape && shape.kv) || null; const kvFlag = ownKv ? options.find(o => names(o).includes('--kv')) : null;
  const kvWord = w => { const T = ownKv.types; if (!T) return null; const x = w === 'f16' ? 'fp16' : w === 'q4' && T.nvfp4 ? 'nvfp4' : T.int8 ? 'int8' : 'fp8'; return T[x] && (w === 'f16' || T[x] < T[ownKv.own]) ? x : ownKv.own; };
  const chat = !model || !['media', 'projector', 'embedding'].includes(model.category);
  const guessed = cards.some(c => c.guessed);
  const atService = id => (service && resolved[id] && resolved[id].state === 'service' && typeof resolved[id].where === 'string' && resolved[id].where) || null;

  // a value as this setting takes it, or undefined when it does not
  function word(o, v) {
    if (v === undefined || v === null || v === '') return undefined;
    if (o.type === 'bool') return v === true || v === 'on' ? (o.negate ? 'on' : true) : v === false || v === 'off' ? (o.negate ? 'off' : undefined) : undefined;
    let s = typeof v === 'boolean' ? (['on', 'true', 'yes', '1'].map(x => (v ? x : { on: 'off', true: 'false', yes: 'no', 1: '0' }[x])).find(x => (o.choices || []).map(String).includes(x)) || undefined) : String(v);
    if (s === undefined) return undefined;
    // sizes written with a unit ("32K"): the largest of its choices that is not more than asked for
    if (typeof v === 'number' && Array.isArray(o.choices) && !o.choices.map(String).includes(s)) {
      const all = o.choices.map(c => ({ c: String(c), n: /^\d+k$/i.test(c) ? parseInt(c, 10) * 1024 : Number(c) })).filter(x => Number.isFinite(x.n)).sort((a, b) => a.n - b.n);
      const hit = all.filter(x => x.n <= v).pop() || all[0]; if (!hit) return undefined; s = hit.c;
    }
    return problem(o, s) || forbidden(o.flag, o, { value: s, given: true }) ? undefined : s;
  }

  // the settings where more or less means something, beside those with a role (section 43)
  const taken = new Set(Object.values(resolved).filter(r => r && r.state === 'option').flatMap(r => r.options.flatMap(names)));
  const flagsFor = id => new Set(resolved[id] && resolved[id].state === 'option' ? resolved[id].options.flatMap(names) : []);
  const media = !!model && model.category === 'media'; const tasks = Array.isArray(m.tasks) ? m.tasks : null;
  const chats = !tasks || tasks.some(t => /^(?:text-generation|image-text-to-text)$/.test(t));
  const kinds = { options, usable, taken, batch: flagsFor('batch'), parallel: flagsFor('parallel'), chat: model ? chat : null, chats, talks: !!(resolved.context && resolved.context.state === 'option'), trained, layers, ram, cards, cpu, ranges: m.ranges || null, featured: m.featured || [] };
  function reached(d, end) {
    const e = role('context'); const v = e && d.values[e.flags[0]]; const x = reach(end, { ...kinds, context: v === undefined ? trained : /k$/i.test(v) ? parseInt(v, 10) * 1024 : Number(v) || null });
    for (const [o, n] of x.values) d.put(o, n, d.own);
    for (const o of x.depends) d.depends.push({ flag: o.flag, text: 'Worked out for each model' });
    return x;
  }
  // the plug-in's sentence about its own values, unless this copy of the engine has none of those settings
  const sayOf = (d, id) => { const e = P[id] || {}; const mine = Object.entries(e.values || {}).filter(([, v]) => v !== null); return e.say && (!mine.length || mine.some(([f]) => { const o = find(f); return o && d.values[o.flag] !== undefined; })) ? e.say : null; };
  const leftOut = (d, x, end, own) => { const left = x.left.filter(o => d.values[o.flag] === undefined && !names(o).some(n => n in own)); if (left.length) d.why.push(`${m.name} gives no ${end} value that is right for every model for ${listed(left.slice(0, 6).map(titled))}, so ${left.length === 1 ? 'that keeps' : 'those keep'} its own value${left.length === 1 ? '' : 's'}.`); };
  const titled = o => { const f = (m.featured || []).find(y => y && names(o).includes(y.flag)); return ((f && f.label) || field.norm(o.flag).replace(/-/g, ' ')).toLowerCase(); };
  const listed = a => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

  function draft(id) {
    const values = {}, from = {}, why = [], depends = []; const rules = new Set();
    for (const r of RULED) if (resolved[r] && resolved[r].state === 'option') for (const o of resolved[r].options) for (const n of names(o)) rules.add(n);
    const put = (o, v, f) => { const w = word(o, v); if (w === undefined) return false; values[o.flag] = w; from[o.flag] = f; for (const n of names(o)) rules.add(n); return true; };
    const label = LABELS[id]; const own = { what: 'preset', text: label };
    const setRole = (r, v, f = own) => { if (r === 'kvType' && ownKv) { const w = kvFlag && kvWord(v); return w ? put(kvFlag, w, f) : false; } const e = role(r); if (!e) return false; if (r !== 'kvType') return put(e.options[0], v, f);
      const w = roles.toFlags(e, 'kvType', v); if (!w) return false; e.options.forEach(o => put(o, w[o.flag], f)); return true; };
    const later = (r, text) => { const e = role(r); if (e) for (const f of e.flags) depends.push({ flag: f, text }); };
    // the plug-in's own values, over the ones RoundHouse filled in
    const fromPlugin = (f, given = (P[id] && P[id].values) || {}) => {
      const list = Object.entries(given); const ctx = () => { const e = role('context'); const v = e && values[e.flags[0]]; return v === undefined ? trained : /k$/i.test(v) ? parseInt(v, 10) * 1024 : Number(v) || null; };
      const of = { 'model.context': () => trained, 'model.layers': () => layers, 'cpu.cores': () => cpu.real || null, 'cpu.threads': () => cpu.threads || null, 'gpu.count': () => cards.length || null, context: ctx };
      for (const [flag, v] of list.sort((a, b) => plain(a[1]) - plain(b[1]))) {
        const o = find(flag); if (!o || o.type === 'unknown' || forbidden(o.flag, o, { value: plain(v) ? undefined : v, given: true })) continue;
        if (v === null) { delete values[o.flag]; delete from[o.flag]; for (const n of names(o)) rules.delete(n); continue; }
        for (const n of names(o)) rules.add(n);
        if (!plain(v)) { if (!put(o, v, f)) { delete values[o.flag]; delete from[o.flag]; } continue; }
        let n = of[v.of] ? of[v.of]() : null;
        if (!(n > 0)) { delete values[o.flag]; if (!model && (/^model/.test(v.of) || v.of === 'context')) depends.push({ flag: o.flag, text: 'Worked out for each model' }); continue; }
        n = n * (v.times || 1); if (v.min != null) n = Math.max(v.min, n); if (v.max != null) n = Math.min(v.max, n);
        put(o, Number.isInteger(v.times || 1) ? n : Math.floor(n), f);
      }
    };
    return { id, label, values, from, why, depends, rules, put, setRole, later, fromPlugin, own };
  }
  const how = { disk: field.howOf(P).disk || F.mapsFile({ options }), offload: (plain(P.best) && P.best.offload) || (role('gpuLayers') ? 'layers' : 'none') };
  const sumOf = (values, extra = '') => (model ? F.compute({ model, shape, setup, how, st: { values, extra, options }, service, card: F.cardFor(cards, { values, extra, options }), ram, overhead: F.OVERHEAD + learned.extra, roles: flagsOf }) : null);

  // ---- what past runs say ----
  const learned = { extra: 0, crashes: [], crashCtx: [] };
  if (model && runs.length) {
    const sums = runs.map(r => ({ ...r, sum: F.compute({ model, shape, setup, how, st: { values: r.values || {}, extra: r.extra || '', options }, service, card: F.cardFor(cards, { values: r.values || {}, options }), ram, roles: flagsOf }) }));
    Object.assign(learned, fit.learn(sums, cards[0] ? cards[0].freeMb : null));
  }

  // ---- the memory a set of values needs, against what is free, in one line ----
  const PB = plain(P.best) ? P.best : {};
  const layersRole = role('gpuLayers');
  const offload = PB.offload || (layersRole ? 'layers' : 'none'); const unsure = !PB.offload && !layersRole;
  function memory(values) {
    if (!model || !model.size) return null;
    if (!chat || (!shape && !resolved.context.options)) {
      const free = cards[0] ? cards[0].freeMb * F.MB : ram ? ram.freeMb * F.MB : 0;
      return { need: model.size, free, fits: null, rough: true, text: `The model itself is about ${gb(model.size)}; ${gb(free)} is ${guessed ? 'on the graphics card' : 'free'}. RoundHouse cannot work out what it needs beside that.` };
    }
    const e = sumOf(values); const rough = e.rough; const about = rough ? 'roughly' : 'about';
    if (e.kind === 'cpu') return { need: e.need, free: e.freeRam, fits: e.fits, rough, text: `Needs ${about} ${gb(e.need)} of the computer's memory; ${gb(e.freeRam)} is free.${e.fits ? '' : ' It will probably not start.'}` };
    const has = guessed ? `the graphics card has ${gb(e.total)}` : `${gb(e.free)} is free`;
    if (e.kind === 'reserve') return { need: e.reserve, free: e.free, fits: e.fits, rough, text: `Sets aside ${gb(e.reserve)} of the graphics card, and the model needs ${about} ${gb(e.need)}; ${has}.${e.fits ? '' : ' It will probably not start.'}` };
    const rest = e.place === 'ram' || e.place === 'disk';
    // a context nobody set: what the engine makes of it, so that the figure is not a riddle
    const short = e.fitted ? ` With no context set, ${m.name} shortens it by itself, here to about ${k(Math.max(1, Math.floor(e.ctx / 1024)) * 1024)}.` : setup && setup.missing && !e.ctx ? ' The context comes on top: it is chosen when this model is set up.' : '';
    return { need: e.need, free: e.free, fits: e.fits || e.tight, rough, place: e.place, part: rest || e.cpuPart > 0.05 * F.GB,
      text: `Needs ${about} ${gb(e.need)}${e.cpuPart > 0.05 * F.GB ? ` on the graphics card and ${gb(e.cpuPart)} of the computer's memory` : ''}; ${has}.${short}${e.fits ? '' : e.tight ? (e.fitted ? '' : how.offload === 'auto' && !(shape && shape.source === 'basalt' && !shape.experts) ? ` It only just fits; ${m.name} may keep a little of it in the computer's memory.` : ' It only just fits.') : e.place === 'ram' ? ` ${m.name} keeps the rest in the computer's memory, which is slower.` : e.place === 'disk' ? ` ${m.name} reads the rest from the disk while it answers, which is very slow.` : ' It will probably not start.'}` };
  }

  // the 8-bit cache type the makers advise for this very model (their entry for it, or its page), as { flag: value }, or
  // null: advice for 4-bit, for a type this model does not take, or for the engine as a whole does not count here
  function advisedKv(d, entry) {
    const e = role('kvType'); const list = ownKv ? (kvFlag ? [kvFlag] : []) : e ? e.options : []; if (!list.length) return null;
    const own = o => { const f = d.from[o.flag]; return !!f && (f.what === 'page' || (!!entry && names(o).some(n => n in entry.values))); };
    if (!list.every(own)) return null; const got = Object.fromEntries(list.map(o => [o.flag, String(d.values[o.flag])]));
    if (ownKv) { const v = got[kvFlag.flag], T = ownKv.types; return T && /^(int8|fp8)$/.test(v) && T[v] < T[ownKv.own] ? got : null; }
    const q8 = roles.toFlags(e, 'kvType', 'q8'); return q8 && list.every(o => String(q8[o.flag]) === got[o.flag]) ? got : null;
  }
  let advice8 = null;
  // the cache types set by hand, as { flag: value }: what the context is counted with, since they win over the preset's
  const cacheOptions = ownKv ? (kvFlag ? [kvFlag] : []) : role('kvType') ? role('kvType').options : [];
  function cacheSet(st) {
    const all = F.chosen(st || {}); const got = {};
    for (const o of cacheOptions) { const n = names(o).find(x => set(all[x]) && all[x] !== true); if (n) got[o.flag] = String(all[n]); }
    return got;
  }
  const ownCache = cacheSet(own);

  const out = {};
  // ---- 1. what the makers recommend ----
  {
    // least to most: the engine's own help, its makers' general advice, the model makers' answer settings, the engine
    // makers' advice for this model, and the start command on the model's own page
    const d = draft('recommended'); const R = plain(P.recommended) ? P.recommended : null; const say = []; let n = 0;
    const cardGb = cards.length ? cards.reduce((x, c) => x + c.totalMb, 0) / 1024 : null;
    const entry = model ? field.entryFor(P, model, cardGb) : null;
    if (R && R.values) { d.fromPlugin({ what: 'maker', text: d.label, url: R.source }); if (!entry) say.push(R.say || `What ${m.name}'s makers recommend.`); }
    else if (!R) for (const o of options) { const v = usable(o) && fromHelp(o); if (v && d.put(o, v, { what: 'help', text: `Recommended in ${m.name}'s own help` })) n++; }
    const S = (shape && shape.sampling) || null; let ns = 0;
    if (S) for (const [key, list] of Object.entries(SAMPLING)) { const o = S[key] !== undefined && SAMPLE_OK[key](S[key]) ? byName(list) : null; if (o && usable(o) && d.put(o, S[key], { what: 'model', text: 'Recommended by the model\'s makers' })) ns++; }
    if (entry) { d.fromPlugin({ what: 'maker', text: `${d.label} for this model`, url: entry.source }, entry.values); say.push(entry.say || `What ${m.name}'s makers recommend for this model.`); }
    let page = null;
    if (card && card.text && model) { page = cardAdvice(card.text, { m, options, cards: cards.length }); if (page) { const mark = { what: 'page', text: 'From the model\'s page', ...(card.url ? { url: card.url } : {}) }; let nc = 0; for (const [flag, v] of Object.entries(page)) if (d.put(find(flag), v, mark)) nc++; if (nc) say.push(`${nc === 1 ? 'One setting is' : `${nc} settings are`} from the start command on the model's page.`); else page = null; } }
    if (!entry && !page && R && R.why) say.push(R.why);
    if (!R && !entry && !page) say.push(n ? `What ${m.name}'s own help recommends; everything else is its default.` : `RoundHouse knows of no settings ${m.name}'s makers recommend, so this is their defaults.`);
    if (ns) say.push(ns === 1 ? 'One answer setting is the one the model\'s makers ship with it.' : `${ns} answer settings are the ones the model's makers ship with it.`);
    if (model) advice8 = advisedKv(d, entry);
    out.recommended = { ...d, say: say.join(' '), source: (entry && entry.source) || (R && R.source) || null, checked: (R && R.checked) || null };
  }
  // ---- 2. the most ----
  {
    const d = draft('maximum');
    if (trained) d.setRole('context', trained); else if (!model) d.later('context', 'All the model was trained for'); else if (role('context')) d.why.push('RoundHouse cannot read how long a context this model was trained for, so that is left to the engine.');
    const e = role('gpuLayers'); if (e && cards.length) { if (layers) d.setRole('gpuLayers', layers + 1); else if (!model) d.later('gpuLayers', 'All of the model\'s layers'); else d.setRole('gpuLayers', 999); }
    const g = role('gpuOffload'); if (g && cards.length) { const o = g.options[0]; if (o.type === 'bool') d.setRole('gpuOffload', true); else if ([...(o.choices || []), ...(o.words || []), ...(o.suggest || [])].map(String).includes('max')) d.setRole('gpuOffload', 'max'); }
    if (cards.length) d.setRole('gpuMemory', 0.95);
    d.setRole('kvType', 'f16');
    if (!P.maximum) for (const o of options) if (usable(o) && names(o).some(n => SPEED.test(field.norm(n)))) d.put(o, true, d.own);
    const x = reached(d, 'max'); d.fromPlugin(d.own); const own = (P.maximum && P.maximum.values) || {};
    if (x.made && x.values.some(([o]) => makes(o) && d.values[o.flag] !== undefined)) d.why.push('Larger and longer results take far more memory and time, and a model may do worse far beyond the size it was made for.');
    leftOut(d, x, 'highest', own);
    d.kept = x.values.filter(([o]) => /cache/.test(field.norm(o.flag)) && x.cacheMb && !names(o).some(n => n in own)).map(([o]) => o.flag); d.caches = d.kept.length ? x.cacheMb : 0;
    out.maximum = { ...d, say: sayOf(d, 'maximum') || 'The most the engine and the model can do, whether it fits here or not.' };
  }
  // ---- 3. the lightest ----
  {
    const d = draft('minimum');
    d.setRole('context', Math.min(fit.LEAST, trained || fit.LEAST)); d.setRole('parallel', 1);
    for (const w of ['q4', 'q8', 'f16']) if (d.setRole('kvType', w)) break;
    const b = role('batch'); const def = b && Number(b.options[0].default); if (def > 0) d.setRole('batch', def >= 512 ? 256 : Math.max(1, Math.floor(def / 4)));
    if (resolved.draftModel && resolved.draftModel.state === 'option') for (const o of resolved.draftModel.options) for (const n of names(o)) d.rules.add(n);
    const x = reached(d, 'min'); d.fromPlugin(d.own); leftOut(d, x, 'lowest', (P.minimum && P.minimum.values) || {});
    const kept = [['context', String(Math.min(fit.LEAST, trained || fit.LEAST))], ['parallel', '1']].filter(([id]) => atService(id)).map(([id, v]) => `${atService(id)} to ${v}`);
    if (kept.length) d.why.push(`${m.name} keeps some settings for all its models together. To make it lighter still, set ${kept.join(' and ')} in ${m.name}.`);
    out.minimum = { ...d, say: sayOf(d, 'minimum') || (media || !chats ? 'The lightest that still does the job.' : 'The lightest that still answers a chat: a short context, one request at a time.') };
  }
  // ---- 4. worked out for this computer ----
  {
    const d = draft('best'); const why = d.why;
    const par = role('parallel'); if (par && !names(par.options[0]).some(n => SHARES_CACHE.test(field.norm(n)))) d.setRole('parallel', 1);
    // every thread waits for the slowest one, so where fast and slow cores are mixed only the fast ones are used
    if (cpu.real && d.setRole('threads', cpu.fast || cpu.real) && cpu.fast) why.push(`CPU threads: ${cpu.fast}, one for each fast core of this processor.`);
    const kv = role('kvType'); const util = role('gpuMemory'); const cx = role('context');
    const reserves = !!util && PB.reserve !== 'none' && !service;
    let p = null, alone = false;
    if (!model) {
      for (const [r, t] of [['context', 'As much as fits, for each model'], ['gpuMemory', 'Worked out from the free memory at each start'], ...(offload === 'auto' ? [] : [['gpuLayers', 'As many as fit, for each model']]), ['kvType', '8-bit only when that is what makes a long context fit']]) d.later(r, t);
      why.push('Worked out for each model when it starts, from the memory that is free at that moment.');
      const advised = new Set(((plain(P.recommended) && Array.isArray(P.recommended.models) && P.recommended.models) || []).flatMap(e => Object.keys((e && e.values) || {})));
      for (const f of advised) { const o = find(f); if (o && usable(o) && makes(o) && !(PB.values && names(o).some(n => n in PB.values))) d.depends.push({ flag: o.flag, text: 'What its makers advise for each model' }); }
    } else if (media) {
      // memory cannot be worked out for these, so the makers' own numbers for this model are the best there is
      const entry = field.entryFor(P, model, cards.length ? cards.reduce((x, c) => x + c.totalMb, 0) / 1024 : null);
      if (entry) d.fromPlugin({ what: 'maker', text: `Recommended by ${m.name}'s makers for this model`, url: entry.source }, entry.values);
      why.push(`RoundHouse cannot work out what this kind of model needs, so ${entry ? `these are the numbers ${m.name}'s makers recommend for this model` : `the settings keep ${m.name}'s own values, apart from what depends on the computer`}.`);
    } else if (!chat) why.push('RoundHouse cannot work out what this kind of model needs, so only what depends on the computer is set.');
    else {
      const known = shape && shape.kvHeads && layers; const q8 = kv && kv.values && kv.values.q8 != null;
      const per = ownKv ? { f16: F.cacheOf(shape, layers, kvWord('f16')).bytes, q8: kvFlag && kvWord('q8') && kvWord('q8') !== kvWord('f16') ? F.cacheOf(shape, layers, kvWord('q8')).bytes : null } : known || (shape && shape.mla) ? { f16: F.perToken(shape, layers, 2, 2).bytes, q8: q8 ? F.perToken(shape, layers, F.BYTES.q8_0, F.BYTES.q8_0).bytes : null } : null;
      const first = F.cardFor(cards, { values: {}, options });
      const tp = byName(['tensor-parallel-size', 'tp-size']); const more = [];
      if (usable(tp) && first && first.cards === 1 && !(PB.values && tp.flag in PB.values)) for (let n = 2; n <= cards.length; n *= 2) if (shape && shape.heads && shape.heads % n === 0) more.push(F.cardFor(cards, { values: { '--tensor-parallel-size': n }, options: [] }));
      const some = byName(['n-cpu-moe']), every = byName(['cpu-moe']); const moe = !!(shape && shape.experts > 0);
      if (per && ownKv && advice8) per.q8 = F.cacheOf(shape, layers, advice8[kvFlag.flag]).bytes;
      // a cache type set by hand is used whatever this preset says, so the context is counted with that one
      const mine = Object.keys(ownCache).length;
      if (per && mine && ownKv) { per.f16 = F.cacheOf(shape, layers, ownCache[kvFlag.flag].toLowerCase()).bytes; per.q8 = null; }
      else if (per && mine) {
        const full = { f16: 2, q8: F.BYTES.q8_0, q4: F.BYTES.q4_0 }; const shared = flag => Object.keys(full).find(w => (roles.toFlags(kv, 'kvType', w) || {})[flag] === ownCache[flag]);
        const bytes = (o, w) => { const v = ownCache[o.flag]; return v === undefined ? full[w] : F.BYTES[v.toLowerCase()] || full[shared(o.flag)] || 2; };
        const at = w => F.perToken(shape, layers, bytes(cacheOptions[0], w), bytes(cacheOptions[1] || cacheOptions[0], w)).bytes;
        per.f16 = at('f16'); per.q8 = per.q8 && mine < cacheOptions.length ? at('q8') : null;
      }
      const exact = cx || !setup ? 0 : setup.context > 0 ? setup.context : setup.missing ? 1 : 0; alone = ownKv && shape.source === 'basalt' && !shape.experts;   // Basalt keeps experts elsewhere, never a model without them
      p = fit.plan({ exact, advised: !!advice8, weights: (shape && shape.loads) || model.size || 0, layers, trained, per, card: first, more, ram, reserve: reserves ? (/^mem-fraction-static$/.test(field.norm(util.flags[0])) ? 'static' : 'all') : null, offload: alone ? 'none' : service && !PB.offload && !layersRole ? 'auto' : offload,
        canLayers: !!layersRole, canExperts: moe ? (usable(some) ? 'some' : usable(every) ? 'all' : null) : null, expertShare: shape ? shape.expertShare ?? null : null, overhead: F.OVERHEAD + learned.extra + ((ownKv && ownKv.fixed) || 0), crashes: per ? learned.crashes : [], crashCtx: learned.crashCtx });
      if (p.ctx) d.setRole('context', p.ctx);
      if (p.kv === 'q8' && advice8) for (const [flag, v] of Object.entries(advice8)) d.put(find(flag), v, d.own); else if (p.kv === 'q8') d.setRole('kvType', 'q8'); else if (p.kv && (ownKv || (kv && kv.values.f16 != null))) d.setRole('kvType', 'f16');
      if (per && mine && p.place !== 'no') why.push(`The context is counted with the conversation cache you set (${[...new Set(Object.values(ownCache))].join(' and ')}).`);
      if (p.share > 0) d.setRole('gpuMemory', p.share);
      if (p.place === 'card' && layersRole && offload !== 'auto') d.setRole('gpuLayers', layers ? layers + 1 : 999);
      if (p.place === 'layers') d.setRole('gpuLayers', p.layers);
      if (p.place === 'experts') { if (typeof p.experts === 'number' && usable(some)) d.put(some, p.experts, d.own); else if (usable(every)) d.put(every, true, d.own); else if (usable(some)) d.put(some, layers || 999, d.own); if (layersRole && offload !== 'auto') d.setRole('gpuLayers', layers ? layers + 1 : 999); }
      if (p.place === 'card' && p.cards > 1 && more.some(c => c.cards === p.cards)) d.put(tp, p.cards, d.own);

      const c = p.ctx && cx ? k(p.ctx) : null; const over = gb(p.needBytes) === gb(p.availBytes) ? `it needs a little more than the ${gb(p.availBytes)} that is ${guessed ? 'on the card' : 'free'}` : `it needs about ${gb(p.needBytes)} and ${gb(p.availBytes)} is ${guessed ? 'on the card' : 'free'}`;
      const reach = p.limit === 'model' ? ', which is all this model was trained for' : p.limit === 'slow' ? '; a longer one is slow without a graphics card' : p.limit === 'crash' ? '' : ', which is what the free memory holds';
      if (p.unknown) {
        why.push('RoundHouse cannot read this model\'s shape, so it cannot work out what a long context would need.');
        if (c) why.push(`A context of ${c} is a careful start, not a worked-out one.`);
        if (p.place === 'no') why.push(`The model alone is about ${gb(model.size)}, more than the ${gb(p.availBytes)} that is free. A smaller version of it would fit.`);
      } else if (p.place === 'card') { why.push(`The whole model fits on the graphics card${p.cards > 1 ? `s, divided over ${p.cards}` : ''}${c ? `, with a context of ${c}${reach}` : ''}.`); }
      else if (p.place === 'cpu') why.push(`There is no graphics card it can use, so it runs on the processor${c ? `, with a context of ${c}${reach}` : ''}.`);
      else if (p.place === 'auto' && p.disk) why.push(`The model is larger than the free graphics memory and the computer's memory together (${over} on the card). ${how.disk ? `${m.name} reads the rest from the disk while it answers, which is very slow.` : `${m.name} may not start, or may be very slow.`}`);
      else if (p.place === 'auto' && p.needBytes <= p.availBytes) why.push(`The model takes nearly all of the ${gb(p.availBytes)} that is ${guessed ? 'on the card' : 'free'}, with no room to spare. ${m.name} fits it itself: it may keep a little of it in the computer's memory, which is slower.`);
      else if (p.place === 'auto') why.push(`The model is larger than the free graphics memory (${over}). ${m.name} fits it itself: what does not go on the card stays in the computer's memory, which is slower.`);
      else if (p.place === 'layers') why.push(`The model is larger than the free graphics memory (${over}), so ${p.layers} of its ${layers} layers go on the card and the rest stays in the computer's memory, which is slower.`);
      else if (p.place === 'experts') why.push(`The model is larger than the free graphics memory (${over}), so ${p.experts === 'all' ? 'its experts stay' : `the experts of ${p.experts} of its ${layers} layers stay`} in the computer's memory. That is slower than the card, but faster than leaving out whole layers.`);
      else { const room = Math.max(0, p.availBytes * (first ? F.MARGIN : fit.RAM_MARGIN) - (p.needBytes - (model.size || 0))); why.push(`It does not fit: ${over}.${room > 0.3 * F.GB ? ` A version of this model of about ${gb(room)} or less would fit${first && offload === 'none' ? ', or an engine that can keep part of it in the computer\'s memory' : ''}.` : ' Stop another model first, or use a smaller one.'}`); }
      if (unsure && first && p.place === 'no') why.push(`RoundHouse is not sure whether ${m.name} can keep part of a model in the computer's memory.`);
      if (p.kv === 'q8' && p.place !== 'card' && p.place !== 'cpu') why.push(`The conversation cache is 8-bit, as its makers advise for this model${p.place === 'no' ? '' : '; that leaves more of the model on the graphics card'}.`);
      else if (p.kv === 'q8') why.push(`The conversation cache is 8-bit, ${advice8 ? 'as its makers advise for this model, and ' : ''}because that is what makes ${k(Math.min(p.ctx, p.ctx >= fit.GOAL ? fit.GOAL : p.ctx))} fit.`);
      if (learned.extra) why.push(`Corrected by a past run here, which took ${gb(learned.extra)} more than worked out.`);
      if (p.crash) why.push('A past run with a longer context ran out of memory here, so this one is shorter.');
      if (guessed) why.push('RoundHouse cannot read how much of this graphics card is free, so this counts on nearly all of it.');
    }
    d.fromPlugin(d.own);
    for (const f of Object.keys(ownCache)) { delete d.values[f]; delete d.from[f]; }   // set by hand: not the preset's to give
    // a setting the engine keeps for all its models (Ollama's OLLAMA_CONTEXT_LENGTH): what would fit here is said, not set
    if (p && p.ctx && !p.unknown && p.place !== 'no' && atService('context')) why.push(`${m.name} keeps the context length for all its models together. For this one, ${k(p.ctx)} would fit here: set ${atService('context')} to ${p.ctx} in ${m.name}.`);
    // what the engine does with a model too large for the card is no use to somebody whose model fits on it
    if (PB.say && !alone && !(p && (p.place === 'no' || p.disk || (p.place === 'card' && /\bfits?\b|main memory|whole model/.test(PB.say))))) why.push(PB.say.replace(/^It /, () => `${m.name} `));
    out.best = { ...d, say: why.join(' '), place: p ? p.place : null };
  }
  // Making pictures or video: what the engine uses by itself for this very model is known (section 42), so "Maximum" never
  // goes below it and "Minimum" never above it. Width and height count as one, by their area.
  function beyondOwn(d, most) {
    const own = o => { const v = Number(usualOf(o, { usual: m.usual, model, name: m.name }).value); return v > 0 ? v : null; };
    const mine = Object.keys(d.values).map(find).filter(o => o && makes(o) && Number(d.values[o.flag]) > 0 && own(o));
    const side = re => mine.find(o => names(o).some(n => re.test(field.norm(n)))); const w = side(/(^|-)width$/), h = side(/(^|-)height$/);
    const groups = [...(w && h ? [[w, h]] : []), ...mine.filter(o => !(w && h && (o === w || o === h))).map(o => [o])]; const gone = [];
    for (const g of groups) { const all = f => g.reduce((a, o) => a * f(o), 1); const v = all(o => Number(d.values[o.flag])), u = all(own); if (most ? v < u : v > u) { for (const o of g) { delete d.values[o.flag]; delete d.from[o.flag]; } gone.push(g.map(o => titled(o)).join(' and ')); } }
    if (gone.length) d.why.push(`${most ? 'Already larger' : 'Already smaller'} by itself for this model, so left as it is: ${gone.join(', ')}.`);
  }
  const presets = IDS.map(id => { const d = out[id];
    // what a value cannot stand beside (section 43.6): never both from one preset, and told to whoever fills a sheet or a start
    const unless = field.unlessOf(P, id, options).filter(u => find(u.flag)).map(u => ({ ...u, label: titled(find(u.flag)) }));
    for (const f of Object.keys(F.ruledOut(unless, { values: d.values }))) { delete d.values[f]; delete d.from[f]; }
    if (model && (id === 'maximum' || id === 'minimum')) beyondOwn(d, id === 'maximum');
    const mem = memory(id === 'best' ? { ...d.values, ...ownCache } : d.values);
    // the sum knows nothing of these: said beside it, not hidden
    if (mem && d.caches && d.kept.some(f => d.values[f] !== undefined)) { const text = ` Conversations it keeps may take up to ${gb(d.caches * F.MB)} of the computer's memory beside that.`; mem.text += text; mem.kept = { flags: d.kept, text }; }
    return { id, label: d.label, values: d.values, from: d.from, rules: [...d.rules], depends: d.depends.filter(x => d.values[x.flag] === undefined), say: [d.say, ...(id === 'best' ? [] : d.why)].filter(Boolean).join(' '), ...(d.source ? { source: d.source, checked: d.checked } : {}), ...(d.place ? { place: d.place } : {}), ...(unless.length ? { unless } : {}), memory: mem }; });
  // settings no preset speaks for, which stay as they are when one is chosen: files, addresses, keys, names
  const keeps = options.filter(o => forbidden(o.flag, o)).flatMap(names);
  // What any settings of this model need here, in bytes, for load on demand: { kind, need, free, fits, ctx, onCard }. onCard:
  // the part of the model on the graphics card, 0 to 1. ctx is null where the sum does not apply (no chat model, or one of
  // which neither the shape nor the context is known): then it is the file and a tenth, and half a gigabyte to work in.
  function needs(values, extra = '') {
    if (!model || !model.size) return null;
    if (!chat || (!shape && !resolved.context.options)) { const c = F.cardFor(cards, { values, extra, options }); if (!c) return null; const need = model.size * 1.1 + 512 * F.MB; return { kind: 'gpu', need, free: c.freeMb * F.MB, fits: need <= c.freeMb * F.MB, ctx: null, onCard: 1 }; }
    const e = sumOf(values, extra);
    if (e.kind === 'cpu') return { kind: 'cpu', need: e.need, free: e.freeRam, fits: e.fits, ctx: e.ctx, onCard: 0 };
    return { kind: e.kind, need: e.reserve || e.need, free: e.free, fits: e.fits, ctx: e.ctx, onCard: e.kind === 'gpu' && e.cpuPart > 0 ? e.need / (e.need + e.cpuPart) : 1 };
  }
  return { presets, keeps, needs, cacheSet };
}

// Whether an engine has presets at all: one with nothing to set at start has none (its own reason is shown).
const has = options => Array.isArray(options) && options.some(o => o.type !== 'unknown');

// Whether this engine makes pictures, video, sound or music: then a model for that is one of those it is for.
const makesMedia = (m, options) => (Array.isArray(m.tasks) ? m.tasks.some(t => !/^(?:text-generation|image-text-to-text)$/.test(t)) : !!(m.videos || m.pictures)) || maker(options || []);

module.exports = { build, has, makesMedia, IDS, LABELS, set };
