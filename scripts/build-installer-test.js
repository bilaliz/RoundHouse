'use strict';
// Installs a finished file for real, uses it, and removes it (.github/workflows/release.yml, on each system):
//   node scripts/build-installer-test.js <file>
// It writes to the desktop, the menus and the home folder of whoever runs it, so it only runs on a GitHub machine, or on
// Linux with ROUNDHOUSE_DESKTOP_DIR and HOME both set to throw-away folders.
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert/strict');
const { spawnSync, spawn, execFileSync } = require('child_process');
const { VERSION } = require('../lib/version');
const file = path.resolve(process.argv[2] || ''); const kind = file.endsWith('.exe') ? 'windows' : file.endsWith('.pkg') ? 'mac' : file.endsWith('.deb') ? 'deb' : 'linux';
const pretend = process.env.ROUNDHOUSE_DESKTOP_DIR;
if (process.env.GITHUB_ACTIONS !== 'true' && !(kind === 'linux' && pretend && os.homedir().startsWith('/tmp/'))) { console.error('This installs and removes RoundHouse for real. Run it on a GitHub machine only.'); process.exit(2); }

// as a person's own computer: RoundHouse makes no icon when it sees a build machine or no display
const env = { ...process.env, ROUNDHOUSE_NO_DIALOG: '1', ROUNDHOUSE_NO_WINDOW: '1', BROWSER: 'true' }; for (const k of ['CI', 'GITHUB_ACTIONS', 'ROUNDHOUSE_DATA']) delete env[k];
if (process.platform === 'linux') { env.DISPLAY = env.DISPLAY || ':0'; if (!pretend) fs.mkdirSync(path.join(os.homedir(), 'Desktop'), { recursive: true }); }
const PORT = +process.env.ROUNDHOUSE_PORT || 7777, HOME = os.homedir(), L = process.env.LOCALAPPDATA || '';
const share = process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share');
const run = (exe, args, opts = {}) => { console.log(`> ${path.basename(exe)} ${args.join(' ')}`); const r = spawnSync(exe, args, { env, stdio: ['ignore', 'inherit', 'inherit'], timeout: 600000, ...opts }); assert.equal(r.status, 0, `${path.basename(exe)} ended with ${r.status} ${r.error || ''}`); };
const desktop = pretend || (kind === 'windows' ? execFileSync('powershell', ['-NoProfile', '-Command', '[Environment]::GetFolderPath("DesktopDirectory")'], { encoding: 'utf8' }).trim() : path.join(HOME, 'Desktop'));
const AT = {
  windows: { app: path.join(L, 'Programs', 'RoundHouse'), data: path.join(L, 'RoundHouse'), icon: 'RoundHouse.lnk', menu: path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'RoundHouse.lnk') },
  mac: { app: path.join(HOME, 'Applications', 'RoundHouse.app'), data: path.join(HOME, 'Library', 'Application Support', 'RoundHouse'), icon: 'RoundHouse.app' },
  linux: { app: path.join(share, 'roundhouse-app'), data: path.join(share, 'roundhouse'), icon: 'roundhouse.desktop', menu: path.join(share, 'applications', 'roundhouse.desktop') },
  deb: { app: '/opt/roundhouse', data: path.join(share, 'roundhouse'), icon: 'roundhouse.desktop', menu: '/usr/share/applications/roundhouse.desktop' },
}[kind];
const icon = path.join(desktop, AT.icon), note = path.join(AT.data, 'desktop-icon.json');
const there = f => { try { fs.lstatSync(f); return true; } catch { return false; } };
const until = async (what, fn, s = 90) => { for (const end = Date.now() + s * 1000; Date.now() < end; await new Promise(r => setTimeout(r, 500))) { const v = await fn(); if (v) return v; } throw new Error(`Not in ${s} s: ${what}`); };

function install(withIcon) {
  if (kind === 'windows') run(file, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', ...(withIcon ? [] : ['/MERGETASKS=!desktopicon'])]);
  else if (kind === 'linux') run('sh', [file, '--yes', ...(withIcon ? [] : ['--no-desktop-icon'])]);
  else if (kind === 'deb') run('sudo', ['dpkg', '-i', file]);
  else {
    const no = path.join(os.tmpdir(), 'no-icon.plist');
    fs.writeFileSync(no, '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><array><dict><key>choiceIdentifier</key><string>icon</string><key>choiceAttribute</key><string>selected</string><key>attributeSetting</key><integer>0</integer></dict></array></plist>');
    run('installer', ['-verboseR', ...(withIcon ? [] : ['-applyChoiceChangesXML', no]), '-pkg', file, '-target', 'CurrentUserHomeDirectory']);
  }
  assert.ok(there(AT.app), `installed in ${AT.app}`); if (AT.menu) assert.ok(there(AT.menu), 'it is in the menu');
}
async function uninstall() {
  if (kind === 'windows') run(path.join(AT.app, 'unins000.exe'), ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART']);
  else if (kind === 'deb') run('sudo', ['dpkg', '-r', 'roundhouse']);
  else run('sh', [kind === 'mac' ? path.join(AT.app, 'Contents', 'Resources', 'app', 'uninstall.sh') : path.join(AT.app, 'uninstall.sh')]);
  await until('the program is gone', () => !there(AT.app)); if (AT.menu) assert.ok(!there(AT.menu), 'the menu entry is gone'); assert.ok(!there(icon), 'the icon is gone');
  assert.equal(await ping(), null, 'it was stopped'); assert.ok(fs.existsSync(path.join(AT.data, 'config.json')), 'the data was kept');
}
// what answers there, or null when the connection is refused: only then nothing runs. GitHub's Intel Macs are at times so
// busy that an answer takes many seconds, so a late one is waited for and is neither "stopped" nor "did not start".
async function ping() {
  for (const end = Date.now() + 120000; Date.now() < end; await new Promise(r => setTimeout(r, 300))) {
    try { return await fetch(`http://127.0.0.1:${PORT}/api/ping`, { signal: AbortSignal.timeout(30000) }).then(r => r.json()); } catch (e) { if ((e.cause || {}).code === 'ECONNREFUSED') return null; }
  }
  throw new Error(`Something is on port ${PORT} and did not answer in 120 s.`);
}
// what a double-click does: the system opens the icon itself
async function open(what) {
  const [exe, args] = kind === 'windows' ? ['cmd', ['/d', '/c', 'start', '', what]] : kind === 'mac' ? ['open', [what]] : ['gio', ['launch', what]];
  const from = Date.now(); console.log(`> opens ${what}`); spawn(exe, args, { env, stdio: 'ignore', detached: true }).unref();
  await until('RoundHouse answers', async () => ((await ping()) || {}).app === 'roundhouse', 300); console.log(`It answered after ${Math.round((Date.now() - from) / 1000)} s.`);
  const page = await fetch(`http://127.0.0.1:${PORT}/`); assert.equal(page.status, 200); assert.match(await page.text(), /RoundHouse/);
  const headers = { 'X-RoundHouse-Key': fs.readFileSync(path.join(AT.data, 'launch.key'), 'utf8').trim() }; const get = p => fetch(`http://127.0.0.1:${PORT}/api/${p}`, { headers }).then(r => r.json());
  const about = await get('about'); assert.equal(about.version, VERSION); assert.ok(path.resolve(about.app).startsWith(fs.realpathSync(AT.app)) || path.resolve(about.app).startsWith(AT.app), `the installed copy runs, not ${about.app}`);
  await until('config.json is written', () => fs.existsSync(path.join(AT.data, 'config.json')));
  return get;
}

(async () => {
  assert.equal(await ping(), null, `nothing is on port ${PORT} yet`); assert.ok(!there(AT.app), 'not installed yet');
  if (kind === 'deb') {                      // a package cannot ask: RoundHouse does, at its first start
    install(true); assert.ok(!there(icon));
    const get = await open(AT.menu); assert.equal((await until('the question', async () => { const r = await get('desktopicon'); return r.ask && r; })).ask, 'offer');
    await uninstall();
  } else {
    install(true); assert.ok(there(icon), `the icon is on the desktop: ${icon}`); assert.equal(JSON.parse(fs.readFileSync(note, 'utf8')).state, 'made');
    let get = await open(icon); let r = await get('desktopicon'); assert.equal(r.ask, null); assert.equal(r.on, true);
    install(true); assert.ok(there(icon), 'still there after an update');           // over itself, while it runs
    await uninstall();
    install(false); assert.ok(!there(icon), 'refused: no icon');
    get = await open(kind === 'mac' ? AT.app : AT.menu); r = await get('desktopicon'); assert.equal(r.on, false); assert.equal(r.ask, null, 'and it does not ask again');
    await uninstall(); assert.equal(JSON.parse(fs.readFileSync(note, 'utf8')).state, 'refused', 'the refusal is remembered');
  }
  console.log(`${path.basename(file)}: installed, opened from its icon, updated and removed. All good.`);
})().catch(e => {
  let log = ''; try { log = fs.readFileSync(path.join(AT.data, 'roundhouse.err.log'), 'utf8'); } catch { /* it never started */ }
  if (kind !== 'windows') log += spawnSync('sh', ['-c', 'uptime; ps -axo etime,time,command | grep -i roundhouse | grep -v grep | cut -c1-160'], { encoding: 'utf8' }).stdout;   // how busy it was, and what ran
  console.error(`FAILED: ${e.message}\n${log}`);
  // GitHub shows an "::error" line on the run's page to anyone, signed in or not
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::error title=${path.basename(file)}::${`${e.message}\n${log.slice(-1500)}`.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  process.exit(1);
});
