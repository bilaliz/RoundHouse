'use strict';
// The RoundHouse icon on the desktop: where the desktop is, what the icon runs, how it is written and taken away again
// on Windows, macOS and Linux, and the note of what the person decided about it (desktop-icon.json in the data folder).
// The page (lib/features/desktopicon.js), the installers and install-linux.sh (both through lib/installed.js) use this
// one file, so an icon is the same whoever made it.
// ROUNDHOUSE_DESKTOP_DIR: a folder that stands for the desktop. For tests: with it set, nothing touches the real one.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const BUNDLE_ID = 'io.roundhouse.launcher';
const NAME = { windows: 'RoundHouse.lnk', mac: 'RoundHouse.app', linux: 'roundhouse.desktop' };
const joinFor = os => (os === 'windows' ? path.win32 : path.posix).join;

// ---- where an icon must never be made ----
// Null when one may be made, else why not, in words for the Settings page.
function whyNot({ os, env = process.env, wsl = false, exists = fs.existsSync, read = f => fs.readFileSync(f, 'utf8') }) {
  if (env.ROUNDHOUSE_DESKTOP_DIR) return null;
  if (env.NODE_TEST_CONTEXT) return 'RoundHouse is running inside its own tests.';
  if (env.CI || env.GITHUB_ACTIONS) return 'This is a build machine, not a desktop.';
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return 'RoundHouse was started over SSH. Start it on the computer itself to add an icon.';
  if (wsl) return 'RoundHouse is running inside WSL, which has no desktop of its own.';
  const inContainer = env.container || env.KUBERNETES_SERVICE_HOST || (os === 'linux' && (exists('/.dockerenv') || exists('/run/.containerenv')
    || (() => { try { return /docker|containerd|kubepods|lxc/.test(read('/proc/1/cgroup')); } catch { return false; } })()));
  if (inContainer) return 'RoundHouse is running in a container, which has no desktop.';
  if (os === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) return 'There is no desktop here.';
  return null;
}

// ---- where the desktop is ----
const run = (exe, args, opts = {}) => new Promise((resolve, reject) => execFile(exe, args, { windowsHide: true, timeout: 30000, encoding: 'utf8', ...opts },
  (e, out, err) => (e ? reject(new Error(String(err || e.message).trim().split(/\r?\n/)[0] || 'It did not finish.')) : resolve(String(out)))));
const powershell = (env = process.env) => { const p = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'); return fs.existsSync(p) ? p : 'powershell.exe'; };
// The desktop folder can be moved (OneDrive does it on Windows) and is translated on Linux, so the system is asked.
// xdg-user-dir answers with the home folder itself when there is no desktop folder. Null when there is none.
async function folder({ os, env = process.env, home, ask = run, isDir = d => { try { return fs.statSync(d).isDirectory(); } catch { return false; } } }) {
  if (env.ROUNDHOUSE_DESKTOP_DIR) return isDir(env.ROUNDHOUSE_DESKTOP_DIR) ? env.ROUNDHOUSE_DESKTOP_DIR : null;
  let dir = '';
  if (os === 'windows') {
    const out = await ask(powershell(env), ['-NoProfile', '-NonInteractive', '-Command', '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([Environment]::GetFolderPath("DesktopDirectory")))']).catch(() => '');
    dir = Buffer.from(out.trim(), 'base64').toString('utf8');       // base64: a console's own code page would lose letters
  } else if (os === 'mac') dir = path.posix.join(home, 'Desktop');
  else dir = (await ask('xdg-user-dir', ['DESKTOP']).catch(() => '')).replace(/\r?\n$/, '') || path.posix.join(home, 'Desktop');
  if (!dir || dir.replace(/[\\/]+$/, '') === String(home).replace(/[\\/]+$/, '')) return null;
  return isDir(dir) ? dir : null;
}

// ---- what each icon holds ----
const shQuote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
// One word of a .desktop file's Exec line. Two layers (Desktop Entry Specification, "The Exec key"): the word in double
// quotes with " ` $ \ escaped and % doubled, then every backslash doubled again, as in any text value of the file.
const entryText = s => String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
const execWord = s => entryText((/^[A-Za-z0-9_@+=:,./-]+$/.test(s) ? String(s) : `"${String(s).replace(/(["`$\\])/g, '\\$1')}"`).replace(/%/g, '%%'));
const linuxEntry = ({ words, root, icon, extra = [] }) => ['[Desktop Entry]', 'Type=Application', 'Version=1.0', 'Name=RoundHouse', 'GenericName=Local model launcher',
  'Comment=Start any local model on any engine', `Exec=${words.map(execWord).join(' ')}`, `Icon=${entryText(icon)}`, 'Terminal=false', 'Categories=Development;Utility;',
  'Keywords=LLM;AI;model;llama;vllm;', 'StartupNotify=false', `X-RoundHouse-Folder=${entryText(root)}`, ...extra, ''].join('\n');

const xml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// A program folder for macOS whose program is a short script. LSUIElement: no bouncing Dock icon for something that
// starts and ends at once. The architecture list keeps macOS from offering Rosetta for a script.
const macPlist = ({ version, id = BUNDLE_ID }) => ['<?xml version="1.0" encoding="UTF-8"?>', '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">', '<plist version="1.0">', '<dict>',
  ...Object.entries({ CFBundleName: 'RoundHouse', CFBundleDisplayName: 'RoundHouse', CFBundleIdentifier: id, CFBundleExecutable: 'RoundHouse', CFBundleIconFile: 'RoundHouse', CFBundlePackageType: 'APPL', CFBundleShortVersionString: version, CFBundleVersion: version, LSMinimumSystemVersion: '13.5' })
    .map(([k, v]) => `  <key>${k}</key><string>${xml(v)}</string>`),
  '  <key>LSUIElement</key><true/>', '  <key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>', '</dict>', '</plist>', ''].join('\n');
// The variables a copy on another port or with its own data folder needs, or none.
const ownSettings = ({ port, data, env = process.env }) => ({ ...(port && +port !== 7777 ? { ROUNDHOUSE_PORT: String(port) } : {}), ...(env.ROUNDHOUSE_DATA ? { ROUNDHOUSE_DATA: data } : {}) });
const macScript = ({ root, vars = {} }) => ['#!/bin/bash', '# Opens the RoundHouse in the folder below. Made by RoundHouse.', ...Object.entries(vars).map(([k, v]) => `export ${k}=${shQuote(v)}`),
  `APP=${shQuote(root)}`, 'if [ ! -f "$APP/RoundHouse.command" ]; then',
  `  osascript -e 'on run argv' -e 'display dialog (item 1 of argv) with title "RoundHouse" buttons {"Close"} default button 1' -e 'end run' "RoundHouse is no longer in $APP. If you moved that folder, open RoundHouse.command in it, then add the icon again in Settings." >/dev/null 2>&1`,
  '  exit 1', 'fi', 'exec /bin/bash "$APP/RoundHouse.command"', ''].join('\n');
// The same for Linux: an icon that runs a missing file does nothing at all there, so this says it.
const linuxScript = ({ root, vars = {} }) => ['#!/bin/sh', '# Opens the RoundHouse in the folder below. Made by RoundHouse for its desktop icon and menu entry.', ...Object.entries(vars).map(([k, v]) => `export ${k}=${shQuote(v)}`),
  `APP=${shQuote(root)}`, '[ -f "$APP/roundhouse.sh" ] && exec bash "$APP/roundhouse.sh"',
  'SAY="RoundHouse is not in $APP now. If that is on another drive, connect it and try again. If you moved the folder, run install-linux.sh in it."',
  'if command -v zenity >/dev/null 2>&1; then zenity --warning --no-markup --title=RoundHouse --text="$SAY"', 'elif command -v kdialog >/dev/null 2>&1; then kdialog --title RoundHouse --sorry "$SAY"',
  'elif command -v notify-send >/dev/null 2>&1; then notify-send RoundHouse "$SAY"', 'fi', 'echo "$SAY" >&2', 'exit 1', ''].join('\n');
// What the shortcut runs on Windows: the installed program, or the launcher script with no window of its own.
function windowsPlan({ root, vars = {}, ps = 'powershell.exe', hasExe = fs.existsSync(path.win32.join(root, 'RoundHouse.exe')) }) {
  const exe = path.win32.join(root, 'RoundHouse.exe'), icon = path.win32.join(root, 'public', 'icon.ico');
  if (hasExe && !Object.keys(vars).length) return { target: exe, args: '', icon, cwd: root };
  const more = [vars.ROUNDHOUSE_PORT ? ` -Port ${vars.ROUNDHOUSE_PORT}` : '', vars.ROUNDHOUSE_DATA ? ` -Data "${vars.ROUNDHOUSE_DATA.replace(/[\\/]+$/, '')}"` : ''].join('');
  return { target: ps, args: `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${path.win32.join(root, 'launch.ps1')}"${more}`, icon, cwd: root };
}
// Writes a Windows shortcut (make-shortcut.ps1 in the app folder does it).
async function shortcut(root, file, { target, args, cwd, icon }, env = process.env) {
  await run(powershell(env), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'make-shortcut.ps1')],
    { env: { ...env, RH_LINK: file, RH_TARGET: target, RH_ARGS: args, RH_CWD: cwd, RH_ICON: icon } });
  if (!fs.existsSync(file)) throw new Error('Windows did not make the shortcut.');
}
// The .app an installed copy lives in, or null: …/RoundHouse.app/Contents/Resources/app
const bundleOf = root => { const m = String(root).replace(/\\/g, '/').match(/^(.*\.app)\/Contents\/Resources\/app\/?$/); return m ? m[1] : null; };

// ---- one computer's icon ----
// at: { os, root, data, port, env, home, version, wsl, installed }. installed: by the Linux .run, whose uninstall takes the
// icon along. Any other copy can vanish from under its icon, which then goes through a script that says so.
function on(at) {
  const { os, root, data, env = process.env, home } = at;
  const NOTE = path.join(data, 'desktop-icon.json');
  const vars = () => ownSettings(at);
  let found;                                                // the desktop folder, looked up once
  const dir = async () => (found === undefined ? (found = await folder({ os, env, home })) : found);
  const share = () => env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  const there = p => { try { fs.lstatSync(p); return true; } catch { return false; } };

  // The decision: { state, path, root, by, at }. state: offered (the page has asked), made, refused, removed or failed.
  const note = () => { try { const n = JSON.parse(fs.readFileSync(NOTE, 'utf8').replace(/^\uFEFF/, '')); return n && typeof n.state === 'string' ? n : null; } catch { return null; } };
  function setNote(n) {
    if (!n) return fs.rmSync(NOTE, { force: true });
    fs.mkdirSync(data, { recursive: true }); fs.writeFileSync(`${NOTE}.tmp`, `${JSON.stringify({ ...n, at: new Date().toISOString() }, null, 1)}\n`); fs.renameSync(`${NOTE}.tmp`, NOTE);
  }
  // The icon's place now: where it was made, else its name on the desktop as it is today (the folder may have moved).
  async function find() {
    const n = note(); if (n && n.path && there(n.path)) return n.path;
    const d = await dir(); const p = d && joinFor(os)(d, NAME[os]); return p && there(p) ? p : null;
  }

  // Linux: the two files an icon or menu entry needs beside itself, in the home folder (the app may be on another drive).
  function linuxParts() {
    const icons = path.join(share(), 'icons', 'hicolor', 'scalable', 'apps'); fs.mkdirSync(icons, { recursive: true });
    const icon = path.join(icons, 'roundhouse.svg'); fs.copyFileSync(path.join(root, 'public', 'icon.svg'), icon);
    let words = ['bash', path.join(root, 'roundhouse.sh')];
    if (!at.installed || Object.keys(vars()).length) {
      const open = path.join(data, 'open-roundhouse.sh'); fs.mkdirSync(data, { recursive: true }); fs.writeFileSync(open, linuxScript({ root, vars: vars() }), { mode: 0o755 }); words = ['sh', open];
    }
    return linuxEntry({ words, root, icon });
  }
  const menuFile = () => path.join(share(), 'applications', NAME.linux);
  const refreshMenu = () => run('update-desktop-database', [path.dirname(menuFile())]).catch(() => {});
  async function addMenu() { fs.mkdirSync(path.dirname(menuFile()), { recursive: true }); fs.writeFileSync(menuFile(), linuxParts(), { mode: 0o755 }); await refreshMenu(); return menuFile(); }
  async function removeMenu() {
    fs.rmSync(menuFile(), { force: true }); fs.rmSync(path.join(share(), 'icons', 'hicolor', 'scalable', 'apps', 'roundhouse.svg'), { force: true }); fs.rmSync(path.join(data, 'open-roundhouse.sh'), { force: true }); await refreshMenu();
  }

  async function write(file) {
    if (os === 'windows') {
      return shortcut(root, file, windowsPlan({ root, vars: vars(), ps: powershell(env) }), env);
    }
    if (os === 'linux') {
      fs.writeFileSync(file, linuxParts(), { mode: 0o755 }); fs.chmodSync(file, 0o755);
      // GNOME (and those built on it) and Xfce start a file on the desktop only once it is marked as trusted
      await run('gio', ['set', file, 'metadata::trusted', 'true']).catch(() => {});
      await run('gio', ['set', '-t', 'string', file, 'metadata::xfce-exe-checksum', crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')]).catch(() => {});
      return;
    }
    if (there(file)) removeFile(file);
    const bundle = bundleOf(root);
    if (bundle && !Object.keys(vars()).length) { fs.symlinkSync(bundle, file); return; }
    const C = path.join(file, 'Contents'); fs.mkdirSync(path.join(C, 'MacOS'), { recursive: true }); fs.mkdirSync(path.join(C, 'Resources'));
    fs.writeFileSync(path.join(C, 'Info.plist'), macPlist({ version: at.version || '0' }));
    fs.writeFileSync(path.join(C, 'MacOS', 'RoundHouse'), macScript({ root, vars: vars() }), { mode: 0o755 });
    fs.copyFileSync(path.join(root, 'public', 'icon.icns'), path.join(C, 'Resources', 'RoundHouse.icns'));
  }
  // Only what RoundHouse itself makes is taken away: on a Mac that is a folder, so it is looked at first.
  function removeFile(file) {
    if (os !== 'mac' || !fs.lstatSync(file).isDirectory()) return fs.unlinkSync(file);
    let id = ''; try { id = fs.readFileSync(path.join(file, 'Contents', 'Info.plist'), 'utf8'); } catch { /* not ours */ }
    if (!id.includes(`<string>${BUNDLE_ID}</string>`)) throw new Error(`${file} was not made by RoundHouse, so it was left alone.`);
    fs.rmSync(file, { recursive: true });
  }
  // Does this icon open this copy of RoundHouse? A shortcut holds its paths as plain bytes, in one of two forms.
  function opensThis(file) {
    try {
      if (os === 'mac' && fs.lstatSync(file).isSymbolicLink()) return fs.readlinkSync(file) === bundleOf(root);
      const b = fs.readFileSync(os === 'mac' ? path.join(file, 'Contents', 'MacOS', 'RoundHouse') : file);
      if (os === 'windows') return ['utf16le', 'latin1'].some(c => [0, 1].some(k => b.subarray(k).toString(c).toLowerCase().includes(root.toLowerCase())));
      return b.toString('utf8').includes(os === 'mac' ? shQuote(root) : `X-RoundHouse-Folder=${entryText(root)}\n`);
    } catch { return false; }
  }

  async function add(by, more = {}) {
    const no = whyNot(at); if (no) throw new Error(no);
    const d = await dir(); if (!d) throw new Error('No desktop folder was found on this computer.');
    const file = joinFor(os)(d, NAME[os]);
    await write(file); setNote({ state: 'made', by, path: file, root, ...more }); return file;
  }
  async function remove(state = 'removed') { const f = await find(); if (f) removeFile(f); setNote({ state, by: 'person', root }); return f; }

  return { dir, find, note, setNote, add, remove, write, removeFile, opensThis, addMenu, removeMenu, menuFile, whyNot: () => whyNot(at) };
}

module.exports = { on, whyNot, folder, execWord, entryText, linuxEntry, linuxScript, macPlist, macScript, windowsPlan, ownSettings, bundleOf, shQuote, powershell, shortcut, NAME, BUNDLE_ID };
