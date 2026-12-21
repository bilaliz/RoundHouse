'use strict';
// Reading an engine's settings (spec section 26): a help run that failed never replaces a good reading, is tried again
// after 10 minutes, and says why in plain words; "helpStamp", "noOptions" and the featured floor.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const engines = require('../../lib/engines');

const exe = process.execPath;   // every fake engine here is node running a few lines
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-opts-'));
// A fake help: prints two options when its mode file says "good", else what its mode file holds, on stderr, exit 1.
// Each run adds a line to its count file, so a test can tell whether the help ran.
const HELP = "const fs=require('fs');const [mode,count]=process.argv.slice(1);fs.appendFileSync(count,'x');const t=fs.readFileSync(mode,'utf8');"
  + "if(t==='good'){console.log('  --ctx-size N      Context size (default: 4096)');console.log('  --threads N       CPU threads');}else{console.error(t);process.exit(1);}";
function fake(id, extra = {}) {
  const mode = path.join(dir, `${id}.mode`), count = path.join(dir, `${id}.count`);
  fs.writeFileSync(mode, 'good'); fs.writeFileSync(count, '');
  const m = { id, name: id, kind: 'process', command: ['{exe}'], managed: [], featured: [], options: [], help: [['-e', HELP, mode, count]], ...extra };
  return { m, set: t => fs.writeFileSync(mode, t), runs: () => fs.readFileSync(count, 'utf8').length };
}
const TRACE = 'Traceback (most recent call last):\n  File "serve/server.py", line 30, in <module>\n    import jinja2\nModuleNotFoundError: No module named \'jinja2\'';
const MIN = 60000;

test('a help that fails with a traceback keeps the earlier good reading and says why', async () => {
  const f = fake('keeps-good');
  const t0 = 1e12;
  const good = await engines.options(f.m, exe, false, t0);
  assert.deepStrictEqual(good.options.map(o => o.flag), ['--ctx-size', '--threads']);
  assert.strictEqual(good.helpError, undefined);
  f.set(TRACE);
  const bad = await engines.options(f.m, exe, true, t0 + MIN);     // Read settings again
  assert.deepStrictEqual(bad.options.map(o => o.flag), ['--ctx-size', '--threads'], 'the good list stays');
  assert.strictEqual(bad.from, 'earlier');
  assert.strictEqual(bad.helpError.why, "Its Python stopped with an error: ModuleNotFoundError: No module named 'jinja2'.");
  assert.strictEqual(bad.helpError.fix, 'A start will likely fail the same way.');
  assert.strictEqual(bad.helpError.at, t0 + MIN);
  assert.strictEqual(bad.readAt, t0, 'the list is still the one read first');
  // the reading on disk is the good one; the failed text is kept beside it
  const data = path.join(process.env.ROUNDHOUSE_DATA, 'options');
  assert.match(fs.readFileSync(path.join(data, 'keeps-good.help.txt'), 'utf8'), /--ctx-size/);
  assert.match(fs.readFileSync(path.join(data, 'keeps-good.help-failed.txt'), 'utf8'), /jinja2/);
  assert.deepStrictEqual(engines.optionsNow(f.m, exe).helpError, bad.helpError);
});

test('a first reading that fails shows the plug-in\'s options with the reason, and is tried again after 10 minutes', async () => {
  const f = fake('first-fails', { options: [{ flag: '--env', type: 'text', place: 'before' }, { flag: '--pull', choices: ['missing', 'never'] }] });
  f.set('failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine; check if the path is correct and if the daemon is running');
  const t0 = 2e12;
  const a = await engines.options(f.m, exe, false, t0);
  assert.deepStrictEqual(a.options.map(o => o.flag), ['--env', '--pull']);
  assert.strictEqual(a.from, 'plugin');
  assert.strictEqual(a.helpError.why, 'Docker is not running.');
  assert.match(a.helpError.fix, /^Start Docker( Desktop)?, then press Read settings again\.$/);
  assert.strictEqual(f.runs(), 1);
  await engines.options(f.m, exe, false, t0 + 9 * MIN);
  assert.strictEqual(f.runs(), 1, 'not tried again within 10 minutes');
  f.set('good');
  const b = await engines.options(f.m, exe, false, t0 + 11 * MIN);
  assert.strictEqual(f.runs(), 2, 'tried again after 10 minutes');
  assert.strictEqual(b.helpError, undefined);
  assert.deepStrictEqual(b.options.map(o => o.flag), ['--ctx-size', '--threads', '--env', '--pull']);
  await engines.options(f.m, exe, false, t0 + 60 * MIN);
  assert.strictEqual(f.runs(), 2, 'a good reading is kept as before');
});

test('the rules that decide a reading failed', async () => {
  const cases = [
    ["Error: 'nvidia-smi' command not found.", 'Its container could not reach the graphics card.'],
    ["Unable to find image 'vllm/vllm-openai:latest' locally\ndocker: Error response from daemon: No such image: vllm/vllm-openai:latest.", 'Its Docker image is not on this computer yet.'],
    ['vllm was not found inside WSL. Install it there first.', 'vllm was not found inside WSL. Install it there first.'],
    ['segfault somewhere', 'It stopped with exit code 1 before listing any setting. It said: segfault somewhere.'],
  ];
  let n = 0;
  for (const [said, why] of cases) {
    const f = fake(`rule-${n++}`); f.set(said);
    const o = await engines.options(f.m, exe, false, 3e12);
    assert.strictEqual(o.helpError && o.helpError.why, why, said);
  }
  // the engine's own Python package missing: the Python to choose, on the Engines page
  const py = { id: 'rule-py', name: 'py', kind: 'process', command: ['{exe}'], help: [['-e', "console.error(\"python.exe: Error while finding module specification for 'llama_cpp.server' (ModuleNotFoundError: No module named 'llama_cpp')\");process.exit(1)", '--', '-m', 'llama_cpp.server', '--help']] };
  const o = await engines.options(py, exe, false, 3e12);
  assert.strictEqual(o.helpError.why, `The Python RoundHouse found (${exe}) does not have llama_cpp installed.`);
  assert.strictEqual(o.helpError.fix, 'Choose the Python that has llama_cpp installed with Change location on the Engines page.');
  // a help that exits with an error but lists its options is a reading, as before
  const ok = { id: 'rule-exit1', name: 'x', kind: 'process', command: ['{exe}'], help: [['-e', "console.log('  --port N   Port');console.log('  --seed N   Seed');process.exit(2)"]] };
  const r = await engines.options(ok, exe, false, 3e12);
  assert.strictEqual(r.helpError, undefined);
  assert.deepStrictEqual(r.options.map(x => x.flag), ['--port', '--seed']);
  // one that runs out of time
  const slow = { id: 'rule-slow', name: 'x', kind: 'process', command: ['{exe}'], helpTimeoutSec: 1, help: [['-e', 'setTimeout(()=>{},20000)']] };
  const s = await engines.options(slow, exe, false, 3e12);
  assert.strictEqual(s.helpError.why, 'It did not finish listing its settings within 5 seconds.');
});

test('a cache written before this change is judged by the help text it kept', async () => {
  const f = fake('old-cache');
  const data = path.join(process.env.ROUNDHOUSE_DATA, 'options'); fs.mkdirSync(data, { recursive: true });
  await engines.options(f.m, exe, false, 4e12);            // writes a good cache with today's stamp
  const c = JSON.parse(fs.readFileSync(path.join(data, 'old-cache.json'), 'utf8'));
  // the old shape: no "judged", the failed Docker text kept as the help text, only the plug-in's options
  fs.writeFileSync(path.join(data, 'old-cache.json'), JSON.stringify({ stamp: c.stamp, readAt: 1, options: [] }));
  fs.writeFileSync(path.join(data, 'old-cache.help.txt'), "\nError: 'nvidia-smi' command not found.\n\n");
  f.set("Error: 'nvidia-smi' command not found.");
  const before = f.runs();
  const o = await engines.options(f.m, exe, false, 4e12 + 1);
  assert.strictEqual(f.runs(), before + 1, 'read again at once');
  assert.strictEqual(o.helpError.why, 'Its container could not reach the graphics card.');
  // an old cache whose help text was real stays as it was, without running the help
  fs.writeFileSync(path.join(data, 'old-cache.json'), JSON.stringify({ stamp: c.stamp, readAt: 1, options: c.options }));
  fs.writeFileSync(path.join(data, 'old-cache.help.txt'), '  --ctx-size N      Context size\n');
  const after = f.runs();
  const p = await engines.options(f.m, exe, false, 4e12 + 2);
  assert.strictEqual(f.runs(), after);
  assert.strictEqual(p.helpError, undefined);
  assert.strictEqual(p.options.length, 2);
});

test('"helpStamp": a changed answer reads the help again, a failing one does not', async () => {
  const stampFile = path.join(dir, 'stamp.txt'); fs.writeFileSync(stampFile, 'sha256:one');
  const f = fake('stamped', { helpStamp: ['-e', "const t=require('fs').readFileSync(process.argv[1],'utf8');if(t==='fail')process.exit(1);console.log(t)", stampFile] });
  const t0 = 5e12;
  await engines.options(f.m, exe, false, t0);
  assert.strictEqual(f.runs(), 1);
  await engines.options(f.m, exe, false, t0 + 11 * MIN);
  assert.strictEqual(f.runs(), 1, 'the same stamp keeps the reading');
  fs.writeFileSync(stampFile, 'sha256:two');
  await engines.options(f.m, exe, false, t0 + 22 * MIN);
  assert.strictEqual(f.runs(), 2, 'a new image is read again');
  fs.writeFileSync(stampFile, 'fail');
  await engines.options(f.m, exe, false, t0 + 33 * MIN);
  assert.strictEqual(f.runs(), 2, 'a stamp that fails is ignored');
});

test('"noOptions" is the reason shown when there is nothing to set, and must be a sentence', async () => {
  const m = { id: 'no-opts', name: 'Voice', kind: 'process', command: ['{exe}'], help: [], noOptions: 'Its one voice model is always loaded, so there is nothing to set at start.' };
  const o = await engines.options(m, exe, false, 6e12);
  assert.deepStrictEqual(o.options, []);
  assert.strictEqual(o.error, m.noOptions);
  const load = x => () => engines._normalize({ id: 'x', command: ['{exe}', '{model}', '{port}'], ...x }, 'x.json');
  assert.throws(load({ noOptions: '' }), /"noOptions" must be one sentence/);
  assert.throws(load({ noOptions: ['a'] }), /"noOptions"/);
  assert.throws(load({ helpStamp: 'docker image inspect' }), /"helpStamp" must be a command/);
  assert.throws(load({ featured: [{ flag: '--x', type: 'checkbox' }] }), /type RoundHouse does not know/);
  assert.throws(load({ featured: [{ flag: '--x', choices: 'a|b' }] }), /"choices"/);
  assert.ok(load({ noOptions: 'Nothing to set.', helpStamp: ['image', 'inspect', 'x'], featured: [{ flag: '--x', type: 'bool' }] })());
});

test('the featured floor: every featured setting is offered, typed, and marked when the help did not list it', () => {
  const m = { featured: [
    { flag: '--ctx-size', label: 'Context' },                                      // listed by the help: unchanged
    { flag: '--enable-auto-tool-choice', label: 'Tools', type: 'bool', hint: 'Lets the model call tools.' },
    { flag: '--kv-cache-dtype', label: 'Cache', choices: ['auto', 'fp8'] },
    { flag: '--max-model-len', label: 'Context length' },                          // typical values: a number
    { flag: '--tool-call-parser', label: 'Tool-call format', suggest: ['hermes'] }, // values suggested: text
    { flag: '--turbo', label: 'Turbo', hint: 'Faster settings.' },                   // nothing known: not editable
  ] };
  const list = [{ flag: '--ctx-size', aliases: ['-c'], type: 'number', section: 'General', desc: '' }];
  const out = engines.withFeatured(m, list);
  assert.strictEqual(out[0], list[0]);
  const by = Object.fromEntries(out.slice(1).map(o => [o.flag, o]));
  assert.deepStrictEqual(Object.keys(by), ['--enable-auto-tool-choice', '--kv-cache-dtype', '--max-model-len', '--tool-call-parser', '--turbo']);
  assert.strictEqual(by['--enable-auto-tool-choice'].type, 'bool');
  assert.strictEqual(by['--enable-auto-tool-choice'].desc, 'Lets the model call tools.');
  assert.deepStrictEqual([by['--kv-cache-dtype'].type, by['--kv-cache-dtype'].choices], ['enum', ['auto', 'fp8']]);
  assert.strictEqual(by['--max-model-len'].type, 'number');
  assert.strictEqual(by['--tool-call-parser'].type, 'text');
  assert.strictEqual(by['--turbo'].type, 'unknown');
  assert.ok(out.slice(1).every(o => o.unconfirmed === true));
  assert.strictEqual(engines.withFeatured({ featured: [{ flag: '-c' }] }, list), list, 'an alias counts as listed');
});
