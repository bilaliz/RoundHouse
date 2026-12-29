// ---------- Chat helpers: the microphone, reading aloud, pictures and speech to text for the Chat page ----------
// Shared window code (window.AX), used by the Chat page and the Try page, and the "Chat helpers" section in Settings.
// Server side: lib/features/assist.js finds a running model for each helper or starts the chosen one.
// Feature files run inside their own block, so what others use is put on window.AX.
(() => {
  const AX = window.AX = {};
  I.mic = I.mic || 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z|M5 11a7 7 0 0 0 14 0|M12 18v3';
  I.speaker = 'M11 5 6 9H3v6h3l5 4V5Z|M15.5 8.5a5 5 0 0 1 0 7|M18.5 5.5a9 9 0 0 1 0 13';
  I.picture = 'M4 5h16v14H4Z|m4 16 5-5 4 4 2-2 5 5|M15.5 9.5h.01';
  AX.state = { data: null, loading: null, voices: [] };

  // ---------- settings ----------
  AX.load = () => {
    if (!AX.state.loading) AX.state.loading = api('assist').then(d => { AX.state.data = d; return d; }).finally(() => { AX.state.loading = null; });
    return AX.state.loading;
  };
  AX.get = () => (AX.state.data && AX.state.data.settings) || { speechRate: 1, readAloud: false, sendOnStop: false, ttsModel: '', browserVoice: '', improvePrompt: false, imageSize: '', idleMinutes: 15 };
  AX.set = async patch => { const d = await api('assist', 'POST', patch); AX.state.data = d; return d; };
  const choiceName = (cap, id) => { const d = AX.state.data; const x = d && d.choices[cap].find(c => c.id === (id || d.defaults[cap])); return x || null; };
  AX.chosen = cap => choiceName(cap, AX.get()[{ speech: 'speechModel', image: 'imageModel', tts: 'ttsModel', vision: 'visionModel' }[cap]]);

  // ---------- capabilities: a running model, or the chosen one started ----------
  AX.plan = cap => api(`assist/plan?capability=${cap}`);
  // Gives { id, alias, modelName, engineName, started }. onState('Starting whisper.cpp…') is called when a model must start.
  AX.ensure = async (cap, onState) => {
    const p = await AX.plan(cap);
    if (p.state !== 'running' && onState) onState(`Starting ${p.engineName}…`, p);
    return api('assist/ensure', 'POST', { capability: cap });
  };

  // ---------- audio ----------
  // Any audio file, as 16 kHz mono samples
  AX.decode = async blob => {
    const ac = new AudioContext(); let audio;
    try { audio = await ac.decodeAudioData(await blob.arrayBuffer()); } catch { throw new Error('This audio could not be read. Try a WAV, MP3, M4A, Ogg or WebM file.'); } finally { ac.close(); }
    const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * 16000)), 16000);
    const src = off.createBufferSource(); src.buffer = audio; src.connect(off.destination); src.start();
    return (await off.startRendering()).getChannelData(0);
  };
  // Samples at any rate, as 16 kHz
  AX.to16k = async (pcm, rate) => {
    if (!pcm.length) return new Float32Array(0);
    if (rate === 16000) return pcm;
    const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(pcm.length * 16000 / rate)), 16000);
    const buf = off.createBuffer(1, pcm.length, rate); buf.copyToChannel(pcm, 0);
    const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
    return (await off.startRendering()).getChannelData(0);
  };
  // Pieces of at most 55 seconds, each cut at the quietest moment of its last five seconds so no word is split
  AX.pieces = pcm => {
    const R = 16000, MAX = 55 * R, out = []; let at = 0;
    while (pcm.length - at > MAX) {
      let cut = at + MAX, quiet = Infinity;
      for (let s = at + MAX - 5 * R; s + 800 <= at + MAX; s += 400) { let e = 0; for (let k = s; k < s + 800; k++) e += pcm[k] * pcm[k]; if (e < quiet) { quiet = e; cut = s + 400; } }
      out.push(pcm.subarray(at, cut)); at = cut;
    }
    out.push(pcm.subarray(at)); return out;
  };
  AX.wav = pcm => {
    const b = new ArrayBuffer(44 + pcm.length * 2), v = new DataView(b); const w = (o, s) => [...s].forEach((c, k) => v.setUint8(o + k, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, pcm.length * 2, true);
    for (let k = 0; k < pcm.length; k++) v.setInt16(44 + k * 2, Math.max(-1, Math.min(1, pcm[k])) * 0x7fff, true);
    return new Uint8Array(b);
  };
  AX.b64 = bytes => { let s = ''; for (let k = 0; k < bytes.length; k += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(k, k + 0x8000)); return btoa(s); };

  // ---------- the microphone ----------
  // A tap on the microphone that hands back raw samples, so a recording can start a moment before the voice did.
  const TAP = `class T extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(2048);this.n=0}
    process(i){const c=i[0]&&i[0][0];if(c){for(let k=0;k<c.length;k++){this.b[this.n++]=c[k];if(this.n===2048){this.port.postMessage(this.b.slice(0));this.n=0}}}return true}}
    registerProcessor('sb-tap',T);`;
  let tapUrl = null;
  // Opens the microphone. onLevel(0..1) about 8 times a second. Gives { record(), take(), cancel(), utterance(), close() }.
  // onSamples(samples, rate): every piece as it comes, for a live conversation.
  AX.mic = async ({ onLevel, onLoud, onSamples } = {}) => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.AudioWorkletNode) throw new Error('This window cannot use a microphone.');
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (e) { throw new Error(e && e.name === 'NotFoundError' ? 'No microphone was found. Connect one, or type instead.' : 'The microphone is not available. Allow it for this page in the browser\'s site settings, or type instead.'); }
    const ac = new AudioContext();
    try {
      if (!tapUrl) tapUrl = URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' }));
      await ac.audioWorklet.addModule(tapUrl);
    } catch { stream.getTracks().forEach(t => t.stop()); ac.close(); throw new Error('This window cannot read the microphone.'); }
    if (ac.state === 'suspended') await ac.resume().catch(() => {});
    const src = ac.createMediaStreamSource(stream); const node = new AudioWorkletNode(ac, 'sb-tap');
    src.connect(node); node.connect(ac.destination);       // it writes silence; joined so the browser keeps it running
    const rate = ac.sampleRate; const pre = []; let preLen = 0; const PRE = Math.round(rate * 0.45);
    let taking = null; let vad = null; let floor = 0.004; let loud = 0; let lastLevel = 0;
    const s = { started: Date.now(), closed: false, rate };
    node.port.onmessage = ({ data }) => {
      if (onSamples) onSamples(data, rate);
      let e = 0; for (let k = 0; k < data.length; k++) e += data[k] * data[k];
      const rms = Math.sqrt(e / data.length);
      floor = rms < floor ? floor * 0.7 + rms * 0.3 : floor * 0.995 + rms * 0.005;     // follows the room's noise, slowly upward
      const level = Math.min(1, Math.sqrt(rms) * 2.6);
      if (onLevel && Date.now() - lastLevel > 110) { lastLevel = Date.now(); onLevel(level); }
      const speech = rms > Math.max(0.018, floor * 3.2);
      loud = speech ? loud + data.length : Math.max(0, loud - data.length);
      if (onLoud && loud > rate * 0.3) { loud = 0; onLoud(); }
      if (taking) taking.push(data);
      else { pre.push(data); preLen += data.length; while (preLen - pre[0].length > PRE) preLen -= pre.shift().length; }
      if (vad) {
        if (!vad.on) { if (speech) { vad.hits += data.length; if (vad.hits > rate * 0.16) { vad.on = true; vad.quiet = 0; taking = pre.splice(0); preLen = 0; if (vad.onSpeech) vad.onSpeech(); } } else vad.hits = 0; }
        else {
          vad.quiet = speech ? 0 : vad.quiet + data.length;
          const len = taking.reduce((a, c) => a + c.length, 0);
          if (vad.quiet > rate * vad.silence || len > rate * vad.max) { const got = taking; taking = null; const done = vad.done; vad = null; done(got); }
        }
      }
    };
    const join = list => { const n = list.reduce((a, c) => a + c.length, 0); const out = new Float32Array(n); let at = 0; for (const c of list) { out.set(c, at); at += c.length; } return out; };
    s.record = () => { taking = pre.splice(0, pre.length).slice(-2); preLen = 0; s.recordedAt = Date.now(); };
    s.take = async () => { const got = taking || []; taking = null; return AX.to16k(join(got), rate); };
    s.cancel = () => { taking = null; vad = null; };
    // Waits for someone to speak, then gives what they said once they pause (silence seconds) as 16 kHz samples
    s.utterance = ({ onSpeech, silence = 1.1, max = 45 } = {}) => new Promise(done => { vad = { on: false, hits: 0, quiet: 0, onSpeech, silence, max, done: async got => done(await AX.to16k(join(got), rate)) }; s.stopWaiting = () => { if (vad) { vad = null; done(null); } }; });
    s.close = () => { if (s.closed) return; s.closed = true; taking = null; if (vad) { const d = vad.done; vad = null; d([]); } try { node.port.onmessage = null; src.disconnect(); node.disconnect(); } catch { /* gone */ } stream.getTracks().forEach(t => t.stop()); ac.close().catch(() => {}); };
    return s;
  };

  // ---------- speech to text ----------
  // Whisper writes what it hears when nobody speaks in brackets: [BLANK_AUDIO], (silence), [Music]…
  AX.cleanTranscript = t => String(t || '').split('\n').map(l => l.trim()).filter(Boolean).join(' ')
    .replace(/\[[^\]]{0,40}\]/g, ' ').replace(/\((?:[^)]{0,30}\b(?:silence|music|noise|inaudible|blank|static|wind|applause|laughter|sighs?|breathing)\b[^)]{0,30})\)/gi, ' ')
    .replace(/\*[^*]{0,30}\b(?:silence|music|noise)\b[^*]{0,30}\*/gi, ' ').replace(/\s+/g, ' ').trim();
  // 16 kHz samples to text, starting the speech-to-text model when none runs. Gives '' when nothing was said.
  AX.transcribe = async (pcm, { onState, language } = {}) => {
    if (!pcm || pcm.length < 16000 * 0.25) return '';
    let peak = 0; for (let k = 0; k < pcm.length; k += 4) peak = Math.max(peak, Math.abs(pcm[k]));
    if (peak < 0.003) return '';                              // only silence: no need to start anything
    await AX.ensure('speech', onState);
    const parts = AX.pieces(pcm); const out = [];
    for (let k = 0; k < parts.length; k++) {
      if (onState) onState(parts.length > 1 ? `Transcribing part ${k + 1} of ${parts.length}…` : 'Transcribing…');
      const r = await api('assist/transcribe', 'POST', { audio: AX.b64(AX.wav(parts[k])) });
      out.push(AX.cleanTranscript(r.text));
    }
    const text = out.filter(Boolean).join(' ').trim();
    return /^(you|\.+)$/i.test(text) ? '' : text;               // what Whisper says to near silence
  };

  // ---------- pictures ----------
  const turbo = name => /sdxs|turbo|lightning|lcm|hyper/i.test(name || '');
  // Makes one picture with the chosen picture model (started when needed). Gives { data (a PNG data URL), w, h, ms, seed, model }.
  AX.createImage = async ({ prompt, size, seed, onState, signal }) => {
    const got = await AX.ensure('image', onState);
    if (onState) onState('Making the picture…');
    const sz = /^\d+x\d+$/.test(size || '') ? size : (AX.get().imageSize || (/sdxl|1024/i.test(got.modelName) ? '1024x1024' : '512x512'));
    const [w, hgt] = sz.split('x').map(Number);
    const sd = seed != null && seed !== '' ? +seed : Math.floor(Math.random() * 2147483647);
    const body = { model: got.alias, prompt, n: 1, size: sz, response_format: 'b64_json', output_format: 'png' };
    if (got.engine === 'sd-cpp') {          // stable-diffusion.cpp takes its own settings inside the prompt (its server README)
      const extra = { seed: sd }; if (turbo(got.modelName)) extra.sample_params = { sample_steps: 1, guidance: { txt_cfg: 1 } };
      body.prompt = `${prompt} <sd_cpp_extra_args>${JSON.stringify(extra)}</sd_cpp_extra_args>`;
    } else body.seed = sd;
    const t0 = performance.now();
    const r = await fetch('/v1/images/generations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
    if (!r.ok) { const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* text */ } const e = j && (j.error || j.detail);
      throw new Error((e && (e.message || (typeof e === 'string' ? e : ''))) || t.trim().slice(0, 300) || `The picture engine answered ${r.status}.`); }
    const j = await r.json(); const d = (j.data || [])[0];
    if (!d || !d.b64_json) throw new Error('The picture engine sent no picture.');
    const fmt = /^iVBOR/.test(d.b64_json) ? 'png' : /^\/9j\//.test(d.b64_json) ? 'jpeg' : /^UklG/.test(d.b64_json) ? 'webp' : 'png';
    return { data: `data:image/${fmt};base64,${d.b64_json}`, w, h: hgt, size: sz, ms: performance.now() - t0, seed: sd, model: got.modelName, engineName: got.engineName };
  };

  // ---------- reading aloud ----------
  // Markdown as something worth hearing: no code, no symbols
  AX.speakable = md => String(md || '').replace(/^\s*<think>[\s\S]*?(<\/think>|$)/, '')
    .replace(/(```|~~~)[\s\S]*?(\1|$)/g, ' (code omitted) ').replace(/`([^`]+)`/g, '$1').replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '').replace(/^\s*[-*+•]\s+/gm, '').replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, '').replace(/\|/g, ', ')
    .replace(/[*_~>#]+/g, '').replace(/https?:\/\/\S+/g, 'a link').replace(/\s+\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
  const sentences = text => { const out = []; for (const para of text.split(/\n+/)) { const parts = para.match(/[^.!?;:]+[.!?;:]*\s*/g) || [para]; let cur = '';
    for (const p of parts) { if ((cur + p).length > 220 && cur) { out.push(cur.trim()); cur = ''; } cur += p; } if (cur.trim()) out.push(cur.trim()); } return out; };
  AX.voices = () => { try { return window.speechSynthesis ? speechSynthesis.getVoices() : []; } catch { return []; } };
  if (window.speechSynthesis) speechSynthesis.addEventListener('voiceschanged', () => { AX.state.voices = AX.voices(); });
  let now = null;                                         // { stop, id } while speaking
  AX.speaking = id => !!now && (id == null || now.id === id);
  AX.stopSpeaking = () => { if (now) { const n = now; now = null; n.stop(); } };
  const changed = () => { for (const f of AX.onSpeakChange) { try { f(); } catch (e) { console.error(e); } } };
  AX.onSpeakChange = [];
  // Reads text aloud with the engine chosen in Settings, else the computer's own voice. Gives a promise that ends when done.
  AX.speak = (markdown, { id = null } = {}) => {
    AX.stopSpeaking();
    const text = AX.speakable(markdown);
    if (!text) return Promise.resolve();
    return new Promise(resolve => {
      let stopped = false, over = false; const finish = () => { if (over) return; over = true; if (now && now.token === token) now = null; changed(); resolve(); };
      const token = {}; const st = AX.get();
      const browser = () => {
        if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) { toast('This window cannot read aloud.', true); return finish(); }
        const list = sentences(text); const voices = AX.voices(); const voice = voices.find(v => v.voiceURI === st.browserVoice) || null;
        let k = 0, startedAny = false;
        const watchdog = setTimeout(() => { if (!startedAny && !stopped) { speechSynthesis.cancel(); toast(voices.length ? 'This computer did not start reading aloud.' : 'This computer has no voice for reading aloud. Windows adds voices under Settings, Time and language, Speech.', true); finish(); } }, 4000);
        const next = () => {
          if (stopped || k >= list.length) { clearTimeout(watchdog); return finish(); }
          const u = new SpeechSynthesisUtterance(list[k++]);
          if (voice) { u.voice = voice; u.lang = voice.lang; }
          u.rate = st.speechRate || 1;
          u.onstart = () => { startedAny = true; };
          u.onend = () => next();
          u.onerror = e => { if (e.error !== 'interrupted' && e.error !== 'canceled') console.warn('Reading aloud stopped:', e.error); clearTimeout(watchdog); if (!startedAny && e.error === 'synthesis-unavailable') toast('This computer has no voice for reading aloud.', true); finish(); };
          speechSynthesis.speak(u);
        };
        now.stop = () => { stopped = true; clearTimeout(watchdog); speechSynthesis.cancel(); finish(); };
        speechSynthesis.cancel(); next();
      };
      now = { id, token, stop: () => { stopped = true; finish(); } }; changed();
      if (!st.ttsModel) return browser();
      // an engine: one request per few sentences, played one after another
      (async () => {
        let audio = null; now.stop = () => { stopped = true; if (audio) { audio.pause(); audio.src = ''; } finish(); };
        try {
          const got = await AX.ensure('tts');
          const chunks = []; let cur = ''; for (const s of sentences(text)) { if ((cur + s).length > 600 && cur) { chunks.push(cur); cur = ''; } cur += `${s} `; } if (cur.trim()) chunks.push(cur);
          let nextBlob = null;
          const fetchOne = c => fetch('/v1/audio/speech', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: got.alias, input: c, voice: st.ttsVoice || 'af_heart', speed: st.speechRate || 1, response_format: 'mp3' }) })
            .then(async r => { if (!r.ok) throw new Error(`The voice engine answered ${r.status}.`); return r.blob(); });
          for (let k = 0; k < chunks.length && !stopped; k++) {
            const blob = await (nextBlob || fetchOne(chunks[k])); nextBlob = k + 1 < chunks.length ? fetchOne(chunks[k + 1]) : null;
            if (stopped) break;
            const url = URL.createObjectURL(blob); audio = new Audio(url);
            await new Promise(ok => { audio.onended = ok; audio.onerror = ok; audio.play().catch(ok); });
            URL.revokeObjectURL(url);
          }
          finish();
        } catch (e) {
          if (stopped) return;
          toast(`${e.message} Reading with this computer's voice instead.`, true);
          browser();
        }
      })();
    });
  };

  // ---------- Settings: Chat helpers ----------
  const PROMPTS = { list: null };
  AX.prompts = async (force) => { if (!PROMPTS.list || force) PROMPTS.list = (await api('assist/prompts')).prompts; return PROMPTS.list; };
  AX.promptList = () => PROMPTS.list || [];
  AX.editPrompt = (p, after) => {
    const name = h('input', { class: 'field mono', value: p ? p.name : '', placeholder: 'summary', spellcheck: false, 'aria-label': 'Command name', maxLength: 40 });
    const title = h('input', { class: 'field', value: p ? p.title : '', placeholder: 'Optional. For example: Summarise in three points', 'aria-label': 'What it is for', maxLength: 120 });
    const text = h('textarea', { class: 'field', rows: 8, value: p ? p.text : '', placeholder: 'The text that goes into the message box. For example: Summarise the following in three short points:', 'aria-label': 'Prompt text' });
    const err = h('div', { class: 'ax-err', role: 'alert' });
    const save = attempt(async () => {
      put(err, null);
      try { PROMPTS.list = (await api('assist/prompts', 'POST', { name: name.value, title: title.value, text: text.value, was: p ? p.name : '' })).prompts; }
      catch (e) { put(err, e.message); return; }
      closeSheet(); toast(`Saved /${name.value.trim().toLowerCase().replace(/^\//, '')}`); if (after) after();
    });
    sheet({ title: p ? `Edit /${p.name}` : 'New prompt', sub: 'Type / and its name in the chat message box to put this text in.',
      body: h('div', { class: 'ax-form' }, h('label', {}, 'Name', h('div', { class: 'ax-slash' }, h('span', {}, '/'), name)), h('label', {}, 'What it is for', title), h('label', {}, 'Text', text), err),
      foot: [h('div', { class: 'grow' }, 'Saved on this computer, for every conversation.'), h('button', { class: 'btn', onclick: () => closeSheet() }, 'Cancel'), h('button', { class: 'btn primary', onclick: save }, 'Save prompt')] });
  };
  AX.deletePrompt = async (p, after) => {
    if (!await ask({ title: `Delete /${p.name}?`, text: 'The saved prompt is removed. Conversations that used it are not changed.', action: 'Delete', danger: true, safe: true })) return;
    await attempt(async () => { PROMPTS.list = (await api(`assist/prompts/${encodeURIComponent(p.name)}`, 'DELETE')).prompts; toast(`Deleted /${p.name}`); if (after) after(); })();
  };

  const RATES = [['0.75', 'Slower'], ['1', 'Normal'], ['1.25', 'A little faster'], ['1.5', 'Faster'], ['1.75', 'Fast'], ['2', 'Fastest']];
  const SIZES = [['', 'As the model is made for'], ['512x512', 'Square, 512'], ['768x768', 'Square, 768'], ['1024x1024', 'Square, 1024'], ['512x768', 'Portrait, 512 × 768'], ['768x512', 'Landscape, 768 × 512']];
  HOOKS.settings.push(() => {
    const box = h('div', { class: 'ax-settings' });
    const paint = () => {
      const d = AX.state.data; const st = AX.get();
      if (!d) { put(box, h('div', { class: 'section-title' }, 'Chat helpers'), h('div', { class: 'card rows' }, h('div', {}, h('div', { class: 'grow' }, h('small', {}, 'Loading…'))))); return; }
      const save = attempt(async (patch, said) => { await AX.set(patch); if (said) toast(said); paint(); });
      const sw = (key, label) => h('input', { type: 'checkbox', class: 'switch', checked: !!st[key], 'aria-label': label, onchange: e => save({ [key]: e.target.checked }, `${label}: ${e.target.checked ? 'on' : 'off'}`) });
      const modelSel = (cap, key, label, none) => {
        const list = d.choices[cap]; const def = d.defaults[cap];
        return h('select', { class: 'field ax-sel', 'aria-label': label, disabled: !list.length && !none, onchange: e => save({ [key]: e.target.value }, `${label}: ${e.target.selectedOptions[0].textContent}`) },
          none ? h('option', { value: '' }, none) : h('option', { value: '' }, list.length ? `Best available${def ? ` (${(list.find(x => x.id === def) || {}).name})` : ''}` : 'None in your model folders'),
          list.map(x => h('option', { value: x.id, selected: st[key] === x.id }, `${x.name}, ${x.engineName}`)));
      };
      const eng = d.engines || {};
      const missing = (e, what) => (e && !e.found ? h('div', {}, h('div', { class: 'grow' }, h('small', { class: 'ax-wrap ax-warn' }, `${e.name} is not installed, so ${what} cannot start by itself.`)), h('button', { class: 'btn', onclick: () => go('engines') }, 'Engines')) : null);
      const voices = AX.voices();
      const voiceSel = h('select', { class: 'field ax-sel', 'aria-label': 'Voice', onchange: e => save({ browserVoice: e.target.value }, 'Voice changed') },
        h('option', { value: '' }, voices.length ? 'This computer\'s default voice' : 'This computer\'s voice (it lists none to choose from)'),
        voices.map(v => h('option', { value: v.voiceURI, selected: st.browserVoice === v.voiceURI }, `${v.name}${v.lang ? ` (${v.lang})` : ''}`)));
      const tryVoice = h('button', { class: 'btn', onclick: () => (AX.speaking('settings') ? AX.stopSpeaking() : AX.speak('Hello. This is how answers will sound when they are read aloud.', { id: 'settings' })) }, 'Listen');
      const mins = h('input', { class: 'field ax-mins', value: String(st.idleMinutes), inputMode: 'numeric', 'aria-label': 'Minutes before helpers stop',
        onkeydown: e => { if (e.key === 'Enter') e.target.blur(); },
        onchange: e => { const n = Number(e.target.value.trim()); if (e.target.value.trim() === '' || !(n >= 0 && n <= 10080)) { toast('Type a number of minutes. 0 means never.', true); e.target.value = String(st.idleMinutes); return; } save({ idleMinutes: Math.round(n) }, n ? `Helpers stop after ${Math.round(n)} min unused` : 'Helpers keep running'); } });
      const prompts = AX.promptList();
      put(box, h('div', { class: 'section-title' }, 'Chat helpers'),
        h('div', { class: 'card rows' },
          h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Speech to text model'), h('small', { class: 'ax-wrap' }, 'Turns what you say into the chat into text. When no speech model is running, this one starts by itself.')), modelSel('speech', 'speechModel', 'Speech to text model')),
          missing(eng.speech, 'speech to text'),
          h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Send when I stop talking'), h('small', { class: 'ax-wrap' }, 'Off: what you said goes into the message box to check first. On: it is sent at once.')), sw('sendOnStop', 'Send when I stop talking')),
          h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Text to speech'), h('small', { class: 'ax-wrap' }, d.choices.tts.length ? 'The voice that reads answers aloud. A voice engine starts by itself when needed.' : 'This computer\'s own voice reads answers aloud. No voice engine is installed (the Engines page has Kokoro TTS).')),
            modelSel('tts', 'ttsModel', 'Text to speech', 'This computer\'s voice (built in)')),
          !st.ttsModel ? h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Voice'), h('small', { class: 'ax-wrap' }, 'The voices Windows and the browser offer.')), voiceSel) : null,
          h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Speed')), h('select', { class: 'field ax-sel ax-short', 'aria-label': 'Speed', onchange: e => save({ speechRate: +e.target.value }, `Speed: ${e.target.selectedOptions[0].textContent}`) },
            RATES.map(([v, t]) => h('option', { value: v, selected: +v === +st.speechRate }, t))), tryVoice),
          h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Read answers aloud'), h('small', { class: 'ax-wrap' }, 'Each answer is read as soon as it is complete. Press Esc or start talking to stop it.')), sw('readAloud', 'Read answers aloud')),
          h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Picture model'), h('small', { class: 'ax-wrap' }, 'Makes pictures when you ask for one in the chat (the picture button, or /image and a description). It starts by itself.')), modelSel('image', 'imageModel', 'Picture model')),
          missing(eng.image, 'pictures'),
          h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Picture size')), h('select', { class: 'field ax-sel', 'aria-label': 'Picture size', onchange: e => save({ imageSize: e.target.value }, `Picture size: ${e.target.selectedOptions[0].textContent}`) },
            SIZES.map(([v, t]) => h('option', { value: v, selected: v === st.imageSize }, t)))),
          h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Let the chat model write the picture prompt'), h('small', { class: 'ax-wrap' }, 'The chat model first turns your request into a detailed description for the picture model. Slower; often better pictures.')), sw('improvePrompt', 'Let the chat model write the picture prompt')),
          h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Model for pictures'), h('small', { class: 'ax-wrap' }, d.choices.vision.length ? 'When you attach a picture and the chosen model cannot see, the chat offers this one for that message.' : 'No model with a vision projector is in your model folders. Models that can see pictures need one (an mmproj file made for them).')),
            modelSel('vision', 'visionModel', 'Model for pictures', 'Ask each time')),
          h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Stop helpers when unused'), h('small', { class: 'ax-wrap' }, 'Models started by the chat for speech, pictures or voices stop after this many minutes without use. 0 means never.')),
            h('label', { class: 'ax-min-wrap' }, mins, h('span', {}, 'min')))),
        h('div', { class: 'section-title' }, 'Saved prompts'),
        h('div', { class: 'card rows' },
          prompts.map(p => h('div', {}, h('div', { class: 'grow' }, h('div', { class: 'mono' }, `/${p.name}`), h('small', {}, p.title || p.text.replace(/\s+/g, ' ').slice(0, 90))),
            h('button', { class: 'btn', onclick: () => AX.editPrompt(p, paint) }, 'Edit'), h('button', { class: 'btn danger', onclick: () => AX.deletePrompt(p, paint) }, 'Delete'))),
          h('div', {}, h('div', { class: 'grow' }, h('small', { class: 'ax-wrap' }, prompts.length ? 'Type / in the chat message box to use one.' : 'Text you use often, such as "Summarise this in three points". Type / and its name in the chat to put it in the message box.')),
            h('button', { class: 'btn', onclick: () => AX.editPrompt(null, paint) }, 'New prompt'))));
    };
    paint();
    Promise.all([AX.load(), AX.prompts(true)]).then(() => { if (box.isConnected) paint(); }).catch(e => toast(e.message, true));
    return box;
  });

  // a model the chat started for a helper says so in its Running row
  HOOKS.runningCard.push(i => {
    const a = S.status.features && S.status.features.assist; const m = a && a.started && a.started[i.id];
    if (!m || (i.status !== 'ready' && i.status !== 'starting')) return null;
    const what = { speech: 'speech to text', image: 'pictures', tts: 'reading aloud', vision: 'seeing pictures' }[m.cap] || 'a chat helper';
    return h('span', { class: 'od-note', title: 'The chat started it by itself. Models you start yourself are never stopped for being unused.' }, `Chat started it for ${what}. It ${a.idleMinutes ? `stops after ${a.idleMinutes} min unused` : 'keeps running'}.`);
  });
  HOOKS.boot.push(() => { AX.load().catch(() => {}); AX.prompts().catch(() => {}); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && AX.speaking() && !document.querySelector('.sheet, .dialog')) AX.stopSpeaking(); }, true);
})();
