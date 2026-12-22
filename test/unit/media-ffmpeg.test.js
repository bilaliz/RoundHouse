'use strict';
// FFmpeg for the engines that call it (spec section 39, lib/media.js): which file each computer gets, when none is
// fetched, that the engine finds it, that the check of section 38 notices when it is gone, and that Repair brings it
// back. Nothing is downloaded and no real FFmpeg is run: files with its name stand in for it.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const MEDIA = require('../../lib/media');
const IC = require('../../lib/installcheck');
const E = require('../../lib/engines');
const OC = require('../../lib/oneclick');
const platform = require('../../lib/platform');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-media-')); const wasPath = process.env.PATH;
const DIR = path.join(__dirname, '..', '..', 'engines');
const shipped = fs.readdirSync(DIR).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')));
const M = { id: 'media-a', name: 'Media A', ffmpeg: { for: 'MP3 songs' }, command: ['{exe}'], help: [['-e', 'console.log("  --port N\\n  --host H")']] };
const none = () => null;
const os4 = platform.OS; const key = MEDIA.BUILDS[os4] ? os4 : `${os4}-${process.arch}`;
// RoundHouse's copy, as an install leaves it, with empty files for the programs
const copyIn = runtime => { const root = path.join(runtime, 'ffmpeg', MEDIA.BUILDS[key].version), bin = path.join(root, 'bin'); fs.mkdirSync(bin, { recursive: true }); for (const n of MEDIA.NAMES) fs.writeFileSync(path.join(bin, platform.WIN ? `${n}.exe` : n), ''); fs.writeFileSync(path.join(root, 'complete.txt'), ''); return bin; };
test.beforeEach(() => { process.env.PATH = path.join(tmp, 'empty'); MEDIA.setRuntime(() => null); IC.forget(M.id); });
test.after(() => { process.env.PATH = wasPath; MEDIA.setRuntime(() => null); fs.rmSync(tmp, { recursive: true, force: true }); });

test('each system and processor gets both programs, from an https address with its size and checksum', () => {
  for (const [o, names] of [[['windows', 'x64'], ['ffmpeg-9.1-full_build-shared.zip']], [['mac', 'arm64'], ['ffmpeg-darwin-arm64', 'ffprobe-darwin-arm64']], [['mac', 'x64'], ['ffmpeg-darwin-x64', 'ffprobe-darwin-x64']], [['linux', 'x64'], ['ffmpeg-linux-x64', 'ffprobe-linux-x64']], [['linux', 'arm64'], ['ffmpeg-linux-arm64', 'ffprobe-linux-arm64']]]) {
    const s = MEDIA.steps(M, { os: o[0], arch: o[1], runtime: tmp, onPath: none }); const got = s.filter(x => x.kind === 'fetch');
    assert.deepStrictEqual(got.map(x => x.file.name), names); assert.deepStrictEqual(s.slice(got.length).map(x => x.kind), ['run', 'run', 'file'], 'both are run before it is called complete');
    for (const x of got) { assert.match(x.file.url, /^https:\/\/github\.com\//); assert.match(x.file.sha256, /^[0-9a-f]{64}$/); assert.ok(x.file.size > 1e7 && x.size === x.file.size); assert.match(x.say, /Media A needs it for MP3 songs/); }
  }
  assert.deepStrictEqual(MEDIA.steps(M, { os: 'linux', arch: 'riscv64', runtime: tmp, onPath: none }), []);
});

test('nothing is fetched for a computer that has both, for a copy that is there, or for an engine that does not ask', () => {
  const at = { os: os4, arch: process.arch, runtime: path.join(tmp, 'one') };
  assert.deepStrictEqual(MEDIA.steps(M, { ...at, onPath: n => `/bin/${n}` }), []); assert.ok(MEDIA.steps(M, { ...at, onPath: n => (n === 'ffmpeg' ? '/bin/ffmpeg' : null) }).length, 'ffprobe is needed too');
  assert.deepStrictEqual(MEDIA.steps({ ...M, ffmpeg: undefined }, { ...at, onPath: none }), []);
  copyIn(at.runtime); assert.deepStrictEqual(MEDIA.steps(M, { ...at, onPath: none }), []); assert.ok(MEDIA.steps(M, { ...at, onPath: none, again: true }).every(s => s.done === null), 'a repair fetches it all the same');
});

test("RoundHouse's copy is first on the engine's PATH, never for one in WSL or Docker", () => {
  const bin = copyIn(path.join(tmp, 'two')); MEDIA.setRuntime(() => path.join(tmp, 'two'));
  assert.deepStrictEqual(MEDIA.addTo({ Path: 'x' }, M, 'C:/e/srv.exe'), { Path: [bin, 'x'].join(path.delimiter) }); assert.deepStrictEqual(MEDIA.addTo({ PATH: 'x' }, M, 'wsl.exe'), { PATH: 'x' }); assert.deepStrictEqual(MEDIA.addTo({ PATH: 'x' }, M, 'docker'), { PATH: 'x' });
  assert.deepStrictEqual(MEDIA.addTo({ PATH: 'x' }, { id: 'b' }, 'srv'), { PATH: 'x' }); const env = E.helperEnv(M, process.execPath); assert.strictEqual(env[Object.keys(env).find(k => k.toLowerCase() === 'path')].split(path.delimiter)[0], bin, 'its helper commands too');
});

test('the check notices that it is gone: a warning with Repair for a copy that runs, a failed install for a new one', async () => {
  const r = await IC.check(M, process.execPath, { force: true }); assert.strictEqual(r.state, 'ok'); assert.deepStrictEqual(r.ffmpeg, ['ffmpeg', 'ffprobe']);
  const v = IC.verdict(M, process.execPath, r); assert.deepStrictEqual([v.block, v.repair], [false, true]); assert.strictEqual(v.warning, 'It runs, but ffmpeg and ffprobe are not there or do not run, and it needs them for MP3 songs.');
  const p = await IC.prove(M, process.execPath); assert.strictEqual(p.ok, false); assert.match(p.why, /^Ffmpeg and ffprobe are not there|^ffmpeg and ffprobe are not there/i);
  const plain = { ...M, id: 'media-b', ffmpeg: undefined }; assert.strictEqual((await IC.prove(plain, process.execPath)).ok, true); assert.strictEqual((await IC.check(plain, process.execPath)).ffmpeg, undefined);
});

test('asked as the engine would run it, and inside WSL there', async () => {
  const bin = copyIn(path.join(tmp, 'three')); MEDIA.setRuntime(() => path.join(tmp, 'three')); const ran = []; const run = code => async (exe, args) => { ran.push([exe, ...args]); return { code, text: '' }; };
  assert.deepStrictEqual(await MEDIA.lacking(M, 'srv', run(0), {}), []); assert.strictEqual(path.dirname(ran[0][0]), bin); assert.deepStrictEqual(await MEDIA.lacking(M, 'srv', run(1), {}), ['ffmpeg', 'ffprobe'], 'there, but it does not run');
  ran.length = 0; assert.deepStrictEqual(await MEDIA.lacking(M, 'wsl.exe', run(127), {}), ['ffmpeg', 'ffprobe']); assert.deepStrictEqual(ran[0], ['wsl.exe', '-e', 'bash', '-lc', 'ffmpeg -version']); assert.deepStrictEqual(await MEDIA.lacking(M, 'docker', run(1), {}), []);
});

test('Repair brings only FFmpeg when that is all that is missing, also for a copy the person installed', async () => {
  await IC.check(M, process.execPath, { force: true });
  const R = require('../../lib/features/updates/repair')({ ctx: { config: {}, manifestOf: () => M, engines: { resolveExe: () => process.execPath, missing: () => null } }, platform, R: {}, OC: {}, FILE: path.join(tmp, 'installed.json'), fail: s => new Error(s), runtimeDir: () => path.join(tmp, 'four'), isWithin: () => false, active: () => false, currentJob: () => null });
  const p = (await R.repair(M.id, { dry: true })).plan; assert.deepStrictEqual([p.what, p.theirs], ['ffmpeg', false]); assert.match(p.steps[0].say, /^Download FFmpeg|^Download ffmpeg/);
});

test("a plug-in's \"ffmpeg\" is checked when it is loaded", () => {
  for (const bad of [true, {}, { for: '' }, { for: 'a\nb' }, { for: 'x'.repeat(121) }, { for: 'x', url: 'https://x' }, { for: 'x', libraries: 'yes' }]) assert.ok(MEDIA.problem(bad), JSON.stringify(bad));
  assert.throws(() => E._normalize({ id: 'media-c', name: 'C', formats: ['gguf'], command: ['{exe}'], executable: { candidates: ['c'] }, ffmpeg: { url: 'https://x' } }, 'media-c.json'), /"ffmpeg" must be/);
});

test('every shipped engine that needs it says so on each system, and one in WSL installs it there', () => {
  const asks = (id, sys) => !!OC.forSystem(shipped.find(m => m.id === id), sys).ffmpeg;
  for (const id of ['ace-step', 'mistralrs', 'mistralrs-gguf', 'llama-cpp', 'whisper-cpp', 'sd-cpp', 'tensorsharp', 'localai', 'xinference', 'lemonade']) for (const sys of ['windows', 'linux', 'mac']) assert.ok(asks(id, sys), `${id} on ${sys}`);
  assert.ok(asks('omlx', 'mac') && asks('sonar', 'mac') && !asks('sonar', 'linux'));
  for (const m of shipped) { if (m.ffmpeg) assert.strictEqual(MEDIA.problem(m.ffmpeg), null, m.id); const a = (m.install || {}).auto; if (m.ffmpeg && a && a.steps.some(s => s['wsl-python'])) assert.ok(a.steps.some(s => s.root && /apt-get install -y -qq ffmpeg$/.test(s.wsl)), m.id); }
});

test('fetched, checked against its checksum, unpacked where the engine looks for it, and not fetched twice', async () => {
  const { zip } = require('../archives'); const sha = b => require('crypto').createHash('sha256').update(b).digest('hex'); const real = MEDIA.BUILDS[key]; const runtime = path.join(tmp, 'five');
  const body = platform.WIN ? zip([{ name: 'ffmpeg-x/bin/ffmpeg.exe', body: 'a' }, { name: 'ffmpeg-x/bin/ffprobe.exe', body: 'b' }]) : Buffer.from('#!/bin/sh\n'); let sent = body, asked = 0;
  const R = require('../../lib/features/updates/recipes')({ ctx: { gpus: async () => [], config: { roots: [] }, engines: {}, manifestOf: () => null }, platform, fail: s => new Error(s), gh: async () => null, download: async (f, to) => { asked++; fs.writeFileSync(to, sent); return sha(sent); }, expected: async f => f.sha256, end() {}, DIR: tmp, runtimeDir: () => runtime, switchTo() {} });
  const job = () => ({ id: 'j1', engine: M.id, abort: new AbortController(), lines: [] });
  MEDIA.BUILDS[key] = { ...real, files: real.files.map(f => ({ ...f, size: body.length, sha256: sha(body) })) };
  try {
    const steps = MEDIA.steps(M, { runtime, onPath: none }); sent = Buffer.from('something else'); await assert.rejects(R.step(job(), steps[0]), /published checksum/); sent = body;
    for (const s of steps.filter(x => x.kind !== 'run')) await R.step(job(), s);       // the stand-ins are no programs, so they are not run here
    MEDIA.setRuntime(() => runtime); const bin = MEDIA.folder(M, 'srv'); assert.strictEqual(bin, path.join(runtime, 'ffmpeg', real.version, 'bin')); if (!platform.WIN) assert.ok(fs.statSync(path.join(bin, 'ffprobe')).mode & 0o100);
    const n = asked; await R.step(job(), steps[0]); assert.strictEqual(asked, n, 'another install that waited for it finds it there');
  } finally { MEDIA.BUILDS[key] = real; }
});
