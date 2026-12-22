// What is said about a model, in the panel, the status line and the answers to /roundhouse.
import type { RoundhouseMemory, RoundhouseModel, RoundhouseRunning, RoundhouseSummary, RoundhouseView } from '../types'
import { SAY } from './api'

const gb = (mb: number) => String(Math.round((mb / 1024) * 10) / 10)

export const speed = (tps: number) => `${Math.round(tps * 10) / 10} tokens/s`
export const size = (mb: number) => `${gb(mb)} GB`
export const memoryText = ({ usedMb, totalMb }: RoundhouseMemory) => `${gb(usedMb)} of ${gb(totalMb)} GB`

export const stateText = ({ state, engine, tps }: RoundhouseRunning) =>
  state === 'starting' ? `Loading with ${engine}`
  : state === 'ready' ? `Ready with ${engine}${tps === null ? '' : `, ${speed(tps)}`}`
  : state === 'failed' ? `Failed with ${engine}`
  : 'Stopped'

export const isOn = ({ state }: RoundhouseRunning) => state === 'starting' || state === 'ready'

/** What Start is offered for: what fits whole, has an engine and is not on already. A failed one has its own button, beside the reason. */
export const startable = ({ models, running }: RoundhouseSummary) => {
  const on = new Set(running.filter(one => one.state !== 'stopped').map(one => one.modelId))

  return models.filter(one => one.fit === 'fits' && one.engineId !== null && !one.running && !on.has(one.id))
}

/** The status line: a model that is running, else nothing. */
export const statusText = (view: RoundhouseView) => {
  const ready = view.kind === 'open' ? view.summary.running.filter(one => one.state === 'ready') : []
  const [first] = ready

  if (first === undefined) {
    return undefined
  }

  const own = first.tps === null ? first.model : `${first.model}, ${speed(first.tps)}`

  return ready.length === 1 ? own : `${own}, and ${ready.length - 1} more`
}

/** The panel in words, for where no panel can be drawn. */
export const asText = (view: RoundhouseView): string => {
  if (view.kind !== 'open') {
    return view.kind === 'trouble' ? view.why : view.kind === 'looking' ? 'Looking for RoundHouse.' : SAY[view.kind]
  }

  const { memory, running } = view.summary
  const free = startable(view.summary)

  return [
    ...(running.length === 0 ? ['No model is running.'] : running.map(one => `${one.model}: ${stateText(one)}${one.state === 'failed' && one.why ? `. ${one.why}` : ''}`)),
    ...(memory === null ? [] : [`${memory.isGraphics ? 'Graphics memory' : 'Memory'}: ${memoryText(memory)} used`]),
    ...(free.length === 0 ? [] : [`Fits in memory: ${free.slice(0, 8).map(one => one.name).join(', ')}${free.length > 8 ? `, and ${free.length - 8} more` : ''}`]),
  ].join('\n')
}

/** The one a person means by a name or a part of it: an exact name first, then a part that only one has. */
export const pick = <T extends RoundhouseModel | RoundhouseRunning>(all: readonly T[], typed: string, nameOf: (one: T) => readonly (string | null)[]) => {
  const wanted = typed.toLowerCase()
  const names = (one: T) => nameOf(one).flatMap(name => (name === null ? [] : [name.toLowerCase()]))
  const exact = all.filter(one => names(one).includes(wanted))

  return exact.length > 0 ? exact.slice(0, 1) : all.filter(one => names(one).some(name => name.includes(wanted)))
}
