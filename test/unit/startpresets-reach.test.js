'use strict';
// What Maximum and Minimum set beside the settings with a role (spec section 43), for an engine nobody wrote anything for.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const SP = require('../../lib/startpresets');
const R = require('../../lib/roles');
const engines = require('../../lib/engines');
const { kindOf, tied } = require('../../lib/startpresets/reach');
const { forbidden } = require('../../lib/startpresets/field');

const G = 2 ** 30;
const opt = (flag, desc = '', more = {}) => ({ flag, aliases: [], type: 'number', desc, ...more });
const CTX = opt('--ctx-size', 'Size of the prompt context.');
const chat = { id: 'c', name: 'Some Model 8B', category: 'chat', size: 8 * G, meta: {} }, film = { id: 'v', name: 'Some Video Model', category: 'media', size: 8 * G, meta: {} };
const shape = { arch: 'llama', layers: 32, kvLayers: 32, heads: 32, kvHeads: 8, keyLen: 128, valLen: 128, ctxTrain: 131072 };
function make(options, { m = {}, model = film, ...rest } = {}) {
  const e = { id: 'e', name: 'Engine', command: ['{exe}'], ...m };
  const b = SP.build({ m: e, options, resolved: R.resolve(e, options), model, shape: model === chat ? shape : null, cards: [{ totalMb: 24576, freeMb: 22528 }], ram: { totalMb: 65536, freeMb: 49152 }, cpu: { real: 8, threads: 16 }, ...rest });
  return Object.fromEntries(b.presets.map(p => [p.id, p]));
}
const VIDEO = [opt('--video-width', 'Width of the video in pixels (64-1920). Default: 832', { default: '832' }), opt('--video-height', 'Height of the video in pixels (64-1088). Default: 480', { default: '480' }),
  opt('--video-frames', 'Frames of a video (1-241). Default: 81', { default: '81' }), opt('--fps', 'Frames per second (1-60). Default: 16', { default: '16' }), opt('--steps', 'Denoising steps (1-100). Default: 30', { default: '30' })];

test('a video engine: Maximum takes the highest it documents, Minimum the lowest that still makes a video', () => {
  const { maximum, minimum, best } = make(VIDEO);
  assert.deepStrictEqual(maximum.values, { '--video-width': '1920', '--video-height': '1088', '--video-frames': '241', '--fps': '60', '--steps': '100' });
  assert.deepStrictEqual(minimum.values, { '--video-width': '256', '--video-height': '256', '--video-frames': '16', '--fps': '8', '--steps': '15' });
  assert.match(maximum.say, /far more memory and time/); assert.deepStrictEqual(best.values, {}); assert.match(best.say, /cannot work out.*keep Engine's own values/);
  const all = make(VIDEO, { model: null }); assert.deepStrictEqual(all.maximum.values, maximum.values, 'for every model at once too'); assert.deepStrictEqual(all.minimum.values, minimum.values);
  assert.deepStrictEqual(make([CTX, ...VIDEO], { model: chat }).maximum.values, { '--ctx-size': '131072' }, 'a chat model makes no video');
});
test('a highest value nobody documents is not made up, and the row says so', () => {
  const { maximum, minimum } = make([opt('--video-frames', 'Frames of a video. Default: 33', { default: '33' }), opt('--steps', 'Denoising steps.')]);
  assert.deepStrictEqual(maximum.values, {}); assert.match(maximum.say, /no highest value that is right for every model for video frames and steps, so those keep its own values/);
  assert.deepStrictEqual(minimum.values, {}); assert.match(minimum.say, /no lowest value/);
});
test('which engines make pictures or video, and not only look at them', () => {
  assert.ok(SP.makesMedia({}, VIDEO)); assert.ok(SP.makesMedia({ tasks: ['text-to-speech'] }, [])); assert.ok(!SP.makesMedia({}, [CTX, opt('--video-fps', 'target video frame rate')])); assert.ok(!SP.makesMedia({ tasks: ['text-generation'] }, [CTX]));
  assert.ok(!/video fps/.test(make([CTX, opt('--video-fps', 'target video frame rate')], { model: null }).maximum.say));
});
test('the plug-in wins, and null leaves a setting alone', () => {
  const m = { ranges: { '--steps': { min: 1, max: 50 } }, presets: { maximum: { values: { '--video-frames': 121, '--fps': null } } } };
  const v = make(VIDEO, { m }).maximum.values; assert.strictEqual(v['--video-frames'], '121'); assert.ok(!('--fps' in v)); assert.strictEqual(v['--steps'], '50');
});
test('settings that are tied to others, may stop the start or are a matter of taste are left alone', () => {
  const at = '(1-64). Default: 4', d = { default: '4' };
  const no = [opt('--max-images', `Images in one request ${at} Requires --mmproj.`, d), opt('--num-frames', `Frames ${at} Cannot be combined with --seconds.`, d), opt('--steps', `Steps ${at} Any other value is refused at startup.`, d),
    opt('--seed', at, d), opt('--temperature', at, d), opt('--timeout', at, d), opt('--draft-steps', at, d), opt('--log-steps', at, d), opt('--max-queue', at, d), opt('--port', at, d), opt('--save-steps', at, d), opt('--retries', at, d),
    opt('--width', `The model drafter's width ${at}`, d), opt('--fps', `Playback rate, not generation work ${at}`, d)];
  const p = make(no); assert.deepStrictEqual(p.maximum.values, {}); assert.deepStrictEqual(p.minimum.values, {});
  assert.ok(!tied(opt('--image-max-n', 'The most images one request may ask for (1..=64); a larger one is refused.')), 'a request turned away is no failed start');
  const half = make([VIDEO[0], opt('--video-height', 'Height in pixels (64-1088). Requires --video-width.')]); assert.ok(!('--video-width' in half.maximum.values), 'width and height go together');
});
test('requests at once: not on an engine where each takes a context, as before', () => {
  const o = [opt('--max-concurrency', 'Requests at once (1-64).')];
  assert.ok(!('--max-concurrency' in make([CTX, ...o], { model: chat }).maximum.values)); assert.ok(!('--max-concurrency' in make([CTX, ...o], { model: null }).maximum.values));
  const s = make([CTX, opt('--speech-max-sessions', 'Transcriptions at once (default: 4; 1..=64)', { default: '4' })], { model: null }); assert.strictEqual(s.maximum.values['--speech-max-sessions'], '64'); assert.strictEqual(s.minimum.values['--speech-max-sessions'], '1');
});
test('memory for kept conversations: half of the computer at most, shared, and off only where nothing needs it', () => {
  const ram = opt('--cache-ram', 'Prompt cache size in MiB (default: 8192, -1 - no limit, 0 - disable)', { default: '8192' }), kept = opt('--conversation-cache-mib', 'RAM budget for parked conversations (default 0 = off)', { default: '0' });
  const one = make([CTX, ram], { model: chat }); assert.strictEqual(one.maximum.values['--cache-ram'], '32768'); assert.strictEqual(one.minimum.values['--cache-ram'], '0'); assert.match(one.maximum.memory.text, /may take up to 32 GB of the computer's memory beside that/); assert.ok(!/beside that/.test(one.minimum.memory.text));
  const two = make([CTX, ram, kept], { model: chat }).maximum.values; assert.strictEqual(two['--cache-ram'], '16384'); assert.strictEqual(two['--conversation-cache-mib'], '16384');
  const tiedTo = make([CTX, ram, opt('--cache-idle-slots', 'save idle slots (default: enabled, requires cache-ram)', { type: 'bool' })], { model: chat }); assert.ok(!('--cache-ram' in tiedTo.minimum.values));
  for (const d of ['page-locked RAM for conversations in MiB, held from the start (default 4096)', 'conversations on disk, in MiB (default 4096)', 'prompt cache in MiB of VRAM (default 4096)']) assert.strictEqual(kindOf(opt('--prompt-cache-mib', d, { default: '4096' })), null, d);
  assert.ok(!('--cache-ram' in make([CTX, ram], { model: chat, ram: null, cards: [] }).maximum.values), 'nothing without knowing the memory');
});
test('the longest answer: no limit where the engine has one, half of the context where that is the limit, never cut by Minimum', () => {
  const n = opt('--predict', 'tokens to predict (default: 128, -1 = infinity)', { default: '128' }), m = { ranges: { '--max-tokens': { min: 1, max: { of: 'model.context' } } } }, t = opt('--max-tokens', 'Tokens of an answer');
  const a = make([CTX, n], { model: chat }); assert.strictEqual(a.maximum.values['--predict'], '-1'); assert.ok(!('--predict' in a.minimum.values));
  assert.strictEqual(make([CTX, t], { m, model: chat }).maximum.values['--max-tokens'], '65536');
  const all = make([CTX, t], { m, model: null }).maximum; assert.ok(!('--max-tokens' in all.values)); assert.ok(all.depends.some(d => d.flag === '--max-tokens'), 'worked out for each model');
});
test('abilities: off for Minimum, on for Maximum only where the makers say it is for the models that can', () => {
  const o = [CTX, opt('--vision', 'let the model read pictures. Default: on when the model can', { type: 'enum', choices: ['off', 'on'] }), opt('--audio', 'Load the audio part.', { type: 'bool' }), opt('--no-mmproj', 'Text only.', { type: 'bool' }), opt('--mmproj-auto', 'use the projector if available', { type: 'bool', negate: '--no-mmproj-auto', aliases: ['--no-mmproj-auto'] })];
  const { maximum, minimum } = make(o, { model: chat });
  assert.strictEqual(maximum.values['--vision'], 'on'); assert.ok(!('--audio' in maximum.values)); assert.ok(!('--no-mmproj' in maximum.values)); assert.strictEqual(maximum.values['--mmproj-auto'], 'on');
  assert.strictEqual(minimum.values['--vision'], 'off'); assert.strictEqual(minimum.values['--no-mmproj'], true); assert.strictEqual(minimum.values['--mmproj-auto'], 'off');
  assert.ok(!('--vision' in make(o, { m: { tasks: ['text-to-image'] } }).minimum.values), 'not on an engine that is for pictures');
});
test('lists: the largest size, the largest batch and full precision', () => {
  const o = [opt('--resolution', 'Size of the picture', { type: 'enum', choices: ['1024x1024', '480p', '1080p', 'auto'] }), opt('--ubatch-size', 'Batch', { type: 'enum', choices: ['-1', '64', '128', '512', '4096'], default: '512' }), opt('--dtype', 'Precision of the weights', { type: 'enum', choices: ['auto', 'float16', 'float32'] })];
  const { maximum, minimum } = make(o); assert.deepStrictEqual(maximum.values, { '--resolution': '1080p', '--ubatch-size': '4096', '--dtype': 'float32' }); assert.deepStrictEqual(minimum.values, { '--resolution': '480p', '--ubatch-size': '128', '--dtype': 'float16' });
  assert.ok(!('--dtype' in make([CTX, o[2]], { model: chat }).maximum.values), 'a chat model keeps the precision it was saved in');
});
test('best, for a video model: the makers\' own numbers for that model, else the engine\'s, and it says which', () => {
  const m = { presets: { recommended: { why: 'None in general.', checked: '2026-12-21', models: [{ match: 'some.video', values: { '--steps': 8, '--video-frames': 121 }, source: 'https://example.com/m' }] } } };
  const { best } = make(VIDEO, { m }); assert.deepStrictEqual(best.values, { '--steps': '8', '--video-frames': '121' }); assert.match(best.say, /numbers Engine's makers recommend for this model/); assert.strictEqual(best.from['--steps'].url, 'https://example.com/m');
  assert.deepStrictEqual(make(VIDEO, { m, model: { ...film, name: 'Other' } }).best.values, {});
  assert.deepStrictEqual(make(VIDEO, { m, model: null }).best.depends.map(d => d.flag).sort(), ['--steps', '--video-frames']);
});
test('a plug-in\'s sentence about its own values is not shown where this copy of the engine has none of them', () => {
  const m = { presets: { maximum: { values: { '--gpu-only': true }, say: 'Everything stays on the card.' } } };
  assert.ok(!/stays on the card/.test(make(VIDEO, { m }).maximum.say)); assert.match(make([...VIDEO, opt('--gpu-only', '', { type: 'bool' })], { m }).maximum.say, /stays on the card/);
});
test('the row says in one line how many settings a preset sets', () => {
  const { reach } = require('../../public/features/start-presets.js');
  assert.strictEqual(reach({ values: { a: 1, b: 2 }, depends: [] }, 'Engine'), "Sets 2 settings; the others keep Engine's own values."); assert.match(reach({ values: { a: 1 }, depends: [] }, 'Engine'), /^Sets one setting;/);
  assert.strictEqual(reach({ values: {}, depends: [] }, 'Engine'), "Sets nothing: every setting keeps Engine's own value."); assert.match(reach({ values: {}, depends: [{}] }, 'Engine'), /the same for every model/);
});
test('every shipped engine: what is reached is never forbidden, tied to another setting or outside its limits', () => {
  const dir = path.join(__dirname, '..', '..', 'engines');
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); const options = engines.pluginOptions(m); if (!SP.has(options)) continue;
    for (const model of [null, chat, film]) for (const id of ['maximum', 'minimum']) {
      const p = make(options, { m, model })[id]; const own = ((m.presets || {})[id] || {}).values || {};
      for (const [flag, v] of Object.entries(p.values)) { if (flag in own) continue; const o = options.find(x => x.flag === flag); assert.ok(!forbidden(flag, o, { value: v, given: true }), `${m.id} ${flag}`); if (kindOf(o)) assert.ok(!tied(o) || Object.values(R.resolve(m, options)).some(r => (r.flags || []).includes(flag)), `${m.id} ${id} ${flag}`); }
    }
  }
});

test('a value that cannot stand beside a setting the person has is left out, wherever that setting is', () => {
  const SS = require('../../lib/startsettings'); const W = require('../../public/features/start-presets.js');
  const options = [CTX, opt('--cache-ram', 'RAM budget for parked conversations in MiB (default 0 = off)', { default: '0' }), opt('--kv-disk', 'Keep the cache on disk.', { type: 'text', aliases: ['-kd'] }), opt('--parallel', 'Requests at once.')];
  const m = { presets: { maximum: { unless: { '--cache-ram': ['-kd', '--unlisted'] } } } }; const max = make(options, { m, model: chat }).maximum;
  assert.strictEqual(max.values['--cache-ram'], '32768'); assert.deepStrictEqual(max.unless, [{ flag: '--cache-ram', names: ['--kv-disk', '-kd', '--unlisted'], label: 'cache ram' }]);
  const clash = make(options, { m: { presets: { maximum: { unless: { '--cache-ram': ['--ctx-size'] } } } }, model: chat }).maximum; assert.ok(!('--cache-ram' in clash.values), 'never both from one preset'); assert.ok(!/beside that/.test(clash.memory.text));
  const resolved = R.resolve({ id: 'e', name: 'Engine' }, options); const none = { values: {}, extra: '' };
  const go = ({ engine = none, own = none, level = 'model', unless = max.unless, loads = null }) => SS.settle({ engine: 'e', model: 'm', resolved, o: { options }, loads, preset: { ...max, unless },
    config: { defaults: { e: { ...engine, ...(level === 'engine' ? { preset: 'maximum' } : {}) } }, launches: { 'e::m': { ...own, base: none, ...(level === 'model' ? { preset: 'maximum' } : {}) } } } });
  for (const level of ['model', 'engine']) {
    const has = x => go({ level, ...x }).values['--cache-ram']; const at = (v, extra = '') => ({ values: v, extra });
    assert.strictEqual(has({}), '32768'); assert.strictEqual(go({ level, own: at({ '--kv-disk': 'x' }) }).preset.flags.includes('--cache-ram'), false);
    assert.strictEqual(has({ own: at({ '--kv-disk': 'x' }) }), undefined); assert.strictEqual(has({ engine: at({ '--kv-disk': 'x' }) }), undefined);
    assert.strictEqual(has({ own: at({}, '--unlisted') }), undefined, 'in the extra arguments, not in the list'); assert.strictEqual(has({ own: at({}, '-kd=/tmp/x') }), undefined);
    assert.strictEqual(has({ own: at({ '--kv-disk': 'off' }) }), '32768', 'switched off'); assert.strictEqual(has({ own: at({ '--kv-disk': 'x', '--cache-ram': '500' }) }), '500', 'set by hand stays');
  }
  assert.strictEqual(go({ level: 'engine', unless: [{ flag: '--cache-ram', names: ['--ctx-size'] }], loads: { context: 9000 } }).values['--cache-ram'], undefined, 'the shared settings count');
  // in the sheet: out while the other is on, back when it is not
  const st = { values: { ...max.values }, extra: '', shown: { ...max.values }, out: {} }; assert.strictEqual(W.makeRoom(max, st), null);
  const a = W.makeRoom(max, { ...st, values: { ...st.values, '--kv-disk': 'x' } }); assert.ok(!('--cache-ram' in a.values) && !('--cache-ram' in a.shown)); assert.deepStrictEqual(a.out, { '--cache-ram': '--kv-disk' });
  assert.strictEqual(W.makeRoom(max, { ...a, extra: '' }), null, 'settled'); assert.strictEqual(W.reach(max, 'Engine', a.out), W.reach({ ...max, values: a.values && a.shown }, 'Engine'));
  const { '--kv-disk': gone, ...rest } = a.values; const b = W.makeRoom(max, { ...a, values: rest, extra: '' }); assert.strictEqual(b.values['--cache-ram'], '32768'); assert.deepStrictEqual(b.out, {});
  assert.strictEqual(W.makeRoom(max, { ...st, values: { ...st.values, '--cache-ram': '500', '--kv-disk': 'x' } }), null, 'one set by hand is not touched');
});
test('Basalt: Maximum leaves its conversation memory out beside --kv-disk', () => {
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', 'basalt.json'), 'utf8')); const options = [opt('--max-context', 'Context'), opt('--conversation-cache-mib', '--serve: RAM budget for parked conversations (default 0 = off)', { default: '0' })];
  const { maximum } = make(options, { m, model: chat }); assert.strictEqual(maximum.values['--conversation-cache-mib'], '32768');
  assert.deepStrictEqual(Object.keys(require('../../lib/startsettings').beside(maximum.values, maximum.unless, { values: {}, extra: '--kv-disk D' })), ['--max-context']);
});

test('Maximum never goes below what a model gets by itself, and Minimum never above it', () => {
  const m = { presets: { maximum: { values: { '--video-width': 1344, '--video-height': 768, '--video-frames': 121 } }, minimum: { values: { '--video-width': 768, '--video-height': 448, '--video-frames': 17 } } },
    usual: { '--video-width': { text: 'Set by the model', models: [{ match: 'small', value: 640 }, { match: 'big', value: 2048 }] }, '--video-height': { text: 'Set by the model', models: [{ match: 'small', value: 384 }, { match: 'big', value: 2048 }] } } };
  const list = [opt('--video-width', 'Width of the video.'), opt('--video-height', 'Height of the video.'), opt('--video-frames', 'Frames of a video.')]; const of = name => make(list, { m, model: { ...film, name } });
  const small = of('Small Film'), big = of('Big Film'), other = of('Other Film');
  assert.strictEqual(small.maximum.values['--video-width'], '1344'); assert.deepStrictEqual(small.minimum.values, { '--video-frames': '17' }); assert.match(small.minimum.say, /Already smaller by itself for this model, so left as it is: .*width and .*height/i);
  assert.deepStrictEqual(big.maximum.values, { '--video-frames': '121' }); assert.match(big.maximum.say, /Already larger by itself/); assert.strictEqual(big.minimum.values['--video-width'], '768');
  assert.strictEqual(other.maximum.values['--video-width'], '1344'); assert.strictEqual(other.minimum.values['--video-width'], '768', 'nothing known of this model');
});
