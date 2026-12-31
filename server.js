// RoundHouse: one place to start any local model on any engine. Run with: node server.js
// Listens on this computer only. No dependencies beyond Node itself.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { Readable } = require('stream');
const crypto = require('crypto');
// before anything reads the data folder: copy an older one from beside the app, and keep it to this user (lib/migrate.js)
const MOVE = require('./lib/migrate').run(require('./lib/platform'));
const engines = require('./lib/engines');
const library = require('./lib/models');
const runner = require('./lib/runner');
const { maskArgs, maskText, maskValues } = require('./lib/secrets');
const services = require('./lib/services');
const platform = require('./lib/platform');
const accounts = require('./lib/accounts');
const typical = require('./lib/typical');
const ranges = require('./lib/ranges');
const usual = require('./lib/usual');
const answers = require('./lib/answers');
const mediaKinds = require('./public/features/media-kinds.js');
const remove = require('./lib/remove');
const hub = require('./lib/hub');
const hardware = require('./lib/hardware');
const mac = require('./lib/mac');
const pyenv = require('./lib/pyenv');
const installcheck = require('./lib/installcheck');
const proof = require('./lib/proof');
const adapters = require('./lib/adapters');                 // engines whose own interface is not OpenAI's (spec section 36)
const modelsetup = require('./lib/modelsetup');
const roles = require('./lib/roles');
const startsettings = require('./lib/startsettings');
const optiongroups = require('./lib/optiongroups');
const oneclick = require('./lib/oneclick');
setInterval(() => { try { proof.observe(runner.list()); } catch { /* next time */ } }, 10000).unref();
hardware.get().catch(() => {});                         // read the graphics cards once at start, in the background

const ports = require('./lib/port');
let PORT = ports.now();                                  // changed by movePort, below
const HOST = '127.0.0.1';
// Per system (lib/platform.js): Windows %LOCALAPPDATA%\RoundHouse, Linux ~/.local/share/roundhouse. ROUNDHOUSE_DATA
// moves it, so a test copy keeps its own state. Settings hold paths, so the two systems never share them.
const DATA = engines.DATA;
const guard = require('./lib/guard');
const videosLib = require('./lib/videos');
const envpolicy = require('./lib/envpolicy');
const { VERSION } = require('./lib/version');
const PUBLIC = path.join(__dirname, 'public');
const CONFIG = path.join(DATA, 'config.json');
fs.mkdirSync(DATA, { recursive: true });
const loginPath = platform.adoptLoginPath();               // Linux from a desktop entry: the PATH a terminal would have
if (loginPath.length) console.log(`Added to the PATH from the login shell: ${loginPath.join(':')}`);

// ---- settings: model folders, engine paths, remembered launch settings ----
let config = { roots: null, engines: {}, launches: {}, defaults: {}, chat: {} };
try { config = { ...config, ...JSON.parse(fs.readFileSync(CONFIG, 'utf8').replace(/^\uFEFF/, '')) }; }   // a byte-order mark (left by some editors) is not an error
catch (e) { if (fs.existsSync(CONFIG)) { const keep = `${CONFIG}.unreadable-${Date.now()}`; try { fs.copyFileSync(CONFIG, keep); console.error(`data/config.json could not be read (${e.message}); a copy was kept at ${keep}`); } catch { /* nothing to keep */ } } }
// a model's load settings (spec section 28): an object of objects, whatever an older or hand-edited file holds
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
if (!plain(config.loads)) delete config.loads;
else for (const [k, v] of Object.entries(config.loads)) if (!plain(v)) delete config.loads[k];
// extra variable names the user lets engines see (Settings: config.engineEnv.allow, for example HTTPS_PROXY)
const applyEnvAllow = () => envpolicy.setUserAllow(config.engineEnv && config.engineEnv.allow);
applyEnvAllow();
const saveConfig = () => {
  applyEnvAllow(); fs.writeFileSync(CONFIG + '.tmp', JSON.stringify(config, null, 2));
  // Windows refuses to replace a file while another program reads it (a backup, a virus scanner): tried again for a moment
  for (let i = 0; ; i++) {
    try { return fs.renameSync(CONFIG + '.tmp', CONFIG); }
    catch (e) { if (i >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); }
  }
};
// The first time on Linux, the model folders Windows uses are offered too, where the same drive is mounted here.
// Only folders that exist are taken, as Linux paths; Windows' own settings file is read, never written.
function windowsRootsHere() {
  if (platform.WIN) return [];
  const winConfig = path.join(platform.ROOT, 'data', 'config.json');
  if (path.resolve(winConfig) === path.resolve(CONFIG)) return [];
  let roots = []; try { roots = JSON.parse(fs.readFileSync(winConfig, 'utf8')).roots || []; } catch { return []; }
  return roots.map(r => platform.fromWindowsPath(r)).filter(Boolean);
}
if (!config.roots) {
  config.roots = library.discoverRoots();
  for (const r of windowsRootsHere()) if (!config.roots.some(x => platform.samePath(x, r))) config.roots.push(r);
  config.firstRun = true; saveConfig();
}

// ---- library ----
let lib = { models: [], problems: [], missing: [], scannedAt: 0 };
let baseLib = lib;                                          // the files on disk; lib adds what service engines hold
let ggufCache = {}; try { ggufCache = JSON.parse(fs.readFileSync(path.join(DATA, 'gguf-cache.json'), 'utf8')); } catch { /* none yet */ }
function rescan() {
  const manifests = engines.load();
  const fresh = {};
  const proxy = new Proxy(fresh, { get: (t, k) => t[k] ?? (ggufCache[k] && (t[k] = ggufCache[k])), set: (t, k, v) => { t[k] = v; return true; } });
  const folderFormats = manifests.flatMap(m => (Array.isArray(m.folders) ? m.folders : []))
    .filter(f => f && typeof f.format === 'string' && Array.isArray(f.has) && f.has.length)
    .map(f => ({ format: f.format.toLowerCase(), has: f.has.map(n => String(n).toLowerCase()) }));
  const folderNames = new Set(folderFormats.map(f => f.format));   // a folder format is never also a file extension to look for
  baseLib = library.scan(config.roots, manifests.filter(m => m.kind !== 'service').flatMap(m => m.formats || []).filter(x => !folderNames.has(x)), proxy, folderFormats);
  ggufCache = fresh; fs.writeFileSync(path.join(DATA, 'gguf-cache.json'), JSON.stringify(fresh));
  for (const m of manifests) { const d = m.driver && !m.broken ? services.driverOf(m) : null; if (d && d.forgetDisk) d.forgetDisk(); }
  mergeServices();
  refreshServices(true);
  // links a model's setup recorded (data/setups.json) whose file is gone or whose model has left the library
  try { modelsetup.prune(baseLib.models); } catch (e) { console.error('Could not tidy data/setups.json:', e.message); }
  return lib;
}

// ---- service engines (Ollama, LM Studio…): their address and the models they hold, merged into the library ----
// A service model that is a library file already (an Ollama blob, a GGUF in LM Studio's folder) becomes a second way to
// run that one item (model.services[engine] = { id, listed }); a model only the service has becomes its own item.
const svc = {};                                             // engine id -> { at, url, up, models, error }
let svcBusy = null, svcStamp = '';
hub.whenDone(() => { try { rescan(); refreshServices(true); } catch (e) { console.error('Rescan after a download failed:', e.message); } });
function refreshServices(force = false) {
  if (svcBusy) return svcBusy;
  const due = engines.load().filter(m => (m.kind === 'service' || m.driver) && !m.broken && (force || !svc[m.id] || Date.now() - svc[m.id].at > 30000));
  if (!due.length) return Promise.resolve();
  svcBusy = Promise.all(due.map(async m => {
    const exe = engines.resolveExe(m, config.engines[m.id]);
    const st = { at: Date.now(), url: null, up: false, models: null, error: null };
    // a copy RoundHouse starts itself ("driver" on a process plug-in, spec section 35): its models are files on disk
    if (exe && m.driver) { try { st.models = services.driverOf(m).onDisk(config.roots); } catch (e) { st.error = e.message; } }
    else if (exe) {
      try {
        const a = await services.address(m, exe, config.engines[m.id], force); st.url = a.url; st.up = a.up; st.tried = a.tried || [];
        const d = services.driverOf(m); if (a.up && d && d.version) st.version = await d.version(a.url).catch(() => null);
        if (a.up && d && d.learn) await d.learn(a.url);
        if (a.up && (m.service.models || services.driverOf(m))) st.models = await services.list(m, exe, a.url, 'models');
      } catch (e) { st.error = e.message; }
    }
    svc[m.id] = st;
  })).then(() => {
    const stamp = JSON.stringify(Object.entries(svc).map(([k, v]) => [k, v.up, v.models && v.models.map(e => (e.cannot ? `${e.id}|${e.cannot}` : e.id))]));
    if (stamp !== svcStamp) { svcStamp = stamp; mergeServices(true); }
  }).catch(e => console.error('Service check failed:', e.message)).finally(() => { svcBusy = null; });
  return svcBusy;
}
const slash = p => platform.pathKey(String(p || '').replace(/\\/g, '/'));   // no case folding on Linux
function mergeServices(changed = false) {
  const models = baseLib.models.map(x => ({ ...x }));
  const files = models.map(x => [x, [x.file, ...(x.alsoAt || [])].map(slash)]);
  const byReal = new Map(models.map(x => [slash(x.real || x.file), x]));
  // a copy RoundHouse starts itself comes first: it knows its files by their full path, so a service's own list finds them
  for (const m of engines.load().filter(e => (e.kind === 'service' || e.driver) && !e.broken).sort((a, b) => !!b.driver - !!a.driver)) {
    const S = m.service || {}; const entries = svc[m.id] && svc[m.id].models;
    // "cannot": the service holds it but RoundHouse cannot start it, and why; "note": how it runs it (spec section 30)
    const extra = e => ({ ...(e && e.cannot ? { cannot: String(e.cannot) } : {}), ...(e && e.note ? { note: String(e.note) } : {}), ...(e && e.pictures && typeof e.pictures === 'object' ? { pictures: e.pictures } : {}) });
    const claim = (x, id, listed, e) => { x.services = { ...(x.services || {}), [m.id]: { id, listed, ...extra(e) } }; };
    const known = new Set();
    if (S.library && S.library.source) {
      const key = S.library.id || 'tag';
      for (const x of models) if (x.source === S.library.source && x[key]) { claim(x, x[key], entries ? entries.some(e => e.id === x[key]) : null); known.add(x[key]); }
    }
    for (const e of entries || []) {
      if (known.has(e.id)) continue;
      let x = null;
      if (e.path && path.isAbsolute(e.path)) { try { x = byReal.get(slash(fs.realpathSync(e.path))); } catch { /* not on disk */ } }
      else if (e.path) {
        const p = slash(e.path);
        x = (files.find(([, ps]) => ps.some(q => q === p || q.endsWith(`/${p}`))) || [])[0] || null;
        if (!x) {                                           // a part inside a library item, such as one folder of an image pipeline
          const segs = p.split('/'); let inside = false;
          for (let k = segs.length - 1; k >= 1 && !inside; k--) { const pre = `/${segs.slice(0, k).join('/')}`; inside = files.some(([, ps]) => ps.some(q => q.endsWith(pre))); }
          if (inside) continue;
        }
      }
      if (x) { claim(x, e.id, true, e); continue; }
      if (e.onDisk) {                                       // a model file only ComfyUI knows what to do with (spec section 35)
        const y = { id: library.idOf(`${m.id}:${e.id}`), name: e.name, file: e.path, real: e.path, alsoAt: [], format: m.formats[0] || m.id, category: 'media', size: e.size || 0, root: null, quant: null, repo: null,
          source: 'a ComfyUI models folder', keptIn: path.dirname(e.path), meta: /^video/i.test(e.category) ? { task: 'text-to-video' } : {}, parts: 1, service: { engine: m.id } };
        claim(y, e.id, true, e); models.push(y); files.push([y, [slash(y.file)]]); try { byReal.set(slash(fs.realpathSync(y.file)), y); } catch { /* gone since */ }
        continue;
      }
      models.push({ id: library.idOf(`${m.id}:${e.id}`), name: String(e.name || e.id), file: '', real: '', alsoAt: [], format: S.format || m.formats[0] || m.id,
        category: /embed/i.test(e.category) ? 'embedding' : /^(media|picture|image|video)/i.test(e.category) ? 'media' : 'chat', size: e.size || 0, root: null, quant: null, repo: e.id, source: m.name, meta: /^video/i.test(e.category) ? { task: 'text-to-video' } : {}, parts: 1,
        service: { engine: m.id }, services: { [m.id]: { id: e.id, listed: true, ...extra(e) } } });
    }
  }
  // the one model an installed engine brings and downloads itself ("ownModel", spec section 36): no file of the library
  for (const m of engines.load().filter(e => e.ownModel && !e.broken && engines.resolveExe(e, config.engines[e.id]))) {
    models.push({ id: library.idOf(`own:${m.id}`), name: m.ownModel.name, file: '', real: '', alsoAt: [], format: m.formats[0], category: (m.tasks || []).includes('any-to-any') ? 'chat' : 'media', size: 0, root: null, quant: null, repo: m.ownModel.repo || null, source: m.name,
      meta: { task: (m.tasks || [])[0] || null }, parts: 1, own: { engine: m.id, note: m.ownModel.note }, kinds: KINDS.engineKinds(m) });
  }
  models.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  lib = { ...baseLib, models, scannedAt: changed ? Date.now() : baseLib.scannedAt };
}
// What each model can do (spec section 44). A GGUF chat model sees or hears through a picture reader file of its own, found by
// the vision feature: { sees, hears } for each model that surely has one, worked out once for each list of models.
const KINDS = require('./public/features/kinds.js');
const readerLists = new WeakMap();
function readersOf(models) {
  if (readerLists.has(models)) return readerLists.get(models);
  const out = new Map(), vision = features.find(f => f.name === 'vision'); if (!vision) return out;
  if (models === lib.models) {
    const byId = new Map(models.map(m => [m.id, m]));
    for (const m of models) { const r = vision.match(m).pick; if (!r || !r.sure) continue; const meta = (byId.get(r.id) || {}).meta || {}; out.set(m.id, { sees: meta.sees !== false, hears: meta.hears === true, speaks: meta.speaks === true }); }
    readerLists.set(models, out);
  }
  return out;
}
// Which engines can run each model, worked out per request so new plug-in files count at once. setup: the engines that
// run it but need their one-time setup for it first (spec section 23), { engineId: 'needed' }. Each such engine's
// settings files are read once per request (parsed only when they changed), not once per model.
function withRuns(l) {
  const readers = readersOf(l.models);
  const ms = engines.load().filter(m => !m.broken);
  const perModel = ms.filter(m => modelsetup.specOf(m)).map(m => { const exe = engines.resolveExe(m, config.engines[m.id]); return exe ? { m, exe, configs: modelsetup.readConfigs(m, exe) } : null; }).filter(Boolean);
  const records = perModel.length ? modelsetup.records() : {};
  const importers = ms.filter(m => m.imports && m.kind !== 'service');
  return { ...l, models: l.models.map(x => {
    const runs = ms.filter(m => engines.runsOn(m, x)).map(m => m.id); const setup = {};
    // a vision projector or an image model is never started by itself, so no setup is asked of it
    // an engine that runs this file only through the folder its own import makes from it (spec section 32)
    if (x.category !== 'projector' && x.category !== 'media') for (const m of importers) { if (runs.includes(m.id)) { const i = engines.importOf(m, x); if (i && !i.ready) setup[m.id] = 'needed'; } }
    if (x.category !== 'projector' && x.category !== 'media') for (const s of perModel) {
      if (!runs.includes(s.m.id)) continue;
      const r = modelsetup.readiness(s.m, s.exe, x, { models: l.models, roots: config.roots, configs: s.configs, records, quick: true });
      if (r.state === 'needs-setup' || r.state === 'gone') setup[s.m.id] = 'needed';
    }
    // the services that hold it but cannot start it, and why (spec section 30)
    const cannot = Object.fromEntries(Object.entries(x.services || {}).filter(([id, v]) => v && v.cannot && ms.some(m => m.id === id)).map(([id, v]) => [id, v.cannot]));
    return { ...x, kinds: x.kinds || KINDS.modelKinds(x, readers.get(x.id)), runs, setup, ...(Object.keys(cannot).length ? { cannot } : {}) };
  }) };
}
// Before a start on an engine that sets up each model once (spec section 23): null for every other engine; else the
// file to start with and the line the log says about it, or, when there is none, the reason in plain words and what the
// window needs to offer "Set up this model".
// Also for a plug-in with "engineDir" only (spec section 24): its command names {engine_dir}, so a start without that
// folder is refused here rather than spawned with the placeholder in it.
// Spec section 32: an engine that runs a file only through the folder its import made from it starts with that folder
// ({ ready, model: the folder as the model to start }), or, before the import, answers like a model not set up.
function setupFor(m, exe, model) {
  const imp = m.kind !== 'service' && engines.importOf(m, model);
  if (imp) {
    if (imp.ready) return { ready: true, model: { ...model, file: imp.folder, isDir: true, format: m.formats.find(x => !m.imports.formats.includes(x)) || model.format, parts: 1 }, note: `Starting with ${imp.folder}, the folder ${m.name}'s import made from ${path.basename(model.file)}.` };
    const r = (m.install && m.install.auto && Array.isArray(m.install.auto.models)) ? m.install.auto.models : [];
    const can = r.some(st => JSON.stringify(st).includes('{model}'));
    return { ready: false, message: `${m.name} runs ${model.name} once it is imported: its own import writes a folder beside the file (${imp.folder}) that ${m.name} starts with.${can ? ' Set up this model does it.' : m.imports.how ? ` Do it once by hand: ${m.imports.how}.` : ''}`, setup: can ? { engine: m.id, model: model.id } : null };
  }
  const lost = modelsetup.homeMissing(m, exe);
  if (lost && !modelsetup.specOf(m)) return { ready: false, message: modelsetup.describe({ state: 'no-engine-dir', ...lost }, m, model), setup: null };
  const r = modelsetup.readiness(m, exe, model, { models: lib.models, roots: config.roots });
  if (r.state === 'unknown') return null;
  const message = modelsetup.describe(r, m, model);
  // (the engine's own folder not found, or no file: setting the model up would not help, so there is nothing to offer)
  return r.state === 'ready' ? { ready: true, config: r.config, note: message, others: r.others || [], warnings: r.warnings || [] }
    : { ready: false, message, setup: r.state === 'needs-setup' || r.state === 'gone' ? { engine: m.id, model: model.id } : null };
}

// Why a start nobody chose the engine for (a model asked for by name) must not use this engine for this model, or
// null: an engine RoundHouse has not run yet (spec section 25), or one that needs its one-time setup for it first.
function autoHold(m, exe, model) {
  if (exe && installcheck.blocked(m, exe)) return `${m.name} is installed, but not complete`;
  if (engines.unverified(m, proof.of(m.id).proven)) return `${m.name} has not been run by RoundHouse yet`;
  { const i = m.kind !== 'service' && engines.importOf(m, model); if (i && !i.ready) return `${m.name} needs this model imported once first`; }
  if (m.kind === 'service' || !modelsetup.specOf(m) || !exe || !model) return null;
  const r = modelsetup.readiness(m, exe, model, { models: lib.models, roots: config.roots, quick: true });
  return r.state === 'needs-setup' || r.state === 'gone' ? `${m.name} needs a one-time setup for this model first` : r.state === 'no-engine-dir' ? `${m.name}'s own folder was not found`
    : r.state === 'no-file' ? `${m.name} cannot start a model without a file` : null;
}

// ---- how a model loads (spec section 28) ----
// What each role is on this engine, from its option list with the featured floor.
// What the highest and lowest values of an engine's settings can depend on (spec section 41): its plug-in, the model
// chosen (its context length and layers, read from its file) and this computer.
function rangesFor(m, model, context) {
  const est = model && features.find(f => f.name === 'estimate' && f.shape); let shape = null; try { shape = est ? est.shape(model) : null; } catch { /* its file could not be read: nothing is known */ }
  return { ranges: (m && m.ranges) || null, featured: (m && m.featured) || [], machine: ranges.machineOf(hardware.now()), context: Number(context) || null,
    model: model ? { context: (model.meta && model.meta.ctx) || (shape && shape.ctxTrain) || null, layers: (shape && shape.layers) || null } : {},
    usual: { usual: (m && m.usual) || null, model: model || null, sampling: (shape && shape.sampling) || null, name: (m && m.name) || null } };
}
// An engine's settings with what each can be set to (section 41) and what each is when nobody sets it (section 42).
const annotated = (options, at) => usual.annotate(ranges.annotate(options, at), at.usual);
const rolesOf = (m, options) => roles.resolve(m, engines.withFeatured(m, options || []));
// A model's load settings: its own (config.loads), else what its remembered starts on any engine hold (shown as the
// starting values, written only when the user starts or saves). from: 'model', 'earlier' or null.
async function loadsOf(model) {
  const own = config.loads && config.loads[model.id];
  if (plain(own)) return { loads: { ...own }, from: 'model' };
  const starts = [];
  for (const [k, v] of Object.entries(config.launches || {})) {
    const i = k.lastIndexOf('::'); if (i < 0 || k.slice(i + 2) !== model.id || !v || !v.values) continue;
    const m = manifestOf(k.slice(0, i)); if (!m) continue;
    const exe = engines.resolveExe(m, config.engines[m.id]);
    const o = exe ? engines.optionsNow(m, exe) : null;
    starts.push({ resolved: rolesOf(m, (o && o.options) || []), values: v.values, at: v.at });
  }
  const loads = roles.derive(starts);
  return { loads, from: Object.keys(loads).length ? 'earlier' : null };
}
// What was asked of the engine for how the model loads, to compare with what it reports: from the start values, or
// for a setting held in the engine's own settings file, from that file.
function askedOf(m, exe, model, resolved, values, extra = '') {
  const a = {};
  const fromSettings = ['context', 'parallel'].some(id => resolved[id] && resolved[id].state === 'setting');
  const s = fromSettings && exe && m.kind !== 'service' ? (() => { try { return modelsetup.settingsFor(m, exe, model, { models: lib.models, roots: config.roots }); } catch { return null; } })() : null;
  for (const id of ['context', 'parallel']) {
    const e = resolved[id]; if (!e) continue;
    if (e.state === 'option') { const x = roles.extraValue(e, extra); const v = x !== undefined ? x : roles.numberIn(e, values || {}); if (typeof v === 'number') a[id] = v; }
    else if (e.state === 'setting' && s) { const it = s.items.find(x => x.key === e.key); if (it && typeof it.value === 'number') a[id] = it.value; }
  }
  return a;
}
// After a start or a save: the model's load settings take this engine's values for the shared roles it offers.
// cleared: the roles whose shown value the user emptied (roles.merge); only those are taken out. extra: the start's extra
// arguments, whose own value for a role's flag is the one the engine got, so it is the one kept (roles.withExtra).
async function keepLoads(m, model, options, values, cleared, extra = '') {
  const resolved = rolesOf(m, options);
  const cur = await loadsOf(model);
  const w = roles.withExtra(resolved, values || {}, extra, Array.isArray(cleared) ? cleared.filter(x => roles.SHARED.includes(x)) : []);
  const next = roles.merge(resolved, cur.loads, w.values, w.cleared);
  if (!plain(config.loads)) config.loads = {};
  // kept even when empty: a model whose settings the user emptied does not go back to the ones found in old starts
  config.loads[model.id] = next;
}
// With a ready-made preset chosen, only what was set by hand is the model's own for every engine: the preset's numbers are
// for this engine, and worked out again at each start.
function loadsBody(pc, body) {
  if (!pc || !pc.id) return body;
  return { ...body, values: startsettings.apart(body.values, pc.shown).own, ...(Array.isArray(body.cleared) && !pc.inherited ? { cleared: [] } : {}) };
}
// The same after a start from the sheet, which has already started: a failure here never fails the start.
// Only a start from the start sheet writes them: it says which rows the user emptied (body.cleared, even when none).
// Run history's "Start again" repeats an old run as it was, and an older page does not say: neither changes them.
async function keepLoadsAfterStart(m, model, options, body) {
  if (!Array.isArray(body.cleared)) return;
  try { await keepLoads(m, model, options, body.values, body.cleared, typeof body.extra === 'string' ? body.extra : ''); } catch (e) { console.error(`Could not keep the load settings of ${model.name}: ${e.message}`); }
}

// ---- start settings: which value wins (lib/startsettings.js, spec section 26) ----
// An engine's settings as read now, with the featured floor; without its program, what the plug-in itself lists.
async function readingOf(m, exe, force = false) {
  if (!exe) return { options: engines.pluginOptions(m), notInstalled: true, error: 'The program was not found.' };
  const o = await engines.options(m, exe, force);
  return { ...o, options: engines.withFeatured(m, o.options || []) };
}
// What the ready-made preset chosen for this engine or model gives now (lib/features/startpresets.js, spec section 40), or null.
const presetNow = async (m, model, o, opts) => (ctx.startPresets ? ctx.startPresets.current(m, model, o, opts) : null);
// The settings a model starts with on an engine when nobody chooses any: what every way of starting uses.
async function settingsFor(engineId, modelId) {
  const m = manifestOf(engineId); const exe = m && engines.resolveExe(m, config.engines[m.id]);
  if (!m) return { values: {}, extra: '', from: 'none', fromLoads: [], gone: {} };
  const o = await readingOf(m, exe);
  const preset = await presetNow(m, lib.models.find(x => x.id === modelId), o);
  return startsettings.settle({ config, engine: m.id, model: modelId, resolved: rolesOf(m, o.options), loads: config.loads && config.loads[modelId], o, preset });
}
// Remember what a model was started with on an engine (after its shared load settings, so a shared value is not kept twice).
function remember(m, model, o, values, extra, { at = Date.now(), dropped = [], choice = null } = {}) {
  const rd = { ...o, options: engines.withFeatured(m, o.options || []) };
  startsettings.keep({ config, engine: m.id, model: model.id, values: plain(values) ? values : {}, extra, resolved: rolesOf(m, rd.options), at, o: rd, dropped, choice });
}
// The command a startup setting gives, for the engine's own sheet, where no model is chosen: "<your model>" stands for it.
async function engineCommand(m, exe, values, extra, options) {
  const model = { id: 'model', name: 'your-model', file: '<your model>', format: (m.formats || [])[0] || '', parts: 1, meta: {} };
  if (m.kind === 'service') { const command = m.service && m.service.load ? await runner.serviceCommand(m, exe || m.name, null, model, '<your model>', values, options) : null; return command && { command }; }
  const b = runner.buildArgs(m, exe || m.name, model, '{port}', '<name>', values, extra, options, 'preview', null);
  return { command: [b.program, ...b.args], vars: b.chosen };
}

// Spec section 28.1, for the start sheet of a service engine: how a person changes the service's own settings (the line
// for this computer's system, with {name} for the setting), the other service-wide settings the plug-in lists, the value
// of each service-wide row where the service shows it without changing anything, and whether the service already has
// this model loaded for another app (then RoundHouse sends nothing, and the rows show what the service reports).
// Each question to the service is a GET or the plug-in's own "loaded" listing, and gets 4 seconds at most.
const within = (p, ms = 4000) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error('no answer in time')), ms); })]).finally(() => clearTimeout(t)); };
async function serviceLoadView(m, exe, model, resolved) {
  const W = m.service.wide && typeof m.service.wide === 'object' ? m.service.wide : {};
  const how = typeof W.how === 'string' ? W.how : W.how ? (W.how[platform.OS] || (platform.OS === 'mac' ? W.how.linux : null) || Object.values(W.how)[0]) : null;
  const out = { how: how || null, perModel: W.perModel === true, settings: Array.isArray(W.settings) ? W.settings : [], current: {}, attached: null, up: false };
  const sid = model && model.services && model.services[m.id] && model.services[m.id].id;
  if (!exe) return out;
  const a = await within(services.address(m, exe, config.engines[m.id] || {})).catch(() => null);
  if (!a || !a.up) return out;
  out.up = true;
  for (const [id, e] of Object.entries(resolved)) {
    if (e.state !== 'service' || !e.read || !sid) continue;
    const [, p] = e.read.http.split(/\s+/);
    const r = await within(services.request(a.url, 'GET', engines.fill(p, { service_model: encodeURIComponent(sid) }), null, 4000)).catch(() => null);
    const v = r && r.status === 200 ? services.get(r.json, e.read.value) : undefined;
    if (typeof v === 'number' || (typeof v === 'string' && v.trim())) out.current[id] = v;
  }
  if (sid && m.service.loaded) {
    const now = await within(services.list(m, exe, a.url, 'loaded')).catch(() => null);
    const theirs = now && now.find(e => e.model === sid && !runner.list().some(i => i.kind === 'service' && i.engine === m.id && i.serviceModel === e.id && (i.status === 'starting' || i.status === 'ready')));
    if (theirs) {
      const rb = m.service.readback || {}; const reported = {};
      for (const [k, d] of Object.entries(rb)) { if (k === 'from' || k === 'memory') continue; const v = services.get(theirs.entry, d); if (typeof v === 'number' && v > 0) reported[k] = v; }
      if (rb.memory) { const g = services.get(theirs.entry, rb.memory.gpu), t = services.get(theirs.entry, rb.memory.total); if (typeof g === 'number' && typeof t === 'number' && t > 0) reported.memory = { gpu: Math.min(g, t), total: t }; }
      out.attached = { id: theirs.id, reported };
    }
  }
  return out;
}

// ---- engines ----
// The program, and whether the engine counts as installed: the program resolves and its "detect" command passes.
// A detect that is still running after a moment is reported as checking; the page asks again.
// Then the program itself has to run (spec section 38, lib/installcheck.js). One that cannot is "incomplete": it is
// there, but not found as an engine to use, so nothing picks or starts it. While that first check still runs the engine
// is not called broken ("verifying"), and a start waits for the answer.
async function installed(m, wait = 400) {
  const exe = m.broken ? null : engines.resolveExe(m, config.engines[m.id]);
  if (!exe) return { exe: null, found: false };
  const lack = engines.missing(m, exe);                     // "requires": something it needs beside the program is not there
  if (lack) { const dir = pyenv.venvRootOf(lack.path); const can = !!(dir && pyenv.canSetUp(dir)); return { exe, found: false, detectFailed: true, problem: lack.why, repair: can ? 'python' : null, incomplete: can }; }
  if (!m.detect) return complete(m, exe, wait);
  // a re-check runs in the background while the last answer is shown; only an engine never checked before waits
  const known = engines.detectNow(m, exe); const fresh = engines.detect(m, exe);
  const d = known && wait < 5000 ? known : await Promise.race([fresh, new Promise(r => setTimeout(() => r(known), wait))]);
  if (d === undefined) return { exe, found: false, checking: true };
  if (d.ok) return complete(m, exe, wait);
  const gone = installcheck.fromDetect(m, exe, d); const v = gone && installcheck.verdict(m, exe, gone);
  if (v && v.block) return { exe, found: false, detectFailed: true, incomplete: true, problem: v.problem, repair: 'steps' };
  return { exe, found: false, detectFailed: true, problem: engines.detectProblem(m, d, exe) };
}
async function complete(m, exe, wait) {
  const known = installcheck.now(m, exe); const fresh = installcheck.check(m, exe);
  const r = known && wait < 5000 ? known : await Promise.race([fresh, new Promise(res => setTimeout(() => res(known), wait))]);
  if (!r) return { exe, found: true, verifying: true };
  const v = installcheck.verdict(m, exe, r);
  if (v.block) return { exe, found: false, detectFailed: true, incomplete: !v.absent, problem: v.problem, repair: v.absent ? null : 'steps' };
  return { exe, found: true, ...(v.warning ? { warning: v.warning } : {}), ...(v.repair ? { repair: 'steps' } : {}) };
}
// Spec section 26: what is known about an engine's start settings, as a state, a count and, unless all is well, why.
function settingsState(m, o) {
  const count = (o.options || []).length;
  if (o.notInstalled) return { state: 'absent', count };
  if (o.helpError) return { state: 'failed', count, why: o.helpError.why, fix: o.helpError.fix || '', at: o.helpError.at, from: o.from, readAt: o.readAt || null };
  if (count) return { state: 'ok', count, readAt: o.readAt };
  return { state: 'none', count: 0, why: m.noOptions || (m.service && m.service.attach === true ? `${m.name} keeps its own settings.` : m.kind === 'service' ? `${m.name} loads models with its own settings. RoundHouse asks it for the model by name only, so there is nothing to set here.` : 'The program listed none. You can still pass any option in the extra arguments box.') };
}
async function engineView(m, wait) {
  const ad = adapters.adapterOf(m) || {};
  const inst = await installed(m, wait);
  const exe = inst.found ? inst.exe : null;
  const install = m.install && typeof m.install === 'object' ? { url: m.install.url || null, summary: m.install.summary || '', needs: m.install.needs || null } : null;
  const v = { id: m.id, name: m.name, kind: m.kind || 'process', tagline: m.tagline || '', formats: m.formats || [], tint: m.tint || null, website: m.website || null,
    exe: inst.exe, found: inst.found, checking: !!inst.checking, detectFailed: !!inst.detectFailed, problem: inst.problem || null, install, repair: inst.repair || null, incomplete: !!inst.incomplete, verifying: !!inst.verifying, warning: inst.warning || null,
    custom: !!(config.engines[m.id] && config.engines[m.id].exe), broken: m.broken || null, notes: m.notes || null,
    command: m.command, featured: m.featured || [], noOptions: m.noOptions || null, answers: m.answers || null, pictures: m.pictures || null, videos: !!(m.videos || ad.videos), voices: !!(m.voices || ad.voices), cloning: ad.cloning ? { words: !!ad.sampleText } : null, speech: ad.speech || null, setupSettings: !!(m.modelSetup && m.modelSetup.settings && m.kind !== 'service'), whenLarger: require('./lib/startpresets/field').howOf(m.presets), optionCount: 0,
    kinds: KINDS.engineKinds(m), kindNotes: KINDS.engineNotes(m), ownModel: m.ownModel ? m.ownModel.name : null,
    tasks: Array.isArray(m.tasks) ? m.tasks : null, accepts: m.accepts || null, finds: !m.broken && !!hub.engineSpec(m, 'text'), catalogTags: hub.plan(m).community ? [].concat(hub.plan(m).community.filter || []) : [],
    fit: hardware.fit(m, undefined, proof.of(m.id)), proof: proof.of(m.id),
    verified: m.verified || null, unverified: engines.unverified(m, proof.of(m.id).proven) };   // "Not yet run by RoundHouse" (spec section 25)
  if (!m.broken) { const bp = hub.plan(m); v.browse = !!(bp.community || bp.official.length || bp.note); }
  // spec section 1: one-click here ('download', 'steps'), or why not ('reason': v.oneClick.reason), or neither ('none')
  if (!m.broken) { const oc = oneclick.status(m.raw || m, platform.OS, mac.arch()); v.oneClick = { how: oc.how, reason: oc.reason || null }; }
  if (m.kind === 'service' && !m.broken) {
    const fresh = refreshServices();
    if (!svc[m.id]) await Promise.race([fresh, new Promise(r => setTimeout(r, 600))]);
    if (!svc[m.id]) v.reading = true;
    const st = svc[m.id] || {};
    v.service = { url: st.url || null, up: !!st.up, starts: !!(m.service && m.service.start), count: st.models ? st.models.length : null, error: st.error || null, tried: st.tried || [] };
    if (m.service.attach === true) { v.attach = true; v.exe = null; v.version = st.version || null; }
  }
  // spec section 26: what the card says about the engine's start settings, as a state and a count
  v.settings = { state: m.broken ? 'broken' : inst.checking ? 'reading' : inst.incomplete ? 'incomplete' : 'absent', count: 0 };
  if (inst.incomplete && !m.broken) v.settings.count = engines.withFeatured(m, (engines.optionsNow(m, inst.exe) || { options: engines.pluginOptions(m) }).options).length;
  if (v.attach) v.settings = settingsState(m, { options: [] });
  else if (exe) {
    // reading an engine's options can take many seconds the first time (it runs the engine's help); the page does not
    // wait for it, and shows the last reading meanwhile when there is one
    try {
      let o = await Promise.race([engines.options(m, exe), new Promise(r => setTimeout(() => r(undefined), 400))]);
      if (o === undefined) { v.reading = true; o = engines.optionsNow(m, exe); }
      if (!o) v.settings = { state: 'reading', count: 0 };
      else {
        v.optionCount = o.options.length; v.optionsError = o.error || null; v.readAt = o.readAt;
        v.settings = settingsState(m, o);
      }
    } catch (e) { v.optionsError = e.message; v.settings = { state: 'failed', count: 0, why: e.message, fix: '' }; }
    // the version is read once per program; the page waits briefly for the first read, and a failed read is tried again later
    if (!versions.has(exe)) versions.set(exe, engines.version(m, exe).then(x => { versions.set(exe, x); if (!x) setTimeout(() => versions.delete(exe), 60000).unref(); return x; },
      () => { setTimeout(() => versions.delete(exe), 60000).unref(); versions.set(exe, null); return null; }));
    const got = versions.get(exe);
    v.version = got && typeof got.then === 'function' ? await Promise.race([got, new Promise(r => setTimeout(() => r(null), 1500))]) : got ?? null;
  }
  return v;
}
const versions = new Map();
const manifestOf = id => engines.load().find(m => m.id === id && !m.broken);

// ---- hardware ----
// nvidia-smi is the same program on both systems. Without it (no NVIDIA GPU or driver) there are simply no GPU meters,
// and it is not looked for again for a minute.
let gpuCache = { at: 0, gpus: [], ttl: 2000 };
// ROUNDHOUSE_MEMORY: a JSON file read each time, { "gpus": [{ "name", "totalMb", "usedMb" }], "ram": { "totalMb", "freeMb" } },
// to see the app with other cards and other free memory (as ROUNDHOUSE_HARDWARE does for the hardware). For tests.
const pretendMemory = () => { const f = process.env.ROUNDHOUSE_MEMORY; if (!f) return null; try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const SMI = platform.onPath('nvidia-smi') || (platform.WSL && fs.existsSync('/usr/lib/wsl/lib/nvidia-smi') ? '/usr/lib/wsl/lib/nvidia-smi' : 'nvidia-smi');
// Memory of a program that ends comes back in steps, over seconds: one that is sized in the middle of that gets far less than
// it could. Every reading is held against the last one; atRest() waits until nothing has come back for a while.
let givenBackAt = 0; const REST_MS = 3000, REST_MOST = 25000, STEP_MB = 256;
const noteUsed = list => { const was = gpuCache; if (list.length && was.gpus.length === list.length && Date.now() - was.at < 10000 && list.some((g, k) => was.gpus[k].usedMb - g.usedMb > STEP_MB)) givenBackAt = Date.now(); return list; };
async function atRest() {
  const from = Date.now(); if (!(await gpus(true)).length) return;
  do { await new Promise(r => setTimeout(r, 700)); await gpus(true); } while (Date.now() - givenBackAt < REST_MS && Date.now() - from < REST_MOST);
  if (Date.now() - from > REST_MS) console.log(`Waited ${Math.round((Date.now() - from) / 1000)} s for graphics memory that was being given back.`);
}
function gpus(fresh = false) {                                // fresh: read now, for working out what a start gets
  const P = pretendMemory(); if (P && Array.isArray(P.gpus)) { const list = P.gpus.map((g, index) => ({ index, name: 'Test card', util: 0, temp: 0, watts: null, driver_version: null, ...g })); noteUsed(list); gpuCache = { ...gpuCache, at: Date.now(), gpus: list }; return Promise.resolve(list); }
  if (!(fresh && gpuCache.gpus.length && Date.now() - gpuCache.at > 200) && Date.now() - gpuCache.at < gpuCache.ttl) return Promise.resolve(gpuCache.gpus);
  if (platform.MAC) return appleGpus();
  return new Promise(resolve => {
    execFile(SMI,['--query-gpu=index,name,memory.total,memory.used,utilization.gpu,temperature.gpu,power.draw,driver_version', '--format=csv,noheader,nounits'],
      { windowsHide: true, timeout: 4000 }, (err, out) => {
        let list = [];
        if (!err) list = String(out).trim().split(/\r?\n/).map(l => { const [index, name, total, used, util, temp, power, drv] = l.split(',').map(s => s.trim()); return { index: +index, name: String(name || '').replace(/^NVIDIA\s+(GeForce\s+)?/i, ''), totalMb: +total, usedMb: +used, util: +util || 0, temp: +temp || 0, watts: Number.isFinite(+power) ? Math.round(+power) : null, driver_version: drv && drv !== '[N/A]' ? drv : null }; })
          .filter(g => g.name && g.totalMb > 0);
        noteUsed(list); gpuCache = { at: Date.now(), gpus: list, ttl: err && err.code === 'ENOENT' ? 60000 : 2000 }; resolve(list);
      });
  });
}
// Apple silicon: the graphics part of the processor and the share of the memory it may use (lib/mac.js). "freeMb" is what
// a model can still get: the rest of that share, or of the whole memory when that is less, because both are one memory.
// Whose card it is ("vendor") is said, since every other card listed here is NVIDIA's. An Intel Mac has none engines use.
async function appleGpus() {
  if (mac.arch() !== 'arm64') { gpuCache = { at: Date.now(), gpus: [], ttl: 60000 }; return []; }
  const [limit, now] = await Promise.all([mac.wiredLimit(), mac.gpuNow()]); const r = ram();
  const totalMb = mac.gpuShareMb(r.totalMb, limit), usedMb = Math.min(totalMb, (now && now.usedMb) || 0);
  const g = { index: 0, name: ((os.cpus()[0] || {}).model || 'Apple silicon').trim(), vendor: 'apple', unified: true, totalMb, usedMb, freeMb: Math.min(totalMb - usedMb, r.freeMb), util: (now && now.util) || 0, temp: null, watts: null, driver_version: null };
  noteUsed([g]); gpuCache = { at: Date.now(), gpus: [g], ttl: 2000 }; return [g];
}
// Memory in use: on Linux what is available to programs (MemAvailable), since free memory there leaves out the file cache;
// on macOS what Activity Monitor calls used, for the same reason.
function ram() {
  const P = pretendMemory(); if (P && P.ram) return { ...P.ram };
  const totalMb = Math.round(os.totalmem() / 1048576);
  if (platform.MAC) { const m = mac.memory(); if (m) return { totalMb, freeMb: m.freeMb }; }
  if (!platform.WIN) { try { const kb = +(fs.readFileSync('/proc/meminfo', 'utf8').match(/^MemAvailable:\s+(\d+)/m) || [])[1]; if (kb) return { totalMb, freeMb: Math.round(kb / 1024) }; } catch { /* no /proc */ } }
  return { totalMb, freeMb: Math.round(os.freemem() / 1048576) };
}

// ---- native "choose a folder / file" window, so nobody has to type a path (lib/platform.js) ----
const pick = kind => platform.pick(kind);
// A path the user typed or pasted: quotes taken off, ~ and %NAME% filled in.
const typedPath = v => platform.expand(String(v || '').trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1'));

// ---- http helpers ----
const send = (res, code, body) => { const s = JSON.stringify(body); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(s) }); res.end(s); };
const fail = (res, code, message) => send(res, code, { error: message });
const { readBody } = require('./lib/body');
const json = async req => { const b = await readBody(req, 16 << 20); return b.length ? JSON.parse(b.toString('utf8')) : {}; };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
let ownOrigins, crossSite;
const setOrigins = () => { ownOrigins = new Set([`http://${HOST}:${PORT}`, `http://localhost:${PORT}`]); crossSite = guard.crossSiteCheck(ownOrigins); };
setOrigins();
// ---- signing in: only this computer's user may use RoundHouse's own API ----
// launch.key (in the data folder) is readable only by whoever can read this user's files. The launcher, the tray icon
// and scripts send it as X-RoundHouse-Key. The launcher opens the window with a one-time code instead (#code=…, valid
// 2 minutes, once), which the page trades for a session it keeps in its own storage. That storage belongs to this
// address and port only, so an engine's page on another port cannot read it. A program in a container, which can reach
// this address but not this user's files, then gets "sign in" and nothing else. /v1 and the Ollama addresses are not
// behind it: apps use those, and they cannot change RoundHouse.
// Started by hand with "node server.js" there is no launcher to open the window, so the terminal shows a sign-in link
// instead, with a code that lasts 10 minutes: time to copy it into a browser. Only when the output is a terminal: the
// launchers send it to log files, and a code must never be written to a file. "npm run sign-in"
// (scripts/sign-in-link.js) asks for a new link the way the launchers do.
const KEY_FILE = path.join(DATA, 'launch.key');
function launchKey() {
  try { const k = fs.readFileSync(KEY_FILE, 'utf8').trim(); if (/^[0-9a-f]{64}$/.test(k)) return k; } catch { /* first run */ }
  const k = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(KEY_FILE, k, { mode: 0o600 });
  return k;
}
const LAUNCH_KEY = launchKey();
const SESSION = crypto.createHmac('sha256', LAUNCH_KEY).update('roundhouse-session').digest('hex');   // a new launch.key signs every window out
const same = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
// things the user should know when an engine starts: it listens on every network, or it uses a sign-in that is here
// but not allowed for it
const launchWarnings = m => {
  const out = [];
  if (m.listensOnNetwork) out.push(`${m.name} has no setting for its address, so it listens on every network this computer is on. Other devices can reach it unless the firewall stops them.`);
  const acc = accounts.list().accounts;
  for (const id of Array.isArray(m.signIns) ? m.signIns : []) { const a = acc.find(x => x.id === id); if (a && a.state !== 'none' && !(a.engines || []).includes(m.id)) out.push(`${m.name} may need your ${a.name} sign-in, which it is not allowed to use. Allow it on the Accounts page if a download fails.`); }
  return out;
};
// the engines a sign-in can be given to, and which sign-ins each plug-in says it uses ("signIns")
const grantChoices = () => engines.load().filter(m => !m.broken).map(m => ({ id: m.id, name: m.name, wants: Array.isArray(m.signIns) ? m.signIns.map(String) : [] }));
const pingProof = nonce => crypto.createHmac('sha256', LAUNCH_KEY).update(`roundhouse-ping:${nonce}`).digest('hex');
const signedIn = req => same(req.headers['x-roundhouse-session'], SESSION) || same(req.headers['x-roundhouse-key'], LAUNCH_KEY);
const codes = new Map();   // one-time code -> when it stops working
function newCode(ms = 120000) {
  const now = Date.now(); for (const [c, t] of codes) if (t < now) codes.delete(c);
  if (codes.size > 20) codes.delete(codes.keys().next().value);
  const c = crypto.randomBytes(18).toString('base64url'); codes.set(c, now + ms); return c;
}
function useCode(c) { const t = codes.get(String(c || '')); if (!t) return false; codes.delete(String(c)); return t >= Date.now(); }

const { PASSED } = guard;

// The headers an engine is sent. RoundHouse's own sign-in headers, cookies and proxy credentials stay here: an engine
// is someone else's program and may log what it gets.
const NOT_FORWARDED = /^(x-roundhouse-.*|cookie|proxy-authorization|proxy-connection)$/i;
const forwardHeaders = (h, extra = {}) => { const out = {}; for (const [k, v] of Object.entries(h)) if (!NOT_FORWARDED.test(k)) out[k] = v; return { ...out, ...extra }; };

// One text field of a multipart/form-data body, or null.
function formField(buf, type, name) {
  const b = (String(type).match(/boundary=(?:"([^"]+)"|([^;]+))/i) || []).slice(1).find(Boolean); if (!b) return null;
  const text = buf.toString('latin1'); const re = new RegExp(`name="${name}"\\r?\\n(?:[^\\r\\n]+\\r?\\n)*\\r?\\n([\\s\\S]*?)\\r?\\n--${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  const m = text.match(re); return m ? Buffer.from(m[1], 'latin1').toString('utf8').trim() : null;
}
// ---- one endpoint for every running model: /v1/* is passed to the engine that has the model named in the request ----
// A request that names no model goes to the newest running one; a chat request to the newest that can chat (the Chat
// page's rule, public/features/media-kinds.js), so a picture or speech model is not sent a conversation.
const CHAT_PATHS = new Set(['/v1/chat/completions', '/v1/completions', '/v1/responses', '/v1/messages']);
function unnamedTarget(ready, pathname) {
  const models = lib.models || [];
  if (pathname === '/v1/videos') return ready.find(i => mediaKinds.kindsOf(i, models.find(m => m.id === i.model) || null, manifestOf(i.engine)).has('videos')) || ready.find(i => videos.provider(i)) || ready[0] || null;
  // RoundHouse's own two addresses (spec section 36) go to a model of that kind, whatever else was started after it
  const own = { '/v1/audio/music': 'music', '/v1/documents': 'documents' }[pathname];
  if (own) return ready.find(i => mediaKinds.kindsOf(i, models.find(m => m.id === i.model) || null, manifestOf(i.engine)).has(own)) || ready[0] || null;
  if (!CHAT_PATHS.has(pathname)) return ready[0] || null;
  return ready.find(i => mediaKinds.canChat(i, models.find(m => m.id === i.model) || null, manifestOf(i.engine))) || ready[0] || null;
}
// Videos (spec section 34, lib/videos.js). One video is one request to the features, from when it is asked for until its
// file is there, so a model is not stopped as idle while it works and the time shown is the video's own.
const videoSeen = new Map();
const videos = videosLib.create({ dir: path.join(DATA, 'videos'), runner, targets: (name, at) => otherTarget(name, at), manifestOf: id => manifestOf(id), driverOf: m => services.driverOf(m), adapterOf: m => adapters.adapterOf(m),
  keys: () => ((config.network && config.network.keys) || []).map(k => k.id),
  started: j => {
    const seen = { shape: null, instance: j.on || j.instance, engine: j.engine, model: j.modelName, alias: j.model, path: '/v1/videos', method: 'POST', via: null, stream: false, startedAt: j.created, firstAt: null, endedAt: null, status: 0, usage: null, client: j.client, origin: '', retried: null };
    videoSeen.set(j.id, seen); for (const f of features) if (f.requestStarted) { try { f.requestStarted(seen); } catch { /* a feature must not break a request */ } }
  },
  ended: j => {
    const seen = videoSeen.get(j.id); if (!seen) return; videoSeen.delete(j.id);
    seen.endedAt = Date.now(); seen.status = j.status === 'completed' ? 200 : j.cancelled ? 499 : 502;
    try { proof.request(seen.engine, 0, seen.status === 200); } catch { /* never in the way of a request */ }
    for (const f of features) if (f.afterRequest) { try { f.afterRequest(seen); } catch { /* same */ } }
  } });
// Something a video can be asked of that is not a running model: a name a feature answers for (spec section 34).
async function otherTarget(name, at) { for (const f of features) if (f.target) { const t = await f.target(name, at); if (t) return t; } return null; }
async function startVideo({ req, res, target, parsed, body }) {
  try {
    const request = videosLib.readRequest({ parsed, body, type: req.headers['content-type'] });
    const ask = t => videos.start({ target: t, request, owner: req.sbKey || null, client: req.headers['user-agent'] || '' });
    let job;
    try { job = await ask(target); }
    catch (e) {                                             // plan B, as for any request: the engine could not be reached, or failed itself
      if (!(e.down || e.answered >= 500) || typeof req.sbFallback !== 'function') throw e;
      const alias = await req.sbFallback(e.down ? 'could not be reached' : `answered ${e.answered}`).catch(() => null);
      const next = alias && runner.list().find(i => i.status === 'ready' && i.alias === alias); if (!next) throw e;
      job = await ask(next);
    }
    await videos.handle({ req: { method: 'GET', headers: {} }, res, url: new URL(`http://x/v1/videos/${job.id}`), owner: job.owner });
  } catch (e) { if (!res.headersSent && !res.destroyed) videosLib.refuse(res, e.status || 502, e.message, e.type || (e.status >= 400 && e.status < 500 ? 'invalid_request_error' : 'roundhouse_upstream')); }
}
async function gateway(req, res, url) {
  if (!PASSED.test(url.pathname)) return send(res, 404, { error: { message: `RoundHouse does not pass ${url.pathname} on to engines. It passes chat, completions, embeddings, models, responses, audio, music, documents, images, videos, rerank, classify and score.`, type: 'roundhouse_not_passed' } });
  let ready = runner.list().filter(i => i.status === 'ready');
  if (req.method === 'GET' && url.pathname === '/v1/models') {
    // names a feature answers for itself (beforeRoute), beside the running models: a ComfyUI workflow
    const more = []; for (const f of features) if (f.moreModels) { try { more.push(...(await f.moreModels() || [])); } catch { /* a feature must not break the list */ } }
    let run = null; for (const f of features) if (!run && f.listModels) run = await f.listModels(ready);
    run = run || ready.map(i => ({ id: i.alias, object: 'model', created: Math.floor(i.startedAt / 1000), owned_by: i.engine }));
    const seen = new Set(); return send(res, 200, { object: 'list', data: [...run, ...more].filter(m => !seen.has(m.id) && seen.add(m.id)) });   // each name once
  }
  // a video keeps its own id here, so only the request that starts one is routed by a model's name (spec section 34)
  const isVideo = videosLib.PATH.test(url.pathname);
  if (isVideo) { if (await videos.handle({ req, res, url, owner: req.sbKey || null })) return; if (!await videosLib.readUpload(req, res)) return; }
  let body = req.method === 'GET' || req.method === 'HEAD' ? null : await readBody(req);
  let parsed = null; try { parsed = body && JSON.parse(body.toString('utf8')); } catch { /* not JSON */ }
  let wanted = parsed && typeof parsed === 'object' ? parsed.model : null;
  // an upload (speech to text) names its model in a form field, not in JSON
  if (!parsed && body && /^multipart\/form-data/i.test(req.headers['content-type'] || '')) wanted = formField(body, req.headers['content-type'], 'model');
  if (isVideo && typeof wanted === 'string') {
    let t; try { t = await otherTarget(wanted); } catch (e) { return videosLib.refuse(res, e.status || 502, e.message, e.type); }
    if (t) return startVideo({ req, res, target: t, parsed, body });
  }
  // a feature may answer the request itself (true), or get a model ready first (load on demand) and let it carry on
  for (const f of features) if (f.beforeRoute && await f.beforeRoute({ req, res, url, parsed, wanted }) === true) return;
  ready = runner.list().filter(i => i.status === 'ready');
  if (parsed && typeof parsed === 'object' && parsed.model !== undefined) wanted = parsed.model;   // a feature may have renamed it
  const retryBase = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ...parsed } : null;   // for plan B (below): JSON only, never an upload
  const target = ready.find(i => i.alias === wanted) || ready.find(i => i.modelName === wanted) || ready.find(i => i.serviceModel && i.serviceModel === wanted)
    || (ready.length === 1 ? ready[0] : !wanted ? unnamedTarget(ready, url.pathname) : null);
  if (!target) {
    const msg = ready.length ? `No running model is named "${wanted}". Running: ${ready.map(i => i.alias).join(', ')}.` : 'No model is running. Start one in RoundHouse first.';
    return send(res, 503, { error: { message: msg, type: 'roundhouse_no_model' } });
  }
  if (isVideo) return startVideo({ req, res, target, parsed, body });
  // "How it answers" (spec section 27): the model's answer settings, where the request has none of its own. Worked out
  // from the app's own body each time, so plan B (below) works them out again for the model it sends the request to.
  let usedDefaults = null;
  if (req.method === 'POST' && answers.PATHS[url.pathname] && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const live = runner.get(target.id);
    if (/^\s*off\s*$/i.test(String(req.headers['x-roundhouse-defaults'] || ''))) { if (live) live.lastDefaults = { at: Date.now(), off: true, applied: [] }; }
    else {
      const pm = manifestOf(target.engine);
      usedDefaults = answers.apply(parsed, url.pathname, answers.forModel(config, target.model), pm && pm.answers);
      if (usedDefaults.applied.length) { parsed = usedDefaults.body; body = Buffer.from(JSON.stringify(parsed)); }
      if (live) live.lastDefaults = { at: Date.now(), applied: usedDefaults.applied.map(a => a.field), skipped: usedDefaults.skipped };
    }
  }
  const withDefaults = h => (usedDefaults && usedDefaults.applied.length ? { ...h, 'x-roundhouse-defaults': answers.header(usedDefaults.applied) } : h);
  // an app that asked for an alias, or whose request was sent on, can tell which model answered
  const answerHead = h => withDefaults(req.sbAlias || req.sbTried ? { ...h, 'x-roundhouse-model': target.alias } : h);
  // a model a service holds: its own address, and the name the service knows it by
  const to = target.upstream || { host: HOST, port: target.port, prefix: '' };
  let upPath = url.pathname + url.search;
  if (target.kind === 'service') {
    const m = manifestOf(target.engine); const base = (m && m.service.openai) || '/v1';
    upPath = to.prefix + base + url.pathname.replace(/^\/v1/, '') + url.search;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      parsed.model = target.serviceModel;
      // e.g. Ollama's keep_alive; not for a model another app loaded, whose settings stay that app's
      // and this load's own value of a setting the service wants in every request (spec section 28.1)
      const extra = target.attached ? {} : target.request && typeof target.request === 'object' ? target.request : m && m.service.request && typeof m.service.request === 'object' ? m.service.request : {};
      for (const [k, v] of Object.entries(extra)) if (!(k in parsed)) parsed[k] = v;
      body = Buffer.from(JSON.stringify(parsed));
    }
  }
  else if (target.servedAs && target.servedAs !== 'auto' && parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'model' in parsed) {   // an engine with no alias option knows the model by its own name
    parsed.model = target.servedAs; body = Buffer.from(JSON.stringify(parsed));
  }
  const headers = forwardHeaders(req.headers, { host: `${to.host}:${to.port}` }); delete headers.origin; delete headers.referer;
  if (body) headers['content-length'] = String(body.length);
  // what features learn about each request: timing, and the token counts the engine reports at the end of its answer
  // the shape of the request, never its words: counts and yes/no only (used for "what kind of work was this")
  const shape = (() => { try {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const msgs = Array.isArray(parsed.messages) ? parsed.messages : Array.isArray(parsed.input) ? parsed.input : [];
    const parts = msgs.flatMap(m => (m && Array.isArray(m.content) ? m.content : []));
    return { messages: msgs.length, tools: Array.isArray(parsed.tools) && parsed.tools.length > 0, images: parts.some(p => p && /image/.test(String(p.type || ''))), audio: parts.some(p => p && /audio/.test(String(p.type || ''))),
      json: !!(parsed.response_format && /json/.test(String(parsed.response_format.type || ''))) || !!parsed.json_schema || parsed.format === 'json',
      maxTokens: Number.isFinite(+parsed.max_tokens) ? +parsed.max_tokens : Number.isFinite(+parsed.max_completion_tokens) ? +parsed.max_completion_tokens : null };
  } catch { return null; } })();
  const seen = { shape, instance: target.id, engine: target.engine, model: target.modelName, alias: target.alias, path: url.pathname, method: req.method, via: req.via || null, stream: !!(parsed && parsed.stream), startedAt: Date.now(), firstAt: null, endedAt: null, status: 0, usage: null, client: req.headers['user-agent'] || '', origin: req.headers.origin || req.headers.referer || '', retried: req.sbRetriedFrom || null,
    modelId: target.model, tried: req.sbTried || [], fault: null, whole: false };
  for (const f of features) if (f.requestStarted) { try { f.requestStarted(seen); } catch { /* a feature must not break a request */ } }
  const done = () => { if (seen.endedAt) return; seen.endedAt = Date.now();
    if (seen.meter && seen.meter.firstAt) seen.firstAt = seen.meter.firstAt;   // some engines send an empty piece at once, long before the first word
    try { const u = seen.usage || {}, gen = seen.stream && seen.firstAt ? seen.endedAt - seen.firstAt : seen.endedAt - seen.startedAt; proof.request(seen.engine, +u.completion_tokens && gen >= 30 ? +u.completion_tokens / (gen / 1000) : 0, seen.status === 200); } catch { /* never in the way of a request */ }
    for (const f of features) if (f.afterRequest) { try { f.afterRequest(seen); } catch { /* same */ } } };
  // A service whose own interface RoundHouse speaks (spec section 30: ComfyUI's workflows) answers here itself.
  const drv = services.driverOf(manifestOf(target.engine));
  if (drv && drv.answer) {
    res.on('close', done);
    const origin = req.via === 'network' && /^[\w.:[\]-]+$/.test(String(req.headers.host || '')) ? `http://${req.headers.host}` : `http://${HOST}:${PORT}`;
    try { seen.status = await drv.answer({ req, res, url, parsed, target, origin }); }
    catch (e) { seen.status = 502; if (!res.headersSent) send(res, 502, { error: { message: e.message, type: 'roundhouse_upstream' } }); }
    seen.firstAt = seen.firstAt || Date.now(); done(); return;
  }
  // An engine RoundHouse starts whose own interface is not OpenAI's (spec section 36): its adapter translates.
  const ad = adapters.adapterOf(target);
  if (ad && !adapters.passes(ad, url.pathname)) {
    res.on('close', done);
    seen.status = await adapters.answer(ad, { req, res, url, parsed, body, target });
    seen.firstAt = seen.firstAt || Date.now(); done(); return;
  }
  // Plan B: a feature may say where else a request can go (req.sbFallback, an async function giving a running model's
  // name, or null once it knows no other). Only for a JSON request, and only while nothing of the answer has reached the app:
  // when the engine cannot be reached, or answers 5xx before any byte was passed on. Each model that fails asks it again.
  const fallback = typeof req.sbFallback === 'function' && retryBase ? req.sbFallback : null;
  const retry = async why => {
    if (!fallback || res.headersSent || res.destroyed) return false;
    let alias = null; try { alias = await fallback(why); } catch (e) { console.error(`Plan B for ${target.alias} failed: ${e.message}`); }
    if (!alias || res.headersSent || res.destroyed) return false;
    seen.retry = `${why}; sent on to ${alias}`; done();
    const buf = Buffer.from(JSON.stringify({ ...retryBase, model: alias }));
    const again = Readable.from([buf]);
    const keepOff = req.headers['x-roundhouse-defaults'] ? { 'x-roundhouse-defaults': req.headers['x-roundhouse-defaults'] } : {};   // the app's "off" holds for plan B too
    Object.assign(again, { headers: { ...forwardHeaders(req.headers), ...keepOff, 'content-length': String(buf.length) }, method: req.method, url: req.url, via: req.via, sbKey: req.sbKey, socket: req.socket, sbBody: buf, sbFallback: req.sbFallback, sbAlias: req.sbAlias, sbRetriedFrom: `${target.alias} ${why}`,
      sbTried: [...(req.sbTried || []), { engine: target.engine, model: target.model, status: seen.status, name: `${target.modelName} on ${target.engineName}` }] });
    await gateway(again, res, url); return true;
  };
  const up = http.request({ host: to.host, port: to.port, path: upPath, method: req.method, headers }, r => {
    seen.status = r.statusCode;
    if (r.statusCode >= 500 && fallback && !res.headersSent) {              // hold the error back until plan B is known
      const chunks = []; let n = 0;
      r.on('data', c => { if (n < 1 << 20) { chunks.push(c); n += c.length; } });
      // its own words when all of them came; an error that broke off partway ("close" with no "end") is said in ours
      const own = () => { if (res.headersSent || res.destroyed) return; if (r.complete && n < 1 << 20) { res.writeHead(r.statusCode, answerHead(r.headers)); res.end(Buffer.concat(chunks)); } else send(res, r.statusCode, { error: { message: `The engine answered ${r.statusCode}.`, type: 'roundhouse_upstream' } }); };
      let over = false; const go = () => { if (over) return; over = true; retry(`answered ${r.statusCode}`).then(ok => { if (ok) return; own(); done(); }, () => { own(); done(); }); };
      r.on('end', go); r.on('close', go);
      return;
    }
    res.writeHead(r.statusCode, answerHead(r.headers)); r.pipe(res);
    // the engine dropped the answer partway: the app hears so, rather than waiting forever (a caller inside RoundHouse
    // reads res.sbUpstreamCut to tell this from its own app going away)
    r.on('close', () => { if (!r.complete && !res.destroyed) { seen.fault = 'cut'; res.sbUpstreamCut = true; res.destroy(); } });
    let tail = '';
    r.on('data', c => { if (!seen.firstAt) seen.firstAt = Date.now(); if (seen.meter) { try { seen.meter.add(c); } catch { seen.meter = null; } } tail = (tail + c.toString('latin1')).slice(-6000); });
    r.on('end', () => { const m = tail.match(/"usage"\s*:\s*(\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})(?![\s\S]*"usage"\s*:\s*\{)/); if (m) { try { seen.usage = JSON.parse(m[1]); } catch { /* not readable */ } } seen.whole = true; done(); });
  });
  res.on('close', done);
  up.on('error', e => {
    if (!seen.status && !res.destroyed) seen.fault = 'unreachable';
    const fallTo = () => { if (!res.headersSent) send(res, 502, { error: { message: `The engine did not answer: ${e.message}`, type: 'roundhouse_upstream' } }); else res.end(); };
    if (fallback && !res.headersSent && !seen.status) retry('could not be reached').then(ok => { if (!ok) fallTo(); }, fallTo);
    else fallTo();
  });
  res.on('close', () => up.destroy());
  up.end(body || undefined);
}

// The preset a running model was started with, and which of its settings came from it (for its card and Change settings).
function markPreset(inst, id, shown) { inst.preset = { id, shown }; try { runner.persist(); } catch { /* kept at the next change */ } }
// The settings startModel() gives a start, and what it read for them. gone: see roomFor().
async function startPlan(m, exe, model, { values, extra, pinned, gone = [] }) {
  const read = await engines.options(m, exe); const { options } = read;
  const resolved = rolesOf(m, options); const rd = { ...read, options: engines.withFeatured(m, options) };
  const plan = startsettings.settle({ config, engine: m.id, model: model.id, resolved, loads: config.loads && config.loads[model.id], given: pinned ? { values, extra } : null, also: { values: values || {}, extra }, o: rd, preset: pinned ? null : await presetNow(m, model, rd, { gone }) });
  return { options, resolved, rd, plan };
}
// The memory a start with startModel()'s settings would need and get: "now", and "alone", once the instances in "idle" are
// stopped (both as lib/startpresets.js "needs" gives them). The settings themselves can differ between the two: "Best for this
// computer" takes what is free. holds: what each of idle holds, in their order. Null when it cannot be told.
async function roomFor({ engine, model: modelId, values = {}, extra = '', pinned = true, idle = [] }) {
  const m = manifestOf(engine), model = lib.models.find(x => x.id === modelId), exe = m && engines.resolveExe(m, config.engines[m.id]);
  if (!exe || !model || !ctx.startPresets) return null;
  const look = async gone => { const { rd, plan } = await startPlan(m, exe, model, { values, extra, pinned, gone }); return ctx.startPresets.needs(m, model, rd, plan, gone); };
  const now = await look([]); if (!now) return null;
  const holds = await Promise.all(idle.map(i => ctx.startPresets.holds(i).catch(() => null))); const gone = holds.filter(Boolean);
  return { now, alone: gone.length ? await look(gone) : now, holds };
}
// Starts a model the same way the Start button does, for features (load on demand, comparison, start with Windows).
// Gives the running instance, or throws an Error with the reason in plain words. Nothing is remembered as "last used".
// values: the settings for this start. pinned (the default): they are a choice made for this start (a preset, a test's
// or a comparison's own settings), used as given, as the start sheet's are. pinned: false says they are only remembered
// ones (lib/startsettings.js "remembered", with what a feature added), so the rest of the rule is still to be applied.
async function startModel({ engine, model: modelId, values = {}, extra = '', by = 'feature', pinned = true }) {
  const m = manifestOf(engine); const model = lib.models.find(x => x.id === modelId);
  if (!m) throw new Error('That engine is not in the list.');
  if (!model) throw new Error('That model is no longer in the library.');
  const ins = await installed(m, 30000); const exe = ins.found ? ins.exe : null;
  if (!exe) throw new Error(ins.problem ? `${m.name} is not ready to use. ${ins.problem}` : `${m.name} is not installed, or its check did not pass.`);
  if (!engines.runsOn(m, model)) throw new Error(`${m.name} does not run this model.`);
  const su = m.kind === 'service' ? null : setupFor(m, exe, model);
  if (su && !su.ready) throw Object.assign(new Error(su.message), su.setup ? { status: 409, setup: su.setup } : {});
  if (m.kind !== 'service') await atRest();
  const { options, resolved, plan } = await startPlan(m, exe, model, { values, extra, pinned });
  values = plan.values; extra = plan.extra;
  const asked = askedOf(m, exe, model, resolved, values, extra);
  const inst = m.kind === 'service'
    ? await runner.startService({ manifest: m, exe, model, serviceId: model.services[m.id].id, values, options, settings: config.engines[m.id] || {}, asked })
    : await runner.start({ manifest: m, exe, model: (su && su.model) || model, values, extra, options, setup: su, asked });
  if (plan.preset) markPreset(inst, plan.preset.id, Object.fromEntries(plan.preset.flags.map(f => [f, values[f]])));
  for (const f of features) if (f.started) { try { f.started(inst, { by }); } catch (e) { console.error(e.message); } }
  return inst;
}
// The context length startModel() would give a model, without starting or asking anything: from the engine's settings as
// last read, or null when neither the settings nor the engine's list of them name one (then it is mostly the model's own
// limit). values, extra, pinned: as for startModel; without values, the ones a start nobody chose settings for uses.
// Kept for a moment for each model, engine and settings: a status line asks for every model again and again.
const contexts = new Map(), readings = new Map();
function readingNow(m) {
  const exe = engines.resolveExe(m, config.engines[m.id]); const k = `${m.id}|${exe}`; const kept = readings.get(m.id);
  if (kept && kept.k === k && Date.now() - kept.at < 3000) return kept;
  const o = engines.optionsNow(m, exe) || { options: engines.pluginOptions(m), notInstalled: true }; const rd = { ...o, options: engines.withFeatured(m, o.options || []) };
  const r = { k, at: Date.now(), exe, rd, resolved: rolesOf(m, o.options || []), stamp: `${k}|${o.readAt || 0}` }; readings.set(m.id, r); return r;
}
async function contextFor({ engine, model: modelId, values, extra = '', pinned = false }) {
  const m = manifestOf(engine), model = lib.models.find(x => x.id === modelId); if (!m || !model) return null;
  const { exe, rd, resolved, stamp } = readingNow(m); const loads = config.loads && config.loads[model.id];
  const id = `${m.id}|${model.id}|${pinned ? 'given' : values ? 'also' : ''}`;
  const key = JSON.stringify([stamp, values, extra, config.defaults && config.defaults[m.id], config.launches && config.launches[`${m.id}::${model.id}`], loads]);
  const kept = contexts.get(id); if (kept && kept.key === key && Date.now() - kept.at < 30000) return kept.value;
  const preset = pinned || !ctx.startPresets ? null : await ctx.startPresets.current(m, model, rd, { ask: false });
  const settle = more => startsettings.settle({ config, engine: m.id, model: model.id, resolved, loads, o: rd, preset, ...more });
  const s = pinned ? settle({ given: { values: values || {}, extra } }) : values ? settle({ also: { values, extra } }) : settle({});
  const e = resolved.context; let n = askedOf(m, exe, model, resolved, s.values, s.extra).context;
  if (n === undefined && e && e.state === 'option') n = e.options.map(o => (/^\d+$/.test(String(o.default)) ? +o.default : 0)).find(x => x > 0);
  const value = Number.isFinite(n) && n > 0 ? n : null; contexts.set(id, { key, at: Date.now(), value }); return value;
}
// Waits until an instance is ready (true), or has failed or the time is up (false).
function waitReady(id, ms = 600000) {
  return new Promise(resolve => { const t0 = Date.now(); const tick = () => { const i = runner.get(id); if (!i || i.status === 'failed' || i.status === 'stopped') return resolve(false); if (i.status === 'ready') return resolve(true); if (Date.now() - t0 > ms) return resolve(false); setTimeout(tick, 500); }; tick(); });
}

// ---- features: each file in lib/features adds to RoundHouse without changing this file (docs/FEATURES.md) ----
const ctx = { videos, DATA, HOST, get PORT() { return PORT; }, ROOT: __dirname, config, saveConfig: () => saveConfig(), lib: () => lib, engines, runner, services, hub, platform, accounts, manifestOf, send: (...a) => send(...a), fail: (...a) => fail(...a),
  forgetVersion: exe => { if (exe) versions.delete(exe); else versions.clear(); },
  gpus: fresh => gpus(fresh), gpusSeen: () => gpuCache.gpus, ram: () => ram(), startModel, roomFor, atRest, autoHold, waitReady, stopModel: (id, why) => runner.stop(id, why || { by: 'roundhouse', why: 'other' }), installed: (m, wait) => installed(m, wait), rescan: () => rescan(), gateway: (...a) => gateway(...a), readBody: (...a) => readBody(...a), features: () => features, rangesFor: (...a) => rangesFor(...a),
  rolesOf: (m, options) => rolesOf(m, options), loadsOf: model => loadsOf(model), keepLoads: (...a) => keepLoads(...a),
  settingsFor: (engine, model) => settingsFor(engine, model), contextFor: plan => contextFor(plan), remember: (...a) => remember(...a), readingOf: (m, exe) => readingOf(m, exe) };
const features = [];
function loadFeatures() {
  const dir = path.join(__dirname, 'lib', 'features'); let files = []; try { files = fs.readdirSync(dir).filter(f => f.endsWith('.js')).sort(); } catch { /* none */ }
  for (const f of files) { try { const made = require(path.join(dir, f))(ctx); if (made) features.push({ name: path.basename(f, '.js'), ...made }); } catch (e) { console.error(`Feature ${f} could not be loaded: ${e.stack || e.message}`); } }
}
// one file for the browser: the core, then every feature's part, in one script so features use the core's helpers directly
function bundle(kind) {
  const core = fs.readFileSync(path.join(PUBLIC, kind === 'js' ? 'app.js' : 'app.css'), 'utf8');
  const dir = path.join(PUBLIC, 'features'); let files = []; try { files = fs.readdirSync(dir).filter(f => f.endsWith(`.${kind}`)).sort(); } catch { /* none */ }
  const parts = files.map(f => `\n/* ---- features/${f} ---- */\n${kind === 'js' ? `try {\n${fs.readFileSync(path.join(dir, f), 'utf8')}\n} catch (e) { console.error('Feature ${f} failed to load:', e); }` : fs.readFileSync(path.join(dir, f), 'utf8')}\n`).join('');
  return kind === 'js' ? core.split('// @@FEATURES@@').join(parts) : core + parts;
}

// ---- api ----
// a command for the start sheet: a value that looks like a key, token or password masked, with "secret" saying so; the
// real one only when the sheet asks again with "reveal": true (the person pressed Show)
// a running model for the window: its arguments, settings and extra arguments with secret-looking values masked
// (a restart's way back, lib/features/live.js: only that there is one; its values stay here)
const shownInstance = i => ({ ...i, args: maskArgs(i.args || []), ...(i.values ? { values: maskValues(i.values) } : {}), ...(typeof i.extra === 'string' ? { extra: maskText(i.extra) } : {}),
  ...(i.previous ? { previous: { id: i.previous.id } } : {}), ...(i.restartFailed ? { restartFailed: { what: i.restartFailed.what, reason: i.restartFailed.reason } } : {}) });
// vars: the settings passed as variables rather than words of the command ("place": "env", spec section 36)
const shownCommand = (command, reveal, vars = {}) => {
  const masked = maskArgs(command), hidden = maskValues(vars); const secret = JSON.stringify([masked, hidden]) !== JSON.stringify([command, vars]);
  return { command: reveal ? command : masked, secret, ...(Object.keys(vars).length ? { vars: reveal ? vars : hidden } : {}) };
};
// where on the page a start came from, for the run history: the start sheet, one click on the Models page, Home, or
// "Start again with these settings" in a run's details
const startedFrom = v => (['sheet', 'one-click', 'home', 'again'].includes(v) ? v : null);
async function api(req, res, url) {
  const p = url.pathname.slice(5).split('/').filter(Boolean).map(decodeURIComponent);
  const M = req.method;
  // "is it running": the launchers ask this before they can sign in. With ?nonce=, the answer proves it holds launch.key
  // (HMAC of the nonce), so a launcher never sends the key to another program that took the port while RoundHouse was down.
  if (p[0] === 'ping') { const n = url.searchParams.get('nonce'); return send(res, 200, { ok: true, app: 'roundhouse', ...(n && /^[A-Za-z0-9_-]{16,64}$/.test(n) ? { proof: pingProof(n) } : {}) }); }
  const redeem = p[0] === 'auth' && p[1] === 'redeem' && M === 'POST';
  if (!redeem && !signedIn(req)) return send(res, 401, { error: 'Open RoundHouse from its desktop shortcut, Start menu entry or tray icon to sign in. Started it from a terminal? Run npm run sign-in in its folder for a sign-in link.', signin: true });
  if (M !== 'GET') {
    if (!/^application\/json/.test(req.headers['content-type'] || '')) return fail(res, 415, 'Send JSON.');
    if (req.headers.origin && !ownOrigins.has(req.headers.origin)) return fail(res, 403, 'Requests from other sites are not accepted.');
  }
  const body = M === 'GET' ? {} : await json(req);
  if (redeem) return useCode(body.code) ? send(res, 200, { session: SESSION }) : fail(res, 401, 'This sign-in link has expired or was used already. Open RoundHouse again from its shortcut or tray icon, or run npm run sign-in in its folder for a new link.');
  if (p[0] === 'auth' && p[1] === 'code' && M === 'POST') return send(res, 200, { code: newCode() });   // for the launcher, which signed in with the key
  for (const f of features) if (f.api && await f.api({ p, M, body, url, req, res }) === true) return;

  if (p[0] === 'status') {
    return send(res, 200, { instances: runner.list().map(shownInstance), gpus: await gpus(), ram: ram(),
      scannedAt: lib.scannedAt, features: Object.fromEntries(features.filter(f => f.status).map(f => { try { return [f.name, f.status()]; } catch { return [f.name, null]; } })), endpoint: `http://${HOST}:${PORT}/v1`, system: { os: platform.OS, canPick: platform.canPick(), home: os.homedir() } });
  }
  if (p[0] === 'library' && M === 'GET') { refreshServices(); if (engines.load().some(e => e.ownModel)) mergeServices();   // an engine with its own model may have been installed since
    return send(res, 200, { ...withRuns(lib), roots: config.roots, firstRun: !!config.firstRun }); }
  if (p[0] === 'library' && p[1] === 'rescan') {
    if (config.firstRun) { delete config.firstRun; saveConfig(); }
    rescan(); await Promise.race([refreshServices(), new Promise(r => setTimeout(r, 8000))]);
    return send(res, 200, { ...withRuns(lib), roots: config.roots });
  }
  // Permanently delete one model. Without "confirm" it only says what would go; with the model's exact name it does it.
  if (p[0] === 'library' && p[1] === 'delete' && M === 'POST') {
    const model = lib.models.find(x => x.id === body.id);
    const busy = !!model && runner.list().some(i => i.model === model.id && (i.status === 'starting' || i.status === 'ready'));
    const pl = remove.plan(model, lib.models, config.roots, busy);
    if (pl.blocked) return body.confirm ? fail(res, 409, pl.blocked) : send(res, 200, { blocked: pl.blocked });
    if (!body.confirm) return send(res, 200, { name: model.name, ...pl });
    if (body.confirm !== model.name) return fail(res, 400, 'The name does not match, so nothing was deleted.');
    if (pl.ollama) {
      const m = manifestOf('ollama'); const a = m ? await services.address(m, engines.resolveExe(m, config.engines[m.id]), config.engines[m.id]).catch(() => null) : null;
      if (!a || !a.up) return fail(res, 409, 'Ollama is not running. Open Ollama, then delete this model again: Ollama removes it from its own store.');
      const r = await fetch(`${a.url.replace(/\/+$/, '')}/api/delete`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: pl.ollama }), signal: AbortSignal.timeout(60000) }).catch(e => ({ ok: false, status: e.message }));
      if (!r.ok) return fail(res, 502, `Ollama did not delete it (${r.status}). Nothing was deleted.`);
    }
    let error = null; try { remove.run(pl); } catch (e) { error = e.message; }
    for (const k of Object.keys(config.launches)) if (k.endsWith(`::${model.id}`)) delete config.launches[k];
    if (config.loads) delete config.loads[model.id];
    saveConfig(); rescan(); await Promise.race([refreshServices(true), new Promise(r => setTimeout(r, 8000))]);
    if (error) return fail(res, 500, error);
    return send(res, 200, { ...withRuns(lib), roots: config.roots, freed: pl.bytes });
  }
  if (p[0] === 'roots') {
    const dir = body.path && path.resolve(typedPath(body.path));
    if (M === 'POST') {
      if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return fail(res, 400, 'That folder does not exist.');
      if (!config.roots.some(r => platform.samePath(r, dir))) config.roots.push(dir);
    } else if (M === 'DELETE') config.roots = config.roots.filter(r => !platform.samePath(r, String(body.path)));
    saveConfig(); rescan(); return send(res, 200, { ...withRuns(lib), roots: config.roots });
  }
  if (p[0] === 'pick') return send(res, 200, await pick(body.kind));   // { path } or, with no window to show, { path: null, manual: true }

  // "How it answers" (spec section 27): the answer settings for every model and for each one
  if (p[0] === 'answers') {
    const a = answers.stored(config);
    const typicalOf = { temperature: 'temperature', top_p: 'top-p', top_k: 'top-k', min_p: 'min-p', repeat_penalty: 'repeat-penalty', max_tokens: 'max-tokens', seed: 'seed' };
    const view = () => ({ all: a.all, models: a.models, hints: require('./lib/glossary').texts(Object.keys(answers.FIELDS)), typical: Object.fromEntries(Object.entries(typicalOf).map(([k, f]) => [k, typical.forFlag(f, { default: k === 'seed' ? -1 : undefined }) || []])) });
    if (!p[1] && M === 'GET') return send(res, 200, view());
    const which = p[1] === 'all' && !p[2] ? 'all' : p[1] === 'models' && p[2] && !p[3] ? 'model' : null;
    if (!which || M !== 'POST') return fail(res, 404, 'Unknown answer settings address.');
    let clean; try { clean = answers.clean(body && body.settings); } catch (e) { return fail(res, 400, e.message); }
    config.answers = { all: a.all, models: { ...a.models } };
    if (which === 'all') config.answers.all = clean;
    else if (Object.keys(clean).length) config.answers.models[p[2]] = clean; else delete config.answers.models[p[2]];
    saveConfig();
    return send(res, 200, { ...view(), all: config.answers.all, models: config.answers.models });
  }
  if (p[0] === 'engines' && !p[1] && M === 'GET') { await hardware.get(); proof.observe(runner.list()); return send(res, 200, { engines: await Promise.all(engines.load().map(engineView)) }); }
  if (p[0] === 'hardware' && M === 'GET') return send(res, 200, await hardware.get());
  // Repair: put back only what is missing of an installed engine (lib/features/updates/repair.js), as an install job the
  // Engines page shows like any other. { dry: true } says first what it would do and download.
  if (p[0] === 'engines' && p[1] && p[2] === 'repair' && M === 'POST') {
    const m = manifestOf(p[1]); if (!m) return fail(res, 404, 'That engine is not in the list.');
    const up = features.find(f => f.name === 'updates' && f.repair); if (!up) return fail(res, 400, 'RoundHouse cannot repair engines right now: its updates part did not load.');
    try { return send(res, 200, await up.repair(m.id, { dry: body.dry === true })); } catch (e) { return fail(res, e.status || 400, e.message); }
  }
  if (p[0] === 'engines' && p[1] === 'probe') { try { return send(res, 200, await engines.probe(typedPath(body.exe))); } catch (e) { return fail(res, 400, e.message); } }
  if (p[0] === 'engines' && !p[1] && M === 'POST') {
    try {
      // a plug-in for the other system is not listed here, but its file is still there: a new one must not replace it
      if (body.isNew && (engines.load().some(m => m.id === body.manifest.id) || engines.fileTaken(String(body.manifest.id || '')))) return fail(res, 409, 'An engine with that id already exists. Change the id.');
      engines.save(body.manifest); rescan(); return send(res, 200, { engine: await engineView(manifestOf(body.manifest.id) || body.manifest) });
    } catch (e) { return fail(res, 400, e.message); }
  }
  if (p[0] === 'engines' && p[1]) {
    const m = engines.load().find(x => x.id === p[1]);
    if (!m) return fail(res, 404, 'Unknown engine.');
    if (M === 'DELETE') { engines.remove(m.id); delete config.engines[m.id]; saveConfig(); return send(res, 200, { ok: true }); }
    // Starts a service that is not running, without a model: most say which models they hold only while they run.
    if (p[2] === 'start' && M === 'POST') {
      const exe = engines.resolveExe(m, config.engines[m.id]);
      if (m.broken || m.kind !== 'service' || m.attach || !(m.service && m.service.start)) return fail(res, 400, `RoundHouse does not start ${m.name} without a model.`);
      if (!exe) return fail(res, 400, `${m.name} is not installed.`);
      try { const a = await services.ensureUp(m, exe, config.engines[m.id]); await svcBusy; await refreshServices(true); return send(res, 200, { url: a.url }); } catch (e) { return fail(res, 502, e.message); }
    }
    if (p[2] === 'manifest') { const { fileName, ...rest } = m.raw || m; return send(res, 200, { manifest: rest }); }
    if (p[2] === 'exe') {
      const exe = typedPath(body.exe);
      if (exe && !fs.existsSync(exe)) return fail(res, 400, 'That file does not exist.');
      config.engines[m.id] = { ...(config.engines[m.id] || {}), exe: exe || undefined }; saveConfig();
      engines.forgetDetect(m.id); installcheck.forget(m.id); services.forgetAddress(m.id); if (m.kind === 'service') await refreshServices(true);
      return send(res, 200, { engine: await engineView(m) });
    }
    // "Check again": forget the last answer and wait for a fresh one (up to the engine's own check time)
    if (p[2] === 'check' && M === 'POST') { engines.forgetDetect(m.id); installcheck.forget(m.id); services.forgetAddress(m.id); if (m.kind === 'service') await refreshServices(true); return send(res, 200, { engine: await engineView(m, 120000) }); }
    const exe = engines.resolveExe(m, config.engines[m.id]);
    if (p[2] === 'options') {
      if (M === 'POST') { engines.forgetDetect(m.id); installcheck.forget(m.id); services.forgetAddress(m.id); if (m.kind === 'service') refreshServices(true); }
      if (m.broken) return send(res, 200, { options: [], featured: [], error: m.broken, state: { state: 'broken', count: 0, why: m.broken } });
      const o = await readingOf(m, exe, M === 'POST');
      // spec section 38: something the program needs is missing. A reading that failed waits for that check's answer.
      const ins = exe && m.kind !== 'service' ? await installed(m, o.helpError ? 20000 : 400) : {};
      const install = ins.incomplete ? { incomplete: true, problem: ins.problem || '', repair: ins.repair || null } : null;
      const model = url.searchParams.get('model');
      const last = (model && config.launches[`${m.id}::${model}`]) || null;
      // spec section 28: the roles on this engine, the model's load settings, the starting values by the precedence
      // rule, and which load settings this engine does not take
      const resolved = rolesOf(m, o.options);
      const lm = model && lib.models.find(x => x.id === model);
      const ld = lm ? await loadsOf(lm) : { loads: {}, from: null };
      // found in old starts on other engines (not yet the model's own): the sheet offers them where this engine's own
      // remembered values are empty
      const had = ld.from === 'earlier' ? roles.fromValues(resolved, startsettings.remembered(config, m.id, model).values) : {};
      const use = Object.fromEntries(Object.entries(ld.loads).filter(([k]) => had[k] === undefined));
      const ready = await presetNow(m, lm || null, o);
      const prepared = startsettings.settle({ config, engine: m.id, model, resolved, loads: use, o, preset: model ? ready : null });
      const mark = ready && (model ? prepared.preset : { id: ready.id, level: 'engine', flags: Object.keys(ready.values).filter(k => !ready.left.includes(k)) });
      const preset = mark ? { ...mark, label: ready.label, values: Object.fromEntries(mark.flags.map(f => [f, ready.values[f]])), from: ready.from, depends: ready.depends } : null;
      const ownD = startsettings.engineOf(config, m.id) || { values: {}, extra: '' };
      const shared = roles.expand(resolved, Object.fromEntries(prepared.fromLoads.map(id => [`@${id}`, use[id]])));
      const how = { roles: resolved, known: roles.anyKnown(resolved), shared: roles.SHARED, loads: ld.loads, loadsFrom: ld.from, fromLoads: prepared.fromLoads, notApplied: ld.from === 'model' ? roles.notApplied(resolved, ld.loads, m.name) : [] };
      if (m.kind === 'service') { how.service = await serviceLoadView(m, exe, lm, resolved); if (how.service.settings.length) how.known = true; }
      return send(res, 200, { ...o, options: optiongroups.group(annotated(o.options, rangesFor(m, lm, use.context))), featured: m.featured || [], defaults: config.defaults[m.id] || null, last, start: { values: prepared.values, extra: prepared.extra, from: prepared.from }, preset,
        // for each row's "where it comes from" and Clear: the layers under what is chosen here, and what is no longer offered
        layers: { engine: ownD, shared, ...(preset ? { preset } : {}) }, gone: model ? prepared.gone : Object.fromEntries(startsettings.gone(o, ownD.values).map(k => [k, ownD.values[k]])), state: settingsState(m, o), install, loads: how });
    }
    // spec section 23: what the engine's own settings file for a model holds, read-only
    if (p[2] === 'setup-settings' && M === 'GET') {
      const model = lib.models.find(x => x.id === url.searchParams.get('model'));
      if (!exe || !model || m.kind === 'service') return send(res, 200, { settings: null });
      return send(res, 200, { settings: modelsetup.settingsFor(m, exe, model, { models: lib.models, roots: config.roots }) });
    }
    // The engine's startup settings, used for every model started with it: { values, extra } saves them, {} resets them,
    // { dry: true, values, extra } only shows the command they give.
    if (p[2] === 'defaults' && M === 'POST') {
      if (m.broken) return fail(res, 400, m.broken);
      if (!body.values && !body.dry && !(body.preset && body.preset.id)) { startsettings.saveEngine(config, m.id, null); saveConfig(); return send(res, 200, { ok: true }); }
      const o = await readingOf(m, exe); o.options = annotated(o.options, rangesFor(m));
      const pc = body.dry ? null : await ctx.startPresets.asked(body.preset, m, null, o);
      if (body.dry) { const c = await engineCommand(m, exe, plain(body.values) ? body.values : {}, typeof body.extra === 'string' ? body.extra : '', o.options).catch(() => null); return send(res, 200, c ? shownCommand(c.command, body.reveal === true, c.vars) : { command: null }); }
      const chk = startsettings.check(o, body.values, (startsettings.engineOf(config, m.id) || { values: {} }).values, m.name);
      const bad = chk.error || startsettings.checkExtra(body.extra);
      if (bad) return send(res, 400, { error: bad, flag: chk.flag || null });
      startsettings.saveEngine(config, m.id, { values: chk.values, extra: body.extra || '', ...(pc && pc.id ? { preset: pc.id, shown: pc.shown } : {}) }); saveConfig();
      return send(res, 200, { ok: true });
    }
  }

  // A model's load settings (spec section 28), saved from its Settings view with an engine chosen there: the shared
  // roles that engine offers take the values given; the others are kept. With "own": true, every start setting given is
  // kept for this model on that engine too (values, extra; drop: flags no longer offered, to forget), without a start.
  if (p[0] === 'loads' && p[1] && !p[2]) {
    const model = lib.models.find(x => x.id === p[1]);
    if (!model) return fail(res, 404, 'That model is no longer in the library.');
    if (M === 'GET') return send(res, 200, await loadsOf(model));
    if (M !== 'POST') return fail(res, 404, 'Not found.');
    const m = manifestOf(body.engine); if (!m) return fail(res, 400, 'Unknown engine.');
    const exe = engines.resolveExe(m, config.engines[m.id]);
    const o = exe ? await engines.options(m, exe) : { options: [] };
    if (body.own === true) {
      const rd = await readingOf(m, exe); rd.options = annotated(rd.options, rangesFor(m, model)); const mem = startsettings.remembered(config, m.id, model.id).values;
      const chk = startsettings.check(rd, body.values, mem, m.name); const bad = chk.error || startsettings.checkExtra(body.extra);
      if (bad) return send(res, 400, { error: bad, flag: chk.flag || null });
      const pc = await ctx.startPresets.asked(body.preset, m, model, rd); const lv = loadsBody(pc, { values: chk.values, cleared: body.cleared });
      await keepLoads(m, model, o.options, lv.values, lv.cleared, body.extra || '');
      startsettings.keep({ config, engine: m.id, model: model.id, values: chk.values, extra: body.extra || '', resolved: rolesOf(m, rd.options), o: rd, dropped: Array.isArray(body.drop) ? body.drop : [], choice: pc });
      saveConfig(); return send(res, 200, await loadsOf(model));
    }
    await keepLoads(m, model, o.options, plain(body.values) ? body.values : {}, body.cleared); saveConfig();
    return send(res, 200, await loadsOf(model));
  }
  if (p[0] === 'launch') {
    const m = manifestOf(body.engine); const model = lib.models.find(x => x.id === body.model);
    if (!m) return fail(res, 400, 'Unknown engine.');
    if (!model) return fail(res, 400, 'That model is no longer in the library. Rescan and try again.');
    const ins = await installed(m, 30000); const exe = ins.found ? ins.exe : null;
    if (!exe) return fail(res, 400, ins.detectFailed ? `${m.name} was found but is not ready to use. ${ins.problem || 'Its check did not pass. The Engines page says how to set it up.'}` : `${m.name} is not installed where RoundHouse expects it. Set its location on the Engines page.`);
    const cannot = model.services && model.services[m.id] && model.services[m.id].cannot;
    if (cannot) return fail(res, 409, cannot);
    if (!engines.runsOn(m, model)) return fail(res, 400, model.services || m.kind === 'service' ? `${m.name} does not have this model.` : `${m.name} does not run ${model.format} models.`);
    const read = await engines.options(m, exe); const { options } = read;
    // a ready-made preset chosen in the sheet: its settings as they are now, under the ones set by hand (spec section 40)
    const rd = { ...read, options: engines.withFeatured(m, options) }; if (body.preset && m.kind !== 'service') await atRest(); const pc = await ctx.startPresets.asked(body.preset, m, model, rd, { given: { values: body.values, extra: body.extra } }); const loadsWith = loadsBody(pc, body);
    if (pc && pc.id) body.values = startsettings.renew(body.values, pc.shown, pc.now, rd);
    const choice = pc && pc.id ? { id: pc.id, shown: pc.now, rules: pc.rules, inherited: pc.inherited } : pc;
    const marked = inst => { if (pc && pc.id) markPreset(inst, pc.id, Object.fromEntries(Object.entries(pc.now).filter(([k, v]) => startsettings.same((body.values || {})[k], v)))); };
    if (m.kind === 'service') {
      const sid = model.services[m.id].id;
      if (body.dry) { const a = await services.address(m, exe, config.engines[m.id]); return send(res, 200, shownCommand(await runner.serviceCommand(m, exe, a.url, model, sid, body.values, options), body.reveal === true)); }
      try {
        const asked = askedOf(m, exe, model, rolesOf(m, options), body.values);
        const inst = await runner.startService({ manifest: m, exe, model, serviceId: sid, values: body.values, options, settings: config.engines[m.id] || {}, asked });
        marked(inst);
        for (const f of features) if (f.started) { try { f.started(inst, { by: 'user', from: startedFrom(body.from), share: body.share === true }); } catch (e) { console.error(e.message); } }
        await keepLoadsAfterStart(m, model, options, loadsWith); remember(m, model, read, body.values, '', { dropped: Array.isArray(body.drop) ? body.drop : [], choice }); saveConfig();
        return send(res, 200, { instance: { id: inst.id, alias: inst.alias } });
      } catch (e) { return fail(res, 400, e.message); }
    }
    // an engine that sets up each model once: the settings file its setup wrote for this model, or 409 with what the
    // window needs to offer "Set up this model". A preview shows the command either way, {config} filled when there is one.
    const su = setupFor(m, exe, model);
    if (body.dry) { const b = runner.buildArgs(m, exe, (su && su.model) || model, '{port}', model.name.replace(/[^\w.-]+/g, '-'), body.values, body.extra, options, 'preview', su && su.ready ? su.config : null); return send(res, 200, { ...shownCommand([b.program, ...b.args], body.reveal === true, b.chosen), ...(su && !su.ready && su.setup ? { setup: { ...su.setup, message: su.message } } : {}) }); }
    if (su && !su.ready) return su.setup ? send(res, 409, { error: su.message, setup: su.setup }) : fail(res, 400, su.message);
    try {
      const inst = await runner.start({ manifest: m, exe, model: (su && su.model) || model, values: body.values, extra: body.extra, options, setup: su, asked: askedOf(m, exe, model, rolesOf(m, options), body.values, body.extra) });
      marked(inst);
      await keepLoadsAfterStart(m, model, options, loadsWith); remember(m, model, read, body.values, body.extra || '', { dropped: Array.isArray(body.drop) ? body.drop : [], choice }); saveConfig();
      for (const f of features) if (f.started) { try { f.started(inst, { by: 'user', from: startedFrom(body.from), share: body.share === true }); } catch (e) { console.error(e.message); } }
      // the engine's own warnings about the settings file it starts with ("modelSetup.warnings", such as an API key)
      return send(res, 200, { instance: { id: inst.id, alias: inst.alias, port: inst.port }, warnings: [...launchWarnings(m), ...((su && su.warnings) || [])] });
    } catch (e) { return fail(res, 500, e.message); }
  }
  if (p[0] === 'instances' && p[1]) {
    if (p[2] === 'logs') return send(res, 200, runner.logs(p[1], url.searchParams.get('from')));
    // the Engines page stops what runs on an engine before updating it, and says so; every other stop here is the user's
    if (p[2] === 'stop') { try { await runner.stop(p[1], body.why === 'update' ? { by: 'roundhouse', why: 'update' } : { by: 'user' }); return send(res, 200, { ok: true }); } catch (e) { return fail(res, 404, e.message); } }
    if (M === 'DELETE') { runner.dismiss(p[1]); return send(res, 200, { ok: true }); }
  }
  // the Help page: the real folders on this computer
  const PLACES = () => ({ app: __dirname, engines: engines.ENGINE_DIR, yourEngines: engines.USER_DIR, data: DATA, logs: path.join(DATA, 'logs'), comfyuiPictures: path.join(DATA, 'comfyui', 'pictures'), options: path.join(DATA, 'options') });
  if (p[0] === 'about') {
    const P = PLACES();
    return send(res, 200, { version: VERSION, oldData: MOVE.oldCopy && fs.existsSync(MOVE.oldCopy) ? MOVE.oldCopy : null, dataOwnerOnly: !!MOVE.ownerOnly, os: platform.OS, node: process.versions.node, ...P, config: CONFIG, readme: path.join(__dirname, 'docs', 'GUIDE.md'),
      launcher: path.join(__dirname, platform.WIN ? 'launch.ps1' : platform.MAC ? 'RoundHouse.command' : 'roundhouse.sh'), endpoint: `http://${HOST}:${PORT}/v1` });
  }
  if (p[0] === 'reveal' && M === 'POST') {
    const dir = PLACES()[body.key];
    if (!dir) return fail(res, 400, 'Unknown folder.');
    if (!fs.existsSync(dir)) return fail(res, 404, 'That folder does not exist yet. It is made the first time it is needed.');
    const open = platform.opener(dir); const child = require('child_process').spawn(open.exe, open.args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {}); child.unref();
    return send(res, 200, { ok: true });
  }
  // ---- finding and downloading models (lib/hub.js) ----
  if (p[0] === 'hub') {
    const q = url.searchParams;
    try {
      if (p[1] === 'downloads' && M === 'GET') return send(res, 200, { downloads: hub.list() });
      if (p[1] === 'downloads' && p[2] && M === 'POST') { if (p[3] === 'cancel') hub.cancel(p[2]); else if (p[3] === 'retry') hub.retry(p[2]); return send(res, 200, { downloads: hub.list() }); }
      if (p[1] === 'downloads' && p[2] && M === 'DELETE') { hub.forget(p[2]); return send(res, 200, { downloads: hub.list() }); }
      if (p[1] === 'discover' && M === 'GET') { const engine = q.get('engine') ? manifestOf(q.get('engine')) : null; if (q.get('engine') && !engine) return fail(res, 404, 'That engine is not in the list.'); return send(res, 200, { ...await hub.discover({ engine, source: q.get('source') || 'huggingface', q: q.get('q') || '', sort: q.get('sort') || 'downloads', cursor: q.get('cursor') || null, task: q.get('task') || 'text', format: q.get('format') || '' }), signedIn: !!accounts.ownToken('huggingface') }); }
      const m = manifestOf(M === 'GET' ? q.get('engine') : body.engine);
      if (!m) return fail(res, 404, 'That engine is not in the list.');
      const pl = hub.plan(m);
      if (p[1] === 'plan') return send(res, 200, { ...pl, engine: m.id, name: m.name, sources: [{ id: 'huggingface', name: 'Hugging Face' }, { id: 'modelscope', name: 'ModelScope' }], signedIn: !!accounts.ownToken('huggingface') });
      if (p[1] === 'search') return send(res, 200, await hub.search(m, { scope: q.get('scope') || 'all', which: q.get('which') || 0, source: q.get('source') || 'huggingface', q: q.get('q') || '', sort: q.get('sort') || 'downloads', cursor: q.get('cursor') || null }));
      const format = pl.formats[0] || 'gguf';
      if (p[1] === 'choices') {
        const c = await hub.choices(m, q.get('source') || 'huggingface', q.get('repo') || '');
        const root = (() => { try { return hub.rootFor(config.roots, lib.models, format); } catch { return null; } })();
        const names = new Set(lib.models.flatMap(x => [x.file, ...(x.alsoAt || [])]).filter(Boolean).map(f => path.basename(f).toLowerCase()));
        const dest = root ? path.join(root, 'roundhouse', ...c.repo.split('/')) : null;
        const held = ch => ({ ...ch, ...hub.held(ch, dest, names) });
        return send(res, 200, { ...c, dest, choices: c.choices.map(held), extras: c.extras.map(held) });
      }
      if (p[1] === 'download' && M === 'POST') {
        const root = hub.rootFor(config.roots, lib.models, format);
        return send(res, 200, { download: hub.start({ source: body.source === 'modelscope' ? 'modelscope' : 'huggingface', repo: String(body.repo || ''), files: body.files, label: String(body.label || ''), root, engine: m.id }), downloads: hub.list() });
      }
    } catch (e) { return fail(res, e.status === 429 ? 429 : 400, e.message); }
    return fail(res, 404, 'Not found.');
  }
  if (p[0] === 'accounts') {
    try {
      if (M === 'GET') return send(res, 200, { ...accounts.list(), choices: grantChoices() });
      if (M === 'POST' && p[2] === 'check') return send(res, 200, await accounts.check(p[1]));
      // which engines may use this sign-in: { engines: [ids] }
      if (M === 'POST' && p[2] === 'engines') { accounts.setGrant(p[1], body.engines); return send(res, 200, { ...accounts.list(), choices: grantChoices() }); }
      if (M === 'POST') return send(res, 200, await accounts.save(p[1] || body.name, body.token));
      if (M === 'DELETE' && p[1]) return send(res, 200, accounts.remove(p[1]));
    } catch (e) { return fail(res, 400, e.message); }
  }
  if (p[0] === 'port') {
    if (M === 'POST') { try { await movePort(Number(body.port)); } catch (e) { return fail(res, 400, e.message); } return send(res, 200, { port: PORT, url: `http://${HOST}:${PORT}/#code=${newCode()}` }); }
    return send(res, 200, { port: PORT, usual: ports.USUAL, fixed: !!ports.fixed() });
  }
  if (p[0] === 'quit') { for (const f of features) if (f.quit) { try { await f.quit(); } catch { /* quitting anyway */ } } await runner.stopAll({ by: 'roundhouse', why: 'quit' }); send(res, 200, { ok: true }); return setTimeout(() => process.exit(0), 200); }
  return fail(res, 404, 'Not found.');
}

const answer = async (req, res) => {
  try {
    const host = (req.headers.host || '').split(':')[0];
    if (host !== HOST && host !== 'localhost') { res.writeHead(403); return res.end('Forbidden'); }   // a page elsewhere pretending to be local
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    // no other site may show this page inside its own (a hidden frame could make a click land on Install or Remove)
    // The window's own code only: no inline script, no other site's script, no plug-ins, no <base> tricks. Pictures and
    // sounds made in the window (data:, blob:) are allowed. Style values set from code (el.style) are not inline styles.
    res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    // a page on another site may not use the API at all, not even a GET (an <img> sends one, and some GETs change things).
    // Browsers say where a request comes from in Sec-Fetch-Site; programs (curl, apps, scripts) send no such header.
    if (crossSite(req, url)) { res.writeHead(403, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'Requests from other websites are not accepted.', type: 'roundhouse_cross_site' } })); }
    // a feature may answer a path before the core does (other API styles on this same address); most return at once
    for (const f of features) if (f.rawRoute && await f.rawRoute({ req, res, url, via: 'local' }) === true) return;
    if (url.pathname.startsWith('/v1/') || url.pathname === '/v1') return await gateway(req, res, url);
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname === '/app.js' || url.pathname === '/app.css') { const kind = url.pathname.slice(5); res.writeHead(200, { 'Content-Type': TYPES[`.${kind}`], 'Cache-Control': 'no-cache' }); return res.end(bundle(kind)); }
    for (const f of features) if (f.http && await f.http({ req, res, url }) === true) return;
    const file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (!res.headersSent) { if (String(req.url).startsWith('/v1/')) videosLib.refuse(res, e.status || 500, e.message, e.type || 'roundhouse_error'); else fail(res, e.status || 500, e.message); } else res.end();
  }
};

// Apps keep a connection open to use it again. Node closes an idle one after 5 seconds, which can happen in the very
// moment an app sends on it: it then sees a broken connection. A longer wait makes that rare.
const tell = (what, seen) => { for (const f of features) if (f[what]) { try { f[what](seen); } catch { /* a feature must not break a conversation */ } } };
const live = require('./lib/realtime')({ hosts: () => [HOST, 'localhost'], own: () => `http://${HOST}:${PORT}`, crossSite: (req, url) => crossSite(req, url), list: () => runner.list(),
  talks: id => { const f = features.find(x => x.talks); return !!f && f.talks(id); }, started: s => tell('requestStarted', s), ended: s => tell('afterRequest', s) });
const newServer = () => { const s = http.createServer(answer); s.keepAliveTimeout = 75000; s.on('upgrade', live); return s; };
let server = newServer();
// Another port while RoundHouse runs (Settings). The new address answers before the old one stops, and nothing is stopped:
// running models stay, and an answer on its way over the old address is finished.
let moving = false;
async function movePort(n) {
  if (ports.fixed()) throw new Error('The port is set by ROUNDHOUSE_PORT, where RoundHouse is started. Change it there.');
  if (n === PORT) throw new Error(`RoundHouse already uses port ${n}.`);
  if (moving) throw new Error('The port is being changed already.');
  moving = true;
  try {
    const why = await ports.whyNot(n, config.network && config.network.enabled ? config.network.port : null); if (why) throw new Error(why);
    const next = newServer();
    await new Promise((resolve, reject) => { next.once('error', e => reject(new Error(ports.says(n, e.code)))); next.listen(n, HOST, resolve); });
    try { ports.set(n); } catch (e) { next.close(); throw new Error(`The port could not be saved: ${e.message}`); }
    next.removeAllListeners('error'); next.on('error', e => console.error(e.message));
    const old = server; server = next; PORT = n; setOrigins();
    console.log(`RoundHouse is running at http://${HOST}:${PORT}`);
    old.close(() => clearInterval(idle)); const idle = setInterval(() => old.closeIdleConnections(), 1000); idle.unref();
    for (const f of features) if (f.moved) { try { await f.moved(); } catch (e) { console.error(`Feature ${f.name}: ${e.message}`); } }
  } finally { moving = false; }
}
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use. RoundHouse may already be running: http://${HOST}:${PORT}` : e.message); process.exit(1); });
server.listen(PORT, HOST, async () => {
  console.log(`RoundHouse is running at http://${HOST}:${PORT}`);
  if (process.stdout.isTTY) console.log(`Open this link to sign in: http://${HOST}:${PORT}/#code=${newCode(600000)}\nIt works once, for 10 minutes. For a new link, run: npm run sign-in`);   // never into a log file (see launchKey)
  await runner.adopt(manifestOf);
  try { rescan(); } catch (e) { console.error('Library scan failed:', e.message); }
  loadFeatures();
  for (const f of features) if (f.ready) { try { await f.ready(); } catch (e) { console.error(`Feature ${f.name}: ${e.message}`); } }
});
process.on('uncaughtException', e => console.error('Unexpected error:', e));
