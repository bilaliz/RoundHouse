'use strict';
// Engines set up once per model (spec section 23): which settings file belongs to which library model. The matcher is
// pure and reads each path in its own style, so every case here runs the same on Windows and on Linux, once with
// Windows paths and once with Linux paths. The fixtures in test/fixtures/setups are settings files engines wrote (or
// would write, from their source), redacted: {models}, {root} and {home} stand for the library, the engine's folder
// and the home folder.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const MS = require('../../lib/modelsetup');
const { buildArgs } = require('../../lib/runner');

const ROOT = path.join(__dirname, '..', '..');
const CASES = path.join(__dirname, '..', 'fixtures', 'setups');
const STYLES = [
  ['Windows', path.win32, { models: 'C:\\models', root: 'C:\\project-maya', home: 'C:\\Users\\you' }],
  ['Linux', path.posix, { models: '/mnt/models', root: '/opt/project-maya', home: '/home/user' }],
];
// a fixture value with the placeholders filled in, in one style (Linux: every backslash becomes a slash)
const sub = (v, S, P) => (Array.isArray(v) ? v.map(x => sub(x, S, P)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sub(x, S, P)]))
  : typeof v === 'string' ? (s => (P === path.posix ? s.replace(/\\/g, '/') : s))(v.replace(/\{(models\d*|root|home)\}/g, (a, k) => S[k] || `${S.models}${k.slice(6)}`)) : v);
const asModel = f => ({ file: f, isDir: !/\.gguf$/i.test(f) });
const libModel = f => ({ id: f, name: path.win32.basename(f), file: f, format: /\.gguf$/i.test(f) ? 'gguf' : 'folder' });
const plugin = id => JSON.parse(fs.readFileSync(path.join(ROOT, 'engines', `${id}.json`), 'utf8'));
const wildcard = p => new RegExp(`^${p.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');

// ---- the fixtures: each shipped plug-in's own "modelSetup" against settings files its engine writes ----
for (const engine of fs.readdirSync(CASES)) {
  for (const name of fs.readdirSync(path.join(CASES, engine))) {
    for (const [label, P, S] of STYLES) {
      test(`${engine}/${name}: each model gets the settings file it was set up with (${label} paths)`, () => {
        const spec = plugin(engine).modelSetup;
        assert.ok(spec, `${engine} has no modelSetup`);
        const dir = path.join(CASES, engine, name);
        const c = JSON.parse(fs.readFileSync(path.join(dir, 'case.json'), 'utf8'));
        assert.ok(['real', 'from-source'].includes(c.source), 'source is "real" or "from-source"');
        const files = fs.readdirSync(dir).filter(f => f !== 'case.json');
        // the plug-in would find these files: they fit its "configs" pattern and "skip" passes them over
        const fits = [].concat(spec.configs).map(p => wildcard(path.posix.basename(p.replace(/\\/g, '/'))));
        for (const f of files) {
          assert.ok(fits.some(re => re.test(f)), `${f} fits ${spec.configs}`);
          if (spec.skip) assert.ok(!new RegExp(spec.skip, 'i').test(f), `${f} is not skipped`);
        }
        const configs = files.map((f, i) => ({ file: P.join(S.root, f), mtime: c.mtimes && c.mtimes[f] ? Date.parse(c.mtimes[f]) : i + 1,
          json: sub(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), S, P) }));
        const crowded = MS.crowdedOf(sub(c.library, S, P).map(libModel), sub(c.roots || ['{models}'], S, P));
        for (const [file, want] of Object.entries(c.expect)) {
          const got = MS.match(spec, configs, asModel(sub(file, S, P)), crowded)[0];
          assert.strictEqual(got ? P.basename(got.file) : null, want, `${file}: ${got ? JSON.stringify(got.via) : 'no match'}`);
        }
      });
    }
  }
}

// ---- the same fixtures through readiness: the library's quick answer and Start's full answer always agree ----
for (const engine of fs.readdirSync(CASES)) {
  for (const name of fs.readdirSync(path.join(CASES, engine))) {
    for (const [label, P, S] of STYLES) {
      test(`${engine}/${name}: the library (quick) and Start (full) give the same answer (${label} paths)`, () => {
        const pl = plugin(engine);
        const m = { id: `fixture-${engine}`, name: pl.name, kind: 'process', formats: pl.formats, accepts: pl.accepts, modelSetup: { ...pl.modelSetup, configs: '{exe_dir}/x-*.json' } };
        const dir = path.join(CASES, engine, name);
        const c = JSON.parse(fs.readFileSync(path.join(dir, 'case.json'), 'utf8'));
        const configs = fs.readdirSync(dir).filter(f => f !== 'case.json').map((f, i) => ({ file: P.join(S.root, f), mtime: c.mtimes && c.mtimes[f] ? Date.parse(c.mtimes[f]) : i + 1,
          json: sub(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), S, P) }));
        const models = sub(c.library, S, P).map(libModel); const roots = sub(c.roots || ['{models}'], S, P);
        const exe = path.join(os.tmpdir(), 'no-engine-here', 'python');
        for (const [file, want] of Object.entries(c.expect)) {
          const model = models.find(x => x.file === sub(file, S, P)) || libModel(sub(file, S, P));
          const full = MS.readiness(m, exe, model, { models, roots, configs, records: {} });
          const quick = MS.readiness(m, exe, model, { models, roots, configs, records: {}, quick: true });
          assert.strictEqual(quick.state, full.state, file);
          assert.strictEqual(full.config ? P.basename(full.config) : null, want, file);
        }
      });
    }
  }
}

// ---- the matcher itself ----
const spec = { configs: '{exe_dir}/x-*.json', names: ['{installer.gguf}', '{installer.models_dir}/{installer.quant}', '{installer.model_dir}', 'arg:--model', 'arg:--pack'], base: '{cwd}' };
for (const [label, P, S] of STYLES) {
  const M = (...p) => P.join(S.models, ...p);
  const cfg = (name, json, mtime = 1) => ({ file: P.join(S.root, name), mtime, json });
  const best = (configs, file, crowded = MS.crowdedOf([], [S.models])) => { const r = MS.match(spec, configs, asModel(file), crowded)[0]; return r ? `${P.basename(r.file)}:${r.score}` : null; };

  test(`scores: the file 3, another part of its split 3, its folder 2, inside its folder 1 (${label})`, () => {
    const file = M('A', 'm-00001-of-00002.gguf');
    assert.strictEqual(best([cfg('x-a.json', { args: ['--model', file] })], file), 'x-a.json:3');
    assert.strictEqual(best([cfg('x-a.json', { args: ['--model', M('A', 'm-00002-of-00002.gguf')] })], file), 'x-a.json:3');
    assert.strictEqual(best([cfg('x-a.json', { args: ['--model', M('A', 'm-00002-of-00003.gguf')] })], file), null, 'a split with another count is another model file, not a path in its folder');
    assert.strictEqual(best([cfg('x-a.json', { installer: { model_dir: M('A') } })], file), 'x-a.json:2');
    assert.strictEqual(best([cfg('x-a.json', { args: ['--pack', M('A', 'pack')] })], file), 'x-a.json:1');
    assert.strictEqual(best([cfg('x-a.json', { args: ['--pack', M('B', 'pack')] })], file), null);
    assert.strictEqual(best([cfg('x-a.json', { args: ['--model=' + file] })], file), 'x-a.json:3', '--flag=value counts too');
  });

  test(`a settings file naming another model file beside this one, or a stray model file in a folder model, is not for it (${label})`, () => {
    const q4 = M('GLM', 'GLM-5.3-Flash-Q4_K_M.gguf'); const crowded = MS.crowdedOf([libModel(q4)], [S.models]);
    const sp = { configs: 'x', names: ['{installer.gguf}', 'arg:--model', 'arg:--native'] };
    for (const json of [{ args: ['--model', M('GLM', 'GLM-5.3-Flash-Q2_K.gguf')] }, { installer: { gguf: M('GLM', 'GLM-5.3-Flash-Q2_K.gguf') } }, { args: ['--native', M('GLM', 'other-model-00001-of-00002.gguf')] }]) {
      assert.deepStrictEqual(MS.match(sp, [cfg('x-a.json', json)], asModel(q4), crowded), [], JSON.stringify(json));
    }
    assert.strictEqual(MS.match(sp, [cfg('x-a.json', { args: ['--model', M('GLM', 'pack')] })], asModel(q4), crowded)[0].score, 1, 'a pack folder beside it still counts');
    const folder = M('GLM-EXL3'); const fm = { file: folder, isDir: true, format: 'safetensors' }; const fc = MS.crowdedOf([{ id: 'f', file: folder, format: 'safetensors' }], [S.models]);
    assert.deepStrictEqual(MS.match(sp, [cfg('x-a.json', { args: ['--model', P.join(folder, 'stray.gguf')] })], fm, fc), [], 'a GGUF inside a safetensors folder model is another model');
    assert.strictEqual(MS.match(sp, [cfg('x-a.json', { args: ['--model', P.join(folder, 'model-00001-of-00004.safetensors')] })], fm, fc)[0].score, 1, 'its own shards are inside it');
  });

  test(`a vision projector beside the model does not make its folder crowded (${label})`, () => {
    const g = M('GLM', 'GLM-5.3-Flash-Q4.gguf'), mm = M('GLM', 'mmproj-GLM-5.3-Flash.gguf');
    const sp = { configs: 'x', names: ['{installer.gguf_dir}', 'arg:--glm-pack'] };
    const c = [cfg('x-a.json', { installer: { gguf_dir: M('GLM') }, args: ['--glm-pack', M('GLM', 'pack')] })];
    assert.strictEqual(MS.match(sp, c, asModel(g), MS.crowdedOf([libModel(g), { ...libModel(mm), category: 'projector' }], [S.models]))[0].score, 2);
    assert.deepStrictEqual(MS.match(sp, c, asModel(g), MS.crowdedOf([libModel(g), libModel(M('GLM', 'GLM-5.3-Flash-Q2.gguf'))], [S.models])), [], 'another chat model still does');
  });

  test(`a template is used only when every value in it is filled (${label})`, () => {
    const file = M('Q', 'm.gguf');
    // quant missing or empty: "{models_dir}/{quant}" would be the library root itself, which names every model
    for (const installer of [{ models_dir: S.models }, { models_dir: S.models, quant: '' }, { models_dir: S.models, quant: null }, { models_dir: S.models, quant: 5 }]) {
      assert.deepStrictEqual(MS.namesOf(spec, cfg('x-a.json', { installer })), [], JSON.stringify(installer));
    }
    assert.deepStrictEqual(MS.namesOf(spec, cfg('x-a.json', { installer: { models_dir: S.models, quant: 'Q' } })).map(n => n.path), [M('Q')]);
    assert.strictEqual(best([cfg('x-a.json', { installer: { models_dir: S.models, quant: 'Q' } })], file), 'x-a.json:2');
  });

  test(`relative names are taken from "base", else from the settings file's folder (${label})`, () => {
    const at = P.join(S.root, 'models', 'm.gguf');
    assert.deepStrictEqual(MS.namesOf(spec, cfg('x-a.json', { cwd: S.root, args: ['--model', P.join('models', 'm.gguf')] })).map(n => n.path), [at]);
    assert.deepStrictEqual(MS.namesOf(spec, cfg('x-a.json', { args: ['--model', P.join('models', 'm.gguf')] })).map(n => n.path), [at]);
  });

  test(`the best score wins, then the newest file (${label})`, () => {
    const file = M('A', 'm.gguf');
    const older = cfg('x-old.json', { args: ['--model', file] }, 100), newer = cfg('x-new.json', { args: ['--model', file] }, 200), folder = cfg('x-dir.json', { installer: { model_dir: M('A') } }, 300);
    assert.strictEqual(best([older, newer, folder], file), 'x-new.json:3');
    assert.deepStrictEqual(MS.match(spec, [older, newer, folder], asModel(file), MS.crowdedOf([], [S.models])).map(r => P.basename(r.file)), ['x-new.json', 'x-old.json', 'x-dir.json']);
  });

  test(`a folder that holds two models, or a library root, names neither model (${label})`, () => {
    const a = M('Two', 'a.gguf'), b = M('Two', 'b.gguf');
    const crowded = MS.crowdedOf([a, b].map(libModel), [S.models]);
    for (const f of [a, b]) {
      assert.strictEqual(best([cfg('x-a.json', { installer: { model_dir: M('Two') } })], f, crowded), null);
      assert.strictEqual(best([cfg('x-a.json', { args: ['--pack', M('Two', 'pack')] })], f, crowded), null);
    }
    assert.strictEqual(best([cfg('x-a.json', { args: ['--model', a] })], a, crowded), 'x-a.json:3', 'the file itself still counts');
    const top = M('top.gguf');
    assert.strictEqual(best([cfg('x-a.json', { installer: { model_dir: S.models } })], top, MS.crowdedOf([libModel(top)], [S.models])), null, 'the library root names no model');
    assert.strictEqual(best([cfg('x-a.json', { installer: { model_dir: S.models } })], top, MS.crowdedOf([libModel(top)], [])), 'x-a.json:2', 'without the guard it would');
  });

  test(`only the named flags count: other paths in "args" never link a model (${label})`, () => {
    const refusal = M('refusal-directions', 'GLM-refusal-direction.gguf');
    const c = cfg('x-a.json', { args: ['--pack', M('A', 'pack'), '--ablate', refusal], vision: { model: M('A', 'vision', 'vocab.gguf') } });
    assert.strictEqual(best([c], refusal), null);
    assert.strictEqual(best([c], M('A', 'vision', 'vocab.gguf')), null, 'the pack lies beside the vision folder, not inside it');
  });
}

test('Windows paths ignore case, Linux paths do not, and the two styles never match each other', () => {
  const w = { configs: 'x', names: ['arg:--model'] };
  assert.strictEqual(MS.match(w, [{ file: 'C:\\maya\\x.json', json: { args: ['--model', 'C:\\MODELS\\A\\M.GGUF'] } }], asModel('c:\\models\\a\\m.gguf'))[0].score, 3);
  assert.deepStrictEqual(MS.match(w, [{ file: '/opt/x.json', json: { args: ['--model', '/mnt/Models/m.gguf'] } }], asModel('/mnt/models/m.gguf')), []);
  assert.deepStrictEqual(MS.match(w, [{ file: '/opt/x.json', json: { args: ['--model', '/mnt/models/m.gguf'] } }], asModel('C:\\models\\m.gguf')), []);
  assert.strictEqual(MS.styleOf('E:\\a'), path.win32); assert.strictEqual(MS.styleOf('/a'), path.posix); assert.strictEqual(MS.styleOf('a/b'), null);
});

// ---- the words ----
// Only "never set up" and "the recorded file is gone" may suggest setting the model up again.
const SUGGESTS = /Set up this model|Set up a model|(set|setting) (it|this model|the model) up again(?! will not help)|run (its|the) setup again/i;
const MAY_SUGGEST = new Set(['needs-setup', 'gone', 'unreadable']);
const maya = { id: 'project-maya', name: 'Project Maya', modelSetup: { configs: '{exe_dir}/../../maya-*.json', names: ['arg:--model'], how: 'START-MAYA.bat --setup' } };
const glm = { id: 'glm', name: 'GLM-5.3-Flash Maya-XS', file: 'C:\\models\\Maya-XS-IQ1_S\\GLM.gguf' };
const looked = [{ name: 'maya-*.json', dir: 'C:\\project-maya' }];
const at = Date.parse('2026-12-20T12:00:00');
const SAID = {
  'needs-setup (none)': [{ state: 'needs-setup', looked, found: [] }, /^Project Maya needs a one-time setup for this model before it can start it\. RoundHouse looked for Project Maya's settings files \(maya-\*\.json in C:\\project-maya\) and found none yet\. Set up this model does it for you; by hand it is START-MAYA\.bat --setup\.$/],
  'needs-setup (another)': [{ state: 'needs-setup', looked, found: [{ file: 'C:\\project-maya\\maya-deepseek.json', names: [{ where: 'arg:--pack', path: 'C:\\models\\DS\\Maya-XS\\pack' }], for: { id: 'ds', name: 'DS', file: 'C:\\models\\DS\\Maya-XS' } }] },
    /and found 1, none of them for this model: maya-deepseek\.json, for another model: C:\\models\\DS\\Maya-XS\. Set up this model/],
  'needs-setup (no library model)': [{ state: 'needs-setup', looked, found: [{ file: 'C:\\project-maya\\maya-x.json', names: [{ where: 'arg:--model', path: 'D:\\models\\elsewhere\\x.gguf' }], for: null }] },
    /found 1, none of them for this model: maya-x\.json, which names D:\\models\\elsewhere\\x\.gguf, no model in your library\. Set up this model/],
  'needs-setup (own folder)': [{ state: 'needs-setup', looked, found: [{ file: 'C:\\project-maya\\maya-glm.json', names: [{ where: '{installer.gguf_dir}', path: 'C:\\models\\Maya-XS-IQ1_S' }], for: null, mine: 'C:\\models\\Maya-XS-IQ1_S' }] },
    /maya-glm\.json, which names C:\\models\\Maya-XS-IQ1_S, in this model's folder, but that folder also holds other models/],
  already: [{ state: 'already', config: 'C:\\project-maya\\maya-x.json' }, /^GLM-5\.3-Flash Maya-XS was already set up for Project Maya: its window wrote nothing new, and GLM-5\.3-Flash Maya-XS starts with maya-x\.json\.$/],
  unreadable: [{ state: 'unreadable', config: 'C:\\project-maya\\maya-x.json', error: 'It could not be read: Unexpected end of JSON input.' },
    /^Project Maya's setup wrote maya-x\.json, but RoundHouse cannot read it \(It could not be read: Unexpected end of JSON input\)\. Its window may have closed while it was writing the file: set it up again to write it whole\.$/],
  'no-file': [{ state: 'no-file' }, /has no file RoundHouse can look for\. Start it with another engine\.$/],
  gone: [{ state: 'gone', config: 'C:\\project-maya\\maya-x.json', recordedAt: at }, /^Project Maya's settings file for this model \(maya-x\.json, written by its setup on 2026-12-20\) is not there any more, so Project Maya cannot start it\. Set up this model writes it again\.$/],
  'ready (record)': [{ state: 'ready', via: 'record', config: 'C:\\project-maya\\maya-x.json', recordedAt: at }, /^Starting with C:\\project-maya\\maya-x\.json: Project Maya's setup wrote it for this model on 2026-12-20\.$/],
  'ready (match)': [{ state: 'ready', via: [], config: 'C:\\project-maya\\maya-x.json' }, /^Starting with C:\\project-maya\\maya-x\.json\.$/],
  'set-up': [{ state: 'set-up', config: 'C:\\project-maya\\maya-maya-xs-iq1_s.json', model: glm }, /^GLM-5\.3-Flash Maya-XS is set up for Project Maya and starts with maya-maya-xs-iq1_s\.json\.$/],
  'other-model': [{ state: 'other-model', config: 'C:\\project-maya\\maya-ds.json', other: { file: 'C:\\models\\DS\\ds.gguf' }, files: [] },
    /^Project Maya's setup finished, but the settings file it wrote, maya-ds\.json, is for C:\\models\\DS\\ds\.gguf, not for GLM-5\.3-Flash Maya-XS\. Was a different model chosen in Project Maya's window\? That model is now set up; GLM-5\.3-Flash Maya-XS is not yet\.$/],
  unlinked: [{ state: 'unlinked', files: [{ file: 'C:\\project-maya\\maya-new.json', names: [{ where: 'arg:--model', path: 'C:\\models\\elsewhere\\x.gguf' }] }] },
    /^Project Maya's setup finished and wrote maya-new\.json, but RoundHouse cannot tell which of your models it is for\. The file names: C:\\models\\elsewhere\\x\.gguf \(arg:--model\)\. None of these is a model in your library\. If that model is in a folder RoundHouse does not look in, add the folder in Settings\. Otherwise this is a fault in RoundHouse's Project Maya plug-in, not in your setup, and setting it up again will not help\.$/],
  nothing: [{ state: 'nothing', looked, since: at, log: 'C:\\project-maya\\maya-setup.log' },
    /^Project Maya's window closed without writing a settings file \(no maya-\*\.json in C:\\project-maya changed after 2026-12-20 12:00\)\. If its setup stopped with an error, the window said why; Project Maya keeps its own log in maya-setup\.log\. Nothing was changed\.$/],
};
test('every answer is said in plain words, and only "never set up" and "gone" suggest setting up again', () => {
  for (const [name, [r, re]] of Object.entries(SAID)) {
    const said = MS.describe(r, maya, glm);
    assert.match(said, re, name);
    assert.strictEqual(SUGGESTS.test(said), MAY_SUGGEST.has(r.state), `${name}: "${said}"`);
    if (r.state === 'needs-setup') assert.ok(!/another model/.test(said) || (r.found || []).some(f => f.for), `${name}: only a file for a library model is "for another model"`);
    assert.ok(!/\bconfig\b/i.test(said), `${name} says "settings file", not "config"`);
  }
});

// ---- {config} in the start command ----
test('{config} and {config_dir} are filled in the command and the folder it runs in; without a file they stay as written', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-config-'));
  const exe = path.join(dir, '.venv', 'bin', 'python'); fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.mkdirSync(path.join(dir, 'serve')); fs.writeFileSync(path.join(dir, 'serve', 'server.py'), ''); fs.writeFileSync(path.join(dir, 'maya.py'), '');   // Maya's marker files (engineDir)
  const config = path.join(dir, 'maya-glm.json');
  const m = { ...plugin('project-maya'), id: 'project-maya' };
  const model = { id: 'x', name: 'GLM', file: path.join(dir, 'GLM.gguf'), format: 'gguf' };
  const b = buildArgs(m, exe, model, 7801, 'GLM', { '--gpu': '0' }, '', [], 'preview', config);
  assert.strictEqual(path.resolve(b.args[0]), path.join(dir, 'serve', 'server.py'), 'the server script in the engine\'s own folder');
  assert.deepStrictEqual(b.args.slice(1, 9), ['--engine', 'maya', '--config', config, '--port', '7801', '--host', '127.0.0.1']);
  assert.deepStrictEqual(b.args.slice(-2), ['--gpu', '0'], 'the options come after');
  assert.strictEqual(b.cwd, path.resolve(dir), 'it runs in the engine\'s own folder');
  assert.strictEqual(b.vars.config_dir, dir);
  const none = buildArgs(m, exe, model, 7801, 'GLM');
  assert.ok(none.args.includes('{config}'), 'a preview without a file shows what is missing');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- the files on disk ----
test('readiness reads the engine\'s files once per change, records a link only for the matcher to overrule, and says when a recorded file is gone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-ready-'));
  const exe = path.join(dir, '.venv', 'Scripts', 'python.exe');
  const lib = path.join(dir, 'models'); fs.mkdirSync(path.join(lib, 'A'), { recursive: true }); fs.mkdirSync(path.join(lib, 'B'), { recursive: true });
  const A = { id: 'a', name: 'A', file: path.join(lib, 'A', 'a.gguf'), format: 'gguf' }, B = { id: 'b', name: 'B', file: path.join(lib, 'B', 'b.gguf'), format: 'gguf' };
  const m = { id: `test-maya-${path.basename(dir)}`, name: 'Test Maya', kind: 'process', modelSetup: { configs: '{exe_dir}/../../maya-*.json', skip: '\\.shared-settings\\.json$', names: ['arg:--model', '{installer.model_dir}'] } };
  const opts = { models: [A, B], roots: [lib] };
  assert.strictEqual(MS.readiness(m, exe, A, opts).state, 'needs-setup');
  assert.strictEqual(MS.readiness({ ...m, modelSetup: undefined }, exe, A, opts).state, 'unknown', 'a plug-in without modelSetup is not checked');
  assert.strictEqual(MS.readiness({ ...m, kind: 'service' }, exe, A, opts).state, 'unknown', 'nor is a service');
  fs.writeFileSync(path.join(dir, 'maya-a.json'), JSON.stringify({ args: ['--model', A.file] }));
  fs.writeFileSync(path.join(dir, 'maya-a.shared-settings.json'), JSON.stringify({ args: ['--model', B.file] }));
  fs.writeFileSync(path.join(dir, 'maya-broken.json'), '{ not json');
  const r = MS.readiness(m, exe, A, opts);
  assert.strictEqual(r.state, 'ready'); assert.strictEqual(r.config, path.join(dir, 'maya-a.json'));
  const nb = MS.readiness(m, exe, B, opts);
  assert.strictEqual(nb.state, 'needs-setup', 'the skipped file does not count');
  assert.deepStrictEqual(nb.found.map(f => [path.basename(f.file), f.for && f.for.id]).sort(), [['maya-a.json', 'a'], ['maya-broken.json', null]]);
  assert.match(MS.describe(nb, m, B), /found 2, none of them for this model: maya-a\.json, for another model: .*a\.gguf; maya-broken\.json \(It could not be read/);
  // a link recorded after a setup started from B wrote a file that names nothing RoundHouse knows
  const own = path.join(dir, 'maya-own.json'); fs.writeFileSync(own, JSON.stringify({ args: ['--model', path.join(dir, 'elsewhere.gguf')] }));
  MS.bind(m.id, own, B.id, [path.join(dir, 'elsewhere.gguf')], at);
  const rb = MS.readiness(m, exe, B, opts);
  assert.deepStrictEqual([rb.state, rb.via, rb.config], ['ready', 'record', own]);
  assert.strictEqual(MS.readiness(m, exe, B, { ...opts, quick: true }).state, 'ready');
  // the matcher wins: once the recorded file names another library model, the record no longer counts
  fs.writeFileSync(own, JSON.stringify({ args: ['--model', A.file] }));
  assert.strictEqual(MS.readiness(m, exe, B, opts).state, 'needs-setup');
  assert.strictEqual(MS.readiness(m, exe, B, { ...opts, quick: true }).state, 'needs-setup', 'the library says the same as Start');
  // the record counts only while the file names what it named when it was linked
  fs.writeFileSync(own, JSON.stringify({ args: ['--model', path.join(dir, 'another-elsewhere.gguf')] }));
  assert.strictEqual(MS.readiness(m, exe, B, opts).state, 'needs-setup', 'rewritten for some other model: no longer B\'s');
  fs.writeFileSync(own, JSON.stringify({ args: ['--model', path.join(dir, 'elsewhere.gguf')] }));
  assert.strictEqual(MS.readiness(m, exe, B, opts).via, 'record', 'back to what it named');
  fs.rmSync(own);
  const gone = MS.readiness(m, exe, B, opts);
  assert.deepStrictEqual([gone.state, gone.config], ['gone', own]);
  assert.match(MS.describe(gone, m, B), /is not there any more/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('before and after a setup: a new file, or one with another time, counts; without a snapshot, files changed after the window opened', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-snap-'));
  const exe = path.join(dir, '.venv', 'Scripts', 'python.exe');
  const m = { id: 't', name: 'T', kind: 'process', modelSetup: { configs: '{exe_dir}/../../maya-*.json', names: ['arg:--model'] } };
  const old = path.join(dir, 'maya-old.json'); fs.writeFileSync(old, '{}'); fs.utimesSync(old, new Date(Date.now() - 3600e3), new Date(Date.now() - 3600e3));
  const snap = MS.snapshot(m, exe);
  assert.deepStrictEqual(Object.keys(snap), [old]);
  const since = Date.now();
  fs.writeFileSync(path.join(dir, 'maya-new.json'), '{}');
  assert.deepStrictEqual(MS.changed(m, exe, snap, since).map(c => path.basename(c.file)), ['maya-new.json']);
  assert.deepStrictEqual(MS.changed(m, exe, null, since).map(c => path.basename(c.file)), ['maya-new.json'], 'no snapshot: files changed after it opened');
  fs.utimesSync(old, new Date(), new Date());
  assert.deepStrictEqual(MS.changed(m, exe, snap, since).map(c => path.basename(c.file)).sort(), ['maya-new.json', 'maya-old.json']);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- the engine's own folder, found by its marker files (engineDir, spec section 24) ----
const engines = require('../../lib/engines');
const touch = (...p) => { fs.mkdirSync(path.dirname(path.join(...p)), { recursive: true }); fs.writeFileSync(path.join(...p), ''); };
test('the engine\'s folder is found by its marker files whatever depth the program is at, and its settings files with it', () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-home-'));
  const poly = plugin('polystrata'), maya = plugin('project-maya');
  // PolyStrata: the engine's folder is terminal\ (serve\server.py and polystrata.py), with a .venv or an embedded Python;
  // the checkout's top folder also has a polystrata.py, but no serve\ folder
  const ps = path.join(top, 'PolyStrata'); touch(ps, 'polystrata.py'); touch(ps, 'terminal', 'serve', 'server.py'); touch(ps, 'terminal', 'polystrata.py');
  touch(ps, 'terminal', 'strata-qwen.json');
  for (const exe of [path.join(ps, 'terminal', '.venv', 'Scripts', 'python.exe'), path.join(ps, 'terminal', 'python', 'python.exe'), path.join(ps, 'terminal', '.venv', 'bin', 'python')]) {
    assert.strictEqual(engines.engineDir(poly, exe), path.join(ps, 'terminal'), exe);
    assert.deepStrictEqual(MS.readConfigs({ ...poly, kind: 'process' }, exe).map(c => c.file), [path.join(ps, 'terminal', 'strata-qwen.json')]);
    const b = buildArgs(poly, exe, { id: 'q', name: 'Q', file: path.join(top, 'q.gguf'), format: 'gguf' }, 7801, 'Q', {}, '', [], 'preview', path.join(ps, 'terminal', 'strata-qwen.json'));
    assert.strictEqual(path.resolve(b.args[0]), path.join(ps, 'terminal', 'serve', 'server.py'));
    assert.strictEqual(b.cwd, path.join(ps, 'terminal'));
  }
  // Maya: the repository's top folder (serve\server.py and maya.py)
  const my = path.join(top, 'project-maya'); touch(my, 'serve', 'server.py'); touch(my, 'maya.py');
  for (const exe of [path.join(my, '.venv', 'Scripts', 'python.exe'), path.join(my, 'python', 'python.exe')]) assert.strictEqual(engines.engineDir(maya, exe), my);
  // the help entry uses the same folder
  assert.deepStrictEqual(maya.help, [['{engine_dir}/serve/server.py', '--help']]);
  fs.rmSync(top, { recursive: true, force: true });
});

test('when the marker files are not found, the start says so instead of asking for a setup', () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-nohome-'));
  const exe = path.join(top, 'somewhere', 'python.exe'); touch(exe);
  const m = { ...plugin('project-maya'), kind: 'process' };
  assert.strictEqual(engines.engineDir(m, exe), null);
  const r = MS.readiness(m, exe, { id: 'x', name: 'X', file: path.join(top, 'x.gguf'), format: 'gguf' }, { models: [], roots: [] });
  assert.deepStrictEqual([r.state, r.exeDir], ['no-engine-dir', path.dirname(exe)]);
  const said = MS.describe(r, m, { name: 'X' });
  assert.strictEqual(said, `Project Maya's own folder was not found from ${path.dirname(exe)}: RoundHouse looks there and in the folders above it for the one that holds serve/server.py and maya.py, and none does. Choose Project Maya's program inside its own folder on the Engines page.`);
  assert.ok(!SUGGESTS.test(said), 'setting the model up would not help, so it is not suggested');
  assert.ok(buildArgs(m, exe, { id: 'x', name: 'X', file: path.join(top, 'x.gguf'), format: 'gguf' }, 7801, 'X').args.includes('{engine_dir}/serve/server.py'), 'a preview shows what is missing');
  fs.rmSync(top, { recursive: true, force: true });
});

// ---- a model inside another model's folder ----
for (const [label, P, S] of STYLES) {
  test(`a path inside a model's folder counts only when no folder in between holds a model (${label})`, () => {
    const X = P.join(S.models, 'A', 'x.gguf'), Y = P.join(S.models, 'A', 'sub', 'y.gguf');
    const crowded = MS.crowdedOf([X, Y].map(libModel), [S.models]);
    const sp = { configs: 'x', names: ['arg:--pack'] };
    const c = p => [{ file: P.join(S.root, 'x-a.json'), json: { args: ['--pack', p] } }];
    assert.strictEqual(MS.match(sp, c(P.join(S.models, 'A', 'pack')), asModel(X), crowded)[0].score, 1);
    assert.deepStrictEqual(MS.match(sp, c(P.join(S.models, 'A', 'sub', 'pack')), asModel(X), crowded), [], 'the pack under sub is not X\'s');
    assert.deepStrictEqual(MS.match(sp, c(P.join(S.models, 'A', 'sub', 'deeper', 'pack')), asModel(X), crowded), []);
    assert.strictEqual(MS.match(sp, c(P.join(S.models, 'A', 'sub', 'pack')), asModel(Y), crowded)[0].score, 1, 'it is Y\'s');
  });
}

// ---- links and junctions: a name and a model that lead to the same place match ----
test('a model reached through a linked folder matches a settings file that names the real path, and the other way round', t => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-link-'));
  const real = path.join(top, 'real'); touch(real, 'A', 'a.gguf');
  const link = path.join(top, 'linked');
  try { fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir'); } catch (e) { fs.rmSync(top, { recursive: true, force: true }); return t.skip(`no links here: ${e.code}`); }
  const root = path.join(top, 'engine'); touch(root, 'serve', 'server.py'); touch(root, 'maya.py');
  const exe = path.join(root, '.venv', 'Scripts', 'python.exe');
  const m = { id: 'link-maya', name: 'Link Maya', kind: 'process', engineDir: ['serve/server.py', 'maya.py'], modelSetup: { configs: '{engine_dir}/maya-*.json', names: ['arg:--model'] } };
  const viaLink = path.join(link, 'A', 'a.gguf'), viaReal = path.join(real, 'A', 'a.gguf');
  fs.writeFileSync(path.join(root, 'maya-a.json'), JSON.stringify({ args: ['--model', viaLink] }));
  // the library lists the real file (its own "real" too); the settings file names it through the link
  const r1 = MS.readiness(m, exe, { id: 'a', name: 'A', file: viaReal, real: fs.realpathSync(viaReal), format: 'gguf' }, { models: [], roots: [top] });
  assert.strictEqual(r1.state, 'ready', JSON.stringify(r1));
  fs.writeFileSync(path.join(root, 'maya-a.json'), JSON.stringify({ args: ['--model', viaReal] }));
  // the library lists it through the link and has not worked out where it leads
  const r2 = MS.readiness(m, exe, { id: 'a', name: 'A', file: viaLink, format: 'gguf' }, { models: [], roots: [top] });
  assert.strictEqual(r2.state, 'ready', JSON.stringify(r2));
  fs.rmSync(top, { recursive: true, force: true });
});

// ---- path forms: \\?\ prefixes and //host/share are the paths they stand for ----
test('\\\\?\\ prefixes, //host/share and \\\\host\\share compare as the same path; a drive-relative name names nothing', () => {
  const sp = { configs: 'x', names: ['arg:--model'] };
  const one = (named, file) => MS.match(sp, [{ file: 'E:\\maya\\x-a.json', json: { args: ['--model', named] } }], asModel(file), MS.crowdedOf([libModel(file)], []));
  assert.strictEqual(one('//nas/models/Q/q.gguf', '\\\\nas\\models\\Q\\q.gguf')[0].score, 3);
  assert.strictEqual(one('\\\\?\\E:\\M\\Q\\q.gguf', 'E:\\M\\Q\\q.gguf')[0].score, 3);
  assert.strictEqual(one('\\\\?\\UNC\\nas\\models\\Q\\q.gguf', '\\\\nas\\models\\Q\\q.gguf')[0].score, 3);
  assert.strictEqual(one('E:\\M\\Q\\q.gguf', '\\\\?\\E:\\M\\Q\\q.gguf')[0].score, 3, 'a model listed with the prefix');
  assert.deepStrictEqual(one('E:M\\Q\\q.gguf', 'E:\\M\\Q\\q.gguf'), [], 'E:M\\Q is relative to a folder only that drive\'s shell knew');
  assert.strictEqual(MS.styleOf('//nas/share/x'), path.win32);
  assert.strictEqual(MS.realOf('\\\\nas-that-is-not-there\\share\\x.gguf'), '\\\\nas-that-is-not-there\\share\\x.gguf', 'a network path is not looked up');
});

test('a pattern on a network share starts from that share', () => {
  assert.deepStrictEqual(engines.globStart('\\\\nas\\share\\maya\\maya-*.json', true), ['\\\\nas\\share\\', ['maya', 'maya-*.json']]);
  assert.deepStrictEqual(engines.globStart('//nas/share/maya/maya-*.json', true), ['\\\\nas\\share\\', ['maya', 'maya-*.json']]);
  assert.deepStrictEqual(engines.globStart('E:\\maya\\maya-*.json', true), ['E:\\', ['maya', 'maya-*.json']]);
  assert.deepStrictEqual(engines.globStart('/opt/maya/maya-*.json', false), ['/', ['opt', 'maya', 'maya-*.json']]);
});

// ---- untrusted settings files: only their own keys, never too many or too big ----
test('a settings file\'s values are read by its own keys only, and its warnings likewise', () => {
  const sp = { configs: 'x', names: ['{installer.constructor.name}', '{installer.gguf}'], warnings: [{ has: 'api_key', say: '{file} sets an API key.' }, { has: 'toString', say: 'never' }] };
  const c = { file: 'C:\\maya\\maya-a.json', json: JSON.parse('{"installer":{"__proto__":{"gguf":"C:\\\\m\\\\a.gguf"}},"api_key":"k"}') };
  assert.deepStrictEqual(MS.namesOf(sp, c), [], 'neither Object\'s own names nor an inherited value');
  assert.deepStrictEqual(MS.warningsFor(sp, c), ['maya-a.json sets an API key.']);
  for (const v of ['', [], {}, null, false, 0]) assert.deepStrictEqual(MS.warningsFor(sp, { file: 'x.json', json: { api_key: v } }), [], JSON.stringify(v));
  assert.deepStrictEqual(MS.warningsFor(sp, { file: 'x.json', json: { api_key: ['a'] } }), ['x.json sets an API key.']);
});

test('a settings file over 1 MB is not read, and a plug-in\'s pattern reads at most 200 files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-caps-'));
  const exe = path.join(dir, '.venv', 'Scripts', 'python.exe');
  const m = { id: 'caps', name: 'Caps', kind: 'process', modelSetup: { configs: '{exe_dir}/../../c-*.json', names: ['arg:--model'] } };
  fs.writeFileSync(path.join(dir, 'c-big.json'), `{"args":["--model","x.gguf"],"pad":"${'x'.repeat(MS.MAX_FILE)}"}`);
  const big = MS.readConfigs(m, exe);
  assert.strictEqual(big.length, 1); assert.strictEqual(big[0].json, null); assert.match(big[0].error, /larger than 1 MB/);
  for (let i = 0; i < MS.MAX_FILES + 20; i++) fs.writeFileSync(path.join(dir, `c-${String(i).padStart(3, '0')}.json`), '{}');
  assert.strictEqual(MS.readConfigs(m, exe).length, MS.MAX_FILES);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- links recorded after a setup ----
test('a file that names no library model is linked to the setup\'s model only when it names no model file of another family that is on disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bind-'));
  const m = { id: 'bind-test', name: 'Bind', kind: 'process', formats: ['gguf'], accepts: { gguf: { nameMatches: 'glm-?5\\.3|deepseek-?v4\\.1', nameExcludes: 'mmproj' } }, modelSetup: { configs: 'x', names: ['arg:--model', 'arg:--pack'] } };
  const glm = { id: 'g', name: 'GLM-5.3-Flash Q4', file: path.join(dir, 'lib', 'GLM-5.3-Flash-Q4.gguf'), format: 'gguf' };
  const cfg = model => ({ file: path.join(dir, 'maya-x.json'), json: { args: ['--model', model, '--pack', path.join(dir, 'pack')] } });
  const ds = path.join(dir, 'elsewhere', 'DeepSeek-V4.1-Flash.gguf'), glm2 = path.join(dir, 'elsewhere', 'GLM5.3-Flash-Q2.gguf');
  assert.strictEqual(MS.bindable(m, cfg(ds), glm), true, 'not on disk: a path written another way, or a download not scanned yet');
  touch(ds); touch(glm2);
  assert.strictEqual(MS.bindable(m, cfg(ds), glm), false, 'another family\'s model file that is there: another model was chosen');
  assert.strictEqual(MS.bindable(m, cfg(glm2), glm), true, 'the same family');
  assert.strictEqual(MS.bindable({ ...m, accepts: {} }, cfg(glm2), glm), false, 'no nameMatches: nothing to tell the family by');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('links whose file is gone or whose model left the library are forgotten, but never on an empty library', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-prune-'));
  const keep = path.join(dir, 'maya-keep.json'), gone = path.join(dir, 'maya-gone.json'), left = path.join(dir, 'maya-left.json');
  for (const f of [keep, left]) fs.writeFileSync(f, '{}');
  const id = `prune-${path.basename(dir)}`;
  MS.bind(id, keep, 'm1', []); MS.bind(id, gone, 'm1', []); MS.bind(id, left, 'm-removed', []);
  assert.strictEqual(MS.prune([]), 0);
  MS.prune([{ id: 'm1', file: 'x' }]);
  assert.deepStrictEqual(Object.keys(MS.records()[id] || {}), [keep]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a model with no file cannot be started by an engine set up per model, and says so', () => {
  const m = { id: 'nf', name: 'NF', kind: 'process', modelSetup: { configs: '{exe_dir}/x-*.json', names: ['arg:--model'] } };
  const r = MS.readiness(m, path.join(os.tmpdir(), 'python'), { id: 'svc', name: 'A service model' }, {});
  assert.strictEqual(r.state, 'no-file');
});

test('a start with {config} or {engine_dir} still in its command or folder is refused before anything runs', async () => {
  const { start } = require('../../lib/runner');
  const model = { id: 'x', name: 'Model X', file: path.join(os.tmpdir(), 'x.gguf'), format: 'gguf' };
  const go = manifest => start({ manifest: { formats: ['gguf'], ...manifest }, exe: process.execPath, model, values: {}, extra: '', options: [] });
  await assert.rejects(go({ id: 'u1', name: 'Unfilled', command: ['{exe}', '--config', '{config}', '--port', '{port}'] }), /^Error: Unfilled starts a model with the settings file its own setup wrote for it, and RoundHouse has none for Model X, so it was not started\.$/);
  await assert.rejects(go({ id: 'u2', name: 'No Home', engineDir: ['serve/not-there.py'], command: ['{exe}', '{engine_dir}/serve/server.py', '-m', '{model}', '--port', '{port}'] }), /No Home's own folder was not found from /);
  await assert.rejects(go({ id: 'u3', name: 'No Home', engineDir: ['serve/not-there.py'], cwd: '{engine_dir}', command: ['{exe}', '-m', '{model}', '--port', '{port}'] }), /No Home's own folder was not found/);
});
