'use strict';
// The one-click rule (spec sections 1 and 8): every shipped plug-in, on every system it is offered on, installs in one
// click or says exactly why not. A person's own plug-in may say neither: it is not broken, the page says
// "No one-click install".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const OC = require('../../lib/oneclick');

const DIR = path.join(__dirname, '..', '..', 'engines');
const shipped = fs.readdirSync(DIR).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')));
// Plug-ins whose one-click installs are being built on another branch at the same time: listed, never silently passed.
// Empty this list when that branch is merged. "id on system": the same plug-in must still be right on the others.
const PENDING = new Set(['comfyui on mac']);

test('every shipped plug-in, on every system it is offered on, is one click or says exactly why not', t => {
  const missing = [], waiting = [];
  for (const m of shipped) {
    for (const [sys, s] of Object.entries(OC.statusAll(m))) {
      if (s.how !== 'none') continue;
      (PENDING.has(`${m.id} on ${sys}`) ? waiting : missing).push(`${m.id} on ${sys}${s.problem ? `: ${s.problem}` : ''}`);
    }
  }
  if (waiting.length) t.diagnostic(`Being made one-click on another branch: ${waiting.join(', ')}`);
  assert.deepStrictEqual(missing, [], `No one-click install and no reason:\n  ${missing.join('\n  ')}`);
});

// without "platforms" a file is loaded on every system, a Mac too: right for a person's own plug-in, never for ours
test('every shipped plug-in names the systems it is for', () => {
  assert.deepStrictEqual(shipped.filter(m => !Array.isArray(m.platforms) || !m.platforms.length).map(m => m.id), []);
});

test('the shipped reasons are exact, and a reason is never written beside install steps', () => {
  for (const m of shipped) for (const sys of OC.systemsOf(m)) {
    const install = OC.forSystem(m, sys).install;
    assert.strictEqual(OC.checkInstall(install), null, `${m.id} on ${sys}`);
  }
});

test('vague reasons are refused', () => {
  for (const bad of ['', '   ', 'Manual.', 'Not supported.', 'Not yet.', 'Manual install, not supported yet.', 'This one is not supported right now, sorry.',
    'It cannot be installed automatically by RoundHouse here, only by hand.']) assert.ok(OC.manualProblem(bad), `"${bad}" should be refused`);
  assert.ok(OC.manualProblem('x'.repeat(401)), 'more than two plain sentences');
  for (const good of ['Its only download is a setup program that asks questions RoundHouse cannot answer for you.',
    "It is built from source and needs NVIDIA's CUDA toolkit, which only an administrator can install.", 'It is an app you sign in to.' + ' Its account cannot be made for you.'])
    assert.strictEqual(OC.manualProblem(good), null, good);
  assert.match(OC.checkInstall({ manual: 'Not yet.' }), /install\.manual/);
  assert.match(OC.checkInstall({ manual: 'It is an app you sign in to, and the account cannot be made for you.', auto: { steps: [{ git: 'x' }] } }), /both "auto"/);
});

test('what counts: a download on Windows, steps that run on that system, a reason; no system has a shared reason', () => {
  const st = (m, sys) => OC.status(m, sys, sys === 'mac' ? 'arm64' : 'x64').how;
  assert.strictEqual(st({ id: 'llama-cpp' }, 'windows'), 'download');
  assert.strictEqual(st({ id: 'llama-cpp', install: { needs: 'linux' } }, 'linux'), 'download', 'its entry in sources.js has a "linux" block');
  assert.strictEqual(st({ id: 'janas', install: { needs: 'linux' } }, 'linux'), 'none', 'a download for Windows only is none on Linux');
  assert.strictEqual(st({ id: 'llama-cpp', install: { needs: 'mac' } }, 'mac'), 'download', 'and a "mac" block');
  assert.strictEqual(st({ id: 'janas', install: { needs: 'mac' } }, 'mac'), 'none', 'a download for Windows only is none on macOS either');
  assert.strictEqual(st({ id: 'x', install: { auto: { steps: [{ winget: 'X' }] } } }, 'mac'), 'none', 'a step of another system does not count');
  assert.strictEqual(st({ id: 'x', install: { auto: { steps: [{ python: {} }] } } }, 'windows'), 'steps');
  assert.strictEqual(st({ id: 'x', install: { needs: 'python', auto: { steps: [{ python: {} }] } } }, 'linux'), 'steps');
  assert.strictEqual(st({ id: 'x', install: { needs: 'python', auto: { steps: [{ python: {} }] } } }, 'mac'), 'steps');
  assert.strictEqual(OC.status({ id: 'x', install: { auto: { x64: 'Its project publishes a build for Apple silicon only.', steps: [{ python: {} }] } } }, 'mac', 'x64').how, 'reason');
  assert.strictEqual(OC.SHARED, undefined);
  assert.strictEqual(st({ id: 'x', install: { auto: { steps: [{ script: 'https://x.invalid/i.ps1' }] } } }, 'linux'), 'none', 'a PowerShell installer does not run on Linux');
  assert.strictEqual(st({ id: 'x', install: { auto: { steps: [{ sh: 'https://x.invalid/i.sh' }] } } }, 'windows'), 'none', 'nor a shell installer on Windows');
  assert.strictEqual(OC.status({ id: 'x', install: { auto: { arm64: 'Its project publishes a build for x86_64 processors only.', steps: [{ sh: 'x' }] } } }, 'linux', 'arm64').how, 'reason');
  assert.match(OC.checkInstall({ auto: { arm64: 'Not yet.', steps: [] } }), /install\.auto\.arm64/);
  assert.strictEqual(st({ id: 'x', install: { needs: 'docker', auto: { steps: [{ docker: 'pull', image: 'a' }] } } }, 'linux'), 'steps');
  assert.strictEqual(st({ id: 'x', install: { needs: 'docker' } }, 'linux'), 'none', 'Docker runs on Linux too: a Docker plug-in there needs steps or a reason');
  assert.strictEqual(st({ id: 'x', install: { needs: 'windows' } }, 'windows'), 'none');
  assert.strictEqual(st({ id: 'x', install: { needs: 'windows', manual: 'It is an app you sign in to, and the account cannot be made for you.' } }, 'windows'), 'reason');
  assert.strictEqual(st({ id: 'x', install: { needs: 'windows', manual: 'Manual.' } }, 'windows'), 'none', 'a vague reason does not count');
  // a system's own block replaces "install" as a whole; a Mac takes "mac", else "linux"
  const both = { id: 'x', platforms: ['windows', 'linux', 'mac'], install: { needs: 'windows', auto: { steps: [{ winget: 'X' }] } }, linux: { install: { needs: 'docker', auto: { steps: [{ docker: 'pull', image: 'a' }] } } } };
  assert.deepStrictEqual(Object.fromEntries(Object.entries(OC.statusAll(both)).map(([k, v]) => [k, v.how])), { windows: 'steps', linux: 'steps', mac: 'steps' });
  assert.deepStrictEqual(OC.systemsOf({ id: 'x' }), ['windows', 'linux'], 'no "platforms" means Windows and Linux (spec section 9)');
});

test("a person's own plug-in without either is not broken, and the page is told there is no one-click install", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-oneclick-'));
  const own = { id: 'my-engine', name: 'Mine', formats: ['gguf'], executable: { candidates: ['my-engine'] }, command: ['{exe}', '--port', '{port}'], install: { needs: 'windows', url: 'https://example.invalid' } };
  const vague = { ...own, id: 'my-vague', install: { needs: 'windows', manual: 'It is manual, not supported, not yet available here.' } };
  fs.writeFileSync(path.join(dir, 'my-engine.json'), JSON.stringify(own)); fs.writeFileSync(path.join(dir, 'my-vague.json'), JSON.stringify(vague));
  const { execFileSync } = require('child_process');
  const out = execFileSync(process.execPath, ['-e', `const E = require(${JSON.stringify(path.join(__dirname, '..', '..', 'lib', 'engines'))}); const OC = require(${JSON.stringify(path.join(__dirname, '..', '..', 'lib', 'oneclick'))});
    const l = E.load().filter(m => m.id.startsWith('my-')); console.log(JSON.stringify(l.map(m => ({ id: m.id, broken: m.broken || null, how: m.broken ? null : OC.status(m.raw, 'windows').how }))));`],
  { env: { ...process.env, ROUNDHOUSE_USER_ENGINES: dir, ROUNDHOUSE_DATA: path.join(dir, 'data') }, encoding: 'utf8' });
  const got = Object.fromEntries(JSON.parse(out.trim().split('\n').pop()).map(x => [x.id, x]));
  assert.strictEqual(got['my-engine'].broken, null);
  assert.strictEqual(got['my-engine'].how, 'none');
  assert.match(String(got['my-vague'].broken), /install\.manual.*only says it is manual or not supported/, 'a reason that says nothing marks the plug-in broken, with why');
  fs.rmSync(dir, { recursive: true, force: true });
});
