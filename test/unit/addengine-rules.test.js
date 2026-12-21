'use strict';
// "Add an engine": the fixed rules that read a program's help text (lib/addengine/rules.js), on the help texts RoundHouse
// recorded from 20 real engines (test/fixtures/addengine/help, from RoundHouse's own cache of their --help output, with
// this computer's paths taken out). Each is measured against the shipped plug-in's own start command: the subcommand,
// the model, the port and the address. The numbers are printed, and must not get worse.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const A = require('../../lib/addengine/rules');
const { check } = require('../../lib/addengine/check');
const { parseHelp } = require('../../lib/helpparse');

const DIR = path.join(__dirname, '..', 'fixtures', 'addengine', 'help');
const ROOT = path.join(__dirname, '..', '..');
const SUBS = ['serve', 'server', 'api', 'launch'];

// The shipped plug-in's own words for the four parts, with the WSL wrapper and a Python script taken off.
function shipped(id) {
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'engines', `${id}.json`), 'utf8'));
  let words = ((m.windows && m.windows.command) || m.command).slice(1);
  const wi = words.findIndex(w => /^(vllm|pegainfer)$/.test(w)); if (wi >= 0) words = words.slice(wi + 1);
  if (/\.py$/.test(words[0] || '')) words = words.slice(1);
  const want = { sub: SUBS.includes(words[0]) ? words[0] : null, model: null, port: null, host: null };
  words.forEach((w, i) => {
    if (/\{model(_wsl)?\}/.test(w)) want.model = i > 0 && /^-/.test(words[i - 1]) ? words[i - 1] : '{positional}';
    if (w === '{port}') want.port = words[i - 1];
    if (w === '{host}:{port}') want.port = `${words[i - 1]}={addr}`;
    if (w === '{host}') want.host = words[i - 1];
  });
  const help = ((m.windows && m.windows.help) || m.help || [['--help']])[0].filter(a => !/^(-e|bash|-lc|vllm|pegainfer)$/.test(a) && !/for v in|\.py$/.test(a));
  return { want, help, formats: (m.windows && m.windows.formats) || m.formats };
}
function measure(id) {
  const text = fs.readFileSync(path.join(DIR, `${id}.txt`), 'utf8');
  const s = shipped(id);
  const an = A.analyse({ helps: [{ args: s.help, text }], exe: `${id}.exe` });
  const F = an.found;
  const got = { sub: F.sub, model: F.model.positional ? '{positional}' : F.model.flag || null, port: F.port.addr ? `${F.port.addr}={addr}` : F.port.flag || null, host: F.host.flag || null };
  const opts = parseHelp(text);
  const same = (a, b) => (a || null) === (b || null) || (!!a && !!b && opts.some(o => { const n = [o.flag, ...(o.aliases || [])]; return n.includes(a) && n.includes(b); }));
  // a plug-in whose command names no model (it starts from its own settings file) is not one the rules can add
  const ok = Object.fromEntries(['sub', 'model', 'port', 'host'].map(k => [k, k === 'model' && !s.want.model ? false : same(s.want[k], got[k])]));
  return { id, an, got, want: s.want, ok, formats: F.formats.list, shippedFormats: s.formats, open: an.questions.filter(q => q.required).map(q => q.id) };
}
const ids = fs.readdirSync(DIR).filter(f => f.endsWith('.txt')).map(f => f.replace(/\.txt$/, '')).sort();

test('the rules recover the shipped start command of most engines from their help text alone', t => {
  const rows = ids.map(measure);
  const allFour = rows.filter(r => Object.values(r.ok).every(Boolean));
  const noQuestion = allFour.filter(r => !r.open.length);
  for (const r of rows) t.diagnostic(`${r.id.padEnd(19)} ${['sub', 'model', 'port', 'host'].map(k => `${k} ${r.ok[k] ? 'ok' : `NO (shipped ${r.want[k]}, rules ${r.got[k] || 'a question'})`}`).join(' · ')}${r.open.length ? ` · asks: ${r.open.join(', ')}` : ''} · formats ${JSON.stringify(r.formats)} (shipped ${JSON.stringify(r.shippedFormats)})`);
  t.diagnostic(`all four parts as shipped: ${allFour.length} of ${rows.length}; of those with no question at all: ${noQuestion.length}`);
  assert.strictEqual(rows.length, 20);
  assert.ok(allFour.length >= 17, `the rules got ${allFour.length} of ${rows.length} right`);
  assert.ok(noQuestion.length >= 14, `${noQuestion.length} with no question`);
  // the ones they miss, and why (the report gives these reasons)
  const miss = Object.fromEntries(rows.filter(r => !allFour.includes(r)).map(r => [r.id, Object.keys(r.ok).filter(k => !r.ok[k])]));
  assert.deepStrictEqual(miss, {
    basalt: ['model'],            // its help is the inner server's ("--model MODEL"); the shipped plug-in gives the model to basalt.exe on its own
    bigmoeonedge: ['model'],      // its help lists no model option; "-m loads that model" is only in its prose, so it is asked, with -m offered
    'project-maya': ['model'],    // it starts from its own settings file (--config), which no help rule can know: asked
  });
});

test('each engine: what the rules found', () => {
  const r = Object.fromEntries(ids.map(id => [id, measure(id)]));
  const cmd = id => A.commandOf(r[id].an.found);
  assert.deepStrictEqual(cmd('llama-cpp'), ['{exe}', '--model', '{model}', '--host', '{host}', '--port', '{port}', '--alias', '{alias}']);
  assert.deepStrictEqual(cmd('vllm-windows'), ['{exe}', 'serve', '{model}', '--host', '{host}', '--port', '{port}', '--served-model-name', '{alias}']);
  assert.deepStrictEqual(cmd('flyx'), ['{exe}', 'serve', '{model}', '--host', '{host}', '--port', '{port}', '--name', '{alias}', '--no-browser']);
  assert.deepStrictEqual(cmd('koboldcpp'), ['{exe}', '--model', '{model}', '--host', '{host}', '--port', '{port}', '--skiplauncher']);
  assert.deepStrictEqual(cmd('rustingstrata'), ['{exe}', 'serve', '--model', '{model}', '--addr', '{host}:{port}', '--alias', '{alias}']);
  assert.deepStrictEqual(cmd('sd-cpp'), ['{exe}', '--model', '{model}', '--listen-ip', '{host}', '--listen-port', '{port}']);
  assert.deepStrictEqual(cmd('ignis').slice(0, 5), ['{exe}', '--model-artifact', '{model}', '--server-bind', '{host}:{port}']);
  assert.deepStrictEqual(cmd('llamafile').slice(0, 4), ['{exe}', '--server', '--model', '{model}']);
  assert.deepStrictEqual(r.flyx.formats, ['gguf', 'flyx']);
  assert.deepStrictEqual(r.kinetic.formats, ['gguf', 'ktc']);
  assert.deepStrictEqual(r['whisper-cpp'].formats, ['bin']);
  assert.deepStrictEqual(r['vllm-windows'].formats, ['safetensors']);
  // strata: the model path, not "--model NAME" (a size) or the draft GGUF
  assert.strictEqual(r.strata.got.model, '--model-path');
  // bigmoeonedge: the question offers -m, read from its prose
  const q = r.bigmoeonedge.an.questions.find(x => x.id === 'model');
  assert.strictEqual(q.choices[0].value, '-m');
  // every flag in a draft is in the help text it came from
  for (const id of ids) for (const w of cmd(id)) if (/^-/.test(w)) assert.ok(fs.readFileSync(path.join(DIR, `${id}.txt`), 'utf8').includes(w.split('=')[0]), `${id}: ${w}`);
});

test('the subcommand comes from the top help, before its own help is read', () => {
  assert.deepStrictEqual(A.subcommands('usage: vllm [-h] {chat,complete,serve,bench} ...'), ['chat', 'complete', 'serve', 'bench']);
  assert.deepStrictEqual(A.subcommands('Usage: kinetic [OPTIONS] <COMMAND>\n\nCommands:\n  run     Chat in the terminal\n  serve   Serve OpenAI APIs\n  models  List models\n\nOptions:\n  -h, --help  Print help'), ['run', 'serve', 'models']);
  assert.deepStrictEqual(A.subcommands('Usage: kinetic.exe serve [OPTIONS] [MODEL]'), ['serve']);
  const top = A.analyse({ helps: [{ args: ['--help'], text: 'Usage: thing [OPTIONS] <COMMAND>\n\nCommands:\n  serve   Start the API server\n  pull    Download a model\n' }] });
  assert.strictEqual(top.found.sub, 'serve');
});

test('a subcommand not named serve is the server when its own help has the model and the port (Strata\'s launch)', () => {
  const top = 'usage: strata [-h] {launch,run,pull,doctor} ...\n\npositional arguments:\n  {launch,run,pull,doctor}\n    launch   start a server\n    run      chat in the terminal\n';
  const run = 'usage: strata run [-h] [--model-path PATH]\n  --model-path PATH   a .gguf model to chat with\n';
  const launch = 'usage: strata launch [-h] [--model-path PATH] [--port N]\n  --model-path PATH   the .gguf model to serve\n  --port N            port (default 8080)\n';
  const an = A.analyse({ helps: [{ args: ['--help'], text: top }, { args: ['run', '--help'], text: run }, { args: ['launch', '--help'], text: launch }, { args: ['pull', '--help'], text: 'usage: strata pull NAME\n' }] });
  assert.strictEqual(an.found.sub, 'launch');
  assert.deepStrictEqual(A.commandOf(an.found), ['{exe}', 'launch', '--model-path', '{model}', '--port', '{port}']);
  assert.deepStrictEqual(an.found.help, ['launch', '--help']);
  // run has a model but no port: not the server
  const an2 = A.analyse({ helps: [{ args: ['--help'], text: top }, { args: ['run', '--help'], text: run }] });
  assert.strictEqual(an2.found.sub, null);
});

test('questions: only what the rules left open, answered in the form, never as JSON', () => {
  const text = `usage: odd-server [options]
A small server for local models.
  --base-model PATH     the model weights to load (.gguf)
  --model-weights PATH  a checkpoint to load (.gguf)
  --listen-port N       port for the HTTP API
  --metrics-port N      port for metrics
  --http-port N         port for the web page
`;
  const an = A.analyse({ helps: [{ args: ['--help'], text }], exe: 'C:\\path\\to\\odd-server.exe' });
  assert.deepStrictEqual(an.questions.map(q => [q.id, q.required, q.choices.map(c => c.value)]), [
    ['model', true, ['--base-model', '--model-weights']],
    ['port', true, ['--listen-port', '--http-port']],
  ]);
  assert.strictEqual(an.questions[1].text, 'Which of these is the port setting?');
  assert.throws(() => A.build(an, {}), /model and the port/);
  const m = A.build(an, { model: '--base-model', port: '--listen-port' }, { exe: 'C:\\path\\to\\odd-server.exe' });
  assert.deepStrictEqual(m.command, ['{exe}', '--base-model', '{model}', '--listen-port', '{port}']);
  assert.deepStrictEqual(m.formats, ['gguf']);
  assert.strictEqual(m.name, 'Odd');
  assert.strictEqual(m.id, 'odd');
  assert.strictEqual(m.tagline, 'A small server for local models.');
  assert.deepStrictEqual(m.install, { manual: 'It was added from a program that was already on this computer, so RoundHouse had nothing to install.', summary: 'Install a newer version yourself, then press Read settings again on its card.' });
  assert.strictEqual(m.verified, false);
  check(m);
  // an answer that is not a flag is not taken
  assert.throws(() => A.build(an, { model: 'rm -rf', port: '--listen-port' }), /model/);
  // the model on its own; formats typed
  const an2 = A.analyse({ helps: [{ args: ['--help'], text: 'usage: x [options] MODEL\n  --port N  port\n' }] });
  assert.deepStrictEqual(an2.questions.map(q => q.id), ['formats']);
  const m2 = A.build(an2, { formats: 'gguf, .ktc' }, { exe: '/opt/x/x' });
  assert.deepStrictEqual([m2.command, m2.formats], [['{exe}', '{model}', '--port', '{port}'], ['gguf', 'ktc']]);
});

test('a draft passes the same checks as a shipped plug-in', () => {
  for (const id of ids) {
    const r = measure(id); const an = r.an;
    const answers = {}; for (const q of an.questions.filter(x => x.required)) answers[q.id] = q.id === 'formats' ? 'gguf' : q.choices[0].value;
    const m = A.build(an, answers, { exe: `C:\\path\\to\\${id}.exe` });
    check(m);
  }
  assert.throws(() => check({ id: 'x', name: 'x', formats: ['gguf'], command: ['{exe}', '--model', '{model}'], install: { manual: 'It was added from a program that was already on this computer, so RoundHouse had nothing to install.' } }), /port/);
  assert.throws(() => check({ id: 'x', name: 'x', formats: ['gguf'], command: ['{exe}', '--model', '{model}', '--port', '{port}'], install: { manual: 'Not supported yet.' } }), /install\.manual/);
  assert.throws(() => check({ id: 'x', name: 'x', formats: ['gguf'], command: ['{exe}', '--model', '{model}', '--port', '{port}'] }), /no one-click install on windows, and no reason/);
  assert.throws(() => check({ id: 'Bad Id', command: [] }), /short id/);
});

test('a batch file is run by cmd.exe, and an argument cmd.exe would act on is refused before anything runs', { skip: process.platform !== 'win32' }, async () => {
  const os = require('os'); const E = require('../../lib/engines');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bat-')); const bat = path.join(dir, 'x.cmd'); const mark = path.join(dir, 'ran.txt');
  fs.writeFileSync(bat, `@echo ran %1> "${mark}"\r\n@echo usage: x [options]\r\n`);
  const ok = await E.run(bat, ['--help'], dir, 10000);
  assert.strictEqual(ok.code, 0); assert.match(ok.text, /usage: x/);
  fs.rmSync(mark, { force: true });
  const bad = await E.run(bat, ['a&calc'], dir, 10000);
  assert.strictEqual(bad.code, -1); assert.match(bad.error, /batch file, which cannot be given "a&calc" safely/);
  assert.ok(!fs.existsSync(mark), 'nothing ran');
  // the batch file's own path counts too: a folder named "a&calc"
  const odd = path.join(dir, 'a&calc'); fs.mkdirSync(odd); fs.copyFileSync(bat, path.join(odd, 'x.cmd'));
  const where = await E.run(path.join(odd, 'x.cmd'), ['--help'], dir, 10000);
  assert.strictEqual(where.code, -1); assert.match(where.error, /batch file, which cannot be given ".*a&calc.*" safely/);
  assert.ok(!fs.existsSync(mark), 'nothing ran');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('one rule says what a batch file may not be given: its path and its arguments, on every way RoundHouse runs a program', () => {
  const P = require('../../lib/platform');
  assert.ok(P.isBatch('/x/coli.CMD') && P.isBatch('a.bat') && !P.isBatch('a.exe') && !P.isBatch('bat'));
  assert.strictEqual(P.batchProblem('/x y/coli.cmd', ['import', '/my models/a (1).gguf', '{"a":1}']), null);
  for (const c of ['&', '|', '<', '>', '^', '%', '!', '\r', '\n']) {
    assert.ok(P.batchProblem(`/a${c}b/x.cmd`, []), `path with ${JSON.stringify(c)}`);
    assert.ok(P.batchProblem('/x.cmd', ['ok', `a${c}b`]), `argument with ${JSON.stringify(c)}`);
  }
  // no other copy of the rule is left in the code (Add an engine's stricter one, for the words before the options, is its own)
  for (const f of ['engines.js', 'runner.js', 'features/updates/recipes.js', 'features/addengine.js']) assert.ok(!/\[&\|<>\^%!(?:\\r\\n)?\]/.test(fs.readFileSync(path.join(__dirname, '..', '..', 'lib', f), 'utf8')), f);
});
