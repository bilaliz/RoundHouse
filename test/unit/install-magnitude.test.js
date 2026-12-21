'use strict';
// Magnitude in one click (engines/magnitude.json install.auto): its own installer for the command alone, which needs no
// administrator rights and updates itself afterwards (lib/features/updates/sources.js, "how": "self"). Its releases are
// tagged "@magnitudedev/cli@<version>" (test/fixtures/releases/magnitude.json and magnitude-releases.atom, read from
// GitHub on the date they give). Nothing here runs the installer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const platform = require('../../lib/platform');
const engines = require('../../lib/engines');
const SOURCES = require('../../lib/features/updates/sources');
const { pure } = require('../../lib/features/updates');
const FIX = require('../fixtures/releases/magnitude.json');
const PLUGIN = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', 'magnitude.json'), 'utf8'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-magnitude-'));
const fail = (msg, status) => Object.assign(new Error(msg), { status });
const R = require('../../lib/features/updates/recipes')({
  ctx: { gpus: async () => [], config: { roots: [] }, engines, manifestOf: () => null }, platform: { ...platform, WIN: true }, fail,
  gh: async () => null, download: async () => '', expected: async () => null, end: () => {}, DIR: tmp, runtimeDir: () => path.join(tmp, 'runtime'), switchTo: () => {} });
// the plug-in as Windows sees it, on whichever system this runs
const { linux: _l, mac: _m, platforms: _p, ...WINDOWS } = JSON.parse(JSON.stringify(PLUGIN)); const m = engines._normalize(WINDOWS, 'magnitude.json');

test('the install runs Magnitude\'s own installer for the command alone, and RoundHouse then uses the command it puts in place', async () => {
  const p = await R.plan(m);
  assert.deepStrictEqual(p.steps.map(s => [s.kind, s.cmd]), [['script', 'irm https://magnitude.dev/install.ps1 | iex']]);
  assert.match(p.steps[0].say, /with no desktop app/);
  assert.match(p.steps[0].say, /needs no administrator rights/);
  assert.strictEqual(path.basename(p.exe), 'magnitude.exe');
  assert.ok(/Programs[\\/]Magnitude CLI[\\/]magnitude\.exe$/.test(p.exe), p.exe);
  assert.ok(PLUGIN.executable.candidates.includes('%LOCALAPPDATA%/Programs/Magnitude CLI/magnitude.exe'), 'where its installer puts the command is one of the places RoundHouse looks');
});

test('its releases are found by their tags, and it updates itself', () => {
  const src = SOURCES.magnitude;
  assert.strictEqual(src.how, 'self'); assert.ok(!src.update, 'RoundHouse runs nothing to update it');
  const feed = pure.parseAtom(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'releases', 'magnitude-releases.atom'), 'utf8'));
  assert.deepStrictEqual(feed.map(e => e.tag), ['@magnitudedev/cli@0.3.47']);
  assert.ok(src.tag.test(feed[0].tag) && src.tag.test(FIX.releases[0].tag_name));
  assert.strictEqual(pure.showTag(src, feed[0].tag), '0.3.47');
  assert.strictEqual(pure.isNewer(src, feed[0].tag, 'magnitude 0.3.46'), true);
  assert.strictEqual(pure.isNewer(src, feed[0].tag, '0.3.47'), false);
  // the installer's own download for this computer is one of the release's files (cli-only, Windows x64)
  assert.ok(FIX.releases[0].assets.some(a => a.name === 'magnitude-cli-only-windows-x64-msvc.tar.gz' && a.size === 170575386));
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
