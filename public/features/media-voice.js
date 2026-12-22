// Speak tab: a voice to copy, for engines that can ("cloning", spec section 36). The recording is read here, sent with
// the one request it is for and kept nowhere else.
(() => {
  const MAX = 15 << 20;
  // What a request carries for the sample chosen: { voice_sample, voice_sample_text? }, or an Error in plain words.
  function fields(V, cloning) {
    if (!cloning || !V || !V.data) return {};
    const words = String(V.words || '').trim();
    if (cloning.words && !words) throw new Error('Type the words spoken in the voice sample: this engine needs them to copy the voice.');
    return { voice_sample: V.data, ...(words ? { voice_sample_text: words } : {}) };
  }
  const problem = f => (!f ? null : f.size > MAX ? 'That recording is larger than 15 MB. A clear sample of 5 to 30 seconds is enough.' : !f.size ? 'That recording is empty. Choose another.' : null);
  const base64 = file => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, '')); r.onerror = () => no(new Error('The file could not be read.')); r.readAsDataURL(file); });

  function row(V, cloning) {
    if (!cloning) return null;
    const box = h('div', { class: 'try-sample' });
    const paint = error => {
      const pick = h('input', { type: 'file', accept: 'audio/wav,audio/mpeg,audio/flac,audio/ogg,.wav,.mp3,.flac,.ogg', class: 'field', 'aria-label': 'Voice sample', onchange: async e => {
        const f = e.target.files[0]; const why = problem(f); if (!f || why) return paint(why);
        try { V.data = await base64(f); V.name = f.name; paint(); } catch (x) { paint(x.message); }
      } });
      put(box, V.data ? h('div', { class: 'try-actions' }, h('span', { class: 'try-inline' }, `Copies the voice in ${V.name}`), h('button', { class: 'btn quiet', onclick: () => { V.data = null; V.name = ''; paint(); } }, 'Remove sample'))
        : h('label', { class: 'try-field' }, 'Copy a voice (optional)', pick),
      V.data ? h('label', { class: 'try-field' }, cloning.words ? 'Words spoken in the sample' : 'Words spoken in the sample (optional)', h('input', { class: 'field', value: V.words || '', oninput: e => { V.words = e.target.value; } })) : null,
      h('small', { class: 'try-note' }, 'Use only a voice you have the right to use. The recording stays on this computer.'),
      error ? h('div', { class: 'notice warn', role: 'alert' }, h('div', { class: 'grow' }, error)) : null);
    };
    paint(); return box;
  }
  const api = { fields, problem, row };
  if (typeof module === 'object' && module.exports) module.exports = api; else window.SBVoiceSample = api;
})();
