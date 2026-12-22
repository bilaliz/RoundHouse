'use strict';
// What RoundHouse reads from a Mac. The text of each program is laid out as that program's own source or manual lays it
// out (named beside each), so the reading is tested on every system. The last tests read the real thing, on a Mac only.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const M = require('../../lib/mac');
const H = require('../../lib/hardware')._test;
const platform = require('../../lib/platform');
const GB = 1024 ** 3;

test('memory: what the programs hold, plus wired and compressed; the file cache counts as free', () => {
  // the lines and their widths are those of Apple's system_cmds, vm_stat/vm_stat.c
  const line = (k, n) => `${`${k}:`.padEnd(30)}${String(n).padStart(16)}.`;
  const text = ['Mach Virtual Memory Statistics: (page size of 16384 bytes)', line('Pages free', 10000), line('Pages active', 400000), line('Pages inactive', 380000), line('Pages speculative', 5000), line('Pages throttled', 0),
    line('Pages wired down', 131072), line('Pages purgeable', 6144), `${'"Translation faults":'.padEnd(30)}${'2000000000'.padStart(16)}.`, line('File-backed pages', 300000), line('Anonymous pages', 268288), line('Pages stored in compressor', 500000), line('Pages occupied by compressor', 65536)].join('\n');
  assert.deepStrictEqual(M.parseVmStat(text, 16 * GB), { usedMb: (268288 - 6144 + 131072 + 65536) / 64, freeMb: 16384 - (268288 - 6144 + 131072 + 65536) / 64 });
  assert.strictEqual(M.parseVmStat('', 16 * GB), null); assert.strictEqual(M.parseVmStat('Mach Virtual Memory Statistics: (page size of 16384 bytes)\n', 16 * GB), null, 'half an answer is none');
});

test("the share of the memory a Mac's graphics may use, and a limit the person set", () => {
  assert.strictEqual(M.gpuShareMb(32768), 21845, 'llama.cpp on a 32 GB Mac prints 21845.34 MB (ggml-org/llama.cpp issue 3606)');
  assert.deepStrictEqual([16, 36, 64].map(g => Math.floor(M.gpuShareMb(g * 1024) / 102.4) / 10), [10.6, 27, 48]);
  assert.strictEqual(M.gpuShareMb(65536, 57344), 57344); assert.strictEqual(M.gpuShareMb(16384, 99999), 16384, 'never more than there is');
  const c = H.appleCard('Apple M4 Max', 65536, 0); assert.deepStrictEqual(c, { vendor: 'apple', name: 'Apple M4 Max', vramMb: 49152, unified: true });
});

test('how busy the graphics are, from ioreg; a name that is missing is left out', () => {
  // read on an M3 Pro by the syswatch project (syswatch 0.2.2, src/collect/gpu.rs)
  const t = '    "PerformanceStatistics" = {"In use system memory (driver)"=0,"Alloc system memory"=16749051904,"Tiler Utilization %"=7,"recoveryCount"=0,"lastRecoveryTime"=0,"Renderer Utilization %"=11,"TiledSceneBytes"=1441792,"Device Utilization %"=16,"SplitSceneCount"=0,"Allocated PB Size"=89915392,"In use system memory"=568164352}';
  assert.deepStrictEqual(M.parseIoreg(t), { util: 16, usedMb: 542 });
  assert.deepStrictEqual(M.parseIoreg('"PerformanceStatistics" = {"Device Utilization %"=3}'), { util: 3, usedMb: null });
  assert.strictEqual(M.parseIoreg('"PerformanceStatistics" = {}'), null); assert.strictEqual(M.parseIoreg(''), null);
});

test('processes from ps: a path with spaces, a day of one digit, a process that has ended', () => {
  // lstart is strftime "%c" in the C locale (Apple's adv_cmds, ps/print.c)
  const l = M.parsePs('    1     0     1 Ss   Mon Dec 21 08:00:01 2026     /sbin/launchd\n  812     1   812 S+   Fri Dec  4 10:11:12 2026     /Applications/LM Studio.app/Contents/MacOS/LM Studio\n  900   812   812 Z    Mon Dec 21 10:11:13 2026     (node)\nnot a line\n');
  assert.deepStrictEqual(l.map(p => [p.pid, p.ppid, p.pgrp, p.state, p.name]), [[1, 0, 1, 'S', 'launchd'], [812, 1, 812, 'S', 'LM Studio'], [900, 812, 812, 'Z', '(node)']]);
  assert.strictEqual(l[1].file, '/Applications/LM Studio.app/Contents/MacOS/LM Studio'); assert.strictEqual(l[1].created, new Date(2026, 11, 4, 10, 11, 12).getTime());
  assert.deepStrictEqual([...M.parseCommands('  812 /opt/x/llama-server -m /m/a b.gguf\n    1 /sbin/launchd\n')], [[812, '/opt/x/llama-server -m /m/a b.gguf'], [1, '/sbin/launchd']]);
  assert.deepStrictEqual([...M.parseRss('  812 1048576\n  1 2048\n\n')], [[812, 1024], [1, 2]]);
});

test('who listens on a port, from lsof', () => {
  // "OUTPUT FOR OTHER PROGRAMS" in lsof(8): one field on a line, p = process, f = file, n = name
  assert.deepStrictEqual(M.parseLsof('p812\nf23\nn127.0.0.1:7777\nf24\nn[::1]:7777\np900\nf5\nn*:11434\n'), [{ pid: 812, host: '127.0.0.1', port: 7777 }, { pid: 812, host: '::1', port: 7777 }, { pid: 900, host: '*', port: 11434 }]);
  assert.deepStrictEqual(M.parseLsof(''), []);
});

test("Apple's stand-ins for git and python3 are not counted as found until the tools are there", () => {
  assert.strictEqual(M.isStub('/usr/bin/git', null), true); assert.strictEqual(M.isStub('/usr/bin/python3', null), true); assert.strictEqual(M.isStub('/usr/bin/make', null), true);
  assert.strictEqual(M.isStub('/usr/bin/git', '/Library/Developer/CommandLineTools'), false);
  assert.strictEqual(M.isStub('/usr/bin/curl', null), false, 'curl is a part of macOS'); assert.strictEqual(M.isStub('/opt/homebrew/bin/git', null), false);
});

test('what an install may ask for on a Mac: nothing as root, and only names RoundHouse has', () => {
  const no = { tools: false, has: () => false };
  assert.strictEqual(M.packages('X', ['git', 'curl'], { tools: true, has: () => false }), null);
  const p = M.packages('X', ['build-essential', 'git', 'curl'], no); assert.strictEqual(p.cmd, 'xcode-select --install'); assert.deepStrictEqual(p.names, ['build-essential', 'git']); assert.match(p.say, /macOS opens a window of its own/);
  assert.strictEqual(M.packages('X', ['git'], { tools: false, has: n => n === 'git' }), null, "Homebrew's git will do");
  assert.match(M.packages('X', ['git-lfs'], no).why, /not one of the things RoundHouse installs on macOS/); assert.match(M.packages('X', ['constructor'], no).why, /constructor/);
});

test('Node made for Intel on Apple silicon: engines are chosen for the Mac, not for Node', () => {
  assert.strictEqual(M.archOf('x64', 'VirtualApple @ 2.50GHz processor'), 'arm64'); assert.strictEqual(M.archOf('x64', 'Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz'), 'x64'); assert.strictEqual(M.archOf('arm64', 'Apple M1'), 'arm64');
});

test('too old a macOS, and versions compared as numbers', () => {
  const at = macos => M.whyNot('X', { macos: '15' }, { arch: 'arm64', macos });
  assert.match(at('14.7.1'), /needs macOS 15 or newer, and this Mac has 14\.7\.1/); assert.strictEqual(at('15'), null); assert.strictEqual(at('26.0'), null); assert.strictEqual(at(null), null);
  assert.match(M.whyNot('X', { macos: '13.3' }, { arch: 'arm64', macos: '13.2.1' }), /13\.3 or newer/); assert.strictEqual(M.whyNot('X', { macos: '9' }, { macos: '10.15' }), null);
});

test('why a program does not start is said only when macOS says it', () => {
  assert.match(M.signatureWhy('/x/y: code object is not signed at all\nIn architecture: arm64', 'X'), /not signed by its maker/);
  assert.match(M.signatureWhy('/x/y: invalid signature (code or signature have been modified)', 'X'), /signature does not match/); assert.strictEqual(M.signatureWhy('', 'X'), null);
  // a script has no signature and needs none, so none is asked about (the first bytes are from Apple's mach-o/loader.h and fat.h)
  const f = path.join(process.env.ROUNDHOUSE_DATA, 'x'); fs.mkdirSync(path.dirname(f), { recursive: true });
  for (const [hex, is] of [['cffaedfe0c000001', true], ['cafebabe00000002', true], [Buffer.from('#!/bin/sh\n').toString('hex'), false], ['', false]]) { fs.writeFileSync(f, Buffer.from(hex, 'hex')); assert.strictEqual(M.isMachO(f), is, hex); }
});

test('the launch agent: every value is written as text, whatever is in it', () => {
  const p = M.agentPlist({ args: ['/bin/bash', '/Users/a & b/<x>/RoundHouse.command'], env: { ROUNDHOUSE_PORT: 7778 }, cwd: '/Users/a & b/<x>' });
  assert.match(p, /<string>\/Users\/a &amp; b\/&lt;x&gt;\/RoundHouse\.command<\/string>/); assert.match(p, /<key>ROUNDHOUSE_PORT<\/key>\n\s*<string>7778<\/string>/); assert.match(p, /<key>RunAtLoad<\/key>\s*<true\/>/); assert.match(p, /<key>AbandonProcessGroup<\/key>\s*<true\/>/);
  assert.doesNotMatch(p, /KeepAlive|UserName|sudo/);
});

test('starting at sign-in on a Mac: the launch agent is written for this copy and its settings, and taken away again', async () => {
  const dir = path.join(process.env.ROUNDHOUSE_DATA, 'agents'); let sent;
  const ctx = { platform: { ...platform, WIN: false, MAC: true, OS: 'mac' }, ROOT: '/Users/user/RoundHouse', DATA: process.env.ROUNDHOUSE_DATA, PORT: 7777, config: { autostart: { startupDir: dir } }, saveConfig() {}, manifestOf: () => null, lib: () => ({ models: [] }), runner: { list: () => [] },
    send: (r, code, o) => { sent = { code, ...o }; } };
  const A = require('../../lib/features/autostart')(ctx); const set = body => A.api({ p: ['autostart', 'signin'], M: 'POST', body, res: null });
  await set({ on: true, mode: 'hidden' }); assert.strictEqual(sent.code, 200, sent.error); assert.strictEqual(sent.signIn.on, true); assert.strictEqual(sent.tray.available, false);
  const file = path.join(dir, 'io.roundhouse.start.plist'); const args = () => [...fs.readFileSync(file, 'utf8').match(/<array>([^]*?)<\/array>/)[1].matchAll(/<string>(.*?)<\/string>/g)].map(m => m[1].replace(/\\/g, '/'));
  assert.deepStrictEqual(args(), ['/bin/bash', '/Users/user/RoundHouse/RoundHouse.command', '--no-window']);
  await set({ mode: 'window' }); assert.deepStrictEqual(args().length, 2);
  await set({ on: false }); assert.ok(!fs.existsSync(file));
});

test('a Python environment on a Mac is made by uv from start to end, never with a Python found on the computer', () => {
  const { macSteps } = require('../../lib/pyenv'); const dir = path.join(process.env.ROUNDHOUSE_DATA, 'env'); fs.mkdirSync(dir, { recursive: true }); const venv = path.join(dir, '.venv');
  fs.writeFileSync(path.join(dir, 'requirements.txt'), 'x\n'); let s = macSteps(dir);
  assert.strictEqual(s.sync, null); assert.deepStrictEqual(s.pip[0], ['venv', '--seed', '--python', '3.12', venv]); assert.deepStrictEqual(s.pip[1].slice(0, 3), ['pip', 'install', '--python']); assert.deepStrictEqual(s.pip[1].slice(-2), ['-r', path.join(dir, 'requirements.txt')]);
  fs.writeFileSync(path.join(dir, 'pyproject.toml'), '[project]\nrequires-python = ">=3.11"\ndependencies = [\n  "a==1",\n]\n'); fs.writeFileSync(path.join(dir, 'uv.lock'), ''); s = macSteps(dir);
  assert.deepStrictEqual(s.sync, ['sync', '--frozen', '--no-dev']); assert.deepStrictEqual(s.pip[0], ['venv', '--seed', venv], 'uv reads the version from the project');
});

test('a program macOS does not start: the check says the signature, the macOS or the processor, not just "it crashes"', async () => {
  const IC = require('../../lib/installcheck'); const real = M.signature;
  const m = { id: 'sig', name: 'Sig', help: [['-e', 'process.exit(0)']] }; const none = path.join(process.env.ROUNDHOUSE_DATA, 'no-program'); fs.writeFileSync(none, '#!/bin/sh\nkill -9 $$\n', { mode: 0o755 });   // ended without a word, as macOS does it (on Windows: no program at all)
  try { M.signature = async (f, name) => M.signatureWhy(`${f}: code object is not signed at all`, name);
    const v = await IC.prove(m, none); assert.strictEqual(v.ok, false); assert.match(v.why, /^Sig is not signed by its maker/);
    assert.strictEqual((await IC.prove(m, process.execPath)).ok, true, 'a program that runs is not asked about');
  } finally { M.signature = real; }
  // Apple's dyld, dyld/Loader.cpp: "Symbol not found: …\n  Referenced from: <…> … (built for macOS … which is newer than running OS)"
  const newer = IC.judge({ code: -1, signal: 'SIGABRT', text: 'dyld[501]: Symbol not found: _cblas_sgemm\n  Referenced from: <0A1B> /Users/user/x/sd-server (built for macOS 26.0 which is newer than running OS)\n  Expected in:     <0C> /usr/lib/libx.dylib' });
  assert.deepStrictEqual([newer.state, newer.missing.say], ['broken', 'it is made for macOS 26.0, which is newer than this Mac has']);
  const dylib = IC.judge({ code: -1, signal: 'SIGABRT', text: 'dyld[501]: Library not loaded: @rpath/libomp.dylib\n  Referenced from: <0A1B> /Users/user/x/colibri' }); assert.strictEqual(dylib.missing.say, 'the library libomp.dylib is missing');
  assert.match(IC.judge({ code: -1, text: '', error: 'spawn Unknown system error -86' }).missing.say, /another kind of processor/);
});

test('the folder window: a path, closed without a choice, or not possible here', () => {
  assert.deepStrictEqual(M.chosen(0, '/Users/user/My Models/\n', ''), { path: '/Users/user/My Models' }); assert.deepStrictEqual(M.chosen(0, '/\n', ''), { path: '/' });
  assert.deepStrictEqual(M.chosen(1, '', '0:30: execution error: User canceled. (-128)\n'), { path: null, manual: false }); assert.deepStrictEqual(M.chosen(1, '', 'execution error: No user interaction allowed. (-1713)\n'), { path: null, manual: true });
});

test("an Intel Mac's cards, from system_profiler's names", () => {
  const l = H.macList({ SPDisplaysDataType: [{ sppci_model: 'AMD Radeon Pro 5500M', spdisplays_vendor: 'sppci_vendor_amd', spdisplays_vram: '8 GB' }, { sppci_model: 'Intel UHD Graphics 630', spdisplays_vendor: 'Intel', spdisplays_vram_shared: '1536 MB' }, {}] });
  assert.deepStrictEqual(l.map(c => [c.vendor, c.vramMb, !!c.unified]), [['amd', 8192, false], ['intel', 1536, true]]); assert.deepStrictEqual(H.macList({}), []);
});

// ---- on a real Mac ----
const skip = process.platform !== 'darwin' && 'macOS only';
test('this Mac is read as it is: its memory, its version, its tools, this program and the port it listens on', { skip }, async t => {
  const m = M.memory(); assert.ok(m && m.usedMb > 100 && m.freeMb >= 0 && m.usedMb + m.freeMb <= os.totalmem() / 1048576 + 1, JSON.stringify(m)); assert.match(M.version(), /^\d+(\.\d+)*$/);
  const me = M.psTable().find(p => p.pid === process.pid); assert.ok(me, 'this process is listed'); assert.ok(Math.abs(me.created - (Date.now() - process.uptime() * 1000)) < 5000, 'with the time it began'); assert.ok(M.rss().get(process.pid) > 10);
  const all = M.programs(); assert.match(all.get(process.pid).cmd, /mac\.test\.js/); assert.ok(path.isAbsolute(all.get(process.pid).exe), 'the program by its whole path');
  const s = net.createServer().listen(0, '127.0.0.1'); await new Promise(r => s.once('listening', r)); t.after(() => s.close());
  assert.deepStrictEqual(await platform.listeners(s.address().port), [process.pid]);
  assert.strictEqual(typeof await M.wiredLimit(), 'number'); const dir = M.toolsDir(); assert.ok(dir === null || fs.existsSync(path.join(dir, 'usr', 'bin', 'git')), String(dir));
  assert.strictEqual(await M.signature(process.execPath, 'Node'), null, 'a signed program has nothing wrong with it');
});
