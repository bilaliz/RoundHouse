// Fish-Speech (v3.0.0-beta, fish_speech/utils/schema.py and tools/server/views.py): POST /v1/tts as JSON, with the voice
// to copy in "references" ([{ audio: base64, text }]). Without one it speaks in a voice of its own choosing. No speed.
'use strict';
const { call, failed, refuse } = require('./call');
const speech = require('./speech');

const TYPES = { wav: 'audio/wav', mp3: 'audio/mpeg', opus: 'audio/ogg', pcm: 'audio/pcm' };
async function ids(target, signal) {
  const r = await call(target, '/v1/references/list', { headers: { accept: 'application/json' }, ms: 10000, max: 1 << 20, signal });
  if (r.status !== 200) throw failed(target, r);
  let j = r.json; if (!j) { try { j = JSON.parse(r.buf.toString('utf8')); } catch { j = null; } }
  return (j && Array.isArray(j.reference_ids) ? j.reference_ids : []).filter(x => typeof x === 'string' && x).slice(0, 500);
}
module.exports = {
  cloning: true, sampleText: true,
  speech: { formats: ['mp3', 'wav', 'opus'], speed: false },
  voices: async target => ({ voices: ['default', ...await ids(target)], default: 'default' }),
  routes: {
    '/v1/audio/speech': async ({ parsed, target, signal }) => {
      const s = speech.read(parsed);
      const format = s.format || 'mp3';
      if (!TYPES[format]) throw refuse(`Fish-Speech answers in ${Object.keys(TYPES).join(', ')}, not "${format.slice(0, 20)}".`);
      const body = { text: s.text, format, streaming: false };
      if (s.seed != null) body.seed = s.seed;
      if (s.sample) {
        if (!s.sample.text) throw refuse('Fish-Speech also needs the words spoken in the voice sample ("voice_sample_text").');
        body.references = [{ audio: s.sample.buf.toString('base64'), text: s.sample.text }];
      } else if (s.voice) {
        const known = await ids(target, signal);
        if (!known.includes(s.voice)) throw refuse(`Fish-Speech has no saved voice with that name. ${known.length ? `Its voices: ${known.join(', ')}.` : 'It has none saved: send a voice sample, or leave the voice out.'}`);
        body.reference_id = s.voice;
      }
      const r = await call(target, '/v1/tts', { method: 'POST', body, signal, ms: 1800000 });
      if (r.status !== 200) throw failed(target, r);
      return { type: TYPES[format], buf: r.buf };
    },
  },
};
