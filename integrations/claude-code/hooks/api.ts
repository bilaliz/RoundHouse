// How the panel reaches RoundHouse: on this computer only, with the key read from RoundHouse's data folder each time.
// The key stays in the functions below. It is not kept, not drawn, not logged and not handed to a program.
import type { EngineInterface } from 'claude-code'

import type { RoundhouseModel, RoundhouseRunning, RoundhouseSummary, RoundhouseView } from '../types'

export class Problem extends Error {
  readonly view: RoundhouseView

  constructor(view: RoundhouseView, message: string) {
    super(message)
    this.view = view
  }
}

export const SAY = {
  missing: 'RoundHouse was not found on this computer.',
  closed: 'RoundHouse is not running. Open it with its icon, or with the button in /roundhouse.',
  other: 'Another program is using the address RoundHouse needs. Close that program, then open RoundHouse again.',
  old: 'This RoundHouse is too old for this panel. Open it and update it in Settings.',
} as const

const problem = (kind: keyof typeof SAY) => new Problem({ kind }, SAY[kind])

type Where = { data: string; root: string | null; port: number }

// The same rule as RoundHouse's own (lib/platform.js). The first folder that holds its key is the one.
async function folders($: EngineInterface): Promise<string[]> {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  const chosen = await $.env.get('ROUNDHOUSE_DATA')

  if (chosen) {
    return [home ? chosen.replace(/^~(?=[\\/]|$)/, () => home) : chosen]
  }

  const local = await $.env.get('LOCALAPPDATA')
  const share = (await $.env.get('XDG_DATA_HOME')) ?? (home && `${home}/.local/share`)

  return [
    local && `${local}/RoundHouse`,
    home && `${home}/Library/Application Support/RoundHouse`,
    share && `${share}/roundhouse`,
  ].filter((one): one is string => Boolean(one))
}

async function readKey($: EngineInterface, data: string) {
  return $.fs.read(`${data}/launch.key`).then(text => text.trim() || null, () => null)
}

async function locate($: EngineInterface): Promise<{ where: Where; key: string } | null> {
  for (const data of await folders($)) {
    const key = await readKey($, data)

    if (key === null) {
      continue
    }

    const note = await $.fs.read(`${data}/where.json`).then(
      text => JSON.parse(text) as { root?: unknown; port?: unknown },
      () => ({}) as { root?: unknown; port?: unknown },
    ).catch(() => ({}) as { root?: unknown; port?: unknown })
    const port = Number(await $.env.get('ROUNDHOUSE_PORT')) || Number(note.port) || 7777

    return { key, where: { data, port, root: typeof note.root === 'string' ? note.root : null } }
  }

  return null
}

/** Where RoundHouse is, without its key. */
export async function whereIs($: EngineInterface) {
  return (await locate($))?.where ?? null
}

const bytes = (text: string) => new TextEncoder().encode(text)
const sha256 = async (data: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', data))
const joined = (a: Uint8Array, b: Uint8Array) => {
  const out = new Uint8Array(a.length + b.length)
  out.set(a)
  out.set(b, a.length)

  return out
}

// HMAC with SHA-256, as RoundHouse signs its answer to a ping (this environment has only the plain digest).
export const sign = async (key: string, text: string) => {
  const raw = bytes(key)
  const block = new Uint8Array(64)
  block.set(raw.length > 64 ? await sha256(raw) : raw)
  const inner = await sha256(joined(block.map(b => b ^ 0x36), bytes(text)))
  const outer = await sha256(joined(block.map(b => b ^ 0x5c), inner))

  return [...outer].map(b => b.toString(16).padStart(2, '0')).join('')
}

type Call = { method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number }

/**
 * One request. The key is sent only after the program on the port has proved that it holds the same key, so another
 * program that took the port while RoundHouse was closed gets nothing.
 */
export async function call($: EngineInterface, path: string, { method = 'GET', body, timeoutMs = 10_000 }: Call = {}): Promise<unknown> {
  const found = await locate($)

  if (found === null) {
    throw problem('missing')
  }

  const base = `http://127.0.0.1:${found.where.port}`
  const nonce = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('')
  const ping = await $.http.fetch(`${base}/api/ping?nonce=${nonce}`, { timeoutMs: 3000, redirect: 'manual' }).catch(() => {
    throw problem('closed')
  })
  const { proof } = parse(ping.text) as { proof?: unknown }

  if (proof !== (await sign(found.key, `roundhouse-ping:${nonce}`))) {
    throw problem('other')
  }

  const answer = await $.http.fetch(`${base}${path}`, {
    method,
    redirect: 'manual',
    timeoutMs,
    headers: {
      ...(path.startsWith('/api/') ? { 'X-RoundHouse-Key': found.key } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }).catch(() => {
    throw trouble('RoundHouse did not answer in time. Look in its window for what it is doing.')
  })
  const json = parse(answer.text)

  if (answer.ok) {
    return json
  }

  const { error } = json as { error?: unknown }
  const why = typeof error === 'string' ? error : (error as { message?: unknown } | undefined)?.message

  if (answer.status === 404 && path === '/api/tools/summary') {
    throw problem('old')
  }

  throw trouble(typeof why === 'string' && why ? clean(why) : `RoundHouse answered with error ${answer.status}. Look in its window for the reason.`)
}

const trouble = (why: string) => new Problem({ kind: 'trouble', why }, why)

const parse = (text: string): object => {
  try {
    const value: unknown = JSON.parse(text)

    return typeof value === 'object' && value !== null ? value : {}
  } catch {
    return {}
  }
}

// ---- the summary, read with care: what is not known stays null ----

const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim()
const words = (value: unknown) => (typeof value === 'string' && clean(value) ? clean(value) : null)
const figure = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null)
const list = (value: unknown) => (Array.isArray(value) ? (value.filter(one => typeof one === 'object' && one !== null) as Record<string, unknown>[]) : [])
const oneOf = <T extends string>(value: unknown, known: readonly T[], otherwise: T): T => known.find(one => one === value) ?? otherwise

const memoryOf = (value: unknown, isGraphics: boolean) => {
  const { usedMb, totalMb } = (value ?? {}) as Record<string, unknown>
  const used = figure(usedMb)
  const total = figure(totalMb)

  // in steps of a tenth of a GB, which is what is shown: a smaller change is no reason to draw again
  return used === null || !total ? null : { usedMb: Math.round(used / 102.4) * 102.4, totalMb: total, isGraphics }
}

export const summaryOf = (value: unknown): RoundhouseSummary => {
  const all = (value ?? {}) as Record<string, unknown>
  const memory = (all.memory ?? {}) as Record<string, unknown>

  return {
    memory: memoryOf(memory.gpu, true) ?? memoryOf(memory.ram, false),
    running: list(all.running).map((one): RoundhouseRunning => ({
      id: String(one.id),
      model: words(one.model) ?? 'A model',
      modelId: words(one.modelId),
      engine: words(one.engine) ?? 'an engine',
      engineId: words(one.engineId),
      state: oneOf(one.state, ['starting', 'ready', 'failed', 'stopped'], 'stopped'),
      tps: figure(one.tps),
      name: words(one.name),
      why: words(one.why),
    })),
    models: list(all.models).map((one): RoundhouseModel => ({
      id: String(one.id),
      name: words(one.name) ?? String(one.id),
      engine: words(one.engine),
      engineId: words(one.engineId),
      kind: words(one.kind),
      sizeMb: figure(one.sizeMb),
      fit: oneOf(one.fit, ['fits', 'partly', 'no', 'unknown'], 'unknown'),
      lastTps: figure(one.lastTps),
      running: one.running === true,
    })),
  }
}

export async function look($: EngineInterface): Promise<RoundhouseView> {
  try {
    return { kind: 'open', summary: summaryOf(await call($, '/api/tools/summary')) }
  } catch (error) {
    return error instanceof Problem ? error.view : { kind: 'trouble', why: 'RoundHouse could not be reached. Try again in a moment.' }
  }
}

export async function start($: EngineInterface, model: string, engine: string | null) {
  return call($, '/api/tools/start', { method: 'POST', body: { model, ...(engine ? { engine } : {}), waitMs: 0 }, timeoutMs: 60_000 })
}

export async function stop($: EngineInterface, id: string) {
  return call($, '/api/tools/stop', { method: 'POST', body: { id }, timeoutMs: 60_000 })
}

/** One question to a running model. Its thinking, where the engine leaves it in the text, is taken out. */
export async function ask($: EngineInterface, model: string, question: string) {
  const reply = (await call($, '/v1/chat/completions', {
    method: 'POST',
    body: { model, stream: false, messages: [{ role: 'user', content: question }] },
    timeoutMs: 600_000,
  })) as { choices?: { message?: { content?: unknown } }[] }
  const text = reply.choices?.[0]?.message?.content

  return typeof text === 'string' ? text.replace(/^\s*<think>[\s\S]*?<\/think>/, '').trim() : ''
}

// Started through Windows' own shell, which hands no pipes on: RoundHouse would otherwise hold ours for as long as it runs.
export const DETACH =
  "Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File',('\"' + $env:ROUNDHOUSE_LAUNCHER + '\"')"

/** Opens RoundHouse's window, signed in, and starts RoundHouse first when it is closed: its own launcher does both. */
export async function open($: EngineInterface) {
  const where = await whereIs($)

  if (where === null) {
    throw problem('missing')
  }

  if (where.root === null) {
    throw trouble('Open RoundHouse with its icon this time. After that, this button can open it.')
  }

  const { sysname } = await $.session.machine()
  const ran = await (/^windows/i.test(sysname)
    ? $.process.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', DETACH], { env: { ROUNDHOUSE_LAUNCHER: `${where.root}\\launch.ps1` }, timeoutMs: 20_000 })
    : $.process.run(['bash', `${where.root}/${sysname === 'Darwin' ? 'RoundHouse.command' : 'roundhouse.sh'}`], { timeoutMs: 90_000 })
  ).catch(() => null)

  if (ran === null || ran.exitCode !== 0) {
    throw trouble('RoundHouse could not be opened from here. Open it with its icon.')
  }
}
