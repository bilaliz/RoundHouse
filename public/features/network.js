// Access from other devices: the Settings section that turns on a second, key-protected address on the network.
{
  const N = { data: null };
  const day = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const since = t => { const s = (Date.now() - t) / 1000; return s < 90 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : day(t); };

  // A new key, shown once: RoundHouse keeps only its fingerprint.
  function showKey(k) {
    return new Promise(resolve => {
      const done = () => { wrap.remove(); resolve(); };
      const keyEl = h('div', { class: 'cmd net-key', title: 'Copy the key', onclick: () => copy(k.key) }, k.key);
      const wrap = h('div', {}, h('div', { class: 'backdrop', style: { zIndex: 30 }, onclick: done }),
        h('div', { class: 'dialog card wide', role: 'alertdialog', 'aria-label': `Key for ${k.name}` },
          h('h3', {}, `Key for ${k.name}`),
          h('p', {}, 'Copy it now and paste it into the app on the other device. RoundHouse keeps only a fingerprint of it, so it cannot show it again.'),
          keyEl,
          h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onclick: () => copy(k.key) }, icon(I.copy), 'Copy key'), h('button', { class: 'btn primary', onclick: done }, 'Done'))));
      document.body.append(wrap); wrap.querySelector('.dialog-actions .btn').focus();
    });
  }

  function section() {
    const box = h('div', { class: 'net' });
    const load = attempt(async () => { N.data = await api('network'); paint(); });
    const apply = async r => { N.data = r; paint(); if (r.newKey) await showKey(r.newKey); };

    function paint() {
      const D = N.data;
      if (!D) { put(box, h('div', { class: 'section-title' }, 'Other devices'), h('div', { class: 'card rows' }, h('div', {}, h('div', { class: 'grow' }, h('small', {}, 'Reading…'))))); return; }
      const on = D.enabled;
      const toggle = h('input', { type: 'checkbox', class: 'switch', checked: on, 'aria-label': 'Let other devices use my models', onchange: attempt(async e => {
        const want = e.target.checked; e.target.checked = !want;
        if (want) {
          const ok = await ask({ title: 'Let other devices use your models?', action: 'Turn on',
            text: 'Anyone on your network who has a key can use the models running here, and the memory and power they take. Only the model address is shared: your files, settings and this window stay on this computer.',
            detail: h('p', { class: 'net-small' }, 'Windows may ask whether Node.js can accept connections. Choose Allow for private networks, or other devices will not reach it.') });
          if (!ok) return;
          await apply(await api('network/enable', 'POST', {}));
        } else await apply(await api('network/disable', 'POST', {}));
      }) });

      const rows = [h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Let other devices use my models'),
        h('small', {}, on ? 'On. Other devices with a key can use the models running here, with the same answer settings (How it answers) as this computer.' : 'Phones, laptops and other computers on your network, or on Tailscale, can use the models running here. Each one needs a key. They get the same answer settings (How it answers) as this computer.')), toggle)];

      if (on) {
        if (D.state === 'failed') rows.push(h('div', { class: 'net-bad' }, h('div', { class: 'grow' }, h('div', {}, 'Other devices cannot connect right now'), h('small', {}, D.error || 'The address could not be opened.')),
          h('button', { class: 'btn', onclick: attempt(async () => apply(await api('network/settings', 'POST', {}))) }, 'Try again')));
        for (const a of D.addresses) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', { class: 'mono' }, a.url),
          h('small', {}, a.tailscale ? 'Tailscale. Works from your other Tailscale devices, wherever they are.' : a.label === 'This computer only' ? 'This computer only, for trying it out.' : `${a.label}. Works from devices on the same network.`)),
          h('button', { class: 'btn', onclick: () => copy(a.url) }, icon(I.copy), 'Copy')));
        if (D.state === 'on' && !D.addresses.length) rows.push(h('div', {}, h('div', { class: 'grow' }, h('small', {}, 'This computer is not connected to a network right now.'))));

        // where to listen, and on which port
        const bindSel = h('select', { class: 'field', 'aria-label': 'Where other devices can reach it' },
          h('option', { value: '0.0.0.0', selected: D.bind === '0.0.0.0' }, 'Every network this computer is on'),
          D.interfaces.map(i => h('option', { value: i.address, selected: D.bind === i.address }, `${i.tailscale ? 'Tailscale only' : `${i.name} only`} (${i.address})`)),
          h('option', { value: '127.0.0.1', selected: D.bind === '127.0.0.1' }, 'This computer only, for trying it out'));
        if (![...bindSel.options].some(o => o.selected)) bindSel.append(h('option', { value: D.bind, selected: true }, `${D.bind} (not available now)`));
        const portIn = h('input', { class: 'field mono net-port', value: String(D.port), inputMode: 'numeric', 'aria-label': 'Port' });
        const save = h('button', { class: 'btn', disabled: true, onclick: attempt(async () => { await apply(await api('network/settings', 'POST', { bind: bindSel.value, port: portIn.value.trim() })); toast('Saved'); }) }, 'Save');
        const dirty = () => { save.disabled = bindSel.value === D.bind && portIn.value.trim() === String(D.port); };
        bindSel.addEventListener('change', dirty); portIn.addEventListener('input', dirty);
        rows.push(h('div', { class: 'net-where' }, h('div', { class: 'grow' }, h('div', {}, 'Where to listen'), h('small', {}, 'Choose one network to share with only that one. The port is the number at the end of the address.')),
          bindSel, h('label', { class: 'net-portl' }, 'Port', portIn), save));
        const urlToggle = h('input', { type: 'checkbox', class: 'switch', checked: !!D.urlKeys, 'aria-label': 'Accept a key in the address',
          onchange: attempt(async e => { await apply(await api('network/settings', 'POST', { urlKeys: e.target.checked })); toast(e.target.checked ? 'Keys in the address are accepted' : 'Keys in the address are refused'); }) });
        rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Accept a key in the address'),
          h('small', {}, 'For apps that cannot send a key, such as most Ollama apps: the address becomes …/key/<key>. The key then ends up in that app\'s settings and history, so leave this off unless an app needs it.')), urlToggle));
      }

      const keys = D.keys.map(k => h('div', {}, h('div', { class: 'grow' }, h('div', {}, k.name),
        h('small', {}, [`Made ${day(k.createdAt)}`, k.lastUsedAt ? `last used ${since(k.lastUsedAt)}${k.lastFrom ? ` from ${k.lastFrom}` : ''}` : 'not used yet'].join(' · '))),
        h('button', { class: 'btn', title: 'Replace this key. The old one stops working at once.', onclick: attempt(async () => {
          if (await ask({ title: `Make a new key for ${k.name}?`, text: `The key ${k.name} uses now stops working at once. You will need to paste the new one into that device.`, action: 'Make a new key' })) await apply(await api(`network/keys/${k.id}/renew`, 'POST', {}));
        }) }, 'Make a new key'),
        h('button', { class: 'btn danger', onclick: attempt(async () => {
          if (await ask({ title: `Revoke the key for ${k.name}?`, text: 'It stops working at once. A device that uses it can no longer reach your models.', action: 'Revoke', danger: true })) { await apply(await api(`network/keys/${k.id}`, 'DELETE')); toast(`${k.name} revoked`); }
        }) }, 'Revoke')));
      const nameIn = h('input', { class: 'field', placeholder: 'Name, such as Phone or Laptop', maxLength: 40, 'aria-label': 'Name of the new key' });
      const add = h('button', { class: 'btn primary', type: 'submit' }, icon(I.plus), 'Add key');
      const addForm = h('form', { class: 'acct-form grow', onsubmit: attempt(async e => { e.preventDefault(); await apply(await api('network/keys', 'POST', { name: nameIn.value })); }) }, nameIn, add);

      put(box,
        h('div', { class: 'section-title' }, 'Other devices'),
        on ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'Anyone on your network with a key can use your models'),
          'Give a key only to devices you trust, and revoke it when a device is lost or given away. Windows may ask whether Node.js can accept connections: choose Allow for private networks.')) : null,
        h('div', { class: 'card rows' }, rows),
        on || D.keys.length ? [
          h('div', { class: 'section-title' }, 'Keys'),
          h('div', { class: 'card rows' },
            D.keys.length ? keys : h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'No keys'), h('small', {}, 'No device can connect until you add a key.'))),
            h('div', {}, addForm)),
          on ? h('div', { class: 'card rows net-how' }, h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'How to connect'),
            h('small', {}, 'In the app on the other device, choose OpenAI or "OpenAI-compatible" as the provider. Paste the address above as the base URL and a key as the API key. The model names are the ones on the Running page. Each device can have its own key, so you can revoke one without the others.')))) : null,
        ] : null);
    }
    paint(); load();
    return box;
  }
  // right after "Use your models from other apps", which this extends
  HOOKS.settings.unshift(() => section());
}
