'use strict';
// What the installers and install-linux.sh ask of a copy of RoundHouse, and what the app asks about how it was installed.
// An installer puts installed.json beside server.js: { "kind": "windows" | "mac" | "linux" | "deb", "version", "arch" }.
// A copy from git or a ZIP has none.
//   node lib/installed.js stop                 ends this copy if it is running, and the models it started
//   node lib/installed.js settle made|refused|pending  writes down what the person chose in an installer that made the icon itself
//   node lib/installed.js icon [--again]       makes the desktop icon; without --again not after it was refused or removed
//   node lib/installed.js can                  prints yes when a desktop icon can be made here
//   node lib/installed.js decided              prints yes when the person has refused or removed the icon before
//   node lib/installed.js menu | unmenu        the entry in the applications menu (Linux)
//   node lib/installed.js undo                 takes the icon and the menu entry of this copy away, and remembers it
//   node lib/installed.js clean                before removing this copy: stop it, take its icon and start-at-sign-in away
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const platform = require('./platform');
const { VERSION } = require('./version');

const INFO = (() => { try { return JSON.parse(fs.readFileSync(path.join(platform.ROOT, 'installed.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } })();
const ports = require('./port');
const icon = () => require('./desktopicon').on({ os: platform.OS, root: platform.ROOT, data: platform.DATA, port: ports.toSay(), env: process.env, home: platform.HOME, wsl: platform.WSL, version: VERSION, installed: !!INFO && INFO.kind === 'linux' });

// Refused, removed, or made and since thrown away by hand: then nothing makes it again but the person.
async function decided(I = icon()) { const n = I.note(); return !!n && ((n.state === 'refused' && !n.pending) || n.state === 'removed' || (n.state === 'made' && !await I.find())); }

// Is the process of this copy there, by the note it left at its start (lib/features/where.js)?
function alive(data, root) { try { const w = JSON.parse(fs.readFileSync(path.join(data, 'where.json'), 'utf8')); return w.pid > 0 && platform.samePath(path.resolve(w.root), path.resolve(root)) && platform.running(w.pid); } catch { return false; } }

// Ends this copy the way Quit does. Another copy on the same port is left alone, and nothing is sent to a program that
// does not first prove it is RoundHouse (as in the launchers). True once nothing of this copy answers.
// Only a refused connection means that nothing runs. A computer that is slow or busy answers late (a Mac took 14 s while
// it installed), so each question is asked again until `patience` is over, and then the process itself is looked for:
// taken for no answer, the files would go and RoundHouse and its models stay.
async function stop({ port = ports.now(), data = platform.DATA, root = platform.ROOT, patience = 180000, each = 45000 } = {}) {
  const base = `http://127.0.0.1:${port}/api/`; const nonce = crypto.randomBytes(24).toString('base64url');
  let key = ''; try { key = fs.readFileSync(path.join(data, 'launch.key'), 'utf8').trim(); } catch { return true; }     // never started
  if (!key) return true;
  const headers = { 'X-RoundHouse-Key': key, 'Content-Type': 'application/json' }, pause = () => new Promise(r => setTimeout(r, 200));
  // the answer, 'gone' when nothing listens there, or null when none came in time or it was not RoundHouse's
  const ask = async (what, opts) => {
    for (const end = Date.now() + patience; Date.now() < end; await pause()) {
      try { return await fetch(base + what, { ...opts, signal: AbortSignal.timeout(each) }).then(r => r.json()); } catch (e) { if ((e.cause || {}).code === 'ECONNREFUSED') return 'gone'; if (e instanceof SyntaxError) return null; }
    }
    return null;
  };
  const p = await ask(`ping?nonce=${nonce}`);
  if (!p) return !alive(data, root);
  if (p.proof !== crypto.createHmac('sha256', key).update(`roundhouse-ping:${nonce}`).digest('hex')) return true;
  const about = await ask('about', { headers }); if (about === 'gone') return true;
  if (!about) return false;                                       // it is RoundHouse, and does not say which copy
  if (!platform.samePath(path.resolve(about.app || '.'), path.resolve(root))) return true;
  await fetch(`${base}quit`, { method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(Math.max(patience, 90000)) }).catch(() => {});
  for (const end = Date.now() + patience; Date.now() < end; await pause()) if (await ask('ping') === 'gone') return true;
  return false;
}

// The entry that starts RoundHouse at sign-in, when it is this copy's.
function removeSignIn() {
  const H = platform.HOME;
  const file = platform.WIN ? path.join(process.env.APPDATA || path.join(H, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'RoundHouse.lnk')
    : platform.MAC ? path.join(H, 'Library', 'LaunchAgents', `${require('./mac').AGENT}.plist`) : path.join(process.env.XDG_CONFIG_HOME || path.join(H, '.config'), 'autostart', 'roundhouse.desktop');
  try { const b = fs.readFileSync(file); if (['utf8', 'utf16le'].some(c => [0, 1].some(k => b.subarray(k).toString(c).toLowerCase().includes(platform.ROOT.toLowerCase())))) fs.unlinkSync(file); } catch { /* none */ }
}

async function undo() {
  const I = icon(); const f = await I.find().catch(() => null);
  if (f && I.opensThis(f)) I.removeFile(f);
  if (platform.OS === 'linux' && (I.opensThis(I.menuFile()) || !fs.existsSync(I.menuFile()))) await I.removeMenu();
  return I;
}
async function clean() {
  // the Windows uninstaller takes the files away in any case, so there the icon and the sign-in entry go too
  if (!await stop() && !platform.WIN) { console.error('RoundHouse is still running, so nothing was removed. Quit it in its Settings, then run this again.'); return false; }
  const I = await undo();
  // "made" is forgotten, so a later install offers the icon again. A refusal is kept with the rest of the person's data.
  const n = I.note(); if (n && n.state !== 'refused' && n.state !== 'removed') I.setNote(null);
  if (!process.env.ROUNDHOUSE_DESKTOP_DIR) removeSignIn();
  console.log(`RoundHouse is removed. Your settings, sign-ins and run history are still in ${platform.DATA}, and your model files were not touched. Delete that folder too if you want them gone.`);
  return true;
}

async function main([what, arg]) {
  const I = icon();
  if (what === 'stop') return (await stop()) ? 0 : 1;
  if (what === 'can') { console.log(!I.whyNot() && await I.dir() ? 'yes' : 'no'); return 0; }
  // pending: no for now, unless the installer's next step makes the icon (macOS, where the icon is a package of its own)
  if (what === 'settle' && arg === 'pending') { const n = I.note(); if (!await decided(I) && !(n && n.state === 'made')) I.setNote({ state: 'refused', by: 'installer', pending: true, root: platform.ROOT }); return 0; }
  if (what === 'settle') { const f = arg === 'made' ? await I.find() : null; I.setNote({ state: arg === 'made' ? 'made' : 'refused', by: 'installer', ...(f ? { path: f } : {}), root: platform.ROOT }); return 0; }
  if (what === 'decided') { console.log(await decided(I) ? 'yes' : 'no'); return 0; }
  if (what === 'icon') { if (arg !== '--again' && await decided(I)) { console.log('You removed the desktop icon before, so it was not made again. Add it in Settings.'); return 0; } 
    // could not be made: the "no for now" is taken back, so RoundHouse itself offers it at its first start
    try { console.log(`Desktop icon: ${await I.add('installer')}`); return 0; } catch (e) { if ((I.note() || {}).pending) I.setNote(null); throw e; }
  }
  if (what === 'menu') { console.log(`Menu entry: ${await I.addMenu()}`); return 0; }
  if (what === 'unmenu') { await I.removeMenu(); return 0; }
  if (what === 'undo') { (await undo()).setNote({ state: 'removed', by: 'person', root: platform.ROOT }); return 0; }
  if (what === 'clean') return (await clean()) ? 0 : 3;      // 3: it still runs
  console.error('Use: stop, settle made|refused|pending, can, decided, icon [--again], menu, unmenu, undo or clean.'); return 2;
}

module.exports = { INFO, icon, decided, stop, clean };
if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(e.message); process.exitCode = 1; });
