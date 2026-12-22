'use strict';
// What is run behind a tool's name, the command to paste, and what a new window gets (lib/opentool.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const O = require('../../lib/opentool');
const HARD = ['a b', "it's", '"q"', 'a & calc', '%PATH%', '$HOME `id` $(id)', 'x;y|z>w', 'é’‘', 'a\\', '--flag', '', '!x^', '*'];

test('the .cmd files on the PATH in Windows: the program they name, never cmd.exe', () => {
  const dir = 'C:\\t t', has = () => true; const at = (text, exists = has) => O.behindCmd(`${dir}\\x.cmd`, { node: 'NODE', read: () => text, exists });
  const base = p => p && { ...p, exe: p.exe.replace(/\\/g, '/').split('/').pop(), args: p.args.map(a => a.replace(/\\/g, '/').split('/').pop()) };
  assert.deepEqual(base(at('@ECHO off\r\n"%dp0%\\node_modules\\x\\bin\\x.exe"   %*\r\n')), { exe: 'x.exe', args: [], env: {} });
  assert.deepEqual(base(at('IF EXIST "%dp0%\\node.exe" (\r\n)\r\nendLocal & "%_prog%"  "%dp0%\\node_modules\\x\\cli.js" %*')), { exe: 'NODE', args: ['cli.js'], env: {} });
  assert.deepEqual(base(at('set ELECTRON_RUN_AS_NODE=1\r\n"%~dp0..\\Code.exe" "%~dp0..\\resources\\app\\out\\cli.js" %*')), { exe: 'Code.exe', args: ['cli.js'], env: { ELECTRON_RUN_AS_NODE: '1' } });
  for (const t of ['echo hi', 'python "%~dp0x.py" %*', '"%~dp0x.bat" %*', '']) assert.equal(at(t), null, t); assert.equal(at('"%dp0%\\x.exe" %*', () => false), null, 'gone');
  assert.equal(O.program('C:\\x\\x.bat', 'windows', { read: () => 'call y %*' }), null); assert.deepEqual(O.program('/b/x', 'linux'), { exe: '/b/x', args: [], env: {} });
});

const PRINT = 'console.log(JSON.stringify([process.argv.slice(1), process.env.RH_T]))';
test('the command to paste gives the tool exactly these words, in this system\'s own shell', () => {
  const win = process.platform === 'win32', words = win ? HARD.filter(w => !/"/.test(w) && w !== '') : HARD;   // (PowerShell 5 loses " and empty words itself; no tool here is given one)
  const text = O.commandText({ os: win ? 'windows' : 'linux', exe: process.execPath, args: ['-e', PRINT, '--', ...words], env: { RH_T: "a 'b' $x" } });
  const out = win ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(`[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${text}`, 'utf16le').toString('base64')], { encoding: 'utf8' }) : execFileSync('/bin/sh', ['-c', text], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out), [words, "a 'b' $x"]);
});
test('a line break never gets into a command', () => { for (const s of ['a\nb', 'a\rb', '\u0000']) for (const o of ['windows', 'linux']) assert.throws(() => O.commandText({ os: o, exe: 'x', args: [s] }), /cannot be used/); });

test('a window is opened with the words as a list; where there is none, it says so', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rh win ' ")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); const job = path.join(dir, 'open-1.json');
  const w = O.windowFor({ os: 'windows', env: { SystemRoot: 'C:\\W' }, node: 'C:\\n o\\node.exe', job }); assert.match(w.exe, /^C:\\W\\System32\\.*powershell\.exe$/); assert.deepEqual([w.env.RH_NODE, w.env.RH_JOB], ['C:\\n o\\node.exe', job]); assert.ok(!w.args.join(' ').includes('n o'), 'no path is in the script');
  const l = O.windowFor({ os: 'linux', env: {}, node: '/n', job, onPath: n => (n === 'konsole' ? '/usr/bin/konsole' : null) }); assert.equal(l.exe, '/usr/bin/konsole'); assert.equal(l.args[0], '-e'); assert.equal(l.args[3], job);
  const m = O.windowFor({ os: 'mac', env: {}, node: "/n o'de", job }); assert.deepEqual(m.args, ['-a', 'Terminal', `${job}.command`]); assert.match(fs.readFileSync(m.args[2], 'utf8'), /^#!\/bin\/sh\nexec '\/n o'\\''de' /);
  const why = x => O.whyNoWindow({ env: {}, onPath: () => null, ...x }); assert.match(why({ os: 'mac', env: { SSH_TTY: '1' } }), /SSH/); assert.match(why({ os: 'linux' }), /no desktop/); assert.match(why({ os: 'linux', env: { DISPLAY: ':0' } }), /no terminal/); assert.equal(why({ os: 'linux', env: { DISPLAY: ':0' }, onPath: () => '/x' }), null); assert.equal(why({ os: 'windows' }), null);
});

test('the tool list: every entry is whole, and no key is in anything it adds', () => {
  const { TOOLS } = require('../../lib/features/codingtoolspage'); assert.equal(new Set(TOOLS.map(t => t.id)).size, TOOLS.length); assert.deepEqual(TOOLS.map(t => t.name), ['Claude Code', 'Codex', 'Hermes', 'Cursor', 'VS Code', 'OpenCode', 'Gemini CLI', 'goose', 'Zed']);
  for (const os0 of ['windows', 'mac', 'linux']) for (const t of TOOLS) {
    const d = { home: '/h', env: {}, os: os0, root: '/r', node: '/n', script: '/r/scripts/mcp.js', extra: {}, url: 'http://127.0.0.1:7777' };
    assert.match(t.page, /^https:\/\//); assert.ok(t.gives && t.bins.length); assert.ok(t.byHand || t.file || t.list, `${t.name} can be asked`); assert.ok(t.byHand || t.add || t.file, `${t.name} can be connected`); assert.ok(t.byHand || t.remove || t.file, `${t.name} can be disconnected`);
    const all = JSON.stringify([t.places && t.places(d), t.add && t.add(d), t.remove && t.remove(d), t.file && [t.file.path(d), t.file.entry(d)], t.byHand && t.byHand(d), t.open && t.open(d, { name: 'm', context: 9 })]); assert.doesNotMatch(all, /launch\.key|X-RoundHouse|ROUNDHOUSE_(PORT|DATA)/);
  }
});
