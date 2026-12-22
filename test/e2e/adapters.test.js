'use strict';
// Engines whose own interface is not OpenAI's (spec section 36), through the shared address, against stand-ins that
// answer in each engine's real shapes (test/fake-adapters.js).
const test = require('node:test');
const assert = require('node:assert');
const { startHub, waitFor } = require('../harness');

async function run(t, engine, { model = /tiny-test/i, values } = {}) {
  const hub = await startHub({ engines: [engine] }); t.after(() => hub.stop());
  const lib = (await hub.api('library')).models; const m = lib.find(x => model.test(x.name)); assert.ok(m, 'the model is listed');
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine, model: m.id, values } });
  const inst = await waitFor(async () => ((await hub.api('status')).instances || []).find(i => i.id === instance.id && i.status === 'ready'), 20000, 'ready');
  const debug = async () => (await fetch(`http://127.0.0.1:${inst.port}/debug`)).json();
  const post = (p, body, o = {}) => fetch(`${hub.base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...o });
  const refused = async (p, body, status, re) => { const r = await post(p, body); const j = await r.json(); assert.strictEqual(r.status, status, JSON.stringify(j)); assert.match(j.error.message, re); };
  return { hub, m, inst, debug, post, refused };
}
const SAMPLE = Buffer.from('RIFF\x24\0\0\0WAVEfmt sample', 'latin1').toString('base64');

test('Pocket TTS: speech, its voices, a voice sample; never a web address as a voice', { timeout: 60000 }, async t => {
  const { hub, inst, debug, post, refused } = await run(t, 'fake-pocket');
  assert.strictEqual(inst.endpoint, `${hub.base}/v1`, 'the window shows the shared address: its own port has no /v1');
  const r = await post('/v1/audio/speech', { model: inst.alias, input: 'hello', voice: 'alloy', response_format: 'mp3' });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get('content-type'), 'audio/wav'); assert.strictEqual(Buffer.from(await r.arrayBuffer()).toString('latin1', 0, 4), 'RIFF');
  assert.strictEqual((await post('/v1/audio/speech', { input: 'hello', voice: 'Marius' })).status, 200);
  assert.strictEqual((await post('/v1/audio/speech', { input: 'hello', voice_sample: SAMPLE })).status, 200);
  assert.deepStrictEqual((await debug()).log, [{ text: 'hello' }, { text: 'hello', voice_url: 'marius' }, { text: 'hello', wav: { name: 'sample.wav', bytes: 22 } }]);
  await refused('/v1/audio/speech', { input: 'x', voice: 'https://example.com/a.wav' }, 400, /no voice with that name/);
  await refused('/v1/audio/speech', { input: ' ' }, 400, /"input" is empty/);
  await refused('/v1/audio/speech', { input: 'x', voice_sample: 'AAAA' }, 400, /must be a WAV, MP3, FLAC or OGG/);
  await refused('/v1/audio/speech', { input: 'fail' }, 502, /no default voice loaded/);
  await refused('/v1/audio/speech', { input: 'fail', voice_sample: SAMPLE }, 422, /huggingface\.co\/kyutai\/pocket-tts/);
  await refused('/v1/chat/completions', { messages: [] }, 404, /does not answer \/v1\/chat\/completions\. It answers \/v1\/audio\/speech/);
  const v = await hub.api(`media/voices?instance=${inst.id}`); assert.strictEqual(v.default, 'default'); assert.ok(v.voices.includes('alba'));
  const e = (await hub.api('engines')).engines.find(x => x.id === 'fake-pocket');
  assert.deepStrictEqual([e.voices, e.cloning, e.speech], [true, { words: false }, { formats: ['wav'], speed: false }]);
  const { text: log } = await hub.api(`instances/${inst.id}/logs`).then(x => ({ text: JSON.stringify(x) })); assert.ok(!log.includes('hello'), 'the text read aloud is not in the log');
});

test('Fish-Speech: the sample goes with its words, saved voices by name, formats named', { timeout: 60000 }, async t => {
  const { hub, inst, debug, post, refused } = await run(t, 'fake-fish');
  const r = await post('/v1/audio/speech', { input: 'hi', voice_sample: SAMPLE, voice_sample_text: 'the words' });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get('content-type'), 'audio/mpeg');
  assert.strictEqual((await post('/v1/audio/speech', { input: 'hi', voice: 'anna', response_format: 'wav' })).status, 200);
  assert.deepStrictEqual((await debug()).log, [{ text: 'hi', format: 'mp3', streaming: false, references: [{ audio: SAMPLE, text: 'the words' }] }, { text: 'hi', format: 'wav', streaming: false, reference_id: 'anna' }]);
  await refused('/v1/audio/speech', { input: 'hi', voice_sample: SAMPLE }, 400, /words spoken in the voice sample/);
  await refused('/v1/audio/speech', { input: 'hi', voice: 'bob' }, 400, /Its voices: anna/);
  await refused('/v1/audio/speech', { input: 'hi', response_format: 'flac' }, 400, /not "flac"/);
  assert.deepStrictEqual(await hub.api(`media/voices?instance=${inst.id}`), { voices: ['default', 'anna'], default: 'default' });
});

test('ACE-Step: its own model is in the library, a song is asked for, waited for and fetched; settings go as variables', { timeout: 60000 }, async t => {
  const { hub, m, inst, debug, post, refused } = await run(t, 'fake-ace', { model: /Fake songs/, values: { ACESTEP_INIT_LLM: 'false' } });
  assert.deepStrictEqual([m.file, m.runs, m.own.note], ['', ['fake-ace'], 'The first start downloads nothing: it is a stand-in.']);
  assert.deepStrictEqual((await hub.api('media/kinds')).kinds[inst.id], ['music']);
  const r = await post('/v1/audio/music', { prompt: 'calm piano', lyrics: '[Verse]\nla', seconds: 30, seed: 7 });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get('content-type'), 'audio/mpeg'); assert.strictEqual(await r.text(), 'ID3song');
  const d = await debug(); assert.strictEqual(d.llm, 'false');
  assert.deepStrictEqual(d.log, [{ prompt: 'calm piano', lyrics: '[Verse]\nla', audio_format: 'mp3', batch_size: 1, audio_duration: 30, seed: 7, use_random_seed: false }]);
  await refused('/v1/audio/music', { prompt: 'bad' }, 502, /CUDA out of memory/);
  await refused('/v1/audio/music', { prompt: 'x', seconds: 5 }, 400, /"seconds" must be a number from 10 to 600/);
  await refused('/v1/audio/music', {}, 400, /what the music should sound like/);
  const del = await hub.api('library/delete', { method: 'POST', body: { id: m.id } }); assert.ok(del.blocked, 'nothing of it to delete here');
});

test('MinerU: a document in, text and its pieces out; as a form too; stopped when the app goes away', { timeout: 60000 }, async t => {
  const { inst, debug, post, refused, hub } = await run(t, 'fake-mineru');
  const file = Buffer.from('%PDF-1.7 x').toString('base64');
  const j = await (await post('/v1/documents', { file, name: 'private\\papers/Letter.pdf', pages: '1-2' })).json();
  assert.deepStrictEqual(j, { object: 'document', name: 'Letter.pdf', format: 'markdown', text: '# Title\n\n![](images/a.jpg)\n', pieces: [{ name: 'images/a.jpg', type: 'image/jpeg', data: Buffer.from('JPEG').toString('base64') }], structure: [{ type: 'title' }], tier: 'basic' });
  const d = await debug(); assert.strictEqual(d.uploaded, '%PDF-1.7 x');
  assert.deepStrictEqual(d.log, [{ files: [{ file_name: 'document.pdf', bytes: 10 }], ocr_mode: 'auto', page_range: '1-2', output_formats: ['default'] }], 'the name of the file stays here');
  const f = new FormData(); f.set('model', inst.alias); f.set('file', new Blob(['%PDF-form']), 'a.pdf'); f.set('response_format', 'markdown'); f.set('ocr', 'ocr');
  const r = await fetch(`${hub.base}/v1/documents`, { method: 'POST', body: f });
  assert.strictEqual(r.status, 200); assert.match(r.headers.get('content-type'), /text\/markdown/); assert.match(await r.text(), /^# Title/);
  assert.deepStrictEqual([(await debug()).uploaded, (await debug()).log[1].ocr_mode], ['%PDF-form', 'ocr']);
  await refused('/v1/documents', { file: Buffer.from('%PDF broken').toString('base64') }, 422, /password protected/);
  await refused('/v1/documents', { file: Buffer.from('MZ program').toString('base64'), name: 'x.exe' }, 400, /Send a PDF or a picture/);
  await refused('/v1/documents', { url: 'https://example.com/a.pdf' }, 400, /"file" is missing/);
  await refused('/v1/documents', { file, pages: '1; rm' }, 400, /"pages"/);
  const c = new AbortController(); const gone = post('/v1/documents', { file: Buffer.from('%PDF slow').toString('base64') }, { signal: c.signal }).catch(() => 'gone');
  await waitFor(async () => /slow/.test((await debug()).uploaded), 5000, 'sent'); c.abort(); assert.strictEqual(await gone, 'gone');
  await waitFor(async () => (await debug()).cancelled, 5000, 'the engine told to stop');
});

test('LightX2V: pictures pass through unchanged, and the video provider keeps its contract', { timeout: 60000 }, async t => {
  const { inst, debug, post } = await run(t, 'fake-lightx2v');
  assert.strictEqual((await post('/v1/images/generations', { prompt: 'a cat', size: '1024x1024' })).status, 200);
  const { videos } = require('../../lib/adapters').adapterOf(inst); const target = inst;
  assert.deepStrictEqual(videos.limits(target), { image: 'no', sizes: ['1280x704', '704x1280'], seconds: [1, 5], fps: [24, 24], seed: true, negative: true, usual: { size: '1280x704', seconds: 5, fps: 24 }, ours: ['size', 'seconds'] });
  const { id } = await videos.create(target, { prompt: 'waves', negative: 'blurry', size: '704x1280', seconds: 5, seed: 3 });
  const sent = (await debug()).log[1]; assert.match(sent.save_result_path, /^roundhouse-[0-9a-f]{16}\.mp4$/); delete sent.save_result_path;
  assert.deepStrictEqual(sent, { prompt: 'waves', size: [1280, 704], num_frames: 121, negative_prompt: 'blurry', seed: 3 });
  assert.deepStrictEqual([await videos.status(target, id), await videos.status(target, id), await videos.status(target, id)], [{ status: 'queued' }, { status: 'in_progress' }, { status: 'completed' }]);
  const c = await videos.content(target, id); assert.strictEqual(c.type, 'video/mp4'); const got = []; for await (const b of c.stream) got.push(b); assert.strictEqual(Buffer.concat(got).toString(), 'ftypisom');
  assert.deepStrictEqual(await videos.status(target, 'bad'), { status: 'failed', error: 'out of memory' });
  assert.strictEqual(await videos.cancel(target, id), true);
  await assert.rejects(videos.status(target, '../../x'), /not a video of this engine/);
  await assert.rejects(videos.create(target, { prompt: 'x', image: { buf: Buffer.from('x'), type: 'image/png' } }), /started for videos from text/);
  const i2v = { ...target, args: [...target.args, '--task', 't2v', '--task', 'i2v'] };
  assert.strictEqual(videos.limits(i2v).image, 'required'); await assert.rejects(videos.create(i2v, { prompt: 'x' }), /add a picture/);
  await videos.create(i2v, { prompt: 'x', image: { buf: Buffer.from('x'), type: 'image/png' } }); assert.strictEqual((await debug()).log.pop().image_path, 'data:image/png;base64,eA==');
});
