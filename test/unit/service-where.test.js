'use strict';
// A service's "where", "failed" and "failedReason" on its lists, and "waitSec" on its load (spec section 7): the
// filtering, and the checks that mark a wrong one broken.
require('../setup');
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-where-'));
const shipped = path.join(dir, 'shipped');
fs.mkdirSync(shipped); process.env.ROUNDHOUSE_ENGINES = shipped; process.env.ROUNDHOUSE_USER_ENGINES = path.join(dir, 'yours');
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

const test = require('node:test');
const assert = require('node:assert');
const engines = require('../../lib/engines');
const services = require('../../lib/services');

// the shape Magnitude's "models list --json" prints: every model, its state nested inside
const answer = { models: [
  { modelId: 'a', acquisitionState: { _tag: 'Installed', residencyState: { _tag: 'Ready' } } },
  { modelId: 'b', acquisitionState: { _tag: 'External', residencyState: { _tag: 'Loading', stage: 'compiling', fraction: 0.2 } } },
  { modelId: 'c', acquisitionState: { _tag: 'Installed', residencyState: { _tag: 'Failed', failure: { code: 'x', message: 'not enough memory', retryable: true } } } },
  { modelId: 'd', acquisitionState: { _tag: 'NotInstalled' } },
] };
const lister = extra => ({ name: 'S', service: { loaded: { command: [process.execPath, '-e', `process.stdout.write(${JSON.stringify(JSON.stringify(answer))})`], list: 'models', id: 'modelId', ...extra } } });

test('"where" keeps only the entries whose paths hold those exact values; "failed" sets aside the failed ones with their reason', async () => {
  const all = await services.list(lister({}), process.execPath, 'http://127.0.0.1:9', 'loaded');
  assert.deepStrictEqual(all.map(e => e.id), ['a', 'b', 'c', 'd'], 'without "where" every entry counts');
  assert.strictEqual(all.failed, undefined);
  const ready = await services.list(lister({ where: { 'acquisitionState.residencyState._tag': 'Ready' }, failed: { 'acquisitionState.residencyState._tag': 'Failed' }, failedReason: 'acquisitionState.residencyState.failure.message' }), process.execPath, 'http://127.0.0.1:9', 'loaded');
  assert.deepStrictEqual(ready.map(e => e.id), ['a']);
  assert.deepStrictEqual(ready.failed, [{ id: 'c', reason: 'not enough memory' }]);
  const two = await services.list(lister({ where: { 'acquisitionState._tag': 'Installed', 'acquisitionState.residencyState._tag': 'Failed' } }), process.execPath, 'http://127.0.0.1:9', 'loaded');
  assert.deepStrictEqual(two.map(e => e.id), ['c'], 'every pair must match');
  const none = await services.list(lister({ where: { 'acquisitionState.residencyState.fraction': '0.2' } }), process.execPath, 'http://127.0.0.1:9', 'loaded');
  assert.deepStrictEqual(none.map(e => e.id), [], 'compared exactly: the text "0.2" is not the number 0.2');
  const noReason = await services.list(lister({ failed: { 'acquisitionState.residencyState._tag': 'Failed' } }), process.execPath, 'http://127.0.0.1:9', 'loaded');
  assert.deepStrictEqual(noReason.failed, [{ id: 'c', reason: '' }]);
});

const base = (id, service) => ({ id, name: id, kind: 'service', formats: ['x'], noOptions: 'none', service: { load: { http: 'POST /load' }, ...service } });
const loaded = { http: 'GET /ps', list: 'models', id: 'name' };
const plugins = {
  good: { loaded: { ...loaded, where: { 'state.tag': 'Ready', n: 1, on: true }, failed: { 'state.tag': 'Failed' }, failedReason: 'state.failure.message' }, load: { http: 'POST /load', waitSec: 1800 }, models: { http: 'GET /tags', list: 'models', where: { kind: 'llm' } } },
  'where-list': { loaded: { ...loaded, where: [['state', 'Ready']] } },
  'where-empty': { loaded: { ...loaded, where: {} } },
  'where-object': { loaded: { ...loaded, where: { state: { tag: 'Ready' } } } },
  'failed-on-models': { models: { http: 'GET /tags', list: 'models', failed: { state: 'Failed' } } },
  'reason-alone': { loaded: { ...loaded, failedReason: 'state.why' } },
  'wait-zero': { loaded, load: { http: 'POST /load', waitSec: 0 } },
  'wait-long': { loaded, load: { http: 'POST /load', waitSec: 3601 } },
  'wait-text': { loaded, load: { http: 'POST /load', waitSec: '60' } },
  'wait-no-loaded': { load: { http: 'POST /load', waitSec: 60 } },
};
for (const [id, s] of Object.entries(plugins)) fs.writeFileSync(path.join(shipped, `${id}.json`), JSON.stringify(base(id, s)));

test('a wrong "where", "failed", "failedReason" or "waitSec" marks the plug-in broken with the reason', () => {
  const all = engines.load(true); const find = id => all.find(m => m.id === id);
  assert.strictEqual(find('good').broken, undefined);
  for (const id of ['where-list', 'where-empty', 'where-object']) assert.match(find(id).broken || '', /"loaded\.where" must map dotted paths to the exact value/, id);
  assert.match(find('failed-on-models').broken || '', /"models" has "failed", which only "loaded" can have/);
  assert.match(find('reason-alone').broken || '', /"loaded\.failedReason" must be the dotted path .* beside "failed"/);
  for (const id of ['wait-zero', 'wait-long', 'wait-text', 'wait-no-loaded']) assert.match(find(id).broken || '', /"load\.waitSec" must be a whole number of seconds from 1 to 3600, with a "loaded" action/, id);
});
