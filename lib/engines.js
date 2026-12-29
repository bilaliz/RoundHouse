// Engines are plug-ins: one JSON file each. A file says where the program is, which model formats it takes and how to
// start it; every other option is read from the program's own --help and cached.
// Two folders: engines/ beside the app holds the ones that ship with it (never written to), and engines/ in the data
// folder holds the user's own and their changes to shipped ones. A user file with a shipped id replaces it.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { parseHelp } = require('./helpparse');
const platform = require('./platform');
const envpolicy = require('./envpolicy');

const ROOT = platform.ROOT;
const ENGINE_DIR = process.env.ROUNDHOUSE_ENGINES ? path.resolve(platform.expand(process.env.ROUNDHOUSE_ENGINES)) : path.join(ROOT, 'engines');   // another folder for a test copy
const DATA = platform.DATA;                                 // per system: see lib/platform.js
const USER_DIR = process.env.ROUNDHOUSE_USER_ENGINES ? path.resolve(platform.expand(process.env.ROUNDHOUSE_USER_ENGINES)) : path.join(DATA, 'engines');
const HIDDEN = path.join(USER_DIR, 'removed.json');          // shipped plug-ins the user removed
const CACHE_DIR = path.join(DATA, 'options');

const expand = platform.expand;

// Spec section 9: "platforms" says which systems a plug-in is for (missing means both), and a "windows" or "linux" block
// replaces whole top-level fields on that system. Returns null for a plug-in that is not for this system.
const FIXED = new Set(['id', 'platforms', 'kind', 'windows', 'linux', 'mac']);
function forThisSystem(m) {
  if (m.platforms != null) {
    const list = (Array.isArray(m.platforms) ? m.platforms : [m.platforms]).map(x => String(x).toLowerCase());
    if (!list.includes(platform.OS)) return null;
  }
  // a Mac takes a "mac" block, else the "linux" one: both are Unix systems with the same paths and shells
  const own = m[platform.OS] || (platform.OS === 'mac' ? m.linux : null);
  if (own && typeof own === 'object' && !Array.isArray(own)) for (const [k, v] of Object.entries(own)) if (!FIXED.has(k)) m[k] = v;
  delete m.windows; delete m.linux; delete m.mac;
  return m;
}

// A plug-in file as read from disk, made safe to use: every list the core reads is a list, whatever the file says.
// Returns null when the plug-in is not for this system.
function normalize(m, f) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error('The file does not hold one engine description.');
  const raw = JSON.parse(JSON.stringify(m));                // the file as written, for the editor, before this system's block is applied
  if (!forThisSystem(m)) return null;
  Object.defineProperty(m, 'raw', { value: raw, enumerable: false });
  m.id = String(m.id || path.basename(f, '.json')); m.fileName = f;
  m.name = String(m.name || m.id);
  m.kind = m.kind === 'service' ? 'service' : 'process';
  for (const k of ['formats', 'command', 'managed', 'featured', 'options', 'logFiles']) if (!Array.isArray(m[k])) m[k] = [];
  m.formats = m.formats.map(x => String(x).toLowerCase().replace(/^\./, ''));
  if (m.help != null && !Array.isArray(m.help)) delete m.help;
  if (m.kind === 'service' && (!m.service || typeof m.service !== 'object')) throw new Error('This service engine has no "service" section.');
  if (m.kind === 'service') checkDriver(m.service);
  if (m.driver != null && (m.kind === 'service' || !DRIVERS.includes(m.driver))) throw new Error(m.kind === 'service' ? 'Its "driver" belongs in its "service" section.' : `Its "driver" names "${m.driver}", which RoundHouse does not have. It has: ${DRIVERS.join(', ')}.`);
  checkAdapter(m);
  if (m.kind === 'process' && !m.command.length) throw new Error('This engine has no start command.');
  if (m.engineDir != null && (!Array.isArray(m.engineDir) || !m.engineDir.length || !m.engineDir.every(x => typeof x === 'string' && x.trim() && !/^([\\/]|[A-Za-z]:)|(^|[\\/])\.\.([\\/]|$)/.test(x)))) throw new Error('Its "engineDir" must list files inside the engine\'s own folder, such as ["serve/server.py"].');
  if (m.modelSetup != null) { if (m.kind === 'service') delete m.modelSetup; else checkModelSetup(m.modelSetup); }
  if (m.verified != null) checkVerified(m.verified);
  { const why = require('./oneclick').checkInstall(m.install); if (why) throw new Error(why); }   // spec section 1: "install.manual"
  if (m.imports != null) checkImports(m);
  checkSettingsFields(m);
  return m;
}
// Spec section 32: "imports", an engine that runs a file of one format only through a folder its own import makes from
// it once, at a place named from the file ({model_dir}/{model_base}.colibri). The import is a model step of the plug-in's
// install steps, run for that file ("Set up this model"); until the folder is there, Start says so (409, as section 23).
function checkImports(m) {
  const i = m.imports;
  const bad = why => { throw new Error(`Its "imports" ${why}`); };
  if (!i || typeof i !== 'object' || Array.isArray(i)) bad('must be an object: { "formats": ["gguf"], "as": "{model_dir}/{model_base}.x", "has": "a file the import writes" }.');
  if (m.kind === 'service') bad('is for engines RoundHouse starts itself, not services.');
  if (m.modelSetup != null) bad('cannot be used with "modelSetup".');
  if (!Array.isArray(i.formats) || !i.formats.length || !i.formats.every(x => typeof x === 'string' && m.formats.includes(x.toLowerCase()))) bad('must list in "formats" the formats it imports, each one of the plug-in\'s own "formats".');
  if (typeof i.as !== 'string' || !/^\{model_dir\}[\\/]/.test(i.as) || /\.\.|[*?]/.test(i.as)) bad('needs "as": where the import puts its folder, beside the file, such as "{model_dir}/{model_base}.colibri".');
  if (typeof i.has !== 'string' || !/^[\w.-]+$/.test(i.has)) bad('needs "has": the name of a file the import writes into that folder, such as "gguf.json".');
  if (i.how != null && typeof i.how !== 'string') bad('may give "how" only as a few words saying how to import by hand.');
}
// For a model the plug-in's "imports" covers: { folder, ready } (ready when the import's file is in the folder), else null.
function importOf(m, model) {
  const i = m && !m.broken && m.imports; if (!i || !model || !model.file) return null;
  if (!i.formats.map(x => String(x).toLowerCase()).includes(String(model.format || '').toLowerCase())) return null;
  const folder = path.resolve(fill(i.as, modelVars(model)));
  return { folder, ready: fs.existsSync(path.join(folder, i.has)) };
}
// Spec section 36: "adapter", the part of RoundHouse that speaks a process engine's own interface, and "ownModel", the
// one model such an engine downloads itself, listed in the library without a file.
function checkAdapter(m) {
  if (m.adapter != null) {
    const { names } = require('./adapters');
    if (m.kind === 'service') throw new Error('Its "adapter" is for engines RoundHouse starts itself; a service has "service.driver".');
    if (!names.includes(m.adapter)) throw new Error(`Its "adapter" names "${m.adapter}", which RoundHouse does not have. It has: ${names.join(', ')}.`);
  }
  if (m.ownModel != null) {
    const o = m.ownModel; const text = s => typeof s === 'string' && s.trim();
    if (m.kind === 'service' || !o || typeof o !== 'object' || Array.isArray(o) || !text(o.name) || !text(o.note) || (o.repo != null && !text(o.repo)) || !m.formats.length) throw new Error('Its "ownModel" must be { "name", "note", "repo"? } on an engine RoundHouse starts: the model\'s name, and what the first start downloads, how much and from where.');
  }
}
// Spec section 30: a service RoundHouse only attaches to ("attach": true, no program of its own) and one whose own
// interface needs code in RoundHouse ("driver", one of DRIVERS: lib/comfy for ComfyUI). Spec section 35: a process
// plug-in may name a "driver" too, for a copy of such a program that RoundHouse starts and stops itself.
const DRIVERS = ['comfyui'];
function checkDriver(s) {
  if (s.attach != null && s.attach !== true) throw new Error('Its "service.attach" must be true (RoundHouse uses the service where it runs and never starts it) or left out.');
  if (s.driver != null && !DRIVERS.includes(s.driver)) throw new Error(`Its "service.driver" names "${s.driver}", which RoundHouse does not have. It has: ${DRIVERS.join(', ')}.`);
  if (s.driver != null && s.attach !== true) throw new Error('A service with a "driver" must say "attach": true. For a copy RoundHouse starts itself, make a process plug-in with "driver" beside its "command" (spec section 35).');
  if (s.address && s.address.loopback != null && s.address.loopback !== true) throw new Error('Its "service.address.loopback" must be true or left out.');
}
// Spec section 26: "noOptions", "helpStamp", and a featured entry's own "type" and "choices"; section 27: "answers".
const TYPES = new Set(['bool', 'number', 'text', 'path', 'enum']);
function checkSettingsFields(m) {
  if (m.noOptions != null && (typeof m.noOptions !== 'string' || !m.noOptions.trim())) throw new Error('Its "noOptions" must be one sentence saying why there is nothing to set at start.');
  if (m.does != null) { const why = require('../public/features/kinds.js').check(m.does); if (why) throw new Error(`Its "does" ${why}`); }   // section 44
  if (m.ranges != null) { const why = require('./ranges').checkPlugin(m.ranges); if (why) throw new Error(`Its "ranges" ${why}`); }   // section 41
  if (m.usual != null) { const why = require('./usual').checkPlugin(m.usual); if (why) throw new Error(`Its "usual" ${why}`); }   // section 42
  if (m.answers != null) { const why = require('./answers').checkPlugin(m.answers); if (why) throw new Error(`Its "answers" ${why}`); }
  if (m.responses != null && m.responses !== 'native') throw new Error('Its "responses" must be "native" (its own /v1/responses is used as it is) or left out.');   // section 27
  // section 31: "voices", where the engine lists its voices for speech
  if (m.voices != null) {
    const v = m.voices; const dotted = x => x == null || (typeof x === 'string' && /^[\w-]+(\.[\w-]+)*$/.test(x));
    if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.http !== 'string' || !/^GET \/[\w./-]*$/.test(v.http) || !dotted(v.list) || !dotted(v.id) || !dotted(v.default) || Object.keys(v).some(k => !['http', 'list', 'id', 'default'].includes(k)))
      throw new Error('Its "voices" must be { "http": "GET /path", "list", "id", "default" }: where the engine lists its voices, and dotted paths to the list, to a voice\'s name in it and to the default voice.');
  }
  // section 31: "pictures", how the engine takes the Try page's picture settings
  if (m.pictures != null) { const why = require('../public/features/media-pictures.js').check(m.pictures); if (why) throw new Error(`Its "pictures" ${why}`); }
  // section 34: "videos", how the engine makes a video
  if (m.videos != null) { const why = require('../public/features/media-videos.js').check(m.videos); if (why) throw new Error(`Its "videos" ${why}`); }
  // section 28: "roles" and "readback"
  const R = require('./roles');
  if (m.roles != null) {
    const why = R.checkPlugin(m.roles, m.kind === 'service'); if (why) throw new Error(`Its "roles" ${why}`);
    if (m.kind !== 'service' && Object.entries(m.roles).some(([k, v]) => k !== 'why' && v && typeof v === 'object' && v.read != null)) throw new Error('Its "roles" has a "read", which only a service engine can have.');
    const keys = new Set(((m.modelSetup && m.modelSetup.settings && m.modelSetup.settings.items) || []).map(it => it && it.key).filter(Boolean));
    for (const [k, v] of Object.entries(m.roles)) if (v && typeof v === 'object' && v.setting && k !== 'why' && !keys.has(v.setting)) throw new Error(`Its "roles" points "${k}" at the setting "${v.setting}", which its "modelSetup.settings" does not list.`);
  }
  if (m.readback != null) { const why = m.kind === 'service' ? 'belongs in its "service" section for a service engine.' : R.checkReadback(m.readback, false); if (why) throw new Error(`Its "readback" ${why}`); }
  if (m.kind === 'service' && m.service && m.service.readback != null) { const why = R.checkReadback(m.service.readback, true); if (why) throw new Error(`Its "service.readback" ${why}`); }
  if (m.kind === 'service' && m.service && m.service.wide != null) { const why = checkWide(m.service.wide); if (why) throw new Error(`Its "service.wide" ${why}`); }
  if (m.kind === 'service' && m.service) { const why = checkWait(m.service); if (why) throw new Error(`Its "service" ${why}`); }
  // section 28.1: a service's load settings may say where their value goes ("key", dotted for inside an object) and
  // that the service also wants them in every request ("everyRequest")
  for (const o of m.options) {
    if (!o || typeof o !== 'object') continue;
    if (o.place === 'env' && (m.kind === 'service' || !/^[A-Z][A-Z0-9_]*$/.test(String(o.flag)) || (o.aliases || []).length)) throw new Error(`Its option "${o.flag}" has "place": "env", which needs the variable's name in capitals as its flag, on an engine RoundHouse starts.`);
    if (o.key != null && (typeof o.key !== 'string' || !/^[\w-]+(\.[\w-]+)*$/.test(o.key))) throw new Error(`Its option "${o.flag}" has a "key" that must be a field name, or a dotted path such as "options.num_ctx".`);
    if (o.everyRequest != null && (m.kind !== 'service' || o.everyRequest !== true || String(o.key || o.flag).includes('.'))) throw new Error(`Its option "${o.flag}" has "everyRequest", which only a service's option with a plain field name can have, set to true.`);
  }
  // section 29: "live", what a running instance can change
  if (m.live != null) { const why = require('./live').checkPlugin(m.live, m); if (why) throw new Error(`Its "live" ${why}`); }
  // section 40: "presets", what the engine adds to the four ready-made presets
  if (m.presets != null) { const why = require('./startpresets/field').check(m.presets, m); if (why) throw new Error(`Its "presets" ${why}`); }
  // "complete" (spec section 38): the command that shows the installed program runs, where its help and version cannot
  if (m.complete != null && (typeof m.complete !== 'object' || !Array.isArray(m.complete.command) || !m.complete.command.length || !m.complete.command.every(a => typeof a === 'string') || (m.complete.container != null && !/^[A-Za-z0-9][\w.-]{0,100}$/.test(m.complete.container)) || (m.complete.timeoutSec != null && !(m.complete.timeoutSec > 0)))) throw new Error('Its "complete" must be { "command": ["{exe}", …], "timeoutSec" }: a command that runs the installed program and ends with 0 when it works.');
  if (m.ffmpeg != null) { const why = require('./media').problem(m.ffmpeg); if (why) throw new Error(`Its "ffmpeg" ${why}`); }
  if (m.helpStamp != null && (!Array.isArray(m.helpStamp) || !m.helpStamp.length || !m.helpStamp.every(a => typeof a === 'string'))) throw new Error('Its "helpStamp" must be a command, such as ["image", "inspect", "--format", "{{.Id}}", "vllm/vllm-openai:latest"].');
  for (const f of m.featured) {
    if (!f || typeof f !== 'object') continue;
    if (f.type != null && !TYPES.has(f.type)) throw new Error(`Its featured "${f.flag}" has a type RoundHouse does not know: ${f.type}. Use bool, number, text, path or enum.`);
    if (f.choices != null && (!Array.isArray(f.choices) || !f.choices.length || !f.choices.every(c => typeof c === 'string' || typeof c === 'number'))) throw new Error(`Its featured "${f.flag}" must list its "choices" as values, such as ["auto", "fp8"].`);
  }
}
// Spec section 28.1: a service's own settings for all its models, which RoundHouse shows and never changes.
// { "how": text, or { "windows", "linux", "mac" } (each may say {name}), "settings": [{ "name", "label", "hint"? }],
// "perModel": true when the service keeps them for each model rather than for all its models }.
function checkWide(w) {
  if (!w || typeof w !== 'object' || Array.isArray(w)) return 'must be an object with "how" and, if it lists more settings, "settings".';
  const text = s => typeof s === 'string' && s.trim();
  if (!(text(w.how) || (w.how && typeof w.how === 'object' && !Array.isArray(w.how) && Object.keys(w.how).length && Object.entries(w.how).every(([k, v]) => ['windows', 'linux', 'mac'].includes(k) && text(v))))) return 'needs "how": one plain sentence on how a person changes these settings themselves, or one for each of "windows", "linux" and "mac".';
  if (w.perModel != null && typeof w.perModel !== 'boolean') return 'has "perModel", which must be true (the service keeps these for each model) or false.';
  if (w.settings != null && (!Array.isArray(w.settings) || !w.settings.every(s => s && typeof s === 'object' && text(s.name) && text(s.label) && (s.hint == null || text(s.hint)) && Object.keys(s).every(k => ['name', 'label', 'hint'].includes(k))))) return 'has "settings" that must each give a "name" (such as "OLLAMA_FLASH_ATTENTION"), a plain "label" and, if wanted, a "hint".';
  return null;
}
// Spec section 7: "where" and "failed" on "models"/"loaded" (dotted path -> exact value), "failedReason", and "waitSec" on
// "load" (it asks "loaded" once a second until the model is listed).
function checkWait(S) {
  const pairs = v => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length
    && Object.entries(v).every(([k, x]) => /^[\w-]+(\.[\w-]+)*$/.test(k) && ['string', 'number', 'boolean'].includes(typeof x));
  for (const which of ['models', 'loaded']) {
    const a = S[which]; if (!a || typeof a !== 'object') continue;
    for (const k of ['where', 'failed']) if (a[k] != null && !pairs(a[k])) return `"${which}.${k}" must map dotted paths to the exact value they hold, such as { "state": "ready" }.`;
    if (a.failed != null && which !== 'loaded') return `"${which}" has "failed", which only "loaded" can have.`;
    if (a.failedReason != null && (a.failed == null || typeof a.failedReason !== 'string' || !/^[\w-]+(\.[\w-]+)*$/.test(a.failedReason))) return `"${which}.failedReason" must be the dotted path of the service's own reason, beside "failed".`;
  }
  const w = S.load && S.load.waitSec;
  if (w != null && (!Number.isInteger(w) || w < 1 || w > 3600 || !S.loaded)) return '"load.waitSec" must be a whole number of seconds from 1 to 3600, with a "loaded" action to ask.';
  return null;
}
// Spec section 25: when RoundHouse ran this engine for real, on which version, and what was done.
// false: written from the engine's source and never run by RoundHouse.
function checkVerified(v) {
  if (v === false) return;
  const ok = v && typeof v === 'object' && !Array.isArray(v) && typeof v.on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.on)
    && ['version', 'what'].every(k => typeof v[k] === 'string' && v[k].trim());
  if (!ok) throw new Error('Its "verified" must be false (written from the engine\'s source, never run), or say when RoundHouse ran the engine ("on": "2026-12-20"), on which version ("version") and what was done ("what").');
}
// Spec section 25: "Not yet run by RoundHouse", and never picked for a one-click start, until a model has started with it
// on this computer (proof): a plug-in that says "verified": false (written from the engine's source), and one with no
// "verified" that starts a model through another program's own files ("modelSetup", "engineDir"). "verified": false
// labels a service too (Magnitude); a service with no "verified" is never labelled, since it reads no such files.
const unverified = (m, proven) => !!(m && !m.broken && !proven
  && (m.verified === false || (m.kind !== 'service' && m.verified == null && (m.modelSetup || m.engineDir))));
// Spec section 23. A wrong "modelSetup" would let every model start unchecked, or none: the plug-in is shown as broken
// with the reason instead.
function checkModelSetup(s) {
  const bad = why => { throw new Error(`Its "modelSetup" ${why}`); };
  if (!s || typeof s !== 'object' || Array.isArray(s)) bad('must be an object.');
  const configs = Array.isArray(s.configs) ? s.configs : [s.configs];
  if (!configs.length || !configs.every(c => typeof c === 'string' && c.trim())) bad('needs "configs": the settings files to look in, such as "{exe_dir}/../../maya-*.json".');
  if (!Array.isArray(s.names) || !s.names.length || !s.names.every(n => typeof n === 'string' && n.trim())) bad('needs "names": where a settings file names its model, such as "arg:--model" or "{installer.gguf}".');
  for (const n of s.names) {
    if (n.startsWith('arg:') ? !/^arg:-{1,2}[\w-]+$/.test(n) : !/\{[\w-]+(?:\.[\w-]+)*\}/.test(n)) bad(`has a name RoundHouse cannot read: "${n}". Use "arg:--flag" or a template such as "{installer.model_dir}".`);
  }
  for (const k of ['skip', 'base', 'how', 'setupLog']) if (s[k] != null && typeof s[k] !== 'string') bad(`"${k}" must be text.`);
  // a "*" only in the file name: a wildcard folder would make RoundHouse walk other folders on every library answer
  for (const c of configs) if (c.split(/[\\/]+/).slice(0, -1).some(part => part.includes('*'))) bad(`"configs" may have "*" only in the file name, not in a folder: ${c}`);
  if (s.warnings != null && (!Array.isArray(s.warnings) || !s.warnings.every(w => w && typeof w === 'object' && typeof w.has === 'string' && /^[\w-]+(\.[\w-]+)*$/.test(w.has) && typeof w.say === 'string' && w.say.trim()))) {
    bad('"warnings" must list { "has": "a setting, such as api_key", "say": "the sentence shown" }.');
  }
  if (s.skip) { try { new RegExp(s.skip); } catch { bad(`"skip" is not a pattern RoundHouse can read: ${s.skip}`); } }
  if (s.settings != null) {                                 // what the settings file holds, shown read-only
    const items = s.settings && Array.isArray(s.settings.items) ? s.settings.items : null;
    if (!items) bad('"settings" must have "items": the values to show, such as { "key": "context", "label": "Context length", "read": "arg:--max-context" }.');
    const READ = /^(?:arg:-{1,2}[\w-]+|\{[\w-]+(?:\.[\w-]+)*\})$/;
    const FIELDS = require('./answers').FIELDS;
    for (const it of items) {
      if (!it || typeof it !== 'object' || typeof it.read !== 'string' || !READ.test(it.read)) bad(`"settings" has an item RoundHouse cannot read: ${JSON.stringify(it && it.read)}. Use "arg:--flag" or "{dotted.path}".`);
      if (it.answer != null) { if (!Object.prototype.hasOwnProperty.call(FIELDS, it.answer)) bad(`"settings" names an answer setting RoundHouse does not have: ${it.answer}.`); continue; }
      if (typeof it.key !== 'string' || !it.key || typeof it.label !== 'string' || !it.label.trim()) bad('"settings" items need a "key" and a plain "label".');
      for (const k of ['unit', 'hint', 'type']) if (it[k] != null && typeof it[k] !== 'string') bad(`"settings" item "${it.key}": "${k}" must be text.`);
    }
  }
}

// The files are read at most once every two seconds; the gateway asks for the list on every request. Each call still
// gets its own objects, parsed afresh, so a caller that changes one does not change it for the next.
let readCache = null;
const LOAD_TTL = 2000;
let clock = () => Date.now();                             // the tests set their own (setClock), so no test waits two seconds
function readDir(dir, source) {
  let files = []; try { files = fs.readdirSync(dir); } catch { /* no folder yet */ }
  return files.filter(f => f.endsWith('.json') && f !== 'removed.json').map(f => {
    try { return { f, source, text: fs.readFileSync(path.join(dir, f), 'utf8').replace(/^\uFEFF/, '') }; }   // a byte-order mark (Notepad) is not an error
    catch (e) { return { f, source, error: e.message }; }
  });
}
function readAll() {
  if (readCache && clock() - readCache.at < LOAD_TTL) return readCache;
  let hidden = []; try { hidden = JSON.parse(fs.readFileSync(HIDDEN, 'utf8')); } catch { /* none removed */ }
  const byId = new Map();
  for (const x of readDir(ENGINE_DIR, 'shipped')) byId.set(path.basename(x.f, '.json'), x);
  for (const x of readDir(USER_DIR, 'yours')) byId.set(path.basename(x.f, '.json'), { ...x, replaces: byId.has(path.basename(x.f, '.json')) });
  for (const id of Array.isArray(hidden) ? hidden : []) { const x = byId.get(id); if (x && x.source === 'shipped') byId.delete(id); }
  return (readCache = { at: clock(), files: [...byId.values()] });
}
const forgetLoad = () => { readCache = null; };
function load() {
  const list = [];
  for (const x of readAll().files) {
    try {
      if (x.error) throw new Error(x.error);
      const m = normalize(JSON.parse(x.text), x.f);
      if (m) { Object.defineProperty(m, 'source', { value: x.source, enumerable: false }); if (x.replaces) Object.defineProperty(m, 'replacesShipped', { value: true, enumerable: false }); list.push(m); }
    } catch (e) { list.push({ id: path.basename(x.f, '.json'), name: x.f, kind: 'process', fileName: x.f, broken: `This engine file could not be read: ${e.message}`, formats: [], command: [], featured: [], options: [], managed: [] }); }
  }
  return list.sort((a, b) => (a.order ?? 50) - (b.order ?? 50) || String(a.name).localeCompare(String(b.name)));
}
// Whether a plug-in file with this id exists, for any system: a new engine must not overwrite one for the other system.
const fileTaken = id => fs.existsSync(path.join(ENGINE_DIR, `${id}.json`)) || fs.existsSync(path.join(USER_DIR, `${id}.json`));

const onPath = platform.onPath;

// The program to run: the path the user set, else an environment variable, else the first candidate that exists.
// On Linux a Windows-only candidate (C:\…, *.exe) simply does not exist, so it is passed over.
function resolveExe(m, settings = {}) {
  // a service RoundHouse only attaches to has no program: its plug-in file stands in for it (spec section 30)
  if (m && m.kind === 'service' && m.service && m.service.attach === true) return m.fileName || null;
  const tryPath = p => { if (!p) return null; const x = expand(p); if (/[\\/]/.test(x)) return fs.existsSync(x) ? path.resolve(x) : null; return onPath(x); };
  if (settings.exe) return tryPath(settings.exe);
  const ex = m.executable || {};
  for (const v of ex.env || []) { const p = tryPath(process.env[v]); if (p) return p; }
  for (const c of ex.candidates || []) { const p = tryPath(c); if (p) return p; }
  return null;
}

// {name} is a template value; {name.a.b} reads inside an object value (spec section 16: {service_entry.model_format}).
// A name that is not known is left as written.
const VAR = /\{(\w+(?:\.[\w-]+)*)\}/g;
const lookup = (vars, dotted) => dotted.split('.').reduce((o, k) => (o != null && typeof o === 'object' ? o[k] : undefined), vars);
const fill = (s, vars) => String(s).replace(VAR, (all, k) => {
  if (k in vars) return vars[k];
  if (!k.includes('.') || !(k.split('.')[0] in vars)) return all;
  const v = lookup(vars, k);
  return v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
});
// "engineDir" (spec section 24): the files that mark the engine's own folder, such as ["serve/server.py", "maya.py"].
// The folder is found by walking up from the program's folder to the first one that holds all of them, so a plug-in
// does not depend on how deep the program sits (.venv\Scripts\python.exe, or an embedded python\python.exe). Given as
// {engine_dir}; null when the plug-in names no markers or none of the folders holds them. Kept for 10 seconds.
const homes = new Map();
function engineDir(m, exe) {
  const marks = m && Array.isArray(m.engineDir) ? m.engineDir.filter(x => typeof x === 'string' && x) : [];
  if (!marks.length || !exe) return null;
  const key = `${exe}|${marks.join('|')}`; const c = homes.get(key);
  if (c && Date.now() - c.at < 10000) return c.dir;
  let dir = path.dirname(path.resolve(exe)), found = null;
  for (let i = 0; i < 12; i++) {
    if (marks.every(x => fs.existsSync(path.join(dir, ...x.split(/[\\/]/))))) { found = dir; break; }
    const up = path.dirname(dir); if (up === dir) break; dir = up;
  }
  homes.set(key, { at: Date.now(), dir: found }); if (homes.size > 200) homes.delete(homes.keys().next().value);
  return found;
}
// The {exe} values (spec section 3). With the plug-in: also {engine_dir} when its markers are found; when they are not,
// {engine_dir} stays as written, so a command that needs it shows what is missing.
const exeVars = (exe, m) => { const d = m ? engineDir(m, exe) : null; return { exe, exe_dir: path.dirname(exe), home: os.homedir(), ...(d ? { engine_dir: d } : {}) }; };

// E:\a\b as WSL sees it: /mnt/e/a/b. Paths that are not on a drive letter only get forward slashes.
// On Linux a path is already a Linux path, so {model_wsl} is {model} (spec section 9).
const toWsl = p => { const s = String(p || ''); if (!platform.WIN) return s; const d = s.match(/^([A-Za-z]):[\\/]?(.*)$/); return d ? `/mnt/${d[1].toLowerCase()}/${d[2].replace(/\\/g, '/')}`.replace(/\/$/, '') : s.replace(/\\/g, '/'); };
// Template values that come from the model (spec section 3).
// A container sees only the folder that is mounted into it. A model whose files are links (the Hugging Face cache
// links each file to a store beside it) needs the folder that holds the model AND what its links point to:
// {mount_dir} is that folder and {model_rel} is the model's path inside it. For plain files they are {model_dir}
// and {model_file}.
const mountCache = new Map();
function mountOf(file) {
  if (!file) return { dir: '', rel: '' };
  if (mountCache.has(file)) return mountCache.get(file);
  const plain = { dir: path.dirname(file), rel: path.basename(file) };
  let out = plain;
  try {
    const targets = []; let seen = 0;
    const walk = p => {
      if (++seen > 4000) return;
      const s = fs.lstatSync(p);
      if (s.isSymbolicLink()) { const t = fs.realpathSync(p); if (!t.toLowerCase().startsWith(path.resolve(file).toLowerCase() + path.sep)) targets.push(t); }
      else if (s.isDirectory()) for (const n of fs.readdirSync(p)) walk(path.join(p, n));
    };
    walk(file);
    if (targets.length) {
      let common = path.dirname(path.resolve(file)).split(path.sep);
      for (const t of targets) { const parts = path.dirname(t).split(path.sep); let i = 0; while (i < common.length && i < parts.length && common[i].toLowerCase() === parts[i].toLowerCase()) i++; common = common.slice(0, i); }
      // never a whole drive or a top-level folder: that would hand the container far more than the model
      if (common.filter(Boolean).length >= 3) { const dir = common.join(path.sep); out = { dir, rel: path.relative(dir, path.resolve(file)).split(path.sep).join('/') }; }
    }
  } catch { out = plain; }
  mountCache.set(file, out); if (mountCache.size > 500) mountCache.delete(mountCache.keys().next().value);
  return out;
}
// {model_base}: the file's name without its extension and without the "-00001-of-00003" of a split model's first part
const baseOf = name => String(name || '').replace(/-\d{5}-of-\d{5}(\.[^.\\/]+)$/i, '$1').replace(/\.(gguf|safetensors|bin)$/i, '');
function modelVars(model) {
  const file = model.file || '', dir = file ? path.dirname(file) : '';
  const mount = mountOf(file);
  return { model: file, model_dir: dir, model_name: model.name, model_file: file ? path.basename(file) : model.name, model_base: baseOf(file ? path.basename(file) : model.name), mount_dir: mount.dir, model_rel: mount.rel,
    model_wsl: toWsl(file), model_dir_wsl: toWsl(dir), model_repo: model.repo || model.name };
}

// A plug-in's "env" for its helper commands (help, version, detect), so they run the way the engine itself is started
// (a Python engine that needs PYTHONUTF8 to print its help, for instance). Only values that need no model are kept.
function helperEnv(m, exe) {
  const out = envpolicy.engineEnv(m); const vars = exeVars(exe, m);
  for (const [k, v] of Object.entries(m.env && typeof m.env === 'object' ? m.env : {})) {
    const val = fill(v, vars); if (/\{\w+\}/.test(val)) continue;
    if (!k.endsWith('+')) { out[k] = val; continue; }
    const name = k.slice(0, -1); const have = Object.keys(process.env).find(x => x.toLowerCase() === name.toLowerCase()) || name;
    out[have] = [path.normalize(val), process.env[have]].filter(Boolean).join(path.delimiter);
  }
  return m && m.ffmpeg ? require('./media').addTo(out, m, exe) : out;
}
// ---- WSL: RoundHouse never starts it just to look ----
// Every check of an engine that runs inside WSL (is it installed, its version, its options) goes through wsl.exe, and
// wsl.exe starts WSL's Linux system when it is off. So while the distribution a command is for is not running, the last
// answer that command gave is used instead, kept on disk across restarts. The command runs for real when WSL is already
// running, when there is no answer yet, and when it is asked for (Check again, saving an engine's settings, an update).
// Starting a model is not affected: that goes through the runner, not here.
const WSL_ANSWERS = path.join(DATA, 'wsl-answers.json');
let answers = null; let saveTimer = null;
const loadAnswers = () => { if (!answers) { try { answers = JSON.parse(fs.readFileSync(WSL_ANSWERS, 'utf8')) || {}; } catch { answers = {}; } } return answers; };
const saveAnswers = () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(`${WSL_ANSWERS}.tmp`, JSON.stringify(answers)); fs.renameSync(`${WSL_ANSWERS}.tmp`, WSL_ANSWERS); } catch (e) { console.error('WSL answers not saved:', e.message); } }, 500);
  if (saveTimer.unref) saveTimer.unref();
};
const isWsl = exe => platform.WIN && /^wsl(\.exe)?$/i.test(path.basename(String(exe || '')));
const decode = b => { if (!b || !b.length) return ''; let z = 0; for (let i = 1; i < Math.min(b.length, 200); i += 2) if (b[i] === 0) z++; return (z > 20 ? b.toString('utf16le') : b.toString('utf8')).replace(/\0/g, ''); };
let wslState = { at: 0, pending: null, value: null };
// which distributions are running, and the default one; asking does not start anything
function wslDistros() {
  if (wslState.value && Date.now() - wslState.at < 5000) return Promise.resolve(wslState.value);
  if (wslState.pending) return wslState.pending;
  wslState.pending = new Promise(resolve => execFile('wsl.exe', ['-l', '-v'], { windowsHide: true, timeout: 8000, encoding: 'buffer' }, (e, out) => {
    const running = new Set(); let def = null;
    for (const l of decode(out).split(/\r?\n/)) {
      const m = l.match(/^\s*(\*)?\s*(\S+)\s+(Running|Stopped|Installing|Converting|Uninstalling)\b/i); if (!m) continue;
      if (m[1]) def = m[2]; if (/^running$/i.test(m[3])) running.add(m[2].toLowerCase());
    }
    const value = { running, def, known: !e || running.size > 0 || !!def };
    wslState = { at: Date.now(), pending: null, value }; resolve(value);
  }));
  return wslState.pending;
}
async function wslAwake(args) {
  const d = await wslDistros(); if (!d.known) return true;              // cannot tell: behave as before
  const i = args.findIndex(a => a === '-d' || a === '--distribution');
  const target = i >= 0 ? args[i + 1] : d.def;
  return target ? d.running.has(String(target).toLowerCase()) : d.running.size > 0;
}
async function run(exe, args, cwd, ms = 25000, env, { wake = false } = {}) {
  if (!isWsl(exe)) return runNow(exe, args, cwd, ms, env);
  const k = JSON.stringify(args); const saved = loadAnswers()[k];
  if (!wake && saved && !(await wslAwake(args))) return { ...saved, remembered: true };
  const r = await runNow(exe, args, cwd, ms, env);
  // kept whenever the command itself ran (any exit code); not when wsl.exe could not run or the command timed out
  if (r.code !== -1) { answers[k] = { text: r.text.slice(0, 400000), stdout: r.stdout.slice(0, 400000), stderr: r.stderr.slice(0, 20000), code: r.code, error: r.error, failed: r.failed, at: Date.now() }; saveAnswers(); }
  return r;
}
// A batch file (.bat, .cmd: colibri's coli.cmd) is run by cmd.exe, as Windows itself runs it (Node refuses to run one
// directly). cmd.exe acts on & | < > ^ % ! even inside quotes, so a path or an argument holding one is refused, as the
// install step "run" and a start refuse it (lib/platform.js, batchProblem).
function runNow(exe, args, cwd, ms = 25000, env) {
  if (platform.WIN && platform.isBatch(exe)) {
    const bad = platform.batchProblem(exe, args);
    if (bad !== null) return Promise.resolve({ text: '', stdout: '', stderr: '', code: -1, failed: true, error: `${path.basename(exe)} is a batch file, which cannot be given "${bad}" safely: it contains one of & | < > ^ % !.` });
    return runNow(process.env.ComSpec || 'cmd.exe', ['/d', '/c', exe, ...(args || [])], cwd, ms, env);
  }
  return new Promise(resolve => {
    // a file that is no program (damaged, half downloaded) makes Node throw here on Windows instead of answering
    const never = e => resolve({ text: '', stdout: '', stderr: '', code: -1, failed: true, error: e.message });
    try { execFile(exe, args, { cwd, timeout: ms, windowsHide: true, maxBuffer: 16 << 20, encoding: 'utf8', env: { ...envpolicy.engineEnv(null), ...(env || {}) } },   // never RoundHouse's whole environment (lib/envpolicy.js)
      (err, stdout, stderr) => resolve({ text: `${stdout || ''}\n${stderr || ''}`, stdout: stdout || '', stderr: stderr || '', code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, error: err ? err.message : null, failed: !!err && !stdout && !stderr, ...(err && err.killed ? { timedOut: true } : err && err.signal ? { signal: err.signal } : {}) })); } catch (e) { never(e); }
  });
}
// One help run, shared by its two readers: the settings (readOptions) and the install's self-check (lib/installcheck.js).
// Whichever asks second within a minute gets the first one's answer once, so an engine that takes ten seconds to list its
// settings is not run twice for one page. The same reader asking again, or a check the person asked for, runs it again.
const helpRuns = new Map();
function helpRun(m, exe, args, cwd, ms, env, { wake = false, by = 'settings' } = {}) {
  const key = JSON.stringify([m.id, exe, args, cwd]); const c = helpRuns.get(key);
  if (c && c.by !== by && !wake && by !== 'install' && Date.now() - c.at < 60000) { helpRuns.delete(key); return c.p; }
  const p = run(exe, args, cwd, ms, env, { wake }); const mine = { p, by, at: Date.now() };
  helpRuns.set(key, mine); setTimeout(() => { if (helpRuns.get(key) === mine) helpRuns.delete(key); }, 60000).unref();
  return p;
}
const countOptions = text => parseHelp(String(text || '')).length;
// The program of a command item: a path is used as given; a bare name ("wsl", "docker") is found on the PATH when run.
const programOf = p => (/[\\/]/.test(p) ? path.resolve(p) : p);

// "detect": the engine counts as installed only when this command exits with 0. Checked again after 5 minutes; the last
// answer is kept on disk, so an engine that was set up stays listed as installed after a restart while it is checked again.
const DETECT_FILE = path.join(DATA, 'detect-cache.json');
const detects = new Map();
try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(DETECT_FILE, 'utf8')))) if (v && typeof v.ok === 'boolean') detects.set(k, { at: 0, result: v }); } catch { /* none yet */ }
let detectSave = null;
const saveDetects = () => { clearTimeout(detectSave); detectSave = setTimeout(() => {
  const out = {}; for (const [k, c] of detects) if (c.result) out[k] = c.result;
  fs.promises.writeFile(DETECT_FILE, JSON.stringify(out)).catch(() => {});
}, 1000); detectSave.unref(); };
const wakeNext = new Set();                                 // engines whose next check was asked for (forgetDetect)
function detect(m, exe, force = false) {
  if (!m.detect || !Array.isArray(m.detect.command) || !m.detect.command.length) return Promise.resolve({ ok: true });
  const key = `${m.id}|${exe}`; const c = detects.get(key);
  const wake = force || wakeNext.delete(m.id);
  if (c && c.pending) return c.pending;
  if (!force && c && Date.now() - c.at < 5 * 60000) return Promise.resolve(c.result);
  const vars = { ...exeVars(exe, m), id: 'detect' };
  const [prog, ...args] = m.detect.command.map(a => fill(a, vars));
  const pending = run(programOf(prog), args, path.dirname(exe), Math.max(1, +m.detect.timeoutSec || 20) * 1000, helperEnv(m, exe), { wake }).then(r => {
    // a check that timed out or could not start says nothing new: an engine that passed before keeps its answer
    const result = r.code === -1 && c && c.result && c.result.ok ? c.result
      : { ok: r.code === 0, output: r.text.trim().slice(-400), ...(r.code > 0 ? { code: r.code } : {}), ...(r.code === -1 ? { timedOut: Math.max(1, +m.detect.timeoutSec || 20) } : {}) };
    detects.set(key, { at: Date.now(), result }); saveDetects(); return result;
  });
  detects.set(key, { at: c ? c.at : Date.now(), pending, result: c && c.result });
  return pending;
}
// "requires": files or folders the engine needs that are not the program itself (a Python environment beside it, a
// script its command names), each with the plain words shown when it is missing. Gives the first one missing, or null.
function missing(m, exe) {
  if (!exe) return null;
  for (const r of Array.isArray(m.requires) ? m.requires : []) {
    const item = typeof r === 'string' ? { path: r } : r;
    if (!item || typeof item.path !== 'string' || !item.path) continue;
    const p = path.resolve(path.dirname(exe), expand(fill(item.path, exeVars(exe, m))));
    if (!fs.existsSync(p)) return { path: p, why: item.why ? `${item.why} (${p} is missing.)` : `${m.name} needs ${p}, which is not there.` };
  }
  return null;
}
// What a failed detect says, in plain words: the plug-in's own "why", else the last line the command printed.
// Always a reason, in plain words: the page names the engine and says this, never only "not installed".
function detectProblem(m, d, exe) {
  if (!d || d.ok) return null;
  if (d.timedOut) return `Its check took longer than ${d.timedOut} second${d.timedOut === 1 ? '' : 's'}, so RoundHouse could not tell whether it works. Press Check again.`;
  const last = String(d.output || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).pop() || '';
  // win32.basename splits on both slashes, so a Windows path names its program on Linux too
  const prog = path.win32.basename(String(exe || '')).toLowerCase().replace(/\.exe$/, '');
  const where = prog === 'wsl' ? 'It is not set up inside WSL yet, or WSL is not running.'
    : prog === 'docker' ? 'Docker is not running, or the engine\'s Docker image is not downloaded yet.' : 'Its check did not pass.';
  return [m.detect && m.detect.why ? m.detect.why : where, last && `It said: ${last.slice(0, 240)}`].filter(Boolean).join(' ');
}
// What detect last said without waiting for it: undefined while the first check is still running.
const detectNow = (m, exe) => { if (!m.detect) return { ok: true }; const c = detects.get(`${m.id}|${exe}`); return c && c.result; };
// keep: a program whose check just passed (an update switching to its new copy keeps that answer, so the engine never
// shows as not installed while it is checked again)
const forgetDetect = (id, keep) => {
  const kept = keep ? new Set([`${id}|${keep}`, `${id}|${path.resolve(keep)}`]) : null;
  for (const k of detects.keys()) if (k.startsWith(`${id}|`) && !(kept && kept.has(k))) detects.delete(k);
  if (!keep) wakeNext.add(id); saveDetects();
};

// Files matching a pattern such as "%USERPROFILE%/.cache/basalt/*/engine.log" (* stands for one folder or file name).
// Used for an engine's own log files ("logFiles") and the settings files its setup writes ("modelSetup"). A pattern on
// a network share (\\host\share\...) starts from that share. limit: stop after that many files.
function globStart(pattern, win = platform.WIN) {
  const p = platform.expand(pattern);
  const unc = win && /^[\\/]{2}([^\\/?.][^\\/]*)[\\/]+([^\\/]+)/.exec(p);
  if (unc) return [`\\\\${unc[1]}\\${unc[2]}\\`, p.slice(unc[0].length).split(/[\\/]+/).filter(Boolean)];
  const parts = p.split(/[\\/]+/);
  return [parts[0] + (win ? '\\' : '/'), parts.slice(1)];
}
function glob(pattern, limit = Infinity) {
  const [start, parts] = globStart(pattern);
  let found = [start];
  parts.forEach((part, i) => {
    const next = []; const last = i === parts.length - 1;
    for (const dir of found) {
      if (last && next.length >= limit) break;
      if (!part.includes('*')) { const p = path.join(dir, part); if (fs.existsSync(p)) next.push(p); continue; }
      const re = new RegExp('^' + part.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, m => '\\' + m)).join('.*') + '$', 'i');
      try { for (const name of fs.readdirSync(dir)) { if (re.test(name)) next.push(path.join(dir, name)); if (last && next.length >= limit) break; } } catch { /* not a folder */ }
    }
    found = next;
  });
  return found;
}

// The folder to run the engine in: its "cwd" when that exists, else the program's own folder.
function cwdFor(m, exe, vars) {
  if (m.cwd) { const d = path.resolve(fill(m.cwd, vars)); try { if (fs.statSync(d).isDirectory()) return d; } catch { /* not there */ } }
  return path.dirname(exe);
}

// A static option from the plug-in, in the shape the help parser produces.
const staticOption = o => ({ aliases: [], section: 'General', desc: '', ...o, type: o.type || (o.choices ? 'enum' : 'text') });

// Every option the engine offers: read from its help text and merged with the plug-in's own "options" (those win).
// Cached until the program file, the plug-in's help, options or managed, or what its "helpStamp" prints change.
// A help run that failed (spec section 26) never replaces a good reading: the reason is kept beside it as "helpError"
// and the help is tried again after 10 minutes, or at once when the user presses Read settings again.
// one reading at a time per engine: a page that asks again while the help is still running joins the same reading
const reading = new Map();
const RETRY_MS = 10 * 60000;
function options(m, exe, force = false, now = Date.now()) {
  const key = `${m.id}|${exe}`;
  if (!force && reading.has(key)) return reading.get(key);
  const p = readOptions(m, exe, force, now).finally(() => { if (reading.get(key) === p) reading.delete(key); });
  reading.set(key, p); return p;
}

// What a help run prints when it did not reach the engine at all, and what the user can do about it. Kept short:
// anything else that stops before listing a setting is judged by its exit code (failedRun below).
const sentence = t => (/[.!?]$/.test(t) ? t : `${t}.`);
const lastLine = t => String(t || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).pop() || '';
const HELP_FAILURES = [
  { re: /failed to connect to the docker API|Cannot connect to the Docker daemon|error during connect|docker daemon is not running|dockerDesktopLinuxEngine/i,
    why: () => 'Docker is not running.', fix: () => `Start ${platform.WIN ? 'Docker Desktop' : 'Docker'}, then press Read settings again.` },
  { re: /Unable to find image .* locally|No such image/i,
    why: () => 'Its Docker image is not on this computer yet.', fix: () => 'RoundHouse does not download it just to read the settings. The first start downloads it; press Read settings again after that.' },
  { re: /'nvidia-smi' command not found|nvidia-smi: (command )?not found|could not select device driver .*capabilities: \[\[gpu\]\]/i,
    why: () => 'Its container could not reach the graphics card.', fix: () => 'Check that Docker can use the NVIDIA graphics card, then press Read settings again.' },
  { re: /not found inside WSL|There is no distribution with the supplied name|has no installed distributions/i,
    why: r => lastLine(r.text), fix: () => 'Then press Read settings again.' },
  // a Python without the engine's own package: "-m llama_cpp.server" with no llama_cpp installed
  { re: /No module named/, own: true,
    why: (r, m, exe, args) => `The Python RoundHouse found${exe ? ` (${exe})` : ''} does not have ${ownModule(r, args)} installed.`,
    fix: (r, m, exe, args) => `Choose the Python that has ${ownModule(r, args)} installed with Change location on the Engines page.` },
  { re: /Traceback \(most recent call last\):|No module named/, why: r => `Its Python stopped with an error: ${lastLine(r.text)}`, fix: () => 'A start will likely fail the same way.' },
];
// The engine's own package, when the help runs "-m package.module" and the Python says that package is missing.
function ownModule(r, args) {
  const i = (args || []).indexOf('-m'); if (i < 0 || !args[i + 1]) return null;
  const want = String(args[i + 1]).split('.')[0]; const gone = (String(r.text).match(/No module named '?([\w.]+)'?/) || [])[1] || '';
  return gone.split('.')[0] === want ? want : null;
}
const helpFailure = (r, args) => HELP_FAILURES.find(f => f.re.test(r.text) && (!f.own || ownModule(r, args)));
// Whether one help run failed, and why: it ran out of time, could not run, printed one of the failures above (and
// exited with an error or listed nothing), or exited with an error having listed nothing. null when it is a reading.
function failedRun(r, found, m, exe, args, ms) {
  const said = lastLine(r.text).slice(0, 240);
  if (r.timedOut) return { why: `It did not finish listing its settings within ${Math.round(ms / 1000)} seconds.`, fix: 'Press Read settings again.' };
  const known = helpFailure(r, args);
  if (known && (r.code !== 0 || !found)) return { why: sentence(known.why(r, m, exe, args).slice(0, 300)), fix: known.fix(r, m, exe, args) };
  if (r.code === -1) return { why: `The program could not be run: ${lastLine(r.error) || 'no reason given'}.`, fix: '' };
  if (r.code !== 0 && !found) return { why: sentence(`It stopped with exit code ${r.code} before listing any setting.${said ? ` It said: ${said}` : ''}`), fix: '' };
  return null;
}
// "helpStamp": a command whose output joins the cache key, so a changed Docker image or Python environment is read
// again. Run at most every 10 minutes; a stamp that fails is null and the cache key ignores it.
const stamps = new Map();
async function helpStampOf(m, exe, force, now) {
  if (!Array.isArray(m.helpStamp) || !m.helpStamp.length) return null;
  const key = `${m.id}|${exe}|${JSON.stringify(m.helpStamp)}`; const c = stamps.get(key);
  if (!force && c && now - c.at < RETRY_MS) return c.value;
  const vars = { ...exeVars(exe, m), id: 'help' };
  const r = await run(exe, m.helpStamp.map(a => fill(a, vars)), cwdFor(m, exe, vars), 20000, helperEnv(m, exe));
  const value = r.code === 0 && r.stdout.trim() ? require('crypto').createHash('sha256').update(r.stdout.trim()).digest('hex').slice(0, 16) : null;
  stamps.set(key, { at: now, value }); if (stamps.size > 200) stamps.delete(stamps.keys().next().value);
  return value;
}
// The plug-in's view of a parsed help list: managed options taken out, its own "options" merged on top (those win).
function mergeOptions(m, parsed) {
  const managed = new Set([...(m.managed || []), '--help', '-h', '--version', '--usage']);
  const list = parsed.filter(o => !managed.has(o.flag) && !(o.aliases || []).some(a => managed.has(a) && a.startsWith('--') && !a.startsWith('--no-'))).map(o => ({ ...o, aliases: o.aliases || [] }));
  for (const s of (m.options || []).filter(o => o && typeof o.flag === 'string')) {
    const at = list.findIndex(o => o.flag === s.flag || o.aliases.includes(s.flag));
    if (at >= 0) list[at] = staticOption({ ...list[at], ...s, aliases: s.aliases || list[at].aliases.filter(a => a !== s.flag) });
    else list.push(staticOption(s));
  }
  return list;
}
const cacheFile = id => path.join(CACHE_DIR, `${id}.json`);
// A cache written before failed readings were told apart: its help text is judged now, by the failures it printed.
function rejudge(c, m) {
  if (c.judged) return c;
  let raw = ''; try { raw = fs.readFileSync(path.join(CACHE_DIR, `${m.id}.help.txt`), 'utf8'); } catch { /* none kept */ }
  const known = raw && !parseHelp(raw).length ? helpFailure({ text: raw }, []) : null;
  if (!known) return { ...c, judged: true, parsed: c.options || [] };
  const r = { text: raw };
  return { ...c, judged: true, good: false, parsed: [], helpError: { why: sentence(known.why(r, m, '', []).slice(0, 300)), fix: known.fix(r, m, '', []), at: 0 } };
}
function readCacheFile(m) {
  let c; try { c = JSON.parse(fs.readFileSync(cacheFile(m.id), 'utf8')); } catch { return null; }
  if (!c || c.judged) return c;
  c = rejudge(c, m);                                        // once: the judged cache is written back
  try { fs.writeFileSync(cacheFile(m.id), JSON.stringify(c)); } catch { /* judged again next time */ }
  return c;
}
// What a reading gives its callers: the list, and when it failed, why, and whether the list is from an earlier
// reading or only the plug-in's own options.
function shown(c, m) {
  const out = { stamp: c.stamp, readAt: c.readAt, options: c.options };
  if (c.helpError) Object.assign(out, { helpError: c.helpError, from: c.good === false ? 'plugin' : 'earlier' });
  else if (!c.options.length) out.error = m.noOptions || (Array.isArray(m.help) && !m.help.length ? 'This engine lists no settings. You can still pass any option in the extra arguments box.' : 'The program printed no options for --help. You can still pass any option in the extra arguments box.');
  return out;
}
// The last reading without waiting for a new one, or null when there is none.
function optionsNow(m, exe) { if (!exe) return null; const c = readCacheFile(m); return c && Array.isArray(c.options) ? shown(c, m) : null; }

async function readOptions(m, exe, force = false, now = Date.now()) {
  if (!exe) return { options: [], error: 'The program was not found.' };
  let st = { size: 0, mtimeMs: 0 }; try { st = fs.statSync(exe); } catch { /* a program on the PATH */ }
  const helps = Array.isArray(m.help) ? m.help : [['--help']];
  const helpMs = Math.max(5, +m.helpTimeoutSec || (/^docker(\.exe)?$/i.test(path.basename(String(exe))) ? 120 : 25)) * 1000;
  const stamp = `${exe}|${st.size}|${st.mtimeMs}|${JSON.stringify(helps)}|${JSON.stringify(m.options || [])}|${JSON.stringify(m.managed || [])}|5`;   // the last number: how lib/helpparse.js reads a help text
  const old = readCacheFile(m);
  const hs = await helpStampOf(m, exe, force, now);
  const same = old && old.stamp === stamp && (hs == null || old.helpStamp === hs);
  if (!force && same && !(old.helpError && now - old.helpError.at >= RETRY_MS)) return shown(old, m);
  const vars = { ...exeVars(exe, m), id: 'help' }; const cwd = cwdFor(m, exe, vars);
  const merged = []; const seen = new Map(); let raw = ''; let failure = null;
  for (const args of helps) {
    if (!Array.isArray(args)) continue;
    const filled = args.map(a => fill(a, vars));
    const r = await helpRun(m, exe, filled, cwd, helpMs, helperEnv(m, exe), { wake: force });
    raw += r.text + '\n';
    const found = parseHelp(r.text);
    failure = failure || failedRun(r, found.length > 0, m, exe, filled, helpMs);
    for (const o of found) {
      const first = seen.get(o.flag);
      if (!first) { seen.set(o.flag, o); merged.push(o); continue; }
      if (o.choices && !first.choices) { first.choices = o.choices; first.type = 'enum'; }
      if (!first.desc && o.desc) first.desc = o.desc;
      if (first.default == null && o.default != null) first.default = o.default;
    }
  }
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  let out;
  if (!failure) {
    out = { stamp, helpStamp: hs, readAt: now, judged: true, parsed: merged, options: mergeOptions(m, merged) };
    fs.writeFileSync(path.join(CACHE_DIR, `${m.id}.help.txt`), raw);
    try { fs.unlinkSync(path.join(CACHE_DIR, `${m.id}.help-failed.txt`)); } catch { /* none */ }
  } else {
    // the last good reading stays, whatever it was read from; without one, whatever this reading found
    const good = old && old.good !== false && Array.isArray(old.parsed) ? old : null;
    const parsed = good ? good.parsed : merged;
    out = { stamp, helpStamp: hs, readAt: good ? good.readAt : null, judged: true, good: !!good, parsed, options: mergeOptions(m, parsed), helpError: { ...failure, at: now } };
    fs.writeFileSync(path.join(CACHE_DIR, `${m.id}.help-failed.txt`), raw);
  }
  fs.writeFileSync(cacheFile(m.id), JSON.stringify(out));
  return shown(out, m);
}

// What the plug-in itself lists, for an engine whose program is not here (or could not be read): its "options" with the
// featured floor (below).
const pluginOptions = m => withFeatured(m, mergeOptions(m, []));

// Spec section 26, the featured floor: a featured setting is always offered, even when the help did not list it (the
// help could not be read, or the plug-in names a flag the help leaves out). Typed from the featured entry's own
// "type" and "choices", else from the typical values for its name, else as text when the plug-in suggests values for
// it, else from the value the plug-in's "usual" gives with its source (a number, or true or false: section 42), and marked
// "unconfirmed". Otherwise its type is "unknown": the sheet shows it but cannot edit it, because a value
// typed into what is really a switch would break the start.
function withFeatured(m, list) {
  const typical = require('./typical');
  const has = flag => list.some(o => o.flag === flag || (o.aliases || []).includes(flag));
  const add = [];
  for (const f of Array.isArray(m.featured) ? m.featured : []) {
    if (!f || typeof f.flag !== 'string' || !f.flag || has(f.flag) || add.some(o => o.flag === f.flag)) continue;
    const typ = typical.forFlag(f.flag);
    const type = f.type || (f.choices ? 'enum' : typ ? (typ.every(([v]) => /^-?\d+(\.\d+)?$/.test(v)) ? 'number' : 'text') : Array.isArray(f.suggest) && f.suggest.length ? 'text' : require('./usual').kindFrom(m.usual, f.flag) || 'unknown');
    add.push({ flag: f.flag, aliases: [], section: 'General', desc: f.hint || '', type, ...(f.choices ? { choices: f.choices.map(String) } : {}), ...(Array.isArray(f.suggest) ? { suggest: f.suggest } : {}), unconfirmed: true });
  }
  return add.length ? [...list, ...add] : list;
}

async function version(m, exe) {
  if (!exe || !Array.isArray(m.version)) return null;
  const r = await run(exe, m.version.map(a => fill(a, { ...exeVars(exe, m), id: 'version' })), path.dirname(exe), 15000, helperEnv(m, exe));
  const lines = r.text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const line = lines.find(l => /\d+\.\d+|version/i.test(l) && !/could not connect|^error/i.test(l)) || lines[0] || '';   // skip warnings printed first
  return line.replace(/^(warning:\s*)?(client\s+)?version(\s+is)?:?\s*/i, '').replace(/\s*\((?![^)]*\bbuild \d)[^)]{24,}\)?\s*$/, '').replace(/\s*\([^)]*?\b(build [\d.]+\d)[^)]*\)?\s*$/, ' ($1)').slice(0, 60) || null;   // a long bracketed tail (build paths) is dropped
}

// Whether an engine can run a library model: its format, narrowed by "accepts" (spec section 6). A service engine also
// runs every library model it knows by its own name (model.services), such as Ollama's GGUF blobs.
const configCache = new Map();
function folderConfig(model) {
  let dir = model.file; try { if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir); } catch { return null; }
  const f = path.join(dir, 'config.json');
  let st; try { st = fs.statSync(f); } catch { return null; }
  const c = configCache.get(f); if (c && c.mtime === st.mtimeMs) return c.json;
  let json = null; try { json = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* unreadable */ }
  configCache.set(f, { mtime: st.mtimeMs, json }); return json;
}
const hasKey = (obj, dotted) => String(dotted).split('.').reduce((o, k) => (o != null && typeof o === 'object' && k in o ? o[k] : undefined), obj) !== undefined;
function runsOn(m, model) {
  if (!m || m.broken || !model) return false;
  // a model the service holds but RoundHouse cannot start ("cannot", spec section 30) is not one it runs
  if (model.services && model.services[m.id]) return !model.services[m.id].cannot;
  if (!(m.formats || []).includes(model.format)) return false;
  if (model.service && model.service.engine !== m.id) return false;              // a model only one service keeps
  const rule = m.accepts && m.accepts[model.format];
  if (!rule || typeof rule !== 'object') return true;
  if (rule.nameMatches) { try { if (!new RegExp(rule.nameMatches, 'i').test(`${model.name} ${model.repo || ''}`)) return false; } catch { /* a bad pattern does not hide models */ } }
  // helper files named like the models (a vision projector, a refusal direction) are not models the engine runs
  if (rule.nameExcludes) { try { if (new RegExp(rule.nameExcludes, 'i').test(`${model.name} ${model.repo || ''}`)) return false; } catch { /* a bad pattern hides nothing */ } }
  if (Array.isArray(rule.configHas) && rule.configHas.length) { const cfg = folderConfig(model); if (!cfg || !rule.configHas.every(k => hasKey(cfg, k))) return false; }
  return true;
}

// "Add engine": run a program's help once and work out a first draft of its plug-in file.
async function probe(exePath) {
  const exe = path.resolve(expand(exePath));
  if (!fs.existsSync(exe)) throw new Error('That file does not exist.');
  const base = path.basename(exe).replace(/\.(exe|cmd|bat|sh|py)$/i, '');
  let best = { opts: [], args: ['--help'], text: '' }; const helps = [];
  const tryHelp = async args => {
    const r = await run(exe, args, path.dirname(exe), 15000);
    const opts = parseHelp(r.text);
    if (opts.length >= 3) helps.push({ args, opts, text: r.text });
    if (opts.length > best.opts.length) best = { opts, args, text: r.text };
    return r.text;
  };
  const top = await tryHelp(['--help']);
  if (!helps.length) await tryHelp(['-h']);
  // a program that says "name serve ..." in its help keeps its server options under that sub-command
  const subName = (top.match(new RegExp(`\\b${base.replace(/[^\w-]/g, '')}\\s+(serve|server|run)\\b`, 'i')) || [])[1];
  if (subName) await tryHelp([subName.toLowerCase(), '--help']);
  const sub = helps.find(h => h.args.length === 2);         // a "serve" sub-command is the part that runs the server
  const main = sub || best; const all = helps.flatMap(h => h.opts);
  const has = (...flags) => flags.find(f => main.opts.some(o => o.flag === f || o.aliases.includes(f)));
  const text = helps.map(h => h.text).join('\n');
  const name = base.replace(/[-_](server|serve|cli)$/i, '').replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  const formats = [];
  if (/\.gguf\b|gguf/i.test(text)) formats.push('gguf');
  if (/safetensors|hugging ?face|transformers/i.test(text) && !formats.length) formats.push('safetensors');
  const own = [...new Set([...text.matchAll(/\b[\w-]+\.([a-z][a-z0-9]{2,10})\b/g)].map(m => m[1]).filter(e => new RegExp(`^${base.slice(0, 4)}`, 'i').test(e)))];
  if (own.length) formats.splice(0, formats.length, ...own);                     // its own file type wins over a passing mention of another
  const model = has('--model', '--model-path', '--model_path', '--model-dir', '-m');
  const port = has('--port', '-p'), host = has('--host', '--bind', '--listen'), alias = has('--alias', '--served-model-name');
  const command = ['{exe}', ...(sub ? [sub.args[0]] : []), ...(model ? [model, '{model}'] : ['{model}'])];
  if (host) command.push(host, '{host}');
  if (port) command.push(port, '{port}');
  if (alias) command.push(alias, '{alias}');
  const want = /^--(ctx|context|max-context|n-gpu-layers|gpu-layers|gpu|threads|parallel|max-running|batch-size|kv|cache-type|flash-attn|temperature|max-model-len|gpu-memory-utilization|dtype)\b/;
  const featured = [...new Set(all.filter(o => want.test(o.flag)).map(o => o.flag))].slice(0, 8).map(flag => ({ flag }));
  return {
    found: best.opts.length, guessed: { model: !!model, port: !!port, host: !!host },
    manifest: {
      id: base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), name, tagline: '', formats,
      executable: { candidates: [exe] }, command,
      help: (helps.length ? (sub ? [sub.args, ...helps.filter(h => h !== sub && h.args.length === 1).slice(0, 1).map(h => h.args)] : [best.args]) : [['--help']]),
      managed: [model, port, host, alias].filter(Boolean), ready: { path: '/v1/models' }, featured,
    },
  };
}

// The file is written as given, "windows" and "linux" blocks included; the checks look at what this system will run.
function save(manifest) {
  const m = { ...manifest }; delete m.fileName; delete m.broken;
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(m.id || '')) throw new Error('The engine needs a short id made of lowercase letters, numbers and dashes.');
  const own = m[platform.OS] && typeof m[platform.OS] === 'object' && !Array.isArray(m[platform.OS]) ? m[platform.OS] : null;
  if (own && own.formats) own.formats = (Array.isArray(own.formats) ? own.formats : []).map(f => String(f).toLowerCase().replace(/^\./, '').trim()).filter(Boolean);
  const eff = forThisSystem(JSON.parse(JSON.stringify(m))) || m;
  // section 41: a mistake in "ranges", for any system, is said here rather than leaving an engine that cannot be used
  for (const x of [m, m.windows, m.linux, m.mac]) if (x && x.ranges != null) { const why = require('./ranges').checkPlugin(x.ranges); if (why) throw new Error(`Its "ranges" ${why}`); }
  for (const x of [m, m.windows, m.linux, m.mac]) if (x && x.usual != null) { const why = require('./usual').checkPlugin(x.usual); if (why) throw new Error(`Its "usual" ${why}`); }   // section 42
  if (m.kind === 'service') {
    if (!eff.service || typeof eff.service !== 'object' || !(eff.service.load || eff.service.driver)) throw new Error('A service engine needs a "service" section with a load action.');
  } else {
    if (!Array.isArray(eff.command) || !eff.command.length) throw new Error('The start command is empty.');
    // an engine set up per model (spec section 23) is started with the settings file its setup wrote, not the model
    if (eff.modelSetup != null) {
      checkModelSetup(eff.modelSetup);
      if (!eff.command.some(c => String(c).includes('{config}'))) throw new Error('This engine sets up each model once ("modelSetup"), so its start command needs {config} where the settings file its setup wrote goes.');
    } else if (!eff.command.some(c => /\{model/.test(c))) throw new Error('The start command needs {model} where the model file goes.');
    if (!eff.command.some(c => c.includes('{port}'))) throw new Error('The start command needs {port} so RoundHouse can reach the engine.');
  }
  // a mistake in "presets" (spec section 40) is explained here, for every system it is written for, not after the save
  const P = require('./startpresets/field');
  for (const x of [eff, m, m.windows, m.linux, m.mac]) {
    if (!x || typeof x !== 'object' || x.presets == null) continue;
    const why = P.check(x.presets, { ...m, ...x }); if (why) throw new Error(`Its "presets" ${why}`);
  }
  const read = eff.presets != null ? readCacheFile(eff) : null;       // held against the engine's own list, once that was read
  const wrong = read && !read.helpError && Array.isArray(read.parsed) && read.parsed.length ? P.against(eff.presets, withFeatured(eff, mergeOptions(eff, read.parsed))) : [];
  if (wrong.length) throw new Error(`Its "presets" is not right yet: ${wrong.slice(0, 3).join(' ')}`);
  m.formats = (m.formats || []).map(f => String(f).toLowerCase().replace(/^\./, '').trim()).filter(Boolean);
  if (!m.formats.length && !(own && own.formats && own.formats.length)) throw new Error('Say which model formats this engine runs, such as gguf.');
  // always to the user's folder: a change to a shipped plug-in is kept as the user's own copy, and an update of the app
  // never overwrites it
  fs.mkdirSync(USER_DIR, { recursive: true });
  const file = path.join(USER_DIR, `${m.id}.json`);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(m, null, 2)); fs.renameSync(`${file}.tmp`, file);
  unhide(m.id); forgetLoad();
  return m;
}

function hiddenList() { try { const h = JSON.parse(fs.readFileSync(HIDDEN, 'utf8')); return Array.isArray(h) ? h : []; } catch { return []; } }
function writeHidden(list) { fs.mkdirSync(USER_DIR, { recursive: true }); fs.writeFileSync(`${HIDDEN}.tmp`, JSON.stringify(list)); fs.renameSync(`${HIDDEN}.tmp`, HIDDEN); }
function unhide(id) { const h = hiddenList(); if (h.includes(id)) writeHidden(h.filter(x => x !== id)); }
// The user's own file is set aside (kept beside it as .removed, so it can be put back). A shipped plug-in is never
// deleted from the app folder: it is listed as removed in the user's folder instead.
function remove(id) {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error('Unknown engine.');
  const own = path.join(USER_DIR, `${id}.json`);
  if (fs.existsSync(own)) fs.renameSync(own, path.join(USER_DIR, `${id}.json.removed`));
  if (fs.existsSync(path.join(ENGINE_DIR, `${id}.json`))) { const h = hiddenList(); if (!h.includes(id)) writeHidden([...h, id]); }
  try { fs.unlinkSync(path.join(CACHE_DIR, `${id}.json`)); } catch { /* no cache */ }
  forgetLoad();
}

module.exports = { setClock: fn => { clock = fn || (() => Date.now()); }, load, forgetLoad, fileTaken, ENGINE_DIR, USER_DIR, resolveExe, options, optionsNow, withFeatured, pluginOptions, helpRun, countOptions, version, probe, save, remove, fill, lookup, exeVars, modelVars, toWsl, run, programOf, cwdFor, glob, globStart, engineDir,
  detect, detectNow, forgetDetect, missing, detectProblem, helperEnv, runsOn, unverified, importOf, baseOf, DATA, OS: platform.OS, _normalize: normalize };
