// The kinds of thing an engine or a model can do, in one list for the whole app: the buttons on the Engines page and on
// both parts of the Models page (spec section 44). Shared by the window and the server, so both sort the same way.
//   an engine   its plug-in's "does" says it, each kind with the page that shows it; without "does" it follows from its
//               "tasks" (section 22), and with neither it is an engine for chat
//   a model     its card's task, its files (a picture reader, a sound encoder), its architecture, its name (media-kinds.js)
// An engine or a model is under every kind it can do, and under no other.
(() => {
  const mk = () => (typeof module === 'object' && module.exports ? require('./media-kinds.js') : window.SBMediaKinds);   // (loaded after this file in the window)
  // id; the button; one sentence under the buttons; Hugging Face's own words for it; find: Discover's name for it (lib/hub.js)
  const KINDS = [
    { id: 'chat', name: 'Chat', find: 'text', say: 'You write, and it writes back.', tasks: ['text-generation', 'text2text-generation', 'conversational', 'any-to-any'] },
    { id: 'sees', name: 'Sees pictures', find: 'vision', say: 'You show it a picture and ask about it.', needs: 'An engine here needs a model that can see.', tasks: ['image-text-to-text', 'visual-question-answering', 'video-text-to-text'] },
    { id: 'hears', name: 'Hears you', find: 'hears', say: 'You speak, and it writes back. The model hears your voice itself.', needs: 'An engine here needs a model that can hear.', tasks: ['audio-text-to-text'] },
    { id: 'live', name: 'Live voice', find: 'live', say: 'You speak and it speaks back, in one going conversation. No text in between.', tasks: ['audio-to-audio', 'speech-to-speech'] },
    { id: 'stt', name: 'Speech to text', find: 'speech', say: 'Writes down what is said.', tasks: ['automatic-speech-recognition'] },
    { id: 'tts', name: 'Text to speech', find: 'voice', say: 'Reads text aloud.', tasks: ['text-to-speech'] },
    { id: 'pictures', name: 'Makes pictures', find: 'image', say: 'Makes a picture from your words, or changes one.', tasks: ['text-to-image', 'image-to-image', 'unconditional-image-generation'] },
    { id: 'video', name: 'Makes video', find: 'video', say: 'Makes a short video from your words or from a picture.', tasks: ['text-to-video', 'image-to-video'] },
    { id: 'music', name: 'Makes music', find: 'music', say: 'Makes songs and other music.', tasks: ['text-to-music', 'text-to-audio'] },
    { id: 'documents', name: 'Reads documents', find: 'documents', say: 'Turns PDFs, scans and photos of pages into text.', tasks: ['document-to-text'] },
    { id: 'embeddings', name: 'Embeddings', find: 'embed', say: 'Turns text into numbers, so that apps can search by meaning.', tasks: ['feature-extraction', 'sentence-similarity', 'text-ranking'] },
  ];
  const IDS = KINDS.map(k => k.id), byId = id => KINDS.find(k => k.id === id) || null;
  const inOrder = set => IDS.filter(id => set.has(id));
  const ofTask = task => (KINDS.find(k => k.tasks.includes(task)) || {}).id || null;

  // ---- an engine, from its plug-in ----
  // What is wrong with a plug-in's "does", or null.
  function check(d) {
    const how = 'must name what the engine can do and where its makers say so: { "chat": "https://…", "sees": { "source": "https://…", "note": "…" } }.';
    if (!d || typeof d !== 'object' || Array.isArray(d) || !Object.keys(d).length) return how;
    for (const [k, v] of Object.entries(d)) {
      if (!byId(k)) return `names "${k}", which is not a kind RoundHouse has. It has: ${IDS.join(', ')}.`;
      const o = typeof v === 'string' ? { source: v } : v;
      if (!o || typeof o !== 'object' || Array.isArray(o) || typeof o.source !== 'string' || !/^https:\/\/\S+$/.test(o.source) || (o.note != null && (typeof o.note !== 'string' || !o.note.trim())) || Object.keys(o).some(x => x !== 'source' && x !== 'note')) return `${how} "${k}" is not written that way.`;
    }
    return null;
  }
  function engineKinds(m) {
    if (m && m.does && !check(m.does)) return inOrder(new Set(Object.keys(m.does)));
    if (m && Array.isArray(m.tasks) && m.tasks.length) { const k = inOrder(new Set(m.tasks.map(ofTask).filter(Boolean))); if (k.length) return k; }
    return ['chat'];
  }
  // What a plug-in adds about one of its kinds: { live: 'Not tried by RoundHouse yet.' }
  const engineNotes = m => Object.fromEntries(Object.entries((m && m.does) || {}).filter(([, v]) => v && v.note).map(([k, v]) => [k, v.note]));

  // ---- a model ----
  // Known by the model's own type (config.json's model_type), where nothing in its files says it plainly.
  const HEARS = /(?<!fish_qwen3_)omni|voxtral|ultravox|qwen2_audio|minicpm[_-]?o(?![a-z])|gemma3n|phi4_?mm|granite_speech/i;
  // Models that listen and talk at the same time as they are started here. Qwen3-Omni takes turns instead, in another sound
  // format than Chat's live conversation speaks, so it is under Hears you.
  const LIVE = /minicpm[_-]?o(?![a-z])|sophon[_-]realtime|personaplex|(^|[\W_])haru([\W_]|$)/i;
  // Models that answer aloud when the person pauses: llama.cpp holds such a conversation with their GGUF files.
  const TURNS = /lfm[\d.]*[-_](audio|omni)/i;
  const PICTURE = /(^|[-_. /])(qwen[-_ ]?image|flux[-_. ]?\d|sdxl|stable[-_ ]diffusion|z[-_ ]image|hidream)/i;      // a service may name it without saying what it is
  const PAPER = /ocr([-_. \d]|$)|(^|[-_. /])(docling|mineru)/i;
  const FROM_TAB = { images: 'pictures', videos: 'video', speak: 'tts', speech: 'stt', embeddings: 'embeddings', music: 'music', documents: 'documents' };
  // reader: what the picture reader found for this file can do, { sees, hears } (llama.cpp's mmproj files), or null
  function modelKinds(m, reader = null) {
    if (!m || m.category === 'projector') return [];
    const meta = m.meta || {}, name = `${m.name || ''} ${m.repo || ''}`;
    if (meta.task === 'text-to-audio') return [/(^|[-_. /])(tts|speech)([-_. /]|$)/i.test(name) ? 'tts' : 'music'];
    const own = mk().ownKind(m);
    if (own && own !== 'chat') return [FROM_TAB[own] || 'chat'];
    if (own !== 'chat' && PICTURE.test(name)) return ['pictures'];
    if (!mk().chatModel(m)) return ['embeddings'];             // a name that says it (e5, gte), with nothing else known
    const k = new Set(['chat']), arch = String(meta.arch || '');
    if (meta.sees || (reader && reader.sees) || byId('sees').tasks.includes(meta.task)) k.add('sees');
    if (meta.hears || (reader && reader.hears) || HEARS.test(arch)) k.add('hears');
    if (LIVE.test(arch) || (reader && reader.hears && reader.speaks)) k.add('live');
    if (PAPER.test(name)) k.add('documents');
    return inOrder(k);
  }

  const api = { KINDS, IDS, byId, ofTask, check, engineKinds, engineNotes, modelKinds, HEARS, LIVE, TURNS, nameOf: id => (byId(id) || {}).name || id };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.SBKinds = api;
})();
