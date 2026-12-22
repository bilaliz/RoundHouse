// The RoundHouse tab of the web dashboard: what runs and what can start, with Hermes' own parts. Plain JavaScript, no build.
(function () {
  'use strict'
  const SDK = window.__HERMES_PLUGIN_SDK__
  if (!SDK || !window.__HERMES_PLUGINS__) return
  const { React, hooks, fetchJSON, components } = SDK
  const { Button, Card, CardContent, CardHeader, CardTitle } = components
  const h = React.createElement
  const API = '/api/plugins/roundhouse/'
  const STATE = { starting: 'Starting', ready: 'Ready', failed: 'Failed', stopped: 'Stopped' }
  const gb = mb => (typeof mb === 'number' ? `${(mb / 1024).toFixed(1)} GB` : 'Not known')

  function Row({ name, note, button }) {
    return h('div', { className: 'flex items-center justify-between gap-4 py-2' },
      h('div', { className: 'min-w-0' }, h('div', { className: 'truncate text-sm' }, name), h('div', { className: 'text-xs text-muted-foreground' }, note)), button)
  }

  function RoundHouse() {
    const [seen, setSeen] = hooks.useState(null)
    const [busy, setBusy] = hooks.useState('')
    const [said, setSaid] = hooks.useState('')
    const load = hooks.useCallback(() => fetchJSON(API + 'summary').then(setSeen, () => setSeen({ ok: false, error: 'Hermes did not answer. Reload this page.' })), [])
    hooks.useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t) }, [load])
    const act = (what, id, body) => {
      setBusy(id); setSaid('')
      return fetchJSON(API + what, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        .then(r => { if (!r.ok) setSaid(r.error) }, () => setSaid('Hermes did not answer. Try again.')).then(load).then(() => setBusy(''))
    }
    if (!seen) return h('p', { className: 'text-sm text-muted-foreground' }, 'Asking RoundHouse…')
    if (!seen.ok) return h(Card, null, h(CardHeader, null, h(CardTitle, null, seen.off ? 'RoundHouse is not running' : 'RoundHouse cannot be shown')), h(CardContent, null, h('p', { className: 'text-sm' }, seen.error)))
    const on = r => r.state === 'starting' || r.state === 'ready'
    const can = seen.models.filter(m => m.engineId && m.fit !== 'no' && !m.running)
    return h('div', { className: 'flex flex-col gap-4' },
      said ? h('p', { role: 'alert', className: 'text-sm text-destructive' }, said) : null,
      h(Card, null, h(CardHeader, null, h(CardTitle, null, 'Running')), h(CardContent, null,
        seen.running.length ? seen.running.map(r => h(Row, { key: r.id, name: r.model,
          note: `${STATE[r.state] || r.state} on ${r.engine}${r.tps ? `, ${r.tps} tokens per second` : ''}${r.why ? `. ${r.why}` : ''}`,
          button: on(r) ? h(Button, { disabled: busy === r.id, onClick: () => act('stop', r.id, { id: r.id }) }, 'Stop') : null })) : h('p', { className: 'text-sm text-muted-foreground' }, 'No model is running. Start one below.'))),
      h(Card, null, h(CardHeader, null, h(CardTitle, null, 'Models that fit')), h(CardContent, null,
        can.length ? can.map(m => h(Row, { key: m.id, name: m.name, note: `${gb(m.sizeMb)} on ${m.engine}`,
          button: h(Button, { disabled: busy === m.id, onClick: () => act('start', m.id, { model: m.id }) }, 'Start') })) : h('p', { className: 'text-sm text-muted-foreground' }, 'Every model that fits is running, or none is here yet. Open Models in RoundHouse to get one.'))),
      seen.app.url ? h('a', { href: seen.app.url, target: '_blank', rel: 'noreferrer', className: 'text-sm underline' }, 'Open RoundHouse') : null)
  }
  window.__HERMES_PLUGINS__.register('roundhouse', RoundHouse)
})()
