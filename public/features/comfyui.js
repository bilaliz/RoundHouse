// ---------- ComfyUI (lib/features/comfyui.js, lib/comfy) ----------
// What the window shows around the ComfyUI plug-in: a model RoundHouse has no workflow for says so and opens ComfyUI
// instead of offering a Start that would fail; the engine card can change ComfyUI's address and open it; the Try page
// shows a picture's place in ComfyUI's queue and its steps, with Cancel for RoundHouse's own picture only.
const comfyEngine = () => S.engines.find(e => e.id === 'comfyui' && !e.broken);
const comfyUrl = () => { const e = comfyEngine(); return e && e.service && e.service.up ? e.service.url : null; };
// RoundHouse's own copy (spec section 35) is another engine; a model it can start needs no way to the person's ComfyUI
const OWN_COMFY = 'comfyui-own';
const comfyCannot = m => (m && m.cannot && !(m.runs || []).includes(OWN_COMFY) && m.cannot.comfyui) || null;
// "Open ComfyUI": its own page, in a new window (it is the person's own app, at its own address)
function comfyOpenBtn(label = 'Open ComfyUI') {
  const url = comfyUrl();
  return url ? h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener noreferrer', title: `Opens ${url}` }, label) : null;
}

// Under a model's row: why it does not start here, and a way to ComfyUI
HOOKS.modelRowEl.push(m => {
  const why = comfyCannot(m); if (!why) return null;
  return h('div', { class: 'comfy-row-note' }, h('span', { class: 'grow' }, why), comfyOpenBtn());
});
// In the start sheet: the same, or which workflow RoundHouse uses
HOOKS.modelSheet.push(({ model }) => {
  const why = comfyCannot(model);
  if (why) { const b = comfyOpenBtn('Open ComfyUI to run it there'); return b ? h('div', { class: 'comfy-open' }, b) : null; }
  const o = model.services && model.services[OWN_COMFY];
  if (o && o.note && (model.runs || []).includes(OWN_COMFY) && !(model.runs || []).includes('comfyui')) return h('div', { class: 'notice' }, h('div', { class: 'grow' }, h('b', {}, 'A picture model for ComfyUI'), `RoundHouse starts its own copy of ComfyUI for it and makes pictures using ${o.note}. The first picture takes longer, because ComfyUI loads the files then. Then open Try, or send apps to /v1/images/generations.`));
  const s = model.services && model.services.comfyui;
  if (s && s.note && (model.runs || []).includes('comfyui')) return h('div', { class: 'notice' }, h('div', { class: 'grow' }, h('b', {}, 'A picture model in ComfyUI'), `ComfyUI makes pictures with it using ${s.note}. Starting it loads nothing yet: ComfyUI loads the files for the first picture. Then open Try, or send apps to /v1/images/generations.`));
  return null;
});
// To the page of the person's own workflows (public/features/workflows.js)
const comfyFlowsBtn = () => h('button', { class: 'btn', onclick: () => go('workflows') }, 'Your workflows');
// On the engine card: its address, which the person may change (this computer only), and a way to open it
HOOKS.engineCard.push(e => {
  if (e.id !== 'comfyui' || e.broken) return null;
  const change = h('button', { class: 'btn', onclick: attempt(async () => {
    const v = await askPath({ title: 'ComfyUI\'s address', text: 'Where ComfyUI answers on this computer. ComfyUI itself uses 127.0.0.1:8188, the Desktop app 127.0.0.1:8000.', placeholder: (e.service && e.service.url) || '127.0.0.1:8188', action: 'Use this address' });
    if (!v) return;
    const r = await api('comfyui/address', 'POST', { address: v });
    toast(r.up ? `ComfyUI answers at ${r.url}` : `Nothing answers as ComfyUI at ${r.url} yet. Start ComfyUI, then press Check again.`, !r.up);
    S.engines = (await api('engines')).engines; renderMain();
  }) }, 'Change address');
  return [change, comfyOpenBtn(), comfyFlowsBtn()];
});
// On the card of RoundHouse's own copy: the page of one that runs now, and the folder its pictures are saved in
HOOKS.engineCard.push(e => {
  if (e.id !== OWN_COMFY || e.broken || !e.found) return null;
  const on = S.status.instances.find(i => i.engine === OWN_COMFY && i.status === 'ready');
  return [on ? h('a', { class: 'btn', href: `http://127.0.0.1:${on.port}`, target: '_blank', rel: 'noopener noreferrer', title: `Opens the ComfyUI RoundHouse started for ${on.modelName}` }, 'Open its page') : null,
    h('button', { class: 'btn', onclick: attempt(async () => { await api('reveal', 'POST', { key: 'comfyuiPictures' }); }) }, 'Open its pictures'), comfyFlowsBtn()];
});
// The person's own ComfyUI, found on this computer (lib/comfy/installed.js): Start on its line, or "Find it" when it was not
// found; Stop only for one RoundHouse started.
const comfyOwn = () => (S.status && S.status.features && S.status.features.comfyui && S.status.features.comfyui.own) || null;
const comfyWhere = attempt(async () => {
  const o = comfyOwn() || {};
  const v = await askPath({ title: 'Where is your ComfyUI?', text: 'The folder with main.py in it, or the one above it. RoundHouse reads it there and changes nothing in it.', placeholder: o.dir || (onLinux() || onMac() ? '~/ComfyUI' : 'C:\\path\\to\\ComfyUI'), action: 'Use this folder' });
  if (!v) return; const r = await api('comfyui/where', 'POST', { path: v }); toast(r.can ? `Found ${r.name}` : r.why, !r.can); await poll(); renderMain();
});
const comfyStart = attempt(async ev => {
  const b = ev.currentTarget; b.disabled = true; b.textContent = 'Starting…';
  try { const r = await api('comfyui/start', 'POST', {}); toast(r.up ? 'ComfyUI is running' : 'Starting ComfyUI. The first minute goes to its own nodes and libraries.'); await poll(); renderMain(); } finally { if (b.isConnected) { b.disabled = false; b.textContent = 'Start'; } }
});
HOOKS.engineMain.push(e => {
  if (e.id !== 'comfyui' || e.broken || !e.service || e.service.up) return null; const o = comfyOwn(); if (!o) return null;
  if (o.step === 'starting') return h('button', { class: 'btn starts', disabled: true }, 'Starting…');
  return o.can ? h('button', { class: 'btn starts', title: `Starts ${o.name} (${o.from}) in ${o.dir}`, onclick: comfyStart }, 'Start') : h('button', { class: 'btn starts', title: o.why || 'RoundHouse did not find it on this computer', onclick: comfyWhere }, 'Find it…');
});
HOOKS.engineState.push(e => {
  if (e.id !== 'comfyui' || !e.service || e.service.up) return null; const o = comfyOwn(); if (!o) return null;
  return o.step === 'starting' ? stateEl('starting', 'Starting…', 'ComfyUI loads its nodes and libraries first') : o.step === 'failed' ? stateEl('failed', 'Did not start', o.error) : null;
});
HOOKS.engineCard.push(e => {
  if (e.id !== 'comfyui' || e.broken) return null; const o = comfyOwn(); if (!o) return null;
  return [h('div', { class: 'eng-set' }, h('div', { class: 'grow' }, h('b', {}, 'On this computer'), h('p', { title: o.dir || '' }, o.dir ? `${o.name}${o.version ? ` ${o.version}` : ''}, from ${o.from}: ${o.dir}` : 'Not found. Show RoundHouse the folder it is in.'),
      o.step === 'failed' ? h('p', { class: 'bad' }, o.error) : null), h('button', { class: 'btn', onclick: comfyWhere }, o.dir ? 'Another folder…' : 'Find it…')),
    o.mine && o.step !== 'starting' ? h('button', { class: 'btn', title: 'RoundHouse started it. Work in its queue is lost.', onclick: attempt(async () => { if (!await ask({ title: 'Stop ComfyUI?', text: 'Whatever it is making now, and what waits in its queue, is lost.', action: 'Stop', danger: true })) return; await api('comfyui/stop', 'POST', {}); toast('ComfyUI is stopped'); S.engines = (await api('engines')).engines; await poll(); renderMain(); }) }, 'Stop ComfyUI') : null];
});
// it came up, or did not: the page shows it, with the models it brought
let comfyStep = null;
HOOKS.poll.push(() => {
  const o = comfyOwn(), now = o ? o.step : null; if (now === comfyStep) return; const was = comfyStep; comfyStep = now; if (was === null || !['running', 'failed'].includes(now)) return;
  Promise.all([api('engines'), api('library')]).then(([e, l]) => { S.engines = e.engines; S.lib = l; toast(now === 'running' ? 'ComfyUI is running' : o.error || 'ComfyUI did not start', now !== 'running'); if ((S.view === 'engines' || S.view === 'models') && !sheetClose && !document.querySelector('.dialog')) renderMain(); }).catch(() => {});
});
// The Try page's progress line for a picture ComfyUI is making: { el, stop() }
window.SBComfy = {
  progress(inst) {
    const el = h('div', { class: 'try-state comfy-progress', role: 'status' });
    let job = null, alive = true;
    const cancel = h('button', { class: 'btn quiet', onclick: attempt(async () => { cancel.disabled = true; await api('comfyui/cancel', 'POST', job ? { job: job.id } : { instance: inst.id }); }) }, 'Cancel');
    const paint = () => {
      if (!alive) return;
      const text = !job ? 'Sending the workflow to ComfyUI…'
        : job.state === 'queued' ? (job.ahead ? `Waiting in ComfyUI's queue behind ${job.ahead} job${job.ahead > 1 ? 's' : ''}…` : 'Waiting in ComfyUI\'s queue…')
        : job.state === 'running' ? (job.steps ? `Step ${job.step} of ${job.steps}` : 'ComfyUI is loading the model and starting…')
        : job.state === 'done' ? 'Fetching the picture…' : 'Sending the workflow to ComfyUI…';
      const pct = job && job.state === 'running' && job.steps ? Math.round(job.step / job.steps * 100) : null;
      put(el, h('span', { class: 'dot starting' }), h('span', { class: 'grow' }, text), pct != null ? h('span', { class: 'comfy-bar', 'aria-hidden': 'true' }, h('i', { style: { width: `${pct}%` } })) : null, cancel);
    };
    const tick = async () => {
      if (!alive) return;
      try { const r = await api('comfyui/jobs'); const mine = (r.jobs || []).filter(j => j.instance === inst.id && !j.endedAt); job = mine[mine.length - 1] || job; } catch { /* next time */ }
      paint(); if (alive) setTimeout(tick, 600);
    };
    paint(); tick();
    return { el, stop() { alive = false; el.remove(); } };
  },
};
