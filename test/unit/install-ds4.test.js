'use strict';
// DwarfStar inside WSL in one click (engines/ds4-wsl.json install.auto, lib/features/updates/sources.js): the plan on a
// computer with WSL, every command as it is run; the model download window with the sizes read from Hugging Face on the
// date in test/fixtures/releases/ds4-models.json; and updates by the newest commit of its main branch (it has no
// releases), read from GitHub's commits feed (test/fixtures/releases/ds4-commits.atom). Nothing here runs WSL.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const platform = require('../../lib/platform');
const engines = require('../../lib/engines');
const SOURCES = require('../../lib/features/updates/sources');
const { pure } = require('../../lib/features/updates');
const MODELS = require('../fixtures/releases/ds4-models.json');
const PLUGIN = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', 'ds4-wsl.json'), 'utf8'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-ds4-'));
const library = 'E:\\models';
const fail = (msg, status) => Object.assign(new Error(msg), { status });
const recipes = (distro = async () => 'Ubuntu') => require('../../lib/features/updates/recipes')({
  ctx: { gpus: async () => [{ name: 'RTX 4090' }], hardware: async () => ({ gpus: [] }), config: { roots: [library] }, engines, manifestOf: () => null }, platform: { ...platform, WIN: true }, fail,
  gh: async () => null, download: async () => '', expected: async () => null, end: () => {}, DIR: tmp, runtimeDir: () => path.join(tmp, 'runtime'), switchTo: () => {}, distro });
// the plug-in as Windows sees it, on whichever system this runs
const { linux: _l, mac: _m, platforms: _p, ...WINDOWS } = JSON.parse(JSON.stringify(PLUGIN)); const m = engines._normalize(WINDOWS, 'ds4-wsl.json');

test('an install inside WSL: build tools and CUDA as root when missing, the hf command, the source and its build, then a model', async () => {
  const p = await recipes().plan(m);
  assert.deepStrictEqual(p.steps.map(s => [s.kind, !!s.root]), [['wsl', true], ['wsl', false], ['wsl', false], ['window', false], ['rescan', false]]);
  const [tools, hf, build, pick] = p.steps;
  assert.match(tools.say, /^Inside WSL, as its administrator \(root\)/);
  assert.ok(tools.script.includes('apt-get install -y -qq build-essential git curl ca-certificates'));
  assert.ok(tools.script.includes('if [ -x /usr/local/cuda/bin/nvcc ] || command -v nvcc >/dev/null 2>&1; then'), 'the CUDA toolkit only when nvcc is not there');
  assert.ok(tools.script.includes('https://developer.download.nvidia.com/compute/cuda/repos/wsl-ubuntu/x86_64/cuda-keyring_1.1-1_all.deb'));
  assert.ok(tools.script.includes('apt-get install -y -qq cuda-toolkit'));
  assert.ok(tools.script.startsWith('. /etc/os-release\nif [ "$ID" != ubuntu ]; then'), 'another distribution is told what to install');
  assert.ok(hf.script.includes('uv tool install --with hf_xet huggingface_hub'));
  assert.strictEqual(build.script, 'export PATH="/usr/local/cuda/bin:$PATH"\nif [ -d ~/ds4/.git ]; then git -C ~/ds4 pull --ff-only; else git clone https://github.com/antirez/ds4.git ~/ds4; fi\ncd ~/ds4\nmake -j"$(nproc)" cuda-generic\ngit rev-parse --short HEAD');
  assert.strictEqual(path.win32.basename(pick.exe).toLowerCase(), 'wsl.exe');
  assert.deepStrictEqual(pick.args.slice(0, 3), ['-e', 'bash', '-lc']);
  assert.ok(pick.args[3].includes("export DS4_GGUF_DIR='/mnt/e/models/ds4'"), pick.args[3]);
  assert.ok(!/["%\r\n]/.test(pick.args[3]), 'the window\'s line holds nothing cmd.exe would act on');
  assert.strictEqual(pick.expect, path.join(library, 'ds4', '*.gguf'));
  assert.strictEqual(pick.soft, true, 'closing the window without downloading leaves a warning, not a failed install');
  assert.ok(p.asks[0].includes('DeepSeek V4 Flash 80.8 to 153.3 GiB'));
  assert.strictEqual(p.exe, null, 'the program stays wsl.exe');
});

test('the models the window offers are download_model.sh\'s own names, each with its size as Hugging Face lists it', async () => {
  const pick = (await recipes().plan(m)).steps.find(s => s.kind === 'window').args[3];
  const offered = [...pick.matchAll(/'([\w.-]+) {2}([^']*), ([\d.]+) GiB'/g)].map(x => ({ name: x[1], gib: x[3] }));
  assert.deepStrictEqual(offered.map(o => o.name), Object.keys(MODELS.models));
  for (const o of offered) assert.strictEqual(o.gib, (MODELS.models[o.name].bytes / 2 ** 30).toFixed(1), o.name);
  assert.ok(pick.includes(`case $REPLY in [1-${offered.length}]) break;; esac`));
  assert.ok(pick.endsWith('set -- $n; ./download_model.sh $1'));
});

test('without a Linux distribution in WSL, nothing is planned', async () => {
  await assert.rejects(recipes(async () => null).plan(m), /has no Linux distribution here/);
});

test('updates: the newest commit of its main branch against the commit its folder is at, rebuilt in place', () => {
  const src = SOURCES['ds4-wsl'];
  assert.strictEqual(src.how, 'commits'); assert.strictEqual(src.versionOf, 'git-wsl');
  const feed = pure.parseAtom(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'releases', 'ds4-commits.atom'), 'utf8'));
  assert.deepStrictEqual(feed.map(e => e.tag), ['dd23541a2df726dae82fbba1cbb4fb233a6e5f02', '9d66991644c8cf523656ec160e02c033ca505c4d']);
  assert.ok(feed.every(e => src.tag.test(e.tag)));
  assert.strictEqual(feed[0].title, 'Stop Mistral generation on invalid image embeddings or unusable logits');
  assert.strictEqual(pure.feedOf(src), 'antirez/ds4#main');
  assert.strictEqual(pure.showTag(src, feed[0].tag), 'dd23541');
  assert.strictEqual(pure.showHave(src, '9d66991644c8cf523656ec160e02c033ca505c4d\n'), '9d66991');
  assert.strictEqual(pure.isNewer(src, feed[0].tag, '9d66991644c8cf523656ec160e02c033ca505c4d'), true);
  assert.strictEqual(pure.isNewer(src, feed[0].tag, 'dd23541a2df726dae82fbba1cbb4fb233a6e5f02'), false);
  assert.strictEqual(pure.isNewer(src, feed[0].tag, null), false, 'an unknown version is never called older');
  assert.deepStrictEqual(src.update.steps, [PLUGIN.install.auto.steps[2]], 'the update is the install\'s own pull and build');
  assert.ok(!src.update.exe, 'in place: there is no second copy');
  // releases are still compared by their numbers
  assert.strictEqual(pure.isNewer(SOURCES.colibri, 'v2.4.0', 'colibri 2.3.0'), true);
  assert.strictEqual(pure.isNewer(SOURCES.colibri, 'v2.4.0', 'colibri 2.4.0'), false);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
