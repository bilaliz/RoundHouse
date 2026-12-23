// The figures over everything, worked out from the rows: the public JSON, and what the page needs to know before it asks for
// one set of settings (view.js).
import { ENGINES, MEASURES, OPEN_MEASURES, describeKey, failureText, NO_CARD, oneCard } from './rules.js';
import { overview } from './view.js';
import { MIN_SETUPS, LEVELS, tries, rollUp, listOf, cellId, shown, engineIds, median, quantile, groupBy, ownMedians, parseBench, fromStep, clock, round } from './store.js';

// Speeds of a set of rows, grouped by any key: each setup's median first, then the median over setups, with the middle half
// of setups as the range (from 3 setups on). Only the open measures: this JSON is for everyone. "more": values of setups whose rows were folded, per measure.
export function speeds(rows, more = {}) {
  const own = [...groupBy(rows, r => r.install).values()].map(ownMedians);
  const out = {}; let setups = 0;
  for (const id of OPEN_MEASURES) {
    const v = [...own.map(o => o[id]).filter(x => x != null), ...(more[id] || [])];
    if (id === MEASURES[0].id) setups = v.length;
    out[id] = v.length ? { mid: round(median(v)), ...(v.length >= MIN_SETUPS ? { lo: round(quantile(v, 0.25)), hi: round(quantile(v, 0.75)) } : {}) } : null;
  }
  return { setups, early: setups < MIN_SETUPS, ...out };
}

export async function results(env) {
  const db = env.DB, made = clock(env);
  // D1 counts the batch as one query, and every row it reads
  const [lines, bench, totals, repos] = (await db.batch([
    tries(db),
    db.prepare(`SELECT t.install, t.engine, t.mkey, t.gpu, t.mem, t.version, t.os, t.settings, t.measures ${shown('bench')} ORDER BY t.week DESC LIMIT 50000`).bind(engineIds),
    db.prepare(`SELECT kind, engine, mkey, gpu, mem, settings, what, n FROM totals`),
    db.prepare(`SELECT name, mkey FROM repos WHERE state = 'yes' ORDER BY name`),
  ])).map(r => r.results);

  // worked and failed, counted each way: rows still here, plus what is left of old ones
  const none = () => ({ works: 0, both: 0, fails: 0, offgpu: 0, reason: new Map(), version: new Map(), os: new Map() });
  const counts = new Map(), at = id => counts.get(id) || counts.set(id, none()).get(id);
  for (const l of LEVELS) for (const r of rollUp(lines, l)) {
    const c = at(cellId(r)); c[r.w && r.f ? 'both' : r.w ? 'works' : 'fails']++; if (r.w && !r.g) c.offgpu++;
    for (const k of ['reason', 'version', 'os']) for (const v of listOf(r[k])) c[k].set(v, (c[k].get(v) || 0) + 1);
  }
  const folded = new Map();
  for (const t of totals) {
    if (t.engine !== '*' && !Object.hasOwn(ENGINES, t.engine)) continue;
    const id = cellId(t), [a, b] = t.what.split(':');
    if (t.kind === 'bench') { const f = folded.get(id) || folded.set(id, { key: t }).get(id); (f[a] = f[a] || []).push(...Array(t.n).fill(fromStep(+b))); continue; }
    const c = at(id); if (b) c.reason.set(b, (c.reason.get(b) || 0) + t.n); else c[a] += t.n;
  }
  const often = m => [...m].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
  // null below 3 setups: nothing is said about them but that they are waiting
  const compat = (id, full) => {
    const c = counts.get(id); if (!c) return null;
    const setups = c.works + c.both + c.fails; if (setups < MIN_SETUPS) return null;
    return { setups, works: c.works, both: c.both, fails: c.fails, ...(full ? { offGpu: id.split('\n')[2] === NO_CARD ? 0 : c.offgpu, reasons: often(c.reason).map(([k, n]) => ({ kind: k, text: failureText(k), setups: n })), versions: often(c.version).slice(0, 3).map(x => x[0]), systems: often(c.os).map(x => x[0]) } : {}) };
  };

  const benchCells = groupBy(bench.map(parseBench), cellId);
  const cellIds = new Set([...counts.keys()].filter(id => id.split('\n')[0] !== '*' && id.split('\n')[1] !== '*' && !id.includes('|='))); let waiting = 0;
  const waitingOf = new Map(), models = new Map();
  for (const id of new Set([...cellIds, ...benchCells.keys(), ...folded.keys()])) {
    const [engine, mkey, gpu, mem] = id.split('\n'), rows = benchCells.get(id) || [];
    const worked = compat(id, true), speed = rows.length || folded.has(id) ? speeds(rows, folded.get(id)) : null;
    if (counts.has(id) && !worked) { waiting++; waitingOf.set(mkey, (waitingOf.get(mkey) || 0) + 1); }
    if (!worked && !speed) continue;
    if (speed) { const top = f => [...groupBy(rows.filter(r => r[f]), r => r[f])].sort((a, b) => b[1].length - a[1].length).map(x => x[0]); speed.versions = top('version').slice(0, 3); speed.systems = top('os'); }
    const m = models.get(mkey) || models.set(mkey, { key: mkey, ...describeKey(mkey), repos: [], cells: [] }).get(mkey);
    m.cells.push({ engine, engineName: ENGINES[engine], gpu, mem: mem || null, compat: worked, speed });
  }
  // a model with 3 setups in all is listed even when no single engine and card has 3
  for (const id of counts.keys()) { const [e, mkey, g] = id.split('\n'); if (e === '*' && mkey !== '*' && g === '*' && !models.has(mkey) && compat(id)) models.set(mkey, { key: mkey, ...describeKey(mkey), repos: [], cells: [] }); }

  const best = cells => cells.filter(c => c.speed && oneCard(c.gpu)).sort((a, b) => a.speed.early - b.speed.early || b.speed.write.mid - a.speed.write.mid)[0];
  const reposOf = groupBy(repos, r => r.mkey);
  for (const m of models.values()) {
    m.repos = m.described ? [] : (reposOf.get(m.key.split('|')[0]) || []).map(r => r.name);
    m.compat = compat(['*', m.key, '*', ''].join('\n'));
    m.waiting = waitingOf.get(m.key) || 0;
    m.cells.sort((a, b) => a.gpu.localeCompare(b.gpu) || (b.speed ? b.speed.write.mid : 0) - (a.speed ? a.speed.write.mid : 0) || a.engineName.localeCompare(b.engineName));
    // the same model on one card, over every engine
    m.cards = [...groupBy(m.cells.filter(c => oneCard(c.gpu)), c => `${c.gpu}\n${c.mem || ''}`)].map(([k, cells]) => ({ gpu: cells[0].gpu, mem: cells[0].mem, compat: compat(`*\n${m.key}\n${k}`), best: ((b) => (b ? { engine: b.engine, engineName: b.engineName, write: b.speed.write.mid, setups: b.speed.setups, early: b.speed.early } : null))(best(cells)) }));
    const b = best(m.cells); m.best = b ? { engine: b.engine, engineName: b.engineName, gpu: b.gpu, mem: b.mem, write: b.speed.write.mid, setups: b.speed.setups, early: b.speed.early } : null;
  }
  const list = [...models.values()].sort((a, b) => ((b.compat || {}).setups || 0) - ((a.compat || {}).setups || 0) || b.cells.length - a.cells.length || a.key.localeCompare(b.key));

  // Engine speed index: wherever two or more engines ran the same model on the same card, each one's speed against the
  // middle of the engines there. An engine's index is the median of those, 100 = typical.
  const against = new Map();
  for (const m of list) for (const cells of groupBy(m.cells.filter(c => c.speed && c.gpu !== NO_CARD && oneCard(c.gpu)), c => `${c.gpu}\n${c.mem}`).values()) {
    if (cells.length < 2) continue;
    const mid = median(cells.map(c => c.speed.write.mid));
    for (const c of cells) (against.get(c.engine) || against.set(c.engine, []).get(c.engine)).push({ ratio: c.speed.write.mid / mid, id: [c.engine, m.key, c.gpu, c.mem || ''].join('\n') });
  }
  const seen = new Set(list.flatMap(m => m.cells.map(c => c.engine)));
  const engines = [...seen].map(e => {
    const a = against.get(e) || [];
    // different setups behind the index: one setup with ten models is still one
    const who = new Set(a.flatMap(x => (benchCells.get(x.id) || []).map(r => r.install))).size + Math.max(0, ...a.map(x => ((folded.get(x.id) || {})[MEASURES[0].id] || []).length));
    return { engine: e, name: ENGINES[e], index: a.length ? Math.round(100 * median(a.map(x => x.ratio))) : null, comparisons: a.length, setups: who, early: who < MIN_SETUPS,
      models: list.filter(m => m.cells.some(c => c.engine === e)).length, compat: compat([e, '*', '*', ''].join('\n')) };
  }).sort((a, b) => (b.index || 0) - (a.index || 0) || a.name.localeCompare(b.name));
  const cards = [...groupBy(list.flatMap(m => m.cells), c => `${c.gpu}\n${c.mem || ''}`).values()].map(c => ({ gpu: c[0].gpu, mem: c[0].mem, results: c.length })).sort((a, b) => a.gpu.localeCompare(b.gpu) || parseInt(a.mem) - parseInt(b.mem));
  const setups = new Set([...lines, ...bench].map(r => r.install)).size, stamp = new Date(made).toISOString();
  return { results: { made: stamp, minSetups: MIN_SETUPS, setups, waiting, engines, cards, models: list },
    overview: { made: stamp, setups, ...overview({ lines, bench: [...benchCells.values()].flat(), totals: totals.filter(t => t.kind === 'bench' && Object.hasOwn(ENGINES, t.engine)), counts, repos }) } };
}
