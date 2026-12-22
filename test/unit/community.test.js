'use strict';
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const community = require('../../lib/features/community');
const { compatOf, benchOf, whyNot, engineIs } = community;
const openrepos = require('../../lib/openrepos');
for (const r of ['unsloth/Qwen3-8B-GGUF', 'bartowski/Example-8B-GGUF', 'jdoe/my-finetune-GGUF']) openrepos.note(r);   // shown by Hugging Face without a sign-in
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

test('words a model file or its name holds are never sent as its architecture, size, quantisation or format', () => {
  const of = (meta, more = {}) => compatOf({ ...run, ...more }, { meta }, 's').model;
  assert.deepStrictEqual(of({ arch: 'acme-secret-net', params: '7.0371B' }), { repo: null, arch: null, params: '7B', quant: 'Q4_K_M', format: 'gguf' });
  assert.strictEqual(of({ arch: 'Qwen3-MoE' }).arch, 'Qwen3-MoE'); assert.strictEqual(of({ arch: 'llama', params: '123456789' }).params, null);
  assert.strictEqual(of({ arch: 'llama' }, { quant: 'Q4_ACME_LEGAL' }).quant, null); assert.strictEqual(of({ arch: 'llama' }, { quant: 'UD-IQ2_XXS' }).quant, 'UD-IQ2_XXS');
  assert.strictEqual(of({ arch: 'llama' }, { format: 'acmefmt' }).format, null);
  assert.strictEqual(compatOf({ ...run, quant: null }, { name: 'acme', meta: {} }, 's'), null, 'a model nothing may be said about has no row');
});

test('only an engine shipped with RoundHouse is named; another has no row at all', () => {
  assert.strictEqual(compatOf({ ...run, engine: 'acme-private-server' }, { meta: { arch: 'llama' } }, 's'), null);
  assert.strictEqual(compatOf({ ...run, engine: null }, { meta: { arch: 'llama' } }, 's'), null);
  const USER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-cm-')), ENGINE_DIR = path.join(__dirname, '..', '..', 'engines');
  const own = m => fs.writeFileSync(path.join(USER_DIR, `${m.id}.json`), JSON.stringify(m)); const is = id => engineIs({ USER_DIR, ENGINE_DIR }, id);
  try {
    const llama = JSON.parse(fs.readFileSync(path.join(ENGINE_DIR, 'llama-cpp.json'), 'utf8'));
    assert.strictEqual(is('llama-cpp'), 'shipped'); assert.strictEqual(is('acme-private-server'), 'own');
    own({ id: 'acme-private-server', name: 'x' }); assert.strictEqual(is('acme-private-server'), 'own');
    const { name, ...rest } = llama; own({ ...rest, name, notes: ['Mine'], featured: [] }); assert.strictEqual(is('llama-cpp'), 'shipped', 'a copy that only shows its settings differently');
    own({ ...llama, command: ['{exe}', 'my-server.py'] }); assert.strictEqual(is('llama-cpp'), 'changed');
    fs.writeFileSync(path.join(USER_DIR, 'llama-cpp.json'), '{'); assert.strictEqual(is('llama-cpp'), 'changed');
  } finally { fs.rmSync(USER_DIR, { recursive: true, force: true }); }
});

// ---- a published speed ----
const FIX = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'share-rows.json'), 'utf8'));
const answers = (n = 3, more = {}) => Array.from({ length: n }, (_, i) => [{ id: `p${i}`, tag: 'pp512', ttftMs: 238 + i, promptTokens: 512, tokens: 4, tps: 80, ...more }, { id: `t${i}`, tag: 'tg128', ttftMs: 20, promptTokens: 20, tokens: 128, tps: 88.4 + i, ...more }]).flat();
const RAN = require('../../lib/ranwith');
const ran = { at: Date.parse('2026-12-22T10:00:00Z'), run: 'i1', engine: 'llama-cpp', source: 'shipped', engineVersion: 'version: 5123 (abc1234)', onGpu: true, gpu: 'NVIDIA GeForce RTX 4090', vramTotalMb: 24564, host: { os: 'linux' }, settings: { ...FIX.bench.settings }, loadMs: 3100, peakMb: 6120, watts: 310,
  model: { repo: 'bartowski/Example-8B-GGUF', quant: 'Q4_K_M', format: 'gguf', meta: { arch: 'llama', params: '8B', title: 'Acme' } } };
const speedTest = (m = {}, t = {}) => ({ id: 'abc', at: 1, state: 'done', parallel: 1, suites: [{ id: 'gen-speed', n: 6 }], models: [{ modelName: 'local-alias', engineName: 'llama.cpp', state: 'done', results: { 'gen-speed': answers() }, scores: { 'gen-speed': {} }, ran, ...m }], ...t });
const shape = o => (o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).map(k => [k, shape(o[k])])) : 0);

test('a bench/1 row has exactly the agreed shape', () => {
  const row = benchOf(speedTest(), 0, 'salt');
  assert.deepStrictEqual(shape(row), shape(FIX.bench)); assert.deepStrictEqual(Object.keys(row), Object.keys(FIX.bench), 'in the same order');
  assert.deepStrictEqual({ ...row, id: 0 }, { ...FIX.bench, id: 0, write: 89.4, read: 2142, firstMs: 239, total: 89.4 });
  const own = benchOf(speedTest({ ran: { ...ran, engineVersion: null, onGpu: false, gpu: null, vramTotalMb: null, settings: undefined, loadMs: undefined, peakMb: null, watts: undefined, host: { os: 'win32' }, model: { ...ran.model, repo: 'jdoe/my-finetune' } } }), 0, 'salt');
  assert.deepStrictEqual(shape(own), shape(FIX.benchPrivate)); assert.deepStrictEqual(own.model, FIX.benchPrivate.model); assert.deepStrictEqual(own.gpu, FIX.benchPrivate.gpu);
  for (const leak of ['jdoe', 'finetune', 'local-alias', 'Acme', '2026-12-22', 'i1"']) assert.ok(!JSON.stringify([row, own]).includes(leak), `${leak} was in the row`);
});

test('only the agreed words and numbers get into a row, whatever a test holds', () => {
  assert.deepStrictEqual(RAN.ALLOWED, FIX.settingsAllowed); assert.deepStrictEqual(Object.keys(RAN.ALLOWED), Object.keys(FIX.bench.settings), 'in the same order');
  const row = benchOf(speedTest({ ran: { ...ran, settings: { flash: 'on', context: 9000, parallel: '1', batch: 'secret', command: 'x', cache: '/private' }, loadMs: 'soon', peakMb: -4, watts: Infinity } }), 0, 's');
  assert.deepStrictEqual(row.settings, { flash: 'on' }); for (const k of ['total', 'loadMs', 'peakMb', 'watts']) assert.ok(!(k in row), k);
});

test('a model is named only when RoundHouse knows it is public, or the person says so for one speed', () => {
  const secret = { ...ran.model, repo: 'unsloth/unreleased-8B' }; const t = speedTest({ ran: { ...ran, model: secret } }), shape = { repo: null, arch: 'llama', params: '8B', quant: 'Q4_K_M', format: 'gguf' };
  assert.deepStrictEqual(benchOf(t, 0, 's').model, shape); assert.deepStrictEqual(benchOf(t, 0, 's', true).model, { repo: 'unsloth/unreleased-8B', quant: 'Q4_K_M', format: 'gguf' });
  assert.deepStrictEqual(compatOf(run, secret, 's').model, shape, 'an everyday row never names it');
  // a publisher who is not well known is not named, even when the person ticks it
  assert.strictEqual(benchOf(speedTest({ ran: { ...ran, model: { ...ran.model, repo: 'jdoe/my-finetune-GGUF' } } }), 0, 's', true).model.repo, null);
  // RoundHouse's own downloads say where they came from by their folder
  const root = path.resolve('/models'), file = path.join(root, 'roundhouse', 'unsloth', 'Qwen3-8B-GGUF', 'x.gguf');
  assert.strictEqual(compatOf(run, { root, file, meta: {} }, 's').model.repo, 'unsloth/Qwen3-8B-GGUF');
  assert.strictEqual(compatOf(run, { root, file: path.join(root, 'other', 'unsloth', 'Qwen3-8B-GGUF', 'x.gguf'), meta: { arch: 'qwen3' } }, 's').model.repo, null);
});

test('an everyday row says nothing of a card that did not hold the model, or that cannot be measured', () => {
  const m = { meta: { arch: 'llama' } }, of = (more, noCard) => { const r = compatOf({ ...run, ...more }, m, 's', noCard); return [r.gpu, r.onGpu]; };
  assert.deepStrictEqual(of({ elsewhere: true }), [{ name: null, mem: null }, null]);
  assert.deepStrictEqual(of({ gpu: null, vramTotalMb: null }), [{ name: null, mem: null }, null], 'not known');
  assert.deepStrictEqual(of({ gpu: null, vramTotalMb: null }, true), [{ name: null, mem: null }, false], 'this computer has no card');
});

test('its id stays the same for the same result, and is never that of a run', () => {
  const id = (t, k, salt) => benchOf(t, k, salt).id; const t = speedTest(); t.models.push(t.models[0]);
  assert.match(id(t, 0, 's'), /^[0-9a-f]{24}$/); assert.strictEqual(id(t, 0, 's'), id(structuredClone(t), 0, 's'));
  assert.strictEqual(new Set([id(t, 0, 's'), id(t, 1, 's'), id(t, 0, 'other'), id({ ...t, id: 'abd' }, 0, 's'), compatOf({ ...run, id: 'abc' }, null, 's').id, compatOf({ ...run, id: 'abc:0' }, null, 's').id]).size, 6);
});

test('a speed that would mislead, or is not known well enough, says why and has no row', () => {
  const no = (m, t, why) => { const x = speedTest(m, t); assert.match(String(whyNot(x, x.models[0])), why); assert.strictEqual(benchOf(x, 0, 's'), null); };
  no({ state: 'cancelled' }, {}, /did not finish/);
  no({}, { parallel: 4 }, /4 questions at a time/);
  no({ results: { 'gen-speed': answers(2) } }, { suites: [{ id: 'gen-speed', n: 4 }] }, /needs 6 Speed questions, and this test had 4/);
  no({ results: { 'gen-speed': [...answers(2), ...answers(1, { error: 'x' })] } }, {}, /3 good readings of each kind. This test has 2 for reading and 2 for writing/);
  no({ results: { 'gen-speed': answers(3, { promptTokens: null }) } }, {}, /has 0 for reading/);
  no({ results: { 'gen-speed': answers(3, { tokens: 5 }) } }, {}, /0 for writing/);
  no({ ran: undefined }, {}, /before RoundHouse kept/);
  no({ ran: { ...ran, engine: 'acme-private-server', source: 'own' } }, {}, /Only engines that come with RoundHouse/);
  no({ ran: { ...ran, engine: 'acme-private-server' } }, {}, /Only engines that come with RoundHouse/);
  no({ ran: { ...ran, source: 'changed' } }, {}, /not the one RoundHouse ships/);
  no({ ran: { ...ran, elsewhere: true } }, {}, /another computer/);
  no({ ran: { ...ran, others: 1 } }, {}, /Something else used the model/);
  no({ ran: { ...ran, onGpu: null } }, {}, /which graphics card/);
  no({ ran: { ...ran, model: { repo: 'jdoe/x', meta: { arch: 'acme' } } } }, {}, /nothing about this model/);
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
  for (const [said, sent] of [['1.2.3-acme.internal', '1.2.3'], ['0.9.2.dev12+g1a2b3c4.d20261222', '0.9.2.dev12'], ['0.6.0-rc1', '0.6.0-rc1'], ['1.2.0-dev20261222', '1.2.0'], ['a1b2c3d', null], ['20261222', null], ['10.1.2.3', null], ['acme-server', null]]) assert.strictEqual(versionOf(said), sent, said);
  for (const [card, sent] of [['NVIDIA GeForce RTX 5090 Acme Prototype', 'unlisted GPU'], ['NVIDIA RTX PRO 6000 Blackwell Max-Q Workstation Edition', 'RTX PRO 6000 Blackwell Max-Q Workstation Edition'], ['Tesla V100-SXM2-32GB', 'Tesla V100-SXM2-32GB'], ['NVIDIA H100 80GB HBM3', 'H100 80GB HBM3'],
    ['AMD Radeon(TM) 780M Graphics', 'Radeon 780M Graphics'], ['Apple M3 Max', 'Apple M3 Max'], ['Intel(R) Arc(TM) A770 Graphics', 'Arc A770 Graphics'], ['NVIDIA RTX 6000 Ada Generation', 'RTX 6000 Ada Generation'], ['NVIDIA L40S', 'L40S'], ['AMD Instinct MI300X', 'Instinct MI300X']]) assert.strictEqual(gpuName(card), sent, card);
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

test('a refused row is kept as refused with its reason and never tried again; own engines are not sent', async () => {
  const http = require('http'); const asked = []; let down = false;
  const server = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => { if (down) return req.socket.destroy(); const { rows } = JSON.parse(b); asked.push(rows);
    const no = rows.filter(r => r.outcome === 'fails'); res.end(JSON.stringify({ accepted: rows.length - no.length, refused: no.map(r => ({ id: r.id, why: 'Not accepted: week.' })) })); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const joinedAt = Date.now() - 3600e3, at = { startedAt: joinedAt + 60e3, endedAt: Date.now() - HOLD - 60e3 };
  const t = feature([{ ...run, id: 'good', ...at }, { ...run, id: 'bad', ...at, ended: 'failed' }, { ...run, id: 'mine', ...at, engine: 'acme-private-server' }],
    { on: true, asked: 1, joinedAt, install: 'a'.repeat(32), secret: 'b'.repeat(64), salt: 'c', endpoint: `http://127.0.0.1:${server.address().port}` });
  try {
    down = true; const f = await t.call(['community', 'send'], 'POST').catch(e => ({ error: e.message })); assert.match(f.error, /could not be reached/);
    const s = await t.call(['community']); assert.deepStrictEqual([s.waiting, s.finishedRuns, s.sentCount], [2, 2, 0], 'nothing was sent'); assert.match(s.lastError, /could not be reached/);
    down = false; const sent = await t.call(['community', 'send'], 'POST');
    assert.deepStrictEqual([sent.justSent, sent.sentCount, sent.waiting, sent.refused], [1, 1, 0, [{ why: 'Not accepted: week.', n: 1 }]]);
    assert.strictEqual((await t.call(['community', 'send'], 'POST')).justSent, 0); assert.strictEqual(asked.length, 1, 'not asked again');
    assert.ok(!/acme/.test(JSON.stringify(asked))); assert.strictEqual((await t.call(['community', 'preview'])).rows.length, 0);
  } finally { t.done(); server.close(); server.closeAllConnections(); }
});

test('rows are marked as sent only when the answer accounts for all of them', async () => {
  const http = require('http'); let accepted = 1; const seen = [];
  const server = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => { seen.push(JSON.parse(b).rows.length); res.end(JSON.stringify({ accepted, refused: [] })); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const joinedAt = Date.now() - 3600e3, at = { startedAt: joinedAt + 60e3, endedAt: Date.now() - HOLD - 60e3 };
  const t = feature([{ ...run, id: 'a', ...at }, { ...run, id: 'b', ...at }], { on: true, asked: 1, joinedAt, install: 'a'.repeat(32), secret: 'b'.repeat(64), salt: 'c', endpoint: `http://127.0.0.1:${server.address().port}` });
  try {
    await assert.rejects(t.call(['community', 'send'], 'POST'), /did not say which rows/);
    const s = await t.call(['community']); assert.deepStrictEqual([s.waiting, s.sentCount, s.lastSent], [2, 0, null]); assert.match(s.lastError, /did not say which rows/);
    accepted = 2; const sent = await t.call(['community', 'send'], 'POST'); assert.deepStrictEqual([sent.justSent, sent.waiting, sent.lastError, seen], [2, 0, null, [2, 2]]);
  } finally { t.done(); server.close(); server.closeAllConnections(); }
});
