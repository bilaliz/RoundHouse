'use strict';
// The performance recorder (the run history's store) must not take a run that began while it waited for the graphics
// card for one that has ended. nvidia-smi can take seconds on a busy computer; here the wait is held open on purpose,
// so the test decides the order of events and needs no timing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

function stubCtx() {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-perf-'));
  const insts = new Map(); const events = new EventEmitter();
  let release; const held = new Promise(r => { release = r; });
  let calls = 0;
  const ctx = {
    DATA, platform: { WIN: false, procs: null, descendants: () => new Set() },
    lib: () => ({ models: [] }), engines: { load: () => [], glob: () => [] }, manifestOf: () => null,
    runner: { list: () => [...insts.values()].map(i => ({ ...i })), get: id => insts.get(id), events },
    gpus: () => (++calls === 1 ? held : Promise.resolve([])),     // the first sample waits until the test lets it go
    ram: () => ({ totalMb: 1000, freeMb: 500 }),
  };
  return { ctx, insts, events, release, done: () => fs.rmSync(DATA, { recursive: true, force: true }) };
}

test('a run that begins while a sample waits for the graphics card stays open, is counted, and ends as itself', async t => {
  const s = stubCtx(); t.after(s.done);
  const perf = require('../../lib/features/perf.js')(s.ctx);
  await perf.ready();                                 // the first sample is now waiting for the graphics card
  const inst = { id: 'r1', engine: 'e', engineName: 'E', model: 'm', modelName: 'M', status: 'starting', startedAt: Date.now(), exe: 'x', args: [], port: 1 };
  s.insts.set(inst.id, inst); s.events.emit('start', inst);
  s.release([]);                                      // the sample carries on, with the run in the runner's list
  for (let k = 0; k < 5; k++) await new Promise(r => setImmediate(r));
  assert.strictEqual(perf.store.read('r1').end.how, 'running', 'still running, not taken for an ended run');
  assert.ok(perf.store.live('r1'));
  inst.status = 'ready'; inst.readyAt = Date.now(); s.events.emit('ready', inst);
  perf.afterRequest({ instance: 'r1', status: 200, startedAt: Date.now() - 100, endedAt: Date.now(), usage: { prompt_tokens: 3, completion_tokens: 5 } });
  assert.strictEqual(perf.store.read('r1').count.req, 1, 'the request is counted at once, not at a sample');
  Object.assign(inst, { status: 'failed', endedAt: Date.now(), exitCode: 3, reason: 'It crashed.' }); s.events.emit('end', inst);
  const r = perf.store.read('r1');
  assert.strictEqual(r.end.how, 'ended-by-itself'); assert.strictEqual(r.end.exitCode, 3); assert.strictEqual(r.requestCount, 1);
});
