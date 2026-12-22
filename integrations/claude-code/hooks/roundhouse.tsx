// RoundHouse beside the chat: a panel, a line under the prompt while a local model runs, and /roundhouse.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { RoundhouseModel, RoundhouseNote, RoundhouseRunning, RoundhouseView } from '../types'
import { ask, look, open, Problem, SAY, start, stop } from './api'
import { asText, isOn, memoryText, pick, size, speed, startable, stateText, statusText } from './words'

const PANE = 'roundhouse'
const PANE_EVERY = 3000 // while the panel is on screen
const LINE_EVERY = 20_000 // for the line under the prompt alone
const SHORT_LIST = 6

const view = atom({ plugin: 'roundhouse', key: 'view' } as const, { kind: 'looking' } as RoundhouseView, { shape: 'view-1' })
const note = atom({ plugin: 'roundhouse', key: 'note' } as const, null as RoundhouseNote, { shape: 'note-1' })
const isLong = atom({ plugin: 'roundhouse', key: 'isLong' } as const, false)

const HELP = [
  '/roundhouse opens the panel.',
  '/roundhouse start <model> starts a model.',
  '/roundhouse stop [model] stops one. "all" stops every model.',
  '/roundhouse ask <question> asks the model that is running.',
].join('\n')

const reasonOf = (error: unknown) => (error instanceof Problem ? error.message : 'That did not work. Try again, or do it in RoundHouse.')

let paneTimer: Timer | null = null
let lineTimer: Timer | null = null
let looking: Promise<RoundhouseView> | null = null
let shown: { view: string; line: string | undefined } | null = null

async function lookOnce($: EngineInterface) {
  const before = await read($, view)
  const now = await look($)
  const text = JSON.stringify(now)
  const line = statusText(now)

  // the same answer again draws nothing again
  if (shown?.view !== text) {
    await update($, view, () => now)
  }

  if (before.kind !== 'open' && before.kind !== now.kind) {
    await update($, note, () => null)
  }

  // the terminal draws its own line below (StatusLine): there, a pinned status looks like a warning
  if ((shown === null || shown.line !== line) && (await $.session.surfaces()).some(one => one !== 'terminal')) {
    $.ui.status(line)
  }

  shown = { view: text, line }

  if (paneTimer === null && before.kind === 'open' && now.kind === 'open') {
    const loading = new Set(before.summary.running.filter(one => one.state === 'starting').map(one => one.id))
    const failed = now.summary.running.find(one => one.state === 'failed' && loading.has(one.id))

    if (failed) {
      $.ui.toast(`${failed.model} did not start. ${failed.why ?? 'Type /roundhouse to see more.'}`)
    }
  }

  return now
}

function refresh($: EngineInterface) {
  looking ??= lookOnce($).finally(() => {
    looking = null
  })

  return looking
}

// after something was done: an answer asked for before it would still show the old state
async function refreshAfter($: EngineInterface) {
  await looking?.catch(() => null)

  return refresh($)
}

function watchPane($: EngineInterface) {
  paneTimer ??= $.clock.every(PANE_EVERY, async () => {
    const own = (await $.ui.panes()).find(one => one.id === PANE)

    if (own === undefined) {
      paneTimer?.cancel()
      paneTimer = null
    } else if (own.isShown) {
      await refresh($)
    }
  })
}

function watchLine($: EngineInterface) {
  if (lineTimer === null) {
    lineTimer = $.clock.every(LINE_EVERY, async () => {
      // the panel's own timer does it while the panel is there
      if (paneTimer === null) {
        await refresh($)
      }
    })
    void refresh($)
  }
}

async function act($: EngineInterface, doing: string, work: () => Promise<unknown>) {
  await update($, note, () => ({ text: doing, isProblem: false }))

  try {
    await work()
    await refreshAfter($)
    await update($, note, () => null)

    return null
  } catch (error) {
    const text = reasonOf(error)
    await update($, note, () => ({ text, isProblem: true }))
    await refreshAfter($)

    return text
  }
}

// The window takes a few seconds, longer when RoundHouse has to start first. The panel's own timer sees it come up.
async function openWindow($: EngineInterface) {
  await update($, note, () => ({ text: 'RoundHouse is opening. This takes a few seconds.', isProblem: false }))

  try {
    await open($)
    const now = await refreshAfter($)

    if (now.kind === 'open') {
      await update($, note, () => null)
    }
  } catch (error) {
    await update($, note, () => ({ text: reasonOf(error), isProblem: true }))
  }
}

async function showPane($: EngineInterface) {
  const placed = await $.ui.open({ id: PANE, title: 'RoundHouse' })

  if (placed.isPlaced) {
    watchPane($)
    watchLine($)
  }

  return placed.isPlaced
}

// ---- /roundhouse ----

async function startNamed($: EngineInterface, typed: string) {
  if (!typed) {
    return 'Say which model: /roundhouse start <model>. Type /roundhouse to see what fits.'
  }

  const now = await refresh($)

  if (now.kind !== 'open') {
    return asText(now)
  }

  const found = pick(now.summary.models, typed, one => [one.name, one.id])
  const [model] = found

  if (model === undefined) {
    return `There is no model named "${typed}" on this computer. Type /roundhouse to see what there is.`
  }

  if (found.length > 1) {
    return `More than one model matches "${typed}": ${found.slice(0, 6).map(one => one.name).join(', ')}. Type more of the name.`
  }

  if (model.running) {
    return `${model.name} is already running.`
  }

  const why = await act($, `Starting ${model.name}`, () => start($, model.id, model.engineId))

  if (why !== null) {
    return `${model.name} did not start. ${why}`
  }

  return (await showPane($))
    ? `Starting ${model.name}. The panel shows when it is ready.`
    : `Starting ${model.name}. /roundhouse says when it is ready.`
}

async function stopNamed($: EngineInterface, typed: string) {
  const now = await refresh($)

  if (now.kind !== 'open') {
    return asText(now)
  }

  const active = now.summary.running.filter(isOn)
  const isAll = typed.toLowerCase() === 'all'
  const found = isAll || !typed ? active : pick(active, typed, one => [one.model, one.name, one.id])

  if (active.length === 0) {
    return 'No model is running.'
  }

  if (found.length === 0) {
    return `"${typed}" is not running. Running now: ${active.map(one => one.model).join(', ')}.`
  }

  if (found.length > 1 && !isAll) {
    return `Say which one: ${found.map(one => one.model).join(', ')}. Or /roundhouse stop all.`
  }

  const names = found.map(one => one.model).join(', ')
  const why = await act($, `Stopping ${names}`, async () => {
    for (const one of found) {
      await stop($, one.id)
    }
  })

  return why === null ? `Stopped ${names}.` : `Could not stop ${names}. ${why}`
}

async function askRunning($: EngineInterface, question: string) {
  if (!question) {
    return 'Write the question after it: /roundhouse ask <question>.'
  }

  const now = await refresh($)

  if (now.kind !== 'open') {
    return asText(now)
  }

  const kinds = new Map(now.summary.models.map(one => [one.id, one.kind]))
  const kindOf = (one: RoundhouseRunning) => (one.modelId === null ? null : kinds.get(one.modelId) ?? null)
  const model = now.summary.running.find(one => one.state === 'ready' && ['chat', null].includes(kindOf(one)))

  if (model === undefined) {
    return 'No local model that answers questions is running. Start one with /roundhouse start <model>.'
  }

  try {
    const answer = await ask($, model.name ?? model.model, question)

    return answer ? `${model.model}:\n\n${answer}` : `${model.model} gave an empty answer. Ask again, or in other words.`
  } catch (error) {
    return `${model.model} did not answer. ${reasonOf(error)}`
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'roundhouse',
      description: 'Models on this computer: see them, start, stop or ask one',
      argumentHint: '[start <model> | stop [model] | ask <question>]',
      immediate: true,
    })

    // not in a run that nobody watches (claude -p)
    if (e.isInteractive || e.surface !== null) {
      watchLine($)

      // the panel stayed open through a reload of this plugin
      if ((await $.ui.panes()).some(one => one.id === PANE)) {
        watchPane($)
      }
    }

    return next(e)
  })

  on('session.attach', ($, e, next) => {
    watchLine($)

    return next(e)
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    const closed = await next(e)
    paneTimer?.cancel()
    paneTimer = null

    return closed
  })

  on('command.run', { command: 'roundhouse' }, async ($, e) => {
    const [, word = '', rest = ''] = /^\s*(\S*)\s*([\s\S]*?)\s*$/.exec(e.args) ?? []
    // for the person alone: what a local model said is not passed on to Claude
    const say = (text: string) => ({ text, isTextDisplayOnly: true as const })

    switch (word.toLowerCase()) {
      case '': {
        const isPlaced = await showPane($)
        const now = await refresh($)

        if (isPlaced) {
          return say('RoundHouse is open in the panel.')
        }

        await $.ui.close({ id: PANE })

        return say(asText(now))
      }
      case 'start':
        return say(await startNamed($, rest))
      case 'stop':
        return say(await stopNamed($, rest))
      case 'ask':
        return say(await askRunning($, rest))
      default:
        return say(HELP)
    }
  })

  // ---- the line under the prompt, in a terminal ----

  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const line = statusText(await read($, view))
    const own = await next(e)

    if (line === undefined) {
      return own
    }

    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {own}
        <Text dimColor wrap="truncate">Local model: {line}</Text>
      </Box>
    )
  })

  // ---- the panel ----

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Link, Progress, Text } = $.ui.resolve(e)
    const now = await read($, view)
    const said = await read($, note)
    const isAll = await read($, isLong)

    const openButton = (isMain: boolean) =>
      e.surface === 'mobile' ? (
        <Text dimColor>Open RoundHouse on the computer it runs on.</Text>
      ) : (
        <Box>
          <Button
            key="open"
            label="Open RoundHouse"
            variant={isMain ? 'primary' : 'secondary'}
            onPress={() => openWindow($)}
          />
        </Box>
      )

    const saying = said !== null && <Text color={said.isProblem ? 'error' : undefined} dimColor={!said.isProblem}>{said.text}</Text>

    if (now.kind !== 'open') {
      return (
        <Box flexDirection="column" gap={1}>
          {now.kind === 'looking' && <Text dimColor>Looking for RoundHouse.</Text>}
          {now.kind === 'missing' && <Text>{SAY.missing} It runs AI models here, on your own hardware.</Text>}
          {now.kind === 'missing' && <Link href="https://github.com/bilaliz/RoundHouse" label="Get RoundHouse" />}
          {now.kind === 'closed' && <Text>RoundHouse is not running. This panel fills in once it is open.</Text>}
          {(now.kind === 'other' || now.kind === 'old') && <Text>{SAY[now.kind]}</Text>}
          {now.kind === 'trouble' && <Text>{now.why}</Text>}
          {saying}
          {(now.kind === 'closed' || now.kind === 'old' || now.kind === 'trouble') && openButton(true)}
        </Box>
      )
    }

    const { memory, running, models } = now.summary
    const present = running.filter(one => one.state !== 'stopped')
    const level = memory !== null && (
      <Progress
        label={memory.isGraphics ? 'Graphics memory' : 'Memory'}
        value={memory.usedMb}
        max={memory.totalMb}
        valueText={memoryText(memory)}
      />
    )

    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column">
          {present.length === 0 && <Text dimColor>No model is running.</Text>}
          {present.map(one => (
            <Text wrap="truncate">{one.model}: {stateText(one)}</Text>
          ))}
          {level}
        </Box>
      )
    }

    const free = startable(now.summary)
    const listed = isAll ? free : free.slice(0, SHORT_LIST)
    const others = models.filter(one => !one.running && (one.fit !== 'fits' || one.engineId === null)).length

    const runningRow = (one: RoundhouseRunning) => (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Box flexDirection="column" flexShrink={1}>
            <Text wrap="truncate">{one.model}</Text>
            <Text color={one.state === 'failed' ? 'error' : undefined} dimColor={one.state !== 'failed'} tabular>{stateText(one)}</Text>
          </Box>
          <Box flexShrink={0}>
            {isOn(one) ? (
              <Button key={`stop-${one.id}`} label="Stop" onPress={() => act($, `Stopping ${one.model}`, () => stop($, one.id))} />
            ) : (
              <Button
                key={`again-${one.id}`}
                label="Try again"
                onPress={() => act($, `Starting ${one.model}`, () => start($, one.modelId ?? one.model, one.engineId))}
              />
            )}
          </Box>
        </Box>
        {one.state === 'failed' && <Text>{one.why ?? 'RoundHouse has no reason for it. Its log is under Running in RoundHouse.'}</Text>}
      </Box>
    )

    const modelRow = (one: RoundhouseModel) => (
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Box flexDirection="column" flexShrink={1}>
          <Text wrap="truncate">{one.name}</Text>
          {(one.sizeMb !== null || one.lastTps !== null) && (
            <Text dimColor tabular>
              {[one.sizeMb === null ? null : size(one.sizeMb), one.lastTps === null ? null : `${speed(one.lastTps)} last time`].filter(Boolean).join(', ')}
            </Text>
          )}
        </Box>
        <Box flexShrink={0}>
          <Button key={`start-${one.id}`} label="Start" onPress={() => act($, `Starting ${one.name}`, () => start($, one.id, one.engineId))} />
        </Box>
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1}>
        {level}
        <Box flexDirection="column">
          <Text weight="semibold">Running</Text>
          {present.length === 0 && <Text dimColor>No model is running.</Text>}
          {present.map(runningRow)}
        </Box>
        {saying}
        <Box flexDirection="column">
          <Text weight="semibold">Fits in memory</Text>
          {free.length === 0 && (
            <Text dimColor>{models.length === 0 ? 'No models yet. Add one in RoundHouse.' : 'No other model here fits and has an engine.'}</Text>
          )}
          {listed.map(modelRow)}
          {free.length > SHORT_LIST && (
            <Box>
              <Button
                key="more"
                plain
                dimColor
                label={isAll ? 'Show fewer' : `Show ${free.length - SHORT_LIST} more`}
                onPress={() => update($, isLong, was => !was)}
              />
            </Box>
          )}
          {others > 0 && <Text dimColor>{`${others} more may not fit, or ${others === 1 ? 'has' : 'have'} no engine yet. See ${others === 1 ? 'it' : 'them'} in RoundHouse.`}</Text>}
        </Box>
        {openButton(false)}
      </Box>
    )
  })
}
