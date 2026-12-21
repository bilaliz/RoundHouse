'use strict';
// scripts/record-setup.js against a made-up engine folder: it copies the settings files redacted, and writes what the
// matcher answers for each model, without changing the engine's folder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const { tinyGguf: writeGguf } = require('../harness');
const tinyGguf = f => { fs.mkdirSync(path.dirname(f), { recursive: true }); writeGguf(f); };

test('record-setup copies an engine\'s settings files redacted, with the matcher\'s answers', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-record-')));
  try {
    const home = path.join(tmp, 'home'), models = path.join(home, 'models'), engine = path.join(tmp, 'engine'), plugins = path.join(tmp, 'plugins'), out = path.join(tmp, 'out');
    for (const d of [path.join(models, 'A'), path.join(models, 'B'), path.join(models, 'C'), path.join(engine, 'bin'), plugins, path.join(tmp, 'data')]) fs.mkdirSync(d, { recursive: true });
    for (const [d, f] of [['A', 'a-model.gguf'], ['B', 'b-model.gguf'], ['C', 'c-model.gguf']]) tinyGguf(path.join(models, d, f));
    const exe = path.join(engine, 'bin', 'prog.exe'); fs.writeFileSync(exe, '');
    fs.writeFileSync(path.join(plugins, 'rec-test.json'), JSON.stringify({ id: 'rec-test', name: 'Record test', formats: ['gguf'],
      command: ['{exe}', '--config', '{config}', '--port', '{port}'],
      modelSetup: { configs: '{exe_dir}/../rec-*.json', names: ['arg:--model', '{installer.model_dir}'] } }));
    const a = { args: ['--model', path.join(models, 'A', 'a-model.gguf'), '--api-key', 'hunter2', '--log', path.join(engine, 'rec-a.log')], api_key: 'sk-abcdefghijklmnop', cwd: engine };
    const b = { args: [], installer: { model_dir: path.join(models, 'B'), hf_token: 'hf_abcdefghijklmnop' } };
    fs.writeFileSync(path.join(engine, 'rec-a.json'), JSON.stringify(a));
    fs.writeFileSync(path.join(engine, 'rec-b.json'), JSON.stringify(b));
    const before = fs.readdirSync(engine).map(f => [f, fs.statSync(path.join(engine, f)).mtimeMs]);

    const env = { ...process.env, ROUNDHOUSE_DATA: path.join(tmp, 'data'), ROUNDHOUSE_ENGINES: plugins, ROUNDHOUSE_USER_ENGINES: path.join(tmp, 'data', 'engines'), USERPROFILE: home, HOME: home };
    const said = execFileSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'record-setup.js'), 'rec-test', '--exe', exe, '--roots', models, '--out', out, '--case', 'mine', '--version', '9.9'], { env, encoding: 'utf8' });
    assert.match(said, /2 settings file\(s\), 3 model\(s\)/, said);

    const dir = path.join(out, 'rec-test', 'mine');
    const kase = JSON.parse(fs.readFileSync(path.join(dir, 'case.json'), 'utf8'));
    assert.strictEqual(kase.source, 'real'); assert.strictEqual(kase.engineVersion, '9.9');
    assert.deepStrictEqual(kase.roots, ['{models}']);
    assert.deepStrictEqual(kase.expect, { '{models}\\A\\a-model.gguf': 'rec-a.json', '{models}\\B\\b-model.gguf': 'rec-b.json', '{models}\\C\\c-model.gguf': null });
    assert.deepStrictEqual(Object.keys(kase.mtimes).sort(), ['rec-a.json', 'rec-b.json']);

    const ra = JSON.parse(fs.readFileSync(path.join(dir, 'rec-a.json'), 'utf8'));
    assert.deepStrictEqual(ra, { args: ['--model', '{models}\\A\\a-model.gguf', '--log', '{root}\\rec-a.log'], cwd: '{root}' }, 'paths redacted, --api-key and api_key gone');
    const rb = JSON.parse(fs.readFileSync(path.join(dir, 'rec-b.json'), 'utf8'));
    assert.deepStrictEqual(rb, { args: [], installer: { model_dir: '{models}\\B' } });
    const all = fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    assert.ok(!all.includes(tmp) && !all.includes(tmp.replace(/\\/g, '\\\\')), 'no path of this computer is left');
    assert.ok(!/hunter2|sk-abc|hf_abc/.test(all), 'no secret is left');

    assert.deepStrictEqual(fs.readdirSync(engine).map(f => [f, fs.statSync(path.join(engine, f)).mtimeMs]), before, 'the engine folder is unchanged');
    // a second run does not overwrite the case without --force
    assert.throws(() => execFileSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'record-setup.js'), 'rec-test', '--exe', exe, '--roots', models, '--out', out, '--case', 'mine'], { env, encoding: 'utf8', stdio: 'pipe' }), /is there already/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// a made-up engine with one settings file, recorded with the given folders; returns [exit code, output, case folder]
function recordOnce(tmp, settings, { roots, force = false } = {}) {
  const home = path.join(tmp, 'home'), engine = path.join(tmp, 'engine'), plugins = path.join(tmp, 'plugins'), out = path.join(tmp, 'out');
  for (const d of [path.join(engine, 'bin'), plugins, path.join(tmp, 'data'), home]) fs.mkdirSync(d, { recursive: true });
  const exe = path.join(engine, 'bin', 'prog.exe'); fs.writeFileSync(exe, '');
  fs.writeFileSync(path.join(plugins, 'rec-test.json'), JSON.stringify({ id: 'rec-test', name: 'Record test', formats: ['gguf'], command: ['{exe}', '--config', '{config}', '--port', '{port}'],
    modelSetup: { configs: '{exe_dir}/../rec-*.json', names: ['arg:--model'] } }));
  fs.writeFileSync(path.join(engine, 'rec-a.json'), JSON.stringify(settings));
  const env = { ...process.env, ROUNDHOUSE_DATA: path.join(tmp, 'data'), ROUNDHOUSE_ENGINES: plugins, ROUNDHOUSE_USER_ENGINES: path.join(tmp, 'data', 'engines'), USERPROFILE: home, HOME: home };
  const args = [path.join(__dirname, '..', '..', 'scripts', 'record-setup.js'), 'rec-test', '--exe', exe, '--roots', roots.join(';'), '--out', out, '--case', 'c', ...(force ? ['--force'] : [])];
  try { return [0, execFileSync(process.execPath, args, { env, encoding: 'utf8', stdio: 'pipe' }), path.join(out, 'rec-test', 'c')]; }
  catch (e) { return [e.status, `${e.stdout}${e.stderr}`, path.join(out, 'rec-test', 'c')]; }
}

test('record-setup redacts every model folder, and secrets inside longer values', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-record2-')));
  try {
    const one = path.join(tmp, 'lib-one'), two = path.join(tmp, 'lib-two');
    tinyGguf(path.join(one, 'A', 'a-model.gguf')); tinyGguf(path.join(two, 'B', 'b-model.gguf'));
    const [code, said, dir] = recordOnce(tmp, { args: ['--model', path.join(two, 'B', 'b-model.gguf'), '--header=Authorization: Bearer abcdefghijklmnop'],
      url: 'https://me:hunter2pass@example.com/x', note: 'key is sk-abcdefghijklmnopqrst here' }, { roots: [one, two] });
    assert.strictEqual(code, 0, said);
    const ra = JSON.parse(fs.readFileSync(path.join(dir, 'rec-a.json'), 'utf8'));
    assert.deepStrictEqual(ra, { args: ['--model', '{models2}\\B\\b-model.gguf', '--header=Authorization: {redacted}'], url: 'https://{redacted}@example.com/x', note: 'key is {redacted} here' });
    const kase = JSON.parse(fs.readFileSync(path.join(dir, 'case.json'), 'utf8'));
    assert.deepStrictEqual(kase.roots, ['{models}', '{models2}']);
    assert.deepStrictEqual(kase.expect, { '{models}\\A\\a-model.gguf': null, '{models2}\\B\\b-model.gguf': 'rec-a.json' });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('record-setup removes what it wrote and stops when a path of this computer is left, unless --force', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-record3-')));
  try {
    const lib = path.join(tmp, 'lib'); tinyGguf(path.join(lib, 'A', 'a-model.gguf'));
    const elsewhere = path.join(tmp, 'elsewhere', 'draft.gguf');
    const settings = { args: ['--model', path.join(lib, 'A', 'a-model.gguf'), '--draft', elsewhere], lib_dirs: ['C:\\Program Files\\NVIDIA GPU Computing Toolkit\\CUDA\\v13.5\\bin'] };
    const [code, said, dir] = recordOnce(tmp, settings, { roots: [lib] });
    assert.strictEqual(code, 1, said);
    assert.match(said, /were not redacted, and may be personal:\s+path: .*draft\.gguf/);
    assert.ok(!/Program Files/.test(said), 'the system\'s own folders are not personal');
    assert.ok(!fs.existsSync(dir), 'what it wrote is removed');
    const [code2, said2] = recordOnce(tmp, settings, { roots: [lib], force: true });
    assert.strictEqual(code2, 0, said2); assert.match(said2, /Kept with --force, not redacted/); assert.ok(fs.existsSync(dir));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
