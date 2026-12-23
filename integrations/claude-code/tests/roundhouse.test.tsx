import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { sign } from '../hooks/api'

const KEY = 'a-key-for-this-test-alone'
const PANE = {
  plugin: 'roundhouse',
  component: 'Pane',
  requestId: 'roundhouse',
  props: { title: 'RoundHouse', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

const aurora = { id: 'i1', model: 'Aurora-8B', modelId: 'm1', engine: 'Engine A', engineId: 'engine-a', state: 'ready', sinceMs: 60000, tps: 64.62, context: 8192, name: 'aurora-8b', why: null }
const model = (id: string, name: string, more: object = {}) =>
  ({ id, name, engine: 'Engine A', engineId: 'engine-a', kind: 'chat', sizeMb: 5400, fit: 'fits', lastTps: null, running: false, ...more })
const summary = (running: object[], models: object[] = [model('m1', 'Aurora-8B', { running: running.length > 0 }), model('m2', 'Beacon-4B', { sizeMb: 2560, lastTps: 90 }), model('m3', 'Cinder-70B', { fit: 'no' })]) => ({
  app: { version: '0.1.0', url: 'http://127.0.0.1:7777' },
  memory: { gpu: { name: '24 GB graphics card', usedMb: 7100, totalMb: 24576, busy: 0 }, ram: { usedMb: 24000, totalMb: 65536 } },
  running,
  models,
})

/**
 * The signature of a ping is worked out on another thread, which the clock of the test does not see: on a busy computer
 * it would move on before the answer is checked. So at every step the same kind of work is queued behind the panel's own,
 * once for each digest that making and checking a signature takes, and waited for.
 */
const BEHIND = new Uint8Array(65536)
const DIGESTS = 8
const patient = (clock: ReturnType<typeof mock.clock>) => {
  const settle = async () => {
    await clock.settle()

    for (let i = 0; i < DIGESTS; i++) {
      await crypto.subtle.digest('SHA-256', BEHIND)
      await clock.settle()
    }
  }

  return {
    settle,
    advance: async (ms: number) => {
      for (let left = ms; left > 0; left -= 1000) {
        await clock.advance(Math.min(left, 1000))
        await settle()
      }
    },
  }
}

type Sent = { url: string; method: string; key: string | undefined; body: unknown }

/** Everything beneath the plugin: files, the network, panes and the session, each from memory. */
const world = (on: On, start: { summary?: object; isClosed?: boolean; isImpostor?: boolean; isMissing?: boolean; isOld?: boolean; refuse?: string; where?: object | null; noSurface?: boolean; sysname?: string; surfaces?: ('terminal' | 'desktop')[] } = {}) => {
  const now = { ...start, summary: start.summary ?? summary([]) }
  const sent: Sent[] = []
  const lines: (string | undefined)[] = []
  const toasts: (string | undefined)[] = []
  const ran: (readonly string[])[] = []
  let isOpen = false
  const clock = patient(mock.clock(on))
  mock.env(on, { ROUNDHOUSE_DATA: '/rh' })
  on('fs.read', (_, e) => {
    const path = e.path.replaceAll('\\', '/') // Windows puts its drive in front

    if (path.endsWith('/rh/launch.key') && !now.isMissing) {
      return { value: `${KEY}\n` }
    }

    if (path.endsWith('/rh/where.json') && !now.isMissing && now.where !== null) {
      return { value: JSON.stringify(now.where ?? { root: '/apps/roundhouse', node: '/usr/bin/node', version: '0.1.0', port: 7801 }) }
    }

    return { deny: 'no such file' }
  })
  on('http.fetch', async (_, e) => {
    const url = new URL(e.url)
    const method = e.init?.method ?? 'GET'
    const answer = (status: number, body: object) => ({ value: { status, ok: status < 300, headers: {}, text: JSON.stringify(body) } })
    sent.push({ url: `${url.host}${url.pathname}`, method, key: e.init?.headers?.['X-RoundHouse-Key'], body: typeof e.init?.body === 'string' ? JSON.parse(e.init.body) : undefined })

    if (now.isClosed) {
      return { deny: 'nothing answers there' }
    }

    if (url.pathname === '/api/ping') {
      return answer(200, { ok: true, proof: now.isImpostor ? 'no' : await sign(KEY, `roundhouse-ping:${url.searchParams.get('nonce')}`) })
    }

    if (now.isOld) {
      return answer(404, { error: 'Not found' })
    }

    if (method === 'POST' && now.refuse) {
      return answer(409, { error: now.refuse })
    }

    if (url.pathname === '/v1/chat/completions') {
      return answer(200, { choices: [{ message: { content: '<think>hm</think>\nBlue.' } }] })
    }

    return answer(200, url.pathname === '/api/tools/summary' ? now.summary : { ok: true })
  })
  on('command.register', () => ({ value: { command: 'roundhouse' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.machine', () => ({ value: { sysname: now.sysname ?? 'Linux', release: '1', machine: 'x86_64', packageManagers: [], runtimes: [] } }))
  on('session.surfaces', () => ({ value: now.surfaces ?? ['desktop'] }))
  on('ui.open', () => {
    isOpen = !now.noSurface

    return { value: now.noSurface ? { isPlaced: false, reason: 'no-surface' } : { isPlaced: true } }
  })
  on('ui.close', () => {
    isOpen = false

    return { value: undefined }
  })
  on('ui.panes', () => ({ value: isOpen ? [{ id: 'roundhouse', title: 'RoundHouse', isShown: true, isFocused: false, isPlaced: true }] : [] }))
  on('ui.status', (_, e) => {
    lines.push(e.text)

    return { value: undefined }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('process.run', (_, e) => {
    ran.push(e.argv)

    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  return { now, sent, lines, toasts, ran, clock, shut: () => { isOpen = false }, posts: () => sent.filter(one => one.method === 'POST'), looks: () => sent.filter(one => one.url.endsWith('/api/tools/summary')).length }
}

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
/** `/roundhouse <args>`, as the person types it. */
const typed = (args: string) =>
  ({ command: 'roundhouse', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } }) as const

test('running: the panel says what runs, how fast and how full the memory is, on every surface', async ($, on) => {
  const w = world(on, { summary: summary([aurora]) })
  await $.session.start(START)
  await w.clock.settle()

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: 'Aurora-8B' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Ready with Engine A, 64.6 tokens/s' })).toBeDefined()
    expect(JSON.stringify(await ui.drawn())).toMatch(/Graphics memory/)
    expect(JSON.stringify(await ui.drawn())).toMatch(/6\.9 of 24 GB/)
    expect(await ui.find({ key: 'stop-i1' })).toBeDefined()
    expect(await ui.find({ key: 'start-m2' })).toBeDefined()
    expect(await ui.find({ key: 'start-m1' })).toBeUndefined()
    expect(await ui.find({ key: 'start-m3' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^1 more may not fit/ })).toBeDefined()
    expect((await ui.find({ key: 'open' })) === undefined).toBe(surface === 'mobile')
    await ui.unmount()
  }
})

test('Start and Stop reach RoundHouse with the ids, and the panel follows', async ($, on) => {
  const w = world(on, { summary: summary([aurora]) })
  await $.session.start(START)
  await w.clock.settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    w.now.summary = summary([aurora])
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'start-m2' })
    expect(w.posts().at(-1)).toMatchObject({ url: '127.0.0.1:7801/api/tools/start', body: { model: 'm2', engine: 'engine-a', waitMs: 0 }, key: KEY })
    w.now.summary = summary([])
    await ui.press({ key: 'stop-i1' })
    expect(w.posts().at(-1)).toMatchObject({ url: '127.0.0.1:7801/api/tools/stop', body: { id: 'i1' }, key: KEY })
    expect(await ui.find({ type: 'Text', text: 'No model is running.' })).toBeDefined()
    await ui.unmount()
    w.now.summary = summary([aurora])
    await $.command.run(typed(''))
  }
})

test('nothing running: the panel says so and there is no status line', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ type: 'Text', text: 'No model is running.' })).toBeDefined()
  expect(await ui.find({ key: 'start-m1' })).toBeDefined()
  expect(w.lines.filter(one => one !== undefined)).toEqual([])
  await ui.unmount()
})

test('failed: the panel gives the reason and offers another try', async ($, on) => {
  const why = 'The graphics memory is full. Stop a model, or choose a smaller one.'
  const w = world(on, { summary: summary([{ ...aurora, state: 'failed', tps: null, why }], [model('m1', 'Aurora-8B')]) })
  await $.session.start(START)
  await w.clock.settle()

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: 'Failed with Engine A' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: why })).toBeDefined()
    expect(await ui.find({ key: 'stop-i1' })).toBeUndefined()
    await ui.press({ key: 'again-i1' })
    expect(w.posts().at(-1)?.body).toEqual({ model: 'm1', engine: 'engine-a', waitMs: 0 })
    await ui.unmount()
  }

  expect(w.lines.filter(one => one !== undefined)).toEqual([])
})

test('no Start for a model that no engine here can run', async ($, on) => {
  const w = world(on, { summary: summary([], [model('m1', 'Aurora-8B'), model('m4', 'Dune-7B', { engine: null, engineId: null })]) })
  await $.session.start(START)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'start-m1' })).toBeDefined()
  expect(await ui.find({ key: 'start-m4' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^1 more may not fit, or has no engine yet/ })).toBeDefined()
  await ui.unmount()
})

test('a refusal is shown in the words RoundHouse gave', async ($, on) => {
  const refuse = 'Engine A is not installed. Open Engines in RoundHouse to install it.'
  const w = world(on, { refuse })
  await $.session.start(START)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'start-m2' })

  expect(await ui.find({ type: 'Text', text: refuse })).toBeDefined()
  await ui.unmount()
})

test('closed: calm words and a button that opens it', async ($, on) => {
  const w = world(on, { isClosed: true })
  await $.session.start(START)
  await w.clock.settle()

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /RoundHouse is not running/ })).toBeDefined()
    expect((await ui.find({ key: 'open' })) === undefined).toBe(surface === 'mobile')
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'open' })
  expect(w.ran).toEqual([['bash', '/apps/roundhouse/roundhouse.sh']])
  expect(await ui.find({ type: 'Text', text: /RoundHouse is opening/ })).toBeDefined()
  expect(w.lines.filter(one => one !== undefined)).toEqual([])
  w.now.isClosed = false
  await w.clock.advance(20_000)
  expect(await ui.find({ type: 'Text', text: 'No model is running.' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /RoundHouse is opening/ })).toBeUndefined()
  await ui.unmount()
})

test('on Windows it is opened apart from Claude Code, the folder in no command line', async ($, on) => {
  const w = world(on, { isClosed: true, sysname: 'Windows_NT', where: { root: 'C:\\path\\it is & here', port: 7801 } })
  await $.session.start(START)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'open' })
  expect(w.ran).toHaveLength(1)
  expect(w.ran[0]?.slice(0, 4)).toEqual(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command'])
  expect(w.ran[0]?.join(' ').includes('it is & here')).toBe(false)
  await ui.unmount()
})

test('not installed, too old, and another program on the port each have their own words', async ($, on) => {
  const w = world(on, { isMissing: true })
  await $.session.start(START)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const said = async (text: RegExp) => {
    await w.clock.advance(20_000)
    expect(await ui.find({ type: 'Text', text })).toBeDefined()
  }

  await said(/was not found on this computer/)
  expect(await ui.find({ type: 'Link' })).toBeDefined()
  Object.assign(w.now, { isMissing: false, isOld: true })
  await said(/too old for this panel/)
  Object.assign(w.now, { isOld: false, isImpostor: true })
  const before = w.sent.length
  await said(/Another program is using the address/)
  // that program was asked who it is, and was sent no key
  expect(w.sent.slice(before).map(one => [one.url, one.key])).toEqual([['127.0.0.1:7801/api/ping', undefined]])
  await ui.unmount()
})

test('the status line names the model that runs, and goes when it stops', async ($, on) => {
  const w = world(on, { summary: summary([aurora]) })
  await $.session.start(START)
  await w.clock.settle()
  expect(w.lines).toEqual(['Aurora-8B, 64.6 tokens/s'])
  w.now.summary = summary([aurora, { ...aurora, id: 'i2', model: 'Beacon-4B', tps: null }])
  await w.clock.advance(20_000)
  expect(w.lines.at(-1)).toBe('Aurora-8B, 64.6 tokens/s, and 1 more')
  w.now.summary = summary([])
  await w.clock.advance(20_000)
  expect(w.lines).toHaveLength(3)
  expect(w.lines.at(-1)).toBeUndefined()
})

test('a terminal gets its line under the prompt, beside what the person has there', async ($, on) => {
  const w = world(on, { summary: summary([aurora]), surfaces: ['terminal'] })
  on('ui.render', { component: 'StatusLine' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>the line of the person</Text>
  })
  await $.session.start(START)
  await w.clock.settle()
  const ui = await $.ui.mount({ plugin: 'roundhouse', component: 'StatusLine', surface: 'terminal', props: { text: 'the line of the person', maxRows: 3, isManaged: false, isWorking: false, columns: 100 } })
  expect(await ui.find({ type: 'Text', text: 'Local model: Aurora-8B, 64.6 tokens/s' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'the line of the person' })).toBeDefined()
  w.now.summary = summary([])
  await w.clock.advance(20_000)
  expect(await ui.find({ type: 'Text', text: /Local model/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'the line of the person' })).toBeDefined()
  expect(w.lines).toEqual([])
  await ui.unmount()
})

test('the panel refreshes every three seconds while it is open, and stops when it is closed', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await w.clock.settle()
  await $.command.run(typed(''))
  const opened = w.looks()
  await w.clock.advance(9000)
  expect(w.looks() - opened).toBe(3)
  w.shut()
  const closed = w.looks()
  await w.clock.advance(9000)
  expect(w.looks()).toBe(closed)
})

test('a model that fails while the panel is closed says so once', async ($, on) => {
  const w = world(on, { summary: summary([{ ...aurora, state: 'starting', tps: null }]) })
  await $.session.start(START)
  await w.clock.settle()
  expect(w.lines.filter(one => one !== undefined)).toEqual([])
  w.now.summary = summary([{ ...aurora, state: 'failed', tps: null, why: 'Its file is not whole.' }])
  await w.clock.advance(40_000)
  expect(w.toasts).toEqual(['Aurora-8B did not start. Its file is not whole.'])
})

test('a run nobody watches starts no refresh', async ($, on) => {
  const w = world(on, { noSurface: true, summary: summary([aurora]) })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await w.clock.advance(60_000)
  expect(w.sent).toEqual([])
  const said = await $.command.run(typed(''))
  expect(said.text).toMatch(/Aurora-8B: Ready with Engine A, 64\.6 tokens\/s/)
  expect(said.text).toMatch(/Fits in memory: Beacon-4B/)
})

test('/roundhouse start, stop and ask', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await w.clock.settle()
  const run = async (args: string) => (await $.command.run(typed(args))).text ?? ''

  expect(await run('start beacon')).toMatch(/^Starting Beacon-4B/)
  expect(w.posts().at(-1)?.body).toEqual({ model: 'm2', engine: 'engine-a', waitMs: 0 })
  expect(await run('start nothing-like-it')).toMatch(/no model named "nothing-like-it"/)
  expect(await run('start b')).toMatch(/More than one model matches/)
  expect(await run('ask what colour is the sky?')).toMatch(/No local model that answers/)
  expect(await run('stop')).toBe('No model is running.')
  w.now.summary = summary([aurora])
  expect(await run('ask what colour is the sky?')).toBe('Aurora-8B:\n\nBlue.')
  expect(w.posts().at(-1)).toMatchObject({ url: '127.0.0.1:7801/v1/chat/completions', key: undefined, body: { model: 'aurora-8b', messages: [{ role: 'user', content: 'what colour is the sky?' }] } })
  expect(await run('stop')).toBe('Stopped Aurora-8B.')
  w.now.summary = summary([aurora, { ...aurora, id: 'i2', model: 'Beacon-4B' }])
  expect(await run('stop')).toMatch(/Say which one: Aurora-8B, Beacon-4B/)
  expect(await run('stop beacon')).toBe('Stopped Beacon-4B.')
  expect(w.posts().at(-1)?.body).toEqual({ id: 'i2' })
  expect(await run('stop all')).toBe('Stopped Aurora-8B, Beacon-4B.')
  expect(await run('dance')).toMatch(/\/roundhouse opens the panel/)
  w.now.isClosed = true
  expect(await run('start beacon')).toMatch(/RoundHouse is not running/)
  expect(await run('ask hello')).toMatch(/RoundHouse is not running/)
})

test('the key is never drawn, said or handed to a program', async ($, on) => {
  const w = world(on, { summary: summary([aurora]) })
  await $.session.start(START)
  await w.clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'open' })
  const said = await Promise.all(['', 'start beacon', 'stop', 'ask hello'].map(args => $.command.run(typed(args))))
  const everything = JSON.stringify([await ui.drawn(), said, w.lines, w.toasts, w.ran, w.sent.map(one => [one.url, one.body])])

  expect(everything.includes(KEY)).toBe(false)
  await ui.unmount()
})

test('the answer to a ping is checked as RoundHouse signs it', async () => {
  // a published example of HMAC with SHA-256
  expect(await sign('key', 'The quick brown fox jumps over the lazy dog')).toBe('f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8')
})
