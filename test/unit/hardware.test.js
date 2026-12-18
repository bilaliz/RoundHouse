'use strict';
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
