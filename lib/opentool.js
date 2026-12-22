'use strict';
// Runs a coding tool that is installed on this computer: which program is behind its name, the same command as text a
// person can paste, and the tool started in a new terminal window. Words of a command stay a list all the way: none of
// them ever becomes part of a shell line, so a folder named "a & calc" is only a folder.
//   node lib/opentool.js <file>     what the new window runs: reads the job from that file, deletes it, starts the tool
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// ---- the program behind a name ----
// npm and some installers put a small .cmd file on the PATH in Windows. cmd.exe would act on & and % in its arguments,
// so the program it names is read from it and run directly: { exe, args, env }, or null when it says something else.
function behindCmd(file, { node = process.execPath, read = f => fs.readFileSync(f, 'utf8'), exists = fs.existsSync } = {}) {
  let text; try { text = read(file); } catch { return null; }
  if (text.length > 20000) return null;
  const line = text.split(/\r?\n/).reverse().find(l => /%\*/.test(l)); if (!line) return null;
  const dir = path.win32.dirname(file), sep = path.sep === '\\' ? path.win32 : path;
  const parts = [...line.matchAll(/"%(?:~dp0|dp0%)([^"%]*)"/g)].map(m => sep.join(dir, m[1].replace(/\\/g, sep.sep))).filter(f => !/[\\/]node\.exe$/i.test(f));
  if (!parts.length || parts.length > 2 || !parts.every(f => exists(f))) return null;
  const [a, b] = parts, js = f => /\.[cm]?js$/i.test(f), exe = f => /\.exe$/i.test(f);
  if (parts.length === 1) return exe(a) ? { exe: a, args: [], env: {} } : js(a) ? { exe: node, args: [a], env: {} } : null;
  return exe(a) && js(b) ? { exe: a, args: [b], env: /^\s*set\s+"?ELECTRON_RUN_AS_NODE=1/im.test(text) ? { ELECTRON_RUN_AS_NODE: '1' } : {} } : null;   // editors made with Electron
}
const program = (file, os, o) => (os !== 'windows' || /\.exe$/i.test(file) ? { exe: file, args: [], env: {} } : /\.(cmd|bat)$/i.test(file) ? behindCmd(file, o) : null);

// ---- a command as text to paste ----
// In quotes nothing is special: ' is doubled for PowerShell (which also takes the curly ones as quotes) and closed,
// escaped and opened again for sh.
const plain = s => { s = String(s); if (/[\u0000-\u001f\u007f]/.test(s)) throw new Error('A name or folder with a line break or another control character in it cannot be used in a command.'); return s; };
const shWord = s => (/^[\w@%+=:,./-]+$/.test(plain(s)) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
const psQuote = s => `'${plain(s).replace(/['\u2018-\u201b]/g, '$&$&')}'`;
const psWord = s => (/^(?:[\w:\\/]+|--?[A-Za-z][\w-]*)$/.test(plain(s)) ? s : psQuote(s));
function commandText({ os, exe, args = [], env = {}, unset = [] }) {
  const vars = Object.entries(env);
  if (os === 'windows') return [...unset.map(k => `Remove-Item Env:${k}`), ...vars.map(([k, v]) => `$env:${k} = ${psQuote(v)}`), `${/^[\w-]+$/.test(exe) ? exe : `& ${psQuote(exe)}`}${args.map(a => ` ${psWord(a)}`).join('')}`].join('; ');
  return [...(unset.length ? ['env', ...unset.flatMap(k => ['-u', k])] : []), ...vars.map(([k, v]) => `${k}=${shWord(v)}`), shWord(exe), ...args.map(shWord)].join(' ');
}

// ---- a new terminal window ----
const TERMINALS = [['ptyxis', '--'], ['x-terminal-emulator', '-e'], ['gnome-terminal', '--'], ['konsole', '-e'], ['xfce4-terminal', '-x'], ['mate-terminal', '-x'], ['kitty'], ['alacritty', '-e'], ['foot'], ['xterm', '-e']];
// Why no window can be opened here, or null.
function whyNoWindow({ os, env, wsl, onPath }) {
  if (env.SSH_CONNECTION || env.SSH_TTY) return 'RoundHouse was started over SSH, so it cannot open a window here. Copy the command instead.';
  if (os !== 'linux') return null;
  if (wsl || (!env.DISPLAY && !env.WAYLAND_DISPLAY)) return 'There is no desktop here to open a window on. Copy the command instead.';
  return TERMINALS.some(([t]) => onPath(t)) ? null : 'RoundHouse found no terminal program it knows. Copy the command instead.';
}
// What opens a window that runs this file with the job. Windows opens one through Start-Process: its script is always the
// same text and finds our three paths in the environment (a path in Windows has no " in it). macOS opens a script in Terminal, so that script holds two paths of our own and nothing else.
function windowFor({ os, env, node, job, onPath }) {
  const cmd = [node, __filename, job];
  const script = "$ErrorActionPreference='Stop'; Start-Process -FilePath $env:RH_NODE -WorkingDirectory $env:SystemRoot -ArgumentList ('\"' + $env:RH_FILE + '\"'), ('\"' + $env:RH_JOB + '\"')";
  if (os === 'windows') return { exe: path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: ['-NoProfile', '-NonInteractive', '-Command', script], env: { RH_NODE: node, RH_FILE: __filename, RH_JOB: job }, waits: true };
  if (os === 'mac') { const file = `${job}.command`; fs.writeFileSync(file, `#!/bin/sh\nexec ${cmd.map(shWord).join(' ')}\n`, { mode: 0o700 }); return { exe: '/usr/bin/open', args: ['-a', 'Terminal', file] }; }
  const t = TERMINALS.find(([n]) => onPath(n)); return { exe: onPath(t[0]), args: [...t.slice(1), ...cmd] };
}
// job: { name, exe, args, env, unset, cwd }. direct: without a window, for tests.
async function open(job, { os, env = process.env, node = process.execPath, dir, onPath, direct = false }) {
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (/^open-/.test(f)) { const p = path.join(dir, f); try { if (Date.now() - fs.statSync(p).mtimeMs > 3600000) fs.unlinkSync(p); } catch { /* gone */ } }
  const file = path.join(dir, `open-${Date.now()}-${process.pid}.json`); fs.writeFileSync(file, JSON.stringify(job), { mode: 0o600 });
  const w = direct ? { exe: node, args: [__filename, file] } : windowFor({ os, env, node, job: file, onPath });
  const drop = () => { for (const f of [file, `${file}.command`]) try { fs.unlinkSync(f); } catch { /* read already */ } };
  await new Promise((resolve, reject) => {
    const child = spawn(w.exe, w.args, { cwd: direct ? job.cwd : undefined, env: { ...env, ...w.env }, detached: !w.waits, stdio: 'ignore', windowsHide: direct || !!w.waits });
    child.once('error', e => { drop(); reject(new Error(`The window could not be opened: ${e.message}`)); });
    if (w.waits) child.once('exit', code => { if (!code) return resolve(); drop(); reject(new Error('Windows did not open a new window. Copy the command instead.')); });
    else child.once('spawn', () => { child.unref(); resolve(); });
  });
}

// ---- in the new window ----
function inWindow(file) {
  const job = JSON.parse(fs.readFileSync(file, 'utf8')); for (const f of [file, `${file}.command`]) try { fs.unlinkSync(f); } catch { /* not there */ }
  const env = { ...process.env, ...job.env }; for (const k of ['RH_NODE', 'RH_FILE', 'RH_JOB']) delete env[k]; for (const k of job.unset || []) delete env[k];
  process.title = job.name; for (const s of ['SIGINT', 'SIGQUIT']) try { process.on(s, () => {}); } catch { /* not on this system */ }   // Ctrl+C is for the tool
  const child = spawn(job.exe, job.args, { cwd: job.cwd, env, stdio: 'inherit' });
  // a tool that fails at once must not take its message away with the window
  const wait = text => { console.log(`\n${text} Press Enter to close this window.`); process.stdin.resume(); process.stdin.once('data', () => process.exit(1)); process.stdin.once('end', () => process.exit(1)); };
  child.once('error', e => wait(`${job.name} could not be started: ${e.message}.`));
  child.once('exit', code => (code ? wait(`${job.name} ended with code ${code}.`) : process.exit(0)));
}
if (require.main === module) inWindow(process.argv[2]);

module.exports = { behindCmd, program, commandText, whyNoWindow, windowFor, open };
