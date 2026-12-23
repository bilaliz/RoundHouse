// How long an answer may be when RoundHouse itself asks (Compare and Tests), and when to stop one that will not end.
// Nobody chose a length: the answer gets all the room the running model has, its context less the prompt. An engine that
// does not say what context it runs with gets 16,384 tokens, the length public leaderboards give a model that does not
// think out loud, or the model's own limit when that is lower. A length somebody typed is sent as it is.
'use strict';
const { ctxSetting } = require('./features/perf');

const STANDARD = 16384, LEAST = 256;
const TOTAL_MS = 30 * 60000;                              // one answer, however long it may be
const whole = n => (Number.isFinite(n) && n > 0 ? Math.floor(n) : null);

// the context one request has: what the engine says, else what it was started with; null when neither is known
const contextOf = inst => whole(inst && inst.reported && inst.reported.context) || whole(inst && inst.asked && inst.asked.context) || whole(inst && ctxSetting(inst.values));
const promptTokens = messages => Math.ceil(messages.reduce((n, m) => n + String(m.content || '').length, 0) / 4) + LEAST;   // a guess on the high side for English, with room for the chat template

function roomFor(inst, model, messages) {
  const context = contextOf(inst), trained = whole(model && model.meta && model.meta.ctx);
  const most = context ? context - promptTokens(messages) : Math.min(STANDARD, trained ? trained - promptTokens(messages) : STANDARD);
  return Math.max(LEAST, most);
}

// Some engines refuse a request whose prompt and answer together could pass the context, where others just stop there.
// The next length to try, or null when the refusal was about something else.
const shorter = (limit, status, said) => ((status === 400 || status === 422) && limit > LEAST && /token|context|length/i.test(String(said || '')) ? Math.max(LEAST, Math.floor(limit / 4)) : null);

// Whether text has come to repeat one passage over and over: its last 4,000 characters are the same piece of at most
// 1,000, at least four times. The piece is found with the failure function of Knuth, Morris and Pratt.
const TAIL = 4000;
function looping(text) {
  if (text.length < TAIL) return false;
  const s = text.slice(-TAIL), back = new Uint16Array(TAIL);
  for (let i = 1, k = 0; i < TAIL; i++) { while (k && s[i] !== s[k]) k = back[k - 1]; if (s[i] === s[k]) k++; back[i] = k; }
  return TAIL - back[TAIL - 1] <= TAIL / 4;
}

// Watches one streamed answer and ends it through its AbortController. why: 'loop' (it repeats itself), 'time' (still
// writing after 30 minutes) or 'quiet' (nothing came for quietMs); null while it goes on, or when somebody else ended it.
function watch(ctl, { quietMs, totalMs = TOTAL_MS }) {
  let quiet = null, tail = '', n = 0; const w = { why: null };
  const end = why => { if (!w.why) { w.why = why; ctl.abort(); } };
  const all = setTimeout(() => end('time'), totalMs);
  w.beat = () => { clearTimeout(quiet); quiet = setTimeout(() => end('quiet'), quietMs); };
  w.wrote = piece => { tail += piece; if (tail.length > TAIL * 4) tail = tail.slice(-TAIL); if (++n % 100 === 0 && looping(tail)) end('loop'); };
  w.done = () => { clearTimeout(all); clearTimeout(quiet); };
  w.kept = () => w.why === 'loop' || w.why === 'time';     // what it wrote until then still counts
  w.beat();
  return w;
}

// the lengths offered to choose from; the page puts "As long as the model allows" above them
const LENGTHS = [1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072].map(n => [String(n), `${n / 1024}K tokens`]);
const MOST = 1048576;
const chosen = v => (whole(+v) ? Math.min(MOST, Math.round(+v)) : null);

module.exports = { STANDARD, LEAST, TOTAL_MS, LENGTHS, contextOf, promptTokens, roomFor, shorter, looping, watch, chosen };
