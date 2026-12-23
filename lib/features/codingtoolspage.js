// The Coding tools page: which coding tools are on this computer, whether RoundHouse is connected to each, connecting and
// disconnecting (only when the person asks), and opening one with a local model for one session.
//   GET  /api/codingtools                 { tools, folder, … } at once: what is found; "state" is null while it is looked up
//   GET  /api/codingtools?wait=1          the same with every state in (&fresh=1: ask the tools again)
//   POST /api/codingtools/connect         { id }      /disconnect { id }
//   POST /api/codingtools/open            { id, instance, folder }     /command { id, instance } gives { command }
//
// To add a tool, add one entry to TOOLS. Nothing else has to change: the page is drawn from it.
//   id, name, page       page: its home page, for people who do not have it
//   bins, places         its command's name on the PATH, else full paths for each system; not: paths that are another program
//   version              arguments that print the version quickly; notIf: an answer that shows it is another program
//   gives                what a person gets in it once connected
//   add, remove          (d) => lists of arguments of the tool's own command, run one after the other
//   list                 { args, read(text, d) }: the tool's own list, read as { on, again, theirs } (theirs: installed from somewhere else, such as GitHub)
//   file                 { path(d), keys, entry(d) }: the settings file it documents for MCP servers. Used to see whether it is
//                        connected when there is no quick list, and edited only where the tool has no command of its own
//   folders              [{ from, to(d) }]: plugin folders copied to where the tool looks for plugins; add then turns them on
//   made                 { plugin, market, mcp, live }: a ready-made copy of a plugin and its marketplace file, written to d.made in the
//                        data folder before add runs, because the plugin itself starts its server with the "node" of the PATH, which
//                        people with our installer do not have. In the copy it is this RoundHouse's own Node, by its full path. live:
//                        the tool reads the copy in place, so it is brought up to date without asking the person anything
//   byHand               (d) => { text, where }: for a tool that offers neither: what to copy, and where it goes
//   open                 (d, m) => { args, env, unset }: starts it with the model m for one session, nothing saved
// d: { home, env, os, root, node, script, extra, url, made } with extra: { ROUNDHOUSE_PORT, ROUNDHOUSE_DATA } when the tool would not find them by itself
// ones. m: { name, context }. RoundHouse's key is never in any of it.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { isDeepStrictEqual } = require('util');
const J = require('../jsonedit');
const ports = require('../port');
const O = require('../opentool');

const NAME = 'roundhouse', PLUGIN = `${NAME}@${NAME}`, NEEDS = 32768;
const asJson = t => { try { return JSON.parse(String(t).slice(String(t).search(/[[{]/))); } catch { return null; } };
const bare = p => { let s = String(p || '').replace(/^\\\\\?\\/, ''); try { s = fs.realpathSync.native(s); } catch { /* moved away */ } return s.replace(/[\\/]+$/, ''); };
const same = (a, b) => (process.platform === 'win32' ? bare(a).toLowerCase() === bare(b).toLowerCase() : bare(a) === bare(b));
const roaming = d => d.env.APPDATA || path.join(d.home, 'AppData', 'Roaming');
const local = d => d.env.LOCALAPPDATA || path.join(d.home, 'AppData', 'Local');
const xdg = d => d.env.XDG_CONFIG_HOME || path.join(d.home, '.config');
const perSystem = (d, windows, mac, linux) => path.join(...(d.os === 'windows' ? windows : d.os === 'mac' ? mac : linux));
const server = d => ({ command: d.node, args: [d.script], ...(Object.keys(d.extra).length ? { env: d.extra } : {}) });
const pairs = (d, flag) => Object.entries(d.extra).flatMap(([k, v]) => [flag, `${k}=${v}`]);
const hermesPlugins = d => path.join(d.env.HERMES_HOME || (d.os === 'windows' ? path.join(local(d), 'hermes') : path.join(d.home, '.hermes')), 'plugins');
const USES = 'Its assistant can see, start, stop and ask your local models';

const TOOLS = [
  { id: 'claude-code', name: 'Claude Code', page: 'https://claude.com/product/claude-code', bins: ['claude'], version: ['--version'],
    places: d => (d.os === 'windows' ? [path.join(d.home, '.local', 'bin', 'claude.exe')] : [path.join(d.home, '.local', 'bin', 'claude')]),
    gives: `A panel, a status line and /roundhouse. ${USES}`, made: { plugin: 'integrations/claude-code', market: '.claude-plugin/marketplace.json', mcp: '.mcp.json', live: true }, env: { DISABLE_AUTOUPDATER: '1' },
    add: d => [['plugin', 'marketplace', 'add', d.made], ['plugin', 'install', PLUGIN, '--scope', 'user']],
    remove: () => [['plugin', 'uninstall', PLUGIN, '--scope', 'user'], ['plugin', 'marketplace', 'remove', NAME]],
    list: { args: ['plugin', 'list', '--json'], read: (t, d) => {
      const all = asJson(t); if (!Array.isArray(all)) return null; const p = all.find(x => x.id === PLUGIN && x.scope === 'user'); if (!p) return { on: false };
      return { on: true, theirs: !p.readFromFolder, again: p.enabled === false ? 'It is turned off in Claude Code.' : p.readFromFolder && !same(p.readFromFolder, path.join(d.made, 'integrations', 'claude-code')) ? 'It points to another RoundHouse folder.' : null }; } },
    open: (d, m) => ({ args: [], unset: ['ANTHROPIC_API_KEY', 'CLAUDECODE', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX'],
      env: { ANTHROPIC_BASE_URL: d.url, ANTHROPIC_AUTH_TOKEN: NAME, ANTHROPIC_MODEL: m.name, ANTHROPIC_DEFAULT_OPUS_MODEL: m.name, ANTHROPIC_DEFAULT_SONNET_MODEL: m.name, ANTHROPIC_DEFAULT_HAIKU_MODEL: m.name, CLAUDE_CODE_SUBAGENT_MODEL: m.name, ...(m.context ? { CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(m.context) } : {}) } }) },

  { id: 'codex', name: 'Codex', page: 'https://developers.openai.com/codex', bins: ['codex'], version: ['--version'],
    places: d => (d.os === 'windows' ? [path.join(local(d), 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')] : [path.join(d.home, '.local', 'bin', 'codex')]),
    gives: USES, made: { plugin: 'integrations/codex', market: '.agents/plugins/marketplace.json', mcp: '.mcp.json' },
    add: d => [['plugin', 'marketplace', 'add', d.made], ['plugin', 'add', PLUGIN]],
    remove: () => [['plugin', 'remove', PLUGIN], ['plugin', 'marketplace', 'remove', NAME]],
    list: { args: ['plugin', 'list', '--json'], read: (t, d) => {
      const j = asJson(t); if (!j || !Array.isArray(j.installed)) return null; const p = j.installed.find(x => x.pluginId === PLUGIN); if (!p) return { on: false };
      const s = p.marketplaceSource || {}, ours = readVersion(path.join(d.root, 'integrations', 'codex', '.codex-plugin', 'plugin.json'));
      return { on: true, theirs: s.sourceType !== 'local', again: p.enabled === false ? 'It is turned off in Codex.' : s.sourceType !== 'local' ? null : !same(s.source, d.made) ? 'It points to another RoundHouse folder.' : ours && p.version !== ours ? 'RoundHouse was updated since.' : null }; } },
    open: (d, m) => ({ env: {}, args: [...Object.entries({ model_provider: NAME, [`model_providers.${NAME}.name`]: 'RoundHouse', [`model_providers.${NAME}.base_url`]: `${d.url}/v1`, [`model_providers.${NAME}.wire_api`]: 'responses', ...(m.context ? { model_context_window: m.context } : {}) }).flatMap(([k, v]) => ['-c', `${k}=${v}`]), '-m', m.name] }) },

  { id: 'hermes', name: 'Hermes', page: 'https://hermes-agent.nousresearch.com', bins: ['hermes'],
    places: d => (d.os === 'windows' ? [path.join(local(d), 'hermes', 'bin', 'hermes.exe')] : [path.join(d.home, '.local', 'bin', 'hermes')]),
    gives: `A page, a status bar item, and your models in its model list. ${USES}`,
    folders: [{ from: 'integrations/hermes/roundhouse', to: d => path.join(hermesPlugins(d), NAME) }, { from: 'integrations/hermes/roundhouse-provider', to: d => path.join(hermesPlugins(d), 'model-providers', `${NAME}-provider`) }],   // (the second loads by itself)
    add: () => [['plugins', 'enable', NAME]], remove: () => [['plugins', 'remove', NAME]],
    // its list can start work of its own in Hermes, so it is asked only after a press; until then the folder is looked at
    list: { args: ['plugins', 'list', '--user', '--json'], read: t => { const all = asJson(t); if (!Array.isArray(all)) return null; const p = all.find(x => x.name === NAME); return p ? { on: true, again: p.status === 'enabled' ? null : 'It is turned off in Hermes.' } : { on: false }; } },
    openNeeds: true, open: (d, m) => ({ env: {}, args: ['--provider', NAME, '-m', m.name] }) },

  { id: 'cursor', name: 'Cursor', page: 'https://cursor.com', bins: ['cursor'],
    places: d => perSystemList(d, [path.join(local(d), 'Programs', 'cursor', 'Cursor.exe')], ['/Applications/Cursor.app', path.join(d.home, 'Applications', 'Cursor.app')], []),
    gives: USES, file: { path: d => path.join(d.home, '.cursor', 'mcp.json'), keys: ['mcpServers', NAME], entry: d => ({ type: 'stdio', ...server(d) }) } },

  { id: 'vscode', name: 'VS Code', page: 'https://code.visualstudio.com', bins: ['code'], not: /cursor|windsurf/i, version: ['--version'],
    places: d => perSystemList(d, [local(d) + '\\Programs', d.env.ProgramFiles || 'C:\\Program Files'].map(p => path.join(p, 'Microsoft VS Code', 'bin', 'code.cmd')), ['/Applications', path.join(d.home, 'Applications')].map(p => path.join(p, 'Visual Studio Code.app', 'Contents', 'Resources', 'app', 'bin', 'code')), ['/usr/bin/code', '/snap/bin/code']),
    gives: USES, add: d => [['--add-mcp', JSON.stringify({ name: NAME, type: 'stdio', ...server(d) })]],
    file: { path: d => perSystem(d, [roaming(d), 'Code', 'User', 'mcp.json'], [d.home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json'], [xdg(d), 'Code', 'User', 'mcp.json']), keys: ['servers', NAME], entry: d => ({ type: 'stdio', ...server(d) }) } },

  { id: 'opencode', name: 'OpenCode', page: 'https://opencode.ai', bins: ['opencode'], version: ['--version'],
    places: d => [path.join(d.home, '.opencode', 'bin', d.os === 'windows' ? 'opencode.exe' : 'opencode')], gives: USES,
    add: d => [['mcp', 'add', NAME, '--global', ...pairs(d, '--env'), '--', d.node, d.script]],
    // the names of version 2; version 1 kept its servers directly under "mcp"
    file: { path: d => { const dir = path.join(d.home, '.config', 'opencode'); return ['opencode.jsonc', 'opencode.json'].map(f => path.join(dir, f)).find(f => fs.existsSync(f)) || path.join(dir, 'opencode.json'); },
      keys: ['mcp', 'servers', NAME], alsoKeys: ['mcp', NAME], readOnly: true, entry: d => ({ type: 'local', command: [d.node, d.script], ...(Object.keys(d.extra).length ? { environment: d.extra } : {}) }) } },

  { id: 'gemini', name: 'Gemini CLI', page: 'https://geminicli.com', bins: ['gemini'], version: ['--version'], gives: USES,
    add: d => [['mcp', 'add', '-s', 'user', ...pairs(d, '-e'), NAME, d.node, d.script]], remove: () => [['mcp', 'remove', '-s', 'user', NAME]],
    // "gemini mcp list" starts every server the person has, so the file it documents is read instead
    file: { path: d => path.join(d.home, '.gemini', 'settings.json'), keys: ['mcpServers', NAME], readOnly: true, entry: server } },

  { id: 'goose', name: 'goose', page: 'https://block.github.io/goose', bins: ['goose'], version: ['--version'], notIf: /goose version/i,   // a database tool of the same name says "goose version"
    places: d => [path.join(d.home, '.local', 'bin', d.os === 'windows' ? 'goose.exe' : 'goose')], gives: USES,
    byHand: d => ({ where: 'Put this under "extensions:" in goose\'s config.yaml, or run "goose configure" and add a command-line extension with the same command. To undo it, take the lines out again.',
      text: `  ${NAME}:\n    name: RoundHouse\n    type: stdio\n    enabled: true\n    cmd: ${JSON.stringify(d.node)}\n    args: ${JSON.stringify([d.script])}\n    envs: ${JSON.stringify(d.extra)}\n    timeout: 300` }),
    open: (d, m) => ({ args: ['session'], unset: ['OPENAI_BASE_PATH'], env: { GOOSE_PROVIDER: 'openai', GOOSE_MODEL: m.name, OPENAI_HOST: d.url, OPENAI_API_KEY: NAME, ...(m.context ? { GOOSE_CONTEXT_LIMIT: String(m.context) } : {}) } }) },

  { id: 'zed', name: 'Zed', page: 'https://zed.dev', bins: ['zed', 'zeditor'], not: /[\\/]sbin[\\/]/,   // on Linux, /usr/sbin/zed belongs to a file system
    places: d => perSystemList(d, [path.join(local(d), 'Programs', 'Zed', 'Zed.exe')], ['/Applications/Zed.app'], [path.join(d.home, '.local', 'bin', 'zed')]), gives: USES,
    file: { path: d => path.join(d.os === 'windows' ? path.join(roaming(d), 'Zed') : d.os === 'mac' ? path.join(d.home, '.config', 'zed') : path.join(xdg(d), 'zed'), 'settings.json'), keys: ['context_servers', NAME], entry: d => ({ command: d.node, args: [d.script], env: d.extra }) } },
];
function perSystemList(d, windows, mac, linux) { return d.os === 'windows' ? windows : d.os === 'mac' ? mac : linux; }
function readVersion(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')).version || null; } catch { return null; } }

// ---- a plugin folder copied to where a tool looks for it ----
const MARK = '.roundhouse-copy.json';
function filesOf(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).filter(e => e.name !== MARK && e.name !== '__pycache__' && (e.isDirectory() || e.isFile()))
    .flatMap(e => { const r = rel ? `${rel}/${e.name}` : e.name; return e.isDirectory() ? filesOf(dir, r) : [r]; }).sort();
}
const printOf = (dir, more) => { const s = crypto.createHash('sha256'); for (const f of filesOf(dir)) s.update(`${f}\0`).update(fs.readFileSync(path.join(dir, f))).update('\0'); return s.update(JSON.stringify(more || null)).digest('hex'); };
const markOf = dir => { try { const m = JSON.parse(fs.readFileSync(path.join(dir, MARK), 'utf8')); return m && m.app === NAME && Array.isArray(m.files) ? m : null; } catch { return null; } };
function mayCopy(to) { if (fs.existsSync(to) && !markOf(to)) throw new Error(`There is already a folder at ${to} that RoundHouse did not put there. Move it away first, then connect again.`); }
// files: { 'place in the copy': its bytes }. Only what differs is written, because a tool may be reading the copy.
function putCopy(to, files, print) {
  mayCopy(to); const old = markOf(to), names = Object.keys(files); fs.mkdirSync(to, { recursive: true });
  fs.writeFileSync(path.join(to, MARK), `${JSON.stringify({ app: NAME, print: null, files: [...new Set([...names, ...(old ? old.files : [])])] })}\n`);   // (if this is cut short, all of it can still be taken away)
  for (const f of names) { const file = path.join(to, f); let now = null; try { now = fs.readFileSync(file); } catch { /* new */ } if (now && now.equals(files[f])) continue; fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, files[f]); }
  if (old) drop(to, old.files.filter(f => !names.includes(f)));
  fs.writeFileSync(path.join(to, MARK), `${JSON.stringify({ app: NAME, print, files: names })}\n`);
}
// takes away these files of ours, what Python made of them, and the folders that are empty then; anything else stays
function drop(to, files) {
  const inside = files.map(f => path.resolve(to, f)).filter(f => f.startsWith(path.resolve(to) + path.sep)); const dirs = new Set([path.resolve(to)]);
  for (const f of inside) { fs.rmSync(f, { force: true }); for (let x = path.dirname(f); x.length > path.resolve(to).length; x = path.dirname(x)) dirs.add(x); }
  for (const x of [...dirs].sort((p, q) => q.length - p.length)) { if (files.some(f => /\.py$/.test(f))) fs.rmSync(path.join(x, '__pycache__'), { recursive: true, force: true }); try { fs.rmdirSync(x); } catch { /* not empty, or gone */ } }
}
const takeCopy = to => { const m = markOf(to); if (m) drop(to, [...m.files, MARK]); };
const read = (dir, names) => Object.fromEntries(names.map(f => [f, fs.readFileSync(path.join(dir, f))]));

module.exports = ctx => {
  const P = ctx.platform;
  // ROUNDHOUSE_TOOLS_HOME: a folder that stands for this person's home, with stand-in commands in its bin folder. For
  // tests: with it set nothing outside it is looked at. A test without it finds no tools, so it never meets real ones.
  const TEST = process.env.ROUNDHOUSE_TOOLS_HOME || null, off = !TEST && !!process.env.ROUNDHOUSE_FAKE_NODE;
  const home = TEST || P.HOME, inTest = (...p) => path.join(TEST, ...p);
  const env = TEST ? { ...process.env, HOME: TEST, USERPROFILE: TEST, APPDATA: inTest('Roaming'), LOCALAPPDATA: inTest('Local'), ProgramFiles: inTest('Programs'), XDG_CONFIG_HOME: inTest('.config'),
    CLAUDE_CONFIG_DIR: inTest('.claude'), CODEX_HOME: inTest('.codex'), HERMES_HOME: inTest('.hermes') } : process.env;
  const root = TEST && fs.existsSync(inTest('app')) ? inTest('app') : ctx.ROOT;
  const extra = { ...(ports.toSay() ? { ROUNDHOUSE_PORT: String(ports.toSay()) } : {}), ...(process.env.ROUNDHOUSE_DATA ? { ROUNDHOUSE_DATA: ctx.DATA } : {}) };
  const d = { home, env, os: P.OS, root, node: process.execPath, script: path.join(root, 'scripts', 'mcp.js'), extra, get url() { return `http://${ctx.HOST}:${ctx.PORT}`; } };
  const at = t => ({ ...d, made: path.join(ctx.DATA, 'coding-tools', t.id) });
  const exists = f => { try { fs.accessSync(f); return true; } catch { return false; } };
  const cfg = () => (ctx.config.codingTools && typeof ctx.config.codingTools === 'object' ? ctx.config.codingTools : (ctx.config.codingTools = {}));

  // ---- finding ----
  const ends = P.WIN ? ['.exe', '.cmd', '.bat'] : [''];
  const onPath = name => { for (const e of ends) { const f = TEST ? [inTest('bin', name + e)].find(exists) : P.onPath(name + e); if (f) return f; } return null; };
  function locate(t) {
    if (off) return null;
    for (const b of t.bins) { const f = onPath(b); if (f && !(t.not && t.not.test(f))) return { file: f, word: b }; }
    if (TEST && P.OS === 'mac') return null;                                    // (Mac programs are at fixed places outside a test's home)
    const f = (t.places ? t.places(d) : []).find(p => (!TEST || p.startsWith(TEST)) && exists(p)); return f ? { file: f, word: null } : null;
  }
  const programOf = at => (at && !/\.app$/.test(at.file) ? O.program(at.file, P.OS) : null);

  // ---- asking a tool ----
  const clean = t => String(t || '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
  function run(t, args, ms = 120000) {
    const p = programOf(locate(t)); if (!p) return Promise.reject(new Error(`RoundHouse cannot run ${t.name}'s command safely on this computer.`));
    return new Promise((resolve, reject) => {
      const child = execFile(p.exe, [...p.args, ...args], { env: { ...env, ...p.env, ...(t.env || {}) }, cwd: home, timeout: ms, windowsHide: true, maxBuffer: 8 << 20 }, (e, out, err) => {
        if (!e) return resolve({ out: clean(out), err: clean(err) });
        const said = `${clean(err)}\n${clean(out)}`.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^warning/i.test(l)).slice(-2).join(' ').slice(0, 400);
        reject(new Error(e.killed ? `${t.name} did not finish within ${Math.round(ms / 1000)} seconds.` : `${t.name} says: ${said || e.message.split('\n')[0]}`));
      });
      child.stdin.on('error', () => {}); child.stdin.end();                     // nobody answers a question here
    });
  }

  // ---- connected or not: { state: 'on' | 'again' | 'off' | 'unknown' | 'hand', why, version } ----
  const fromFile = t => {
    const text = J.readFile(t.file.path(d)); if (text == null || !text.replace(/^\uFEFF/, '').trim()) return { on: false };
    const has = J.get(text, t.file.keys) ?? (t.file.alsoKeys ? J.get(text, t.file.alsoKeys) : undefined); if (has === undefined) return { on: false };
    // what we wrote must still be so; what the person added to the entry (turned off, a timeout) is theirs
    const want = t.file.entry(d), had = has && typeof has === 'object' ? has : {};
    const differs = Object.keys(want).some(k => k !== 'type' && !(had[k] === undefined && isDeepStrictEqual(want[k], {})) && !isDeepStrictEqual(had[k], want[k])) || ['env', 'environment'].some(k => want[k] === undefined && had[k] && Object.keys(had[k]).some(x => /^ROUNDHOUSE_/.test(x)));
    return { on: true, again: differs ? 'RoundHouse was moved or updated since.' : null };
  };
  // ---- the ready-made copy of a plugin ----
  const madeWith = () => ({ node: d.node, root: bare(root), extra });
  const madeNow = t => printOf(path.join(root, t.made.plugin), [fs.readFileSync(path.join(root, t.made.market), 'utf8'), madeWith()]);
  function make(t) {
    const files = Object.fromEntries(Object.entries(read(path.join(root, t.made.plugin), filesOf(path.join(root, t.made.plugin)))).map(([f, x]) => [`${t.made.plugin}/${f}`, x]));
    files[t.made.market] = fs.readFileSync(path.join(root, t.made.market));
    const f = `${t.made.plugin}/${t.made.mcp}`, j = JSON.parse(files[f]);
    for (const s of Object.values(j.mcpServers)) {
      if (s.command !== 'node') throw new Error(`This copy of RoundHouse has a plugin for ${t.name} that it does not know how to prepare. Update RoundHouse, then try again.`);
      s.command = d.node; if (Object.keys(extra).length) { s.env = { ...s.env, ...extra }; if (s.env_vars) s.env_vars = s.env_vars.filter(k => !(k in extra)); }
    }
    files[f] = Buffer.from(`${JSON.stringify(j, null, 2)}\n`); putCopy(at(t).made, files, madeNow(t));
  }
  function madeStale(t) {
    if (!t.made || missing(t)) return null; const mark = markOf(at(t).made);
    if (mark && mark.print === madeNow(t) && mark.files.every(f => exists(path.join(at(t).made, f)))) return null;
    if (mark && t.made.live) { make(t); return null; }
    return 'RoundHouse was moved or updated since.';
  }
  const fromFolders = t => { const marks = t.folders.map(x => ({ mark: markOf(x.to(d)), from: path.join(root, x.from) })); if (!marks.some(x => x.mark)) return { on: false }; return { on: true, again: marks.every(x => x.mark && (!exists(x.from) || printOf(x.from) === x.mark.print)) ? null : 'RoundHouse was updated since.' }; };
  async function connection(t, asked) {
    if (t.byHand) return { state: 'hand' };
    let r;
    try {
      r = t.folders ? fromFolders(t) : t.file ? fromFile(t) : null;
      if (t.list && (!r || (asked && r.on))) { const said = t.list.read((await run(t, t.list.args)).out, at(t)); if (!said) throw new Error(`${t.name} answered in a way RoundHouse could not read.`); r = { on: said.on, again: said.again || (r && r.again) || (said.on && !said.theirs ? madeStale(t) : null) }; }
    } catch (e) { return { state: 'unknown', why: e instanceof J.Refused ? `Its settings file has ${e.message}.` : e.message }; }
    return r.on ? { state: r.again ? 'again' : 'on', why: r.again || null } : { state: 'off' };
  }
  const versions = new Map();
  async function version(t, at) {
    if (!t.version) return null;
    let key = at.file; try { key += fs.statSync(at.file).mtimeMs; } catch { /* unknown */ }
    if (!versions.has(key)) versions.set(key, await run(t, t.version, 15000).then(r => (t.notIf && t.notIf.test(r.out + r.err) ? { other: true } : { text: ((r.out || r.err).match(/\d+\.\d+(?:\.\d+)?[\w.-]*/) || [null])[0] })).catch(() => ({ text: null })));
    return versions.get(key);
  }
  const seen = new Map();                                                       // id -> { at, now, busy }
  function look(t, { fresh = false, asked = false } = {}) {
    const s = seen.get(t.id); if (s && s.busy) return fresh ? s.busy.then(() => look(t, { fresh, asked })) : s.busy; if (s && !fresh && Date.now() - s.at < 30000) return Promise.resolve(s.now);
    const place = locate(t); if (!place) { seen.delete(t.id); return Promise.resolve(null); }
    const busy = (async () => { const [c, v] = await Promise.all([connection(t, asked), version(t, place)]); const now = { ...c, version: v && v.text, other: !!(v && v.other) }; seen.set(t.id, { at: Date.now(), now }); return now; })();
    seen.set(t.id, { ...(s || { at: 0, now: null }), busy }); return busy;
  }

  // ---- what connecting does, in words, before it is done ----
  const line = (t, args) => { try { return O.commandText({ os: P.OS, exe: (locate(t) || {}).word || t.bins[0], args }); } catch { return `${t.bins[0]} ${args.join(' ')}`; } };
  const missing = t => { const need = t.made ? [`${t.made.plugin}/${t.made.mcp}`, t.made.market] : t.folders ? t.folders.map(x => x.from) : null; return need ? (need.every(n => exists(path.join(root, n))) ? null : `This copy of RoundHouse does not bring its part for ${t.name} yet. Update RoundHouse, then try again.`) : exists(d.script) ? null : 'This copy of RoundHouse does not bring its MCP server yet. Update RoundHouse, then try again.'; };
  const byFile = t => !!t.file && !t.file.readOnly && !(t.add && programOf(locate(t)));
  function plan(t) {
    if (t.byHand) return { hand: t.byHand(d) };
    const own = t.made || t.folders; const what = own ? `RoundHouse's plugin for ${t.name}` : 'One MCP server named roundhouse. It runs this copy of RoundHouse with its own Node';
    const file = t.file && t.file.path(d);
    return { what, copies: t.made ? 'RoundHouse writes a copy of the plugin, ready to use with its own Node, to:' : t.folders ? 'RoundHouse copies two folders to:' : null, where: t.folders ? t.folders.map(x => x.to(d)).join('\n') : t.made ? at(t).made : file, runs: byFile(t) ? [] : t.add(at(t)).map(a => line(t, a)), edits: byFile(t) ? file : null, backup: byFile(t) && exists(file) ? path.basename(J.backupOf(file)) : null,
      undo: t.remove ? t.remove(d).map(a => line(t, a)) : [], undoEdits: t.remove ? null : file, undoFolders: t.made ? [at(t).made] : (t.folders || []).slice(1).map(x => x.to(d)), entry: own ? null : JSON.stringify({ [NAME]: t.file.entry(d) }, null, 2),
      note: (t.folders || t.id === 'claude-code') && Object.keys(extra).length ? `This copy of RoundHouse does not use the usual ${extra.ROUNDHOUSE_DATA ? 'data folder' : 'port'}. ${t.name} shows its panel only when started with ${Object.keys(extra).join(' and ')} set to the same.` : null };
  }

  // ---- connecting and disconnecting, one at a time ----
  let last = Promise.resolve(); const oneByOne = fn => { const p = last.then(fn); last = p.catch(() => {}); return p; };
  const words = e => (e instanceof J.Refused ? `RoundHouse left the settings file alone, because it has ${e.message}.` : e.code === 'EACCES' || e.code === 'EPERM' ? `The system did not allow the change: ${e.message}` : e.message);
  function takeEntry(t) {
    const file = t.file.path(d), made = (cfg()[t.id] || {}).made || {};
    if (J.readFile(file) == null) return;
    J.editFile(file, text => {
      for (const keys of [t.file.keys, t.file.alsoKeys].filter(Boolean)) { if (J.get(text, keys) === undefined) continue; text = J.remove(text, keys);
        for (let n = keys.length - 1; n > (made.groups ?? 99); n--) { const g = J.get(text, keys.slice(0, n)); if (g && !Object.keys(g).length) text = J.remove(text, keys.slice(0, n)); } }
      return text;
    });
    if (made.file) { let left = null; try { left = J.get(J.readFile(file), []); } catch { /* keep it */ } if (left && !Object.keys(left).length) fs.unlinkSync(file); }
  }
  function putEntry(t) {
    const file = t.file.path(d); const text = J.readFile(file); const old = (cfg()[t.id] || {}).made; let groups = 0;
    if (text && text.replace(/^\uFEFF/, '').trim()) while (groups < t.file.keys.length - 1 && J.get(text, t.file.keys.slice(0, groups + 1)) !== undefined) groups++;
    J.editFile(file, x => J.set(x, t.file.keys, t.file.entry(d)));
    cfg()[t.id] = { made: text != null && J.get(text, t.file.keys) !== undefined && old ? old : { file: text == null, groups } }; ctx.saveConfig();
  }
  const copiesOf = t => (t.made ? [at(t).made] : (t.folders || []).map(x => x.to(d))), takeCopies = t => { for (const to of copiesOf(t)) takeCopy(to); };
  const undo = async t => { const said = []; for (const a of t.remove ? t.remove(d) : []) await run(t, a, 300000).catch(e => said.push(e.message)); return said; };
  async function connect(t) {
    const no = missing(t); if (no) throw new Error(no);
    const had = copiesOf(t).some(to => markOf(to));
    const was = await look(t, { fresh: true, asked: true });
    if (was && was.state === 'again' && !t.folders && t.remove) await undo(t);
    if (was && was.state === 'again' && !t.remove && !byFile(t)) takeEntry(t);
    if (byFile(t)) putEntry(t);
    else {
      for (const x of t.folders || []) mayCopy(x.to(d));
      try {
        if (t.made) make(t);
        for (const x of t.folders || []) { const from = path.join(root, x.from); putCopy(x.to(d), read(from, filesOf(from)), printOf(from)); }
        for (const a of t.add(at(t))) await run(t, a, 300000);
      } catch (e) { if (!had && (t.made || t.folders)) { await undo(t); takeCopies(t); } throw e; }   // nothing half done is left
    }
    let now; for (let k = 0; k < 10; k++) { now = await look(t, { fresh: true, asked: true }); if (now && now.state === 'on') break; if (!t.file || byFile(t)) break; await new Promise(r => setTimeout(r, 500)); }   // an editor that is open writes the file a moment later
    if (!now || now.state !== 'on') throw new Error(`${t.name} did not report an error, but it does not list RoundHouse as connected. ${(now && now.why) || 'Open it once, then try again.'}`);
  }
  async function disconnect(t) {
    const said = await undo(t); if (t.file && !t.remove) takeEntry(t);
    if (t.folders && markOf(t.folders[0].to(d))) throw new Error(said[0] || `${t.name} did not remove the plugin.`);
    if (t.folders) takeCopies(t);
    const now = await look(t, { fresh: true, asked: true });
    if (now && now.state !== 'off') throw new Error(said[0] || now.why || `${t.name} still lists RoundHouse.`);
    if (t.made) takeCopies(t);
    delete cfg()[t.id]; ctx.saveConfig();
  }

  // ---- opening one with a local model, for one session ----
  const contextOf = i => { const r = i.reported && i.reported.context, a = i.asked && i.asked.context; const n = r != null && a != null && i.reported.parallel > 1 && r * i.reported.parallel === a ? a : r != null ? r : a; return typeof n === 'number' && n > 0 ? n : null; };
  const noWindow = () => (TEST ? null : O.whyNoWindow({ os: P.OS, env, wsl: P.WSL, onPath: P.onPath }));
  function session(t, body) {
    if (!t.open) throw new Error(`${t.name} cannot use another model for one session only.`);
    const i = ctx.runner.get(String(body.instance || '')); if (!i || i.status !== 'ready') throw new Error('That model is not running any more. Start it, then try again.');
    return t.open(d, { name: i.alias, context: contextOf(i) });
  }
  const command = (t, body) => { const s = session(t, body), at = locate(t); return O.commandText({ os: P.OS, exe: at.word || at.file, args: s.args, env: s.env, unset: (s.unset || []).filter(k => process.env[k]) }); };
  async function openTool(t, body) {
    const s = session(t, body), p = programOf(locate(t)), folder = String(body.folder || '');
    if (!p) throw new Error(`RoundHouse cannot start ${t.name} itself on this computer. Copy the command instead.`);
    const why = noWindow(); if (why) throw new Error(why);
    let ok = false; try { ok = path.isAbsolute(folder) && fs.statSync(folder).isDirectory(); } catch { /* not there */ } if (!ok) throw new Error('That folder is not there. Choose another one.');
    if (t.openNeeds && (await look(t) || {}).state !== 'on') throw new Error(`Connect ${t.name} first: its plugin is what lets it use RoundHouse's models.`);
    await O.open({ name: t.name, exe: p.exe, args: [...p.args, ...s.args], env: { ...p.env, ...s.env }, unset: s.unset || [], cwd: folder }, { os: P.OS, env, dir: path.join(ctx.DATA, 'codingtools'), onPath: P.onPath, direct: !!TEST });
  }

  const shown = t => {
    const at = locate(t), now = at && (seen.get(t.id) || {}).now; const there = !!at && !(now && now.other);
    return { id: t.id, name: t.name, page: t.page, found: there, gives: t.gives, ...(there ? { file: at.file, state: now ? now.state : null, why: now ? now.why || null : null, version: now ? now.version : null, plan: plan(t), missing: t.byHand ? null : missing(t), open: !!t.open, openNeeds: !!t.openNeeds } : {}) };
  };
  const answer = () => ({ tools: TOOLS.map(shown), needs: NEEDS, noWindow: noWindow() });

  return {
    // a copy that a tool reads in place follows this RoundHouse: its version, its folder and its Node
    ready: () => { for (const t of TOOLS) if (!off && t.made && t.made.live && markOf(at(t).made)) try { madeStale(t); } catch (e) { console.error(`The plugin for ${t.name} could not be brought up to date: ${e.message}`); } },
    api: async ({ p, M, body, url, res }) => {
      if (p[0] !== 'codingtools') return false;
      if (M === 'GET') {
        const ask = Promise.all(TOOLS.map(t => look(t, { fresh: url.searchParams.has('fresh'), asked: url.searchParams.has('fresh') }))); ask.catch(() => {});
        if (url.searchParams.has('wait')) await ask;
        ctx.send(res, 200, answer()); return true;
      }
      const t = TOOLS.find(x => x.id === body.id); if (!t || !locate(t)) { ctx.fail(res, 404, 'That tool is not on this computer.'); return true; }
      try {
        if (p[1] === 'command') { ctx.send(res, 200, { command: command(t, body) }); return true; }
        if (p[1] === 'open') { await openTool(t, body); ctx.send(res, 200, { ok: true }); return true; }
        if (t.byHand || !['connect', 'disconnect'].includes(p[1])) { ctx.fail(res, 400, 'RoundHouse cannot do that for this tool.'); return true; }
        await oneByOne(() => (p[1] === 'connect' ? connect(t) : disconnect(t)));
        ctx.send(res, 200, answer());
      } catch (e) { await look(t, { fresh: true }).catch(() => {}); ctx.fail(res, 409, words(e)); }
      return true;
    },
  };
};
module.exports.TOOLS = TOOLS;
