'use strict';
// lib/proof.js keeps, per engine, when a model last became ready on each copy of it (its program's path): what lets
// "Old engine versions: keep none" remove a replaced copy only once the new copy itself has run a model.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-proof-'));
process.env.ROUNDHOUSE_DATA = dir;                          // before lib/platform.js is loaded: proof.json goes here
const proof = require('../../lib/proof');

test('a ready start counts for the copy it ran from, and only for that one', () => {
  const a = path.join(dir, 'b1', 'llama-server.exe'), b = path.join(dir, 'b2', 'llama-server.exe');
  assert.strictEqual(proof.copyReady('llama-cpp', b), 0);
  const before = Date.now();
  proof.observe([{ id: 'i1', engine: 'llama-cpp', status: 'starting', engineExe: b }]);
  assert.strictEqual(proof.copyReady('llama-cpp', b), 0, 'starting is not proof');
  proof.observe([{ id: 'i1', engine: 'llama-cpp', status: 'ready', engineExe: b }]);
  assert.ok(proof.copyReady('llama-cpp', b) >= before);
  assert.strictEqual(proof.copyReady('llama-cpp', a), 0);
  assert.strictEqual(proof.copyReady('other', b), 0);
  proof.observe([{ id: 'i2', engine: 'llama-cpp', status: 'ready' }]);      // an instance that does not say its copy
  assert.strictEqual(proof.copyReady('llama-cpp', a), 0);
  assert.strictEqual(proof.of('llama-cpp').ready, 2);
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
