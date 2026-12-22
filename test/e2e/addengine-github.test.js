'use strict';
// "Add an engine", way 3, through a running RoundHouse: a project read from GitHub (test/fake-github.js answering with
// the releases and READMEs of four real projects as recorded on 2026-12-21), the download picked for this computer
// (made the same on every computer with ROUNDHOUSE_HARDWARE), every candidate listed, and the install steps it would
// run, or exactly why there is none. GET requests only, no key, and nothing downloaded.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const { startHub, freePort } = require('../harness');

test('a project on GitHub: read, the download picked, the install steps, or why there are none', { timeout: 60000 }, async t => {
  const port = await freePort();
  const fake = spawn(process.execPath, [path.join(__dirname, '..', 'fake-github.js'), '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => fake.kill());
  await new Promise((resolve, reject) => { fake.stdout.on('data', d => { if (/listening/.test(String(d))) resolve(); }); fake.once('exit', c => reject(new Error(`fake github ended (${c})`))); });
  const hw = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-hw-')), 'hw.json');
  // the computer the picking is for: an NVIDIA card on Windows and Linux; on a Mac, Apple silicon
  const WIN = process.platform === 'win32', MAC = process.platform === 'darwin';
  fs.writeFileSync(hw, JSON.stringify(MAC ? { gpus: [{ vendor: 'apple', name: 'Apple M4', vramMb: 16384, unified: true }], arch: 'arm64' } : { gpus: [{ vendor: 'nvidia', name: 'Test GPU', vramMb: 24576, driver: '591.44' }], arch: 'x64' }));
  const KOBOLD = WIN ? 'koboldcpp.exe' : MAC ? 'koboldcpp-mac-arm64' : 'koboldcpp-linux-x64', LLAMA = WIN ? 'llama-b13583-bin-win-cuda-13.5-x64.zip' : MAC ? 'llama-b13583-bin-macos-arm64.tar.gz' : 'llama-b13583-bin-ubuntu-cuda-13.5-x64.tar.gz';
  const hub = await startHub({ engines: ['fake'], env: { ROUNDHOUSE_ADDENGINE_GITHUB: `http://127.0.0.1:${port}`, ROUNDHOUSE_HARDWARE: hw } });
  t.after(() => hub.stop());
  const read = repo => hub.api('addengine/github/read', { method: 'POST', body: { repo } });

  const k = await read('https://github.com/LostRuins/koboldcpp');
  assert.strictEqual(k.kind, 'release'); assert.strictEqual(k.release.tag, 'v1.127');
  assert.strictEqual(k.picked, KOBOLD);
  assert.ok(k.candidates.length >= (MAC ? 1 : 2) && k.candidates.every(c => c.name && c.says && Number.isFinite(c.size)));
  assert.deepStrictEqual(k.recipe, { steps: [{ fetch: { repo: 'LostRuins/koboldcpp', asset: `^${KOBOLD.replace('.', '\\.')}$`, into: '{dir}' } }] });
  assert.deepStrictEqual(k.read.map(x => x.replace(`http://127.0.0.1:${port}`, 'GH')), ['GET GH/repos/LostRuins/koboldcpp', 'GET GH/repos/LostRuins/koboldcpp/releases/latest', 'GET GH/repos/LostRuins/koboldcpp/releases?per_page=10', 'GET GH/repos/LostRuins/koboldcpp/readme']);

  const l = await read('ggml-org/llama.cpp');
  assert.strictEqual(l.release.pre, true); assert.match(l.note, /pre-releases/);
  assert.strictEqual(l.picked, LLAMA);

  const tgi = await read('huggingface/text-generation-inference');
  assert.deepStrictEqual([tgi.kind, tgi.why, tgi.offers, tgi.recipe], ['docker', 'Its releases hold no files: it is published as a Docker image.', ['docker'], null]);
  const v = await read('vllm-project/vllm');
  assert.strictEqual(v.kind, 'wheels');
  if (WIN) assert.strictEqual(v.why, 'Its release has Python packages for macOS and Linux only, not for Windows.');

  await assert.rejects(read('nobody/nothing'), e => e.status === 404 && /no public project/.test(e.body.error));
  await assert.rejects(read('https://example.com/a/b'), e => e.status === 400 && /github\.com only/.test(e.body.error));
  // installing needs the person's own press, after the steps are shown
  await assert.rejects(hub.api('addengine/github/install', { method: 'POST', body: { session: k.session } }), e => e.status === 409 && e.body.confirm === true);

  const asked = (await (await fetch(`http://127.0.0.1:${port}/debug/requests`)).json()).requests;
  assert.ok(asked.length >= 16 && asked.every(r => r.method === 'GET' && !r.auth), 'GET only, and no key');
});
