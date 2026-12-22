// Kyutai's Pocket TTS (pocket-tts 4.0.1, pocket_tts/main.py): POST /tts, a form with "text" and either "voice_url" (a
// built-in voice) or "voice_wav" (a recording to copy), answers WAV. Its "voice_url" also takes web addresses, which
// are never passed on: only the built-in names are. It has no speed and no other format.
'use strict';
const { call, failed, refuse, form } = require('./call');
const speech = require('./speech');

const VOICES = ['alba', 'anna', 'azelma', 'bill_boerst', 'caro_davy', 'charles', 'cosette', 'daan', 'eponine', 'estelle', 'eve', 'fantine', 'george', 'giovanni', 'jane', 'javert', 'jean', 'juergen', 'lola', 'marius', 'mary', 'michael', 'paul', 'peter_yearsley', 'rafael', 'stuart_bell', 'vera'];

module.exports = {
  cloning: true,
  speech: { formats: ['wav'], speed: false },
  // "default" is the voice of the language the model was started with
  voices: async () => ({ voices: ['default', ...VOICES], default: 'default' }),
  routes: {
    '/v1/audio/speech': async ({ parsed, target, signal }) => {
      const s = speech.read(parsed);
      if (s.format === 'pcm') throw refuse('Pocket TTS answers in WAV; it has no raw "pcm" answer.');
      const fields = [{ name: 'text', value: s.text }];
      if (s.sample) fields.push({ name: 'voice_wav', buf: s.sample.buf, filename: `sample.${s.sample.ext}`, type: s.sample.type });
      else if (s.voice) {
        if (!VOICES.includes(s.voice.toLowerCase())) throw refuse(`Pocket TTS has no voice with that name. Its voices: ${VOICES.join(', ')}.`);
        fields.push({ name: 'voice_url', value: s.voice.toLowerCase() });
      }
      const f = form(fields);
      const r = await call(target, '/tts', { method: 'POST', body: f.body, headers: f.headers, signal });
      if (r.status !== 200 && s.sample) throw refuse('Pocket TTS could not copy that voice. Copying needs its full model from Hugging Face: accept the terms at huggingface.co/kyutai/pocket-tts, add your Hugging Face sign-in on the Accounts page, allow Pocket TTS to use it, and start it again. If it did that already, try another recording.', 422);
      if (r.status !== 200) throw failed(target, r);
      return { type: 'audio/wav', buf: r.buf };
    },
  },
};
