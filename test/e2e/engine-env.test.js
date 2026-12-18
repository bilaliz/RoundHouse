'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { startHub, waitFor } = require('../harness');

test('an engine gets only allowed variables, and only the sign-ins allowed for it', { timeout: 60000 }, async t => {
  const hub = await startHub({
    env: { GITHUB_TOKEN: 'gh-secret', HTTPS_PROXY: 'http://proxy', PYTHONPATH: '/evil', RANDOM_THING: 'x', HF_TOKEN: '' },
    accounts: { huggingface: { token: 'hf_from_accounts_page', savedAt: 1 }, nvidia: { token: 'nvapi-not-for-this-engine', savedAt: 1 },
      _grants: { huggingface: ['fake'] } },
  });
  t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id } });
  await waitFor(async () => ((await hub.api('status')).instances || []).find(i => i.id === instance.id && i.status === 'ready'), 20000, 'ready');
  const got = await (await fetch(`http://127.0.0.1:${instance.port}/debug/env`)).json();
  const names = new Set(got.names.map(n => n.toUpperCase()));
  for (const k of ['GITHUB_TOKEN', 'HTTPS_PROXY', 'PYTHONPATH', 'RANDOM_THING', 'NGC_API_KEY', 'NVIDIA_API_KEY', 'SWITCHBOARD_DATA']) assert.ok(!names.has(k), `${k} reached the engine`);
  assert.ok(names.has('PATH'));
  assert.strictEqual(got.values.HF_TOKEN, 'hf_from_accounts_page', 'the allowed sign-in is passed');

  // taking the permission away: the next start gets no token
  await hub.api('accounts/huggingface/engines', { method: 'POST', body: { engines: [] } });
  await hub.api(`instances/${instance.id}/stop`, { method: 'POST' });
  const second = (await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id } })).instance;
  await waitFor(async () => ((await hub.api('status')).instances || []).find(i => i.id === second.id && i.status === 'ready'), 20000, 'ready again');
  const again = await (await fetch(`http://127.0.0.1:${second.port}/debug/env`)).json();
  assert.strictEqual(again.values.HF_TOKEN, null);
});
