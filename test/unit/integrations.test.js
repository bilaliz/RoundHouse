'use strict';
// The plugins for coding tools (integrations/): the copies are the same as their source, the manifests point at what is
// there, and the small MCP launcher finds RoundHouse, or says in plain words how to get it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const { differs, PLUGINS } = require('../../scripts/build-integrations');
const { VERSION } = require('../../lib/version');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const json = p => JSON.parse(read(p));
const there = p => fs.existsSync(path.join(ROOT, p));
const LAUNCHER = path.join(ROOT, 'integrations', 'shared', 'roundhouse-mcp.js');
const { find, dataFolder } = require(LAUNCHER);

const scratch = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-plugins-')); t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })); return d; };
// a folder that looks like a RoundHouse; mcp: the text of its scripts/mcp.js, or null for one that is too old
const fakeApp = (dir, mcp = '') => { for (const [f, text] of [['server.js', ''], ['lib/installed.js', ''], ...(mcp === null ? [] : [['scripts/mcp.js', mcp]])]) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } return dir; };
const note = (data, value) => { fs.mkdirSync(data, { recursive: true }); fs.writeFileSync(path.join(data, 'where.json'), typeof value === 'string' ? value : JSON.stringify(value)); };

// Runs a copy of the launcher away from RoundHouse, as an installed plugin is, and gives its answers to these lines.
function talk(dir, data, lines, env = {}) {
  const file = path.join(dir, 'installed', 'a', 'b', 'roundhouse-mcp.js'); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.copyFileSync(LAUNCHER, file);
  const clean = { ...process.env }; delete clean.ROUNDHOUSE_PORT;
  return new Promise((resolve, reject) => {
    // the installers' usual places are looked for under these, so a RoundHouse of the person who runs the test is not found
    const child = spawn(process.execPath, [file], { env: { ...clean, HOME: dir, USERPROFILE: dir, LOCALAPPDATA: dir, ROUNDHOUSE_DATA: data, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
    child.once('error', reject); child.once('close', code => resolve({ code, err, answers: out.split('\n').filter(Boolean).map(l => JSON.parse(l)) }));
    child.stdin.end(lines.map(l => `${typeof l === 'string' ? l : JSON.stringify(l)}\n`).join(''));
  });
}
const hello = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } };

test('every plugin holds the same launcher and skill as the source', () => {
  assert.deepEqual(differs().map(([, file]) => file), [], 'run: node scripts/build-integrations.js');
});

test('the manifests carry the version, and point at files that are there', () => {
  const claude = json('.claude-plugin/marketplace.json'), codex = json('.agents/plugins/marketplace.json');
  assert.equal(claude.name, 'roundhouse'); assert.equal(codex.name, 'roundhouse');
  assert.equal(claude.plugins[0].name, 'roundhouse'); assert.equal(codex.plugins[0].name, 'roundhouse');
  assert.ok(there(path.join(claude.plugins[0].source, '.claude-plugin/plugin.json'))); assert.ok(there(path.join(codex.plugins[0].source.path, '.codex-plugin/plugin.json')));
  for (const m of ['claude-code/.claude-plugin', 'codex/.codex-plugin', 'agent-plugin']) { const j = json(`integrations/${m}/plugin.json`); assert.equal(j.name, 'roundhouse'); assert.equal(j.version, VERSION, m); }
  const face = json('integrations/codex/.codex-plugin/plugin.json').interface;
  for (const f of [face.logo, face.composerIcon]) assert.ok(there(path.join('integrations/codex', f)), f);
  for (const [p, f] of [['claude-code', '.mcp.json'], ['codex', '.mcp.json'], ['agent-plugin', 'mcp.json']]) {
    const s = json(`integrations/${p}/${f}`).mcpServers.roundhouse; assert.equal(s.command, 'node'); assert.match(s.args[0], /^(\$\{(CLAUDE_)?PLUGIN_ROOT\}|\.)\/roundhouse-mcp\.js$/); assert.equal(s.env, undefined, 'nothing is written into a tool\'s settings');
  }
  // the open format refuses a plugin with a field it does not know
  const open = json('integrations/agent-plugin/plugin.json'), known = ['$schema', 'name', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords', 'extensions'];
  assert.deepEqual(Object.keys(open).filter(k => !known.includes(k)), []); assert.deepEqual(Object.keys(open.author).filter(k => !['name', 'email', 'url'].includes(k)), []);
  for (const p of PLUGINS) { assert.match(read(`integrations/${p}/skills/local-models/SKILL.md`), /^---\nname: local-models\ndescription: .+\n---\n/); assert.ok(read(`integrations/${p}/README.md`).split('\n').length <= 45, `${p}: a README of a screen at most`); }
});

test('an installer brings what the plugins need', () => {
  const { included } = require('../../scripts/build-installer');
  for (const f of ['scripts/mcp.js', 'lib/features/where.js', '.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json', 'integrations/codex/.mcp.json', 'integrations/claude-code/hooks/roundhouse.tsx']) assert.ok(included(f), f);
});

test('where.json says where this copy is, and nothing secret', t => {
  const DATA = scratch(t);
  require('../../lib/features/where')({ DATA, ROOT, PORT: 7801 }).ready();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(DATA, 'where.json'), 'utf8')), { root: ROOT, node: process.execPath, version: VERSION, port: 7801, pid: process.pid });
  assert.deepEqual(fs.readdirSync(DATA), ['where.json']);
});

test('the launcher looks for the data folder where the app keeps it', () => {
  const home = path.resolve('/u'), at = (system, env = {}) => dataFolder(env, system, home);
  assert.equal(at('win32', { LOCALAPPDATA: path.join(home, 'L') }), path.join(home, 'L', 'RoundHouse')); assert.equal(at('win32'), path.join(home, 'AppData', 'Local', 'RoundHouse'));
  assert.equal(at('darwin'), path.join(home, 'Library', 'Application Support', 'RoundHouse'));
  assert.equal(at('linux'), path.join(home, '.local', 'share', 'roundhouse')); assert.equal(at('linux', { XDG_DATA_HOME: path.join(home, 'x') }), path.join(home, 'x', 'roundhouse'));
  assert.equal(at('linux', { ROUNDHOUSE_DATA: '~/mine' }), path.join(home, 'mine')); assert.equal(dataFolder({ ...process.env }, process.platform, os.homedir()), require('../../lib/platform').DATA);
});

test('the launcher takes the RoundHouse that ran last, else an installed one, and says when there is none', t => {
  const dir = scratch(t), data = path.join(dir, 'data'), app = fakeApp(path.join(dir, 'app')), usual = fakeApp(path.join(dir, 'usual'));
  const look = (places = []) => find({ env: { ROUNDHOUSE_DATA: data }, home: dir, here: path.join(dir, 'x', 'y', 'z'), places });
  assert.match(look().why, /was not found on this computer.*https:\/\/github\.com\/bilaliz\/RoundHouse/);
  assert.equal(look([usual]).script, path.join(usual, 'scripts', 'mcp.js'));
  note(data, { root: app, node: process.execPath, version: '9', port: 7801 });
  assert.deepEqual(look([usual]), { script: path.join(app, 'scripts', 'mcp.js'), node: process.execPath, port: 7801 });
  // it was moved or removed since; its program too
  note(data, { root: path.join(dir, 'gone'), node: path.join(dir, 'gone', 'node'), port: 7801 });
  assert.deepEqual(look([usual]), { script: path.join(usual, 'scripts', 'mcp.js'), node: process.execPath, port: null });
  for (const bad of ['not json', 'null', '{"root":5}', '{"root":"app"}']) { note(data, bad); assert.match(look().why, /was not found/); }
  assert.match(look([fakeApp(path.join(dir, 'old'), null)]).why, /too old/);
});

test('without RoundHouse the launcher is still a server, and every tool says how to get it', async t => {
  const dir = scratch(t);
  const names = ['roundhouse_status', 'roundhouse_models', 'roundhouse_start', 'roundhouse_stop', 'roundhouse_ask', 'roundhouse_why'];
  const { code, answers, err } = await talk(dir, path.join(dir, 'data'), [hello, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, 'not json',
    ...names.map((name, i) => ({ jsonrpc: '2.0', id: 10 + i, method: 'tools/call', params: { name, arguments: {} } })), { jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'other' } }, { jsonrpc: '2.0', id: 31, method: 'resources/list' }]);
  assert.equal(code, 0); assert.equal(err, '');
  const by = id => answers.find(a => a.id === id);
  if (process.platform !== 'win32' && !/not found/.test(by(10).result.content[0].text)) return t.skip('a RoundHouse is installed for every user of this computer');
  assert.equal(by(1).result.protocolVersion, '2025-06-18'); assert.deepEqual(by(2).result.tools.map(x => x.name), names);
  for (let i = 0; i < names.length; i++) { const r = by(10 + i).result; assert.equal(r.isError, true); assert.match(r.content[0].text, /RoundHouse was not found on this computer/); }
  assert.equal(by(30).error.code, -32602); assert.equal(by(31).error.code, -32601); assert.equal(by(null).error.code, -32700); assert.equal(answers.length, 11);
});

test('with RoundHouse the launcher hands input and output to its server, with the port it runs on', async t => {
  const dir = scratch(t), data = path.join(dir, 'data');
  const app = fakeApp(path.join(dir, 'app with a space'), `require('readline').createInterface({ input: process.stdin }).on('line', l => console.log(JSON.stringify({ got: JSON.parse(l).method, port: process.env.ROUNDHOUSE_PORT, args: process.argv.slice(2) }))).on('close', () => process.exit(7));`);
  note(data, { root: app, node: process.execPath, version: '9', port: 7801 });
  const one = await talk(dir, data, [hello]); assert.deepEqual(one.answers, [{ got: 'initialize', port: '7801', args: [] }]); assert.equal(one.code, 7);
  const two = await talk(dir, data, [hello], { ROUNDHOUSE_PORT: '7900' }); assert.equal(two.answers[0].port, '7900', 'a port the person chose wins');
});
