'use strict';
// Records this computer's settings files for an engine set up once per model (spec section 23) as a test case:
//   node scripts/record-setup.js <engine id> [--case <name>] [--out <folder>] [--exe <program>] [--roots <folder;folder>]
//                                [--version <engine version>] [--force]
// It only reads: the engine's settings files (modelSetup.configs) and the model folders. Nothing is started, and
// neither the engine's folder nor RoundHouse's data is changed. The copy is redacted: the first model folder becomes
// {models}, the engine's own folder {root}, the home folder {home}; keys, tokens and passwords are removed. It writes
// test/fixtures/setups/<engine>/<case>/ (or under --out): the redacted files and a case.json with what RoundHouse's
// matcher answers now for each model. Every model folder is redacted ({models}, {models2}…). When an absolute path of
// this computer or something that looks like a secret is still in what it wrote, it removes the case and stops with the
// list, unless --force. A person checks every "expect" line before the case is kept: the matcher's
// answer is recorded, not proven.
// Without --exe and --roots, the program and model folders are the ones in RoundHouse's settings (config.json in its
// data folder, ROUNDHOUSE_DATA).
const fs = require('fs'), os = require('os'), path = require('path');
const engines = require('../lib/engines');
const MS = require('../lib/modelsetup');
const library = require('../lib/models');
const platform = require('../lib/platform');

const stop = text => { console.error(text); process.exit(1); };
const argv = process.argv.slice(2); const opt = {}; const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--force') opt.force = true;
  else if (a.startsWith('--')) { if (argv[i + 1] == null) stop(`${a} needs a value.`); opt[a.slice(2)] = argv[++i]; }
  else pos.push(a);
}
const id = pos[0];
if (!id) stop('Name the engine: node scripts/record-setup.js project-maya');

const m = engines.load().find(x => x.id === id);
if (!m) stop(`There is no engine "${id}".`);
const spec = MS.specOf(m);
if (!spec) stop(`${m.name} has no "modelSetup": there are no settings files to record.`);
let config = {}; try { config = JSON.parse(fs.readFileSync(path.join(platform.DATA, 'config.json'), 'utf8')); } catch { /* none: --exe and --roots */ }
const exe = opt.exe ? path.resolve(opt.exe) : engines.resolveExe(m, (config.engines || {})[m.id]);
if (!exe) stop(`${m.name}'s program was not found. Give it with --exe.`);
const roots = (opt.roots ? opt.roots.split(';') : config.roots || []).map(r => path.resolve(platform.expand(r))).filter(Boolean);
if (!roots.length) stop('No model folder is known. Give them with --roots "<folder>;<other folder>".');

const configs = MS.readConfigs(m, exe);
if (!configs.length) stop(`No settings files found: ${MS.looked(spec, exe, m).map(l => `${l.name} in ${l.dir}`).join(' or ') || 'its "configs" pattern could not be filled'}.`);
const engineRoot = engines.engineDir(m, exe) || path.dirname(configs[0].file);
const home = os.homedir();

// ---- redaction: whole paths become placeholders, longest first; secrets go ----
const esc = s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
const asPattern = p => new RegExp((path.resolve(p).startsWith('/') ? '[\\\\/]' : '') + path.resolve(p).split(/[\\/]+/).filter(Boolean).map(esc).join('[\\\\/]+') + '(?=[\\\\/]|$|")', platform.WIN ? 'gi' : 'g');
const places = [...roots.map((r, i) => [r, i ? `{models${i + 1}}` : '{models}']), [engineRoot, '{root}'], [home, '{home}']].filter(([p]) => p).sort((a, b) => b[0].length - a[0].length);
const sep = s => s.replace(/\//g, '\\');                         // fixtures are written with Windows separators
const redactText = s => { let out = s; let hit = false; for (const [p, ph] of places) out = out.replace(asPattern(p), () => { hit = true; return ph; }); return hit ? sep(out) : out; };
const SECRET_KEY = /^(api[-_]?key|apikey|((access|auth|bearer|refresh|api|hf|github|gh)[-_]?)?token|.*secret.*|.*passw(or)?d.*|authorization|cookie)$/i;   // not "tokenizer" or "tokens"
const SECRET_FLAG = /^--?(api[-_]?key|((access|auth|bearer|api|hf)[-_]?)?token|.*secret.*|.*passw(or)?d.*)$/i;
const SECRET_VALUE = /^(hf_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{10,})$/;
// secrets inside a longer value: token shapes, "Bearer …", and the user:password@ of an address
const SECRET_IN = [/\b(hf_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g,
  /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, /(?<=[a-z][a-z0-9+.-]*:\/\/)[^\s/@:"]+:[^\s/@"]+(?=@)/gi];
const unsecret = s => { let out = s; for (const re of SECRET_IN) out = out.replace(re, '{redacted}'); return out; };
const removed = [];
function redact(v, where = '') {
  if (Array.isArray(v)) {
    const out = [];
    for (let i = 0; i < v.length; i++) {
      const x = v[i];
      if (typeof x === 'string' && SECRET_FLAG.test(x.split('=')[0])) { removed.push(`${where}[${i}] ${x.split('=')[0]}`); if (!x.includes('=')) i++; continue; }
      out.push(redact(x, `${where}[${i}]`));
    }
    return out;
  }
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) { if (SECRET_KEY.test(k)) { removed.push(`${where}.${k}`); continue; } out[k] = redact(x, `${where}.${k}`); }
    return out;
  }
  if (typeof v === 'string') {
    if (SECRET_VALUE.test(v)) { removed.push(where); return '{redacted}'; }
    const u = unsecret(v); if (u !== v) removed.push(where);
    return redactText(u);
  }
  return v;
}

// ---- the library the case needs: the models this engine runs, and every model in the same top folders ----
const scanned = library.scan(roots, ['gguf', ...(m.formats || [])], {}, []).models;
const top = f => { const r = roots.find(x => platform.pathKey(f).startsWith(platform.pathKey(x + path.sep))); return r ? `${platform.pathKey(r)}|${path.relative(r, f).split(/[\\/]/)[0]}` : null; };
const named = configs.flatMap(c => MS.namesOf(spec, c).map(n => n.path));
const wanted = new Set([...scanned.filter(x => engines.runsOn(m, x)).map(x => top(x.file)), ...named.map(top)].filter(Boolean));
const redactable = f => /^\{(models\d*|root|home)\}/.test(redactText(f));
const lib = scanned.filter(x => wanted.has(top(x.file)) && redactable(x.file));
const skipped = scanned.filter(x => wanted.has(top(x.file)) && !redactable(x.file)).map(x => x.file);

// ---- the matcher's answers, worked out the way test/unit/modelsetup.test.js reads the case back ----
const asModel = f => ({ file: f, isDir: !/\.gguf$/i.test(f) });
const plain = configs.filter(c => c.json).map(c => ({ file: c.file, mtime: c.mtime, json: c.json }));
const crowded = MS.crowdedOf(lib.map(x => ({ id: x.file, name: path.basename(x.file), file: x.file })), roots);
const expect = {}; const why = [];
for (const x of lib) {
  const best = MS.match(spec, plain, asModel(x.file), crowded)[0];
  expect[redactText(x.file)] = best ? path.basename(best.file) : null;
  why.push(`${path.basename(x.file)}: ${best ? `${path.basename(best.file)} (${best.via.map(v => `${v.where} → score ${v.score}`).join(', ')})` : 'no settings file'}`);
}

// ---- write the case ----
const now = new Date(); const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
const name = opt.case || `recorded-${day}`;
if (!/^[\w.-]+$/.test(name)) stop('The case name may hold letters, digits, ".", "-" and "_" only.');
const out = path.join(opt.out ? path.resolve(opt.out) : path.join(__dirname, '..', 'test', 'fixtures', 'setups'), m.id, name);
if (fs.existsSync(out) && !opt.force) stop(`${out} is there already. Choose another --case, or add --force to replace it.`);
fs.mkdirSync(out, { recursive: true });
const mtimes = {};
for (const c of configs) {
  if (!c.json) { console.warn(`Left out ${path.basename(c.file)}: ${c.error}`); continue; }
  fs.writeFileSync(path.join(out, path.basename(c.file)), `${JSON.stringify(redact(c.json, path.basename(c.file)), null, 1)}\n`);
  mtimes[path.basename(c.file)] = new Date(c.mtime).toISOString().replace(/\.\d{3}Z$/, 'Z');
}
const kase = { source: 'real', recorded: day, engineVersion: opt.version || 'unknown: fill in',
  note: `Recorded by scripts/record-setup.js from ${m.name}'s settings files. Check every "expect" line against what each setup was really for before keeping this case.`,
  roots: roots.filter(redactable).map(redactText),
  mtimes, library: lib.map(x => redactText(x.file)), expect };
fs.writeFileSync(path.join(out, 'case.json'), `${JSON.stringify(kase, null, 2)}\n`);

// what is still personal in what was written: absolute paths of this computer (not the system's own folders), and secrets
const SYSTEM = /^([A-Za-z]:[\\/](Program Files( \(x86\))?|Windows|ProgramData)([\\/]|$)|\/(usr|bin|sbin|lib\w*|etc|proc|dev|sys)(\/|$))/i;
const leftIn = v => {
  if (Array.isArray(v)) return v.flatMap(leftIn);
  if (v && typeof v === 'object') return Object.values(v).flatMap(leftIn);
  if (typeof v !== 'string') return [];
  const out = [];
  for (const m of v.matchAll(/(?:^|[\s"'=,;(])((?:[A-Za-z]:[\\/]|\\\\|\/(?=[^\s/]+\/))[^\s"',;)]*)/g)) if (!SYSTEM.test(m[1])) out.push(`path: ${m[1]}`);
  if (SECRET_VALUE.test(v) || SECRET_IN.some(re => { re.lastIndex = 0; return re.test(v); })) out.push('something that looks like a key, token or password (not shown here)');
  return out;
};
const left = [...new Set(fs.readdirSync(out).flatMap(f => leftIn(JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')))))];
if (left.length) {
  const list = `\n  ${left.slice(0, 20).join('\n  ')}${left.length > 20 ? `\n  …and ${left.length - 20} more` : ''}`;
  if (!opt.force) { fs.rmSync(out, { recursive: true, force: true }); stop(`Removed ${out} again: these were not redacted, and may be personal:${list}\nAdd the folder with --roots, or check them and run again with --force to keep them.`); }
  console.log(`Kept with --force, not redacted:${list}`);
}
console.log(`Wrote ${out}`);
console.log(`${Object.keys(mtimes).length} settings file(s), ${lib.length} model(s). What the matcher says now:`);
for (const w of why) console.log(`  ${w}`);
if (removed.length) console.log(`Removed as secret: ${removed.join(', ')}`);
if (skipped.length) console.log(`Left out of the library (in a folder that cannot be written as {models}, {root} or {home}): ${skipped.length}`);
