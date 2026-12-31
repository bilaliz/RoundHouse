// How fast an answer is being written, counted while it passes through the shared address: only pieces, letters and times,
// never kept words. Most engines send one token in a piece; some send several (Basalt: two or so), which the number of letters
// tells well enough at first, and once an engine has said its own count for
// a finished answer, "perPiece" (tokens in a piece, from that) corrects the next ones.
'use strict';
const STEP = 250, WINDOW = 2500, LETTERS = 4.5;   // letters in a token, roughly
const WORDS = /"(?:content|reasoning_content|reasoning|thinking|text|arguments|partial_json)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;

function meter(now = Date.now) {
  let rest = '', pieces = 0, letters = 0, firstAt = null, lastAt = null; const steps = [];   // [start of a quarter second, pieces in it]
  const line = l => {
    if (!l.startsWith('data:')) return;
    let n = 0; for (const m of l.matchAll(WORDS)) n += m[1].length;
    if (!n) return;                                  // who speaks, the end, the token counts: nothing was written
    const t = now(), at = t - t % STEP, top = steps[steps.length - 1];
    pieces++; letters += n; lastAt = t; if (!firstAt) firstAt = t;
    if (top && top[0] === at) top[1]++; else { steps.push([at, 1]); if (steps.length > 20) steps.shift(); }
  };
  const per = known => known || Math.max(1, pieces ? letters / pieces / LETTERS : 1);
  return {
    add(chunk) {
      const all = (rest + chunk.toString('latin1')).split('\n'); rest = all.pop(); if (rest.length > 1 << 20) rest = '';
      for (const l of all) line(l);
    },
    get pieces() { return pieces; }, get firstAt() { return firstAt; }, get lastAt() { return lastAt; },
    tokens: known => Math.round(pieces * per(known)),
    // tokens a second over the last moments; null until there is enough of an answer to say, 0 when it has stalled
    now(known) {
      const t = now(); if (!firstAt || t - firstAt < 400) return null;
      const from = Math.max(firstAt, t - WINDOW); let n = 0; for (const [at, k] of steps) if (at + STEP > from) n += k;
      return n * per(known) / ((t - Math.max(firstAt, Math.min(from, from - from % STEP))) / 1000);
    },
  };
}
module.exports = { meter };
