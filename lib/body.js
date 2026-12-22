// Reading what an app sends, with a limit. An upload that is too large is refused in words the app can read. Answering
// while it still sends would often show it a broken connection instead of the reason: once the answer is written, the
// connection is closed when the app asked for that ("Connection: close"), and what is still on its way then resets it.
// So the rest of the upload is let go of as it arrives (nothing of it is kept), and the refusal follows; one that goes on
// for longer than DRAIN_MS is refused without waiting for its end.
'use strict';
const DRAIN_MS = 30000;
const tooLarge = limit => Object.assign(new Error(`This request is too large. It can be up to ${Math.floor(limit / (1 << 20))} MB.`), { status: 413, type: 'invalid_request_error' });

// Resolves when the upload has ended, or has gone on for too long.
function letGo(req) {
  return req.sbTooLarge || (req.sbTooLarge = new Promise(resolve => {
    if (req.complete || req.destroyed) return resolve();
    const t = setTimeout(done, DRAIN_MS);
    function done() { clearTimeout(t); resolve(); }
    for (const e of ['end', 'close', 'error']) req.once(e, done);
    req.resume();
  }));
}

// The whole body as a Buffer. It is kept on the request (req.sbBody), so a feature's rawRoute can look at it and still
// leave it for the core. A request that was too large once stays refused, whoever asks next.
async function readBody(req, limit = 64 << 20) {
  if (req.sbBody) { if (req.sbBody.length > limit) throw tooLarge(limit); return req.sbBody; }
  if (req.sbTooLarge || +req.headers['content-length'] > limit) { await letGo(req); throw tooLarge(limit); }
  return new Promise((resolve, reject) => {
    let chunks = [], n = 0, over = false;
    req.on('data', c => { if (over) return; n += c.length; if (n > limit) { over = true; chunks = []; letGo(req).then(() => reject(tooLarge(limit))); } else chunks.push(c); });
    req.on('end', () => { if (!over) resolve(req.sbBody = Buffer.concat(chunks)); });
    req.on('error', e => { if (!over) reject(e); }); req.on('close', () => { if (!req.complete && !over) reject(new Error('The upload stopped partway.')); });
  });
}
module.exports = { readBody, tooLarge };
