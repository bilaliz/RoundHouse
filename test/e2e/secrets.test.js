'use strict';
// Values that look like secrets, typed as start arguments: kept as typed (Start again uses them), but every payload that
// feeds a page (the running models, the start sheet's command, the run history, the performance pages) carries them
// masked with "secret": true, RoundHouse's own log of the start writes them masked, and the real values come only from
// the run's own .../secrets request, signed in.
const test = require('node:test');
const assert = require('node:assert');
const { startHub, waitFor } = require('../harness');

const SECRETS = /sk-test|hf_x/;
test('secret-looking start arguments are masked in every payload that feeds a page, and real only on request', { timeout: 90000 }, async t => {
  const hub = await startHub(); t.after(() => hub.stop());
  const model = (await hub.api('library')).models[0];
  const values = { '--api-key': 'sk-test', '--ctx-size': '4096' }, extra = '--hf-token=hf_x --threads 2';
  // the start sheet's command: masked, and real only when asked with "reveal"
  const dry = await hub.api('launch', { method: 'POST', body: { dry: true, engine: 'fake', model: model.id, values, extra } });
  assert.ok(dry.secret); assert.ok(!SECRETS.test(JSON.stringify(dry)), JSON.stringify(dry.command));
  assert.ok(dry.command.includes('--api-key') && dry.command.includes('(hidden)') && dry.command.includes('--hf-token=(hidden)') && dry.command.includes('4096'));
  const shown = await hub.api('launch', { method: 'POST', body: { dry: true, engine: 'fake', model: model.id, values, extra, reveal: true } });
  assert.ok(shown.command.includes('sk-test') && shown.command.includes('--hf-token=hf_x'));

  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id, values, extra, from: 'sheet' } });
  await waitFor(async () => ((await hub.api('status')).instances.find(i => i.id === instance.id) || {}).status === 'ready', 20000, 'ready');
  // the running models
  const st = await hub.api('status');
  assert.ok(!SECRETS.test(JSON.stringify(st.instances)), 'status');
  assert.ok(st.instances.find(i => i.id === instance.id).args.includes('--api-key'));
  // the performance pages, while it runs and after
  assert.ok(!SECRETS.test(JSON.stringify(await hub.api(`perf/model/${model.id}`))), 'perf model (live)');
  await hub.api(`instances/${instance.id}/stop`, { method: 'POST' });
  await waitFor(async () => { try { return (await hub.api(`history/run/${instance.id}`)).run.how !== 'running'; } catch { return false; } }, 20000, 'ended');
  for (const p of ['perf/runs', `perf/model/${model.id}`, `perf/run/${instance.id}`, 'history/engine/fake', `history/model/${model.id}`, 'history/summary', 'status']) {
    assert.ok(!SECRETS.test(JSON.stringify(await hub.api(p))), p);
  }
  // the run history: masked, with "secret" saying so
  const { run, logs } = await hub.api(`history/run/${instance.id}`);
  assert.ok(!SECRETS.test(JSON.stringify(run)));
  assert.strictEqual(run.secret, true);
  assert.strictEqual(run.values['--api-key'], '(hidden)'); assert.strictEqual(run.values['--ctx-size'], '4096');
  assert.match(run.extra, /--hf-token=\(hidden\) --threads 2/);
  assert.ok(run.command.includes('(hidden)'));
  // RoundHouse's own log of the start writes the command masked
  const log = await hub.api(`history/run/${instance.id}/log/0?max=4096&before=4096`);
  assert.match(log.text, /^> .*--api-key \(hidden\)/); assert.ok(!SECRETS.test(log.text), log.text.split('\n')[0]);
  assert.strictEqual(logs.length >= 1, true);
  // the real values, on their own request
  const real = await hub.api(`history/run/${instance.id}/secrets`);
  assert.strictEqual(real.values['--api-key'], 'sk-test'); assert.strictEqual(real.extra, extra); assert.ok(real.command.includes('sk-test'));
  // ... signed in only
  const anon = await fetch(`${hub.base}/api/history/run/${instance.id}/secrets`);
  assert.strictEqual(anon.status, 401); assert.ok(!SECRETS.test(await anon.text()));
  // a run with nothing secret says so
  const plain = await hub.api('launch', { method: 'POST', body: { dry: true, engine: 'fake', model: model.id, values: { '--ctx-size': '4096' }, extra: '--max-tokens 512 --no-auth' } });
  assert.strictEqual(plain.secret, false); assert.ok(plain.command.includes('512'));
});
