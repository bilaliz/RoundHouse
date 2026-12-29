// Load on demand: its settings on the Settings page, and a note in the Running row of models it started.
// Server side: lib/features/ondemand.js.
const odState = () => (S.status.features && S.status.features.ondemand) || null;
const odIdle = n => (n ? `stops after ${n} min idle` : 'keeps running until you stop it');

HOOKS.runningCard.push(i => {
  const o = odState(); const mark = o && o.started && o.started[i.id];
  if (!mark || (i.status !== 'ready' && i.status !== 'starting')) return null;
  return h('span', { class: 'od-note', title: `Started because an app asked for it${mark.via ? `, with ${mark.via}` : ''}. Models you start yourself are never stopped for being idle.` },
    `An app asked for it. It ${odIdle(o.idleMinutes)}.`);
});

// An engine that failed for this model is tried last for a while (docs/FEATURES.md, "Set aside").
const odAside = (engine, model) => ((odState() || {}).aside || []).find(a => a.engine === engine && a.model === model) || null;
const odClock = at => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
HOOKS.runningCard.push(i => {
  const a = i.status === 'ready' && odAside(i.engine, i.model); if (!a) return null;
  return h('p', { class: 'why aside-note', role: 'status', title: 'It still answers when nothing else can. To use it first again now, stop it and start it yourself.' }, `Set aside until ${odClock(a.until)}: ${a.why}. Other models answer in its place while they can.`);
});

HOOKS.settings.push(() => {
  const o = odState() || { enabled: true, idleMinutes: 15 };
  const save = attempt(async body => {
    const r = await api('ondemand', 'POST', body);
    if (S.status.features && S.status.features.ondemand) Object.assign(S.status.features.ondemand, r);
    toast(body.enabled === undefined ? (r.idleMinutes ? `Stops after ${r.idleMinutes} min idle` : 'Models started on demand keep running') : r.enabled ? 'Load on demand is on' : 'Load on demand is off');
    renderMain();
  });
  const mins = h('input', { class: 'field od-mins', value: String(o.idleMinutes), inputMode: 'numeric', 'aria-label': 'Minutes with no requests before it stops', disabled: !o.enabled,
    onkeydown: e => { if (e.key === 'Enter') e.target.blur(); },
    onchange: e => { const n = Number(e.target.value.trim()); if (!Number.isFinite(n) || n < 0 || n > 10080 || e.target.value.trim() === '') { toast('Type a number of minutes. 0 means never.', true); e.target.value = String(o.idleMinutes); return; } save({ idleMinutes: Math.round(n) }); } });
  return [h('div', { class: 'section-title' }, 'Load on demand'),
    h('div', { class: 'card rows' },
      h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Start models when an app asks for them'),
        h('small', { class: 'od-wrap' }, 'When a request to the shared address names a model that is not running, RoundHouse starts it, waits until it is ready, then answers. It uses the model\'s own preset, the engine whose default model it is, or the settings it was last started with.')),
        h('input', { type: 'checkbox', class: 'switch', checked: !!o.enabled, 'aria-label': 'Start models when an app asks for them', onchange: e => save({ enabled: e.target.checked }) })),
      h('div', {}, h('div', { class: 'grow' }, h('div', {}, explained(h('span', {}, 'Stop when idle'), 'unload-idle')),
        h('small', { class: 'od-wrap' }, 'Only models started on demand are stopped, after this many minutes with no requests. Models you start yourself keep running. 0 means never.')),
        h('label', { class: 'od-min-wrap' }, mins, h('span', {}, 'min'))),
      h('div', {}, h('div', { class: 'grow' }, h('small', { class: 'od-wrap' }, 'If the graphics card has no room for the next model, RoundHouse first stops the one started on demand that was used least recently. A model you started, or one Ollama or LM Studio holds, is never stopped.'))))];
});
