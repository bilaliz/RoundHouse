// What RoundHouse needs to know about a Mac, and how it reads it. Everything that reads text a macOS program printed is a
// plain function of that text, so it is tested on every system with text from Apple's own sources and documents.
//
// Nothing here ever runs as root, and nothing changes a protection of macOS. Three facts it rests on:
//   - Apple silicon runs no arm64 program without a signature; the one the compiler adds by itself (ad hoc) is enough.
//     Intel programs have no such rule (Apple, macOS Big Sur 11.0.1 Universal Apps release notes).
//   - The quarantine mark that makes Gatekeeper ask is put on a file by the program that downloads it, when that program
//     says so (LSFileQuarantineEnabled in Apple's Information Property List). Node does not, so a file RoundHouse
//     downloaded carries none, exactly as with curl. RoundHouse checks its SHA-256 instead, and never removes a mark.
//   - Until Apple's Command Line Tools (or Xcode) are there, git, python3, make and the compilers in /usr/bin are
//     stand-ins that open a window asking to install them (Apple's Technical Note TN2339, xcode-select(1)). So none of
//     them is ever run, or counted as found, before xcode-select says the tools are there.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const MAC = process.platform === 'darwin';
const XCODE_SELECT = '/usr/bin/xcode-select';
// the stand-ins in /usr/bin, from "FILES" in xcode-select(1), with the names that are links to them (cc, c++)
const SHIMS = new Set(('actool agvtool desdp genstrings ibtool ictool opendiff pip3 python3 sdef sdp stapler xcodebuild xcscontrol xcsdiagnose xctrace xed DeRez GetFileInfo ResMerger Rez SetFile SplitForks '
  + 'ar as asa bm4 bison c89 c99 cc c++ clang++ clang clangd cmpdylib codesign_allocate cpp ctags ctf_insert dsymutil dwarfdump dyld_info flex++ flex g++ gatherheaderdoc gcc gcov git-receive-pack git-shell '
  + 'git-upload-archive git-upload-pack git gm4 gnumake gperf hdxml2manxml headerdoc2html indent install_name_tool ld lex libtool lipo lldb lorder m4 make mig nm nmedit objdump otool pagestuff ranlib '
  + 'resolveLinks rpcgen segedit size strings strip swift swiftc unifdef unifdefall vtool xml2man yacc').split(' '));

// ---- Apple's Command Line Tools ----
// the folder of the tools in use (/Library/Developer/CommandLineTools, or inside Xcode), or null. Asking does not open
// Apple's window. A folder that has no tools in it does not count.
let toolsSeen = null;
function toolsDir({ fresh = false } = {}) {
  if (!MAC) return null;
  if (!fresh && toolsSeen && Date.now() - toolsSeen.at < 15000) return toolsSeen.dir;
  let dir = null;
  try { dir = execFileSync(XCODE_SELECT, ['-p'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; } catch { /* none */ }
  if (dir && !fs.existsSync(path.join(dir, 'usr', 'bin'))) dir = null;
  toolsSeen = { at: Date.now(), dir };
  return dir;
}
// whether a program found on the PATH is one of the stand-ins, with nothing behind it
const isStub = (file, dir = toolsDir()) => path.posix.dirname(file) === '/usr/bin' && SHIMS.has(path.posix.basename(file)) && !dir;

// What a "packages" step asks for, on a Mac: name -> what it is, and where it comes from. "tools" is part of Apple's
// Command Line Tools; "system" is part of macOS itself. RoundHouse installs nothing else here.
const PACKAGES = {
  'build-essential': { say: 'a C and C++ compiler and make', from: 'tools' },
  git: { say: 'git', from: 'tools' },
  curl: { say: 'curl', from: 'system' },
  openssl: { say: 'openssl', from: 'system' },
};
// null when all of it is there, { why } when it cannot be done here, else the one step that opens Apple's own window
function packages(name, names, { tools = !!toolsDir(), has = () => false } = {}) {
  const bad = names.find(n => !Object.prototype.hasOwnProperty.call(PACKAGES, n));
  if (bad !== undefined) return { why: `${name} asks for "${bad}", which is not one of the things RoundHouse installs on macOS (${Object.keys(PACKAGES).join(', ')}).` };
  const missing = names.filter(n => PACKAGES[n].from === 'tools' && !tools && !has(n));
  if (!missing.length) return null;
  const what = missing.map(n => PACKAGES[n].say).join(' and ');
  return { cmd: 'xcode-select --install', line: 'xcode-select --install', names: missing,
    say: `Install Apple's Command Line Tools, which bring ${what}. macOS opens a window of its own: press Install there and accept Apple's terms. RoundHouse waits until it is done.` };
}

// ---- the processor and the version of macOS ----
// Node made for Intel runs on Apple silicon through Rosetta and then calls itself x64; the processor's name still says
// Apple ("VirtualApple @ 2.50GHz processor"). Engines are chosen for the computer, not for Node.
const archOf = (nodeArch, cpu) => (nodeArch === 'x64' && /apple/i.test(String(cpu || '')) ? 'arm64' : nodeArch);
let archSeen = null;
const arch = () => (archSeen = archSeen || (MAC ? archOf(process.arch, (os.cpus()[0] || {}).model) : process.arch));
let versionSeen;
function version() {
  if (versionSeen !== undefined) return versionSeen;
  versionSeen = null;
  if (MAC) try { versionSeen = execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8', timeout: 8000 }).trim() || null; } catch { /* unknown */ }
  return versionSeen;
}
const older = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); return false; };
// Why this Mac cannot use a ready-made build, or null. needs: { x64: 'why not on Intel', macos: '15' }; here: { arch, macos }
function whyNot(name, needs, here) {
  const n = needs || {};
  if (here.arch === 'x64' && n.x64) return n.x64;
  if (n.macos && here.macos && older(here.macos, n.macos)) return `${name} needs macOS ${n.macos} or newer, and this Mac has ${here.macos}. Update it in System Settings, General, Software Update, then try again.`;
  return null;
}

// ---- why a downloaded program does not start ----
// text: what "codesign -v" printed. Only what RoundHouse can tell for certain is said; it never signs a file itself.
function signatureWhy(text, name) {
  const t = String(text || '');
  if (/code object is not signed at all/i.test(t)) return `${name} is not signed by its maker, and a Mac with Apple silicon starts no program without a signature. Ask the project for a signed build.`;
  if (/invalid signature|code or signature have been modified|a sealed resource is missing or invalid|code signature.*invalid/i.test(t)) return `${name}'s signature does not match its file, so macOS does not start it. The project has to publish it again.`;
  return null;
}
// (only for a program: a script has no signature and needs none)
const MACHO = new Set(['cffaedfe', 'feedfacf', 'cafebabe', 'cafebabf']);
function isMachO(file) { let fd; try { fd = fs.openSync(file, 'r'); const b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, 0); return MACHO.has(b.toString('hex')); } catch { return false; } finally { if (fd !== undefined) fs.closeSync(fd); } }
const signature = (file, name) => (!MAC || arch() !== 'arm64' || !isMachO(file) ? Promise.resolve(null)
  : new Promise(res => execFile('/usr/bin/codesign', ['-v', file], { timeout: 20000 }, (e, out, err) => res(e ? signatureWhy(`${out}${err}`, name) : null))));

// ---- processes ----
// ps -axww -o pid=,ppid=,pgid=,state=,lstart=,comm=   in the C locale, where lstart is "Mon Dec 21 10:11:12 2026"
// (strftime "%c" in Apple's ps, adv_cmds/ps/print.c) and comm, the last column, is the program's whole path
const PS = ['-axww', '-o', 'pid=,ppid=,pgid=,state=,lstart=,comm='];
function parsePs(text) {
  const out = [];
  for (const l of String(text || '').split('\n')) {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*\S)\s*$/);
    if (m) out.push({ pid: +m[1], ppid: +m[2], pgrp: +m[3], state: m[4][0], created: Date.parse(m[5]) || 0, name: path.posix.basename(m[6]), file: m[6] });
  }
  return out;
}
const psTable = () => { try { return parsePs(execFileSync('/bin/ps', PS, { encoding: 'utf8', timeout: 8000, maxBuffer: 16 << 20, env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return []; } };
// ps -axww -o pid=,command=   the program and its arguments, for finding what runs from a folder -> Map pid -> { exe, cmd },
// or null when it cannot be read. The whole path of the program is in the first list (comm).
const parseCommands = text => new Map(String(text || '').split('\n').map(l => l.match(/^\s*(\d+)\s+(.*\S)\s*$/)).filter(Boolean).map(m => [+m[1], m[2]]));
function programs() {
  const t = psTable(); if (!t.length) return null;
  let c = new Map(); try { c = parseCommands(execFileSync('/bin/ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', timeout: 8000, maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return null; }
  return new Map(t.map(p => [p.pid, { pid: p.pid, ppid: p.ppid, created: p.created, exe: path.posix.isAbsolute(p.file) ? p.file : '', cmd: c.get(p.pid) || '' }]));
}
// ps -axww -o pid=,rss=   -> Map pid -> MB (rss is in 1024-byte units)
const parseRss = text => new Map(String(text || '').split('\n').map(l => l.trim().match(/^(\d+)\s+(\d+)$/)).filter(Boolean).map(m => [+m[1], +m[2] / 1024]));
const rss = () => { try { return parseRss(execFileSync('/bin/ps', ['-axww', '-o', 'pid=,rss='], { encoding: 'utf8', timeout: 8000, maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return new Map(); } };

// lsof -nP -iTCP -sTCP:LISTEN -Fpn   prints one field a line: p<process id>, f<descriptor>, n<address>:<port>
// (lsof(8), OUTPUT FOR OTHER PROGRAMS). Only programs of this user are listed.
const LSOF = ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'];
function parseLsof(text) {
  const out = []; let pid = 0;
  for (const l of String(text || '').split('\n')) {
    if (/^p\d+$/.test(l)) pid = +l.slice(1);
    const m = l.match(/^n(.*):(\d+)$/); if (m && pid) out.push({ pid, host: m[1].replace(/^\[|\]$/g, ''), port: +m[2] });
  }
  return out;
}
const listening = () => new Promise(res => execFile('/usr/sbin/lsof', LSOF, { timeout: 8000, maxBuffer: 8 << 20 }, (e, out) => res(out ? parseLsof(out) : null)));

// ---- memory ----
// vm_stat's lines (Apple's system_cmds/vm_stat/vm_stat.c). Used, as Activity Monitor counts it: the programs' own memory
// without what they said may be thrown away, plus what cannot be moved (wired), plus the compressed part. The rest,
// file cache included, is free for a model.
function parseVmStat(text, totalBytes) {
  const page = +(String(text || '').match(/page size of (\d+) bytes/) || [])[1];
  const n = label => { const m = String(text).match(new RegExp(`^${label}:\\s+(\\d+)\\.?\\s*$`, 'm')); return m ? +m[1] : null; };
  const own = n('Anonymous pages'), wired = n('Pages wired down'), packed = n('Pages occupied by compressor');
  if (!page || own == null || wired == null || packed == null) return null;
  const used = Math.min(totalBytes, Math.max(0, own - (n('Pages purgeable') || 0) + wired + packed) * page);
  return { usedMb: Math.round(used / 1048576), freeMb: Math.round((totalBytes - used) / 1048576) };
}
// the last reading, renewed in the background so that nothing waits for it
let mem = null, memBusy = false;
function memory() {
  if (!MAC) return null;
  const take = out => { const r = parseVmStat(out, os.totalmem()); if (r) mem = { ...r, at: Date.now() }; };
  if (!mem) { try { take(execFileSync('/usr/bin/vm_stat', [], { encoding: 'utf8', timeout: 5000 })); } catch { return null; } }
  else if (Date.now() - mem.at > 1500 && !memBusy) { memBusy = true; execFile('/usr/bin/vm_stat', [], { timeout: 5000 }, (e, out) => { memBusy = false; if (!e) take(out); }); }
  return mem;
}

// How much of the memory a Mac with Apple silicon lets its graphics use. Metal calls it recommendedMaxWorkingSetSize, and
// Apple publishes no rule for it. What it is by default was read from Macs: two thirds up to 32 GB (llama.cpp's own log
// on a 32 GB Mac: 21845.34 MB, ggml-org/llama.cpp issue 3606), three quarters above (Andyyyy64/whichllm pull request 224,
// from such logs). A limit the person set themselves (sysctl iogpu.wired_limit_mb, 0 when not set) counts instead.
function gpuShareMb(totalMb, limitMb = 0) {
  if (limitMb > 0) return Math.min(limitMb, totalMb);
  return Math.floor(totalMb * (totalMb <= 32 * 1024 ? 2 / 3 : 3 / 4));
}
const wiredLimit = () => new Promise(res => (MAC ? execFile('/usr/sbin/sysctl', ['-n', 'iogpu.wired_limit_mb'], { timeout: 5000 }, (e, out) => res(e ? 0 : parseInt(out, 10) || 0)) : res(0)));

// ioreg -r -d 1 -w 0 -c IOAccelerator   -> what the graphics part does now: { util (%), usedMb }, or null. Apple does not
// document these names, so one that is missing is left out rather than shown as nothing in use.
const IOREG = ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator'];
function parseIoreg(text) {
  const m = String(text || '').match(/"PerformanceStatistics"\s*=\s*\{([^}]*)\}/); if (!m) return null;
  const n = k => { const x = m[1].match(new RegExp(`"${k.replace(/[()%]/g, '\\$&')}"=(\\d+)`)); return x ? +x[1] : null; };
  const util = n('Device Utilization %'), used = n('In use system memory');
  return util == null && used == null ? null : { util, usedMb: used == null ? null : Math.round(used / 1048576) };
}
const gpuNow = () => new Promise(res => (MAC ? execFile('/usr/sbin/ioreg', IOREG, { timeout: 5000, maxBuffer: 8 << 20 }, (e, out) => res(e ? null : parseIoreg(out))) : res(null)));

// ---- starting at sign-in: a launch agent, a small settings file in ~/Library/LaunchAgents that launchd reads ----
const xml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const AGENT = 'io.roundhouse.start';
const agentPlist = ({ args, env = {}, cwd }) => ['<?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">', '<plist version="1.0">', '<dict>',
  '  <key>Label</key>', `  <string>${AGENT}</string>`, '  <key>ProgramArguments</key>', '  <array>', ...args.map(a => `    <string>${xml(a)}</string>`), '  </array>',
  ...(Object.keys(env).length ? ['  <key>EnvironmentVariables</key>', '  <dict>', ...Object.entries(env).flatMap(([k, v]) => [`    <key>${xml(k)}</key>`, `    <string>${xml(v)}</string>`]), '  </dict>'] : []),
  '  <key>WorkingDirectory</key>', `  <string>${xml(cwd)}</string>`, '  <key>RunAtLoad</key>', '  <true/>',
  // launchd ends what a job leaves behind when the job itself ends, unless this is said (launchd.plist(5))
  '  <key>AbandonProcessGroup</key>', '  <true/>', '</dict>', '</plist>', ''].join('\n');

// ---- the "choose a folder / file" window (AppleScript, part of macOS) ----
const chooser = (file, folder = 'Choose a folder that holds models') => ['-e', 'tell me to activate', '-e', file ? 'POSIX path of (choose file with prompt "Choose the engine program")' : `POSIX path of (choose folder with prompt "${folder}")`];
// what it answered: a path, closed without a choice (error -128), or a window that could not be shown
function chosen(code, out, err) {
  const p = String(out || '').replace(/\r?\n$/, ''); if (!code && p) return { path: p.length > 1 ? p.replace(/\/$/, '') : p };
  return { path: null, manual: !/-128\b/.test(String(err || '')) };
}

module.exports = { MAC, SHIMS, PACKAGES, XCODE_SELECT, toolsDir, isStub, packages, arch, archOf, version, whyNot, signature, signatureWhy, isMachO, PS, parsePs, psTable, parseCommands, programs, parseRss, rss, LSOF, parseLsof, listening,
  parseVmStat, memory, gpuShareMb, wiredLimit, IOREG, parseIoreg, gpuNow, AGENT, agentPlist, chooser, chosen };
