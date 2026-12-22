'use strict';
// What each engine has done on this computer, so a guess about hardware never outranks what actually happened:
// how often a model on it became ready, how often a start failed, and how fast it answered (tokens per second).
// Kept in data/proof.json. Seeded once from the request log (data/metrics/requests*.jsonl) and Compare's runs.
const fs = require('fs');
const path = require('path');
const platform = require('./platform');

const FILE = path.join(platform.DATA, 'proof.json');
let db = null, timer = null, seen = new Set();

function load() {
  if (db) return db;
  try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { db = null; }
  if (!db || typeof db !== 'object' || !db.engines) { db = { engines: {}, seeded: false }; }
  if (!db.seeded) seed();
  seen = new Set(db.seen || []);                            // instance ids already counted, kept so a restart does not count again
  return db;
}
const rec = id => (db.engines[id] ||= { ready: 0, failed: 0, tps: [], lastReady: 0 });
function save() { clearTimeout(timer); timer = setTimeout(() => { try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(db)); fs.renameSync(`${FILE}.tmp`, FILE); } catch { /* next time */ } }, 1500); }
const addTps = (r, v) => { if (v > 0) { r.tps.push(Math.round(v * 10) / 10); if (r.tps.length > 40) r.tps = r.tps.slice(-40); } };

function seed() {
  const dir = path.join(platform.DATA, 'metrics');
  for (const f of ['requests.1.jsonl', 'requests.jsonl']) {
    let text = ''; try { text = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) { let x; try { x = JSON.parse(line); } catch { continue; }
      if (!x || !x.engine || x.status !== 200) continue; const r = rec(x.engine); r.ready = Math.max(r.ready, 1); r.lastReady = Math.max(r.lastReady, x.at || 0); addTps(r, x.tps); }
  }
  let runs = []; try { runs = fs.readdirSync(path.join(platform.DATA, 'compare')).filter(f => f.endsWith('.json')); } catch { /* none */ }
  for (const f of runs) { try { const run = JSON.parse(fs.readFileSync(path.join(platform.DATA, 'compare', f), 'utf8'));
    for (const p of run.pairs || []) if (p.engine && p.state === 'done') { const r = rec(p.engine); r.ready = Math.max(r.ready, 1); addTps(r, p.timed && p.timed.tps); } } catch { /* skip */ } }
  db.seeded = true; save();
}

// called with the runner's list now and then: each instance counted once, when it is ready or has failed
function observe(instances) {
  load(); let changed = false;
  for (const i of instances || []) {
    if (!i || !i.engine || !i.id) continue;
    if (i.status === 'ready' && !seen.has(`${i.id}:r`)) {
      seen.add(`${i.id}:r`); const r = rec(i.engine); r.ready++; r.lastReady = Date.now(); changed = true;
      // which copy of the engine it was (its program's path): an update may remove the copy it replaced only once the
      // new copy itself has started a model here
      if (i.engineExe) { const c = r.copies = r.copies && typeof r.copies === 'object' ? r.copies : {}; c[platform.pathKey(i.engineExe)] = r.lastReady;
        const keys = Object.keys(c); if (keys.length > 20) for (const k of keys.sort((a, b) => c[a] - c[b]).slice(0, keys.length - 20)) delete c[k]; }
    }
    if (i.status === 'failed' && !seen.has(`${i.id}:f`) && !seen.has(`${i.id}:r`)) { seen.add(`${i.id}:f`); rec(i.engine).failed++; changed = true; }
  }
  if (changed) { db.seen = [...seen].slice(-300); save(); }
}
// one answered request (from the metrics feature): its speed
function request(engine, tps, ok) { if (!engine || !ok) return; load(); const r = rec(engine); if (!r.ready) r.ready = 1; addTps(r, tps); save(); }

const median = a => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
function of(id) {
  const r = load().engines[id]; if (!r) return { ready: 0, failed: 0, tps: null, proven: false };
  return { ready: r.ready, failed: r.failed, tps: median(r.tps), proven: r.ready > 0, lastReady: r.lastReady || null };
}

// when a model last became ready on this copy of the engine (its program's path), or 0
function copyReady(id, exe) { const r = load().engines[id]; return (r && r.copies && r.copies[platform.pathKey(exe)]) || 0; }

// whether any copy of this engine is noted by name (a run from before copies were noted leaves none)
const hasCopies = id => { const r = load().engines[id]; return !!(r && r.copies && Object.keys(r.copies).length); };

module.exports = { observe, request, of, copyReady, hasCopies };
