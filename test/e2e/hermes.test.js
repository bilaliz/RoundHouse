'use strict';
// The Hermes packages inside the real Hermes, where it is installed: its own Python imports a copy of it with a new, empty
// home, under the guard in test/hermes-checks.py. Hermes itself (a program, a gateway, an update) is never started.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn, spawnSync } = require('child_process');
const { startHub } = require('../harness');
const { TOOLS } = require('../../lib/mcp');

const PACKAGES = path.join(__dirname, '..', '..', 'integrations', 'hermes');
const list = d => { try { return fs.readdirSync(d).map(n => path.join(d, n)); } catch { return []; } };
const home = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || '', 'hermes') : path.join(os.homedir(), '.hermes');
const source = process.env.HERMES_TEST_SOURCE || path.join(home, 'hermes-agent');
// The Python Hermes chose for itself, or one named by hand; it needs Hermes' own packages.
function python() {
  if (!fs.existsSync(path.join(source, 'providers', '__init__.py'))) return { why: 'Hermes is not on this computer' };
  const envs = [...list(path.join(home, 'installs')).flatMap(d => list(path.join(d, 'environments'))).map(d => path.join(d, 'venv')), path.join(source, 'venv')];
  const all = process.env.HERMES_TEST_PYTHON ? [process.env.HERMES_TEST_PYTHON] : envs.map(v => path.join(v, ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'])));
  const exe = all.filter(p => fs.existsSync(p)).find(p => spawnSync(p, ['-I', '-B', '-c', 'import sys, yaml, httpx, openai; sys.exit(sys.version_info < (3, 14))'], { timeout: 30000, windowsHide: true }).status === 0);
  return exe ? { exe } : { why: 'no Python with what Hermes needs was found' };
}
const py = python();

test('inside the real Hermes: provider, tools, command, skill and a chat', { skip: py.why || false, timeout: 150000 }, async t => {
  const fake = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'fake-a.json'), 'utf8'));
  const hub = await startHub({ engines: [{ ...fake, envPass: ['FAKE_REPLY'], options: fake.options.map(o => (o.flag === '--ctx-size' ? { ...o, default: '4096' } : o)) }], env: { FAKE_REPLY: 'Hello from the local model.' } });
  t.after(() => hub.stop());
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-hermes-')); t.after(() => fs.rmSync(own, { recursive: true, force: true, maxRetries: 5 }));
  const at = n => { const d = path.join(own, n); fs.mkdirSync(d, { recursive: true }); return d; };
  fs.cpSync(path.join(PACKAGES, 'roundhouse'), path.join(at('home/plugins'), 'roundhouse'), { recursive: true });
  fs.cpSync(path.join(PACKAGES, 'roundhouse-provider'), path.join(at('home/plugins'), 'roundhouse-provider'), { recursive: true });
  fs.writeFileSync(path.join(own, 'home', 'config.yaml'), 'plugins:\n  enabled:\n    - roundhouse\n');
  // Only what a program needs to run: no keys or sign-ins of the person come along.
  const env = Object.fromEntries(['SystemRoot', 'SYSTEMDRIVE', 'PATH', 'PATHEXT', 'COMSPEC', 'WINDIR', 'LANG'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
  Object.assign(env, { HERMES_HOME: at('home'), HERMES_INSTALL_STATE_DIR: at('state'), HERMES_GATEWAY_LOCK_DIR: at('locks'), HERMES_DISABLE_LAZY_INSTALLS: '1', LOCALAPPDATA: at('local'), APPDATA: at('roaming'),
    USERPROFILE: at('user'), HOME: at('user'), TEMP: at('tmp'), TMP: at('tmp'), TMPDIR: at('tmp'), XDG_STATE_HOME: at('locks'), PYTHONUTF8: '1', ROUNDHOUSE_PORT: String(hub.port), ROUNDHOUSE_DATA: hub.data });
  // The installed program is only read, to copy it: nothing runs from its folder. A checkout holds much more than the program.
  const copy = path.join(own, 'program'), leave = /^(\..+|node_modules|venv|__pycache__|apps|scripts|tests|website|ui-tui|web|docs)$/;
  await fs.promises.cp(source, copy, { recursive: true, filter: f => !leave.test(path.basename(f)) || (path.dirname(f) !== source && !/^(node_modules|__pycache__|\.git)$/.test(path.basename(f))) });
  const child = spawn(py.exe, ['-I', '-B', '-X', 'utf8', path.join(__dirname, '..', 'hermes-checks.py'), copy, own, home], { env, cwd: own, windowsHide: true });
  let text = ''; for (const s of [child.stdout, child.stderr]) s.on('data', d => { text += d; });
  const timer = setTimeout(() => child.kill(), 120000); await new Promise(r => child.on('close', r)); clearTimeout(timer);
  const line = text.split(/\r?\n/).find(l => l.startsWith('RESULT ')); assert.ok(line, text.slice(-3000));
  const r = JSON.parse(line.slice(7)), url = `http://127.0.0.1:${hub.port}/v1`, name = 'tiny-test-Q4_K_M';

  assert.deepStrictEqual(r.tools, TOOLS.map(x => x.name).sort()); assert.ok(r.found.includes('roundhouse_start'), 'Hermes\' tool search finds them'); assert.strictEqual(r.skill, true);
  assert.deepStrictEqual(r.picker, [['roundhouse', [name]]]); assert.deepStrictEqual(r.runtime, ['roundhouse', url]);
  assert.deepStrictEqual(r.others, [null, null, null], 'other local addresses are not taken for RoundHouse');
  assert.match(r.askedBefore.error, /No chat model is running/);
  // the context is known before the model is loaded; one too small for Hermes is said where the model is chosen
  assert.strictEqual(r.small[0], 4096); assert.deepStrictEqual(r.small[1], [`${name} (context 4,096, too small for Hermes)`, 'Leave as it is']);
  assert.match(r.small[2], /Before you chat: .+ has a context of 4,096 tokens, and Hermes needs 64,000 or more\. In RoundHouse, open Start settings for it and raise Context length/);
  assert.match(r.smallAgent, /4,?096/, 'Hermes refuses it rather than counting on more');
  assert.deepStrictEqual([r.raised[0], r.raised[1][0], r.raised[3]], [131072, name, 0]); assert.doesNotMatch(r.raised[2], /Before you chat/);
  assert.strictEqual(r.agentContext, 131072);
  assert.strictEqual(r.answer, 'Hello from the local model.', 'a chat, loaded on demand');
  assert.deepStrictEqual(r.able, [true, false, 131072]); assert.strictEqual(r.context, 131072);
  assert.strictEqual(r.asked.answer, 'Hello from the local model.'); assert.match(r.asked.note, /Check it before relying on it/);
  assert.match(r.command[0], /tiny-test-Q4_K_M on .+: ready/); assert.match(r.command[1], /has stopped/); assert.match(r.command[2], /is ready on/);
  assert.deepStrictEqual(r.stopped, [name, 'stopped']);
  assert.match(r.off[0].error, /RoundHouse is not running\. Open it/); assert.match(r.off[1], /RoundHouse is not running\. Open it/); assert.strictEqual(r.off[2], null);
  assert.strictEqual(r.keySeen, false);
// Hermes itself tries to refresh its lists of models from the internet and is refused; our packages must not even try.
  assert.deepStrictEqual(r.refused.filter(x => x[2]), [], 'our packages write nothing, start nothing and call only RoundHouse');
});
