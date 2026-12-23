// Settings: the number in RoundHouse's own address, for when another program needs 7777. The change is made while RoundHouse
// runs (server.js, movePort): the new address answers, and this window goes there, signed in by a one-time code.
{
  const P = { data: null, box: null };

  // what this window remembers at the old address (which tab was open, and so on) goes along: a browser keeps it by address
  const kept = () => { const o = {}; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith('sb.')) o[k] = localStorage.getItem(k); } } catch { /* a private window */ } return Object.keys(o).length ? `&kept=${encodeURIComponent(JSON.stringify(o))}` : ''; };

  function section() {
    if (P.box) return P.box;                                // Settings draws itself again now and then: what was typed, and why it was refused, stay
    const box = P.box = h('div', { class: 'port' });
    const paint = () => {
      const D = P.data, title = h('div', { class: 'section-title' }, 'Address on this computer');
      if (!D) return put(box, title, h('div', { class: 'card rows' }, h('div', {}, h('div', { class: 'grow' }, h('small', {}, 'Reading…')))));
      const at = n => `http://127.0.0.1:${n}/v1`;
      const field = h('input', { class: 'field mono port-number', value: String(D.port), inputMode: 'numeric', maxLength: 5, disabled: D.fixed, 'aria-label': 'Port' });
      const save = h('button', { class: 'btn', type: 'submit', disabled: true }, 'Change port');
      const said = h('small', { class: 'port-wrong', role: 'alert' });
      field.addEventListener('input', () => { put(said); save.disabled = !field.value.trim() || field.value.trim() === String(D.port); });
      const form = h('form', { class: 'port-form', onsubmit: async e => {
        e.preventDefault(); const n = field.value.trim(); if (save.disabled) return;
        if (!await ask({ title: `Change the port to ${n}?`, action: 'Change port', text: 'Running models keep running. Apps that use the old address stop working until you give them the new one:',
          detail: h('div', {}, h('p', { class: 'mono' }, at(n)), h('p', {}, 'Connected coding tools find the new port by themselves. Close and reopen any that you started with a local model.')) })) return;
        save.disabled = true;
        try { const r = await api('port', 'POST', { port: n }); location.href = r.url + kept(); }
        catch (x) { put(said, x.message); save.disabled = false; field.focus(); }
      } }, h('label', { class: 'port-label' }, 'Port', field), D.fixed ? null : save);
      put(box, title, h('div', { class: 'card rows' }, h('div', { class: 'port-row' }, h('div', { class: 'grow' }, h('div', { class: 'mono' }, at(D.port)),
        h('small', {}, D.fixed ? 'The port is set by ROUNDHOUSE_PORT, where RoundHouse is started. Change it there.' : `Apps on this computer use this address. Change the port if another program needs it.${D.port === D.usual ? '' : ` The usual one is ${D.usual}.`}`), said), form)));
    };
    paint(); attempt(async () => { try { P.data = await api('port'); paint(); } catch (e) { P.box = null; throw e; } })();
    return box;
  }
  HOOKS.settings.unshift(() => section());                  // right before "Other devices"
}
