'use strict';
// Stand-ins for coding tools, for tests: a new, empty home with small commands in its bin folder. Each keeps what it was
// given in that home and answers in the shape the real one does (Claude Code 2.1 and Codex 0.144 were asked; the others
// follow their documentation). Every call is written to calls.jsonl.
//   const { home, calls, env } = makeTools(['claude', 'codex'])     env goes to startHub()
const fs = require('fs'), os = require('os'), path = require('path');

function makeTools(names, { mcp = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "rh tools é & 'x' ")), bin = path.join(home, 'bin'), app = path.join(home, 'app'); fs.mkdirSync(bin); fs.mkdirSync(path.join(home, '.codex'));   // (Codex wants a home it is given to be there)
  const write = (f, x) => { f = path.join(app, f); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof x === 'string' ? x : JSON.stringify(x)); };
  if (mcp) write('scripts/mcp.js', '// a stand-in');
  write('integrations/claude-code/.claude-plugin/plugin.json', { name: 'roundhouse', version: '0.1.0' }); write('integrations/codex/.codex-plugin/plugin.json', { name: 'roundhouse', version: '0.1.0' });
  write('.claude-plugin/marketplace.json', { name: 'roundhouse', owner: { name: 'x' }, plugins: [{ name: 'roundhouse', source: './integrations/claude-code' }] });
  write('.agents/plugins/marketplace.json', { name: 'roundhouse', plugins: [{ name: 'roundhouse', source: { source: 'local', path: './integrations/codex' }, policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Developer Tools' }] });
  write('integrations/hermes/roundhouse/plugin.yaml', 'name: roundhouse\n'); write('integrations/hermes/roundhouse/desktop/plugin.js', '// page'); write('integrations/hermes/roundhouse-provider/plugin.yaml', 'name: roundhouse-provider\nkind: model-provider\n');
  for (const n of names) addTool(home, n);
  const calls = () => { try { return fs.readFileSync(path.join(home, 'calls.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
  return { home, app, write, calls, env: { ROUNDHOUSE_TOOLS_HOME: home }, clean: () => fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }) };
}
function addTool(home, name) {
  const bin = path.join(home, 'bin'), js = path.join(bin, `${name}-main.js`);
  fs.writeFileSync(js, `#!${process.execPath}\nrequire(${JSON.stringify(__filename)}).run(${JSON.stringify(name)}, ${JSON.stringify(home)});\n`, { mode: 0o755 });
  // the .cmd file npm makes
  if (process.platform === 'win32') fs.writeFileSync(path.join(bin, `${name}.cmd`), `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${name}-main.js" %*\r\n`);
  else fs.symlinkSync(js, path.join(bin, name));
}

function run(name, home) {
  const a = process.argv.slice(2), said = a.join(' '); const file = path.join(home, `${name}-state.json`);
  const keep = Object.keys(process.env).filter(k => /^(ANTHROPIC|CLAUDE_CODE_|GOOSE|OPENAI)/.test(k)); fs.appendFileSync(path.join(home, 'calls.jsonl'), `${JSON.stringify({ name, args: a, cwd: process.cwd(), env: Object.fromEntries(keep.map(k => [k, process.env[k]])) })}\n`);
  let s = {}; try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* new */ }
  const save = () => fs.writeFileSync(file, JSON.stringify(s)), say = x => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2)), fail = t => { console.error(t); process.exit(1); };
  const json = (f, change) => { let j = {}; try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* new */ } change(j); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(j, null, 2)); };
  if (fs.existsSync(path.join(home, `${name}-broken`)) && a[0] !== '--version') fail('WARNING: something else\nThe disk is full');
  if (a[0] === '--version') return say(name === 'goose' && fs.existsSync(path.join(home, 'other-goose')) ? 'goose version: v3.24.1' : `${name} 1.2.3`);
  if (name === 'claude' || name === 'codex') {
    if (said.startsWith('plugin marketplace add ')) { if (!fs.existsSync(path.join(a[3], name === 'claude' ? '.claude-plugin' : '.agents/plugins', 'marketplace.json'))) fail('Path does not exist'); if (s.market && s.market !== a[3]) fail('Marketplace already added from another source'); s.market = a[3]; return save(); }
    if (said.startsWith('plugin marketplace remove')) { if (!s.market) fail('Marketplace not found'); delete s.market; return save(); }
    if (/^plugin (install|add) roundhouse@roundhouse/.test(said)) { if (!s.market) fail('No marketplace by that name'); s.on = true; return save(); }
    if (/^plugin (uninstall|remove) roundhouse@roundhouse/.test(said)) { if (!s.on) fail('Plugin not found in installed plugins'); s.on = false; return save(); }
    if (name === 'claude' && said === 'plugin list --json') return say([{ id: 'other@builtin', scope: 'user', enabled: true }, ...(s.on ? [{ id: 'roundhouse@roundhouse', scope: 'user', enabled: !s.off, version: '0.1.0', readFromFolder: path.join(s.market, 'integrations', 'claude-code') }] : [])]);
    if (said === 'plugin list --json') { console.error('WARNING: proceeding'); return say({ installed: s.on ? [{ pluginId: 'roundhouse@roundhouse', version: s.version || '0.1.0', enabled: true, marketplaceSource: { sourceType: 'local', source: process.platform === 'win32' ? `\\\\?\\${s.market}` : s.market } }] : [], available: [] }); }
  }
  if (name === 'hermes') { const dir = path.join(process.env.HERMES_HOME, 'plugins', 'roundhouse');
    if (said === 'plugins enable roundhouse') { if (!fs.existsSync(path.join(dir, 'plugin.yaml'))) fail('Unknown plugin'); s.on = true; return save(); }
    if (said === 'plugins remove roundhouse') { fs.rmSync(dir, { recursive: true }); s.on = false; return save(); }
    if (said === 'plugins list --user --json') return say(fs.existsSync(dir) ? [{ name: 'roundhouse', status: s.on ? 'enabled' : 'not enabled' }] : []); }
  if (name === 'gemini') { const f = path.join(home, '.gemini', 'settings.json'), opts = []; while (a[2] && a[2].startsWith('-')) opts.push(...a.splice(2, 2)); if (!opts.includes('user')) fail('project scope');
    if (a[1] === 'add') return json(f, j => { const env = Object.fromEntries(opts.filter((x, i) => opts[i - 1] === '-e').map(x => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)])); (j.mcpServers = j.mcpServers || {})[a[2]] = { command: a[3], args: a.slice(4), ...(opts.includes('-e') ? { env } : {}) }; });
    if (a[1] === 'remove') return json(f, j => { delete j.mcpServers[a[2]]; }); }
  if (name === 'opencode' && a[1] === 'add') { const at = a.indexOf('--'), environment = {}; for (let i = 0; i < at; i++) if (a[i] === '--env') { const x = a[i + 1]; environment[x.slice(0, x.indexOf('='))] = x.slice(x.indexOf('=') + 1); } if (!a.includes('--global')) fail('project'); return json(path.join(home, '.config', 'opencode', 'opencode.json'), j => { j.mcp = j.mcp || {}; (j.mcp.servers = j.mcp.servers || {})[a[2]] = { type: 'local', command: a.slice(at + 1), environment }; }); }
  if (name === 'code' && a[0] === '--add-mcp') { const { name: n, ...x } = JSON.parse(a[1]); const f = process.platform === 'win32' ? path.join(home, 'Roaming', 'Code', 'User', 'mcp.json') : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json') : path.join(home, '.config', 'Code', 'User', 'mcp.json'); return json(f, j => { (j.servers = j.servers || {})[n] = x; }); }
  // a session: nothing more than that it was started
}
module.exports = { makeTools, addTool, run };
