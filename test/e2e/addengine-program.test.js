'use strict';
// "Add an engine", way 2, end to end, with test/fake-cli.js as the program someone has: the help commands shown and
// confirmed before any runs (and only help and version run), the start command worked out by the rules, a question the
// rules could not settle answered in the form, a try that shows its command first, starts it on a free port, sends one
// tiny request and always stops it, a wrong answer refuted by the try, and the plug-in saved with the record of the try
// that worked. The saved engine then starts a model like any other.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), os = require('os');
const { startHub, waitFor } = require('../harness');

const CLI = path.join(__dirname, '..', 'fake-cli.js');
const runs = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);

test('a program on this computer: help read once confirmed, a try that proves the command, and the plug-in saved', { timeout: 180000 }, async t => {
  const hub = await startHub({ engines: ['fake'] });
  t.after(() => hub.stop());
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-addeng-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const lib = await hub.api('library');
  const model = lib.models.find(m => /tiny-test/i.test(m.name));
  const post = (p, body) => hub.api(`addengine/${p}`, { method: 'POST', body });
  const until = async id => waitFor(async () => { const j = await hub.api(`addengine/job/${id}`); return j.done && j; }, 60000, 'the try to end');

  // ---- a plain program: no question ----
  const log1 = path.join(tmp, 'plain.log');
  const plan = await post('program/plan', { exe: process.execPath, args: [CLI, '--shape', 'plain', '--log', log1] });
  assert.deepStrictEqual(plan.runs.map(r => r.command.replace(`"${process.execPath}"`, 'node').replace(process.execPath, 'node').replace(CLI, 'cli').replace(log1, 'log')),
    ['node cli --shape plain --log log --help', 'node cli --shape plain --log log -h', 'node cli --shape plain --log log <command> --help', 'node cli --shape plain --log log --version']);
  assert.match(plan.runs[2].when, /each command its help lists .*at most 12/);
  assert.deepStrictEqual(runs(log1), [], 'nothing runs before the person confirms');
  await assert.rejects(post('program/read', { session: plan.session }), e => e.status === 409 && e.body.confirm === true);
  assert.deepStrictEqual(runs(log1), []);
  const r = await post('program/read', { session: plan.session, confirm: true });
  assert.deepStrictEqual(runs(log1), [['--help'], ['serve', '--help'], ['--version']], 'only help and version, and the serve help its own help names');
  assert.deepStrictEqual(r.questions, []);
  assert.deepStrictEqual(r.command.slice(1).filter(w => !w.startsWith('{') || /\{(model|host|port|alias)\}/.test(w)).slice(-10), ['serve', '--model', '{model}', '--host', '{host}', '--port', '{port}', '--alias', '{alias}', '--no-browser']);
  assert.strictEqual(r.version, 'fake-cli 1.2.3');
  assert.deepStrictEqual(r.formats, ['gguf']);
  assert.deepStrictEqual(r.found.find(x => x.what === 'Port'), { what: 'Port', value: 'with --port', how: '--port: port to listen on (default 8080)' });

  // Try it: the command first, nothing started
  const shown = await post('program/try', { session: plan.session, answers: {}, model: model.id });
  assert.match(shown.command, /serve --model .*tiny-test-Q4_K_M\.gguf --host 127\.0\.0\.1 --port <a free port> --alias \S+ --no-browser$/);
  assert.strictEqual(runs(log1).length, 3);
  assert.strictEqual((await hub.api('status')).instances.length, 0);
  // then for real: started, asked once, stopped
  const job = (await post('program/try', { session: plan.session, answers: {}, model: model.id, confirm: true })).job;
  const done = await until(job.id);
  assert.strictEqual(done.state, 'worked', JSON.stringify(done.result));
  assert.strictEqual(done.result.route, '/v1/chat/completions'); assert.ok(done.result.said.length > 0); assert.strictEqual(done.result.health, 200);
  assert.deepStrictEqual(runs(log1).slice(3).map(a => a.slice(0, 2)), [['serve', '--model']]);
  const st = await hub.api('status');
  assert.ok(st.instances.every(i => i.status === 'stopped' || i.status === 'failed'), 'the try always stops what it started');
  // saved with the record of that try
  const s = await post('program/save', { session: plan.session, answers: {}, name: 'Fake CLI' });
  assert.deepStrictEqual([s.engine, s.verified], ['fake-cli', true]);
  const file = JSON.parse(fs.readFileSync(path.join(hub.data, 'engines', 'fake-cli.json'), 'utf8'));
  assert.deepStrictEqual(file.command.slice(-9), ['--model', '{model}', '--host', '{host}', '--port', '{port}', '--alias', '{alias}', '--no-browser']);
  assert.deepStrictEqual(file.executable, { candidates: [process.execPath] });
  assert.deepStrictEqual(file.help, [[CLI, '--shape', 'plain', '--log', log1, 'serve', '--help']]);
  assert.strictEqual(file.install.manual, 'It was added from a program that was already on this computer, so RoundHouse had nothing to install.');
  assert.strictEqual(file.verified.version, 'fake-cli 1.2.3');
  assert.match(file.verified.what, /^started tiny-test-Q4_K_M\.gguf on port \d+, ready after \d+ s, and it answered a chat request at \/v1\/chat\/completions$/);
  assert.deepStrictEqual(file.featured, [{ flag: '--ctx-size', label: 'Context length' }, { flag: '--threads', label: 'CPU threads' }]);
  // the saved engine runs a model like any other
  const e = await waitFor(async () => (await hub.api('engines')).engines.find(x => x.id === 'fake-cli' && x.found), 20000, 'the new engine');
  assert.strictEqual(e.unverified, false);
  // it has the four ready-made presets at once, though nobody wrote any (spec section 40)
  const four = (await hub.api(`engines/fake-cli/presets?model=${encodeURIComponent(model.id)}`)).presets;
  assert.deepStrictEqual(four.map(x => x.id), ['recommended', 'maximum', 'minimum', 'best']); assert.strictEqual(four[2].values['--ctx-size'], '2048'); assert.match(four[3].say, /cannot read this model's shape/);
  const l = await hub.api('launch', { method: 'POST', body: { engine: 'fake-cli', model: model.id, values: { '@context': 8192 }, extra: '', from: 'sheet', cleared: [] } });
  await waitFor(async () => (await hub.api('status')).instances.find(i => i.id === l.instance.id).status === 'ready', 20000, 'ready');
  assert.ok(runs(log1).filter(a => a[0] === 'serve' && a[1] === '--model').pop().includes('--ctx-size'), `its context setting was found by itself: ${JSON.stringify(runs(log1))}`);
  await hub.api(`instances/${l.instance.id}/stop`, { method: 'POST' });

  // ---- a server command not named serve: found by the help of each command it lists ----
  const log3 = path.join(tmp, 'launch.log');
  const p3 = await post('program/plan', { exe: process.execPath, args: [CLI, '--shape', 'launch', '--log', log3] });
  const r3 = await post('program/read', { session: p3.session, confirm: true });
  assert.deepStrictEqual(runs(log3), [['--help'], ['pull', '--help'], ['launch', '--help'], ['--version']]);
  assert.deepStrictEqual(r3.command.slice(r3.command.lastIndexOf('launch'), r3.command.lastIndexOf('launch') + 2), ['launch', '--model']);

  // ---- two port settings: asked in the form; a wrong answer is refuted by the try ----
  const log2 = path.join(tmp, 'two.log');
  const p2 = await post('program/plan', { exe: process.execPath, args: [CLI, '--shape', 'two-ports', '--log', log2] });
  const r2 = await post('program/read', { session: p2.session, confirm: true });
  assert.deepStrictEqual(r2.questions.map(q => [q.id, q.text, q.choices.map(c => c.value)]), [['port', 'Which of these is the port setting?', ['--http-port', '--api-port']]]);
  assert.strictEqual(r2.command, null);
  await assert.rejects(post('program/try', { session: p2.session, answers: {}, model: model.id, confirm: true }), e => e.status === 400 && /port/.test(e.body.error));
  const wrong = await until((await post('program/try', { session: p2.session, answers: { port: '--http-port' }, model: model.id, confirm: true, waitSec: 4 })).job.id);
  assert.strictEqual(wrong.state, 'failed');
  assert.match(wrong.result.why, /did not answer at \/health or \/v1\/models on port \d+ within 4 seconds|ended before it was ready/);
  assert.ok((await hub.api('status')).instances.every(i => i.status === 'stopped' || i.status === 'failed'));
  // saved after a failed try: no record of a run
  const right = await until((await post('program/try', { session: p2.session, answers: { port: '--api-port' }, model: model.id, confirm: true })).job.id);
  assert.strictEqual(right.state, 'worked', JSON.stringify(right.result));
  const v = await post('program/answer', { session: p2.session, answers: { port: '--api-port' } });
  assert.ok(v.tried && v.tried.ok);
  assert.strictEqual((await post('program/answer', { session: p2.session, answers: { port: '--http-port' } })).tried, null, 'a try counts only for the answers it was made with');
  const s2 = await post('program/save', { session: p2.session, answers: { port: '--api-port' }, name: 'Two ports' });
  assert.strictEqual(s2.verified, true);
  assert.ok(JSON.parse(fs.readFileSync(path.join(hub.data, 'engines', 'two-ports.json'), 'utf8')).command.includes('--api-port'));

  // refused: a missing file, a PowerShell script
  await assert.rejects(post('program/plan', { exe: path.join(tmp, 'start.bat') }), e => e.status === 400 && /does not exist/.test(e.body.error));
  fs.writeFileSync(path.join(tmp, 'start.ps1'), 'Write-Output hi');
  await assert.rejects(post('program/plan', { exe: path.join(tmp, 'start.ps1') }), e => e.status === 400 && /PowerShell/.test(e.body.error));

  // a program started through a batch file (colibri's coli.cmd): read, tried and saved like any other, run by cmd.exe
  if (process.platform === 'win32') {
    const log4 = path.join(tmp, 'cmd.log'); const bat = path.join(tmp, 'fake-cli.cmd');
    fs.writeFileSync(bat, `@"${process.execPath}" "${CLI}" --log "${log4}" %*\r\n`);
    const p4 = await post('program/plan', { exe: bat });
    assert.ok(p4.runs.every(r => r.command.startsWith('cmd.exe /d /c ')), 'the confirm shows that cmd.exe runs it');
    const r4 = await post('program/read', { session: p4.session, confirm: true });
    assert.deepStrictEqual(runs(log4), [['--help'], ['serve', '--help'], ['--version']]);
    assert.strictEqual(r4.name, 'Fake'); assert.deepStrictEqual(r4.questions, []);
    const t4 = await until((await post('program/try', { session: p4.session, answers: {}, model: model.id, confirm: true })).job.id);
    assert.strictEqual(t4.state, 'worked', JSON.stringify(t4.result));
    const s4 = await post('program/save', { session: p4.session, answers: {}, name: 'Fake CLI by batch file' });
    assert.strictEqual(s4.verified, true);
    // its settings are read through cmd.exe too, from the Engines page
    const o4 = await hub.api(`engines/${s4.engine}/options`, { method: 'POST' });
    assert.ok(o4.options.some(o => o.flag === '--ctx-size'), JSON.stringify(o4).slice(0, 300));
    // a folder with a character cmd.exe acts on is refused before anything runs
    const odd = path.join(tmp, 'a&b'); fs.mkdirSync(odd); fs.copyFileSync(bat, path.join(odd, 'x.cmd'));
    await assert.rejects(post('program/plan', { exe: path.join(odd, 'x.cmd') }), e => e.status === 400 && /cannot be run safely/.test(e.body.error));
  }
  assert.deepStrictEqual((await hub.api('status')).features.addengine.added.sort(), ['fake-cli', ...(process.platform === 'win32' ? ['fake-cli-by-batch-file'] : []), 'two-ports']);

  // a copy to share: this computer's paths are out; written only where the person says
  const sh = await post('share', { engine: 'fake-cli' });
  const copy = JSON.parse(sh.text);
  // (Node in the person's own folder, as nvm and GitHub's Macs have it, is named from that folder on: ~/…/bin/node)
  const slash = p => p.replace(/\\/g, '/'); const own = `${slash(os.homedir())}/`;
  const named = slash(process.execPath).toLowerCase().startsWith(own.toLowerCase()) ? `~/${slash(process.execPath).slice(own.length)}` : path.basename(process.execPath).replace(/\.exe$/i, '');
  assert.deepStrictEqual(copy.executable.candidates, [named]);
  assert.ok(!sh.text.includes(os.homedir()) && !sh.text.includes(os.homedir().replace(/\\/g, '\\\\')) && !sh.text.includes(os.userInfo().username + path.sep), sh.text);
  const out = await post('share', { engine: 'fake-cli', folder: tmp });
  assert.strictEqual(out.file, path.join(tmp, 'fake-cli.json'));
  await assert.rejects(post('share', { engine: 'fake-cli', folder: tmp }), e => e.status === 409);
  await assert.rejects(post('share', { engine: 'fake' }), e => e.status === 404, 'only an engine of the person\'s own');
  // Remove: what goes is said first; then only the plug-in file is put aside
  const what = await post('remove', { engine: 'two-ports' });
  assert.match(what.say, /puts two-ports\.json aside/); assert.strictEqual(what.copy, null);
  assert.ok(fs.existsSync(path.join(hub.data, 'engines', 'two-ports.json')));
  await post('remove', { engine: 'two-ports', confirm: true });
  assert.ok(!fs.existsSync(path.join(hub.data, 'engines', 'two-ports.json')) && fs.existsSync(path.join(hub.data, 'engines', 'two-ports.json.removed')));
  assert.deepStrictEqual((await hub.api('status')).features.addengine.added.sort(), ['fake-cli', ...(process.platform === 'win32' ? ['fake-cli-by-batch-file'] : [])]);
  await assert.rejects(post('remove', { engine: 'fake' }), e => e.status === 404);
});
