// What an install needs to know about a Linux computer, and the only things RoundHouse ever does there as administrator
// (root): installing packages from the distribution's own package manager.
//
// A plug-in's "packages" step names what it needs from PACKAGES below, never a package or a command of its own, so
// nothing a plug-in says can reach a command that runs as root. What is there already is not installed again, so most
// computers never see a password question. How root is reached, the first of these that works:
//   'root'      RoundHouse runs as root already (a container)
//   'sudo'      sudo asks for no password now (sudo -n)
//   'pkexec'    a desktop: Linux shows its own password window, as Windows does
//   'terminal'  none of them (a server, SSH, a service): the exact line to run once in a terminal, and nothing is run
'use strict';
const fs = require('fs');
const { execFile } = require('child_process');

// name -> what it is in words, how to tell it is there, and its packages for each package manager
//   programs: all of them on the PATH; lib: a shared library ldconfig lists; run: a command that ends well
const PACKAGES = {
  'build-essential': { say: 'a C and C++ compiler and make', programs: ['cc', 'c++', 'make'], apt: ['build-essential'], dnf: ['gcc', 'gcc-c++', 'make'], pacman: ['base-devel'] },
  curl: { say: 'curl', programs: ['curl'], apt: ['curl', 'ca-certificates'], dnf: ['curl'], pacman: ['curl'] },
  git: { say: 'git', programs: ['git'], apt: ['git'], dnf: ['git'], pacman: ['git'] },
  'git-lfs': { say: 'git-lfs', programs: ['git-lfs'], apt: ['git-lfs'], dnf: ['git-lfs'], pacman: ['git-lfs'] },
  'python3-venv': { say: 'Python with its venv module', run: ['python3', '-c', 'import venv, ensurepip'], apt: ['python3', 'python3-venv'], dnf: ['python3'], pacman: ['python'] },
  libxml2: { say: 'the library libxml2', lib: /^libxml2\.so\./, apt: d => (d.id === 'ubuntu' && parseFloat(d.version) >= 26 ? ['libxml2-16'] : ['libxml2']), dnf: ['libxml2'], pacman: ['libxml2'] },
  openssl: { say: 'openssl', programs: ['openssl'], apt: ['openssl'], dnf: ['openssl'], pacman: ['openssl'] },
  libnuma: { say: 'the library libnuma', lib: /^libnuma\.so\.1\b/, apt: ['libnuma1'], dnf: ['numactl-libs'], pacman: ['numactl'] },
  libatomic: { say: 'the library libatomic', lib: /^libatomic\.so\.1\b/, apt: ['libatomic1'], dnf: ['libatomic'], pacman: ['gcc-libs'] },
  // FFmpeg 6 to 9 as libraries (Basalt loads them for videos); the programs come from lib/media.js, without a password
  'ffmpeg-libs': { say: "FFmpeg's libraries", lib: /^libavformat\.so\.6[0-3]\b/, apt: ['ffmpeg'], dnf: ['ffmpeg-free'], pacman: ['ffmpeg'] },
};
const MANAGERS = [['apt', 'apt-get'], ['dnf', 'dnf'], ['pacman', 'pacman']];
// apt's package list has to be read again first, and one password window must cover both, so apt goes through this one
// line, which is written here and holds nothing from outside: the packages follow it as arguments ("$@")
const APT = 'export DEBIAN_FRONTEND=noninteractive; apt-get update -qq; exec apt-get install -y -qq -- "$@"';
const commandFor = (mgr, pkgs) => (mgr === 'apt' ? ['sh', '-c', APT, 'sh', ...pkgs] : mgr === 'dnf' ? ['dnf', 'install', '-y', ...pkgs] : ['pacman', '-S', '--needed', '--noconfirm', ...pkgs]);
// the same, as a person would type it
const typed = (mgr, pkgs) => (mgr === 'apt' ? `sudo apt-get update && sudo apt-get install -y ${pkgs.join(' ')}` : `sudo ${(mgr === 'dnf' ? ['dnf', 'install', '-y'] : ['pacman', '-S', '--needed']).concat(pkgs).join(' ')}`);

// how root can be reached: who = { uid, sudo (sudo -n works), pkexec (on the PATH), display, session ('x11', 'wayland', 'tty', …) }
function rootWay(who) {
  if (who.uid === 0) return 'root';
  if (who.sudo) return 'sudo';
  if (who.pkexec && who.display && who.session !== 'tty') return 'pkexec';
  return 'terminal';
}
const asRoot = (way, cmd) => (way === 'root' ? cmd : way === 'sudo' ? ['sudo', '-n', '--', ...cmd] : ['pkexec', ...cmd]);

const osRelease = () => { const o = {}; try { for (const l of fs.readFileSync('/etc/os-release', 'utf8').split('\n')) { const m = l.match(/^([A-Z_]+)="?([^"]*)"?$/); if (m) o[m[1]] = m[2]; } } catch { /* not Linux */ } return { id: String(o.ID || '').toLowerCase(), like: String(o.ID_LIKE || '').toLowerCase(), version: o.VERSION_ID || '', name: o.PRETTY_NAME || o.NAME || 'this Linux' }; };
const glibc = () => { try { return process.report.getReport().header.glibcVersionRuntime || null; } catch { return null; } };
const older = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); return (x[0] - y[0] || (x[1] || 0) - (y[1] || 0)) < 0; };

// Why this computer cannot use a ready-made Linux build, or null. needs: { glibc: '2.38', driver: 580, arm64: 'why not' };
// here: { arch, glibc, nvidia, driver }. Said before anything is downloaded.
function whyNot(name, needs, here) {
  const n = needs || {};
  if (here.arch === 'arm64' && n.arm64) return n.arm64;
  if (here.arch && !['x64', 'arm64'].includes(here.arch)) return `${name} has no ready-made program for this computer's processor (${here.arch}): its Linux builds are for x86_64${n.arm64 ? '' : ' and arm64'}.`;
  if (n.glibc && here.glibc && older(here.glibc, n.glibc)) return `${name}'s ready-made Linux build needs glibc ${n.glibc} or newer, and this Linux has ${here.glibc}. A newer release of your distribution brings it.`;
  if (n.driver && here.nvidia && here.driver && here.driver < n.driver) return `${name}'s ready-made Linux build needs NVIDIA driver ${n.driver} or newer, and this computer has ${here.driver}. Update the driver, then try again.`;
  return null;
}
// The build made for a card, when a project publishes one per generation of NVIDIA card: builds = { '80': 525, '90': 580 }
// (compute capability without the dot -> the oldest driver it runs with). A build runs on cards of the same generation
// that are as new or newer: { build } or { why }.
function buildFor(name, builds, card) {
  if (!card || !card.compute) return { why: `${name} publishes a build for each generation of NVIDIA card, and RoundHouse could not read this computer's card (nvidia-smi did not say its compute capability).` };
  const cc = Math.round(parseFloat(card.compute) * 10); const major = Math.floor(cc / 10);
  const best = Object.keys(builds).map(Number).filter(b => Math.floor(b / 10) === major && b <= cc).sort((a, b) => b - a)[0];
  if (!best) return { why: `${name} publishes no build for this computer's NVIDIA card (compute capability ${card.compute}); it has them for ${Object.keys(builds).map(b => (b / 10).toFixed(1)).join(', ')}.` };
  const drv = parseInt(card.driver, 10) || 0;
  if (drv && drv < builds[best]) return { why: `${name}'s build for this NVIDIA card needs driver ${builds[best]} or newer, and this computer has ${drv}. Update the driver, then try again.` };
  return { build: String(best) };
}

module.exports = ({ onPath, who, has, distro } = {}) => {
  const ends = (exe, args, ms = 8000) => new Promise(res => execFile(exe, args, { timeout: ms, maxBuffer: 8 << 20 }, (e, out) => res(e ? null : String(out))));
  const whoNow = who || (async () => {
    const uid = process.getuid ? process.getuid() : -1; if (uid === 0) return { uid };
    const session = process.env.XDG_SESSION_ID ? String(await ends('loginctl', ['show-session', process.env.XDG_SESSION_ID, '-p', 'Type', '--value']) || '').trim() : process.env.XDG_SESSION_TYPE || '';
    return { uid, sudo: !!onPath('sudo') && await ends('sudo', ['-n', 'true']) != null, pkexec: !!onPath('pkexec'), display: !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY), session };
  });
  let libs = null;
  const hasNow = has || (async name => {
    const p = PACKAGES[name];
    if (p.programs) return p.programs.every(x => onPath(x));
    if (p.run) return !!onPath(p.run[0]) && await ends(p.run[0], p.run.slice(1)) != null;
    if (libs == null) libs = String(await ends(onPath('ldconfig') || '/sbin/ldconfig', ['-p']) || '');
    return libs.split('\n').some(l => p.lib.test(l.trim()));
  });
  // The step that installs what is missing of these names: null when all of it is there, { why } when it cannot be
  // done here, { terminal, say } when only the person can (no desktop to ask for the password), else { way, exe, args, cmd, say }
  async function packages(name, names) {
    const bad = names.find(n => !Object.prototype.hasOwnProperty.call(PACKAGES, n));
    if (bad !== undefined) return { why: `${name} asks for "${bad}", which is not one of the packages RoundHouse installs (${Object.keys(PACKAGES).join(', ')}).` };
    libs = null; const missing = []; for (const n of names) if (!await hasNow(n)) missing.push(n);
    if (!missing.length) return null;
    const what = missing.map(n => PACKAGES[n].say).join(', ');
    const d = distro ? await distro() : osRelease(); const mgr = (MANAGERS.find(([, exe]) => onPath(exe)) || [])[0];
    if (!mgr) return { why: `${name} needs ${what}, and RoundHouse knows how to install that with apt, dnf or pacman only, none of which is on ${d.name}. Install it as ${d.name} says, then try again.` };
    const pkgs = [...new Set(missing.flatMap(n => { const l = PACKAGES[n][mgr]; return typeof l === 'function' ? l(d) : l; }))];
    const way = rootWay(await whoNow()); const line = typed(mgr, pkgs);
    if (way === 'terminal') return { terminal: line, say: `${name} needs ${what}. Installing that needs your password, and there is no desktop here to ask for it.` };
    const [exe, ...args] = asRoot(way, commandFor(mgr, pkgs));
    return { way, exe, args, line, pkgs, cmd: way === 'root' ? line.replace(/sudo /g, '') : way === 'pkexec' ? line.replace(/sudo /g, 'pkexec ').replace(' && pkexec ', ' && ') : line,
      say: `Install ${what} with your distribution's package manager (${pkgs.join(', ')}).${way === 'pkexec' ? ' Linux asks for your password in a window of its own.' : ''}` };
  }
  return { packages, distro: async () => (distro ? distro() : osRelease()) };
};
Object.assign(module.exports, { PACKAGES, rootWay, asRoot, commandFor, typed, whyNot, buildFor, osRelease, glibc, APT });
