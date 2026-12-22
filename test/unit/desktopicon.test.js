'use strict';
// The desktop icon's rules and files on Windows, macOS and Linux. Every folder here is a throw-away one.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const DI = require('../../lib/desktopicon');
const ROOT = path.join(__dirname, '..', '..');
const temp = t => { const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rh icon é '))); t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })); return d; };
const none = { exists: () => false, read: () => '' };

test('no icon in tests, build machines, SSH, containers, WSL or without a display', () => {
  const why = (more, os = 'linux', env = { DISPLAY: ':0' }) => DI.whyNot({ os, env, ...none, ...more });
  assert.equal(why({}), null); assert.equal(why({}, 'windows', {}), null); assert.equal(why({}, 'mac', {}), null);
  for (const [os, env, say] of [['windows', { CI: 'true' }, /build machine/], ['mac', { GITHUB_ACTIONS: 'true' }, /build machine/], ['windows', { NODE_TEST_CONTEXT: 'child-v8' }, /tests/],
    ['linux', { DISPLAY: ':0', SSH_CONNECTION: 'x' }, /SSH/], ['mac', { SSH_TTY: '/dev/ttys1' }, /SSH/], ['windows', { SSH_CLIENT: 'x' }, /SSH/], ['linux', {}, /no desktop/], ['linux', { DISPLAY: ':0', container: 'podman' }, /container/]]) assert.match(why({}, os, env), say);
  assert.equal(why({}, 'linux', { WAYLAND_DISPLAY: 'wayland-0' }), null);
  assert.match(why({ wsl: true }), /WSL/); assert.match(why({ exists: f => f === '/.dockerenv' }), /container/); assert.match(why({ read: () => '0::/kubepods/x' }), /container/);
  assert.equal(why({ wsl: true }, 'linux', { CI: '1', ROUNDHOUSE_DESKTOP_DIR: '/tmp/x' }), null, 'a stand-in folder is for tests');
});

test('the desktop is where the system says, moved or translated', async () => {
  const find = (os, said, home, dirs = [said]) => DI.folder({ os, env: {}, home, isDir: d => dirs.includes(d), ask: async () => { if (said == null) throw new Error('no such program'); return os === 'windows' ? Buffer.from(said).toString('base64') + '\r\n' : `${said}\n`; } });
  assert.equal(await find('windows', 'C:\\Users\\you\\OneDrive\\Área de Trabalho', 'C:\\Users\\you'), 'C:\\Users\\you\\OneDrive\\Área de Trabalho');
  assert.equal(await find('linux', '/home/you/Schreibtisch', '/home/you'), '/home/you/Schreibtisch');
  assert.equal(await find('linux', '/home/you/', '/home/you', ['/home/you', '/home/you/']), null, 'xdg-user-dir answers with the home folder when there is none');
  assert.equal(await find('linux', null, '/home/you', ['/home/you/Desktop']), '/home/you/Desktop', 'without xdg-user-dir');
  assert.equal(await find('mac', 'x', '/Users/you', ['/Users/you/Desktop']), '/Users/you/Desktop');
  assert.equal(await find('linux', '/home/you/Desktop', '/home/you', []), null, 'a folder that is not there');
});

test('a .desktop entry survives spaces, quotes, dollars, percent signs and other letters', () => {
  assert.equal(DI.execWord('/opt/rh/roundhouse.sh'), '/opt/rh/roundhouse.sh');
  assert.equal(DI.execWord('/home/you/My Apps/né'), '"/home/you/My Apps/né"');
  assert.equal(DI.execWord('a 100%$x"y`z\\'), '"a 100%%\\\\$x\\\\"y\\\\`z\\\\\\\\"');
  const text = DI.linuxEntry({ words: ['bash', '/a b/roundhouse.sh'], root: '/a b', icon: '/i c.svg' });
  assert.match(text, /^\[Desktop Entry\]\n/); assert.match(text, /^Exec=bash "\/a b\/roundhouse\.sh"$/m); assert.match(text, /^Icon=\/i c\.svg$/m); assert.match(text, /^Terminal=false$/m);
});

test('the scripts behind the icons hold paths a shell cannot misread', { skip: process.platform === 'win32' && 'needs a POSIX shell' }, () => {
  const root = "/tmp/it's $HOME `x` \"q\""; const show = s => s.replace(/^\[ -f[^]*$/m, 'printf %s "$APP"').replace(/^if \[ ! -f[^]*$/m, 'printf %s "$APP"');
  for (const s of [DI.linuxScript({ root }), DI.macScript({ root, vars: { ROUNDHOUSE_PORT: '1' } })]) assert.equal(execFileSync('bash', ['-c', show(s)], { encoding: 'utf8' }), root);
});

test('what the Windows shortcut opens', () => {
  assert.deepEqual(DI.windowsPlan({ root: 'C:\\Users\\you\\Round House', hasExe: true }), { target: 'C:\\Users\\you\\Round House\\RoundHouse.exe', args: '', icon: 'C:\\Users\\you\\Round House\\public\\icon.ico', cwd: 'C:\\Users\\you\\Round House' });
  const p = DI.windowsPlan({ root: 'C:\\Users\\you\\Round House', hasExe: false, ps: 'ps.exe' });
  assert.equal(p.target, 'ps.exe'); assert.match(p.args, /-WindowStyle Hidden -File "C:\\Users\\you\\Round House\\launch\.ps1"$/);
  assert.match(DI.windowsPlan({ root: 'C:\\Users\\you\\r', hasExe: true, vars: { ROUNDHOUSE_PORT: '8000', ROUNDHOUSE_DATA: 'C:\\Users\\you\\my data\\' } }).args, / -Port 8000 -Data "C:\\Users\\you\\my data"$/, 'a closing backslash would swallow the quote');
});

const make = (t, more = {}) => {
  const dir = temp(t), desk = path.join(dir, 'Bureau 桌面'), data = path.join(dir, 'data'), home = path.join(dir, 'home'); for (const d of [desk, home]) fs.mkdirSync(d);
  return { dir, desk, data, home, I: DI.on({ os: more.os, root: ROOT, data, port: 7777, home, version: '1.2.3', env: { ...process.env, XDG_DATA_HOME: '', ROUNDHOUSE_DATA: '', ROUNDHOUSE_DESKTOP_DIR: desk }, ...more }) };
};

test('Linux: the icon is made, found, known as ours, and taken away', async t => {
  const { desk, data, home, I } = make(t, { os: 'linux' });
  const f = await I.add('person'); assert.equal(path.basename(f), 'roundhouse.desktop'); assert.equal(I.note().state, 'made'); assert.equal(await I.find(), I.note().path); assert.ok(I.opensThis(f));
  if (process.platform !== 'win32') assert.ok(fs.statSync(f).mode & 0o100, 'it can be run');
  assert.ok(fs.existsSync(path.join(home, '.local/share/icons/hicolor/scalable/apps/roundhouse.svg'))); assert.ok(fs.readFileSync(path.join(data, 'open-roundhouse.sh'), 'utf8').includes(ROOT));
  await I.remove(); assert.deepEqual(fs.readdirSync(desk), []); assert.equal(I.note().state, 'removed'); assert.equal(await I.find(), null);
});

test('macOS: a copy from source gets a small app of its own, and no other app of that name is touched', async t => {
  const { desk, I } = make(t, { os: 'mac' });
  const f = await I.add('person'); const plist = fs.readFileSync(path.join(f, 'Contents', 'Info.plist'), 'utf8');
  assert.match(plist, /<key>CFBundleShortVersionString<\/key><string>1\.2\.3</); assert.match(plist, /<key>LSUIElement<\/key><true\/>/); assert.ok(fs.existsSync(path.join(f, 'Contents', 'Resources', 'RoundHouse.icns')));
  assert.ok(I.opensThis(f)); await I.add('person'); await I.remove(); assert.deepEqual(fs.readdirSync(desk), []);
  fs.mkdirSync(path.join(desk, 'RoundHouse.app', 'Contents'), { recursive: true }); fs.writeFileSync(path.join(desk, 'RoundHouse.app', 'Contents', 'Info.plist'), '<string>com.other</string>');
  await assert.rejects(I.remove(), /not made by RoundHouse/); await assert.rejects(I.add('person'), /not made by RoundHouse/); assert.ok(fs.existsSync(path.join(desk, 'RoundHouse.app')));
  assert.equal(DI.bundleOf('/Users/you/Applications/RoundHouse.app/Contents/Resources/app'), '/Users/you/Applications/RoundHouse.app'); assert.equal(DI.bundleOf('/Users/you/roundhouse'), null);
});

test('Windows: a real shortcut in a folder with other letters', { skip: process.platform !== 'win32' && 'Windows only', timeout: 60000 }, async t => {
  const { dir, desk, I } = make(t, { os: 'windows' });
  const f = await I.add('person'); assert.ok(I.opensThis(f)); assert.equal(f, path.join(desk, 'RoundHouse.lnk'));
  const probe = path.join(dir, 'probe.ps1'); fs.writeFileSync(probe, "$l = (New-Object -ComObject Shell.Application).NameSpace((Split-Path $env:RH_LINK)).ParseName('RoundHouse.lnk').GetLink; $i = ''; [void]$l.GetIconLocation([ref]$i)\n[Console]::OutputEncoding = [Text.Encoding]::UTF8; $l.Path; $l.Arguments; $l.WorkingDirectory; $l.ShowCommand");
  const [target, args, cwd, show] = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', probe], { encoding: 'utf8', env: { ...process.env, RH_LINK: f } }).trim().split(/\r?\n/);
  assert.match(target, /powershell\.exe$/i); assert.ok(args.endsWith(`-File "${path.join(ROOT, 'launch.ps1')}"`), args); assert.equal(cwd, ROOT); assert.equal(show, '7');
  await I.remove(); assert.deepEqual(fs.readdirSync(desk), []);
});

test('the installers\' commands: a refusal and a thrown-away icon are remembered, and removing RoundHouse leaves the data', { timeout: 120000 }, t => {
  const dir = temp(t), desk = path.join(dir, 'desk'), data = path.join(dir, 'data'), home = path.join(dir, 'home'); for (const d of [desk, home]) fs.mkdirSync(d);
  const env = { ...process.env, HOME: home, XDG_DATA_HOME: '', ROUNDHOUSE_DATA: data, ROUNDHOUSE_DESKTOP_DIR: desk, ROUNDHOUSE_PORT: '9' };
  const rh = (...a) => { const r = spawnSync(process.execPath, [path.join(ROOT, 'lib', 'installed.js'), ...a], { env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const state = () => { try { return JSON.parse(fs.readFileSync(path.join(data, 'desktop-icon.json'), 'utf8')).state; } catch { return null; } };
  assert.equal(rh('can'), 'yes'); assert.equal(rh('decided'), 'no');
  rh('settle', 'refused'); assert.equal(rh('decided'), 'yes'); assert.match(rh('icon'), /not made again/); assert.deepEqual(fs.readdirSync(desk), []);
  rh('icon', '--again'); assert.equal(fs.readdirSync(desk).length, 1); assert.equal(rh('decided'), 'no');
  for (const f of fs.readdirSync(desk)) fs.rmSync(path.join(desk, f), { recursive: true }); assert.equal(rh('decided'), 'yes', 'thrown away by hand');
  rh('settle', 'pending'); assert.equal(state(), 'made', 'a decision is not overwritten by the Mac\'s "not yet"');
  fs.rmSync(data, { recursive: true }); rh('settle', 'pending'); assert.equal(state(), 'refused'); assert.equal(rh('decided'), 'no'); rh('icon'); assert.equal(state(), 'made');
  assert.match(rh('clean'), /still in/); assert.deepEqual(fs.readdirSync(desk), []); assert.equal(state(), null, 'a later install offers it again'); assert.ok(fs.existsSync(data));
});
