// "modelSetup" (spec section 23): engines that need a one-time setup per model, which writes a settings file of the
// engine's own (Project Maya's maya-*.json, PolyStrata's strata-*.json). The plug-in says where those files are and
// where in them the model is named; this module finds the file for a model, says in plain words when there is none,
// and checks after a setup that the file it wrote is for a model in the library. The rule that links a file to a model
// is fixed here, not written per plug-in, so it is tested once (test/unit/modelsetup.test.js and the fixtures in
// test/fixtures/setups) and the same for every engine.
'use strict';
const fs = require('fs');
// ---- this computer's own paths: the only place the host's path module is used ----
// The host's path module reads a path the way this computer does: right for a file RoundHouse reads, writes or lists
// here, wrong for a path named in a settings file, a model's path or a test's path, which may be of the other style (on
// Linux, path.basename leaves C:\maya\maya-a.json whole). Those are read in their own style (styleOf, nameOf, below).
// test/unit/modelsetup-paths.test.js fails when the host's path module is used outside this section.
const path = require('path');
const HOST = path;                                           // this computer's style, to compare with styleOf; not called
const disk = {                                               // for files on this computer only
  resolve: (...a) => path.resolve(...a), join: (...a) => path.join(...a), dir: p => path.dirname(p), name: p => path.basename(p),
};
// ---- end of this computer's own paths ----
const engines = require('./engines');
const platform = require('./platform');

const specOf = m => (m && !m.broken && m.kind !== 'service' && m.modelSetup && typeof m.modelSetup === 'object' && !Array.isArray(m.modelSetup) ? m.modelSetup : null);
const list = v => (Array.isArray(v) ? v : v == null ? [] : [v]).filter(x => typeof x === 'string' && x);

// Limits on what a plug-in's "configs" pattern makes RoundHouse read (settings files are written by other programs)
const MAX_FILE = 1024 * 1024;                                // bytes: a bigger settings file is not read
const MAX_FILES = 200;                                       // files one plug-in's "configs" may match

// ---- paths: a path is read in its own style, so a test with Windows paths gives the same answer on Linux ----
// \\?\E:\x and \\?\UNC\host\share\x are E:\x and \\host\share\x; //host/share/x is the same share as \\host\share\x.
function plain(p) {
  const s = String(p == null ? '' : p); let m;
  if ((m = /^[\\/]{2}[?.][\\/]UNC[\\/]/i.exec(s))) return `\\\\${s.slice(m[0].length)}`;
  if ((m = /^[\\/]{2}[?.][\\/](?=[A-Za-z]:)/.exec(s))) return s.slice(m[0].length);
  return s;
}
const styleOf = p => { const s = plain(p); return /^[A-Za-z]:([\\/]|$)|^\\\\|^\/\/[^/]/.test(s) ? path.win32 : s.startsWith('/') ? path.posix : null; };
const isUnc = p => /^[\\/]{2}[^\\/?.]/.test(plain(p));
// A file's name as shown to the user, split in the path's own style. A path of no style (a bare or relative name) is
// split on both slashes, as Windows does, so every computer shows the same name.
const nameOf = p => { const s = plain(p); return (styleOf(s) || path.win32).basename(s); };
const keys = new Map();                                      // the compared form of each path, worked out once
function keyOf(P, p) {
  const at = `${P === path.win32 ? 'w' : 'p'}|${p}`; const have = keys.get(at); if (have !== undefined) return have;
  let n = P.normalize(plain(p));
  while (n.length > P.parse(n).root.length && /[\\/]$/.test(n)) n = n.slice(0, -1);
  if (P === path.win32) n = n.toLowerCase();                 // Windows paths ignore case; Linux paths do not
  keys.set(at, n); if (keys.size > 50000) keys.delete(keys.keys().next().value);
  return n;
}
const SPLIT = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i;
// A named path that is a model file (by its extension) names that file only: it is never "a path inside the folder".
const DEFAULT_EXTS = new Set(['gguf', 'safetensors']);
const extOf = p => { const m = /\.([A-Za-z0-9]+)$/.exec(String(p)); return m ? m[1].toLowerCase() : null; };
const extsOf = m => new Set([...DEFAULT_EXTS, ...((m && Array.isArray(m.formats) ? m.formats : []).map(f => String(f).toLowerCase().replace(/^\./, '')))]);

// ---- reading a settings file's names ----
const TEMPLATE = /\{([\w-]+(?:\.[\w-]+)*)\}/g;
// A value in a settings file by a dotted name, own keys only: "installer.constructor" is nothing, not Object.
function own(json, dotted) {
  let o = json;
  for (const k of String(dotted).split('.')) {
    if (!o || typeof o !== 'object' || !Object.prototype.hasOwnProperty.call(o, k)) return undefined;
    o = o[k];
  }
  return o;
}
// A template is used only when every value in it is a non-empty string: half-filled, it would name another path.
function fillAll(t, json) {
  let ok = true;
  const s = String(t).replace(TEMPLATE, (a, k) => { const v = own(json, k); if (typeof v !== 'string' || !v) { ok = false; return ''; } return v; });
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
// field of the file, such as its "cwd"), else from the file's own folder. Worked out once per file and plug-in: the
// answer is kept with the file's parsed settings (a new parse, after the file changed, starts afresh).
const specKeys = new WeakMap();
const specKey = spec => { let k = specKeys.get(spec); if (!k) { k = JSON.stringify([spec.names, spec.base]); specKeys.set(spec, k); } return k; };
const namesKept = new WeakMap();                              // json -> Map(spec|file|style -> names)
function namesOf(spec, cfg, pathApi) {
  const json = cfg && cfg.json; if (!json || typeof json !== 'object') return [];
  let byKey = namesKept.get(json); if (!byKey) { byKey = new Map(); namesKept.set(json, byKey); }
  const k = `${specKey(spec)}|${cfg.file}|${pathApi === path.posix ? 'p' : pathApi === path.win32 ? 'w' : ''}`;
  const have = byKey.get(k); if (have) return have;
  const out = [];
  for (const where of list(spec.names)) {
    let raw = where.startsWith('arg:') ? argOf(json, where.slice(4)) : fillAll(where, json);
    if (!raw) continue;
    raw = plain(raw);
    const baseRaw = spec.base ? fillAll(spec.base, json) : null;
    // no style anywhere (a relative file and names): nothing can be said, the same on every computer
    const P = styleOf(raw) || styleOf(baseRaw) || styleOf(cfg.file) || pathApi; if (!P) continue;
    let p = raw;
    if (!P.isAbsolute(raw) || /^[A-Za-z]:(?![\\/])/.test(raw)) {
      if (/^[A-Za-z]:/.test(raw)) continue;                  // E:models\x: relative to a folder only that drive's shell knew
      const base = baseRaw && P.isAbsolute(plain(baseRaw)) ? plain(baseRaw) : P.dirname(String(cfg.file || ''));
      if (!P.isAbsolute(base)) continue;
      p = P.join(base, raw);
    }
    out.push({ where, path: P.normalize(p) });
  }
  byKey.set(k, out);
  return out;
}

// ---- how well one named path fits one model ----
// 3: the model file itself, or another part of the same split; 2: the model's folder; 1: a path inside that folder that
// is not a model file (a pack folder, a tokenizer). A named model file is that file or nothing: a settings file naming
// Q2_K.gguf beside the library's Q4_K_M.gguf is not for Q4_K_M. (A folder model's own files, such as the .safetensors
// shards inside a safetensors folder, are inside it, so they count as 1.)
// 2 and 1 count only when that folder is not a library root and holds no other library model (crowded). 1 counts only
// when, walking up from the named path, the first folder that directly holds a library model is the model's own
// (crowded.holders): a path under Maya-XS-IQ1_S\pack is the GLM model's, one under Maya-XS-IQ1_S\vision\ belongs to
// the models in vision.
// What the matcher needs of one path, worked out once per path: its style, compared form, folder, extension, split.
const facts = new Map();
function factsOf(p) {
  const s = String(p); const have = facts.get(s); if (have !== undefined) return have;
  const P = styleOf(s); let out = null;
  if (P) { const key = keyOf(P, s); const dir = keyOf(P, P.dirname(key)); out = { P, key, dir, ext: extOf(key), split: P.basename(key).match(SPLIT) }; }
  facts.set(s, out); if (facts.size > 50000) facts.delete(facts.keys().next().value);
  return out;
}
function score(named, model, crowded) { return scoreOf(factsOf(named), model, factsOf(model.file), crowded); }
function scoreOf(nf, model, mf, crowded) {
  if (!nf || !mf || nf.P !== mf.P) return 0;
  const n = nf.key, f = mf.key;
  if (n === f) return 3;
  const dir = model.isDir ? f : mf.dir;
  if (!n.startsWith(dir)) return 0;                          // neither the folder nor in it: the usual answer, found fast
  if (!model.isDir && nf.split && mf.split && nf.dir === mf.dir && nf.split[3] === mf.split[3] && nf.split[1] === mf.split[1]) return 3;
  if (nf.ext && (model.exts || DEFAULT_EXTS).has(nf.ext) && !(model.isDir && nf.ext === String(model.format || '').toLowerCase())) return 0;
  if (crowded && crowded.has(dir)) return 0;
  if (n === dir) return 2;
  const P = nf.P, sep = P === path.win32 ? '\\' : '/';
  if (!n.startsWith(dir.endsWith(sep) ? dir : dir + sep)) return 0;
  if (crowded && crowded.holders) {
    for (let cur = n; ;) {
      if (cur === dir) break;
      if (crowded.holders.has(cur)) return 0;
      const up = keyOf(P, P.dirname(cur)); if (up === cur) break; cur = up;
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
  const out = []; const mf = factsOf(model.file);
  for (const c of configs || []) {
    const via = [];
    for (const x of namesOf(spec, c, pathApi)) {
      const real = c.real && c.real[x.path];
      const a = scoreOf(factsOf(x.path), model, mf, crowdedDirs), b = real ? scoreOf(factsOf(real), model, mf, crowdedDirs) : 0;
      if (a > 0 || b > 0) via.push({ ...x, ...(b > a ? { real } : {}), score: Math.max(a, b) });
    }
    if (via.length) out.push({ file: c.file, mtime: c.mtime || 0, score: Math.max(...via.map(x => x.score)), via });
  }
  return out.sort((a, b) => b.score - a.score || b.mtime - a.mtime);
}

// ---- the library as the matcher needs it ----
// A model is a folder when its path does not end in its format's extension (safetensors, an engine's folder format);
// an Ollama blob has no extension but is one GGUF file.
const isDirModel = x => x.format !== 'gguf' && !String(x.file).toLowerCase().endsWith(`.${String(x.format || '').toLowerCase()}`);
const asModel = (x, m) => ({ id: x.id, name: x.name, file: x.file, format: x.format, isDir: isDirModel(x), ...(m ? { exts: extsOf(m) } : {}) });
// Vision projectors and image or video models are never started by themselves: they make no folder crowded.
const aside = x => x.category === 'projector' || x.category === 'media';
// Folders a name may not point at to claim a model: library roots, and folders that directly hold more than one model.
// .holders: every folder that directly holds a library model, projectors included (score 1, above). A model's real
// folder counts as well as the one it is listed in.
const guards = new WeakMap();
function crowdedOf(models = [], roots = []) {
  const k = Array.isArray(models) ? models : [];
  const have = guards.get(k); if (have && have.roots === JSON.stringify(roots || [])) return have.set;
  const count = new Map(); const set = new Set(); const holders = new Set();
  for (const x of k) {
    if (!x || !x.file) continue;
    const dirs = new Set([x.file, x.real].filter(Boolean).map(f => { const P = styleOf(f); return P ? keyOf(P, P.dirname(plain(f))) : null; }).filter(Boolean));
    for (const d of dirs) { holders.add(d); if (!aside(x)) count.set(d, (count.get(d) || 0) + 1); }
  }
  for (const [d, n] of count) if (n > 1) set.add(d);
  for (const r of roots || []) { const P = styleOf(r); if (P) set.add(keyOf(P, r)); }
  set.holders = holders;
  guards.set(k, { roots: JSON.stringify(roots || []), set });
  return set;
}
// The library model a settings file is for, or null: the best score over every model (ties: the first in the library).
function linkOf(spec, cfg, models, crowded, m) {
  let best = null;
  for (const x of models || []) {
    if (!x || !x.file) continue;
    const r = match(spec, [cfg], asModel(x, m), crowded)[0];
    if (r && (!best || r.score > best.score)) best = { model: x, score: r.score, via: r.via };
  }
  return best;
}

// ---- reading the files (the only part that touches the disk) ----
// a template from the plug-in as a path: the {exe} values and {engine_dir} (section 24) filled in
const at = (p, exe, m) => disk.resolve(platform.expand(engines.fill(p, engines.exeVars(exe, m))));
const patterns = (spec, exe, m) => list(spec.configs).map(p => at(p, exe, m));
// The engine's own folder could not be found from the program ("engineDir" markers missing): { exeDir, marks }, else
// null. Any plug-in with "engineDir" is checked, not only one with "modelSetup": its command names {engine_dir}.
function homeMissing(m, exe) {
  const marks = list(m && m.engineDir); if (!marks.length || !exe || engines.engineDir(m, exe)) return null;
  return { exeDir: disk.dir(exe), marks };
}
// Where a path really leads (links and junctions resolved), or the path itself when it is not on disk. Kept for a
// minute, so the library answer does not look at every path on every request. A path on a network share (\\host\share)
// is taken as written: asking an unreachable share where a path leads can block for many seconds.
const reals = new Map();
function realOf(p) {
  if (isUnc(p)) return p;
  const c = reals.get(p); if (c && Date.now() - c.at < 60000) return c.real;
  let real = p; try { real = fs.realpathSync(p); } catch { /* not there: the path as written */ }
  reals.set(p, { at: Date.now(), real }); if (reals.size > 5000) reals.delete(reals.keys().next().value);
  return real;
}
// the real path of every name a settings file gives that leads somewhere else
function realsOf(spec, c) {
  const out = {};
  for (const n of namesOf(spec, c)) { if (styleOf(n.path) !== HOST) continue; const r = realOf(n.path); if (r && keyOf(HOST, r) !== keyOf(HOST, n.path)) out[n.path] = r; }
  return out;
}
const skips = new Map();                                     // "skip" pattern -> RegExp, compiled once
function skipped(spec, f) {
  if (!spec.skip) return false;
  let re = skips.get(spec.skip);
  if (re === undefined) { try { re = new RegExp(spec.skip, 'i'); } catch { re = null; } skips.set(spec.skip, re); }
  return !!re && re.test(disk.name(f));
}
const parsed = new Map();                                    // file -> { mtime, size, json, error, reals }: parsed once per change
function readConfigs(m, exe) {
  const spec = specOf(m); if (!spec || !exe) return [];
  const found = new Set();
  for (const p of patterns(spec, exe, m)) {
    if (p.includes('{engine_dir}') || found.size >= MAX_FILES) continue;
    for (const f of engines.glob(p, MAX_FILES - found.size)) if (!skipped(spec, f)) found.add(f);
  }
  return [...found].slice(0, MAX_FILES).map(file => {
    let st; try { st = fs.statSync(file); } catch { return null; }
    if (!st.isFile()) return null;
    let c = parsed.get(file);
    if (!c || c.mtime !== st.mtimeMs || c.size !== st.size) {
      let json = null, error = null;
      if (st.size > MAX_FILE) error = `It is larger than ${MAX_FILE / 1024 / 1024} MB, so RoundHouse does not read it.`;
      else {
        try { json = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); if (!json || typeof json !== 'object' || Array.isArray(json)) { json = null; error = 'It does not hold one set of settings.'; } }
        catch (e) { error = `It could not be read: ${e.message}`; }
      }
      c = { mtime: st.mtimeMs, size: st.size, json, error, reals: null, realsKey: null };
      parsed.set(file, c); if (parsed.size > 500) parsed.delete(parsed.keys().next().value);
    }
    const out = { file, mtime: c.mtime, json: c.json, error: c.error };
    if (c.json) { const k = specKey(spec); if (c.realsKey !== k) { c.reals = realsOf(spec, out); c.realsKey = k; } out.real = c.reals; }
    return out;
  }).filter(Boolean);
}
// Where RoundHouse looks, for the messages: "maya-*.json in E:\…\project-maya".
const looked = (spec, exe, m) => patterns(spec, exe, m).map(p => ({ name: disk.name(p), dir: disk.dir(p) }));

// ---- links a setup made that the files cannot show: data/setups.json ----
// { engine: { configPath: { model, at, names: [the paths the file named when it was linked] } } }. A link counts only
// while the file still names exactly those paths, and the matcher does not link the file to another library model.
const SETUPS = disk.join(engines.DATA, 'setups.json');
let recCache = null;
function records() {
  let st; try { st = fs.statSync(SETUPS); } catch { return {}; }
  if (recCache && recCache.mtime === st.mtimeMs && recCache.size === st.size) return recCache.data;
  let data = {}; try { data = JSON.parse(fs.readFileSync(SETUPS, 'utf8')) || {}; } catch { data = {}; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
  recCache = { mtime: st.mtimeMs, size: st.size, data }; return data;
}
function saveRecords(all) {
  fs.mkdirSync(disk.dir(SETUPS), { recursive: true });
  fs.writeFileSync(`${SETUPS}.tmp`, JSON.stringify(all, null, 1)); fs.renameSync(`${SETUPS}.tmp`, SETUPS);
  recCache = null;
}
function bind(engine, file, modelId, names = [], at = Date.now()) {
  const all = { ...records() };
  all[engine] = { ...(all[engine] || {}), [file]: { model: modelId, at, names: names.map(n => (typeof n === 'string' ? n : n.path)) } };
  saveRecords(all);
}
// Forget links whose file is gone or whose model has left the library. Not with an empty library: a folder that is
// not there for a moment (a drive not plugged in) must not wipe every link.
function prune(models) {
  if (!Array.isArray(models) || !models.length) return 0;
  const ids = new Set(models.map(x => x && x.id)); const all = records(); let gone = 0; const out = {};
  for (const [engine, files] of Object.entries(all)) {
    for (const [file, v] of Object.entries(files && typeof files === 'object' ? files : {})) {
      const model = typeof v === 'string' ? v : v && v.model;
      if (!ids.has(model) || !fs.existsSync(file)) { gone++; continue; }
      (out[engine] = out[engine] || {})[file] = v;
    }
  }
  if (gone) saveRecords(out);
  return gone;
}
// The files a setup was recorded for, for one model, newest first: [{ file, at, names }].
const recordFor = (engine, modelId, all = records()) => Object.entries((all && all[engine]) || {})
  .map(([file, v]) => ({ file, model: typeof v === 'string' ? v : v && v.model, at: (v && v.at) || 0, names: v && Array.isArray(v.names) ? v.names : null }))
  .filter(r => r.model === modelId).sort((a, b) => b.at - a.at).map(({ file, at, names }) => ({ file, at, names }));
const keyList = ps => ps.map(p => { const P = styleOf(p); return P ? keyOf(P, p) : String(p); }).sort();
const sameNames = (a, b) => { const x = keyList(a), y = keyList(b); return x.length === y.length && x.every((v, i) => v === y[i]); };

// May a file that names no library model be linked to the model a setup was started from? Only when every model file
// it names is either not on disk (a download not scanned yet, a path written differently) or of the same family as that
// model by the plug-in's own "nameMatches" (Maya's "glm-?5\.3" in both names): a setup in which another model was
// chosen must not make this model start that one.
const family = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
function bindable(m, cfg, model) {
  const spec = specOf(m); if (!spec || !model || !model.file || !cfg || !cfg.json) return false;
  const exts = extsOf(m);
  for (const n of namesOf(spec, cfg)) {
    const ext = extOf(n.path); if (!ext || !exts.has(ext) || !fs.existsSync(n.path)) continue;
    const rule = m.accepts && m.accepts[ext];
    if (!rule || typeof rule !== 'object' || !rule.nameMatches) return false;   // nothing to tell the family by
    let re, ex = null; try { re = new RegExp(rule.nameMatches, 'i'); if (rule.nameExcludes) ex = new RegExp(rule.nameExcludes, 'i'); } catch { return false; }
    const base = nameOf(n.path); if (ex && ex.test(base)) return false;
    const a = re.exec(`${model.name} ${model.repo || ''}`), b = re.exec(base);
    if (!a || !b || family(a[0]) !== family(b[0])) return false;
  }
  return true;
}

// The paths a model is known by: as listed, where it really is (the library has worked that out as "real"; else it is
// looked up here, kept a minute), and its other names (hard links).
const pathsOf = model => [...new Set([model.file, model.real || (model.file ? realOf(model.file) : null), ...(model.alsoAt || [])].filter(Boolean))];

// The plug-in's "warnings" that hold for a settings file: [sentence]. { "has": "api_key", "say": "..." }: the file has
// that (dotted) setting with a value that is not empty, false or 0. {file} in "say" is the file's name.
const filled = v => !(v == null || v === false || v === '' || v === 0 || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length));
function warningsFor(spec, cfg) {
  if (!spec || !cfg || !cfg.json || !Array.isArray(spec.warnings)) return [];
  return spec.warnings.filter(w => w && typeof w.has === 'string' && typeof w.say === 'string' && filled(own(cfg.json, w.has)))
    .map(w => w.say.replace(/\{file\}/g, () => nameOf(cfg.file)));
}

// ---- is a model ready to start on this engine ----
// { state: 'ready'|'needs-setup'|'gone'|'no-engine-dir'|'no-file'|'unknown', config, via, others, warnings, looked,
//   found: [{ file, names, for, mine, error }] }
// state 'unknown' (no "modelSetup", a service, no program): no label and no check, as before. 'no-file': the model has
// no file to look for (it cannot be started this way). quick: only the state and the file (the library asks for every
// model), without the details the messages need; it gives the same state as a full answer. configs: the engine's files
// read once by the caller (readConfigs), so a library answer reads the folder once per engine, not once per model.
function readiness(m, exe, model, { models = [], roots = [], records: recs, quick = false, configs: given } = {}) {
  const spec = specOf(m);
  if (!spec || !exe || !model) return { state: 'unknown' };
  if (!model.file) return { state: 'no-file' };
  const lost = homeMissing(m, exe); if (lost) return { state: 'no-engine-dir', ...lost };
  const configs = given || readConfigs(m, exe); const crowded = crowdedOf(models, roots);
  const me = asModel(model, m);
  const variants = pathsOf(model);
  const byFile = new Map();
  for (const v of variants) for (const r of match(spec, configs, { ...me, file: v }, crowded)) { const had = byFile.get(r.file); if (!had || r.score > had.score) byFile.set(r.file, r); }
  const hits = [...byFile.values()].sort((a, b) => b.score - a.score || b.mtime - a.mtime);
  const base = quick ? {} : { looked: looked(spec, exe, m) };
  const warns = file => warningsFor(spec, configs.find(x => x.file === file));
  if (hits.length) return { ...base, state: 'ready', config: hits[0].file, via: hits[0].via, others: hits.slice(1).map(x => x.file), warnings: warns(hits[0].file) };
  // a recorded link counts while the file names what it named then, and the matcher links it to no other library model
  const recs2 = recordFor(m.id, model.id, recs || records());
  for (const r of recs2) {
    const c = configs.find(x => x.file === r.file);
    if (!c || !c.json || !r.names || !sameNames(namesOf(spec, c).map(n => n.path), r.names)) continue;
    if (!linkOf(spec, c, models.filter(x => x && x.id !== model.id), crowded, m)) return { ...base, state: 'ready', config: r.file, via: 'record', recordedAt: r.at, others: [], warnings: warns(r.file) };
  }
  if (recs2.length && !recs2.some(r => fs.existsSync(r.file))) return { ...base, state: 'gone', config: recs2[0].file, recordedAt: recs2[0].at };
  if (quick) return { ...base, state: 'needs-setup' };
  const found = configs.map(c => {
    const l = c.json ? linkOf(spec, c, models, crowded, m) : null;
    const names = namesOf(spec, c);
    // names this model's own folder (or a path in it) although the folder holds other models too: not "another model"
    const hit = l ? null : names.find(n => variants.some(v => score(n.path, { ...me, file: v }, null) > 0));
    return { file: c.file, names, for: l ? { id: l.model.id, name: l.model.name, file: l.model.file } : null, mine: hit ? hit.path : null, error: c.error || null };
  });
  return { ...base, state: 'needs-setup', found };
}

// ---- what the settings file holds (spec section 23, "settings") ----
// A "read" names one value: "arg:--max-context" (the value after that flag in the file's "args") or "{dotted.path}" (a
// value in the file, as it is: a number, a list, a word). Anything else is not a read.
const READ = /^(?:arg:-{1,2}[\w-]+|\{[\w-]+(?:\.[\w-]+)*\})$/;
const isRead = r => typeof r === 'string' && READ.test(r);
function readOne(json, r) {
  if (!json || !isRead(r)) return undefined;
  if (r.startsWith('arg:')) { const v = argOf(json, r.slice(4)); return v == null ? undefined : v; }
  return own(json, r.slice(1, -1));
}
const shownValue = v => (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v)) ? undefined : v);
// The items of a plug-in's "modelSetup.settings" with their values in one settings file (its parsed JSON). Values that
// are not there are left out, never guessed. Gives { items: [{ key, label, value, unit, hint }], answers: { field: value } }:
// "answers" are the engine's own fallbacks for answer settings (How it answers, spec section 27).
function settingsOf(spec, json) {
  const list = spec && spec.settings && Array.isArray(spec.settings.items) ? spec.settings.items : [];
  const items = [], answers = {};
  for (const it of list) {
    if (!it || typeof it !== 'object') continue;
    let v = shownValue(readOne(json, it.read)); if (v === undefined) continue;
    if (it.type === 'number' && typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
    if (it.answer) { if (typeof v === 'number' || typeof v === 'string') answers[it.answer] = v; continue; }
    items.push({ key: it.key, label: it.label, value: v, ...(it.unit ? { unit: it.unit } : {}), ...(it.hint ? { hint: it.hint } : {}) });
  }
  return { items, answers };
}
// The same for a model: the settings file the readiness check chose for it, or null when it has none.
function settingsFor(m, exe, model, opts = {}) {
  const spec = specOf(m); if (!spec || !spec.settings) return null;
  const r = readiness(m, exe, model, opts);
  if (r.state !== 'ready') return null;
  const c = readConfigs(m, exe).find(x => x.file === r.config);
  if (!c || !c.json) return null;
  return { file: r.config, name: nameOf(r.config), ...settingsOf(spec, c.json) };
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
// - unlinked: what was written names no library model (bind: the caller may record the link, product decision 2, when
//   exactly one file was written, the model is in the library, and the file names no other family's model file)
// - unreadable: it wrote settings files, and none can be read (stopped while writing one)
// - nothing: no settings file was written or changed
function verify(m, exe, { snap, since, model, models = [], roots = [] } = {}) {
  const spec = specOf(m); if (!spec) return { state: 'unknown' };
  const written = changed(m, exe, snap, since).sort((a, b) => b.mtime - a.mtime);
  const lost = homeMissing(m, exe); if (lost) return { state: 'no-engine-dir', ...lost };
  const log = spec.setupLog ? at(spec.setupLog, exe, m) : null;
  const base = { looked: looked(spec, exe, m), since: since || null, written: written.map(c => c.file), log };
  if (!written.length) return { ...base, state: 'nothing' };
  // every file it wrote is unreadable: a window closed while the engine was writing it (Maya writes it in place)
  if (written.every(c => !c.json)) return { ...base, state: 'unreadable', config: written[0].file, error: written[0].error };
  const crowded = crowdedOf(models, roots);
  const files = written.map(c => { const l = c.json ? linkOf(spec, c, models, crowded, m) : null; return { file: c.file, names: namesOf(spec, c), for: l ? l.model : null, error: c.error || null }; });
  if (model) {
    const me = asModel(model, m); const variants = model.file ? pathsOf(model) : [];
    const mine = written.find(c => variants.some(v => match(spec, [c], { ...me, file: v }, crowded).length));
    if (mine) return { ...base, state: 'set-up', config: mine.file, model, files };
    const other = files.find(f => f.for && f.for.id !== model.id);
    if (other) return { ...base, state: 'other-model', config: other.file, model, other: other.for, files };
    const inLibrary = models.some(x => x && x.id === model.id);
    const bind = files.length === 1 && inLibrary && bindable(m, written[0], model);
    return { ...base, state: 'unlinked', config: files[0].file, model, files, bind };
  }
  const linked = files.find(f => f.for);
  if (linked) return { ...base, state: 'set-up', config: linked.file, model: linked.for, files };
  return { ...base, state: 'unlinked', config: files[0].file, model: null, files, bind: false };
}

// ---- in plain words ----
const pad = n => String(n).padStart(2, '0');
const day = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const minute = t => { const d = new Date(t); return `${day(t)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const base = f => nameOf(f || '');
const where = l => (l && l.length ? l.map(x => `${x.name} in ${x.dir}`).join(' or ') : 'its settings files');
// one settings file found for a needs-setup answer, in words
function foundWords(f) {
  if (f.error) return `${base(f.file)} (${f.error.replace(/\.$/, '')})`;
  if (f.for) return `${base(f.file)}, for another model: ${f.for.file}`;
  if (f.mine) return `${base(f.file)}, which names ${f.mine}, in this model's folder, but that folder also holds other models (or is a model folder of your library itself), so RoundHouse cannot tell the file is for this model`;
  if (f.names.length) return `${base(f.file)}, which names ${f.names[0].path}, no model in your library`;
  return `${base(f.file)}, which names no model RoundHouse can read`;
}
// The sentence for a readiness or verify result. Only "never set up" (needs-setup), "the recorded file is gone" and "the
// file it wrote cannot be read" may suggest setting the model up again: for every other answer a new setup would not change anything.
function describe(r, m, model) {
  const spec = specOf(m) || {}; const who = m ? m.name : 'The engine'; const what = model ? model.name : 'this model';
  switch (r && r.state) {
    case 'ready':
      return r.via === 'record'
        ? `Starting with ${r.config}: ${who}'s setup wrote it for this model on ${day(r.recordedAt)}.`
        : `Starting with ${r.config}.`;
    case 'needs-setup': {
      const found = r.found || [];
      const tail = !found.length ? 'found none yet.' : `found ${found.length}, none of them for this model: ${found.map(foundWords).join('; ')}.`;
      return `${who} needs a one-time setup for this model before it can start it. RoundHouse looked for ${who}'s settings files (${where(r.looked)}) and ${tail}`
        + `${spec.how ? ` Set up this model does it for you; by hand it is ${spec.how}.` : ' Set up this model does it for you.'}`;
    }
    case 'no-engine-dir':
      return `${who}'s own folder was not found from ${r.exeDir}: RoundHouse looks there and in the folders above it for the one that holds ${(r.marks || []).join(' and ')}, and none does. Choose ${who}'s program inside its own folder on the Engines page.`;
    case 'no-file':
      return `${who} starts a model from the settings file its own setup wrote for that model's file, and ${what} has no file RoundHouse can look for. Start it with another engine.`;
    case 'gone':
      return `${who}'s settings file for this model (${base(r.config)}, written by its setup on ${day(r.recordedAt)}) is not there any more, so ${who} cannot start it. Set up this model writes it again.`;
    case 'set-up':
      return `${r.model ? r.model.name : what} is set up for ${who} and starts with ${base(r.config)}.`;
    case 'already':
      return `${what} was already set up for ${who}: its window wrote nothing new, and ${what} starts with ${base(r.config)}.`;
    case 'other-model': {
      const f = (r.files || []).find(x => x.file === r.config) || { names: [] };
      return `${who}'s setup finished, but the settings file it wrote, ${base(r.config)}, is for ${r.other ? r.other.file : f.names.length ? f.names[0].path : 'another model'}, not for ${what}. Was a different model chosen in ${who}'s window? That model is now set up; ${what} is not yet.`;
    }
    case 'unlinked': {
      const names = (r.files || []).flatMap(f => f.names).map(x => `${x.path} (${x.where})`);
      return `${who}'s setup finished and wrote ${(r.files || []).map(f => base(f.file)).join(', ')}, but RoundHouse cannot tell which of your models it is for. `
        + `${names.length ? `The file names: ${names.join(', ')}. None of these is a model in your library.` : 'It names no model file or folder RoundHouse can read.'} `
        + `If that model is in a folder RoundHouse does not look in, add the folder in Settings. Otherwise this is a fault in RoundHouse's ${who} plug-in, not in your setup, and setting it up again will not help.`;
    }
    case 'unreadable':
      return `${who}'s setup wrote ${base(r.config)}, but RoundHouse cannot read it (${String(r.error || 'it is not a set of settings').replace(/\.$/, '')}). Its window may have closed while it was writing the file: set it up again to write it whole.`;
    case 'nothing':
      return `${who}'s window closed without writing a settings file (no ${where(r.looked)} changed after ${r.since ? minute(r.since) : 'it opened'}). If its setup stopped with an error, the window said why${r.log ? `; ${who} keeps its own log in ${base(r.log)}` : ''}. Nothing was changed.`;
    default: return '';
  }
}

module.exports = { settingsOf, settingsFor, isRead, specOf, readConfigs, namesOf, match, score, crowdedOf, linkOf, readiness, describe, snapshot, changed, verify, bind, bindable, prune, recordFor, records, looked, styleOf, homeMissing, realOf, warningsFor, plain, SETUPS, MAX_FILE, MAX_FILES };
