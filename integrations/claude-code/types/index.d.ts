// What the panel keeps while a session lasts. The key to RoundHouse is never part of it.

export type RoundhouseRunning = {
  id: string
  model: string
  modelId: string | null
  engine: string
  engineId: string | null
  state: 'starting' | 'ready' | 'failed' | 'stopped'
  tps: number | null
  name: string | null
  why: string | null
}

export type RoundhouseModel = {
  id: string
  name: string
  engine: string | null
  engineId: string | null
  kind: string | null
  sizeMb: number | null
  fit: 'fits' | 'partly' | 'no' | 'unknown'
  lastTps: number | null
  running: boolean
}

export type RoundhouseMemory = { usedMb: number; totalMb: number; isGraphics: boolean }

export type RoundhouseSummary = {
  memory: RoundhouseMemory | null
  running: RoundhouseRunning[]
  models: RoundhouseModel[]
}

/** `missing`: not on this computer. `closed`: here, not running. `other`: another program has its port. `old`: no tools API yet. */
export type RoundhouseView =
  | { kind: 'looking' | 'missing' | 'closed' | 'other' | 'old' }
  | { kind: 'trouble'; why: string }
  | { kind: 'open'; summary: RoundhouseSummary }

/** What was pressed last: the thing under way, or the sentence that says why it did not work. */
export type RoundhouseNote = { text: string; isProblem: boolean } | null

declare module 'claude-code' {
  interface PluginState {
    roundhouse: { view: Shaped<RoundhouseView>; note: Shaped<RoundhouseNote>; isLong: boolean }
  }
}
