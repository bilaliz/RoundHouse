'use strict';
// The public collection (community/): what it takes, what it refuses, and what it shows. Runs against SQLite in memory;
// nothing goes online.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { compatOf } = require('../../lib/features/community');
const fixtures = require('../fixtures/share-rows.json');

const NOW = Date.parse('2026-12-23T12:00:00Z'), DAY = 864e5;
const setup = n => ({ install: n.toString(16).padStart(32, '0'), secret: n.toString(16).padStart(64, 'a') });
const id = n => n.toString(16).padStart(24, '0');
const REPO = 'bartowski/Example-8B-GGUF';
let next = 1000;
const compat = (o = {}) => ({ v: 'compat/1', id: id(next++), week: '2026-W51', engine: { id: 'llama-cpp', version: 'b5123' }, model: { repo: REPO, quant: 'Q4_K_M', format: 'gguf' }, gpu: { name: 'RTX 4090', mem: '24GB' },
  os: 'linux', outcome: 'works', failure: null, onGpu: true, ...o });
const failed = (kind = 'out-of-memory', o = {}) => compat({ outcome: 'fails', failure: { kind, phase: 'loading' }, onGpu: false, ...o });
const bench = (o = {}) => ({ ...structuredClone(fixtures.bench), id: id(next++), ...o });
// a collector of its own for a test, with a clock and an answer about names that the test can change
async function start(env = {}) {
  const { collector } = await import('../../community/test/local.mjs');
  const c = collector({ env: { NOW: () => c.now, FRESH_SECONDS: 0, ...env } }); c.now = NOW;
  c.send = (n, kind, ...rows) => c.post(`/v1/${kind}`, { ...setup(n), rows }, { 'cf-connecting-ip': `198.51.100.${n % 250}` });
  c.forget = (n, ids) => c.post('/v1/forget', { ...setup(n), ...(ids ? { ids } : {}) });
  c.figures = () => c.get('/api/results');
  c.count = table => c.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  return c;
}
const cellsOf = d => d.models.flatMap(m => m.cells);

test('the rows the app sends are taken, and anything more is refused', async () => {
  const { checkCompat, checkBench } = await import('../../community/src/index.js');
  const run = { id: 'r1', engine: 'llama-cpp', engineVersion: '0.9.2', startedAt: Date.parse('2026-12-16T10:00:00Z'), endedAt: Date.parse('2026-12-16T10:30:00Z'), ended: 'stopped',
    gpu: 'NVIDIA GeForce RTX 4090', vramTotalMb: 24564, peakVramMb: 9000, quant: 'Q4_K_M', format: 'gguf', host: { os: 'linux' }, requests: [{ status: 200 }] };
  const row = compatOf(run, { repo: 'bartowski/x-GGUF', meta: {} }, 'salt');
  const good = (check, r) => assert.strictEqual(typeof check(r), 'object', check(r)), bad = (check, r, why) => assert.strictEqual(typeof check(r), 'string', why);
  good(checkCompat, row); good(checkCompat, compatOf(run, { repo: 'jdoe/own-GGUF', meta: { arch: 'llama', params: '8B' } }, 'salt'));
  good(checkCompat, compatOf({ ...run, ended: 'failed', requests: [], failure: { kind: 'out-of-memory', phase: 'loading' } }, null, 'salt'));
  good(checkBench, fixtures.bench); good(checkBench, fixtures.benchPrivate);
  bad(checkCompat, { ...row, tps: 88 }, 'a speed in a compat row'); bad(checkCompat, { ...row, engine: { id: 'x', version: 'you@pc' } }, 'a build string with an @');
  bad(checkCompat, { ...row, engine: { ...row.engine, host: 'x' } }, 'an unknown field one level down'); bad(checkCompat, fixtures.bench, 'the other kind of row');
  for (const [check, r] of [[checkCompat, row], [checkBench, fixtures.bench]]) {
    bad(check, { ...r, model: { repo: 'a/b', arch: 'llama' } }, 'a repo and a description together'); bad(check, { ...r, model: { repo: 'bartowski/../../x' } }, 'a repo that climbs an address');
    bad(check, { ...r, id: 'short' }); bad(check, { ...r, week: '2026-W77' }); bad(check, { ...r, engine: { id: ['x'] } }); bad(check, { ...r, engine: null }); bad(check, null); bad(check, []);
  }
  const b = fixtures.bench;
  for (const [k, lo, hi] of [['write', 0.1, 20000], ['read', 1, 1e6], ['firstMs', 1, 600000]]) {
    good(checkBench, { ...b, [k]: lo }); good(checkBench, { ...b, [k]: hi });
    for (const v of [lo * 0.9, hi * 1.01, null, '88', undefined]) bad(checkBench, { ...b, [k]: v }, `${k} ${v}`);
  }
  for (const t of [{ name: 'other' }, { reads: 2 }, { writes: 101 }, { reads: 3.5 }, { extra: 1 }, { reads: null }]) bad(checkBench, { ...b, test: { ...b.test, ...t } }, JSON.stringify(t));
  bad(checkBench, { ...b, settings: { context: 8192 } }, 'a setting nobody defined'); bad(checkBench, { ...b, outcome: 'works' });
  good(checkBench, { ...b, engine: { id: 'llama-cpp', version: null }, gpu: { name: null, mem: null }, os: null, onGpu: null });
});

test('one line in the table of settings is enough to check a setting', async () => {
  const { checkSettings } = await import('../../community/src/rules.js');
  const table = [{ id: 'context', lo: 256, hi: 1e7 }, { id: 'cache', words: ['f16', 'q8'] }, { id: 'flash', words: [true, false] }];
  assert.strictEqual(JSON.stringify(checkSettings({ flash: false, cache: 'q8', context: 8192 }, table)), '{"context":8192,"cache":"q8","flash":false}', 'in one order, so equal settings are equal text');
  for (const s of [{ context: 1 }, { context: 300.5 }, { cache: 'my words' }, { flash: 'yes' }]) assert.ok(Object.values(checkSettings(s, table)).includes(undefined), JSON.stringify(s));
  assert.strictEqual(checkSettings({ path: 'x' }, table), undefined);
});

test('the same model from two publishers is one model, and its publishers are linked', async () => {
  const { modelName } = await import('../../community/src/rules.js');
  for (const [repo, name] of [['bartowski/Example-8B-GGUF', 'Example-8B'], ['bartowski/Qwen_Qwen3-8B-GGUF', 'Qwen3-8B'], ['mradermacher/Example-70B-i1-GGUF', 'Example-70B'], ['unsloth/Example-7B-Instruct-bnb-4bit', 'Example-7B-Instruct'],
    ['qwen/Example-7B-AWQ', 'Example-7B'], ['bartowski/Meta-Llama-3.1-8B-Instruct-GGUF', 'Llama-3.1-8B-Instruct'], ['mlx-community/Example-8B-4bit', 'Example-8B'], ['unsloth/Example-8B-UD-Q4_K_XL-GGUF', 'Example-8B'], ['google/gemma-3-12b-it', 'gemma-3-12b-it']]) assert.strictEqual(modelName(repo), name);
  const c = await start();
  await c.send(1, 'compat', compat()); await c.send(2, 'compat', compat({ model: { repo: 'unsloth/Example-8B-GGUF', quant: 'Q4_K_M', format: 'gguf' } })); await c.send(3, 'compat', compat(), compat({ model: { repo: REPO, quant: 'Q8_0', format: 'gguf' } }));
  const d = await c.figures();
  assert.deepStrictEqual(d.models.map(m => [m.key, m.name, m.quant]), [['example-8b|q4_k_m', 'Example-8B', 'Q4_K_M'].map((x, i) => (i === 1 ? 'example-8b' : x))]);
  assert.deepStrictEqual(d.models[0].repos, [REPO, 'unsloth/Example-8B-GGUF']); assert.strictEqual(d.models[0].cells[0].compat.setups, 3); assert.strictEqual(d.waiting, 1, 'the other quantisation is another model');
  assert.strictEqual((await c.get('/api/model?key=example-8b%7Cq4_k_m')).model.key, 'example-8b|q4_k_m'); assert.strictEqual((await c.get('/api/model?key=nope')).status, 404);
});

test('worked and failed count setups, from three on', async () => {
  const c = await start();
  await c.send(1, 'compat', compat(), compat(), compat()); await c.send(2, 'compat', failed(), compat());
  let d = await c.figures();
  assert.strictEqual(d.models.length, 0); assert.strictEqual(d.waiting, 1); assert.ok(!JSON.stringify(d).includes('Example'), 'below three setups nothing is named');
  await c.send(3, 'compat', failed('port-in-use'), failed('made-up-kind'));
  d = await c.figures();
  const [cell] = cellsOf(d); assert.strictEqual(d.waiting, 0);
  assert.deepStrictEqual([cell.engineName, cell.gpu, cell.mem, cell.speed], ['llama.cpp', 'RTX 4090', '24GB', null]);
  assert.deepStrictEqual([cell.compat.setups, cell.compat.works, cell.compat.both, cell.compat.fails], [3, 1, 1, 1]);
  assert.deepStrictEqual(cell.compat.reasons.map(r => [r.text, r.setups]).sort(), [['Another reason', 1], ['Ran out of memory', 1], ['The port was in use', 1]]);
  assert.ok(!JSON.stringify(d).includes('made-up-kind')); assert.ok(!JSON.stringify(d).includes(setup(1).install), 'no install id');
});

test('a speed is the median of each setup\'s median, and early below three setups', async () => {
  const c = await start();
  await c.send(1, 'bench', bench({ write: 10 }), bench({ write: 100 }), bench({ write: 100 }), bench({ write: 100 }));
  let s = cellsOf(await c.figures())[0].speed;
  assert.deepStrictEqual([s.write.mid, s.setups, s.early, s.write.lo], [100, 1, true, undefined]);
  await c.send(2, 'bench', bench({ write: 50 })); await c.send(3, 'bench', bench({ write: 60 }));
  s = cellsOf(await c.figures())[0].speed;
  assert.deepStrictEqual([s.write.mid, s.write.lo, s.write.hi, s.setups, s.early], [60, 55, 80, 3, false]);
  // one setup far ahead on another card is not called the best
  await c.send(4, 'bench', bench({ write: 19999, gpu: { name: 'RTX 5090', mem: '32GB' } }));
  const d = await c.figures(); assert.strictEqual(d.models[0].best.write, 60);
  // measured without the graphics card: not a speed of that card
  await c.send(5, 'bench', bench({ write: 2, onGpu: false })); assert.ok(cellsOf(await c.figures()).some(x => x.gpu === 'No graphics card' && x.speed.write.mid === 2 && x.mem === null));
});

test('the speed index compares engines on the same model and card', async () => {
  const c = await start(), other = { id: 'koboldcpp', version: '1.100' };
  for (const n of [1, 2, 3]) await c.send(n, 'bench', bench({ write: 100 }));
  await c.send(1, 'bench', bench({ write: 50, engine: other }), bench({ write: 900, engine: { id: 'ollama', version: null }, model: { repo: 'unsloth/Lonely-3B-GGUF', quant: 'Q8_0', format: 'gguf' } }));
  const by = Object.fromEntries((await c.figures()).engines.map(e => [e.engine, e]));
  assert.deepStrictEqual([by['llama-cpp'].index, by['llama-cpp'].early, by.koboldcpp.index, by.koboldcpp.early, by.ollama.index], [133, false, 67, true, null]);
});

test('publishing again replaces the row of that setup, and of no other', async () => {
  const c = await start(), r = bench({ write: 100 });
  await c.send(1, 'bench', r); await c.send(2, 'bench', { ...r, write: 40 }); await c.send(1, 'bench', { ...r, write: 80 });
  assert.strictEqual(c.count('bench'), 2); const s = cellsOf(await c.figures())[0].speed; assert.deepStrictEqual([s.setups, s.write.mid], [2, 60]);
  // someone else's secret changes nothing
  const thief = { ...setup(1), secret: 'b'.repeat(64) };
  for (const [at, more] of [['/v1/bench', { rows: [r] }], ['/v1/compat', { rows: [compat()] }], ['/v1/forget', {}], ['/v1/forget', { ids: [r.id] }]]) assert.strictEqual((await c.post(at, { ...thief, ...more })).status, 403);
  assert.strictEqual(c.count('bench'), 2);
});

test('forget deletes by id or everything, and nothing made from the rows stays', async () => {
  const c = await start(), a = bench(), b = bench(), mine = { model: { repo: 'unsloth/Mine-1B-GGUF', quant: 'Q8_0', format: 'gguf' } };
  await c.send(1, 'bench', a, b, bench(mine)); await c.send(1, 'compat', compat()); await c.send(2, 'bench', { ...a });
  assert.strictEqual((await c.forget(1, [a.id])).deleted, 1); assert.strictEqual(c.count('bench'), 3); assert.strictEqual(c.count('compat'), 1);
  for (const ids of [[], ['x'], 'all', Array(51).fill(a.id)]) assert.strictEqual((await c.post('/v1/forget', { ...setup(1), ids })).status, 400, 'a bad list never means everything');
  assert.strictEqual(c.count('bench'), 3);
  assert.strictEqual((await c.forget(1)).deleted, 3);
  assert.deepStrictEqual(['bench', 'compat', 'installs', 'repos'].map(c.count), [1, 0, 1, 1]); assert.ok(!JSON.stringify(await c.figures()).includes('mine-1b'));
  assert.strictEqual((await c.forget(9)).deleted, 0, 'a setup that sent nothing');
});

test('made-up names never appear, and stay stored until they are known', async () => {
  const asked = [], c = await start({ CHECK_REPO: async r => { asked.push(r); return { state: r.includes('Invented') ? 'no' : 'yes' }; } });
  const odd = [{ engine: { id: 'evil-engine', version: 'evil-1.0' } }, { model: { repo: 'evilowner/Good-8B-GGUF', quant: 'Q4_K_M', format: 'gguf' } }, { model: { repo: 'google/Invented-8B-GGUF', quant: 'Q4_K_M', format: 'gguf' } },
    { model: { repo: null, arch: 'evilarch', params: '8B', quant: 'evil.example.com', format: 'evilformat' }, engine: { id: 'llama-cpp', version: '1.0-evil.example.com' } }, { gpu: { name: 'RTX 4090 evil.example.com', mem: '999GB' } }, { gpu: { name: 'NVIDIA Graphics Device 1', mem: '24GB' } }];
  for (const n of [1, 2, 3]) { await c.send(n, 'compat', ...odd.map(o => compat(o))); await c.send(n, 'bench', ...odd.map(o => bench(o))); }
  const d = await c.figures(), text = JSON.stringify(d);
  assert.ok(!/evil|invented|999|graphics device/i.test(text), text);
  assert.deepStrictEqual(d.models.map(m => m.key).sort(), ['example-8b|q4_k_m', '~other|8b|other']); assert.ok(cellsOf(d).some(x => x.gpu === 'unlisted GPU'));
  assert.ok(!asked.some(r => r.startsWith('evilowner')), 'only repos of known publishers are asked about'); assert.strictEqual(asked.length, new Set(asked).size, 'each once');
  assert.strictEqual(c.count('compat'), 18, 'the rows are kept');
  // published later: asked again after a week
  c.env.CHECK_REPO = async () => ({ state: 'yes', name: 'google/Invented-8B-GGUF' }); c.now += 8 * DAY; await c.figures();
  assert.ok((await c.figures()).models.some(m => m.key === 'invented-8b|q4_k_m'));
});

test('card names: real ones pass, sentences around a card do not', async () => {
  const { cardName } = await import('../../community/src/rules.js');
  for (const n of ['RTX 4090', 'RTX 4070 Ti SUPER', 'RTX 5090 Laptop GPU', 'RTX PRO 6000 Blackwell Workstation Edition', 'RTX 6000 Ada Generation', 'Radeon RX 7900 XTX', 'Radeon 780M Graphics', 'Radeon Pro W7900', 'Instinct MI300X', 'Arc A770 Graphics', 'Arc 140V GPU (16GB)',
    'Arc B580', 'UHD Graphics 770', 'Apple M3 Max', 'Tesla V100-SXM2-16GB', 'Tesla P100-PCIE-16GB', 'A100-SXM4-80GB', 'H100 80GB HBM3', 'L40S', 'GH200 480GB', 'GTX 1660 Ti', 'RTX 4090 D', 'Quadro RTX 5000 with Max-Q Design', 'RTX 4090 + RTX 3090']) assert.strictEqual(cardName(n), n);
  for (const n of ['Buy cheap RTX 4090', 'RTX 4090 visit example.com', 'Graphics Device 1', 'RTX', 'QEMU Virtual 1']) assert.strictEqual(cardName(n), 'unlisted GPU');
  assert.strictEqual(cardName('RTX 4090 + my card 1'), 'RTX 4090 + unlisted GPU');
});

test('a name waits while Hugging Face cannot be reached, and appears once it answers', async () => {
  let up = false, asked = 0; const c = await start({ CHECK_REPO: async () => { asked++; if (!up) throw new Error('unreachable'); return { state: 'yes' }; } });
  await c.send(1, 'bench', bench()); assert.strictEqual((await c.figures()).models.length, 0);
  await c.figures(); assert.strictEqual(asked, 1, 'not asked again at once');
  up = true; c.now += 36e5; await c.figures(); assert.strictEqual((await c.figures()).models.length, 1); assert.strictEqual(asked, 2);
  // the question itself: only the name, and what each answer means
  const real = globalThis.fetch, seen = []; let status = 200;
  globalThis.fetch = async (url, o) => { seen.push([url, o]); return new Response(JSON.stringify({ id: 'unsloth/Other-8B-GGUF' }), { status }); };
  try {
    const h = await start({ CHECK_REPO: undefined }), other = { model: { repo: 'unsloth/other-8b-gguf', quant: 'Q8_0', format: 'gguf' } };
    status = 503; await h.send(1, 'bench', bench(other)); assert.strictEqual((await h.figures()).models.length, 0);
    status = 200; h.now += 36e5; await h.figures(); assert.deepStrictEqual((await h.figures()).models[0].repos, ['unsloth/Other-8B-GGUF'], 'in its own spelling');
    assert.strictEqual(seen[0][0], 'https://huggingface.co/api/models/unsloth/other-8b-gguf'); assert.deepStrictEqual(Object.keys(seen[0][1]).sort(), ['headers', 'signal']); assert.ok(!JSON.stringify(seen[0][1].headers).includes(setup(1).install));
    status = 401; await h.send(1, 'bench', bench()); assert.strictEqual((await h.figures()).models.length, 1); assert.strictEqual(h.db.prepare(`SELECT state FROM repos WHERE repo = ?`).get(REPO.toLowerCase()).state, 'no');
  } finally { globalThis.fetch = real; }
});

test('a few names are asked about at a time, the rest on later requests', async () => {
  let asked = 0; const c = await start({ CHECK_REPO: async () => { asked++; return { state: 'yes' }; } });
  await c.send(1, 'bench', ...Array.from({ length: 12 }, (_, i) => bench({ model: { repo: `unsloth/Many-${i}B-GGUF`, quant: 'Q8_0', format: 'gguf' } })));
  assert.strictEqual(asked, 5); await c.figures(); await c.figures(); assert.strictEqual(asked, 12); assert.strictEqual((await c.figures()).models.length, 12);
});

test('rows older than 24 months become totals over at least three setups, and go', async () => {
  const c = await start(), lone = { gpu: { name: 'RTX 3090', mem: '24GB' } };
  for (const n of [1, 2, 3, 4]) { await c.send(n, 'compat', n === 4 ? failed() : compat()); await c.send(n, 'bench', bench({ write: 100 })); }
  await c.send(1, 'compat', compat(lone)); await c.send(1, 'bench', bench({ write: 30, ...lone }));
  await c.figures(); assert.strictEqual(c.count('totals'), 0);
  // setup 4 is still there two years later, so it is counted by its new rows only
  c.now = Date.parse('2028-12-10T12:00:00Z'); c.restart(); await c.send(4, 'compat', compat({ week: '2028-W49' })); assert.strictEqual(c.count('compat'), 6, 'not yet 24 months');
  c.now = Date.parse('2028-12-30T12:00:00Z'); c.restart(); await c.figures();
  assert.deepStrictEqual([c.count('compat'), c.count('bench'), c.count('installs')], [1, 0, 1]);
  assert.ok(!Object.keys(c.db.prepare('SELECT * FROM totals').get()).includes('install'));
  const d = await c.figures(), [cell] = cellsOf(d); assert.strictEqual(cellsOf(d).length, 1, 'one setup alone leaves nothing');
  assert.deepStrictEqual([cell.compat.setups, cell.compat.works, cell.compat.fails], [4, 4, 0]); assert.strictEqual(cell.speed.setups, 4); assert.ok(Math.abs(cell.speed.write.mid - 100) < 3); assert.deepStrictEqual(d.models[0].repos, [REPO]);
  // once a day only, and nothing is added twice
  c.restart(); await c.figures(); assert.strictEqual(cellsOf(await c.figures())[0].compat.setups, 4);
});

test('a delete while old rows are being folded wins', async () => {
  const c = await start(); for (const n of [1, 2, 3]) await c.send(n, 'compat', compat());
  c.now = Date.parse('2028-12-30T12:00:00Z'); c.restart();
  // someone deletes at the last moment: after the sums were made, before they are written
  const prepare = c.env.DB.prepare; let hit = false;
  c.env.DB.prepare = sql => { if (!hit && sql.includes(`INSERT OR IGNORE INTO meta (k, v) VALUES ('forgets'`)) { hit = true; c.db.exec(`DELETE FROM compat WHERE install = '${setup(1).install}'; INSERT INTO meta VALUES ('forgets', '1') ON CONFLICT DO UPDATE SET v = v + 1`); } return prepare(sql); };
  const err = console.error; console.error = () => {}; try { await c.figures(); } finally { console.error = err; }
  assert.ok(hit); assert.deepStrictEqual([c.count('totals'), c.count('compat')], [0, 2], 'the sums made with the deleted rows were thrown away');
  c.env.DB.prepare = prepare; c.restart(); await c.figures(); assert.deepStrictEqual([c.count('totals'), c.count('compat')], [0, 0], 'tried again: two setups leave nothing');
});

test('limits hold for requests at the same moment', async () => {
  const c = await start(), post = (n, rows, ip) => c.post('/v1/compat', { ...setup(n), rows }, { 'cf-connecting-ip': ip }), fifty = () => Array.from({ length: 50 }, () => compat());
  const same = await Promise.all(Array.from({ length: 10 }, () => post(1, fifty(), '203.0.113.1')));
  assert.strictEqual(same.filter(r => r.status === 200).length, 8); assert.strictEqual(same.filter(r => r.status === 429).length, 2); assert.strictEqual(c.count('compat'), 400);
  const many = await Promise.all(Array.from({ length: 25 }, (_, i) => post(100 + i, [compat()], '2001:db8:1:2::' + (i + 1).toString(16))));
  assert.strictEqual(many.filter(r => r.status === 200).length, 20, 'new setups of one network, however many addresses it has');
  // two people cannot both become the owner of one install id
  const race = await Promise.all(['a', 'b'].map(x => c.post('/v1/compat', { install: 'f'.repeat(32), secret: x.repeat(64), rows: [compat()] }, { 'cf-connecting-ip': '203.0.113.9' })));
  assert.deepStrictEqual(race.map(r => r.status).sort(), [200, 403]);
  // a new day: room again, and yesterday's address hashes and salt are gone
  c.now += DAY; assert.strictEqual((await post(1, [compat({ week: '2026-W52' })], '203.0.113.1')).status, 200);
  assert.strictEqual(c.count('gate'), 1); assert.strictEqual(c.count(`meta WHERE k LIKE 'salt:%'`), 1);
  assert.ok(!JSON.stringify(['gate', 'installs', 'meta'].map(t => c.db.prepare(`SELECT * FROM ${t}`).all())).includes('203.0.113'), 'no address is stored');
});

test('a setup at its limit does not use up its network\'s', async () => {
  const c = await start(), ip = { 'cf-connecting-ip': '203.0.113.1' }, rows = () => Array.from({ length: 50 }, () => compat());
  for (let i = 0; i < 8 + 40; i++) await c.post('/v1/compat', { ...setup(1), rows: rows() }, ip);
  assert.strictEqual((await c.post('/v1/compat', { ...setup(2), rows: rows() }, ip)).status, 200);
});

test('bad requests are refused before anything is stored', async () => {
  const c = await start(), send = (b, h) => c.post('/v1/compat', b, h);
  assert.strictEqual((await send('{')).status, 400); assert.strictEqual((await send('null')).status, 400); assert.strictEqual((await send({ rows: [compat()] })).status, 400);
  assert.strictEqual((await send({ ...setup(1), install: [setup(1).install], rows: [compat()] })).status, 400); assert.strictEqual((await send({ ...setup(1), rows: [] })).status, 400); assert.strictEqual((await send({ ...setup(1), rows: Array(51).fill(compat()) })).status, 400);
  assert.strictEqual((await send({ ...setup(1), rows: [compat()] }, { 'content-type': 'text/plain' })).status, 415, 'a page on another site could send this without asking');
  assert.strictEqual((await c.post('/v1/reports', { ...setup(1), reports: [] })).status, 404);
  assert.strictEqual(c.count('installs'), 0);
  // a body without a length, larger than the limit: given up on, not read to the end
  let sent = 0; const endless = new ReadableStream({ pull(x) { sent += 65536; if (sent > 64e6) x.close(); else x.enqueue(new Uint8Array(65536).fill(32)); } });
  const r = await c.fetch('/v1/bench', { method: 'POST', headers: { 'content-type': 'application/json' }, body: endless, duplex: 'half' });
  assert.strictEqual(r.status, 413); assert.ok(sent < 1e6, `${sent} bytes were read`);
  const mixed = await c.send(1, 'compat', compat(), compat({ week: '2020-W01' }), compat({ week: '2031-W01' }), { ...compat(), extra: 1 });
  assert.strictEqual(mixed.accepted, 1); assert.strictEqual(mixed.refused.length, 3);
});

test('figures are kept for five minutes, and made again after a delete', async () => {
  const c = await start({ FRESH_SECONDS: undefined }); await c.send(1, 'bench', bench()); await c.figures(); await c.send(2, 'bench', bench());
  assert.strictEqual(cellsOf(await c.figures())[0].speed.setups, 1); c.now += 300e3; assert.strictEqual(cellsOf(await c.figures())[0].speed.setups, 2);
  await c.forget(2); assert.strictEqual(cellsOf(await c.figures())[0].speed.setups, 1);
  assert.match(fs.readFileSync(path.join(__dirname, '../../community/src/privacy.html'), 'utf8'), /up to 5 minutes/);
  // made once for every Worker, and not again while nothing has changed
  const prepare = c.env.DB.prepare; let made = 0; c.env.DB.prepare = sql => { if (/ORDER BY t.week DESC LIMIT/.test(sql)) made++; return prepare(sql); };
  c.restart(); await c.figures(); c.now += 900e3; c.restart(); assert.strictEqual(cellsOf(await c.figures())[0].speed.setups, 1); assert.strictEqual(made, 0);
  await c.send(3, 'compat', compat()); c.restart(); await c.figures(); assert.strictEqual(made, 1, 'the last ones are old, and something changed');
  await c.send(4, 'compat', compat()); c.restart(); await c.figures(); assert.strictEqual(made, 1, 'changed again, but these are younger than 5 minutes'); c.now += 300e3; await c.figures(); assert.strictEqual(made, 2);
});

test('the pages run only their own script, and never turn text into markup', async () => {
  const c = await start(), { createHash } = require('crypto');
  for (const at of ['/', '/privacy']) {
    const r = await c.fetch(at), html = await r.text(), csp = r.headers.get('content-security-policy');
    assert.strictEqual(r.status, 200); assert.ok(!csp.includes('unsafe'), csp); assert.ok(!/\son\w+=|\sstyle=|javascript:/i.test(html));
    for (const [, tag, body] of html.matchAll(/<(script|style)>([\s\S]*?)<\/\1>/g)) assert.ok(csp.includes(`${tag}-src 'sha256-${createHash('sha256').update(body).digest('base64')}'`), `${at} ${tag}`);
    assert.ok(!/<(script|link|img)[^>]+(src|href)="?(https?:)?\/\//i.test(html), 'nothing is loaded from elsewhere');
  }
  // the page's own code, over a stand-in for the browser that keeps text and attributes apart
  const html = await (await c.fetch('/')).text(), script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\b|new Function/.test(script));
  class Node { constructor(tag) { this.tag = tag; this.attrs = {}; this.kids = []; } append(...k) { this.kids.push(...k); } replaceChildren(...k) { this.kids = k; } setAttribute(k, v) { this.attrs[k] = v; } addEventListener() {} focus() {} }
  const main = new Node('main'), evil = '<img src=x onerror=alert(1)>"\'';
  await c.send(1, 'bench', bench()); const d = await c.figures(); d.models[0].name = evil; d.models[0].quant = evil; d.models[0].repos = [`javascript:alert(1)/${evil}`]; Object.assign(d.models[0].cells[0], { gpu: evil, engineName: evil }); d.engines[0].name = evil; d.cards[0].gpu = evil;
  for (const hash of ['', `#m=${encodeURIComponent(d.models[0].key)}`]) {
    const vm = require('vm'), box = { Node, document: { createElement: t => new Node(t), getElementById: () => main }, location: { hash, pathname: '/' }, history: { replaceState() {} }, URLSearchParams, addEventListener() {}, scrollTo() {}, fetch: async () => ({ ok: true, json: async () => d }) };
    vm.runInNewContext(script, box); await new Promise(r => setTimeout(r, 20));
    const all = []; (function walk(n) { all.push(n); for (const k of n.kids) if (k instanceof Node) walk(k); })(main);
    const texts = all.flatMap(n => n.kids.filter(k => typeof k === 'string')); assert.ok(texts.some(t => t.includes(evil)), 'shown as text');
    for (const n of all) { assert.match(n.tag, /^[a-z0-9]+$/); for (const [k, v] of Object.entries(n.attrs)) { assert.match(k, /^(href|class|tabindex|role|aria-label|scope|type|value|autocomplete|selected|rel)$/); if (k === 'href') assert.match(v, /^(#|https:\/\/huggingface\.co\/)/); } }
  }
});

test('the generated modules are up to date (node community/build.mjs)', async () => {
  const { outputs } = await import('../../community/build.mjs');
  for (const [file, text] of Object.entries(outputs())) assert.ok(fs.readFileSync(path.join(__dirname, '../../community', file), 'utf8').replace(/\r\n/g, '\n') === text, `${file} is out of date: run node community/build.mjs`);
});

test('the invented results fill a collector on this computer, and go nowhere else', async () => {
  const { serve } = await import('../../community/test/local.mjs'), { seed } = await import('../../community/seed.mjs');
  for (const a of ['https://127.0.0.1', 'http://example.com', 'http://localhost:1', 'http://127.0.0.1.example.com', 'http://127.0.0.1@example.com']) await assert.rejects(seed(a), /only be sent/);
  const s = await serve({ env: { FRESH_SECONDS: 0 } });
  try {
    const sent = await seed(s.url); assert.strictEqual(sent.setups, 60); assert.ok(sent.bench >= 60);
    const d = await (await fetch(`${s.url}/api/results`)).json(), cells = cellsOf(d);
    assert.strictEqual(d.models.length, 12); assert.strictEqual(d.engines.length, 8); assert.strictEqual(d.cards.length, 10); assert.ok(d.waiting > 0);
    assert.ok(cells.some(x => x.speed && x.speed.early) && cells.some(x => x.speed && !x.speed.early) && cells.some(x => x.compat && x.compat.reasons.length));
  } finally { await s.close(); }
});
