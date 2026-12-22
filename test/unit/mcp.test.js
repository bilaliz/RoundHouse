'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { PassThrough } = require('node:stream');
const { serve, notRunning, which, TOOLS } = require('../../lib/mcp');

// a server with nothing behind it: port 9 has no RoundHouse
function talk() {
  const input = new PassThrough(), output = new PassThrough(), got = []; let buf = '', wake = () => {}, ended = false;
  output.on('data', c => { buf += c; const l = buf.split('\n'); buf = l.pop(); for (const x of l) got.push(JSON.parse(x)); wake(); });
  serve({ input, output, port: 9, data: __dirname, onEnd: () => { ended = true; } });
  const raw = s => input.write(`${s}\n`); const find = async f => { const until = Date.now() + 8000; for (;;) { const m = got.find(f); if (m) return m; if (Date.now() > until) throw new Error(`no answer; got ${JSON.stringify(got)}`); await new Promise(r => { wake = r; setTimeout(r, 200); }); } };
  let n = 1; return { raw, got, find, input, ended: () => ended, ask: (method, params) => { const id = n++; raw(JSON.stringify({ jsonrpc: '2.0', id, method, params })); return find(m => m.id === id); } };
}
const UI = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } };
const meta = (more = {}) => ({ _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, ...more } });

test('the handshake: the version asked for, or the newest with a handshake', async () => {
  for (const v of ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']) assert.strictEqual((await talk().ask('initialize', { protocolVersion: v, capabilities: {}, clientInfo: { name: 't', version: '1' } })).result.protocolVersion, v);
  const t = talk(), r = (await t.ask('initialize', { protocolVersion: '1999-01-01', capabilities: {} })).result;
  assert.strictEqual(r.protocolVersion, '2025-11-25'); assert.strictEqual(r.serverInfo.name, 'roundhouse'); assert.ok(!r.capabilities.extensions);
  assert.deepStrictEqual((await t.ask('ping')).result, {});
  const { tools } = (await t.ask('tools/list')).result; assert.deepStrictEqual(tools.map(x => x.name), ['roundhouse_status', 'roundhouse_models', 'roundhouse_start', 'roundhouse_stop', 'roundhouse_ask', 'roundhouse_why']);
  assert.ok(tools.every(x => !x._meta && x.annotations.readOnlyHint !== undefined)); assert.strictEqual(tools[3].annotations.destructiveHint, true);
  assert.ok(JSON.stringify(TOOLS).length < 4600, 'the descriptions stay short: each one costs the person context');
});

test('the panel is offered only to a tool that can draw it', async () => {
  const t = talk(); const r = (await t.ask('initialize', { protocolVersion: '2025-11-25', capabilities: UI })).result; assert.ok(r.capabilities.extensions['io.modelcontextprotocol/ui']);
  assert.strictEqual((await t.ask('tools/list')).result.tools[0]._meta.ui.resourceUri, 'ui://roundhouse/panel');
  assert.strictEqual((await t.ask('resources/list')).result.resources[0].mimeType, 'text/html;profile=mcp-app');
  const c = (await t.ask('resources/read', { uri: 'ui://roundhouse/panel' })).result.contents[0]; assert.match(c.text, /^<!doctype html>/i); assert.doesNotMatch(c.text, /https?:\/\/|\{\{/); assert.strictEqual(c.mimeType, 'text/html;profile=mcp-app');
  assert.strictEqual((await t.ask('resources/read', { uri: 'ui://other' })).error.code, -32002);
});

test('2026-07-28: no handshake, each request says its version', async () => {
  const t = talk(); const d = (await t.ask('server/discover', meta())).result;
  assert.deepStrictEqual([d.resultType, d.supportedVersions, d._meta['io.modelcontextprotocol/serverInfo'].name], ['complete', ['2026-07-28'], 'roundhouse']); assert.ok(d.ttlMs >= 0 && d.cacheScope);
  const l = (await t.ask('tools/list', meta({ 'io.modelcontextprotocol/clientCapabilities': UI }))).result; assert.strictEqual(l.resultType, 'complete'); assert.ok(l.tools[0]._meta.ui);
  assert.ok(!(await t.ask('tools/list', meta())).result.tools[0]._meta, 'what one request offers does not hold for the next');
  const e = (await t.ask('tools/list', meta({ 'io.modelcontextprotocol/protocolVersion': '2030-01-01' }))).error; assert.deepStrictEqual([e.code, e.data], [-32022, { supported: ['2026-07-28'], requested: '2030-01-01' }]);
  assert.strictEqual((await t.ask('server/discover', {})).error.code, -32602);
  assert.strictEqual((await t.ask('resources/read', { uri: 'ui://other', ...meta() })).error.code, -32602);
});

test('RoundHouse not running: every tool says how to open it', async () => {
  const t = talk(); const args = { roundhouse_start: { model: 'a' }, roundhouse_stop: { model: 'a' }, roundhouse_ask: { prompt: 'a' } };
  for (const { name } of TOOLS) { const r = (await t.ask('tools/call', { name, arguments: args[name] || {} })).result; assert.strictEqual(r.isError, true); assert.match(r.content[0].text, /^RoundHouse is not running\. Open it from .+ then ask again\.$/); }
  assert.match(notRunning('windows'), /Start menu.*RoundHouse\.cmd/); assert.match(notRunning('mac'), /Applications.*RoundHouse\.command/); assert.match(notRunning('linux'), /applications menu.*roundhouse\.sh/);
});

test('wrong messages: an error of the protocol, and the server goes on', async () => {
  const t = talk(); t.raw('{nonsense'); assert.strictEqual((await t.find(m => m.error && m.error.code === -32700)).id, null);
  t.raw('{"id":7}'); assert.strictEqual((await t.find(m => m.id === 7)).error.code, -32600);
  assert.strictEqual((await t.ask('no/such')).error.code, -32601); assert.strictEqual((await t.ask('tools/call', { name: 'rm' })).error.code, -32602);
  assert.match((await t.ask('tools/call', { name: 'roundhouse_ask', arguments: {} })).result.content[0].text, /"prompt" is missing/);
  assert.match((await t.ask('tools/call', { name: 'roundhouse_status', arguments: { x: 1 } })).result.content[0].text, /no "x"/);
  const before = t.got.length; t.raw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })); t.raw(JSON.stringify([{ jsonrpc: '2.0', id: 'a', method: 'ping' }, { jsonrpc: '2.0', id: 'b', method: 'ping' }]));
  assert.deepStrictEqual((await t.find(Array.isArray)).map(m => m.id), ['a', 'b']); assert.strictEqual(t.got.length, before + 1, 'a notification gets no answer');
  t.input.end(); await new Promise(r => setTimeout(r, 50)); assert.strictEqual(t.ended(), true);
});

test('a running model by id, name, or a part of the name', () => {
  const on = [{ id: 'i1', model: 'Aurora-8B', name: 'aurora-8b', modelId: 'x' }, { id: 'i2', model: 'Aurora-8B-Code', name: 'code', modelId: 'y' }];
  assert.deepStrictEqual(which(on, 'aurora-8b').map(r => r.id), ['i1']); assert.deepStrictEqual(which(on, 'CODE').map(r => r.id), ['i2']); assert.deepStrictEqual(which(on, 'aurora').map(r => r.id), ['i1', 'i2']); assert.deepStrictEqual(which(on, 'z'), []);
});
