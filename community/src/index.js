// Switchboard community benchmarks: the public collection.
// A Cloudflare Worker with one D1 database. It takes reports from Switchboard installs that chose to share, checks every
// field against a strict list (anything unknown is dropped, anything out of range is refused), and serves the public
// site and its figures.
//
//   POST /v1/reports  { install, secret, reports: [..] }   add reports (at most 50 at once)
//   POST /v1/forget   { install, secret }                  delete every report of one install (its figures stay, folded
//                                                          into anonymous summaries that no longer point at it)
//   POST /v1/access   { install, secret } | { key }        a 24-hour pass to the full figures: for setups that shared in
//                                                          the last 30 days, or for an access key
//   POST /v1/admin/keys  (x-admin: ADMIN_TOKEN) { plan, days, note }   make an access key (until payments are wired)
//   GET  /api/overview                                     totals, engine speed index, models
//   GET  /api/model?key=…[&gpu=…][&kind=…]                 one model: every engine, with medians and spread
//   GET  /                                                 the site
//
// Privacy: no IP address is stored. For flood protection, the address is hashed with a salt that changes every day, and
// that day's counters are the only thing kept. The install id is random, chosen by the install, and has no link to a
// person; the secret that goes with it is stored only as a hash.
// Fairness: figures are the median of each setup's median, so one install sending many reports counts once.
// Access: totals and the list of models and engines are open to everyone; figures need a pass (see LOCKED).

const MAX_BODY = 512 * 1024;
const MAX_REPORTS = 50;
const PER_INSTALL_DAY = 400;     // reports a day from one install
const PER_ADDRESS_DAY = 2000;    // reports a day from one network address
const NEW_INSTALLS_DAY = 20;     // new installs a day from one network address
const MIN_SETUPS = 3;            // a figure from fewer setups is shown, marked "early", and left out of the index

const ACTIVE_DAYS = 30;          // a setup that shared within this many days may see every figure
const PASS_MS = 24 * 3600e3;
// what an anonymous visitor sees; everything else needs a pass. One place to change when the free tier is decided.
const LOCKED = { modelFigures: true, engineIndex: true, bestTps: true };
const FAIL_KINDS = /^[a-z-]{1,24}$/;
const KINDS = ['chat', 'conversation', 'tools', 'vision', 'json', 'completion', 'embeddings', 'transcription', 'speech', 'image', 'rerank'];
const PROMPT_BANDS = ['<512', '512-2k', '2k-8k', '8k-32k', '32k+'];
const OUT_BANDS = ['<128', '128-512', '512-2k', '2k+'];
const TURN_BANDS = ['1', '2-3', '4-9', '10+'];

const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', ...extra } });
const bad = (msg, status = 400) => json({ error: msg }, status);
const today = () => new Date().toISOString().slice(0, 10);
const hex = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');
const median = a => { const v = a.filter(x => x != null && Number.isFinite(x)).sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const quantile = (a, q) => { const v = a.filter(x => x != null && Number.isFinite(x)).sort((x, y) => x - y); if (!v.length) return null; const i = (v.length - 1) * q, lo = Math.floor(i); return v[lo] + (v[Math.min(lo + 1, v.length - 1)] - v[lo]) * (i - lo); };
const r1 = x => (x == null ? null : Math.round(x * 10) / 10);

// ---------- checking a report: a clean copy with known fields only ----------
const num = (x, lo, hi) => (x == null ? null : typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi ? x : undefined);
const str = (x, re, max) => (x == null || x === '' ? null : typeof x === 'string' && x.length <= max && re.test(x) ? x : undefined);
const counts = (o, keys, hi = 1e7) => { const out = {}; if (o == null) return out; if (typeof o !== 'object' || Array.isArray(o)) return undefined; for (const k of keys) if (k in o) { const v = num(o[k], 0, hi); if (v === undefined || !Number.isInteger(v)) return undefined; if (v) out[k] = v; } return out; };
const stats = (o, keys) => { const out = {}; if (o == null) return out; if (typeof o !== 'object' || Array.isArray(o)) return undefined; for (const k of keys) if (k in o) { const s = o[k] || {}; const c = { n: num(s.n, 0, 1e7), tps: num(s.tps, 0, 20000), firstMs: num(s.firstMs, 0, 6e5), promptTps: num(s.promptTps, 0, 1e6) }; if (Object.values(c).includes(undefined)) return undefined; out[k] = c; } return out; };

function check(r) {
  if (!r || typeof r !== 'object' || r.v !== 1) return 'Unknown report version.';
  const e = r.engine || {}, m = r.model || {}, hw = r.hw || {}, run = r.run || {}, p = r.perf || {}, w = r.work || {};
  const c = {
    id: str(r.id, /^[a-f0-9]{24}$/, 24), day: str(r.day, /^\d{4}-\d{2}-\d{2}$/, 10),
    engine: { id: str(e.id, /^[a-z0-9][a-z0-9._-]*$/, 48), version: str(e.version, /^[\w .,:()+-]*$/, 60) },
    model: { name: str(m.name, /^[\w .,:()+\-[\]@]+$/, 100), repo: str(m.repo, /^[\w.-]{1,64}\/[\w.-]{1,96}$/, 161), arch: str(m.arch, /^[\w.-]+$/, 40), params: str(m.params, /^[\d.]+\s?[KMBT]?$/i, 12),
      quant: str(m.quant, /^[\w.+-]+$/, 24), format: str(m.format, /^[a-z0-9_-]+$/, 20), sizeMb: num(m.sizeMb, 0, 4e6), ctx: num(m.ctx, 0, 1e8) },
    settings: r.settings == null ? [] : Array.isArray(r.settings) && r.settings.length <= 60 && r.settings.every(s => typeof s === 'string' && /^[\w.,:=+-]{1,72}$/.test(s) && !/[\\/@]/.test(s)) ? r.settings : undefined,
    hw: { gpu: str(hw.gpu, /^[\w .+()-]+$/, 80), vramMb: num(hw.vramMb, 0, 4e6), cpu: str(hw.cpu, /^[\w .@()+,\-/]+$/, 80), threads: num(hw.threads, 1, 4096), ramGb: num(hw.ramGb, 0, 65536), os: str(hw.os, /^(win32|linux|darwin)$/, 6) },
    run: { viaVm: !!run.viaVm, shared: !!run.shared, loadMs: num(run.loadMs, 0, 36e5), minutes: num(run.minutes, 0, 1e6),
      ended: run.ended == null ? 'stopped' : run.ended === 'failed' || run.ended === 'stopped' ? run.ended : undefined,
      failure: run.failure == null ? null : typeof run.failure !== 'object' ? undefined : (f => (Object.values(f).includes(undefined) ? undefined : f))({
        phase: run.failure.phase === 'running' || run.failure.phase === 'loading' ? run.failure.phase : undefined, kind: str(run.failure.kind, FAIL_KINDS, 24),
        exitCode: num(run.failure.exitCode, -2147483648, 4294967295), afterMs: num(run.failure.afterMs, 0, 1e9) }) },
    before: r.before == null ? null : typeof r.before !== 'object' ? undefined : { cpu: num(r.before.cpu, 0, 100), ramUsedMb: num(r.before.ramUsedMb, 0, 8e6), ramTotalMb: num(r.before.ramTotalMb, 0, 8e6),
      gpuUtil: num(r.before.gpuUtil, 0, 100), vramUsedMb: num(r.before.vramUsedMb, 0, 4e6), models: num(r.before.models, 0, 100) },
    perf: { tps: num(p.tps, 0, 20000), bestTps: num(p.bestTps, 0, 40000), firstMs: num(p.firstMs, 0, 6e5), promptTps: num(p.promptTps, 0, 1e6), vramMb: num(p.vramMb, 0, 4e6), peakVramMb: num(p.peakVramMb, 0, 4e6),
      ramMb: num(p.ramMb, 0, 8e6), gpuUtil: num(p.gpuUtil, 0, 100), watts: num(p.watts, 0, 5000), peakTemp: num(p.peakTemp, 0, 150) },
    work: { answers: num(w.answers, 0, 1e7), failed: num(w.failed, 0, 1e7), tokensIn: num(w.tokensIn, 0, 1e11), tokensOut: num(w.tokensOut, 0, 1e11),
      errors: counts(w.errors, ['no-answer', '4xx', '5xx']), kinds: counts(w.kinds, KINDS), prompt: counts(w.prompt, PROMPT_BANDS), output: counts(w.output, OUT_BANDS), turns: counts(w.turns, TURN_BANDS),
      byKind: stats(w.byKind, KINDS), byPrompt: stats(w.byPrompt, PROMPT_BANDS) },
  };
  const bad = [];
  const walk = (o, at) => { for (const [k, v] of Object.entries(o)) { if (v === undefined) bad.push(at + k); else if (v && typeof v === 'object' && !Array.isArray(v) && at.split('.').length < 3) walk(v, `${at}${k}.`); } };
  walk(c, '');
  if (bad.length) return `Not accepted: ${bad.slice(0, 5).join(', ')}.`;
  if (!c.id || !c.day || !c.engine.id || !c.model.name) return 'A report needs an id, a day, an engine and a model.';
  const d = Date.parse(c.day); if (!(d > Date.parse('2025-01-01')) || d > Date.now() + 2 * 864e5) return 'That day is out of range.';
  if (c.perf.tps != null && c.perf.bestTps != null && c.perf.tps > c.perf.bestTps * 1.01 + 0.5) return 'Speed figures do not agree.';
  return c;
}

// the same model, however it was named: lower case, without the quantisation, the format or packaging words
function modelKey(m) {
  let n = (m.name || '').toLowerCase();
  if (m.quant) n = n.split(m.quant.toLowerCase()).join(' ');
  n = n.replace(/\b(gguf|ggml|exl2|awq|gptq|mlx|safetensors|onnx|imatrix|i1)\b/g, ' ').replace(/[\s_.]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return `${n || 'unnamed'}|${(m.quant || '').toLowerCase()}|${m.format || ''}`;
}
// the computer was already busy when the run began: another model loaded, or the processor, graphics card or memory well used
const busy = c => { const b = c.before; if (!b) return c.run.shared; return !!(c.run.shared || b.models > 0 || b.cpu >= 50 || b.gpuUtil >= 30 || (b.ramTotalMb && b.ramUsedMb / b.ramTotalMb > 0.85)); };
const gpuClass = g => (g || 'no graphics card').replace(/\s+/g, ' ').trim();
const settingsSig = s => (s || []).join(' ');

// ---------- database ----------
let ready = null;
function schema(env) {
  return ready || (ready = env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS installs (id TEXT PRIMARY KEY, secret TEXT NOT NULL, first_day TEXT, day TEXT, n INTEGER DEFAULT 0)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY, install TEXT NOT NULL, day TEXT, received TEXT, model_key TEXT, model_name TEXT, quant TEXT, format TEXT, params TEXT, repo TEXT,
      engine TEXT, engine_version TEXT, gpu TEXT, vram_total INTEGER, settings TEXT, tps REAL, first_ms REAL, prompt_tps REAL, vram_mb REAL, load_ms REAL, answers INTEGER, body TEXT)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS reports_model ON reports (model_key)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS reports_install ON reports (install)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS gate (key TEXT PRIMARY KEY, day TEXT, reports INTEGER DEFAULT 0, installs INTEGER DEFAULT 0)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS keys (hash TEXT PRIMARY KEY, plan TEXT, made TEXT, expires TEXT, note TEXT)`),
  ]).then(async () => {
    // columns added after the first version: a database made before gets them here (an error means it has them)
    for (const col of ['ended TEXT', 'failure TEXT', 'busy INTEGER DEFAULT 0', 'runs INTEGER DEFAULT 1', 'archived INTEGER DEFAULT 0']) {
      try { await env.DB.prepare(`ALTER TABLE reports ADD COLUMN ${col}`).run(); } catch { /* already there */ }
    }
  }).catch(e => { ready = null; throw e; }));
}
async function salt(env) {
  let row = await env.DB.prepare(`SELECT v FROM meta WHERE k = 'salt'`).first();
  if (!row) { const v = [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join(''); await env.DB.prepare(`INSERT OR IGNORE INTO meta (k, v) VALUES ('salt', ?)`).bind(v).run(); row = await env.DB.prepare(`SELECT v FROM meta WHERE k = 'salt'`).first(); }
  return row.v;
}

async function add(req, env) {
  const len = +req.headers.get('content-length') || 0; if (len > MAX_BODY) return bad('Too large.', 413);
  const text = await req.text(); if (text.length > MAX_BODY) return bad('Too large.', 413);
  let body; try { body = JSON.parse(text); } catch { return bad('Not JSON.'); }
  const { install, secret, reports } = body || {};
  if (!/^[a-f0-9]{32}$/.test(install || '') || !/^[a-f0-9]{64}$/.test(secret || '')) return bad('Missing install id or secret.');
  if (!Array.isArray(reports) || !reports.length || reports.length > MAX_REPORTS) return bad(`Send 1 to ${MAX_REPORTS} reports at a time.`);
  const day = today();
  // flood protection: the address, hashed with a salt of the day, and nothing else
  const gate = await hex(`${await salt(env)}:${day}:${req.headers.get('cf-connecting-ip') || 'local'}`);
  await env.DB.prepare(`DELETE FROM gate WHERE day != ?`).bind(day).run();
  const g = await env.DB.prepare(`SELECT reports, installs FROM gate WHERE key = ?`).bind(gate).first() || { reports: 0, installs: 0 };
  if (g.reports + reports.length > PER_ADDRESS_DAY) return bad('Too many reports from this network today. Try again tomorrow.', 429);
  const hash = await hex(secret);
  const known = await env.DB.prepare(`SELECT secret, day, n FROM installs WHERE id = ?`).bind(install).first();
  if (known && known.secret !== hash) return bad('That install id belongs to another setup.', 403);
  if (!known && g.installs >= NEW_INSTALLS_DAY) return bad('Too many new setups from this network today.', 429);
  const usedToday = known && known.day === day ? known.n : 0;
  if (usedToday + reports.length > PER_INSTALL_DAY) return bad('Too many reports from this setup today. They will be sent tomorrow.', 429);

  const ok = [], refused = [];
  for (const r of reports) { const c = check(r); if (typeof c === 'string') refused.push({ id: r && typeof r.id === 'string' ? r.id.slice(0, 24) : null, why: c }); else ok.push(c); }
  const received = day;
  const stmts = ok.map(c => env.DB.prepare(`INSERT OR IGNORE INTO reports (id, install, day, received, model_key, model_name, quant, format, params, repo, engine, engine_version, gpu, vram_total, settings, tps, first_ms, prompt_tps, vram_mb, load_ms, answers, body, ended, failure, busy)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(`${install.slice(0, 8)}${c.id}`, install, c.day, received, modelKey(c.model), c.model.name, c.model.quant, c.model.format, c.model.params, c.model.repo,
    c.engine.id, c.engine.version, gpuClass(c.hw.gpu), c.hw.vramMb, settingsSig(c.settings), c.perf.tps, c.perf.firstMs, c.perf.promptTps, c.perf.vramMb, c.run.loadMs, c.work.answers, JSON.stringify(c), c.run.ended, c.run.failure ? c.run.failure.kind : null, busy(c) ? 1 : 0));
  stmts.push(known
    ? env.DB.prepare(`UPDATE installs SET day = ?, n = ? WHERE id = ?`).bind(day, usedToday + reports.length, install)
    : env.DB.prepare(`INSERT INTO installs (id, secret, first_day, day, n) VALUES (?, ?, ?, ?, ?)`).bind(install, hash, day, day, reports.length));
  stmts.push(env.DB.prepare(`INSERT INTO gate (key, day, reports, installs) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET reports = reports + excluded.reports, installs = installs + excluded.installs`).bind(gate, day, reports.length, known ? 0 : 1));
  await env.DB.batch(stmts);
  return json({ accepted: ok.length, refused });
}

async function forget(req, env) {
  let body; try { body = JSON.parse(await req.text()); } catch { return bad('Not JSON.'); }
  const { install, secret } = body || {};
  if (!/^[a-f0-9]{32}$/.test(install || '') || !/^[a-f0-9]{64}$/.test(secret || '')) return bad('Missing install id or secret.');
  const known = await env.DB.prepare(`SELECT secret FROM installs WHERE id = ?`).bind(install).first();
  if (!known) return json({ deleted: 0 });
  if (known.secret !== await hex(secret)) return bad('That install id belongs to another setup.', 403);
  const rows = (await env.DB.prepare(`SELECT * FROM reports WHERE install = ? AND archived = 0`).bind(install).all()).results;
  // The figures stay: the reports are folded into one summary per model, engine, card, settings and month, under a new
  // random id that cannot be traced back. The processor, memory size and system, and the reports themselves, go.
  const anon = `anon${[...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('')}`;
  const groups = new Map();
  for (const r of rows) { const k = [r.model_key, r.engine, r.engine_version, r.gpu, r.settings, r.ended, r.failure, r.busy, (r.day || '').slice(0, 7)].join('§'); (groups.get(k) || groups.set(k, []).get(k)).push(r); }
  const stmts = [];
  for (const g of groups.values()) {
    const a = g[0]; const bodies = g.map(r => JSON.parse(r.body));
    const med = f => median(bodies.map(f).filter(x => x != null));
    const sum = f => bodies.reduce((t, b) => t + (f(b) || 0), 0);
    const merge = f => { const o = {}; for (const b of bodies) for (const [k, v] of Object.entries(f(b) || {})) o[k] = (o[k] || 0) + v; return o; };
    const statsOf = f => { const keys = new Set(bodies.flatMap(b => Object.keys(f(b) || {}))); const o = {}; for (const k of keys) { const v = bodies.map(b => (f(b) || {})[k]).filter(Boolean); o[k] = { n: v.reduce((t, x) => t + (x.n || 0), 0), tps: median(v.map(x => x.tps)), firstMs: median(v.map(x => x.firstMs)), promptTps: median(v.map(x => x.promptTps)) }; } return o; };
    const body = { v: 1, archived: true, runs: g.length, day: `${(a.day || '').slice(0, 7)}-01`, engine: bodies[0].engine, model: bodies[0].model, settings: bodies[0].settings,
      hw: { gpu: bodies[0].hw.gpu, vramMb: bodies[0].hw.vramMb }, run: { ended: a.ended || 'stopped', failure: a.failure ? { kind: a.failure } : null, loadMs: med(b => b.run.loadMs) },
      perf: { tps: med(b => b.perf.tps), bestTps: med(b => b.perf.bestTps), firstMs: med(b => b.perf.firstMs), promptTps: med(b => b.perf.promptTps), vramMb: med(b => b.perf.vramMb), ramMb: med(b => b.perf.ramMb), watts: med(b => b.perf.watts) },
      work: { answers: sum(b => b.work.answers), failed: sum(b => b.work.failed), tokensIn: sum(b => b.work.tokensIn), tokensOut: sum(b => b.work.tokensOut), errors: merge(b => b.work.errors), kinds: merge(b => b.work.kinds),
        prompt: merge(b => b.work.prompt), output: merge(b => b.work.output), turns: merge(b => b.work.turns), byKind: statsOf(b => b.work.byKind), byPrompt: statsOf(b => b.work.byPrompt) } };
    const id = `ar${[...crypto.getRandomValues(new Uint8Array(15))].map(b => b.toString(16).padStart(2, '0')).join('')}`;
    stmts.push(env.DB.prepare(`INSERT INTO reports (id, install, day, received, model_key, model_name, quant, format, params, repo, engine, engine_version, gpu, vram_total, settings, tps, first_ms, prompt_tps, vram_mb, load_ms, answers, body, ended, failure, busy, runs, archived)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`).bind(id, anon, body.day, body.day, a.model_key, a.model_name, a.quant, a.format, a.params, a.repo, a.engine, a.engine_version, a.gpu, a.vram_total, a.settings,
      body.perf.tps, body.perf.firstMs, body.perf.promptTps, body.perf.vramMb, body.run.loadMs, body.work.answers, JSON.stringify(body), a.ended, a.failure, a.busy, g.length));
  }
  stmts.push(env.DB.prepare(`DELETE FROM reports WHERE install = ?`).bind(install), env.DB.prepare(`DELETE FROM installs WHERE id = ?`).bind(install));
  await env.DB.batch(stmts);
  return json({ deleted: rows.length, keptAsSummaries: groups.size });
}

// ---------- figures ----------
// one figure for a group of reports: each setup's median first, then the median of those
function figure(rows, f) {
  const by = new Map(); for (const r of rows) { const v = f(r); if (v == null) continue; (by.get(r.install) || by.set(r.install, []).get(r.install)).push(v); }
  const per = [...by.values()].map(median);
  return { mid: r1(median(per)), lo: r1(quantile(per, 0.25)), hi: r1(quantile(per, 0.75)), setups: per.length };
}

async function overview(env) {
  const t = await env.DB.prepare(`SELECT SUM(runs) AS reports, SUM(CASE WHEN ended = 'failed' THEN runs ELSE 0 END) AS failed, COUNT(DISTINCT install) AS setups, COUNT(DISTINCT engine) AS engines, COUNT(DISTINCT model_key) AS models, COUNT(DISTINCT gpu) AS gpus FROM reports`).first();
  const models = (await env.DB.prepare(`SELECT model_key AS key, MAX(model_name) AS name, MAX(quant) AS quant, MAX(format) AS format, MAX(params) AS params, MAX(repo) AS repo,
      SUM(runs) AS reports, COUNT(DISTINCT install) AS setups, COUNT(DISTINCT engine) AS engines, MAX(tps) AS bestTps, MAX(day) AS last FROM reports GROUP BY model_key ORDER BY setups DESC, reports DESC LIMIT 500`).all()).results;
  // engine speed index: on every model and graphics card that two or more engines ran, each engine's speed against the
  // middle of the engines there; an engine's index is the median of those ratios (100 = typical)
  const rows = (await env.DB.prepare(`SELECT install, model_key, gpu, engine, tps FROM reports WHERE tps IS NOT NULL ORDER BY received DESC LIMIT 50000`).all()).results;
  const groups = new Map();
  for (const r of rows) { const k = `${r.model_key}§${r.gpu}`; const g = groups.get(k) || groups.set(k, new Map()).get(k); (g.get(r.engine) || g.set(r.engine, []).get(r.engine)).push(r); }
  const ratios = new Map(), setups = new Map();
  for (const g of groups.values()) {
    if (g.size < 2) continue;
    const per = [...g.entries()].map(([e, rs]) => [e, figure(rs, r => r.tps)]).filter(([, f]) => f.mid != null);
    if (per.length < 2) continue;
    const mid = median(per.map(([, f]) => f.mid));
    for (const [e, f] of per) { (ratios.get(e) || ratios.set(e, []).get(e)).push(f.mid / mid); setups.set(e, (setups.get(e) || 0) + f.setups); }
  }
  const index = [...ratios.entries()].map(([engine, a]) => ({ engine, index: Math.round(100 * median(a)), comparisons: a.length, setups: setups.get(engine), early: setups.get(engine) < MIN_SETUPS })).sort((a, b) => b.index - a.index);
  const engines = (await env.DB.prepare(`SELECT engine, SUM(runs) AS reports, SUM(CASE WHEN ended = 'failed' THEN runs ELSE 0 END) AS failed, COUNT(DISTINCT install) AS setups, COUNT(DISTINCT model_key) AS models FROM reports GROUP BY engine ORDER BY reports DESC`).all()).results;
  return { totals: t, index, engines, models, minSetups: MIN_SETUPS };
}

async function model(env, key, gpu, kind, quiet) {
  const all = (await env.DB.prepare(`SELECT install, engine, engine_version, gpu, settings, tps, first_ms, prompt_tps, vram_mb, load_ms, answers, body, ended, failure, busy, runs FROM reports WHERE model_key = ? ORDER BY received DESC LIMIT 5000`).bind(key).all()).results;
  if (!all.length) return null;
  const first = JSON.parse(all[0].body);
  const gpus = [...new Map(all.map(r => [r.gpu, 0])).keys()].map(g => ({ gpu: g, reports: all.filter(r => r.gpu === g).length })).sort((a, b) => b.reports - a.reports);
  const kinds = {}; for (const r of all) for (const [k, n] of Object.entries(JSON.parse(r.body).work.kinds || {})) kinds[k] = (kinds[k] || 0) + n;
  let rows = (gpu ? all.filter(r => r.gpu === gpu) : all).filter(r => !quiet || !r.busy);
  const busyRuns = all.reduce((t, r) => t + (r.busy ? r.runs || 1 : 0), 0);
  // for one kind of work, each report's own figures for that kind
  const pick = r => { if (!kind || r.ended === 'failed') return r; const k = (JSON.parse(r.body).work.byKind || {})[kind]; return k && k.n ? { ...r, tps: k.tps, first_ms: k.firstMs, prompt_tps: k.promptTps } : null; };
  rows = rows.map(pick).filter(Boolean);
  const byEngine = new Map(); for (const r of rows) (byEngine.get(r.engine) || byEngine.set(r.engine, []).get(r.engine)).push(r);
  const engines = [...byEngine.entries()].map(([engine, rs]) => {
    const bySettings = new Map(); for (const r of rs) (bySettings.get(r.settings) || bySettings.set(r.settings, []).get(r.settings)).push(r);
    const byPrompt = {};
    for (const b of PROMPT_BANDS) { const v = rs.map(r => { const x = (JSON.parse(r.body).work.byPrompt || {})[b]; return x && x.n ? { install: r.install, tps: x.tps, firstMs: x.firstMs } : null; }).filter(Boolean); if (v.length) byPrompt[b] = { tps: figure(v, x => x.tps), firstMs: figure(v, x => x.firstMs) }; }
    const f = { tps: figure(rs, r => r.tps), firstMs: figure(rs, r => r.first_ms), promptTps: figure(rs, r => r.prompt_tps), vramMb: figure(rs, r => r.vram_mb), loadMs: figure(rs, r => r.load_ms) };
    const runs = rs.reduce((t, r) => t + (r.runs || 1), 0), failedRuns = rs.reduce((t, r) => t + (r.ended === 'failed' ? r.runs || 1 : 0), 0);
    const failures = {}; for (const r of rs) if (r.ended === 'failed') failures[r.failure || 'other'] = (failures[r.failure || 'other'] || 0) + (r.runs || 1);
    return { engine, runs, failedRuns, failures, versions: [...new Set(rs.map(r => r.engine_version).filter(Boolean))].slice(0, 6), reports: runs, setups: new Set(rs.map(r => r.install)).size, ...f, byPrompt,
      early: new Set(rs.map(r => r.install)).size < MIN_SETUPS,
      settings: [...bySettings.entries()].map(([s, x]) => ({ settings: s, reports: x.length, setups: new Set(x.map(r => r.install)).size, tps: figure(x, r => r.tps).mid, firstMs: figure(x, r => r.first_ms).mid, vramMb: figure(x, r => r.vram_mb).mid }))
        .sort((a, b) => (b.tps || 0) - (a.tps || 0)).slice(0, 12) };
  }).sort((a, b) => (b.tps.mid || 0) - (a.tps.mid || 0));
  return { key, model: first.model, gpus, kinds, gpu: gpu || null, kind: kind || null, quiet: !!quiet, busyRuns, reports: rows.reduce((t, r) => t + (r.runs || 1), 0), setups: new Set(rows.map(r => r.install)).size, engines, minSetups: MIN_SETUPS };
}

// ---------- access ----------
const b64 = s => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => atob(s.replace(/-/g, '+').replace(/_/g, '/'));
async function hmac(env, text) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(await salt(env)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(text)))));
}
async function passFor(env, who) { const body = b64(JSON.stringify({ who, exp: Date.now() + PASS_MS })); return `${body}.${await hmac(env, body)}`; }
async function passOf(req, env) {
  const m = (req.headers.get('authorization') || '').match(/^Bearer ([\w-]+)\.([\w-]+)$/); if (!m) return null;
  if (await hmac(env, m[1]) !== m[2]) return null;
  try { const p = JSON.parse(unb64(m[1])); return p.exp > Date.now() ? p : null; } catch { return null; }
}
async function access(req, env) {
  let body; try { body = JSON.parse(await req.text()); } catch { return bad('Not JSON.'); }
  if (body && typeof body.key === 'string') {
    if (!/^sbk_[a-f0-9]{40}$/.test(body.key)) return bad('That is not an access key.', 403);
    const k = await env.DB.prepare(`SELECT plan, expires FROM keys WHERE hash = ?`).bind(await hex(body.key)).first();
    if (!k || (k.expires && k.expires < today())) return bad('That access key is not valid, or it has expired.', 403);
    return json({ pass: await passFor(env, `key:${k.plan}`), expires: k.expires || null, plan: k.plan });
  }
  const { install, secret } = body || {};
  if (!/^[a-f0-9]{32}$/.test(install || '') || !/^[a-f0-9]{64}$/.test(secret || '')) return bad('Missing install id or secret.');
  const known = await env.DB.prepare(`SELECT secret FROM installs WHERE id = ?`).bind(install).first();
  if (!known || known.secret !== await hex(secret)) return bad('This setup has not shared any reports yet.', 403);
  const since = new Date(Date.now() - ACTIVE_DAYS * 864e5).toISOString().slice(0, 10);
  const recent = await env.DB.prepare(`SELECT COUNT(*) AS n FROM reports WHERE install = ? AND received >= ?`).bind(install, since).first();
  if (!recent || !recent.n) return bad(`Share at least one run in the last ${ACTIVE_DAYS} days to see every figure.`, 403);
  return json({ pass: await passFor(env, 'sharer') });
}
async function makeKey(req, env) {
  if (!env.ADMIN_TOKEN || req.headers.get('x-admin') !== env.ADMIN_TOKEN) return bad('Not allowed.', 403);
  let body; try { body = JSON.parse(await req.text()); } catch { body = {}; }
  const key = `sbk_${[...crypto.getRandomValues(new Uint8Array(20))].map(b => b.toString(16).padStart(2, '0')).join('')}`;
  const days = Number.isFinite(+body.days) && +body.days > 0 ? +body.days : null;
  await env.DB.prepare(`INSERT INTO keys (hash, plan, made, expires, note) VALUES (?, ?, ?, ?, ?)`).bind(await hex(key), String(body.plan || 'full').slice(0, 24), today(), days ? new Date(Date.now() + days * 864e5).toISOString().slice(0, 10) : null, String(body.note || '').slice(0, 200)).run();
  return json({ key });
}
// what an anonymous visitor may see of the overview
function openOverview(o) {
  return { ...o, locked: true, index: LOCKED.engineIndex ? [] : o.index, models: LOCKED.bestTps ? o.models.map(({ bestTps, ...m }) => m) : o.models };
}

// ---------- the site ----------
import SITE from './site.js';   // made from site.html by build.mjs

// the figures are worked out at most every five minutes; the cache key says whether the full figures were asked for
async function cached(req, ctx, tier, make) {
  const u = new URL(req.url); u.searchParams.set('_tier', tier); const keyReq = new Request(u.toString());
  const cache = caches.default; const hit = await cache.match(keyReq); if (hit) return new Response(hit.body, { status: hit.status, headers: { ...Object.fromEntries(hit.headers), 'cache-control': 'private, no-store' } });
  const res = await make(); if (res.status === 200) { const c = res.clone(); c.headers.set('cache-control', 'public, max-age=300'); ctx.waitUntil(cache.put(keyReq, c)); }
  res.headers.set('cache-control', 'private, no-store'); return res;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type, authorization', 'access-control-max-age': '86400' } });
    try {
      await schema(env);
      if (req.method === 'POST' && url.pathname === '/v1/reports') return await add(req, env);
      if (req.method === 'POST' && url.pathname === '/v1/forget') return await forget(req, env);
      if (req.method === 'POST' && url.pathname === '/v1/access') return await access(req, env);
      if (req.method === 'POST' && url.pathname === '/v1/admin/keys') return await makeKey(req, env);
      const pass = req.method === 'GET' && url.pathname.startsWith('/api/') ? await passOf(req, env) : null;
      if (req.method === 'GET' && url.pathname === '/api/overview') return await cached(req, ctx, pass ? 'full' : 'open', async () => { const o = await overview(env); return json(pass ? { ...o, locked: false } : openOverview(o)); });
      if (req.method === 'GET' && url.pathname === '/api/model') {
        if (LOCKED.modelFigures && !pass) return json({ error: 'Share your own benchmarks from Switchboard, or use an access key, to see these figures.', locked: true }, 401);
        const key = url.searchParams.get('key') || ''; if (!key || key.length > 300) return bad('Which model?');
        return await cached(req, ctx, 'full', async () => { const m = await model(env, key, url.searchParams.get('gpu') || '', KINDS.includes(url.searchParams.get('kind')) ? url.searchParams.get('kind') : '', url.searchParams.get('quiet') === '1'); return m ? json(m) : bad('No reports for that model yet.', 404); });
      }
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return new Response(SITE, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'" } });
      return bad('Not found.', 404);
    } catch (e) {
      console.error(e && e.stack || e);
      return bad('Something went wrong here. Please try again later.', 500);
    }
  },
};
export { check, modelKey };
