'use strict';
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const { windowsList, linuxCard } = require('../../lib/hardware')._test;

test('Windows: the registry gives the real memory, past the 4 GB cap', () => {
  const cards = windowsList({
    vc: [{ Name: 'NVIDIA GeForce RTX 5090 Laptop GPU', AdapterCompatibility: 'NVIDIA', AdapterRAM: 4293918720, DriverVersion: '32.0.16.1748' },
      { Name: 'AMD Radeon(TM) 8060S Graphics', AdapterCompatibility: 'Advanced Micro Devices, Inc.', AdapterRAM: 4293918720, DriverVersion: '32.0.21' },
      { Name: 'Microsoft Basic Display Adapter', AdapterCompatibility: 'Microsoft', AdapterRAM: 0 }],
    reg: [{ desc: 'NVIDIA GeForce RTX 5090 Laptop GPU', mem: 25651314688, ver: '32.0.16.1748' }, { desc: 'AMD Radeon(TM) 8060S Graphics', mem: 103079215104 }],
  });
  assert.strictEqual(cards.length, 2);
  assert.strictEqual(cards[0].vramMb, 24463); assert.strictEqual(cards[0].driver, '32.0.16.1748'); assert.ok(!cards[0].unified);
  assert.strictEqual(cards[1].vramMb, 98304); assert.strictEqual(cards[1].unified, true);
});

test('Windows: without the registry figure, the capped one is marked as such', () => {
  const [c] = windowsList({ vc: { Name: 'AMD Radeon RX 7900 XTX', AdapterCompatibility: 'AMD', AdapterRAM: 4293918720 }, reg: [] });
  assert.strictEqual(c.capped, true); assert.strictEqual(c.vramMb, 4095);
});

test('Linux: a built-in AMD card counts its shared memory (GTT) as well as the carve-out', () => {
  const halo = linuxCard('amd', 512, 98304, '6.12');
  assert.strictEqual(halo.vramMb, 98816); assert.strictEqual(halo.carveOutMb, 512); assert.strictEqual(halo.unified, true); assert.match(halo.setupNote, /512 MB/);
  const discrete = linuxCard('amd', 24560, 64000, null);
  assert.strictEqual(discrete.vramMb, 24560); assert.ok(!discrete.unified);
});

test('the real cores of the processor, and its fast ones where they are mixed; what is unknown stays out', () => {
  const { windowsCores, linuxCores, macCores } = require('../../lib/hardware')._test; const fs = require('fs'), path = require('path'), os = require('os');
  assert.deepStrictEqual(windowsCores(`${'1\r\n'.repeat(8)}${'0\r\n'.repeat(16)}`), { physical: 24, fast: 8 }); assert.deepStrictEqual(windowsCores('0\n'.repeat(12)), { physical: 12 });
  assert.deepStrictEqual(windowsCores('2\n2\n1\n0\n'), { physical: 4, fast: 2 }); for (const x of [null, '', 'usage: sbproc']) assert.deepStrictEqual(windowsCores(x), {});
  assert.deepStrictEqual(macCores('12\n', '8\n'), { physical: 12, fast: 8 }); assert.deepStrictEqual(macCores('8\n', null), { physical: 8 }); assert.deepStrictEqual(macCores(null, null), {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-cores-')); const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), `${t}\n`); };
  try {
    assert.deepStrictEqual(linuxCores(path.join(dir, 'none')), {});
    ['0-1', '0-1', '2-3', '2-3', '4', '5'].forEach((s, i) => put(`system/cpu/cpu${i}/topology/${i < 4 ? 'core_cpus_list' : 'thread_siblings_list'}`, s));
    assert.deepStrictEqual(linuxCores(dir), { physical: 4 });
    put('cpu_core/cpus', '0-3'); put('cpu_atom/cpus', '4-5'); assert.deepStrictEqual(linuxCores(dir), { physical: 4, fast: 2 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('this computer says its real cores once, and never more than its threads', async () => {
  const H = require('../../lib/hardware'); const hw = await H.get(); const { cores } = hw.cpu;
  // a computer busy with the other tests may be too slow to say it the first time: it is asked again, as the app does
  let c = hw.cpu; for (let i = 0; i < 4 && !c.physical && !hw.pretend; i++) c = await H.cores();
  const { physical, fast } = c;
  if (physical !== undefined) assert.ok(Number.isInteger(physical) && physical >= 1 && physical <= cores, JSON.stringify(hw.cpu));
  if (fast !== undefined) assert.ok(fast >= 1 && fast < physical);
  if (process.platform === 'win32' && !process.env.ROUNDHOUSE_HARDWARE) assert.ok(physical, 'Windows says it through the helper');
});

test('a computer too busy to say its cores is asked again, and one that has said them is not', async t => {
  const platform = require('../../lib/platform'); if (platform.OS !== 'windows') return t.skip('Windows says it through the helper');
  const at = require.resolve('../../lib/hardware'); const keep = require.cache[at], real = platform.coreList; let n = 0;
  delete require.cache[at]; platform.coreList = async () => (++n === 1 ? null : '1 1 0 0');
  try { const H = require('../../lib/hardware'); assert.deepStrictEqual(await H.cores(), {}); assert.deepStrictEqual(await H.cores(), { physical: 4, fast: 2 }); await H.cores(); assert.strictEqual(n, 2); }
  finally { platform.coreList = real; if (keep) require.cache[at] = keep; else delete require.cache[at]; }
});
