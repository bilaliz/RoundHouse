// "modelSetup" (spec section 23): engines that need a one-time setup per model, which writes a settings file of the
// engine's own (Project Maya's maya-*.json, PolyStrata's strata-*.json). The plug-in says where those files are and
// where in them the model is named; this module finds the file for a model, says in plain words when there is none,
// and checks after a setup that the file it wrote is for a model in the library. The rule that links a file to a model
// is fixed here, not written per plug-in, so it is tested once (test/unit/modelsetup.test.js and the fixtures in
// test/fixtures/setups) and the same for every engine.
'use strict';
const fs = require('fs');
const path = require('path');
const engines = require('./engines');
const platform = require('./platform');

const specOf = m => (m && !m.broken && m.kind !== 'service' && m.modelSetup && typeof m.modelSetup === 'object' && !Array.isArray(m.modelSetup) ? m.modelSetup : null);
const list = v => (Array.isArray(v) ? v : v == null ? [] : [v]).filter(x => typeof x === 'string' && x);

// ---- paths: a path is read in its own style, so a test with Windows paths gives the same answer on Linux ----
const styleOf = p => (/^[A-Za-z]:([\\/]|$)|^\\\\/.test(String(p || '')) ? path.win32 : String(p || '').startsWith('/') ? path.posix : null);
function keyOf(P, p) {
  let n = P.normalize(String(p));
  while (n.length > P.parse(n).root.length && /[\\/]$/.test(n)) n = n.slice(0, -1);
  return P === path.win32 ? n.toLowerCase() : n;                     // Windows paths ignore case; Linux paths do not
}
const SPLIT = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i;

// ---- reading a settings file's names ----
const TEMPLATE = /\{([\w-]+(?:\.[\w-]+)*)\}/g;
// A template is used only when every value in it is a non-empty string: half-filled, it would name another path.
function fillAll(t, json) {
  let ok = true;
  const s = String(t).replace(TEMPLATE, (a, k) => { const v = engines.lookup(json, k); if (typeof v !== 'string' || !v) { ok = false; return ''; } return v; });
  return ok && s ? s : null;
}
function argOf(json, flag) {
  const a = json && Array.isArray(json.args) ? json.args : [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === flag && typeof a[i + 1] === 'string' && a[i + 1]) return a[i + 1];
    if (typeof a[i] === 'string' && a[i].startsWith(`${flag}=`) && a[i].length > flag.length + 1) return a[i].slice(flag.length + 1);
  }
  return null;
}
// Every path a settings file names, in the plug-in's order: [{ where, path }]. Relative names are taken from "base" (a
// field of the file, such as its "cwd"), else from the file's own folder.
function namesOf(spec, cfg, pathApi) {
  const json = cfg && cfg.json; if (!json || typeof json !== 'object') return [];
  const out = [];
  for (const where of list(spec.names)) {
    const raw = where.startsWith('arg:') ? argOf(json, where.slice(4)) : fillAll(where, json);
    if (!raw) continue;
    const baseRaw = spec.base ? fillAll(spec.base, json) : null;
    const P = styleOf(raw) || styleOf(baseRaw) || styleOf(cfg.file) || pathApi || path;
    let p = raw;
    if (!P.isAbsolute(raw)) {
      const base = baseRaw && P.isAbsolute(baseRaw) ? baseRaw : P.dirname(String(cfg.file || ''));
      if (!P.isAbsolute(base)) continue;
      p = P.join(base, raw);
    }
    out.push({ where, path: P.normalize(p) });
  }
  return out;
}

// ---- how well one named path fits one model ----
// 3: the model file itself, or another part of the same split; 2: the model's folder; 1: a path inside that folder.
// 2 and 1 count only when that folder is not a library root and holds no other library model (crowded). 1 counts only
// when, walking up from the named path, the first folder that directly holds a library model is the model's own
// (crowded.holders): a path under Maya-XS-IQ1_S\pack is the GLM model's, one under Maya-XS-IQ1_S\vision\ belongs to
// the models in vision.
function score(named, model, crowded) {
  const P = styleOf(named); if (!P || P !== styleOf(model.file)) return 0;
  const n = keyOf(P, named), f = keyOf(P, model.file);
  if (n === f) return 3;
  if (!model.isDir) {
    const a = P.basename(named).match(SPLIT), b = P.basename(model.file).match(SPLIT);
    if (a && b && keyOf(P, P.dirname(named)) === keyOf(P, P.dirname(model.file)) && a[3] === b[3] && (P === path.win32 ? a[1].toLowerCase() === b[1].toLowerCase() : a[1] === b[1])) return 3;
  }
  const dir = model.isDir ? f : keyOf(P, P.dirname(model.file));
  if (crowded && crowded.has(dir)) return 0;
  if (n === dir) return 2;
  const sep = P === path.win32 ? '\\' : '/';
  if (!n.startsWith(dir.endsWith(sep) ? dir : dir + sep)) return 0;
  if (crowded && crowded.holders) {
    for (let cur = named; ;) {
      const k = keyOf(P, cur); if (k === dir) break;
      if (crowded.holders.has(k)) return 0;
      const up = P.dirname(cur); if (up === cur) break; cur = up;
    }
  }
  return 1;
}
// Which settings files are for this model, best first: [{ file, mtime, score, via: [{ where, path, score }] }].
// Pure: nothing is read from disk, so the same configs give the same answer anywhere. Best is the highest score, then
// the newest file.
// A config may carry real: { named path: the path it leads to } (links and junctions resolved by the caller, which reads
// the disk); a name then scores by whichever of the two fits better.
function match(spec, configs, model, crowdedDirs, pathApi) {
  if (!spec || !model || !model.file) return [];
  const out = [];
  for (const c of configs || []) {
    const via = namesOf(spec, c, pathApi).map(x => {
      const real = c.real && c.real[x.path];
      const a = score(x.path, model, crowdedDirs), b = real ? score(real, model, crowdedDirs) : 0;
      return { ...x, ...(b > a ? { real } : {}), score: Math.max(a, b) };
    }).filter(x => x.score > 0);
    if (via.length) out.push({ file: c.file, mtime: c.mtime || 0, score: Math.max(...via.map(x => x.score)), via });
  }
  return out.sort((a, b) => b.score - a.score || b.mtime - a.mtime);
}

// ---- the library as the matcher needs it ----
// A model is a folder when its path does not end in its format's extension (safetensors, an engine's folder format);
// an Ollama blob has no extension but is one GGUF file.
const isDirModel = x => x.format !== 'gguf' && !String(x.file).toLowerCase().endsWith(`.${String(x.format || '').toLowerCase()}`);
const asModel = x => ({ id: x.id, name: x.name, file: x.file, isDir: isDirModel(x) });
// Folders a name may not point at to claim a model: library roots, and folders that directly hold more than one model.
// .holders: every folder that directly holds a library model (score 1, above). A model's real folder counts as well as
// the one it is listed in.
const guards = new WeakMap();
function crowdedOf(models = [], roots = []) {
  const k = Array.isArray(models) ? models : [];
  const have = guards.get(k); if (have && have.roots === JSON.stringify(roots || [])) return have.set;
  const count = new Map(); const set = new Set();
  for (const x of k) {
    if (!x || !x.file) continue;
    const dirs = new Set([x.file, x.real].filter(Boolean).map(f => { const P = styleOf(f); return P ? keyOf(P, P.dirname(f)) : null; }).filter(Boolean));
    for (const d of dirs) count.set(d, (count.get(d) || 0) + 1);
  }
  for (const [d, n] of count) if (n > 1) set.add(d);
  for (const r of roots || []) { const P = styleOf(r); if (P) set.add(keyOf(P, r)); }
  set.holders = new Set(count.keys());
  guards.set(k, { roots: JSON.stringify(roots || []), set });
  return set;
}
// The library model a settings file is for, or null: the best score over every model (ties: the first in the library).
function linkOf(spec, cfg, models, crowded) {
  let best = null;
  for (const x of models || []) {
    if (!x || !x.file) continue;
    const r = match(spec, [cfg], asModel(x), crowded)[0];
    if (r && (!best || r.score > best.score)) best = { model: x, score: r.score, via: r.via };
  }
  return best;
}

// ---- reading the files (the only part that touches the disk) ----
// a template from the plug-in as a path: the {exe} values and {engine_dir} (section 24) filled in
const at = (p, exe, m) => path.resolve(platform.expand(engines.fill(p, engines.exeVars(exe, m))));
const patterns = (spec, exe, m) => list(spec.configs).map(p => at(p, exe, m));
// The engine's own folder could not be found from the program ("engineDir" markers missing), so its settings files
// cannot be looked for: { exeDir, marks }, else null.
function homeMissing(m, exe) {
  const spec = specOf(m); if (!spec || !exe) return null;
  if (!list(spec.configs).some(p => p.includes('{engine_dir}')) || engines.engineDir(m, exe)) return null;
  return { exeDir: path.dirname(exe), marks: list(m.engineDir) };
}
// Where a path really leads (links and junctions resolved), or the path itself when it is not on disk. Kept for a
// minute, so the library answer does not look at every path on every request.
const reals = new Map();
function realOf(p) {
  const c = reals.get(p); if (c && Date.now() - c.at < 60000) return c.real;
  let real = p; try { real = fs.realpathSync(p); } catch { /* not there: the path as written */ }
  reals.set(p, { at: Date.now(), real }); if (reals.size > 5000) reals.delete(reals.keys().next().value);
  return real;
}
// the real path of every name a settings file gives that leads somewhere else
function realsOf(spec, c) {
  const out = {};
  for (const n of namesOf(spec, c)) { if (styleOf(n.path) !== path) continue; const r = realOf(n.path); if (r && keyOf(path, r) !== keyOf(path, n.path)) out[n.path] = r; }
  return out;
}
const skipped = (spec, f) => { if (!spec.skip) return false; try { return new RegExp(spec.skip, 'i').test(path.basename(f)); } catch { return false; } };
const parsed = new Map();                                    // file -> { mtime, size, json, error }: each file is parsed once per change
function readConfigs(m, exe) {
  const spec = specOf(m); if (!spec || !exe) return [];
  const files = [...new Set(patterns(spec, exe, m).filter(p => !p.includes('{engine_dir}')).flatMap(p => engines.glob(p)))].filter(f => !skipped(spec, f));
  return files.map(file => {
    let st; try { st = fs.statSync(file); } catch { return null; }
    if (!st.isFile()) return null;
    const c = parsed.get(file);
    if (c && c.mtime === st.mtimeMs && c.size === st.size) return withReals(spec, { file, mtime: c.mtime, json: c.json, error: c.error });
    let json = null, error = null;
    try { json = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); if (!json || typeof json !== 'object' || Array.isArray(json)) { json = null; error = 'It does not hold one set of settings.'; } }
    catch (e) { error = `It could not be read: ${e.message}`; }
    parsed.set(file, { mtime: st.mtimeMs, size: st.size, json, error });
    if (parsed.size > 500) parsed.delete(parsed.keys().next().value);
    return withReals(spec, { file, mtime: st.mtimeMs, json, error });
  }).filter(Boolean);
}
const withReals = (spec, c) => (c.json ? { ...c, real: realsOf(spec, c) } : c);
// Where RoundHouse looks, for the messages: "maya-*.json in E:\…\project-maya".
const looked = (spec, exe, m) => patterns(spec, exe, m).map(p => ({ name: path.basename(p), dir: path.dirname(p) }));

// ---- links a setup made that the files cannot show: data/setups.json, { engine: { configPath: { model, at } } } ----
const SETUPS = path.join(engines.DATA, 'setups.json');
let recCache = null;
function records() {
  let st; try { st = fs.statSync(SETUPS); } catch { return {}; }
  if (recCache && recCache.mtime === st.mtimeMs) return recCache.data;
  let data = {}; try { data = JSON.parse(fs.readFileSync(SETUPS, 'utf8')) || {}; } catch { data = {}; }
  recCache = { mtime: st.mtimeMs, data }; return data;
}
function bind(engine, file, modelId, at = Date.now()) {
  const all = { ...records() }; all[engine] = { ...(all[engine] || {}), [file]: { model: modelId, at } };
  fs.mkdirSync(path.dirname(SETUPS), { recursive: true });
  fs.writeFileSync(`${SETUPS}.tmp`, JSON.stringify(all, null, 1)); fs.renameSync(`${SETUPS}.tmp`, SETUPS);
  recCache = null;
}
// The files a setup was recorded for, for one model, newest first: [{ file, at }]. A plain model id (older shape) counts.
const recordFor = (engine, modelId, all = records()) => Object.entries((all && all[engine]) || {})
  .map(([file, v]) => ({ file, model: typeof v === 'string' ? v : v && v.model, at: (v && v.at) || 0 })).filter(r => r.model === modelId)
  .sort((a, b) => b.at - a.at).map(({ file, at }) => ({ file, at }));

// The paths a model is known by: as listed, where it really is (the library has worked that out as "real"; else it is
// looked up here, kept a minute), and its other names (hard links).
const pathsOf = model => [...new Set([model.file, model.real || (model.file ? realOf(model.file) : null), ...(model.alsoAt || [])].filter(Boolean))];

// ---- is a model ready to start on this engine ----
// { state: 'ready'|'needs-setup'|'gone'|'no-engine-dir'|'unknown', config, via, others, looked, found: [{ file, names, for }] }
// state 'unknown' (no "modelSetup", a service, no program): no label and no check, as before. quick: only the state
// and the file (the library asks for every model), without the details the messages need. configs: the engine's files
// read once by the caller (readConfigs), so a library answer reads the folder once per engine, not once per model.
function readiness(m, exe, model, { models = [], roots = [], records: recs, quick = false, configs: given } = {}) {
  const spec = specOf(m);
  if (!spec || !exe || !model || !model.file) return { state: 'unknown' };
  const lost = homeMissing(m, exe); if (lost) return { state: 'no-engine-dir', ...lost };
  const configs = given || readConfigs(m, exe); const crowded = crowdedOf(models, roots);
  const me = asModel(model);
  const variants = pathsOf(model);
  const byFile = new Map();
  for (const v of variants) for (const r of match(spec, configs, { ...me, file: v }, crowded)) { const had = byFile.get(r.file); if (!had || r.score > had.score) byFile.set(r.file, r); }
  const hits = [...byFile.values()].sort((a, b) => b.score - a.score || b.mtime - a.mtime);
  const base = { looked: looked(spec, exe, m) };
  if (hits.length) return { ...base, state: 'ready', config: hits[0].file, via: hits[0].via, others: hits.slice(1).map(x => x.file) };
  // the matcher always wins over a record: a recorded file the matcher links to another model is not this one's
  const recs2 = recordFor(m.id, model.id, recs || records());
  for (const r of recs2) {
    if (!fs.existsSync(r.file)) continue;
    const c = configs.find(x => x.file === r.file) || { file: r.file, json: null };
    const other = quick ? null : linkOf(spec, c, models.filter(x => x && x.id !== model.id), crowded);
    if (!other) return { ...base, state: 'ready', config: r.file, via: 'record', recordedAt: r.at, others: [] };
  }
  if (recs2.length && !recs2.some(r => fs.existsSync(r.file))) return { ...base, state: 'gone', config: recs2[0].file, recordedAt: recs2[0].at };
  if (quick) return { ...base, state: 'needs-setup' };
  const found = configs.map(c => {
    const l = c.json ? linkOf(spec, c, models, crowded) : null;
    return { file: c.file, names: namesOf(spec, c), for: l ? { id: l.model.id, name: l.model.name, file: l.model.file } : null, error: c.error || null };
  });
  return { ...base, state: 'needs-setup', found };
}

// ---- after a setup ----
// The settings files as they are before a setup window opens: { file: mtime }.
function snapshot(m, exe) { const out = {}; for (const c of readConfigs(m, exe)) out[c.file] = c.mtime; return out; }
// The files the setup wrote or changed since: new, or with another time than in the snapshot. A window opened before
// snapshots were kept has none: then a file changed after the window opened counts.
function changed(m, exe, snap, since) {
  return readConfigs(m, exe).filter(c => (snap && typeof snap === 'object' ? snap[c.file] !== c.mtime : c.mtime >= (since || 0) - 2000));
}
// What a finished setup window did: { state: 'set-up'|'other-model'|'unlinked'|'nothing', config, model, written, files }
// model: the library model the setup was started from (or null, from the engine's card).
// - set-up: a written file is for that model (or, from the card, for some library model); model is the one it is for
// - other-model: started from a model, but what was written is for another library model
// - unlinked: what was written names no library model (bind: the caller may record the link, product decision 2)
// - nothing: no settings file was written or changed
function verify(m, exe, { snap, since, model, models = [], roots = [] } = {}) {
  const spec = specOf(m); if (!spec) return { state: 'unknown' };
  const written = changed(m, exe, snap, since).sort((a, b) => b.mtime - a.mtime);
  const lost = homeMissing(m, exe); if (lost) return { state: 'no-engine-dir', ...lost };
  const log = spec.setupLog ? at(spec.setupLog, exe, m) : null;
  const base = { looked: looked(spec, exe, m), since: since || null, written: written.map(c => c.file), log };
  if (!written.length) return { ...base, state: 'nothing' };
  const crowded = crowdedOf(models, roots);
  const files = written.map(c => { const l = c.json ? linkOf(spec, c, models, crowded) : null; return { file: c.file, names: namesOf(spec, c), for: l ? l.model : null, error: c.error || null }; });
  if (model) {
    const me = asModel(model); const variants = pathsOf(model);
    const mine = written.find(c => variants.some(v => match(spec, [c], { ...me, file: v }, crowded).length));
    if (mine) return { ...base, state: 'set-up', config: mine.file, model, files };
    const other = files.find(f => f.for && f.for.id !== model.id);
    if (other) return { ...base, state: 'other-model', config: other.file, model, other: other.for, files };
    return { ...base, state: 'unlinked', config: files[0].file, model, files, bind: files.length === 1 };
  }
  const linked = files.find(f => f.for);
  if (linked) return { ...base, state: 'set-up', config: linked.file, model: linked.for, files };
  return { ...base, state: 'unlinked', config: files[0].file, model: null, files, bind: false };
}

// ---- in plain words ----
const pad = n => String(n).padStart(2, '0');
const day = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const minute = t => { const d = new Date(t); return `${day(t)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const base = f => path.basename(String(f || ''));
const where = l => (l && l.length ? l.map(x => `${x.name} in ${x.dir}`).join(' or ') : 'its settings files');
const pathOf = f => (f.for ? f.for.file : f.names.length ? f.names[0].path : null);
// The sentence for a readiness or verify result. Only "never set up" (needs-setup) and "the recorded file is gone" may
// suggest setting the model up again: for every other answer a new setup would not change anything.
function describe(r, m, model) {
  const spec = specOf(m) || {}; const who = m ? m.name : 'The engine'; const what = model ? model.name : 'this model';
  switch (r && r.state) {
    case 'ready':
      return r.via === 'record'
        ? `Starting with ${r.config}: ${who}'s setup wrote it for this model on ${day(r.recordedAt)}.`
        : `Starting with ${r.config}.`;
    case 'needs-setup': {
      const found = r.found || [];
      const theirs = found.map(f => `${base(f.file)}${f.error ? ` (${f.error.replace(/\.$/, '')})` : pathOf(f) ? `, for ${pathOf(f)}` : ', which names no model RoundHouse can read'}`);
      const tail = !found.length ? 'found none yet.'
        : `found ${found.length}, for ${found.length === 1 ? 'another model' : 'other models'}: ${theirs.join('; ')}.`;
      return `${who} needs a one-time setup for this model before it can start it. RoundHouse looked for ${who}'s settings files (${where(r.looked)}) and ${tail}`
        + `${spec.how ? ` Set up this model does it for you; by hand it is ${spec.how}.` : ' Set up this model does it for you.'}`;
    }
    case 'no-engine-dir':
      return `${who}'s own folder was not found from ${r.exeDir}: RoundHouse looks there and in the folders above it for the one that holds ${(r.marks || []).join(' and ')}, and none does. Choose ${who}'s program inside its own folder on the Engines page.`;
    case 'gone':
      return `${who}'s settings file for this model (${base(r.config)}, written by its setup on ${day(r.recordedAt)}) is not there any more, so ${who} cannot start it. Set up this model writes it again.`;
    case 'set-up':
      return `${r.model ? r.model.name : what} is set up for ${who} and starts with ${base(r.config)}.`;
    case 'other-model': {
      const f = (r.files || []).find(x => x.file === r.config) || { names: [] };
      return `${who}'s setup finished, but the settings file it wrote, ${base(r.config)}, is for ${r.other ? r.other.file : pathOf(f)}, not for ${what}. Was a different model chosen in ${who}'s window? That model is now set up; ${what} is not yet.`;
    }
    case 'unlinked': {
      const names = (r.files || []).flatMap(f => f.names).map(x => `${x.path} (${x.where})`);
      return `${who}'s setup finished and wrote ${(r.files || []).map(f => base(f.file)).join(', ')}, but RoundHouse cannot tell which of your models it is for. `
        + `${names.length ? `The file names: ${names.join(', ')}. None of these is a model in your library.` : 'It names no model file or folder RoundHouse can read.'} `
        + `If that model is in a folder RoundHouse does not look in, add the folder in Settings. Otherwise this is a fault in RoundHouse's ${who} plug-in, not in your setup, and setting it up again will not help.`;
    }
    case 'nothing':
      return `${who}'s window closed without writing a settings file (no ${where(r.looked)} changed after ${r.since ? minute(r.since) : 'it opened'}). If its setup stopped with an error, the window said why${r.log ? `; ${who} keeps its own log in ${base(r.log)}` : ''}. Nothing was changed.`;
    default: return '';
  }
}

module.exports = { specOf, readConfigs, namesOf, match, score, crowdedOf, linkOf, readiness, describe, snapshot, changed, verify, bind, recordFor, records, looked, styleOf, homeMissing, realOf, SETUPS };
