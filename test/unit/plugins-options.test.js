'use strict';
// Every shipped plug-in can say something true about its start settings (spec section 26):
// (a) a process engine has a help command, its own "options", or "noOptions";
// (b) a service has "options" or "noOptions";
// (c) when its help runs through docker or wsl, every featured flag is in its "options" or in the help recorded in
//     test/fixtures/help/<id>.txt, so the start sheet can offer it even while Docker or WSL is not running;
// (d) every recorded help still lists every featured flag of its plug-in.
// Each system's view of a plug-in is checked: its "windows" or "linux" block replaces whole fields.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { parseHelp } = require('../../lib/helpparse');

const DIR = path.join(__dirname, '..', '..', 'engines');
const HELP = path.join(__dirname, '..', 'fixtures', 'help');

// Plug-ins that fail (c) today. Their featured flags come from the engine's documentation or source, and RoundHouse
// has no recorded help to confirm them; the start sheet offers them marked "listed by the plug-in". A plug-in leaves
// this list when its help is recorded in test/fixtures/help/<id>.txt, or its featured flags get an "options" entry.
const NOT_RECORDED = 'Its engine is not installed on the computer the recordings come from, so no help was recorded.';
const ALLOW_C = {
  'candle-vllm-wsl': NOT_RECORDED, 'frink-docker': NOT_RECORDED, 'infinity-docker': NOT_RECORDED, 'kindi-docker': NOT_RECORDED,
  'krasis-wsl': NOT_RECORDED, 'ktransformers-wsl': NOT_RECORDED, 'lightllm-docker': NOT_RECORDED, 'lightllm-wsl': NOT_RECORDED,
  'litgpt-wsl': NOT_RECORDED, 'lmdeploy-docker': NOT_RECORDED, 'lucebox-docker': NOT_RECORDED, 'max-docker': NOT_RECORDED,
  'max-wsl': NOT_RECORDED, 'mlc-llm-wsl': NOT_RECORDED, 'moe-infinity-wsl': NOT_RECORDED, 'sglang-docker': NOT_RECORDED,
  'sglang-wsl': NOT_RECORDED, 'sonar-wsl': NOT_RECORDED, 'tqllm-wsl': NOT_RECORDED, 'triton-docker': NOT_RECORDED,
  'trtllm-docker': NOT_RECORDED, 'xinfer-wsl': NOT_RECORDED,
  // the help kept on that computer was the image's "'nvidia-smi' command not found" (its help command lacked --gpus all)
  'tei-docker': 'Its only help run on record failed before listing anything.',
  // the help kept was Docker's "cannot connect"; the same vllm serve is recorded as vllm-wsl, from a vLLM version
  // that need not match the image's
  'vllm-docker': 'Its only help run on record was Docker not running; its vLLM version can differ from vllm-wsl\'s.',
  // see ALLOW_D
  'pegainfer-wsl': 'The recorded help does not list --tool-call-parser.',
};
// The pegainfer build recorded does not list --tool-call-parser, which the plug-in (written from v0.1.1's source)
// features. Which one is right depends on the version installed, so neither is changed.
const ALLOW_D = { 'pegainfer-wsl': ['--tool-call-parser'] };
// Foundry Local's notes do not say where its settings are set, so no "noOptions" sentence is certain.
const ALLOW_B = { 'foundry-local': 'Its notes do not say where its load settings are set.' };

const views = () => {
  const out = [];
  for (const f of fs.readdirSync(DIR).filter(x => x.endsWith('.json'))) {
    const raw = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8').replace(/^\uFEFF/, ''));
    for (const os of ['windows', 'linux']) {
      if (raw.platforms != null && ![].concat(raw.platforms).map(x => String(x).toLowerCase()).includes(os)) continue;
      out.push({ id: raw.id || path.basename(f, '.json'), os, m: { ...raw, ...(raw[os] && typeof raw[os] === 'object' ? raw[os] : {}) } });
    }
  }
  return out;
};
const recorded = id => { const f = path.join(HELP, `${id}.txt`); return fs.existsSync(f) ? parseHelp(fs.readFileSync(f, 'utf8')) : null; };
const flagsOf = list => new Set((list || []).flatMap(o => (o && typeof o.flag === 'string' ? [o.flag, ...(o.aliases || [])] : [])));
const viaDockerOrWsl = m => ((m.executable || {}).candidates || []).some(c => /^(docker|wsl)(\.exe)?$/i.test(path.win32.basename(String(c))));

test('(a) a process engine has a help command, its own options, or noOptions', () => {
  const bad = views().filter(({ m }) => m.kind !== 'service' && Array.isArray(m.help) && !m.help.length && !(m.options || []).length && !m.noOptions);
  assert.deepStrictEqual(bad.map(v => `${v.id} (${v.os})`), []);
});

test('(b) a service has options or noOptions', () => {
  const bad = [...new Set(views().filter(({ m }) => m.kind === 'service' && !(m.options || []).length && !m.noOptions).map(v => v.id))];
  assert.deepStrictEqual(bad.filter(id => !ALLOW_B[id]), []);
  assert.deepStrictEqual(Object.keys(ALLOW_B).filter(id => !bad.includes(id)), [], 'a plug-in that passes now comes off the list');
});

test('(c) featured flags of an engine read through docker or wsl are in its options or its recorded help', () => {
  const missing = {};
  for (const { id, os, m } of views()) {
    if (!viaDockerOrWsl(m) || (Array.isArray(m.help) && !m.help.length)) continue;
    const known = new Set([...flagsOf(m.options), ...flagsOf(recorded(id))]);
    const gone = (m.featured || []).filter(f => f && !known.has(f.flag)).map(f => f.flag);
    if (gone.length) (missing[id] = missing[id] || {})[os] = gone;
  }
  assert.deepStrictEqual(Object.keys(missing).filter(id => !ALLOW_C[id]).map(id => `${id}: ${JSON.stringify(missing[id])}`), []);
  assert.deepStrictEqual(Object.keys(ALLOW_C).filter(id => !missing[id]), [], 'a plug-in that passes now comes off the list');
});

test('(d) every recorded help still lists every featured flag of its plug-in', () => {
  const files = fs.readdirSync(HELP).filter(f => f.endsWith('.txt'));
  assert.ok(files.length >= 2);
  for (const f of files) {
    const id = path.basename(f, '.txt');
    const all = views().filter(v => v.id === id);
    assert.ok(all.length, `${f} has no plug-in`);
    const flags = flagsOf(recorded(id));
    assert.ok(flags.size > 10, `${f} is a real help text`);
    const gone = [...new Set(all.flatMap(v => (v.m.featured || []).map(x => x.flag)))].filter(x => !flags.has(x));
    assert.deepStrictEqual(gone, ALLOW_D[id] || [], id);
  }
});

test('every docker help command leaves the image as it is, and a helpStamp only inspects it', () => {
  for (const { id, m } of views()) {
    if (!((m.executable || {}).candidates || []).some(c => /^docker(\.exe)?$/i.test(path.win32.basename(String(c))))) continue;
    for (const args of Array.isArray(m.help) ? m.help : []) {
      if (args[0] !== 'run') continue;
      const i = args.indexOf('--pull');
      assert.ok(i > 0 && args[i + 1] === 'never', `${id}: its help command must say --pull never`);
    }
    if (m.helpStamp) assert.deepStrictEqual(m.helpStamp.slice(0, 2), ['image', 'inspect'], id);
  }
});
