// Try: the Music tab, for engines that make songs (POST /v1/audio/music, spec section 36). media.js shows it while a
// running model does that.
(() => {
  const EXT = { 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/flac': 'flac', 'audio/ogg': 'opus' };
  // The request for the form's values, or an Error in plain words.
  function request(model, V) {
    const prompt = String(V.prompt || '').trim(), lyrics = String(V.lyrics || '').trim();
    if (!prompt && !lyrics) throw new Error('Describe the music, or write some lyrics.');
    const whole = (v, name, min, max) => { const t = String(v ?? '').trim(); if (!t) return null; const n = +t; if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}.`); return n; };
    const seconds = whole(V.seconds, 'Length', 10, 600), seed = whole(V.seed, 'Seed', 0, 4294967295);
    return { model, prompt, ...(lyrics ? { lyrics } : {}), ...(seconds != null ? { seconds } : {}), ...(seed != null ? { seed } : {}), response_format: V.format || 'mp3' };
  }
  if (typeof module === 'object' && module.exports) { module.exports = { request }; return; }
  const V = { prompt: '', lyrics: '', seconds: '60', seed: '', format: 'mp3', out: null };
  const panel = (inst, { run, post, ms }) => {
    const out = h('div', {}), err = h('div', {});
    const paint = () => put(out, V.out ? h('div', { class: 'try-result' },
      h('div', { class: 'try-facts' }, h('span', {}, h('b', {}, ms(V.out.ms)), ' to make'), h('span', {}, `${(V.out.bytes / 1e6).toFixed(1)} MB ${V.out.ext.toUpperCase()}`), h('span', {}, V.out.model)),
      h('div', { class: 'try-clip' }, h('audio', { controls: true, src: V.out.url }), h('a', { class: 'btn', href: V.out.url, download: `roundhouse-music-${V.out.at}.${V.out.ext}` }, 'Download'))) : null);
    const make = async () => {
      const body = request(inst.alias, V); const t0 = performance.now();
      const blob = await (await post('audio/music', body)).blob();
      if (!blob.size) throw new Error('The engine sent no music.');
      if (V.out) URL.revokeObjectURL(V.out.url);
      V.out = { url: URL.createObjectURL(blob), bytes: blob.size, ms: performance.now() - t0, ext: EXT[blob.type] || body.response_format, model: inst.modelName, at: Date.now() };
      paint();
    };
    const go_ = h('button', { class: 'btn primary' }, 'Make music'); go_.addEventListener('click', run(go_, 'Making music…', err, make));
    const field = (label, key, attrs = {}) => h('label', { class: 'try-field' }, label, h('input', { class: 'field', value: V[key], inputMode: 'numeric', oninput: e => { V[key] = e.target.value; }, ...attrs }));
    paint();
    return [h('div', { class: 'try-form' },
      h('label', { class: 'try-field' }, 'Description', h('textarea', { class: 'field', rows: 2, value: V.prompt, placeholder: 'Style, mood, instruments, voice: calm piano with soft strings', oninput: e => { V.prompt = e.target.value; } })),
      h('label', { class: 'try-field' }, 'Lyrics (optional)', h('textarea', { class: 'field', rows: 6, value: V.lyrics, placeholder: '[Verse]\n…\n[Chorus]\n…', oninput: e => { V.lyrics = e.target.value; } })),
      h('div', { class: 'try-pair' }, field('Length in seconds', 'seconds'), field('Seed', 'seed', { placeholder: 'Random' }),
        h('label', { class: 'try-field' }, 'Format', h('select', { class: 'field', onchange: e => { V.format = e.target.value; } }, [['mp3', 'MP3'], ['wav', 'WAV'], ['flac', 'FLAC']].map(([v, t]) => h('option', { value: v, selected: v === V.format }, t)))),
        ), h('div', { class: 'try-go' }, go_)), h('div', { class: 'try-out' }, err, out, h('p', { class: 'try-empty' }, 'The song appears here, ready to play and download.'))];
  };
  (window.SBTryTabs = window.SBTryTabs || []).push({ id: 'music', label: 'Music', what: 'make music', path: 'audio/music', how: 'Start ACE-Step. It installs in one click on the Engines page.', panel });
})();
