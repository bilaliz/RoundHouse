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
function feature(runs, community, tests = []) {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-cm-'));
  fs.mkdirSync(path.join(DATA, 'metrics', 'runs'), { recursive: true });
  for (const r of runs) fs.writeFileSync(path.join(DATA, 'metrics', 'runs', `${r.id}.json`), JSON.stringify(r));
  const ctx = { DATA, config: { community }, saveConfig: () => {}, lib: () => ({ models: [] }) };
  const out = {}; ctx.features = () => [{ name: 'evals', readRun: id => tests.find(x => x.id === id) || null }]; ctx.runner = { list: () => ctx.live || [] };
  ctx.send = (res, code, body) => { out.code = code; out.body = body; };
  ctx.fail = (res, code, msg) => { out.code = code; out.body = { error: msg }; };
  const f = community && require('../../lib/features/community')(ctx);
  const call = async (p, M = 'GET', body = {}) => { await f.api({ p, M, body, res: {} }); return out.body; };
  return { f, call, ctx, out, DATA, done: () => fs.rmSync(DATA, { recursive: true, force: true }) };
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

// ---- the detailed results, and one run shared by itself ----
const http = require('http');
async function site(t, answer) {
  const calls = []; const server = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => { const body = JSON.parse(b); calls.push({ at: req.url, body });
    const [code, o] = answer(req.url, body); res.writeHead(code, { 'content-type': 'application/json' }); res.end(typeof o === 'string' ? o : JSON.stringify(o)); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.close(); server.closeAllConnections(); });
  return { calls, url: `http://127.0.0.1:${server.address().port}` };
}
const WHO = { install: 'a'.repeat(32), secret: 'b'.repeat(64), salt: 'c' };
const fig = (mid, setups, more = {}) => ({ mid, setups, ...more });
const ANSWER = { engine: 'llama.cpp', model: 'Example 8B', card: 'RTX 4090 24 GB', minSetups: 3, others: { same: { write: fig(80, 7, { lo: 70, hi: 95 }), read: null }, all: { write: fig(75, 20, { lo: 60, hi: 90 }), read: fig(2000, 2, { early: true }) } }, mine: { write: 1, perWatt: 0.29 },
  engines: [{ id: 'vllm', name: 'vLLM', mine: false, write: fig(70, 4) }, { id: 'llama-cpp', name: 'llama.cpp', mine: true, write: fig(80, 7) }] };

test('the detailed results open only for a setup that has shared something; before that nothing is asked', async t => {
  const s = await site(t, at => (at === '/v1/pass' ? [200, { pass: '2027-01-01.abc_DEF-1', until: '2027-01-01T00:00:00.000Z' }] : at === '/v1/forget' ? [200, { deleted: 1 }] : [200, ANSWER]));
  const f = feature([], { ...WHO, endpoint: s.url, site: 'https://site.example/' }, [speedTest()]); t.after(f.done);
  assert.strictEqual((await f.call(['community'])).unlocked, false);
  for (const [p, body] of [['pass', {}], ['compare', { test: 'abc', k: 0 }]]) { await f.call(['community', p], 'POST', body); assert.strictEqual(f.out.code, 409); assert.match(f.out.body.error, /once this RoundHouse has shared a result/); }
  assert.strictEqual(s.calls.length, 0, 'nothing was sent');
  f.ctx.config.community.sentCount = 1; assert.strictEqual((await f.call(['community'])).unlocked, true);
  assert.deepStrictEqual(await f.call(['community', 'pass'], 'POST'), { url: 'https://site.example/#pass=2027-01-01.abc_DEF-1' }); assert.deepStrictEqual(s.calls[0], { at: '/v1/pass', body: { install: WHO.install, secret: WHO.secret } });
  assert.ok(!JSON.stringify(f.ctx.config).includes('abc_DEF'), 'the pass is not kept');
  const d = await f.call(['community', 'compare'], 'POST', { test: 'abc', k: 0 }); assert.strictEqual(f.out.code, 200);
  assert.deepStrictEqual(s.calls[1].body.row, benchOf(speedTest(), 0, 'c'), 'the row publishing would send');
  assert.deepStrictEqual(d.same, { write: { mid: 80, setups: 7, early: false, lo: 70, hi: 95 } }); assert.deepStrictEqual(d.all.read, { mid: 2000, setups: 2, early: true });
  assert.deepStrictEqual([d.mine.write, d.mine.perWatt], [89.4, 0.29], 'own figures come from the row'); assert.deepStrictEqual(d.engines.map(e => [e.id, e.mine]), [['llama-cpp', true], ['vllm', false]]);
  await f.call(['community', 'forget'], 'POST'); assert.strictEqual((await f.call(['community'])).unlocked, false, 'closed again after deleting everything');
  // one published speed opens them as well
  f.ctx.config.community.speeds = { x: { id: 'x', at: 1 } }; assert.strictEqual((await f.call(['community'])).unlocked, true);
});

test('a test with no row, and a site that refuses or answers nonsense, say so and give nothing', async t => {
  let say; const s = await site(t, () => say);
  const f = feature([], { ...WHO, endpoint: s.url, sentCount: 1 }, [speedTest(), { ...speedTest({ state: 'cancelled' }), id: 'bad' }]); t.after(f.done);
  const ask = async (p, body = { test: 'abc', k: 0 }) => { const b = await f.call(['community', p], 'POST', body); return [f.out.code, b.error]; };
  let [code, why] = await ask('compare', { test: 'bad', k: 0 }); assert.strictEqual(code, 409); assert.match(why, /did not finish/); assert.strictEqual((await ask('compare', { test: 'gone', k: 0 }))[0], 404); assert.strictEqual(s.calls.length, 0);
  for (const p of ['pass', 'compare']) {
    say = [409, { error: 'x' }]; [code, why] = await ask(p); assert.strictEqual(code, 409); assert.match(why, /holds nothing from this RoundHouse/);
    say = [403, { error: 'That install id belongs to another setup.' }]; [code, why] = await ask(p); assert.strictEqual(code, 502); assert.match(why, /another setup/);
    for (const bad of ['nonsense', '[]', 'null', {}, { pass: 5, others: 5 }, { pass: 'a b<script>', others: [] }]) { say = [200, bad]; [code, why] = await ask(p); assert.strictEqual(code, 502, JSON.stringify(bad)); assert.match(why, /cannot read/); }
  }
  say = [400, { error: 'Not accepted: week.' }]; [code, why] = await ask('compare'); assert.strictEqual(code, 400); assert.match(why, /Not accepted: week/);
  f.ctx.config.community.endpoint = 'http://127.0.0.1:1'; [code, why] = await ask('compare'); assert.strictEqual(code, 502); assert.match(why, /could not be reached/);
});

test('only plain numbers and short names of a comparison reach the page', () => {
  const row = benchOf(speedTest(), 0, 's'), of = o => community.comparisonOf({ ...ANSWER, ...o }, row);
  const d = of({ engine: ` a\u202e\n${'x'.repeat(200)}`, model: { html: 1 }, extra: 'secret', others: { same: { write: { mid: '80', setups: 7 }, read: fig(-1, 7), firstMs: fig(200, 2.5), peakMb: fig(6000, 5, { lo: 7000, hi: 5000 }), watts: fig(300, 2, { lo: 1, hi: 400 }), evil: fig(1, 9) }, all: 'x' }, mine: { answerMs: 'soon', perWatt: Infinity },
    engines: ['x', { id: '../x', write: fig(1, 3) }, { id: 'vllm', name: 7, mine: true, write: fig(50, 3) }, { id: 'vllm', name: 'again', write: fig(60, 3) }, { id: 'ollama', write: null }] });
  assert.deepStrictEqual(Object.keys(d), ['engine', 'model', 'card', 'same', 'all', 'mine', 'engines']); assert.match(d.engine, /^a x+$/); assert.strictEqual(d.engine.length, 80); assert.strictEqual(d.model, null);
  assert.deepStrictEqual(d.same, { peakMb: { mid: 6000, setups: 5, early: false }, watts: { mid: 300, setups: 2, early: true } }); assert.deepStrictEqual(d.all, {});
  assert.ok(!('answerMs' in d.mine) && !('perWatt' in d.mine)); assert.deepStrictEqual(d.engines, [{ id: 'vllm', name: 'vllm', mine: false, write: { mid: 50, setups: 3, early: false } }]);
  for (const x of [null, 5, 'x', [], {}, { others: null }]) assert.strictEqual(community.comparisonOf(x, row), null);
});

test('with sharing off, the run that was ticked is sent, once, and the one beside it never', async t => {
  const s = await site(t, (at, b) => [200, { accepted: b.rows.length, refused: [] }]);
  const f = feature([], { asked: 1, endpoint: s.url }); t.after(f.done); const c = () => f.ctx.config.community;
  const live = ['yes', 'no', 'app', 'dry'].map(id => ({ id, engine: 'llama-cpp', model: 'm1', status: 'ready' })); f.ctx.live = live;
  f.f.started(live[0], { by: 'user', share: true }); f.f.started(live[1], { by: 'user', share: false }); f.f.started(live[2], { by: 'ondemand', share: true }); f.f.started(live[3], { by: 'user', share: 'true' });
  f.f.started({ ...live[1], id: 'mine', engine: 'acme-private-server' }, { by: 'user', share: true });
  assert.deepStrictEqual(Object.keys(c().once), ['yes']); assert.deepStrictEqual([c().on, c().joinedAt, c().asked], [undefined, undefined, 1], 'nothing else changed'); assert.deepStrictEqual(f.f.status().once, ['yes']);
  // RoundHouse starts again while the model runs: the tick is in the settings
  f.ctx.config = JSON.parse(JSON.stringify(f.ctx.config)); const again = require('../../lib/features/community')(f.ctx);
  const call = async (p, body) => { await again.api({ p: ['community', ...p], M: body ? 'POST' : 'GET', body, res: {} }); return f.out.body; };
  const put = (id, ago) => fs.writeFileSync(path.join(f.DATA, 'metrics', 'runs', `${id}.json`), JSON.stringify({ ...run, id, startedAt: Date.now() - 3600e3, endedAt: Date.now() - ago })); f.ctx.live = [];
  for (const id of ['yes', 'no', 'app']) put(id, 60e3);
  let st = await call([]); assert.deepStrictEqual([st.held, st.waiting, st.onceWaiting, st.on], [1, 0, 1, false], 'held for 10 minutes');
  for (const id of ['yes', 'no', 'app']) put(id, HOLD + 60e3);
  st = await call([]); assert.deepStrictEqual([st.held, st.waiting], [0, 1]); t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  await again.ready(); t.mock.timers.tick(15000); t.mock.timers.reset();
  for (let k = 0; k < 200 && !c().sent.yes; k++) await new Promise(r => setTimeout(r, 10));
  assert.deepStrictEqual(s.calls.map(x => [x.at, x.body.rows]), [['/v1/compat', [compatOf({ ...run, id: 'yes', startedAt: Date.now() - 3600e3 }, null, c().salt)]]]);
  st = await call([]); assert.deepStrictEqual([st.sentCount, st.onceSent, st.onceWaiting, st.unlocked, st.on, st.waiting], [1, 1, 0, true, false, 0]);
  await call(['once'], { run: 'yes', on: true }); assert.strictEqual(f.out.code, 409); assert.match(f.out.body.error, /already shared/); await call(['once'], { run: '../config', on: true }); assert.strictEqual(f.out.code, 404); await call(['once'], { run: 'gone', on: true }); assert.strictEqual(f.out.code, 404);
  // turning sharing on later, even as if it had been on all along, does not send it twice
  await call([], { on: true }); c().joinedAt = 1; await call(['send'], {}); const sent = s.calls.flatMap(x => x.body.rows.map(r => r.id)); assert.strictEqual(new Set(sent).size, sent.length);
});

test('a ticked run that ended with nothing to say loses its tick, and the reason is known', async t => {
  const f = feature([], { asked: 1, endpoint: 'http://127.0.0.1:1' }); t.after(f.done); const c = () => f.ctx.config.community; await f.f.ready();
  const live = ['silent', 'good'].map(id => ({ id, engine: 'llama-cpp', model: 'm1', status: 'ready' })); f.ctx.live = live; for (const i of live) f.f.started(i, { by: 'user', share: true });
  f.ctx.bus.emit('run-finished', { ...run, id: 'silent', requests: [] }); f.ctx.bus.emit('run-finished', { ...run, id: 'good' });
  assert.deepStrictEqual(Object.keys(c().once), ['good']); assert.deepStrictEqual(f.f.status().nothing, { silent: 'answer' });
});

test('a tick can be taken back, leaving the model out wins over it, and old ticks and everything else can go', async t => {
  let refuse = false; const s = await site(t, (at, b) => [200, at === '/v1/forget' ? { deleted: 1 } : { accepted: refuse ? 0 : b.rows.length, refused: refuse ? b.rows.map(r => ({ id: r.id, why: 'No.' })) : [] }]);
  const at = { startedAt: Date.now() - 3600e3, endedAt: Date.now() - HOLD - 60e3 };
  const f = feature([{ ...run, id: 'a', ...at }, { ...run, id: 'b', ...at, model: 'm2' }, { ...run, id: 'silent', ...at, requests: [] }, { ...run, id: 'old', startedAt: 1, endedAt: 2 }], { asked: 1, endpoint: s.url }); t.after(f.done); const c = () => f.ctx.config.community;
  const once = (id, on) => f.call(['community', 'once'], 'POST', { run: id, on });
  assert.strictEqual((await once('a', true)).waiting, 1); assert.strictEqual((await once('a', false)).waiting, 0);
  await once('a', true); await f.call(['community', 'exclude'], 'POST', { model: 'm1', excluded: true }); assert.strictEqual((await f.call(['community'])).waiting, 0, 'left out wins');
  await once('a', true); assert.match(f.out.body.error, /left this model out/); await once('b', true); assert.strictEqual(f.out.code, 200);
  c().once.silent = c().once.old = c().once.lost = 1; refuse = true; t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] }); await f.f.ready(); t.mock.timers.tick(15000); t.mock.timers.reset();
  for (let k = 0; k < 200 && !c().refused.b; k++) await new Promise(r => setTimeout(r, 10));
  assert.deepStrictEqual(c().once, {}, 'refused, left out, nothing to say, too old or gone'); assert.strictEqual(s.calls.length, 1); assert.strictEqual(s.calls[0].body.rows.length, 1);
  c().once.x = 1; await f.call(['community', 'forget'], 'POST'); assert.deepStrictEqual([c().once, c().onceSent], [{}, 0]);
  await f.call(['community'], 'POST', { on: true }); await once('b', true); assert.match(f.out.body.error, /already on/);
  c().on = false; c().endpoint = ''; await once('b', true); assert.match(f.out.body.error, /not open yet/); assert.deepStrictEqual(f.f.status(), { on: false, asked: true, available: false });
});
