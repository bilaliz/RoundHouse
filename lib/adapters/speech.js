// A request for /v1/audio/speech read once for every speech adapter: OpenAI's fields, plus a sample of a voice to copy
// ("voice_sample": the audio as base64, and "voice_sample_text": what is said in it). The sample is kept in memory
// only, for this one request.
'use strict';
const { refuse, base64 } = require('./call');

const MAX_TEXT = 20000, MAX_SAMPLE = 15 << 20;
// the names OpenAI's own voices have: apps that offer no choice send one of these (as does RoundHouse's own reading aloud: af_heart), which means "any voice"
const OPENAI = new Set(['alloy', 'ash', 'ballad', 'cedar', 'coral', 'echo', 'fable', 'marin', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'af_heart', 'default']);

function sampleType(b) {
  const s = b.toString('latin1', 0, 12);
  if (s.startsWith('RIFF') && s.slice(8) === 'WAVE') return { ext: 'wav', type: 'audio/wav' };
  if (s.startsWith('fLaC')) return { ext: 'flac', type: 'audio/flac' };
  if (s.startsWith('OggS')) return { ext: 'ogg', type: 'audio/ogg' };
  if (s.startsWith('ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { ext: 'mp3', type: 'audio/mpeg' };
  return null;
}

function read(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw refuse('Send the request as JSON with "input", the text to read aloud.');
  const text = typeof parsed.input === 'string' ? parsed.input.trim() : '';
  if (!text) throw refuse('"input" is empty: send the text to read aloud.');
  if (text.length > MAX_TEXT) throw refuse(`"input" is too long: at most ${MAX_TEXT} characters in one request.`);
  const v = parsed.voice && typeof parsed.voice === 'object' ? parsed.voice.id : parsed.voice;
  const voice = typeof v === 'string' && v.trim() && !OPENAI.has(v.trim().toLowerCase()) ? v.trim() : null;
  let sample = null;
  if (parsed.voice_sample != null) {
    const buf = base64(parsed.voice_sample, 'The voice sample', MAX_SAMPLE); const t = sampleType(buf);
    if (!t) throw refuse('The voice sample must be a WAV, MP3, FLAC or OGG recording.');
    sample = { buf, ...t, text: typeof parsed.voice_sample_text === 'string' ? parsed.voice_sample_text.trim().slice(0, 4000) : '' };
  }
  return { text, voice, sample, format: String(parsed.response_format || '').toLowerCase(), seed: Number.isInteger(parsed.seed) ? parsed.seed : null };
}
module.exports = { read, OPENAI };
