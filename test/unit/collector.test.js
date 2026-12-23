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
  const { collector } = await import('../../community/test/local.mjs'), { givePass } = await import('../../community/src/pass.js');
  const c = collector({ env: { NOW: () => c.now, FRESH_SECONDS: 0, ...env } }); c.now = NOW;
  c.send = (n, kind, ...rows) => c.post(`/v1/${kind}`, { ...setup(n), rows }, { 'cf-connecting-ip': `198.51.100.${n % 250}` });
  c.forget = (n, ids) => c.post('/v1/forget', { ...setup(n), ...(ids ? { ids } : {}) });
  // as someone who shares sees it: with a pass that is good now
  c.bearer = async () => { await c.get('/api/none'); return { authorization: `Bearer ${(await givePass(c.env)).pass}` }; };
  c.full = async at => c.get(at, await c.bearer());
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
  for (const [k, hi] of [['loadMs', 36e5], ['peakMb', 4e6], ['watts', 20000]]) { good(checkBench, { ...b, [k]: 1 }); good(checkBench, { ...b, [k]: hi }); good(checkBench, { ...b, [k]: undefined }); for (const v of [0, hi * 1.01, '1']) bad(checkBench, { ...b, [k]: v }, `${k} ${v}`); }
  for (const t of [{ name: 'other' }, { reads: 2 }, { writes: 101 }, { reads: 3.5 }, { extra: 1 }, { reads: null }]) bad(checkBench, { ...b, test: { ...b.test, ...t } }, JSON.stringify(t));
  for (const s of [{ power: 80 }, { context: 9000 }, { context: '8192' }, { layers: 'every' }, 'all', [1]]) bad(checkBench, { ...b, settings: s }, JSON.stringify(s));
  good(checkBench, { ...b, settings: {} }); good(checkBench, { ...b, settings: { batch: 512 } }); bad(checkBench, { ...b, outcome: 'works' });
  good(checkBench, { ...b, engine: { id: 'llama-cpp', version: null }, gpu: { name: null, mem: null }, os: null, onGpu: null });
});

test('the settings and measures are exactly the ones the app sends', async () => {
  const { SETTINGS, MEASURES, checkBench } = await import('../../community/src/rules.js');
  const sorted = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, [...v].sort()]).sort());
  assert.deepStrictEqual(sorted(Object.fromEntries(SETTINGS.map(s => [s.id, s.words]))), sorted(fixtures.settingsAllowed));
  assert.deepStrictEqual(checkBench(fixtures.bench).settings, fixtures.bench.settings);
  for (const m of MEASURES) assert.strictEqual(checkBench(fixtures.bench).measures[m.id], fixtures.bench[m.id]);
  // the page has a name for each of them
  const html = fs.readFileSync(path.join(__dirname, '../../community/src/site.html'), 'utf8'); for (const x of [...SETTINGS, ...MEASURES]) assert.match(html, new RegExp(`\\b${x.id}: \\{ (g: '[^']+', )?l: '`), x.id);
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
  class Node {
    constructor(tag) { this.tag = tag; this.attrs = {}; this.kids = []; this.style = {}; this.on = {}; this.classList = { add() {}, remove() {} }; this.clientWidth = 800; }
    append(...k) { this.kids.push(...k); } replaceChildren(...k) { this.kids = k; } setAttribute(k, v) { this.attrs[k] = v; } addEventListener(k, f) { this.on[k] = f; } focus() {} matches() { return true; }
    set textContent(v) { this.kids = [v]; } get textContent() { return this.kids.join(''); } getBoundingClientRect() { return { left: 0, right: 9, top: 0, bottom: 9, width: 9, height: 9 }; }
  }
  const evil = '<img src=x onerror=alert(1)>"\'', put = s => s.replaceAll('llama.cpp', JSON.stringify(evil).slice(1, -1)).replaceAll('Example-8B', JSON.stringify(evil).slice(1, -1)).replaceAll('RTX 4090', JSON.stringify(evil).slice(1, -1));
  for (const n of [1, 2, 3]) { await c.send(n, 'bench', bench(), bench({ write: 44, total: 44, settings: { context: 32768 } })); await c.send(n, 'compat', compat(), failed()); }
  const vm = require('vm'), { authorization } = await c.bearer(), good = authorization.slice(7), old = `2026-12-20.${good.slice(11)}`;
  // with a pass in the address, with one kept in the browser, without one, and with one that has run out
  for (const [pass, how] of [[good, 'address'], [good, 'kept'], [null], [old, 'address'], [old, 'kept'], [good, 'nowhere to keep it']]) for (const hash of ['', '#d=1&t=matrix,rank,scatter,change,effect,cards,works&m=perWatt', '#context=32768&f=llama-cpp&x=context', '#model=gone&e=nobody&sx=nothing']) {
    const ids = new Map(), root = new Node('body'), at = id => ids.get(id) || (n => { ids.set(id, n); root.kids.push(n); return n; })(new Node('div')), kept = new Map(how === 'kept' ? [['roundhouse-pass', pass]] : []), sent = [], location = { hash: pass && how !== 'kept' ? `#${[hash.slice(1), `pass=${pass}`].filter(Boolean).join('&')}` : hash, pathname: '/', search: '', href: 'x' }, open = pass !== good;
    const box = { document: { createElement: x => new Node(x), createElementNS: (_, x) => new Node(x), getElementById: at, activeElement: null }, location, history: { replaceState(a, b, to) { location.hash = to.startsWith('#') ? to : ''; } }, ...(how === 'nowhere to keep it' ? {} : { localStorage: { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: k => kept.delete(k) } }), URLSearchParams, addEventListener() {}, setTimeout, clearTimeout, innerWidth: 1200, innerHeight: 900, navigator: {}, fetch: async (u, o) => { sent.push(u); const r = await c.fetch(u, o), s = put(await r.text()); return { ok: r.ok, json: async () => JSON.parse(s) }; } };
    vm.runInNewContext(script, box); assert.ok(!location.hash.includes('pass'), 'out of the address at once'); await new Promise(r => setTimeout(r, 60));
    const all = []; (function walk(n) { all.push(n); for (const k of n.kids) if (k instanceof Node) walk(k); })(root);
    for (const n of all) if (n.on.pointerenter) { n.on.pointerenter({ type: 'pointerenter', currentTarget: n, clientX: 1, clientY: 1 }); for (const k of at('tip').kids) if (k instanceof Node) all.push(k, ...k.kids.filter(x => x instanceof Node)); }
    const texts = all.flatMap(n => n.kids.filter(k => !(k instanceof Node))); assert.ok(texts.every(x => typeof x === 'string'), 'only text and elements are added'); assert.ok(texts.filter(x => x.includes(evil)).length > 8, 'shown as text');
    assert.ok(!texts.some(x => /undefined|NaN|Infinity|\[object/.test(x)), texts.find(x => /undefined|NaN|Infinity|\[object/.test(x)));
    assert.strictEqual(all.filter(n => n.tag === 'h2').length, open ? 5 : 7, `seven charts, or four and what opens the rest: ${hash} ${all.filter(n => n.tag === 'h2').map(n => n.kids[0])}`); assert.strictEqual(all.filter(n => n.tag === 'table').length, hash.includes('t=matrix') ? (open ? 4 : 7) : 1);
    const says = x => texts.some(y => y.includes(x)); assert.ok(!location.hash.includes('pass') && !sent.some(u => u.includes(good.slice(11))), 'never in an address');
    assert.strictEqual(says('for people who share'), open); assert.strictEqual(says('over all settings together'), open); assert.strictEqual(all.some(n => n.attrs.id === 'more'), !open);
    assert.strictEqual(says('access to the detailed results ran out'), pass === old); assert.strictEqual(says('This link holds detailed settings'), !pass && /m=perWatt|context=32768/.test(hash)); assert.strictEqual(kept.get('roundhouse-pass'), open || how === 'nowhere to keep it' ? undefined : good);
    for (const n of all) { assert.match(n.tag, /^[a-z0-9]+$/); for (const [k, v] of Object.entries(n.attrs)) { assert.match(k, /^[a-z][a-z0-9-]*$/i); assert.doesNotMatch(k, /^(on|style|src|srcdoc|formaction|action|xlink)/i); assert.doesNotMatch(String(v), /undefined|NaN|Infinity/, k); if (k === 'href') assert.match(v, /^\/privacy$/); } }
  }
});

// ---------- the charts: one set of settings ----------
const place = { model: { repo: REPO, quant: 'Q4_K_M', format: 'gguf' } }, vllm = { engine: { id: 'vllm', version: '0.19.1' } };
const speed = (write, settings = {}, o = {}) => bench({ write, total: undefined, settings: { ...fixtures.bench.settings, ...settings }, ...o });
const wrote = v => Object.fromEntries(v.rank.map(r => [r.e, r.v.write && r.v.write.mid]));

test('a view holds only the rows with its settings, and one that does not state a setting until someone asks for another value', async () => {
  const c = await start();
  for (const n of [1, 2, 3]) await c.send(n, 'bench', speed(100), speed(80, { context: 32768 }), speed(60, { flash: 'off' }), bench({ ...vllm, write: 150, total: undefined, settings: { context: 8192, parallel: 1 } }));
  await c.send(4, 'bench', bench({ write: 90, settings: undefined }));
  const s = await c.full('/api/settings'); assert.strictEqual(s.start.context, 8192); assert.strictEqual(s.start.flash, 'on'); assert.strictEqual(s.unstated.flash, 0.25);
  assert.ok(s.options.flash.every(x => x.v != null) && Math.abs(s.options.flash.reduce((t, x) => t + x.share, 0) - 1) < 1e-9, 'not known is no value, and has no share among the values');
  let v = await c.full('/api/view'); assert.deepStrictEqual(wrote(v), { 'llama-cpp': 100, vllm: 150 });
  const own = v.rank.find(r => r.e === 'llama-cpp'), other = v.rank.find(r => r.e === 'vllm'); assert.strictEqual(own.setups, 4); assert.ok(own.unsaid.includes('context')); assert.ok(other.unsaid.includes('flash') && !other.unsaid.includes('context'));
  v = await c.full('/api/view?flash=off'); assert.deepStrictEqual(wrote(v), { 'llama-cpp': 60 }, 'now only rows that say so');
  assert.ok(v.matrix.cells.vllm['example-8b'].near, 'and the page can say where the others are');
  v = await c.full('/api/view?context=32768&m=firstMs&f=llama-cpp&x=context&e=llama-cpp'); assert.deepStrictEqual(wrote(v), { 'llama-cpp': 80 }); assert.deepStrictEqual(v.change.values, [8192, 32768]); assert.strictEqual(v.change.lines[0].length, 2);
  v = await c.full('/api/view?f=llama-cpp'); assert.deepStrictEqual(v.effect.list.map(x => [x.k, x.v, x.mid]).sort(), [['context', 32768, 80], ['flash', 'off', 60]]);
  assert.strictEqual((await c.full('/api/view?min=10')).rank.length, 0);
  // made-up values change nothing and make nothing
  const kept = c.count('kept'); v = await c.full('/api/view?model=evil&card=evil%7C1GB&context=1&e=evil&f=evil&x=evil&m=evil'); assert.deepStrictEqual(v.ignored, ['model', 'card', 'context']); assert.deepStrictEqual(wrote(v), { 'llama-cpp': 100, vllm: 150 }); assert.strictEqual(c.count('kept'), kept); assert.ok(!JSON.stringify(v).includes('evil'));
});

test('a view without results names the closest one, which has some', async () => {
  const c = await start(), other = { gpu: { name: 'RTX 3090', mem: '24GB' } };
  await c.send(1, 'bench', speed(100), speed(90, { cache: '8', batch: 512 }), speed(70, {}, other), speed(50, { context: 32768 }, { model: { repo: 'unsloth/Second-3B-GGUF', quant: 'Q8_0', format: 'gguf' } }));
  const o = await c.full('/api/settings');
  for (const q of ['cache=4', 'cache=8&context=32768', 'card=RTX+3090%7C24GB&batch=512', 'model=second-3b&card=RTX+3090%7C24GB', 'bits=8&cache=8', 'min=3']) {
    const v = await c.full(`/api/view?${q}`); if (v.rank.length) continue; assert.ok(v.closest, q);
    const all = { ...v.want, ...v.closest }, p = new URLSearchParams(Object.entries(all).filter(([k, x]) => x !== o.start[k]).map(([k, x]) => [k, x ?? 'unstated']));
    assert.ok((await c.full(`/api/view?${p}`)).rank.length, `${q}: ${JSON.stringify(v.closest)}`);
  }
  assert.deepStrictEqual((await c.full('/api/view?min=3')).closest, { min: 1 });
});

test('worked out from what is sent: time for a full answer and tokens for each watt', async () => {
  const c = await start(); await c.send(1, 'bench', bench({ write: 64, firstMs: 500, watts: 128, total: undefined, settings: { parallel: 1 } })); await c.send(2, 'bench', bench({ ...vllm, write: 10, watts: 100, total: undefined, settings: { parallel: 4 } }));
  const by = Object.fromEntries((await Promise.all(['?parallel=1', '?parallel=4'].map(q => c.full(`/api/view${q}`)))).flatMap(v => v.rank).map(r => [r.e, r.v]));
  assert.deepStrictEqual([by['llama-cpp'].answerMs.mid, by['llama-cpp'].total.mid, by['llama-cpp'].perWatt.mid], [2500, 64, 0.5]);
  assert.deepStrictEqual([by.vllm.total, by.vllm.perWatt], [null, null], 'several requests at once: only the row can say what they made together');
});

test('a card that is not known is neither no card nor an unlisted one, and is compared with nothing', async () => {
  const c = await start(), none = { gpu: { name: null, mem: null } };
  await c.send(1, 'bench', speed(100), speed(500, {}, { ...none, onGpu: null }), speed(5, {}, { ...none, onGpu: false }), speed(300, {}, { gpu: { name: 'Secret Device 9', mem: '24GB' } }));
  await c.send(2, 'bench', speed(900, {}, { ...none, ...vllm, onGpu: null })); await c.send(3, 'bench', speed(900, {}, { ...none, onGpu: null })); await c.send(4, 'bench', speed(100));
  const d = await c.figures(); assert.deepStrictEqual(d.cards.map(x => x.gpu).sort(), ['Card not known', 'No graphics card', 'RTX 4090', 'unlisted GPU']);
  assert.strictEqual(d.models[0].best.gpu, 'RTX 4090'); assert.ok(d.engines.every(e => e.index === null)); assert.ok(!d.models[0].cards.some(x => x.gpu === 'Card not known'));
  const o = await c.full('/api/settings'); assert.strictEqual(o.start.card, 'RTX 4090|24GB', 'not the start, though most used'); assert.ok(o.options.card.some(x => x.v === 'Card not known|'));
  const v = await c.full('/api/view?f=llama-cpp'); assert.deepStrictEqual(v.cards.map(x => x.card).sort(), ['No graphics card|', 'RTX 4090|24GB']);
  assert.strictEqual((await c.full('/api/view?card=Card+not+known%7C')).rank.length, 2, 'still there for who asks');
});

test('every row sent is accepted or refused by name, one we already had is accepted', async () => {
  const c = await start(), a = compat(), b = bench(), wrong = { ...compat(), extra: 1 };
  for (let i = 0; i < 2; i++) { const r = await c.send(1, 'compat', a, a, wrong, compat({ week: '2020-W01' })); assert.deepStrictEqual([r.accepted, r.refused.length, r.refused[0].id], [2, 2, wrong.id]); assert.strictEqual((await c.send(1, 'bench', b, b)).accepted, 2); }
  assert.deepStrictEqual([c.count('compat'), c.count('bench')], [1, 1]);
});

test('slices: only figures leave the Worker, they are made again after a new speed or a delete, and not after a run', async () => {
  const c = await start(); await c.send(1, 'bench', speed(100)); await c.send(2, 'bench', speed(60));
  let v = await c.full('/api/view'); assert.strictEqual(wrote(v)['llama-cpp'], 80);
  for (const at of ['/api/view', '/api/settings']) { const text = JSON.stringify(await c.full(at)); assert.ok(!text.includes(setup(1).install) && !/"lines":\[\[\d|"cols"|"install"/.test(text), at); }
  assert.ok(!JSON.stringify(c.db.prepare('SELECT body FROM kept').all()).includes(setup(1).install), 'nor is a setup named in what is kept');
  const prepare = c.env.DB.prepare; let made = 0; c.env.DB.prepare = sql => { if (/t\.gpu = \? AND t\.mem = \? ORDER/.test(sql)) made++; return prepare(sql); };
  c.restart(); await c.send(3, 'compat', compat()); await c.full('/api/view'); assert.strictEqual(made, 0, 'a run changes no speed');
  await c.send(3, 'bench', speed(200)); v = await c.full('/api/view'); assert.strictEqual(made, 1); assert.strictEqual(v.rank[0].setups, 3);
  await c.forget(3); assert.strictEqual(wrote(await c.full('/api/view'))['llama-cpp'], 80);
  // two years on, what is left are counts, and they still answer
  await c.send(4, 'bench', speed(100)); await c.send(5, 'bench', speed(100)); c.now = Date.parse('2028-12-30T12:00:00Z'); c.restart(); await c.figures(); assert.strictEqual(c.count('bench'), 0);
  v = await c.full('/api/view'); assert.strictEqual(v.rank[0].setups, 4); assert.ok(Math.abs(v.rank[0].v.write.mid - 100) < 4); assert.ok(v.rank[0].v.answerMs);
});

test('it answers with nothing, with five speeds, and with worked and failed alone', async () => {
  const c = await start(), { rowsOf } = await import('../../community/seed.mjs');
  assert.strictEqual((await c.full('/api/settings')).empty, true); assert.strictEqual((await c.full('/api/view?model=x')).empty, true);
  for (const n of [1, 2, 3]) await c.send(n, 'compat', compat());
  let o = await c.full('/api/settings'), v = await c.full('/api/view'); assert.strictEqual(o.empty, false); assert.strictEqual(o.speeds, 0); assert.strictEqual(o.start.model, 'example-8b'); assert.strictEqual(v.closest, null); assert.strictEqual(v.works[0].works, 3); assert.strictEqual(v.matrix.cells['llama-cpp']['example-8b'].state, 'works');
  // the same when all of it is old and only totals are left, and when nobody's card is known
  c.now = Date.parse('2028-12-30T12:00:00Z'); c.restart(); await c.figures(); assert.strictEqual(c.count('compat'), 0); v = await c.full('/api/view'); assert.strictEqual(v.status, 200); assert.strictEqual(v.works[0].works, 3); assert.strictEqual(v.want.card, 'RTX 4090|24GB');
  const lost = await start(); await lost.send(1, 'bench', bench({ gpu: { name: null, mem: null }, onGpu: null })); v = await lost.full('/api/view'); assert.deepStrictEqual([v.status, v.want.card, v.rank.length], [200, 'Card not known|', 1]);
  const few = await start(); for (const s of rowsOf('few', NOW)) await few.post('/v1/bench', { install: s.install, secret: s.secret, rows: s.bench });
  o = await few.full('/api/settings'); v = await few.full('/api/view'); assert.strictEqual(o.speeds, 5); assert.ok(v.rank.length >= 2, 'it starts where engines can be compared'); assert.ok(v.rank.every(r => r.v.write.early));
});

// ---------- what is open, and what is for people who share ----------
const LOCKED = ['context', 'parallel', 'layers', 'cache', 'draft', 'flash', 'batch', 'cards', 'os', 'place', 'version', 'min'], SHUT = ['total', 'firstMs', 'answerMs', 'peakMb', 'loadMs', 'watts', 'perWatt'];
const keysIn = (x, out = new Set()) => { if (Array.isArray(x)) for (const y of x) keysIn(y, out); else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) { out.add(k); keysIn(y, out); } return out; };

test('without a pass nothing but the open part is in any answer, whatever is asked', async () => {
  const c = await start();
  for (const n of [1, 2, 3]) { await c.send(n, 'bench', speed(100, { layers: 'most' }), speed(80, { context: 32768 }), speed(60, { flash: 'off' }), bench({ ...vllm, write: 150, read: 7000, settings: { context: 8192, parallel: 4 } }), speed(30, {}, { model: { repo: REPO, quant: 'Q8_0', format: 'gguf' } })); await c.send(n, 'compat', compat(), failed()); }
  const s = await c.get('/api/settings'), base = await c.get('/api/view'); assert.strictEqual(s.open, true); assert.strictEqual(base.open, true);
  for (const x of [s.options, s.start, s.most, base.want]) assert.deepStrictEqual(Object.keys(x).sort(), ['bits', 'card', 'model']);
  assert.deepStrictEqual(s.measures, ['write', 'read']); assert.deepStrictEqual(Object.keys(s).sort(), ['empty', 'engines', 'made', 'measures', 'minSetups', 'most', 'open', 'options', 'setups', 'speeds', 'start', 'status']);
  assert.deepStrictEqual(wrote(base), { 'llama-cpp': 80, vllm: 150 }, 'over all settings together');
  const same = v => JSON.stringify({ ...v, measure: 0 }), views = [base];
  for (const q of ['context=32768', 'flash=off', 'min=10', 'parallel=4&layers=most', 'os=linux', 'version=new', 'place=direct', 'x=context', 'm=firstMs', 'm=perWatt', 'open=false', 'context=32768&context=8192&f=llama-cpp&x=flash&m=peakMb']) { const v = await c.get(`/api/view?${q}`); if (!q.includes('f=')) assert.strictEqual(same(v), same(base), q); assert.strictEqual(v.measure, 'write'); views.push(v); }
  views.push(await c.get('/api/view?m=read'), await c.get('/api/view?bits=8'), await c.get('/api/view?model=example-8b&f=vllm')); assert.strictEqual(views.at(-3).measure, 'read');
  for (const d of [s, ...views, await c.figures(), await c.get('/api/model?key=example-8b%7Cq4_k_m')]) { const has = keysIn(d); for (const k of [...SHUT, ...LOCKED.filter(k => k !== 'cards'), 'unstated', 'unsaid', 'axes', 'change', 'effect', 'newest', 'openOrder']) assert.ok(!has.has(k), k); }
  // a view without results points to others only by what is open
  await c.send(4, 'bench', speed(9, { context: 2048 }, { gpu: { name: 'RTX 3090', mem: '24GB' }, model: { repo: REPO, quant: 'Q5_K_M', format: 'gguf' } }));
  const none = await c.get('/api/view?card=RTX+3090%7C24GB&bits=8'); assert.strictEqual(none.rank.length, 0); assert.ok(none.closest && Object.keys(none.closest).every(k => ['model', 'bits', 'card'].includes(k)));
  // with a pass: all of it
  const full = await c.full('/api/view'), lists = await c.full('/api/settings'); assert.strictEqual(full.open, false); assert.strictEqual(lists.open, false); assert.ok(full.axes.length && full.effect && full.rank[0].v.firstMs); assert.ok(lists.options.context.length && lists.unstated);
  for (const d of [full, lists]) assert.ok(!keysIn(d).has('openOrder'));
});

test('another site may read the open answers and no others', async () => {
  const c = await start(); await c.send(1, 'bench', bench()); const origin = async (at, headers, method) => (await c.fetch(at, { headers, method })).headers.get('access-control-allow-origin');
  for (const at of ['/api/settings', '/api/view', '/api/results']) assert.strictEqual(await origin(at), '*');
  for (const at of ['/api/settings', '/api/view']) assert.strictEqual(await origin(at, await c.bearer()), null);
  const ask = await c.fetch('/api/view', { method: 'OPTIONS', headers: { origin: 'https://example.com', 'access-control-request-headers': 'authorization' } }); assert.strictEqual(ask.headers.get('access-control-allow-headers'), null); assert.strictEqual(ask.headers.get('access-control-allow-methods'), 'GET');
});

test('a pass is for setups with rows here, the same for everyone that day, and good for a week', async () => {
  const c = await start(), pass = (n, more) => c.post('/v1/pass', { ...setup(n), ...more }), opens = async p => !(await c.get('/api/settings', { authorization: `Bearer ${p}` })).open;
  let r = await pass(1); assert.strictEqual(r.status, 409); assert.match(r.error, /Nothing from this setup/); assert.deepStrictEqual([c.count('installs'), c.count('gate')], [0, 0], 'asking makes no setup and uses no limit');
  await c.send(1, 'compat', compat()); await c.send(2, 'bench', bench()); await c.send(3, 'bench', { ...bench(), extra: 1 });
  assert.strictEqual((await pass(3)).status, 409, 'known, but nothing of it was taken');
  const before = JSON.stringify(['installs', 'gate'].map(t => c.db.prepare(`SELECT * FROM ${t}`).all())), a = await pass(1), b = await pass(2); assert.strictEqual(a.status, 200); assert.strictEqual(a.pass, b.pass, 'it cannot say who is looking'); assert.deepStrictEqual(Object.keys(a).sort(), ['pass', 'status', 'until']);
  assert.strictEqual(JSON.stringify(['installs', 'gate'].map(t => c.db.prepare(`SELECT * FROM ${t}`).all())), before);
  assert.strictEqual(a.until, '2026-12-30T00:00:00.000Z'); assert.match(a.pass, /^[\w.-]+$/); assert.ok(await opens(a.pass));
  r = await pass(1, { secret: 'b'.repeat(64) }); assert.strictEqual(r.status, 403); assert.strictEqual(r.error, (await c.post('/v1/forget', { ...setup(1), secret: 'b'.repeat(64) })).error);
  // forged and altered ones
  const [day, sign] = a.pass.split('.'), abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  for (const p of ['', 'x', day, `${day}.`, `${day}.${'A'.repeat(43)}`, `2027-12-30.${sign}`, `9999-99-99.${sign}`, `${a.pass}A`, ...[...abc].filter(x => x !== sign.at(-1)).map(x => a.pass.slice(0, -1) + x), `${day}.${sign[0] === 'A' ? 'B' : 'A'}${sign.slice(1)}`]) { const v = await c.get('/api/settings', { authorization: `Bearer ${p}` }); assert.strictEqual(v.status, 200, 'no error'); assert.strictEqual(v.open, true, p); }
  assert.strictEqual((await c.get('/api/settings', { authorization: a.pass })).open, true); assert.strictEqual((await (await start()).get('/api/settings', { authorization: `Bearer ${a.pass}` })).open, true, 'the key of another collection');
  // another day: another pass. The key outlives the daily clean-up
  c.now += DAY; c.restart(); assert.ok(await opens(a.pass)); assert.notStrictEqual((await pass(2)).pass, a.pass);
  c.now = Date.parse(a.until) - 1; c.restart(); assert.ok(await opens(a.pass)); c.now += 1; assert.ok(!await opens(a.pass));
  await c.forget(1); r = await pass(1); assert.strictEqual(r.status, 409); assert.strictEqual((await pass(2)).status, 200); await c.forget(2, [c.db.prepare('SELECT id FROM bench').get().id]); assert.strictEqual((await pass(2)).status, 409, 'its last row is gone');
});

test('one speed beside those of others: nothing is kept, and the own rows are not among them', async () => {
  const c = await start(), beside = (n, row, more) => c.post('/v1/compare', { ...setup(n), row, ...more }), mine = speed(70, { cache: '8' }, { firstMs: 500, watts: 100 });
  assert.strictEqual((await beside(1, mine)).status, 409); assert.strictEqual(c.count('installs'), 0);
  await c.send(1, 'bench', speed(999), speed(998, {}, vllm));
  for (const [n, w] of [[2, 40], [3, 50], [4, 60]]) await c.send(n, 'bench', speed(w), speed(10, { context: 32768 }), speed(w * 3, {}, vllm));
  await c.send(5, 'bench', bench({ write: 80, settings: undefined }), speed(500, {}, { gpu: { name: 'RTX 3090', mem: '24GB' } }), speed(501, {}, { model: { repo: REPO, quant: 'Q8_0', format: 'gguf' } }), speed(502, {}, { model: { repo: 'evilowner/Example-8B-GGUF', quant: 'Q4_K_M', format: 'gguf' } }), speed(503, {}, { engine: { id: 'evil-engine', version: '1.0' } }));
  const tables = ['installs', 'compat', 'bench', 'gate', 'meta', 'repos', 'kept', 'totals'], dump = () => JSON.stringify(tables.map(t => c.db.prepare(`SELECT * FROM ${t}`).all())), before = dump(), log = console.log, logErr = console.error, said = []; console.log = console.error = (...x) => said.push(x);
  let r; try { r = await beside(1, { ...mine, settings: { ...mine.settings, cache: undefined } }); } finally { console.log = log; console.error = logErr; }
  assert.strictEqual(dump(), before, 'nothing stored or counted'); assert.deepStrictEqual(said, []);
  assert.deepStrictEqual([r.status, r.engine, r.model, r.card, r.minSetups], [200, 'llama.cpp', 'Example-8B', 'RTX 4090 24 GB', 3]);
  assert.deepStrictEqual([r.others.same.write.mid, r.others.same.write.setups], [55, 4], 'the row that states nothing stays in'); assert.deepStrictEqual([r.others.all.write.setups, r.others.all.write.mid], [4, 32.5]); assert.ok(r.others.same.write.lo && !r.others.same.write.early);
  assert.deepStrictEqual([r.mine.write, r.mine.answerMs, r.mine.watts], [70, +(500 + 128 / 70 * 1000).toPrecision(6), 100]); assert.deepStrictEqual(Object.keys(r.mine), Object.keys(r.others.same));
  assert.deepStrictEqual(r.engines.map(e => [e.id, e.name, e.mine, e.write.mid, e.write.setups]), [['vllm', 'vLLM', false, 150, 3], ['llama-cpp', 'llama.cpp', true, 32.5, 4]]);
  assert.ok(!/\b99[89]\b/.test(JSON.stringify(r)) && !/evil|install/.test(JSON.stringify(r)), JSON.stringify(r));
  r = await beside(1, mine); assert.deepStrictEqual([r.others.same.write.mid, r.others.same.write.setups, r.others.same.write.early], [80, 1, true], 'the others say another cache');
  r = await beside(1, speed(5, {}, { gpu: { name: 'My Device 1', mem: '24GB' } })); assert.strictEqual(r.status, 200); assert.ok(Object.values(r.others.all).every(x => x === null)); assert.deepStrictEqual(r.engines, []); assert.strictEqual(r.mine.write, 5);
  assert.strictEqual((await beside(1, mine, { secret: 'b'.repeat(64) })).status, 403); for (const bad of [undefined, compat(), { ...mine, extra: 1 }]) assert.strictEqual((await beside(1, bad)).status, 400);
  r = await beside(1, { ...mine, write: '7' }); assert.match(r.error, /measures\.write/);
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
    const sent = await seed(s.url); assert.strictEqual(sent.setups, 60); assert.strictEqual(sent.bench, 80);
    const d = await (await fetch(`${s.url}/api/results`)).json(), cells = cellsOf(d);
    assert.strictEqual(d.models.length, 13); assert.strictEqual(d.engines.length, 8); assert.strictEqual(d.cards.filter(x => x.gpu !== 'Card not known').length, 10); assert.ok(d.waiting > 0);
    assert.ok(cells.some(x => x.speed && x.speed.early) && cells.some(x => x.speed && !x.speed.early) && cells.some(x => x.compat && x.compat.reasons.length));
  } finally { await s.close(); }
});
