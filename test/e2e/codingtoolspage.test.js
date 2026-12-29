'use strict';
// The Coding tools page with stand-in tools in a new, empty home (test/fake-tools.js): finding, connecting,
// disconnecting, and opening one with a local model.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { startHub, waitFor } = require('../harness');
const { openWindow } = require('../window');
const { makeTools } = require('../fake-tools');
const J = require('../../lib/jsonedit');

async function start(t, names, more) {
  const T = makeTools(names, more); const hub = await startHub({ env: T.env }); t.after(async () => { await hub.stop(); T.clean(); });
  const get = async (q = '?wait=1') => (await hub.api(`codingtools${q}`)).tools, one = async (id, q) => (await get(q)).find(x => x.id === id);
  const post = (what, body) => hub.api(`codingtools/${what}`, { method: 'POST', body });
  const refused = (what, body, re) => assert.rejects(post(what, body), e => re.test(e.body.error) || assert.fail(e.body.error));
  return { T, hub, get, one, post, refused };
}
const editor = (home, os0 = process.platform) => { const exe = path.join(home, 'bin', os0 === 'win32' ? 'cursor.exe' : 'cursor'); fs.writeFileSync(exe, '', { mode: 0o755 }); };

test('Claude Code and Codex: connected and disconnected with their own commands, and what they answer is what is shown', { timeout: 60000 }, async t => {
  const { T, hub, get, one, post, refused } = await start(t, ['claude', 'codex']); const made = id => path.join(hub.data, 'coding-tools', id);
  const list = await get(); assert.deepEqual(list.filter(x => x.found).map(x => x.id), ['claude-code', 'codex']); assert.ok(list.every(x => x.page)); assert.equal(list[0].version, '1.2.3');
  assert.ok(T.calls().every(c => /^(--version|plugin list --json)$/.test(c.args.join(' '))), 'looking changes nothing');
  for (const id of ['claude-code', 'codex']) {
    const before = await one(id); assert.equal(before.state, 'off'); assert.equal(before.plan.runs.length, 2); assert.ok(before.plan.undo.length === 2);
    await post('connect', { id }); assert.equal((await one(id)).state, 'on');
    assert.ok(T.calls().some(c => c.args.slice(0, 3).join(' ') === 'plugin marketplace add' && c.args[3] === made(id)), 'the folder arrives as one word');
    const mcp = path.join(made(id), 'integrations', id, '.mcp.json'), s = JSON.parse(fs.readFileSync(mcp, 'utf8')).mcpServers.roundhouse; assert.equal(s.command, process.execPath, 'not the node of the PATH'); assert.deepEqual(s.env, { ROUNDHOUSE_PORT: String(hub.port), ROUNDHOUSE_DATA: hub.data }); assert.ok(!fs.readFileSync(mcp, 'utf8').includes(hub.key));
  }
  // moved, updated, turned off: said, and put right by connecting again
  const file = n => path.join(T.home, `${n}-state.json`), change = (n, x) => fs.writeFileSync(file(n), JSON.stringify({ ...JSON.parse(fs.readFileSync(file(n))), ...x }));
  change('claude', { market: path.join(T.home, 'old copy') }); let c = await one('claude-code', '?wait=1&fresh=1'); assert.equal(c.state, 'again'); assert.match(c.why, /another RoundHouse folder/); await post('connect', { id: 'claude-code' }); assert.equal((await one('claude-code')).state, 'on');
  change('claude', { off: true }); c = await one('claude-code', '?wait=1&fresh=1'); assert.match(c.why, /turned off/); change('claude', { off: false });
  change('codex', { version: '0.0.9' }); c = await one('codex', '?wait=1&fresh=1'); assert.equal(c.state, 'again'); assert.match(c.why, /updated/); change('codex', { version: undefined });
  // a new version of the plugins: Claude Code reads the copy in place, so it is refreshed; Codex keeps its own, so it says so
  for (const id of ['claude-code', 'codex']) T.write(`integrations/${id}/README.md`, 'newer'); assert.equal((await one('claude-code', '?wait=1&fresh=1')).state, 'on'); assert.equal(fs.readFileSync(path.join(made('claude-code'), 'integrations/claude-code/README.md'), 'utf8'), 'newer');
  c = await one('codex', '?wait=1&fresh=1'); assert.equal(c.state, 'again'); await post('connect', { id: 'codex' }); assert.equal((await one('codex')).state, 'on');
  fs.writeFileSync(path.join(made('codex'), 'mine.txt'), 'x');
  for (const id of ['claude-code', 'codex']) { await post('disconnect', { id }); assert.equal((await one(id)).state, 'off'); }
  assert.deepEqual(JSON.parse(fs.readFileSync(file('codex'))).market, undefined);
  assert.ok(!fs.existsSync(made('claude-code')), 'the copy is gone too'); assert.deepEqual(fs.readdirSync(made('codex')), ['mine.txt'], 'but not a file of somebody else'); fs.rmSync(made('codex'), { recursive: true });
  fs.writeFileSync(path.join(T.home, 'claude-broken'), ''); await refused('connect', { id: 'claude-code' }, /Claude Code says: The disk is full/); assert.equal((await one('claude-code')).state, 'unknown'); assert.ok(!fs.existsSync(made('claude-code')));
  await refused('connect', { id: 'zed' }, /not on this computer/); await refused('connect', { id: '../x' }, /not on this computer/);
});

test('Hermes: its plugin folder is put in place and turned on; a folder of somebody else is left alone', { timeout: 60000 }, async t => {
  const { T, one, post, refused } = await start(t, ['hermes']); const dir = path.join(T.home, '.hermes', 'plugins', 'roundhouse'), provider = path.join(T.home, '.hermes', 'plugins', 'model-providers', 'roundhouse-provider');
  assert.equal((await one('hermes')).state, 'off'); assert.equal(T.calls().length, 0, 'Hermes itself is not started only to look');
  await post('connect', { id: 'hermes' }); assert.equal((await one('hermes')).state, 'on'); assert.ok(fs.existsSync(path.join(dir, 'desktop', 'plugin.js'))); assert.ok(fs.existsSync(path.join(provider, 'plugin.yaml')));
  T.write('integrations/hermes/roundhouse/plugin.yaml', 'name: roundhouse\nversion: 2\n'); assert.equal((await one('hermes', '?wait=1&fresh=1')).state, 'again');
  await post('connect', { id: 'hermes' }); assert.match(fs.readFileSync(path.join(dir, 'plugin.yaml'), 'utf8'), /version: 2/);
  await post('disconnect', { id: 'hermes' }); assert.ok(!fs.existsSync(dir) && !fs.existsSync(provider)); assert.equal((await one('hermes')).state, 'off');
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'mine.txt'), 'x'); await refused('connect', { id: 'hermes' }, /did not put there/); assert.deepEqual(fs.readdirSync(dir), ['mine.txt']); assert.ok(!fs.existsSync(provider), 'and nothing half done');
});

test('tools that take MCP servers: the entry is this copy, the rest of the file stays, and nothing of it is left behind', { timeout: 60000 }, async t => {
  const { T, hub, one, post, refused } = await start(t, ['gemini', 'opencode', 'code', 'goose']); editor(T.home);
  const file = path.join(T.home, '.cursor', 'mcp.json'), text = '{\n  // mine\n  "mcpServers": { "other": { "command": "x", "env": { "KEY": "k" } }, },\n}\n'; fs.mkdirSync(path.dirname(file)); fs.writeFileSync(file, text);
  await post('connect', { id: 'cursor' }); const now = fs.readFileSync(file, 'utf8'); const e = J.get(now, ['mcpServers', 'roundhouse']);
  assert.deepEqual(e, { type: 'stdio', command: process.execPath, args: [path.join(T.app, 'scripts', 'mcp.js')], env: { ROUNDHOUSE_PORT: String(hub.port), ROUNDHOUSE_DATA: hub.data } }); assert.ok(!now.includes(hub.key)); assert.ok(now.includes('// mine'));
  assert.equal(fs.readFileSync(`${file}.before-roundhouse`, 'utf8'), text); assert.equal((await one('cursor')).state, 'on');
  fs.writeFileSync(file, now.replace(/"command": "[^"]*node[^"]*"/, '"command": "/old/node"')); assert.equal((await one('cursor', '?wait=1&fresh=1')).state, 'again'); await post('connect', { id: 'cursor' }); assert.equal((await one('cursor')).state, 'on');
  await post('disconnect', { id: 'cursor' }); assert.equal(fs.readFileSync(file, 'utf8'), text, 'byte for byte as it was');
  fs.writeFileSync(file, '{ "mcpServers": { oops }'); await refused('connect', { id: 'cursor' }, /left the settings file alone, because it has .* on line 1/); assert.equal(fs.readFileSync(file, 'utf8'), '{ "mcpServers": { oops }');
  assert.ok(!JSON.stringify(await one('cursor')).includes('oops'), 'what is in the file is not shown');
  fs.unlinkSync(file); await post('connect', { id: 'cursor' }); await post('disconnect', { id: 'cursor' }); assert.ok(!fs.existsSync(file), 'a file made for this goes again');
  for (const id of ['gemini', 'opencode', 'vscode']) { assert.equal((await one(id)).state, 'off', id); await post('connect', { id }); const x = await one(id); assert.equal(x.state, 'on', id); assert.ok(T.calls().some(c => c.args.join(' ').includes('mcp.js'))); await post('disconnect', { id }); assert.equal((await one(id)).state, 'off', id); }
  const g = await one('goose'); assert.equal(g.state, 'hand'); assert.match(g.plan.hand.text, /cmd: .*node/); await refused('connect', { id: 'goose' }, /cannot do that/);
  fs.writeFileSync(path.join(T.home, 'other-goose'), ''); const old = path.join(T.home, 'bin', process.platform === 'win32' ? 'goose.cmd' : 'goose-main.js'); const later = new Date(Date.now() + 5000); fs.utimesSync(old, later, later);
  assert.equal((await one('goose', '?wait=1&fresh=1')).found, false, 'another program with that name');
});

test('opened with a local model: for that session only, in the folder, with words that stay words', { timeout: 60000 }, async t => {
  const { T, hub, post, refused } = await start(t, ['claude', 'codex', 'goose', 'hermes']); const folder = fs.mkdtempSync(path.join(os.tmpdir(), "rh work & calc 'é ")); t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  await refused('open', { id: 'codex', instance: 'x', folder }, /not running any more/);
  const model = (await hub.api('library')).models[0].id; const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model } }); await waitFor(async () => (await hub.api('status')).instances.find(i => i.id === instance.id && i.status === 'ready'), 20000, 'the model');
  const session = name => waitFor(() => T.calls().find(c => c.name === name && !/^(plugins?|--version)/.test(c.args[0] || '')), 15000, `${name} to be started`);
  await post('open', { id: 'claude-code', instance: instance.id, folder }); const c = await session('claude'); assert.equal(fs.realpathSync.native(c.cwd), fs.realpathSync.native(folder)); assert.deepEqual(c.args, []);
  assert.equal(c.env.ANTHROPIC_BASE_URL, hub.base); assert.equal(c.env.ANTHROPIC_MODEL, instance.alias); assert.equal(c.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, instance.alias); assert.ok(!('ANTHROPIC_API_KEY' in c.env));
  await post('open', { id: 'codex', instance: instance.id, folder }); const x = await session('codex'); assert.ok(x.args.includes(`model_providers.roundhouse.base_url=${hub.base}/v1`)); assert.ok(x.args.includes('model_providers.roundhouse.wire_api=responses')); assert.deepEqual(x.args.slice(-2), ['-m', instance.alias]);
  await post('open', { id: 'goose', instance: instance.id, folder }); const g = await session('goose'); assert.equal(g.env.GOOSE_MODEL, instance.alias); assert.equal(g.env.OPENAI_HOST, hub.base);
  await refused('open', { id: 'hermes', instance: instance.id, folder }, /Connect Hermes first/); await post('connect', { id: 'hermes' }); await post('open', { id: 'hermes', instance: instance.id, folder }); assert.deepEqual((await session('hermes')).args, ['--provider', 'roundhouse', '-m', instance.alias]);
  await refused('open', { id: 'codex', instance: instance.id, folder: path.join(folder, 'gone') }, /not there/); await refused('open', { id: 'codex', instance: instance.id, folder: '.' }, /not there/);
  const { command } = await post('command', { id: 'claude-code', instance: instance.id }); assert.match(command, /ANTHROPIC_BASE_URL/); assert.ok(!command.includes(hub.key));
  await waitFor(() => fs.readdirSync(path.join(hub.data, 'codingtools')).length === 0, 10000, 'the notes for the windows to be gone');
  assert.ok(T.calls().every(k => !/marketplace|install/.test(k.args.join(' '))), 'no setting was changed');
});

test('the page: found and not found, the sheet before anything happens, connecting, and the choice of a model', { timeout: 60000 }, async t => {
  const { T, hub } = await start(t, ['codex', 'goose']); const W = await openWindow(hub, { view: 'home' }); t.after(() => W.close());
  const side = await W.until(() => W.doc.querySelector('.compat-side'), 'the line in the sidebar'); assert.equal(side.textContent, 'Use in your coding tools'); side.click();
  const main = W.doc.getElementById('main'); await W.until(() => /Not connected/.test(main.textContent), 'the tools'); assert.ok(W.doc.querySelector('.nav-item[data-id="codingtools"]').classList.contains('on'));
  assert.equal(main.querySelectorAll('.ct-not li').length, 7); assert.ok(main.querySelectorAll('.ct-not a').every(a => /^https:/.test(a.getAttribute('href')))); assert.match(main.textContent, /Add it by hand/);
  W.button('Connect Codex', main).click(); const s = await W.until(() => W.sheet(), 'the sheet'); assert.match(s.textContent, /What is added.*Where.*How to undo it/s); assert.match(s.textContent, /plugin marketplace add/); assert.ok(!T.calls().some(c => /marketplace/.test(c.args.join(' '))), 'nothing has happened yet');
  W.button('Connect', s).click(); await W.until(() => /Connected/.test(main.textContent), 'connected'); const b = W.button('Open Codex', main); assert.ok(b);
  b.click(); await W.until(() => /not running yet|none here fits/.test(W.text()), 'the models'); W.get('closeSheet()');
  main.querySelectorAll('.row-name')[0].click(); await W.until(() => W.button('Disconnect…', main), 'the opened line'); W.button('Disconnect…', main).click(); await W.until(() => /What happens/.test(W.text()), 'the sheet'); W.button('Disconnect', W.sheet()).click(); await W.until(() => /Not connected/.test(main.textContent), 'gone');
  assert.deepEqual(W.errors, []);
});

test('nothing found: it says so; a test without its own home never meets real tools', { timeout: 60000 }, async t => {
  const hub = await startHub(); t.after(() => hub.stop()); assert.ok((await hub.api('codingtools?wait=1')).tools.every(x => !x.found && !x.file));
  const W = await openWindow(hub, { view: 'codingtools' }); t.after(() => W.close()); await W.until(() => /None of the coding tools/.test(W.text()), 'the empty page'); assert.deepEqual(W.errors, []);
});
