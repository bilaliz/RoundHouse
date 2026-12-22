// The database: its tables, the work of each new day, and the check that a model's name really exists.
import { ENGINES, MEASURES, SHOWN, measured, bitsKey, lastWeekOut, knownOwner } from './rules.js';

export const MIN_SETUPS = 3;     // a count of worked and failed is shown, or kept after 24 months, from this many setups on
const HF_PER_REQUEST = 5;        // names asked for in one go
const HF_TIMEOUT = 5000;
const HOUR = 36e5;

export const clock = env => (env.NOW ? env.NOW() : Date.now());
export const dayOf = t => new Date(t).toISOString().slice(0, 10);
export const median = a => quantile(a, 0.5);
export function quantile(a, q) { const v = [...a].sort((x, y) => x - y); if (!v.length) return null; const i = (v.length - 1) * q, lo = Math.floor(i); return v[lo] + (v[Math.min(lo + 1, v.length - 1)] - v[lo]) * (i - lo); }
export const round = x => (x == null ? null : x >= 100 ? Math.round(x) : +x.toPrecision(3));
export const groupBy = (list, key) => { const m = new Map(); for (const x of list) { const k = key(x); (m.get(k) || m.set(k, []).get(k)).push(x); } return m; };

// "engine … on_gpu" are the public forms from rules.js. "settings" and "measures" hold JSON made from the two tables there,
// so a new measure or setting needs no change here.
const CELL = 'engine TEXT NOT NULL, mkey TEXT NOT NULL, gpu TEXT NOT NULL, mem TEXT NOT NULL';
const ROW = `install TEXT NOT NULL, id TEXT NOT NULL, week TEXT NOT NULL, ${CELL}, version TEXT NOT NULL, repo TEXT, format TEXT NOT NULL, os TEXT NOT NULL, on_gpu INTEGER`;
export const schema = db => db.batch([
  // one setup: a random id and the hash of its secret. day and n: how many rows it sent on the last day it sent any
  `CREATE TABLE IF NOT EXISTS installs (id TEXT PRIMARY KEY, secret TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS compat (${ROW}, outcome TEXT NOT NULL, failure TEXT, PRIMARY KEY (install, id))`,
  `CREATE TABLE IF NOT EXISTS bench (${ROW}, settings TEXT NOT NULL, measures TEXT NOT NULL, PRIMARY KEY (install, id))`,
  `CREATE INDEX IF NOT EXISTS compat_week ON compat (week)`,
  `CREATE INDEX IF NOT EXISTS bench_week ON bench (week)`,
  // the page asks for the speeds of one card, or of one model (see slice in view.js)
  `CREATE INDEX IF NOT EXISTS bench_card ON bench (gpu, mem)`,
  `CREATE INDEX IF NOT EXISTS bench_model ON bench (mkey)`,
  // what is left of rows older than 24 months: how many setups, never which. what: works, both, fails, offgpu, reason:…,
  // or for speeds <measure>:<step>, where a step is 5% wide (see stepOf)
  `CREATE TABLE IF NOT EXISTS totals (kind TEXT NOT NULL, ${CELL}, settings TEXT NOT NULL, what TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (kind, engine, mkey, gpu, mem, settings, what))`,
  // repos of known publishers, and whether Hugging Face has them: new, yes, no. due: when to ask (again)
  `CREATE TABLE IF NOT EXISTS repos (repo TEXT PRIMARY KEY, name TEXT NOT NULL, mkey TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'new', due INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS gate (key TEXT PRIMARY KEY, day TEXT NOT NULL, n INTEGER NOT NULL, installs INTEGER NOT NULL)`,
  // the figures as they were last made, so that they are worked out once for everyone. changes: the count in meta at the time
  `CREATE TABLE IF NOT EXISTS kept (k TEXT PRIMARY KEY, changes TEXT NOT NULL, body TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
].map(s => db.prepare(s)));

// counts that only go up: "changes" says the figures may differ now, "speeds" that figures made from speeds alone may, and
// "forgets" that someone deleted rows
export const bump = (db, k) => db.prepare(`INSERT INTO meta (k, v) VALUES (?, '1') ON CONFLICT (k) DO UPDATE SET v = v + 1`).bind(k);
export const countOf = async (db, k) => ((await db.prepare(`SELECT v FROM meta WHERE k = ?`).bind(k).first()) || { v: '0' }).v;

// ---------- figures over setups ----------
// rows that may be shown: an engine RoundHouse ships, and a model without a repo or with one that is known to exist
export const shown = table => `FROM ${table} t LEFT JOIN repos r ON r.repo = t.repo WHERE (t.repo IS NULL OR r.state = 'yes') AND t.engine IN (SELECT value FROM json_each(?))`;
export const engineIds = JSON.stringify(Object.keys(ENGINES));
export const cellId = r => [r.engine, r.mkey, r.gpu, r.mem].join('\n');
// One line per setup, engine, model and card: did any of its runs work (w), did any fail (f), did any that worked use the
// graphics card (g). D1 counts every row a query reads, so the rows are read once and everything else is made from this.
export const tries = db => db.prepare(`SELECT t.engine, t.mkey, t.gpu, t.mem, t.install, MAX(t.week) AS last, MAX(t.outcome = 'works') AS w, MAX(t.outcome = 'fails') AS f, MAX(t.outcome = 'works' AND t.on_gpu IS NOT 0) AS g,
  GROUP_CONCAT(DISTINCT t.failure) AS reason, GROUP_CONCAT(DISTINCT NULLIF(t.version, '')) AS version, GROUP_CONCAT(DISTINCT NULLIF(t.os, '')) AS os ${shown('compat')} GROUP BY 1, 2, 3, 4, 5`).bind(engineIds);
// Worked and failed are counted five ways: per engine, model and card; per model and card; per model; per engine; and per
// engine, model by bits a weight ("qwen3-8b|=4") and card, as the settings page counts. '*' is "any". In each, the lines of one setup become one line, so that a setup counts once.
export const LEVELS = [r => r, r => ({ ...r, engine: '*' }), r => ({ ...r, engine: '*', gpu: '*', mem: '' }), r => ({ ...r, mkey: '*', gpu: '*', mem: '' }), r => ({ ...r, mkey: bitsKey(r.mkey) })];
export const rollUp = (lines, level) => (level === LEVELS[0] ? lines : [...groupBy(lines.map(level), r => `${r.install}\n${cellId(r)}`).values()].map(g => g.reduce((a, b) => ({ ...a, last: a.last > b.last ? a.last : b.last, w: a.w | b.w, f: a.f | b.f, g: a.g | b.g, reason: [a.reason, b.reason].filter(Boolean).join() }))));
export const listOf = s => [...new Set((s || '').split(',').filter(Boolean))];

// Speeds of old rows are kept as counts per 5% step, which can be added up later without knowing whose they were.
const stepOf = x => Math.round(Math.log(x) / Math.log(1.05));
export const fromStep = s => 1.05 ** s;
// one setup's rows of one group, as the median of each measure
export const ownMedians = rows => Object.fromEntries(SHOWN.map(id => [id, median(rows.map(r => r.measures[id]).filter(x => x != null))]));
export const parseBench = r => { const settings = JSON.parse(r.settings); return { ...r, settings, measures: measured(JSON.parse(r.measures), settings) }; };

// ---------- once a day ----------
// Run by the first request of a day, whatever it is, so no timer is needed. Whoever changes the day in meta does the work.
export async function daily(env, state) {
  const now = clock(env), day = dayOf(now), db = env.DB;
  if (state.day === day) return;
  const won = await db.prepare(`INSERT INTO meta (k, v) VALUES ('day', ?1) ON CONFLICT (k) DO UPDATE SET v = excluded.v WHERE v < excluded.v RETURNING v`).bind(day).first();
  state.day = day;
  if (!won) return;
  try {
    // yesterday's address hashes, and the salt they were made with
    await db.batch([db.prepare(`DELETE FROM gate WHERE day <> ?`).bind(day), db.prepare(`DELETE FROM meta WHERE k LIKE 'salt:%' AND k <> ?`).bind(`salt:${day}`)]);
    await sweep(env, now);
    // repos whose publisher has become known since their rows came
    const news = (await db.prepare(`SELECT DISTINCT repo FROM (SELECT repo FROM compat UNION SELECT repo FROM bench) WHERE repo IS NOT NULL AND repo NOT IN (SELECT repo FROM repos) LIMIT 5000`).all()).results.map(r => r.repo).filter(knownOwner);
    if (news.length) await db.batch(news.map(r => addRepo(db, r)));
  } catch (e) {
    await db.prepare(`UPDATE meta SET v = '' WHERE k = 'day'`).run();     // the next fresh Worker tries again
    throw e;
  }
}

// Rows older than 24 months: a setup that has newer rows in the same group is still counted by those. The others are added
// to the totals, but only where a total then stands for at least 3 setups. Then the rows go.
async function sweep(env, now) {
  const db = env.DB, out = lastWeekOut(now), add = [];
  const before = await countOf(db, 'forgets');
  const old = await db.prepare(`SELECT (SELECT COUNT(*) FROM compat WHERE week <= ?1) + (SELECT COUNT(*) FROM bench WHERE week <= ?1) AS n`).bind(out).first();
  if (old.n) {
    const had = groupBy((await db.prepare(`SELECT kind, engine, mkey, gpu, mem, settings, SUM(n) AS n FROM totals WHERE what IN ('works', 'both', 'fails') OR what LIKE '${MEASURES[0].id}:%' GROUP BY 1, 2, 3, 4, 5, 6`).all()).results, r => [r.kind, r.engine, r.mkey, r.gpu, r.mem, r.settings].join('\n'));
    const fold = (kind, r, settings, setups, whats) => {
      const key = [kind, r.engine, r.mkey, r.gpu, r.mem, settings];
      if (setups + ((had.get(key.join('\n')) || [{ n: 0 }])[0].n) < MIN_SETUPS) return;
      const n = new Map(); for (const w of whats) n.set(w, (n.get(w) || 0) + 1);
      for (const [what, k] of n) add.push(db.prepare(`INSERT INTO totals (kind, engine, mkey, gpu, mem, settings, what, n) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET n = n + excluded.n`).bind(...key, what, k));
    };
    const lines = (await tries(db).all()).results;
    for (const l of LEVELS) {
      for (const g of groupBy(rollUp(lines, l).filter(r => r.last <= out), cellId).values()) fold('compat', g[0], '', g.length, g.flatMap(r => [r.w && r.f ? 'both' : r.w ? 'works' : 'fails', ...(r.w && !r.g ? ['offgpu'] : []), ...listOf(r.reason).map(x => `reason:${x}`)]));
    }
    // a setup's speeds are folded once per group, under the settings it published last, so it is never counted twice
    const speeds = (await db.prepare(`SELECT t.* ${shown('bench')} AND NOT EXISTS (SELECT 1 FROM bench n WHERE n.install = t.install AND n.mkey = t.mkey AND n.engine = t.engine AND n.gpu = t.gpu AND n.mem = t.mem AND n.week > ?) ORDER BY t.week DESC`).bind(engineIds, out).all()).results.map(parseBench);
    const mine = [...groupBy(speeds, r => `${r.install}\n${cellId(r)}`).values()].map(rows => { const s = JSON.stringify(rows[0].settings); return { ...rows[0], s, own: ownMedians(rows.filter(r => JSON.stringify(r.settings) === s)) }; });
    for (const g of groupBy(mine, r => `${cellId(r)}\n${r.s}`).values()) fold('bench', g[0], g[0].s, g.length, g.flatMap(r => SHOWN.filter(id => r.own[id] != null).map(id => `${id}:${stepOf(r.own[id])}`)));
  }
  // all or nothing. If someone deleted their rows while this was being worked out, the first line fails and with it the rest
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO meta (k, v) VALUES ('forgets', '0')`),
    db.prepare(`UPDATE meta SET v = CASE WHEN v = ? THEN v END WHERE k = 'forgets'`).bind(before),
    ...add,
    db.prepare(`DELETE FROM compat WHERE week <= ?`).bind(out), db.prepare(`DELETE FROM bench WHERE week <= ?`).bind(out),
    db.prepare(`DELETE FROM installs WHERE day < ? AND id NOT IN (SELECT install FROM compat UNION SELECT install FROM bench)`).bind(dayOf(now - 7 * 864e5)),
    dropRepos(db), db.prepare(`DELETE FROM kept`), bump(db, 'changes'), bump(db, 'speeds'),
  ]);
}

// ---------- does the model exist ----------
export const addRepo = (db, repo) => db.prepare(`INSERT OR IGNORE INTO repos (repo, name) VALUES (?, ?)`).bind(repo.toLowerCase(), repo);
// a repo is remembered only while a row or a total names its model
export const dropRepos = db => db.prepare(`DELETE FROM repos WHERE repo NOT IN (SELECT repo FROM compat WHERE repo IS NOT NULL UNION SELECT repo FROM bench WHERE repo IS NOT NULL) AND (mkey = '' OR NOT EXISTS (SELECT 1 FROM totals WHERE substr(totals.mkey, 1, length(repos.mkey) + 1) = repos.mkey || '|'))`);

// Asks Hugging Face whether a repo exists. Only the repo's name is sent. { state: 'yes', name } | { state: 'no' } | { state: 'later' }
async function askHuggingFace(repo) {
  const res = await fetch(`https://huggingface.co/api/models/${repo.split('/').map(encodeURIComponent).join('/')}`, { headers: { 'user-agent': 'roundhouse-shared-results', accept: 'application/json' }, signal: AbortSignal.timeout(HF_TIMEOUT) });
  if (res.status === 401 || res.status === 404 || res.status === 410) { await res.body?.cancel(); return { state: 'no' }; }   // 401 is its answer for a repo that is private or does not exist
  if (!res.ok) { await res.body?.cancel(); return { state: 'later' }; }
  const id = (await res.json()).id;
  return { state: 'yes', name: typeof id === 'string' && id.toLowerCase() === repo.toLowerCase() ? id : repo };                // its own spelling of the name
}
// Asks about a few names that are due. Taking a name moves its "due", so two requests do not ask the same thing.
export async function checkRepos(env, modelOf) {
  const now = clock(env), db = env.DB;
  const due = (await db.prepare(`UPDATE repos SET due = ?1 WHERE repo IN (SELECT repo FROM repos WHERE state <> 'yes' AND due <= ?2 ORDER BY due, tries LIMIT ${HF_PER_REQUEST}) RETURNING repo, name, tries`).bind(now + HOUR / 4, now).all()).results;
  if (!due.length) return;
  const answers = await Promise.all(due.map(async r => { try { return await (env.CHECK_REPO || askHuggingFace)(r.name); } catch { return { state: 'later' }; } }));
  await db.batch([...(answers.some(a => a.state === 'yes') ? [bump(db, 'changes'), bump(db, 'speeds')] : []), ...due.map((r, i) => {
    const a = answers[i];
    return a.state === 'yes' ? db.prepare(`UPDATE repos SET state = 'yes', name = ?, mkey = ? WHERE repo = ?`).bind(a.name || r.name, modelOf(r.repo), r.repo)
      : a.state === 'no' ? db.prepare(`UPDATE repos SET state = 'no', due = ? WHERE repo = ?`).bind(now + 7 * 24 * HOUR, r.repo)     // it may be published later
        : db.prepare(`UPDATE repos SET tries = tries + 1, due = ? WHERE repo = ?`).bind(now + Math.min(24 * HOUR, HOUR / 4 * 2 ** Math.min(r.tries, 7)), r.repo);
  })]);
}
