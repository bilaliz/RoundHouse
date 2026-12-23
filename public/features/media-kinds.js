// What a running model can be tried with on the Try page (Images, Videos, Speech both ways, Music, Documents, Embeddings), shared by the window
// (public/features/media.js) and the server (lib/features/media.js, the Chat page's helpers), so both decide the same way.
// It comes from the engine's plug-in "tasks" (spec section 22) together with the model's own kind: an engine made for
// one kind (sd.cpp, ComfyUI, SGLang diffusion: pictures; Kokoro: speech; whisper.cpp: transcripts; TEI, Infinity, SIE:
// embeddings) gives every model it runs that kind; an engine for several (vLLM-Omni: pictures, speech and omni chat)
// gives a model the kind its card, its format or its name says. An engine that makes pictures and videos (SGLang
// diffusion) tells them apart by the model: its card's task, its pipeline (model_index.json's _class_name), its name. A general engine's switches (llama.cpp's --embeddings,
// KoboldCpp's --sdmodel, --whispermodel, --ttsmodel) still count.
(() => {
  const TAB_TASKS = {
    images: ['text-to-image', 'image-to-image'],
    videos: ['text-to-video', 'image-to-video'],
    speak: ['text-to-speech', 'text-to-audio'],
    speech: ['automatic-speech-recognition'],
    embeddings: ['feature-extraction', 'sentence-similarity', 'text-ranking'],
    music: ['text-to-music'],                              // RoundHouse's own two addresses (spec section 36)
    documents: ['document-to-text'],
  };
  const TEXT = new Set(['text-generation', 'text2text-generation', 'image-text-to-text', 'any-to-any', 'conversational', 'video-text-to-text']);
  const tabsOf = tasks => Object.keys(TAB_TASKS).filter(t => TAB_TASKS[t].some(x => tasks.includes(x)));
  const SPEAK_NAME = /(^|[-_. /])(tts|text-to-speech|kokoro)([-_. /\d]|$)/i;

  // Video models by name: Wan 2.x, LTX, HunyuanVideo, CogVideoX, Mochi, MiniMax-H3, SkyReels, LongCat-Video, and the words
  // t2v, i2v, ti2v, text-to-video, image-to-video. A chat model that watches videos (LLaVA-Video) has none of them.
  const VIDEO_NAME = /(^|[-_. /])((fast)?wan[-_. ]?2|wan(video|[-_. ](t2v|i2v|ti2v|vace))|ltxv?|ltx[-_. ]?(video|\d)|hunyuan[-_. ]?video|cogvideox?|mochi[-_. ]?1|minimax[-_. ]?h3|skyreels|longcat[-_. ]?video|t2v|i2v|ti2v|(text|image)[-_ ]?(to|2)[-_ ]?video)([-_. /\d]|$)/i;
  const VIDEO_PIPELINE = /Video|^(Wan|LTX|Mochi|SkyReels|HunyuanImageToVideo)/;
  // The kind a model says it is (its card's task, its format, the library's category, its name), or null. 'chat' when
  // its card says it writes text.
  function ownKind(model, i = {}) {
    const task = model && model.meta && model.meta.task;
    if (task) { for (const [t, list] of Object.entries(TAB_TASKS)) if (list.includes(task)) return t; if (TEXT.has(task)) return 'chat'; }
    const name = `${model ? model.name : ''} ${(model && model.repo) || ''} ${i.serviceModel || ''}`;
    if (model && model.meta && model.meta.pipeline) return VIDEO_PIPELINE.test(model.meta.pipeline) ? 'videos' : 'images';
    if (!(model && /^(embedding|speech|projector)$/.test(model.category)) && VIDEO_NAME.test(name)) return 'videos';
    if (model && model.format === 'diffusers') return 'images';
    if (model && model.category === 'embedding') return 'embeddings';
    if (model && model.category === 'speech') return 'speech';
    if (SPEAK_NAME.test(name)) return 'speak';
    if (/whisper/i.test(name)) return 'speech';
    if (model && model.category === 'media') return 'images';
    return null;
  }

  // The tabs one engine gives one model: { engine: { id, tasks } }, the model from the library (or null).
  function byEngine(model, engine, i = {}) {
    const tasks = engine && Array.isArray(engine.tasks) ? engine.tasks : null;
    if (!tasks) return [];
    const tabs = tabsOf(tasks);
    if (tabs.length === 1 && !tasks.some(t => TEXT.has(t))) return tabs;      // an engine for one kind
    const own = ownKind(model, i);
    if (own && tabs.includes(own)) return [own];
    return tabs.includes('images') && tabs.every(t => t === 'images' || t === 'videos') ? ['images'] : [];   // pictures unless the model says videos
  }

  // A running instance: { engine, args, serviceModel }, its library model, and its engine's plug-in ({ id, tasks }).
  function kindsOf(i, model, engine) {
    const k = new Set(byEngine(model, engine, i));
    const args = (i.args || []).join(' ');
    if (/--whispermodel/.test(args)) k.add('speech');
    if (/--sdmodel/.test(args)) k.add('images');
    if (/--ttsmodel/.test(args)) k.add('speak');
    if ((model && model.category === 'embedding') || /--embeddings?\b|--rerank|--runner pooling|--embeddingsmodel/.test(args)) k.add('embeddings');
    // an engine with no "tasks" whose plug-in says how it makes videos (LocalAI, Lemonade, Xinference)
    if (engine && engine.videos && !Array.isArray(engine.tasks) && ownKind(model, i) === 'videos') k.add('videos');
    // general engines that also serve these (vLLM and Transformers take Whisper models, LocalAI and Xinference picture models)
    if (engine && !Array.isArray(engine.tasks)) { const own = ownKind(model, i); if (own === 'speech' || (own === 'images' && i.kind === 'service')) k.add(own); }
    // a service that holds models of several kinds under their own names (LocalAI and the like)
    if (/whisper/i.test(i.serviceModel || '')) k.add('speech');
    if (/kokoro|tts/i.test(i.serviceModel || '')) k.add('speak');
    return k;
  }

  // ---- which models can chat: the Chat page, "Explain what went wrong"'s chooser, comparisons, tests, the default model ----
  // A run started as something else (a speech, picture or embedding server); a name that says it is not for chat.
  const NOT_CHAT_ARGS = /--whispermodel|--sdmodel|--ttsmodel|--embeddings?\b|--rerank|--runner pooling/;
  const NOT_CHAT_NAME = /(^|[-_. ])(embed(ding)?s?|rerank(er)?|bge|e5|gte|minilm|whisper|tts|kokoro)([-_. ]|$)/i;
  // An engine can chat unless its plug-in lists only other kinds (spec section 22: no "tasks" means text models).
  const chatEngine = engine => !(engine && Array.isArray(engine.tasks)) || engine.tasks.some(t => TEXT.has(t));
  // A library model by itself (no engine chosen yet): its kind and its name.
  const chatModel = model => !!model && !/^(embedding|speech|media|projector)$/.test(model.category) && !NOT_CHAT_NAME.test(model.name || '') && (ownKind(model) == null || ownKind(model) === 'chat');
  // A model on an engine (a running instance { args, serviceModel }, or a start): the model, the engine and the run agree.
  function canChat(i, model, engine) {
    if (model && !chatModel(model)) return false;
    if (NOT_CHAT_ARGS.test(((i && i.args) || []).join(' '))) return false;
    if (!chatEngine(engine)) return false;
    const own = ownKind(model, i || {}); return own == null || own === 'chat';
  }

  const api = { kindsOf, byEngine, ownKind, TAB_TASKS, canChat, chatModel, chatEngine, NOT_CHAT_ARGS, NOT_CHAT_NAME };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.SBMediaKinds = api;
})();
