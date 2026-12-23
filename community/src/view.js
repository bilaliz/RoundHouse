// What the charts show for one set of settings: a model, its bits, a graphics card, and everything the engine ran with.
//
// The rows of one card, and those of one model, are kept as a "slice": one line for each published speed, with the setup as
// a number that means nothing outside that slice. Every chart is answered from two slices. A slice never leaves the Worker;
// answer() returns figures over setups only, and never which figures belong to the same setup.
//
//   KEYS   the settings of a view: model, bits, card, the ones a row states (SETTINGS in rules.js), then os, version, min
//   want   one value for each of them. ANY: whatever it is. null: not known, which only the bits can be asked for by
import { ENGINES, SETTINGS, MEASURES, SHOWN, OPEN_MEASURES, OPEN_SETTINGS, splitKey, modelName, describeKey, failureText, publicForm, measured, oneCard } from './rules.js';
import { MIN_SETUPS, shown, engineIds, median, quantile, groupBy, ownMedians, parseBench, fromStep, clock, round } from './store.js';

export const ANY = 'any', UNSTATED = 'unstated';
const STATED = SETTINGS.map(s => s.id), KEYS = ['model', 'bits', 'card', ...STATED, 'os', 'version', 'min'];
const START_ANY = new Set(['place', 'os', 'version']);                    // these say where, not how: any of them is a fair start
const MINS = [1, 3, 10];
const MAX_LINES = 20000;         // of a slice, the newest first
const MAX_MODELS = 12;           // columns of the chart with every model
const BITS = [1, 2, 3, 4, 5, 6, 8, 16];
const cardKey = r => `${r.gpu}|${r.mem || ''}`;
const wordsOf = k => (k === 'bits' ? BITS : (SETTINGS.find(s => s.id === k) || {}).words);

// one speed as a view sees it: { i: setup, e: engine, model, bits, card, …settings, os, version, m: measures }
function lineOf(r, i) {
  const { base, bits } = splitKey(r.mkey), l = { i, e: r.engine, model: base, bits, card: cardKey(r), os: r.os || null, version: r.version || null, m: r.measures };
  for (const k of STATED) l[k] = r.settings[k] ?? null;
  return l;
}
// Old rows are only counts for each step of a measure. Each becomes a line with that one measure, as from a setup of its own.
const oldLines = totals => totals.flatMap((t, at) => { const [id, step] = t.what.split(':'), settings = JSON.parse(t.settings || '{}'); return Array.from({ length: t.n }, (_, j) => lineOf({ ...t, settings, measures: { [id]: fromStep(+step) } }, `old${at}.${j}`)); });

// ---------- a slice ----------
export async function slice(env, kind, key) {
  const db = env.DB, [gpu, mem] = key.split('|');
  // a model's keys all start with its name and "|", and "}" is the character after "|"
  const [where, args] = kind === 'card' ? ['t.gpu = ? AND t.mem = ?', [gpu, mem]] : ['t.mkey > ? AND t.mkey < ?', [`${key}|`, `${key}}`]];
  const [rows, totals] = (await db.batch([
    db.prepare(`SELECT t.install, t.engine, t.mkey, t.gpu, t.mem, t.version, t.os, t.settings, t.measures ${shown('bench')} AND ${where} ORDER BY t.week DESC LIMIT ${MAX_LINES}`).bind(engineIds, ...args),
    db.prepare(`SELECT engine, mkey, gpu, mem, settings, what, n FROM totals t WHERE kind = 'bench' AND ${where} AND engine IN (SELECT value FROM json_each(?))`).bind(...args, engineIds),
  ])).map(r => r.results);
  const who = new Map(), number = x => who.get(x) ?? who.set(x, who.size).get(x);
  const lines = [...rows.map(parseBench).map(r => lineOf(r, number(r.install))), ...oldLines(totals)];
  // written as lists of values, which take a third of the space
  const cols = ['i', 'e', ...KEYS.slice(0, -1)];
  return { made: new Date(clock(env)).toISOString(), cols, lines: lines.map(l => [...cols.map(c => l[c]), ...SHOWN.map(id => (l.m[id] == null ? null : +l.m[id].toPrecision(6)))]) };
}
const opened = new WeakMap();
const open = s => opened.get(s) || opened.set(s, s.lines.map(a => { const l = { m: {} }; s.cols.forEach((c, i) => { l[c] = a[i]; }); SHOWN.forEach((id, i) => { l.m[id] = a[s.cols.length + i]; }); return l; })).get(s);

// ---------- does a line belong to a view ----------
// Most rows do not state every setting: the engine does not have it, or the app cannot read it. Not known is not a value, so
// such a row stays in until the person asks for another value of that setting than the one the page starts at. The page
// says next to a figure which settings its rows do not state.
const fits = (l, k, want, o) => want === ANY || l[k] === want || (l[k] == null && want === o.start[k] && STATED.includes(k));
function offBy(l, want, o) {                    // the settings that do not fit
  const off = [];
  for (const k of KEYS) { if (k === 'min') continue; if (k === 'version' ? want.version !== ANY && l.version !== o.newest[l.e] : !fits(l, k, want[k], o)) off.push(k); }
  return off;
}
// how far a line is from what was asked for: another model is furthest, then another card, then the bits
function distance(l, off, want) {
  let d = 0;
  for (const k of off) {
    const w = wordsOf(k);
    d += k === 'model' ? 1000 : k === 'card' && !oneCard(l.card.split('|')[0]) ? 900 : k === 'card' ? (l.card.split('|')[0] === want.card.split('|')[0] ? 60 : 100) : (k === 'bits' ? 16 : 4) + (l[k] == null ? 4 : ['bits', 'context', 'parallel', 'layers', 'batch', 'cards'].includes(k) && want[k] != null ? Math.abs(w.indexOf(l[k]) - w.indexOf(want[k])) : 1);
  }
  return d;
}
const changes = (l, off, o) => Object.fromEntries(off.map(k => [k, START_ANY.has(k) ? ANY : l[k] == null && STATED.includes(k) ? o.start[k] : l[k]]));
const nearest = lines => lines.reduce((a, l) => (!a || l.d < a.d ? l : a), null);

// ---------- figures over setups ----------
// each setup's own median first, then over setups; the middle half as the range, from 3 setups on
function figure(lines, id, min = 1) {
  const v = []; for (const own of groupBy(lines, l => l.i).values()) { const m = own.length === 1 ? own[0].m[id] ?? null : median(own.map(l => l.m[id]).filter(x => x != null)); if (m != null) v.push(m); }
  return v.length >= min && v.length ? { mid: round(median(v)), setups: v.length, ...(v.length >= MIN_SETUPS ? { lo: round(quantile(v, 0.25)), hi: round(quantile(v, 0.75)) } : { early: true }) } : null;
}

// ---------- what is known before anyone asks: made with the public figures (figures.js) ----------
// The share of setups that use a value. A setup counts once, whatever it sent: with two values, half for each.
function shares(pairs) {
  const by = groupBy(pairs, p => p[0]), sum = new Map();
  for (const own of by.values()) { const vs = new Set(own.map(p => p[1])); for (const v of vs) sum.set(v, (sum.get(v) || 0) + 1 / vs.size); }
  return [...sum].map(([v, n]) => ({ v, share: n / by.size }));
}
export function overview({ lines, bench, totals, counts, repos }) {
  const speeds = [...bench.map(r => lineOf(r, r.install)), ...oldLines(totals.filter(t => t.what.startsWith(`${MEASURES[0].id}:`)))];
  // worked and failed for each engine, model by bits, and card, from 3 setups on
  const works = {};
  for (const [id, c] of counts) { const [e, mkey, gpu, mem] = id.split('\n'); if (!mkey.includes('|=')) continue; const setups = c.works + c.both + c.fails; if (setups >= MIN_SETUPS && Object.hasOwn(ENGINES, e)) works[[e, mkey, `${gpu}|${mem}`].join('\n')] = { setups, works: c.works, both: c.both, fails: c.fails, why: [...c.reason].sort((a, b) => b[1] - a[1])[0]?.[0] || null }; }
  const tried = Object.keys(works).map(k => k.split('\n')).map(([, mkey, card]) => ({ model: mkey.slice(0, mkey.lastIndexOf('|=')), bits: mkey.slice(mkey.lastIndexOf('|=') + 2), card }));
  // only what a speed or 3 setups stand behind is named, but everyone who used it counts for its share
  const known = { model: new Set([...speeds, ...tried].map(x => x.model)), card: new Set([...speeds, ...tried].map(x => x.card)), bits: new Set([...speeds.map(x => x.bits), ...tried.map(x => (x.bits === '' ? null : +x.bits))]) };
  const used = lines.map(r => ({ i: r.install, ...(({ base, bits }) => ({ model: base, bits }))(splitKey(r.mkey)), card: cardKey(r) }));
  const nameOf = new Map(); for (const r of repos) { const base = r.mkey; if (!nameOf.has(base)) nameOf.set(base, modelName(r.name)); }
  const options = {}, most = {};
  for (const k of KEYS) {
    if (k === 'min') { options.min = MINS.map(v => ({ v })); most.min = 1; continue; }
    if (k === 'version') { options.version = [{ v: ANY }, { v: 'new' }]; most.version = ANY; continue; }
    let list = shares((known[k] ? [...speeds, ...used].filter(x => known[k].has(x[k])) : speeds.filter(x => x[k] != null)).map(x => [x.i, x[k]]));     // the share of those who state it
    // known from the totals of old rows only: listed, without a share
    if (known[k]) { const had = new Set(list.map(x => x.v)); for (const v of known[k]) if (!had.has(v)) list.push({ v, share: 0 }); }
    const w = wordsOf(k), at = v => (v == null ? 1e9 : w ? w.indexOf(v) : 0);
    list = list.sort((a, b) => (w ? at(a.v) - at(b.v) : (a.v == null) - (b.v == null) || b.share - a.share || (String(a.v) < String(b.v) ? -1 : 1)));
    if (k === 'model') for (const x of list) x.name = nameOf.get(x.v) || describeKey(`${x.v}|`).name;
    const stated = list.filter(x => x.v != null && (k !== 'card' || oneCard(x.v.split('|')[0])));
    most[k] = START_ANY.has(k) ? ANY : (stated.length ? stated.reduce((a, b) => (b.share > a.share ? b : a)).v : known[k] && list.length ? list[0].v : null);
    options[k] = START_ANY.has(k) ? [{ v: ANY }, ...list] : list;
  }
  // how many setups do not state a setting at all
  const everyone = new Set(speeds.map(l => l.i)).size, unstated = Object.fromEntries(STATED.map(k => [k, everyone ? 1 - new Set(speeds.filter(l => l[k] != null).map(l => l.i)).size / everyone : 0]).filter(x => x[1] > 0));
  const newest = {}, engines = [];
  for (const [e, ls] of groupBy(speeds, l => l.e)) {
    // the newest version that 3 setups have, so that one odd version number does not hide everyone else
    const order = v => v.replace(/^b/, '').split('.').map(Number), later = (a, b) => { const x = order(a), y = order(b); for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0); return 0; };
    const vs = [...groupBy(ls.filter(l => l.version), l => l.version)].map(([v, x]) => ({ v, n: new Set(x.map(l => l.i)).size })).sort((a, b) => later(a.v, b.v));
    newest[e] = (vs.find(x => x.n >= MIN_SETUPS) || vs[0] || { v: null }).v;
  }
  const o = { start: most, newest };
  // The start: every setting at its most used value. When fewer than two engines have results for exactly that, the page
  // starts at the model, bits and card that most engines can be compared on.
  let start = most, near = speeds.filter(l => !offBy(l, most, o).length);
  const comparable = speeds.filter(l => oneCard(l.card.split('|')[0]));
  if (new Set(near.map(l => l.e)).size < 2 && comparable.length) {
    const rank = x => new Set(x.map(l => l.e)).size * 1e6 + new Set(x.map(l => l.i)).size;
    const group = [...groupBy(comparable, l => `${l.model}\n${l.bits}\n${l.card}`).values()].reduce((a, b) => (rank(b) > rank(a) ? b : a));
    const own = { ...most, model: group[0].model, bits: group[0].bits, card: group[0].card };
    for (const k of STATED) if (!START_ANY.has(k)) { const s = shares(group.filter(l => l[k] != null).map(l => [l.i, l[k]])); if (s.length) own[k] = s.reduce((a, b) => (b.share > a.share ? b : a)).v; }
    o.start = own; const best = nearest(group.map(l => { const off = offBy(l, own, o); return { l, off, d: distance(l, off, own) }; }));
    o.start = start = { ...own, ...changes(best.l, best.off, o) }; near = speeds.filter(l => !offBy(l, start, o).length);
  }
  const has = new Map([...groupBy(near, l => l.e)].map(([e, x]) => [e, new Set(x.map(l => l.i)).size]));
  const all = new Map([...groupBy(speeds, l => l.e)].map(([e, x]) => [e, new Set(x.map(l => l.i)).size]));
  for (const id of Object.keys(works)) { const e = id.split('\n')[0]; if (!all.has(e)) all.set(e, 0); }
  engines.push(...[...all].map(([id, setups]) => ({ id, name: ENGINES[id], setups })).sort((a, b) => (has.get(b.id) || 0) - (has.get(a.id) || 0) || b.setups - a.setups || a.name.localeCompare(b.name)));
  // the same order for the open page, where every setting but these three is mixed
  const same = new Map([...groupBy(speeds.filter(l => OPEN_SETTINGS.every(k => l[k] === start[k])), l => l.e)].map(([e, x]) => [e, new Set(x.map(l => l.i)).size]));
  const openOrder = [...engines].sort((a, b) => (same.get(b.id) || 0) - (same.get(a.id) || 0) || b.setups - a.setups || a.name.localeCompare(b.name)).map(e => e.id);
  return { empty: !speeds.length && !tried.length, speeds: speeds.length, minSetups: MIN_SETUPS, measures: SHOWN, options, most, start, unstated, engines, openOrder, newest, works };
}

// ---------- the open part ----------
const pick = (x, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(x, k)).map(k => [k, x[k]]));
// The lists as someone without a pass has them: every other setting is ANY, and cannot be asked for.
export function openOverview(o) {
  const all = Object.fromEntries(KEYS.map(k => [k, k === 'min' ? 1 : ANY]));
  return { made: o.made, setups: o.setups, empty: o.empty, speeds: o.speeds, minSetups: o.minSetups, measures: OPEN_MEASURES, options: pick(o.options, OPEN_SETTINGS), most: pick(o.most, OPEN_SETTINGS),
    start: { ...all, ...pick(o.start, OPEN_SETTINGS) }, engines: o.openOrder.map(id => o.engines.find(e => e.id === id)), newest: {}, works: o.works, open: true };
}
// what /api/settings says
export function settings({ newest, works, openOrder, ...o }) { return o.open ? { ...o, start: pick(o.start, OPEN_SETTINGS) } : { ...o, open: false }; }

// ---------- one view ----------
// An address: only settings that differ from the start need to be in it. A value that is not in the lists (any more) is left
// at the start and named in "ignored".
export function readView(q, o) {
  const want = { ...o.start }, ignored = [];
  for (const k of o.open ? OPEN_SETTINGS : KEYS) if (q.has(k)) {
    const t = q.get(k), x = ((o.options || {})[k] || []).find(y => String(y.v ?? UNSTATED) === t);
    if (x) want[k] = x.v; else ignored.push(k);
  }
  const names = new Set((o.engines || []).map(e => e.id)), e = (q.get('e') || '').split(',').filter(x => names.has(x)).slice(0, 5);
  return { want, ignored, measure: o.measures.includes(q.get('m')) ? q.get('m') : MEASURES[0].id, engines: e.length ? e : (o.engines || []).slice(0, 4).map(x => x.id), focus: names.has(q.get('f')) ? q.get('f') : null, axis: q.get('x') };
}
const AXES = ['context', 'parallel', 'bits', 'layers', 'batch', 'cards', 'cache', 'draft', 'flash', 'place', 'os'];

export function answer({ want, ignored, measure, engines, focus, axis }, o, card, model) {
  const near = l => { const off = offBy(l, want, o); return { l, off, d: distance(l, off, want) }; };
  const onCard = open(card).map(near), ofModel = open(model).map(near), plain = xs => xs.map(x => x.l), only = k => x => !x.off.length || (x.off.length === 1 && x.off[0] === k);
  const state = (e, m, c) => { const w = o.works[[e, `${m}|=${want.bits ?? ''}`, c].join('\n')]; return !w ? null : w.fails < w.setups ? 'works' : w.why === 'out-of-memory' ? 'memory' : 'fails'; };
  const fig = (xs, id = measure) => figure(plain(xs), id, want.min);
  const now = [...groupBy(onCard.filter(x => !x.off.length), x => x.l.e)];

  // every engine, every measure
  const rank = now.map(([e, xs]) => ({ e, ...(o.open ? {} : { unsaid: STATED.filter(k => want[k] !== ANY && want[k] != null && xs.some(x => x.l[k] == null)) }), v: Object.fromEntries(o.measures.map(id => [id, fig(xs, id)])) })).map(r => ({ ...r, setups: Math.max(0, ...Object.values(r.v).map(f => (f ? f.setups : 0))) })).filter(r => r.setups);
  const setups = new Map(rank.map(r => [r.e, r.setups]));
  if (!focus) focus = [...engines].sort((a, b) => (setups.get(b) || 0) - (setups.get(a) || 0))[0] || null;
  if (rank.length && !setups.has(focus) && !engines.includes(focus)) focus = rank[0].e;

  // every engine against every model on this card. "near": what else to change to see a result
  const cells = {}, models = new Set(); const put = (e, m, x) => { (cells[e] = cells[e] || {})[m] = x; models.add(m); };
  for (const xs of groupBy(onCard, x => `${x.l.e}\n${x.l.model}`).values()) {
    const { e, model: m } = xs[0].l, f = fig(xs.filter(only('model'))); if (f) { put(e, m, { mid: f.mid, setups: f.setups, early: f.early }); continue; }
    const s = state(e, m, want.card), n = nearest(xs.filter(x => x.l.m[measure] != null));
    if (n || s) put(e, m, { state: s, ...(n ? { near: { ...changes(n.l, n.off.filter(k => k !== 'model'), o), ...(want.min > 1 ? { min: 1 } : {}) } } : {}) });
  }
  for (const id of Object.keys(o.works)) { const [e, mkey, c] = id.split('\n'), at = mkey.lastIndexOf('|='), m = mkey.slice(0, at); if (c === want.card && mkey.slice(at + 2) === String(want.bits ?? '') && !(cells[e] || {})[m]) put(e, m, { state: state(e, m, c) }); }
  const solid = m => Object.values(cells).filter(c => c[m] && c[m].mid != null).length, order = new Map(o.options.model.map((x, i) => [x.v, i]));
  const cols = [...models].sort((a, b) => (b === want.model) - (a === want.model) || (solid(b) > 0) - (solid(a) > 0) || order.get(a) - order.get(b)).slice(0, MAX_MODELS).sort((a, b) => order.get(a) - order.get(b));
  const matrix = { of: models.size, models: cols, cells: Object.fromEntries(o.engines.filter(e => cells[e.id] && cols.some(m => cells[e.id][m])).map(e => [e.id, Object.fromEntries(cols.filter(m => cells[e.id][m]).map(m => [m, cells[e.id][m]]))])) };

  // the focused engine on every card
  const cards = [...groupBy(ofModel.filter(x => x.l.e === focus && only('card')(x) && oneCard(x.l.card.split('|')[0])), x => x.l.card)].map(([c, xs]) => ({ card: c, ...fig(xs) })).filter(c => c.mid != null);
  for (const x of o.options.card) if (oneCard(x.v.split('|')[0]) && !cards.some(c => c.card === x.v)) { const s = state(focus, want.model, x.v); if (s) cards.push({ card: x.v, state: s }); }

  const works = Object.entries(o.works).map(([id, w]) => { const [e, mkey, c] = id.split('\n'); return c === want.card && mkey === `${want.model}|=${want.bits ?? ''}` ? { e, setups: w.setups, works: w.works, both: w.both, fails: w.fails, why: w.why && failureText(w.why) } : null; }).filter(Boolean);

  // nothing here: the closest line that has results, on this card or for this model; else the start
  let closest = null;
  if (!rank.length) {
    const n = nearest([...onCard, ...ofModel]);
    if (n) { closest = changes(n.l, n.off, o); if (want.min > 1) closest.min = 1; }
    else if (o.speeds) closest = Object.fromEntries(KEYS.filter(k => o.start[k] !== want[k]).map(k => [k, o.start[k]]));
  }
  const basic = { made: [o.made, card.made, model.made].sort()[0], want, ignored, measure, engines, focus, rank, matrix, cards, works, closest, open: !!o.open };
  if (o.open) return { ...basic, want: pick(want, OPEN_SETTINGS) };

  // one setting changed, everything else as asked
  const along = k => { const xs = onCard.filter(x => only(k)(x) && x.l[k] != null && engines.includes(x.l.e)), values = o.options[k].map(x => x.v).filter(v => v != null && v !== ANY); return { k, values, lines: engines.map(e => values.map(v => fig(xs.filter(x => x.l.e === e && x.l[k] === v)))) }; };
  const seen = c => Math.max(0, ...c.lines.map(l => l.filter(Boolean).length));       // of one engine: two engines with a value each compare nothing
  const can = AXES.filter(k => o.options[k].filter(x => x.v != null && x.v !== ANY).length > 1);
  let change = can.includes(axis) ? along(axis) : null;
  // not asked for: the first setting with enough to see. Where an engine runs says little about how it was set, so that comes last
  if (!change) for (const k of can) { if (START_ANY.has(k) && change && seen(change) > 1) continue; const c = along(k); if (!change || seen(c) > seen(change)) change = c; if (seen(c) > 2) break; }
  if (change) { const keep = change.values.map((v, i) => i).filter(i => change.lines.some(l => l[i]) || change.values[i] === want[change.k]); change = { ...change, values: keep.map(i => change.values[i]), lines: change.lines.map(l => keep.map(i => l[i])) }; }

  // the focused engine: what one change does
  const mine = onCard.filter(x => x.l.e === focus && x.off.length < 2), here = fig(mine.filter(x => !x.off.length)), effect = [];
  if (here) for (const [k, xs] of groupBy(mine.filter(x => x.off.length && !['model', 'card', 'os', 'version'].includes(x.off[0]) && x.l[x.off[0]] != null), x => x.off[0])) for (const [v, ys] of groupBy(xs, x => x.l[k])) { const f = fig(ys); if (f) effect.push({ k, v, ...f }); }
  return { ...basic, axes: can, change, effect: { here, list: effect } };
}

// ---------- one speed beside those of others ----------
// For the person whose row it is, before or after publishing: "c" is the checked row, "install" the setup that asks. Its own
// rows are left out, and so are the totals of old rows, because nobody can say any more whose those were.
const MAX_COMPARED = 5000;
export async function compare(env, c, install) {
  const p = publicForm(c), me = lineOf({ ...p, settings: c.settings, measures: measured(c.measures, c.settings) }, install), none = () => Object.fromEntries(SHOWN.map(id => [id, null]));
  const out = { engine: Object.hasOwn(ENGINES, p.engine) ? ENGINES[p.engine] : p.engine, model: c.model.repo ? modelName(c.model.repo) : describeKey(p.mkey).name, card: p.mem ? `${p.gpu} ${p.mem.replace('GB', ' GB')}` : p.gpu, minSetups: MIN_SETUPS,
    others: { same: none(), all: none() }, mine: Object.fromEntries(SHOWN.map(id => [id, me.m[id] == null ? null : +me.m[id].toPrecision(6)])), engines: [] };
  if (!oneCard(p.gpu)) return out;
  const rows = (await env.DB.prepare(`SELECT t.install, t.engine, t.mkey, t.gpu, t.mem, t.version, t.os, t.settings, t.measures ${shown('bench')} AND t.gpu = ? AND t.mem = ? AND t.mkey > ? AND t.mkey < ? AND t.install <> ? ORDER BY t.week DESC LIMIT ${MAX_COMPARED}`)
    .bind(engineIds, p.gpu, p.mem, `${me.model}|`, `${me.model}}`, install).all()).results;
  const lines = rows.map(parseBench).map(r => lineOf(r, r.install)).filter(l => l.model === me.model && l.bits === me.bits), all = lines.filter(l => l.e === me.e), same = all.filter(l => STATED.every(k => l[k] == null || me[k] == null || l[k] === me[k]));
  const figures = ls => Object.fromEntries(SHOWN.map(id => [id, figure(ls, id)]));
  out.others = { same: figures(same), all: figures(all) };
  out.engines = [...groupBy(lines, l => l.e)].map(([id, ls]) => ({ id, name: ENGINES[id], mine: id === me.e, write: figure(ls, 'write') })).filter(e => e.write).sort((a, b) => b.write.mid - a.write.mid || a.name.localeCompare(b.name));
  return out;
}
