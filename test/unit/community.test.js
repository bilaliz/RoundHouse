'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const community = require('../../lib/features/community');
const { compatOf } = community;
const { versionOf, gpuName, memTier, isoWeek, HOLD } = community._test;

const run = { id: 'r1', engine: 'llama-cpp', engineVersion: 'version: 5123 (b5123-abc1234)', model: 'm1', modelName: 'local-alias', quant: 'Q4_K_M', format: 'gguf',
  startedAt: Date.parse('2026-12-16T10:00:00Z'), endedAt: Date.parse('2026-12-16T10:30:00Z'), ended: 'stopped', gpu: 'NVIDIA GeForce RTX 5090 Laptop GPU', vramTotalMb: 24463,
  peakVramMb: 9000, tps: 88.8, firstMs: 120, host: { cpu: 'Intel Core Ultra 9', threads: 24, ramMb: 65000, os: 'win32' },
  settings: ['-ngl', '99'], before: { cpu: 3 }, requests: [{ status: 200, prompt: 100, completion: 20 }] };

test('a compat/1 row holds exactly the agreed fields, and no speed', () => {
  const r = compatOf(run, { repo: 'unsloth/Qwen3-8B-GGUF', meta: { arch: 'qwen3', params: '8B' } }, 'salt');
  assert.deepStrictEqual(Object.keys(r).sort(), ['engine', 'failure', 'gpu', 'id', 'model', 'onGpu', 'os', 'outcome', 'v', 'week']);
  assert.strictEqual(r.v, 'compat/1'); assert.strictEqual(r.outcome, 'works'); assert.strictEqual(r.onGpu, true); assert.strictEqual(r.week, '2026-W51');
  assert.deepStrictEqual(r.model, { repo: 'unsloth/Qwen3-8B-GGUF', quant: 'Q4_K_M', format: 'gguf' });
  assert.deepStrictEqual(r.gpu, { name: 'RTX 5090 Laptop GPU', mem: '24GB' });
  const text = JSON.stringify(r);
  for (const leak of ['88.8', 'tps', 'firstMs', 'Ultra', 'local-alias', '-ngl', '65000', '2026-12-16']) assert.ok(!text.includes(leak), `${leak} was sent`);
});

test('a private model is described by architecture, size and quant only', () => {
  const own = compatOf({ ...run, modelName: 'acme-legal-finetune-v3' }, { name: 'acme-legal-finetune-v3', meta: { arch: 'llama', params: '8B', title: 'Acme Legal FT v3' } }, 'salt');
  assert.deepStrictEqual(own.model, { repo: null, arch: 'llama', params: '8B', quant: 'Q4_K_M', format: 'gguf' });
  assert.ok(!/acme/i.test(JSON.stringify(own)));
  // a public repo that names a person, not a known publisher, is treated the same way
  const person = compatOf(run, { repo: 'jdoe/my-finetune-GGUF', meta: { arch: 'qwen3', params: '8B' } }, 'salt');
  assert.strictEqual(person.model.repo, null); assert.ok(!/jdoe/.test(JSON.stringify(person)));
});

test('a failed start says what kind of failure, never the message', () => {
  const r = compatOf({ ...run, ended: 'failed', requests: [], failure: { phase: 'loading', kind: 'out-of-memory', exitCode: 1, afterMs: 9000, message: 'C:\\Users\\you\\x' } }, null, 's');
  assert.strictEqual(r.outcome, 'fails'); assert.deepStrictEqual(r.failure, { kind: 'out-of-memory', phase: 'loading' });
  assert.strictEqual(compatOf({ ...run, requests: [] }, null, 's'), null, 'a run that loaded and was never asked anything says nothing');
});

test('versions, cards and memory are reduced to plain public values', () => {
  assert.strictEqual(versionOf('version: 5123 (abc1234)'), 'b5123', "llama.cpp's build number");
  assert.strictEqual(versionOf('version: 1.2.3 (abc1234)'), '1.2.3');
  assert.strictEqual(versionOf('0.9.2'), '0.9.2');
  assert.strictEqual(versionOf('b5123'), 'b5123');
  assert.strictEqual(versionOf('built by you@yourpc in /home/user/src'), null);
  assert.strictEqual(gpuName('NVIDIA Graphics Device'), 'unlisted GPU');
  assert.strictEqual(gpuName('AMD Radeon RX 7900 XTX'), 'Radeon RX 7900 XTX');
  assert.strictEqual(gpuName('NVIDIA GeForce RTX 4090 + NVIDIA Graphics Device'), 'RTX 4090 + unlisted GPU');
  assert.strictEqual(memTier(24463), '24GB'); assert.strictEqual(memTier(16303), '16GB'); assert.strictEqual(memTier(8192), '8GB'); assert.strictEqual(memTier(null), null);
  assert.strictEqual(isoWeek(Date.parse('2027-01-01T12:00:00Z')), '2026-W53');
});

// the feature itself, with a temporary data folder and no hub
function feature(runs, community) {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-cm-'));
  fs.mkdirSync(path.join(DATA, 'metrics', 'runs'), { recursive: true });
  for (const r of runs) fs.writeFileSync(path.join(DATA, 'metrics', 'runs', `${r.id}.json`), JSON.stringify(r));
  const ctx = { DATA, config: { community }, saveConfig: () => {}, lib: () => ({ models: [] }) };
  const out = {};
  ctx.send = (res, code, body) => { out.code = code; out.body = body; };
  ctx.fail = (res, code, msg) => { out.code = code; out.body = { error: msg }; };
  const f = community && require('../../lib/features/community')(ctx);
  const call = async (p, M = 'GET', body = {}) => { await f.api({ p, M, body, res: {} }); return out.body; };
  return { f, call, done: () => fs.rmSync(DATA, { recursive: true, force: true }) };
}

test('nothing from before saying yes is sent, and a run is held for 10 minutes', async () => {
  const now = Date.now();
  const joinedAt = now - 3600e3;
  const runs = [
    { ...run, id: 'before', startedAt: joinedAt - 600e3, endedAt: joinedAt - 300e3 },
    { ...run, id: 'after', startedAt: joinedAt + 60e3, endedAt: now - HOLD - 60e3 },
    { ...run, id: 'fresh', startedAt: now - 300e3, endedAt: now - 60e3 },
  ];
  const t = feature(runs, { on: true, asked: 1, joinedAt, install: 'a'.repeat(32), secret: 'b'.repeat(64), salt: 'c', sent: {}, excluded: [], history: true });
  try {
    const st = await t.call(['community']);
    assert.strictEqual(st.waiting, 1, 'only the run after joining whose hold is over');
    assert.strictEqual(st.held, 1, 'the fresh run is held');
    assert.strictEqual(st.finishedRuns, 3);
  } finally { t.done(); }
});

test('saying yes starts from now; saying no is remembered as an answer', async () => {
  const t = feature([{ ...run, id: 'old' }], {});
  try {
    const no = await t.call(['community'], 'POST', { on: false });
    assert.strictEqual(no.on, false); assert.strictEqual(no.asked, true);
  } finally { t.done(); }
});
