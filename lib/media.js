'use strict';
// FFmpeg for the engines that call it (spec section 39). Many engines read or make sound and video by running programs
// named "ffmpeg" and "ffprobe", which none of their installs bring. A plug-in that needs them says so:
//   "ffmpeg": { "for": "MP3 songs" }                        what does not work without them, in words
//   "ffmpeg": { "for": "videos", "libraries": true }        it loads FFmpeg's libraries instead of running the programs
// Then its install brings them, the check of section 38 runs them, Repair brings them back, and every start finds them on
// its PATH. A computer that has both already gets no second one. RoundHouse has one copy for all engines, in
// <runtime>/ffmpeg/<version>, and an engine is given that one first when it is there. The builds are named here with their checksums, so nothing is looked up and nothing else is
// ever taken. (Names, sizes and checksums read from the two projects' GitHub releases on 2026-12-21.)
//   Windows        gyan.dev's shared build 9.1: the programs with their libraries (GPL 3)
//   macOS, Linux   ffmpeg-static b6.1.1: programs that need no library, for both kinds of processor (GPL)
// FFmpeg's libraries for Linux come from the distribution ("packages": ["ffmpeg-libs"], lib/linux.js).
const fs = require('fs');
const path = require('path');
const platform = require('./platform');
const LX = require('./linux');

const file = (repo, tag, name, size, sha256, more = {}) => ({ name, size, sha256, url: `https://github.com/${repo}/releases/download/${tag}/${name}`, ...more });
const still = (name, size, sha256) => file('eugeneware/ffmpeg-static', 'b6.1.1', name, size, sha256, { as: name.split('-')[0] });
const BUILDS = {
  windows: { version: '9.1', files: [file('GyanD/codexffmpeg', '9.1', 'ffmpeg-9.1-full_build-shared.zip', 104990867, 'd010a19b78d5eae62dca8d4c7f195acd56dae8ed6fb85f72821edd9437da2898')] },
  'mac-arm64': { version: '6.1.1', files: [still('ffmpeg-darwin-arm64', 45568216, 'a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584'), still('ffprobe-darwin-arm64', 45528808, 'bb2db6f5d8cef919da12fbf592119a987202a8c060a886f3cab091f9cab90b64')] },
  'mac-x64': { version: '6.1.1', files: [still('ffmpeg-darwin-x64', 78862176, 'ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894'), still('ffprobe-darwin-x64', 78780408, 'fa3add0ce901f7241abe0dfc0155d958fc834aca3f8ce61f87cc712ae669c1e0')] },
  'linux-arm64': { version: '6.1.1', files: [still('ffmpeg-linux-arm64', 51134160, '6bb182d0d75d23028db82e9e4f723ca69b853d055698486e6984ddb2c06fb8ce'), still('ffprobe-linux-arm64', 50994160, 'd17ae9b4c297d48e2521ba14e417bb0537c6ff77c584cdbcd6bb0d8d0307a2e8')] },
  'linux-x64': { version: '6.1.1', files: [still('ffmpeg-linux-x64', 79826272, 'e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99'), still('ffprobe-linux-x64', 79665792, '4f231a1960d83e403d08f7971e271707bec278a9ae18e21b8b5b03186668450d')] },
};
const NAMES = ['ffmpeg', 'ffprobe'];
const DLL = /^avformat-6[0-3]\.dll$/i;                       // FFmpeg 6 to 9 (basalt, docs/platforms.md)

let runtime = () => null;                                    // set by lib/features/updates.js: a setting can move it
const setRuntime = fn => { runtime = fn; };
// the computer the question is about: this one, unless a plan or a test says otherwise
const here = o => ({ os: platform.OS, arch: process.arch, runtime: runtime(), onPath: platform.onPath, ...o });
const buildFor = h => BUILDS[h.os] || BUILDS[`${h.os}-${h.arch}`] || null;   // Windows on arm64 runs the x64 programs
const rootOf = h => { const b = buildFor(h); return b && h.runtime ? path.join(h.runtime, 'ffmpeg', b.version) : null; };
const MARK = 'complete.txt';                                 // written last, after both programs have run
const exe = (h, n) => (h.os === 'windows' ? `${n}.exe` : n);

// An engine that runs in WSL or Docker cannot use a program of this computer.
const inside = program => /^(wsl|docker)(\.exe)?$/i.test(path.basename(String(program || '')));
const wants = (m, program) => !!(m && m.ffmpeg) && !inside(program) && !(m.ffmpeg.libraries && platform.OS !== 'windows');
function mine(h) { const r = rootOf(h); try { return r && fs.existsSync(path.join(r, MARK)) && NAMES.every(n => fs.existsSync(path.join(r, 'bin', exe(h, n)))) ? path.join(r, 'bin') : null; } catch { return null; } }
function theirs(m, h) {
  if (!m.ffmpeg.libraries) return NAMES.every(n => h.onPath(n));
  return (process.env.PATH || '').split(path.delimiter).some(d => { try { return d && fs.readdirSync(d).some(f => DLL.test(f)); } catch { return false; } });
}
// the folder to put on an engine's PATH, or null: it needs none, or RoundHouse has no copy
const folder = (m, program, o) => (wants(m, program) ? mine(here(o)) : null);
// puts it in front of env's PATH (Windows calls it "Path")
function addTo(env, m, program) {
  const dir = folder(m, program); if (!dir) return env;
  const name = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
  env[name] = [dir, env[name]].filter(Boolean).join(path.delimiter); return env;
}

// The steps that bring it: none when it is there. again: a copy that is there and does not run is fetched anew.
function steps(m, o = {}) {
  const h = here(o); const lib = !!(m && m.ffmpeg && m.ffmpeg.libraries);
  if (!m || !m.ffmpeg || (lib && h.os !== 'windows') || (!o.again && (theirs(m, h) || mine(h)))) return [];
  const b = buildFor(h), root = rootOf(h); if (!b || !root) return [];
  const bin = path.join(root, 'bin'); const done = o.again ? null : path.join(root, MARK);
  return [...b.files.map(f => { const { as, ...rest } = f; const mb = `${(f.size / 1e6).toFixed(0)} MB`;
    return { kind: 'fetch', done, size: f.size, file: { ...rest, sums: null }, cmd: `${f.name} -> ${as ? bin : root}`, ...(as ? { into: bin, as, single: true } : { into: root, strip: 1, single: false }),
      say: `Download ${as || 'FFmpeg'} ${b.version} (${mb}) from ${new URL(f.url).pathname.split('/').slice(1, 3).join('/')} on GitHub and check it. ${m.name} needs it for ${m.ffmpeg.for}. RoundHouse keeps one copy for every engine, in ${root}.` }; }),
  ...NAMES.map(n => ({ kind: 'run', done, exe: path.join(bin, exe(h, n)), args: ['-version'], cwd: bin, ms: 5 * 60000, env: null, cmd: `${n} -version`, say: `Run ${n} once, to see that it works.` })),
  { kind: 'file', done, path: path.join(root, MARK), text: `FFmpeg ${b.version}, put here by RoundHouse for the engines that need it.\n`, cmd: `write ${path.join(root, MARK)}`, say: 'Note that FFmpeg is complete.' }];
}

// What does not run of it, as the engine would find it: [] when all is well. run and env: lib/engines.js. Inside WSL it is asked there.
async function lacking(m, program, run, env) {
  if (!m.ffmpeg || /^docker/i.test(path.basename(String(program || '')))) return [];
  if (m.ffmpeg.libraries && platform.OS === 'linux' && !inside(program)) {
    const r = await run(platform.onPath('ldconfig') || '/sbin/ldconfig', ['-p'], undefined, 15000, env);
    return r.code !== 0 || String(r.text || '').split('\n').some(l => LX.PACKAGES['ffmpeg-libs'].lib.test(l.trim())) ? [] : ["FFmpeg's libraries"];
  }
  if (!inside(program) && !wants(m, program)) return [];
  const gone = [];
  for (const n of NAMES) {
    let r;
    if (inside(program)) r = await run(program, ['-e', 'bash', '-lc', `${n} -version`], undefined, 60000, null, { wake: true });
    else {
      const dir = folder(m, program); const at = dir ? path.join(dir, exe(here(), n)) : platform.onPath(n);
      if (!at) { if (!m.ffmpeg.libraries || !theirs(m, here())) gone.push(n); continue; }
      r = await run(at, ['-version'], path.dirname(at), 30000, env);
    }
    if (r.code !== 0 && !r.timedOut) gone.push(n);
  }
  return gone;
}
// what an answer about it depends on, for the stamp of a kept check
const stamp = (m, program) => (wants(m, program) ? folder(m, program) || (theirs(m, here()) ? 'own' : 'none') : null);
const say = (m, gone) => (gone.length === 1 && NAMES.includes(gone[0]) ? `${gone[0]} is not there or does not run` : gone[0] === NAMES[0] ? `${gone.join(' and ')} are not there or do not run` : `${gone[0]} are not there`) + `, and it needs ${gone.length === 1 && NAMES.includes(gone[0]) ? 'it' : 'them'} for ${m.ffmpeg.for}`;
// Why a plug-in's "ffmpeg" is not right, or null (lib/engines.js).
const problem = f => (!f || typeof f !== 'object' || Array.isArray(f) || typeof f.for !== 'string' || !f.for.trim() || f.for.length > 120 || /[\r\n]/.test(f.for) || (f.libraries != null && f.libraries !== true) || Object.keys(f).some(k => !['for', 'libraries'].includes(k))
  ? 'must be { "for": "MP3 songs" }: what does not work without it, in up to 120 characters; with "libraries": true for an engine that loads FFmpeg\'s libraries.' : null);

module.exports = { BUILDS, NAMES, setRuntime, folder, addTo, steps, lacking, stamp, say, problem };
