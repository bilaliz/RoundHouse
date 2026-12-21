'use strict';
// Moving the data folder out of the app folder (Windows), and keeping it readable by this user only.
//
// Until 0.1.0, Windows kept data/ beside the app. An app folder is often shared or world-writable, and data/ holds
// sign-in tokens and the launch key, so it now lives in %LOCALAPPDATA%\RoundHouse. The first start after an update
// copies the old folder there. The old folder is left as it was, with a note in it: nothing is deleted.
// launch.key is not copied: a new one is made, so a key that others could read stops working.
// Until the rename, the default folder was %LOCALAPPDATA%\Switchboard (Linux ~/.local/share/switchboard), beside
// today's. The first start under the new name copies it the same way, and leaves the old folder exactly as it was.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const SKIP = new Set(['launch.key', 'roundhouse.log', 'roundhouse.err.log', 'switchboard.log', 'switchboard.err.log', 'bin', '.owner-only']);   // made again; logs of the old copy stay with it

// A file already there is kept: it is either one an interrupted copy made, or one the launcher made (its logs).
function copyTree(from, to, skip = new Set()) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (e.isSymbolicLink() || skip.has(e.name)) continue;                                   // never follow links out of the folder
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyTree(a, b);
    else if (e.isFile() && !fs.existsSync(b)) fs.copyFileSync(a, b, fs.constants.COPYFILE_EXCL);
  }
}

// Only this user (and the system account) may open the folder. Windows only; Linux uses mode 0700.
function ownerOnly(dir, platform) {
  if (!platform.WIN) { try { fs.chmodSync(dir, 0o700); } catch { /* not ours to change */ } return true; }
  const mark = path.join(dir, '.owner-only');
  if (fs.existsSync(mark)) return true;
  // the system's own copies, by full path: a whoami or icacls earlier on the PATH (Git's, or a planted one) is not used
  const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  try {
    const sid = (execFileSync(path.join(sys32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }).trim().split(',').pop() || '').replace(/"/g, '');
    if (!/^S-1-5-[\d-]+$/.test(sid)) throw new Error(`unexpected user id "${sid}"`);
    const icacls = args => execFileSync(path.join(sys32, 'icacls.exe'), args, { windowsHide: true, stdio: 'pipe' });
    // The folder alone first; then everything in it is reset to inherit from it. Granting with /T instead puts the
    // folder-only (OI)(CI) entries on each file, which leaves existing files openable by no one.
    icacls([dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '/Q']);
    icacls([path.join(dir, '*'), '/reset', '/T', '/C', '/Q']);
    // RoundHouse must still open its own files. A restricted process (a sandbox) may not count as the owner:
    // then the change is undone and the folder keeps the permissions it had.
    // A file made afterwards can pass where the existing ones fail, so the existing ones are opened too.
    try {
      const existing = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile()).slice(0, 5).map(e => path.join(dir, e.name));
      for (const f of existing) fs.closeSync(fs.openSync(f, 'r+'));
      fs.writeFileSync(mark, 'The data folder is readable by its owner only.\n'); fs.readFileSync(mark);
    }
    catch (e) { icacls([dir, '/reset', '/T', '/C', '/Q']); try { fs.rmSync(mark, { force: true }); } catch { /* not written */ } throw new Error(`this process could not open the folder afterwards (${e.code || e.message}), so it was left as it was`); }
    return true;
  } catch (e) { console.error(`The data folder could not be limited to this user: ${e.message}`); return false; }
}

// Returns { moved: true, from } when a copy was made this start.
function run(platform) {
  const { DATA, LEGACY_DATA } = platform;
  fs.mkdirSync(DATA, { recursive: true });
  let result = { moved: false };
  // only the default place takes over an old folder: a chosen folder (ROUNDHOUSE_DATA, tests) or a portable copy never does
  const isDefault = !process.env.ROUNDHOUSE_DATA && !platform.PORTABLE;
  const hasData = dir => isDefault && dir && dir !== DATA && fs.existsSync(path.join(dir, 'config.json'));
  const legacyHasData = hasData(LEGACY_DATA);
  const oldName = path.join(path.dirname(DATA), platform.WIN ? 'Switchboard' : 'switchboard');   // newer than data\ beside the app
  const from = hasData(oldName) ? oldName : legacyHasData ? LEGACY_DATA : null;
  if (from && !fs.existsSync(path.join(DATA, 'config.json'))) {
    // Copied into the folder itself: the launcher has already made it and holds its log files open there, so it cannot
    // be swapped for a staged copy. config.json goes last: a copy cut short has none, and the next start finishes it.
    try {
      copyTree(from, DATA, new Set([...SKIP, 'config.json']));
      const cfgTmp = path.join(DATA, `config.json.moving-${process.pid}`);
      fs.copyFileSync(path.join(from, 'config.json'), cfgTmp);
      fs.renameSync(cfgTmp, path.join(DATA, 'config.json'));
      if (from === LEGACY_DATA) fs.writeFileSync(path.join(LEGACY_DATA, 'MOVED.txt'),
        `RoundHouse's data now lives in ${DATA}\r\n` +
        `This folder is an old copy, kept in case anything is missing. It holds sign-in tokens: once RoundHouse works, delete it.\r\n` +
        `Replace any tokens it held (Hugging Face, NVIDIA): others could read this folder.\r\n`);
      console.log(`Data copied from ${from} to ${DATA}. The old copy is kept${from === LEGACY_DATA ? '; see MOVED.txt there' : ''}.`);
      result = { moved: true, from };
    } catch (e) {
      console.error(`Moving the data folder failed (${e.message}). The old folder is unchanged; the next start tries again.`);
      result = { moved: false, error: e.message };
    }
  }
  result.ownerOnly = ownerOnly(DATA, platform);
  result.oldCopy = legacyHasData ? LEGACY_DATA : null;
  return result;
}

module.exports = { run, copyTree, ownerOnly };
