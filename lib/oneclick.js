// The one-click rule (spec sections 1 and 8): every engine RoundHouse offers installs in one click on every system it
// is offered on, or its plug-in says exactly why not. For one system a plug-in is:
//   'download'  RoundHouse downloads and unpacks its release itself (lib/features/updates/sources.js, on Linux only
//               one with a "linux" block there)
//   'steps'     its "install.auto" steps, all of a kind RoundHouse can run on that system
//   'reason'    its "install.manual": the exact reason it cannot be one click there
//   'shared'    on macOS, a plug-in that does not install through Docker: RoundHouse's one-click machinery does not run
//               there yet (SHARED says why), so one sentence covers them all
//   'none'      none of these. A shipped plug-in may not be 'none' (test/unit/oneclick.test.js); a person's own plug-in
//               may, and the Engines page then says "No one-click install".
'use strict';
const SOURCES = require('./features/updates/sources');

const DOWNLOADS = new Set(['llama', 'basalt', 'single', 'zip']);
// the step kinds of lib/features/updates/recipes.js, and the ones that run outside Windows: "script" is PowerShell,
// "setup", "winget" and "window" are Windows programs, and "wsl" and "wsl-python" run through wsl.exe. "sh" (a project's
// shell installer) and "packages" (the distribution's package manager, as root) are for Linux only. On macOS only what
// needs none of the rest
const KINDS = ['docker', 'winget', 'script', 'setup', 'fetch', 'python', 'wsl-python', 'git', 'run', 'wsl', 'window', 'rescan', 'copy', 'file', 'sh', 'packages'];
const MAC_KINDS = new Set(['docker', 'git', 'run', 'rescan', 'copy', 'file']);
const LINUX_KINDS = new Set([...MAC_KINDS, 'fetch', 'python', 'sh', 'packages']);
const KINDS_ON = { windows: new Set(KINDS.filter(k => k !== 'sh' && k !== 'packages')), linux: LINUX_KINDS, mac: MAC_KINDS };
const SYSTEMS = ['windows', 'linux', 'mac'];
const SHARED = "RoundHouse's one-click installs run on Windows, on Linux and through Docker so far. On macOS it cannot yet run a project's installer, unpack a download or make a Python environment, so follow How to get it.";

// the systems a plug-in is offered on (spec section 9: no "platforms" means Windows and Linux)
const systemsOf = raw => (Array.isArray(raw && raw.platforms) ? raw.platforms : raw && raw.platforms ? [raw.platforms] : ['windows', 'linux'])
  .map(x => String(x).toLowerCase()).filter(x => SYSTEMS.includes(x));
// the plug-in as one system sees it: its own block replaces whole fields (a Mac takes "mac", else "linux")
function forSystem(raw, os) {
  const own = raw[os] || (os === 'mac' ? raw.linux : null);
  const m = { ...raw };
  if (own && typeof own === 'object' && !Array.isArray(own)) for (const [k, v] of Object.entries(own)) if (!['id', 'platforms', 'kind', 'windows', 'linux', 'mac'].includes(k)) m[k] = v;
  return m;
}
const kindOf = s => (s && typeof s === 'object' ? KINDS.find(k => s[k] != null) || null : null);

// Why a reason is not good enough, or null. One or two plain sentences naming the step that cannot be automated: not
// empty, at least 30 characters, at most 400, and more than "manual", "not supported" or "not yet".
const VAGUE = new Set(['manual', 'manually', 'install', 'installs', 'installed', 'installation', 'installer', 'not', 'supported', 'unsupported', 'yet', 'available',
  'it', 'is', 'this', 'the', 'a', 'an', 'one', 'click', 'one-click', 'for', 'now', 'right', 'at', 'moment', 'sorry', 'todo', 'tbd', 'possible', 'automatic',
  'automatically', 'automated', 'here', 'no', 'cannot', 'can', 'be', 'done', 'by', 'hand', 'only', 'and', 'or', 'roundhouse', 'engine', 'program']);
function manualProblem(text) {
  if (typeof text !== 'string' || !text.trim()) return 'is empty. Say which step cannot be done in one click and why, in one or two plain sentences.';
  const t = text.trim();
  if (t.length < 30) return `is too short to say why ("${t}"). Name the step that cannot be done in one click and why, such as "Its only download is a setup program that asks questions RoundHouse cannot answer for you."`;
  if (t.length > 400) return 'is longer than two plain sentences. Keep it to the step that cannot be done in one click and why; the details belong in "summary".';
  const words = t.toLowerCase().replace(/[^a-z0-9'-]+/g, ' ').split(' ').filter(Boolean);
  if (words.every(w => VAGUE.has(w))) return `only says it is manual or not supported ("${t}"). Name the step that cannot be done in one click and why.`;
  return null;
}
// The "install" field's own check, for the plug-in as this system sees it (lib/engines.js): a "manual" that says too
// little, or one beside install steps, makes the plug-in broken with this reason.
function checkInstall(install) {
  if (install && install.auto && install.auto.arm64 != null) { const a = manualProblem(install.auto.arm64); if (a) return `Its "install.auto.arm64" (why its install does not work on an arm64 processor) ${a}`; }
  if (!install || typeof install !== 'object' || install.manual == null) return null;
  const p = manualProblem(install.manual); if (p) return `Its "install.manual" ${p}`;
  if (install.auto) return 'Its "install" has both "auto" (one-click install steps) and "manual" (why there are none). Keep the one that is true on this system.';
  return null;
}

// What one system offers for this plug-in (raw: the file as written, with its "windows"/"linux"/"mac" blocks).
// { how, reason?, kinds?, problem? }. arch: the processor, for a Linux build that is not made for arm64 ("arm64" beside
// the steps, or in sources.js, says why not).
function status(raw, os, arch = 'x64') {
  if (!raw || typeof raw !== 'object') return { how: 'none' };
  const m = forSystem(raw, os); const install = m.install && typeof m.install === 'object' ? m.install : {};
  const src = SOURCES[raw.id];
  const arm = why => (os === 'linux' && arch === 'arm64' && why ? { how: 'reason', reason: why } : null);
  if (os === 'windows' && src && DOWNLOADS.has(src.how)) return { how: 'download' };
  if (os === 'linux' && src && src.linux && DOWNLOADS.has(src.linux.how || src.how)) return arm(src.linux.arm64) || { how: 'download' };
  const steps = install.auto && Array.isArray(install.auto.steps) ? install.auto.steps : [];
  if (steps.length) {
    const kinds = [...new Set(steps.map(kindOf))];
    if (kinds.every(k => k && KINDS_ON[os].has(k))) return arm(install.auto.arm64) || { how: 'steps', kinds };
  }
  if (install.manual != null) {
    const p = manualProblem(install.manual);
    return p ? { how: 'none', problem: `"install.manual" ${p}` } : { how: 'reason', reason: install.manual.trim() };
  }
  if (os === 'mac' && install.needs !== 'docker') return { how: 'shared', reason: SHARED };
  return { how: 'none' };
}
// every system the plug-in is offered on -> status
const statusAll = (raw, arch) => Object.fromEntries(systemsOf(raw).map(os => [os, status(raw, os, arch)]));

module.exports = { status, statusAll, systemsOf, forSystem, manualProblem, checkInstall, SHARED, KINDS, KINDS_ON, LINUX_KINDS, MAC_KINDS, kindOf, DOWNLOADS };
