// Which running models take sound itself (an "input_audio" part of a chat message), so that Chat sends them the voice and not
// a transcript: they hear how something is said, not only the words. Asked of the engine once, when a model is ready:
//   llama.cpp and what is built on it   GET /props says { modalities: { audio } }: the model's projector file decides
//   vLLM, SGLang and others             do not say it; known by the model's own type (config.json's model_type)
// GET /api/status carries it as features.hearing: { "<instance id>": true | false | "live" | "turns" }. One that is not in it is not
// known yet. "live": it hears and speaks by itself, in one going conversation at /v1/realtime (lib/realtime.js): Sophon
// and the models of vLLM-Omni that listen while they talk (MiniCPM-o, PersonaPlex, Haru). "turns": the same address, but the
// app says when the person has finished and asks for the answer: llama.cpp with a model such as LFM3-Omni. It is asked by
// opening such a conversation and closing it again, since nothing else in its answers says it for certain.
'use strict';
const { HEARS, LIVE, engineKinds } = require('../../public/features/kinds.js');      // the same rule sorts the models on the Models page
const TRIES = 4;

// Whether a conversation can be held there: its first message says what the session is and that it answers with sound.
function takesTurns(port) {
  return new Promise(done => {
    let ws; const end = v => { clearTimeout(late); done(v); try { ws.close(); } catch { /* not open */ } }, late = setTimeout(() => end(false), 8000);
    try { ws = new WebSocket(`ws://127.0.0.1:${port}/v1/realtime`); } catch { return end(false); }
    ws.onerror = ws.onclose = () => end(false);
    ws.onmessage = e => { let m = null; try { m = JSON.parse(e.data); } catch { /* not ours */ } const s = m && m.type === 'session.created' && m.session; end(!!(s && s.type === 'realtime' && s.audio && s.audio.output)); };
  });
}
// A model that only translates speech as it comes (Hibiki) is there too, but takes no turns: it gives sound and no text.
async function givesText(port) {
  try { const j = await (await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: AbortSignal.timeout(8000) })).json(); const o = j.data[0].architecture.output_modalities; return !Array.isArray(o) || o.includes('text'); } catch { return true; }
}

module.exports = ctx => {
  const known = new Map(), asking = new Map();               // instance id -> hears; -> times asked, or 'now'

  async function ask(i) {
    const n = asking.get(i.id) || 0; if (n === 'now' || n >= TRIES) return;
    asking.set(i.id, 'now');
    try {
      const r = await fetch(`http://127.0.0.1:${i.port}/props`, { signal: AbortSignal.timeout(15000) });
      const j = r.ok ? await r.json().catch(() => null) : null;
      const has = (j && j.modalities) || {};                     // an engine without /props has said no too
      known.set(i.id, has.live === true ? 'live' : has.audio !== true ? false : await takesTurns(i.port) && await givesText(i.port) ? 'turns' : true);
    } catch { asking.set(i.id, n + 1); }                      // busy: asked again at one of the next looks
  }
  function look() {
    const ready = ctx.runner.list().filter(i => i.status === 'ready'), ids = new Set(ready.map(i => i.id));
    for (const m of [known, asking]) for (const id of m.keys()) if (!ids.has(id)) m.delete(id);
    for (const i of ready) {
      if (known.has(i.id)) continue;
      if (i.kind === 'service' || !i.port) { known.set(i.id, false); continue; }
      if (i.format === 'gguf') { ask(i); continue; }
      const model = ctx.lib().models.find(m => m.id === i.model), arch = `${(model && model.meta && model.meta.arch) || ''}`;
      // both must be able to: the engine as its plug-in says (spec section 44), and the model by its type, unless the engine brings it
      const m = ctx.manifestOf(i.engine), kinds = m ? engineKinds(m) : [];
      known.set(i.id, kinds.includes('live') && (m.ownModel || LIVE.test(arch)) ? 'live' : kinds.includes('hears') && HEARS.test(arch));
    }
  }
  return { talks: id => { look(); return ['live', 'turns'].includes(known.get(id)); }, status: () => { look(); return Object.fromEntries(known); } };
};
