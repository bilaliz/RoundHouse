// Which running models take sound itself (an "input_audio" part of a chat message), so that Chat sends them the voice and not
// a transcript: they hear how something is said, not only the words. Asked of the engine once, when a model is ready:
//   llama.cpp and what is built on it   GET /props says { modalities: { audio } }: the model's projector file decides
//   vLLM and SGLang                     do not say it; known by the model's own type (config.json's model_type)
// GET /api/status carries it as features.hearing: { "<instance id>": true | false | "live" }. One that is not in it is not
// known yet. "live": it hears and speaks by itself, in one going conversation at /v1/realtime (lib/realtime.js): Sophon
// and the omni models of vLLM-Omni.
'use strict';
const HEARS = /omni|voxtral|ultravox|qwen2_audio|minicpm-?o|gemma3n|phi4_?mm|granite_speech/i;
const SERVES = /^(vllm|sglang)/, LIVE_ENGINE = /^vllm-omni/, LIVE = /qwen3_omni|minicpm-?o|sophon_realtime|personaplex|voicechat/i;
const TRIES = 4;

module.exports = ctx => {
  const known = new Map(), asking = new Map();               // instance id -> hears; -> times asked, or 'now'

  async function ask(i) {
    const n = asking.get(i.id) || 0; if (n === 'now' || n >= TRIES) return;
    asking.set(i.id, 'now');
    try {
      const r = await fetch(`http://127.0.0.1:${i.port}/props`, { signal: AbortSignal.timeout(15000) });
      const j = r.ok ? await r.json().catch(() => null) : null;
      known.set(i.id, j && j.modalities && j.modalities.live === true ? 'live' : !!(j && j.modalities && j.modalities.audio === true));      // an engine without /props has said no too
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
      known.set(i.id, /^sophon/.test(i.engine) || (LIVE_ENGINE.test(i.engine) && LIVE.test(arch)) ? 'live' : SERVES.test(i.engine) && HEARS.test(arch));
    }
  }
  return { talks: id => { look(); return known.get(id) === 'live'; }, status: () => { look(); return Object.fromEntries(known); } };
};
