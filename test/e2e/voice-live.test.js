'use strict';
// The voice conversation of Chat with a model that hears and speaks by itself: the microphone goes to it all the time, its
// voice is played, talking over it stops it, and every answer is kept as a turn with the recording of what was said.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startHub, waitFor } = require('../harness');
const { openWindow } = require('../window');

test('a live conversation in Chat', { timeout: 90000 }, async t => {
  const hub = await startHub({ engines: ['fake'], env: { FAKE_AUDIO_IN: 'live' } }); t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name)); const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id } });
  await waitFor(async () => (await hub.api('status')).features.hearing[instance.id] === 'live', 20000, 'a model that talks');
  const W = await openWindow(hub, { view: 'chat' }); t.after(() => W.close()); const AX = W.w.AX; let samples, closed = 0; const played = []; const sockets = [];
  W.w.WebSocket = class extends WebSocket { constructor(u) { super(u); sockets.push(this); } };
  W.w.AudioContext = class { constructor() { this.currentTime = 0; this.state = 'running'; } createBuffer(c, n, rate) { return { n, rate, copyToChannel() {} }; } createBufferSource() { const s = { connect() {}, start() { played.push(s); }, stop() { s.stopped = true; } }; return s; } close() { return Promise.resolve(); } };
  AX.mic = async o => { samples = o.onSamples; return { close() { closed++; }, cancel() {} }; }; AX.ensure = AX.transcribe = async () => { throw new Error('nothing is written down here'); }; AX.stopSpeaking = () => {};
  const say = (secs, loud) => { for (let k = 0; k < secs * 10; k++) samples(Float32Array.from({ length: 4800 }, (_, n) => (loud ? 0.3 * Math.sin(n / 20) : 0)), 48000); };
  const state = () => W.doc.querySelector('.cx-call').textContent, turns = () => [...W.doc.querySelectorAll('.cx-msg.user')].length, talk = () => W.button('Start a voice conversation').click();
  await W.until(() => W.button('Start a voice conversation') && W.get(`(S.status.features.hearing || {})[${JSON.stringify(instance.id)}] === 'live'`), 'Chat');

  talk(); await W.until(() => samples && /A live conversation/.test(state()), 'it to listen');
  say(1, true); await W.until(() => /Hearing you/.test(state()), 'it to hear'); say(1, false); await W.until(() => /Answer 1\./.test(W.text()), 'the first answer');
  await W.until(() => /Speaking/.test(state()) && played.length === 1, 'its voice'); assert.equal(played[0].buffer.rate, 24000); assert.equal(played[0].buffer.n, 4800); assert.equal(turns(), 1); assert.ok(W.doc.querySelector('.cx-msg.user audio'), 'what was said can be played');
  say(1, true); await W.until(() => played[0].stopped, 'it to stop when talked over'); await W.until(() => /You talked over it/.test(W.text()), 'that is said');
  say(1, false); await W.until(() => /Answer 2\./.test(W.text()) && played.length === 2, 'the second answer');
  // it had finished, only its sound was still playing
  await new Promise(r => setTimeout(r, 500)); say(1, true); await W.until(() => played[1].stopped, 'the sound to stop'); say(1, false); await W.until(() => played.length === 3, 'the third'); await new Promise(r => setTimeout(r, 400)); played[2].onended(); await W.until(() => /Listening/.test(state()), 'it to listen again');
  W.button('End').click(); await W.until(() => sockets[0].readyState === 3, 'the connection to close'); assert.equal(closed, 1); assert.equal(W.doc.querySelector('.cx-call').hidden, true);
  const c = await waitFor(async () => { const l = (await hub.api('chat')).conversations; const x = l[0] && await hub.api(`chat/${l[0].id}`); return x && x.sides[0].messages.length === 6 && Object.keys(x.images).length === 3 && x; }, 10000, 'the saved conversation');
  assert.deepEqual(c.sides[0].messages.filter(m => m.role === 'assistant').map(m => m.content), ['Answer 1.', 'Answer 2.', 'Answer 3.']); assert.ok(c.sides[0].messages[0].voice.secs >= 0.9 && c.sides[0].messages[0].voice.secs < 3, `${c.sides[0].messages[0].voice.secs}`);
  // the engine goes: the person is told, and the microphone is let go
  samples = null; talk(); await W.until(() => samples && /A live conversation/.test(state()), 'a second conversation'); await hub.api(`instances/${instance.id}/stop`, { method: 'POST', body: {} });
  await W.until(() => /ended the conversation/.test(W.doc.querySelector('.cx-status').textContent), 'the reason'); assert.equal(closed, 2); assert.deepEqual(W.errors, []);
});

test('the page may run the part that reads the microphone', async t => {
  const hub = await startHub({}); t.after(() => hub.stop()); const fs = require('fs'), path = require('path'), dir = path.join(__dirname, '..', '..', 'public');
  const page = await fetch(hub.base), rule = page.headers.get('content-security-policy'); assert.match(rule, /script-src 'self';/);
  // so every script comes from RoundHouse itself: none is made by the page, which a browser would refuse to run
  for (const f of ['app.js', ...fs.readdirSync(path.join(dir, 'features')).filter(x => x.endsWith('.js')).map(x => `features/${x}`)]) assert.doesNotMatch(fs.readFileSync(path.join(dir, f), 'utf8'), /new Blob\([^)]*javascript/, f);
  const name = /const TAP = '([\w-]+\.js)'/.exec(fs.readFileSync(path.join(dir, 'features', 'assist.js'), 'utf8'))[1], r = await fetch(`${hub.base}/${name}`);
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /javascript/); const code = await r.text(); assert.match(code, /registerProcessor\('sb-tap'/); new Function('AudioWorkletProcessor', 'registerProcessor', code)(class {}, () => {});
});

test('a live conversation in turns, as llama.cpp holds it: only what is said is sent, and a pause asks for the answer', { timeout: 90000 }, async t => {
  const hub = await startHub({ engines: ['fake'], env: { FAKE_AUDIO_IN: 'turns' } }); t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name)); const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id } });
  await waitFor(async () => (await hub.api('status')).features.hearing[instance.id] === 'turns', 20000, 'a model that takes turns');
  const W = await openWindow(hub, { view: 'chat' }); t.after(() => W.close()); const AX = W.w.AX; let samples; const played = [], sent = [];
  W.w.WebSocket = class extends WebSocket { send(d) { sent.push(JSON.parse(d)); super.send(d); } };
  W.w.AudioContext = class { constructor() { this.currentTime = 0; this.state = 'running'; } createBuffer(c, n, rate) { return { n, rate, copyToChannel() {} }; } createBufferSource() { const s = { connect() {}, start() { played.push(s); }, stop() { s.stopped = true; } }; return s; } resume() { return Promise.resolve(); } close() { return Promise.resolve(); } };
  AX.mic = async o => { samples = o.onSamples; return { close() {}, cancel() {} }; }; AX.ensure = AX.transcribe = async () => { throw new Error('nothing is written down here'); }; AX.stopSpeaking = () => {};
  const say = (secs, loud) => { for (let k = 0; k < secs * 10; k++) samples(Float32Array.from({ length: 4800 }, (_, n) => (loud ? 0.3 * Math.sin(n / 20) : 0.0005 * Math.sin(n / 9))), 48000); };
  const state = () => W.doc.querySelector('.cx-call').textContent, count = type => sent.filter(m => m.type === type).length;
  await W.until(() => W.button('Start a voice conversation') && W.get(`(S.status.features.hearing || {})[${JSON.stringify(instance.id)}] === 'turns'`), 'Chat');
  W.button('Start a voice conversation').click(); await W.until(() => samples && /A short pause sends it/.test(state()), 'it to listen');
  await W.until(() => count('session.update') === 1, 'how it is asked'); assert.deepEqual(sent[0].session.output_modalities, ['text', 'audio']); assert.equal(sent[0].session.audio.input.format.rate, 16000);

  say(3, false); await new Promise(r => setTimeout(r, 200)); assert.equal(count('input_audio_buffer.append'), 0, 'a silent room is not sent');
  say(2, true); await W.until(() => /Hearing you/.test(state()), 'it to hear'); assert.equal(count('response.create'), 0); say(0.5, false); await new Promise(r => setTimeout(r, 200)); assert.equal(count('response.create'), 0, 'a breath is not the end');
  say(1, false); await W.until(() => /Turn 1 of \d/.test(W.text()) && played.length === 1, 'the first answer'); assert.equal(count('response.create'), 1); assert.equal(played[0].buffer.rate, 16000, 'at the rate the model names');
  const secs = +/Turn 1 of ([\d.]+) s/.exec(W.text())[1]; assert.ok(secs > 2.8 && secs < 3.8, `the words, a little before and the pause: ${secs}`);
  // talked over: the answer is stopped, and the next one is about the new words
  say(1, true); await W.until(() => played[0].stopped && /You talked over it/.test(W.text()), 'it to stop'); assert.equal(count('response.cancel'), 1);
  say(1.5, false); await W.until(() => /Turn 2 of/.test(W.text()) && played.length === 2, 'the second answer'); await new Promise(r => setTimeout(r, 600)); played[1].onended(); await W.until(() => /Listening/.test(state()), 'its turn to listen');
  W.button('End').click();
  const c = await waitFor(async () => { const l = (await hub.api('chat')).conversations; const x = l[0] && await hub.api(`chat/${l[0].id}`); return x && x.sides[0].messages.length === 4 && Object.keys(x.images).length === 2 && x; }, 10000, 'the saved conversation');
  assert.ok(c.sides[0].messages[0].voice.secs > 2.5 && c.sides[0].messages[0].voice.secs < 4, 'with what was said'); assert.deepEqual(W.errors, []);
});
