'use strict';
// Chat with a model that takes sound: it gets the voice itself, in a message and in a voice conversation; one that does not
// gets the words. The microphone is a stand-in that "hears" a tone.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startHub, waitFor } = require('../harness');
const { openWindow } = require('../window');

async function setup(t, env) {
  const hub = await startHub({ engines: ['fake'], env }); t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name)); const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id } });
  await waitFor(async () => (await hub.api('status')).instances.some(i => i.id === instance.id && i.status === 'ready'), 20000, 'ready');
  await waitFor(async () => instance.id in (await hub.api('status')).features.hearing, 20000, 'whether it hears');
  const W = await openWindow(hub, { view: 'chat' }); t.after(() => W.close());
  const AX = W.w.AX, tone = () => Float32Array.from({ length: 16000 }, (_, k) => 0.3 * Math.sin(k / 8)); const wrote = []; const turns = [];
  AX.mic = async () => ({ record() {}, take: async () => tone(), cancel() {}, close() { const d = turns.wait; turns.wait = null; if (d) d(null); }, utterance: () => new Promise(done => { if (turns.length) done(turns.shift()); else turns.wait = done; }) });
  AX.transcribe = async () => { wrote.push(1); return 'hello there'; }; AX.ensure = async () => { wrote.push('ensure'); return {}; }; AX.speak = async () => {}; AX.stopSpeaking = () => {};
  const last = async () => (await (await fetch(`http://127.0.0.1:${instance.port}/debug/body`)).json()).last;
  const press = l => W.until(() => W.button(l), l).then(b => b.click()); const mic = () => W.doc.querySelector('.cx-mic').click();
  await W.until(() => W.doc.querySelector('.cx-mic') && W.get(`(S.status.features.hearing || {})[${JSON.stringify(instance.id)}] !== undefined`), 'Chat');
  return { hub, W, wrote, turns, tone, last, press, mic };
}
const soundOf = m => (Array.isArray(m.content) ? m.content.filter(p => p.type === 'input_audio') : []);
const answered = (H, n) => H.W.until(() => H.W.doc.querySelectorAll('.cx-msg.user').length === n && !H.W.button('Stop'), `answer ${n}`);

test('a model that hears gets the voice itself', { timeout: 90000 }, async t => {
  const H = await setup(t, { FAKE_AUDIO_IN: '1' });
  H.mic(); await H.W.until(() => /0:0/.test(H.W.doc.querySelector('.cx-recbar').textContent), 'recording'); H.mic();
  await H.W.until(() => H.W.doc.querySelector('.cx-voice-pend'), 'the recording above the message box'); await H.press('Send'); await answered(H, 1);
  let sent = await H.last(); const [s] = soundOf(sent.messages.at(-1)); assert.equal(s.input_audio.format, 'wav'); const wav = Buffer.from(s.input_audio.data, 'base64'); assert.equal(wav.toString('latin1', 0, 4), 'RIFF'); assert.equal(wav.length, 44 + 32000);
  assert.match(sent.messages[0].content, /how they say it/); assert.ok(!/read aloud/.test(sent.messages[0].content)); assert.deepEqual(H.wrote, [], 'nothing was written down');
  assert.ok(H.W.doc.querySelector('.cx-msg.user audio'), 'it can be played again');
  // kept with the conversation, and sent along with the next message
  const c = await waitFor(async () => { return (await H.hub.api('chat')).conversations[0]; }, 10000, 'the saved chat'); assert.equal(c.title, 'Voice message');
  const kept = await waitFor(async () => { const x = await H.hub.api(`chat/${c.id}`); return Object.keys(x.images).length && x; }, 10000, 'the sound'); assert.match(Object.values(kept.images)[0], /^data:audio\/wav/); assert.equal(kept.sides[0].messages[0].voice.secs, 1);
  // a voice conversation
  H.turns.push(H.tone(), new Float32Array(16000)); await H.press('Start a voice conversation'); await answered(H, 2); sent = await H.last();
  assert.equal(sent.messages.filter(m => m.role === 'user').flatMap(soundOf).length, 2); assert.match(sent.messages[0].content, /read aloud/); assert.deepEqual(H.wrote, []);
  await H.W.until(() => /hears your voice itself/.test(H.W.doc.querySelector('.cx-call').textContent), 'listening again: silence is not sent'); await H.press('End');
  // the words instead, when wanted
  H.mic(); await H.W.until(() => /0:0/.test(H.W.doc.querySelector('.cx-recbar').textContent), 'recording'); H.mic(); await H.press('Send as text instead');
  await H.W.until(() => H.W.doc.querySelector('.composer textarea').value === 'hello there', 'the words'); assert.equal(H.W.doc.querySelector('.cx-voice-pend'), null);
  assert.deepEqual(H.W.errors, []);
});

test('a model that does not hear gets the words', { timeout: 90000 }, async t => {
  const H = await setup(t, {});
  H.turns.push(H.tone()); await H.press('Start a voice conversation'); await answered(H, 1); const sent = await H.last();
  assert.equal(sent.messages.at(-1).content, 'hello there'); assert.deepEqual(H.wrote, ['ensure', 1]); await H.W.until(() => /written down first/.test(H.W.doc.querySelector('.cx-call').textContent), 'it says so'); await H.press('End');
});
