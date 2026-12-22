// RoundHouse in the Hermes desktop app: a page, a status bar item and two palette entries. Hermes loads this file as it is.
// Everything shown comes from the plugin's own backend (dashboard/plugin_api.py); RoundHouse's key never gets here.
import {
  Button, cn, ConfirmDialog, EmptyState, ErrorState, host, PALETTE_AREA, ROUTES_AREA, ScrollArea, SearchField,
  SIDEBAR_NAV_AREA, Skeleton, StatusDot, STATUSBAR_AREAS, Tip, useMutation, useQuery, useQueryClient, useValue
} from '@hermes/plugin-sdk'
import { useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const PATH = '/roundhouse'
const KEY = ['roundhouse', 'summary']
const HOME = 'http://127.0.0.1:7777'
const MIN_CONTEXT = 64000 // the least Hermes accepts for a chat
const STATE = {
  starting: { word: 'Starting', tone: 'warn' },
  ready: { word: 'Ready', tone: 'good' },
  failed: { word: 'Failed', tone: 'bad' },
  stopped: { word: 'Stopped', tone: 'muted' }
}
const FIT = { fits: 'Fits', partly: 'Fits in part', unknown: 'Not known' }
const QUIET = 'text-(--ui-text-tertiary)'
const CELL = 'py-2 pr-4 align-top'
const NUMBER = 'text-right tabular-nums whitespace-nowrap'

const live = run => run.state === 'starting' || run.state === 'ready'
const gb = mb => (typeof mb === 'number' ? `${(mb / 1024).toFixed(1)} GB` : 'Not known')
const speed = tps => (typeof tps === 'number' ? `${tps.toFixed(1)} tok/s` : '')

function useSummary(ctx) {
  return useQuery({
    queryKey: KEY,
    queryFn: () => ctx.rest('/summary', { timeoutMs: 15000 }),
    refetchInterval: query => (query.state.data?.running?.some(run => run.state === 'starting') ? 3000 : 6000),
    retry: false
  })
}

// One request that changes something. The backend answers { ok, error }: the error is a sentence for the person.
function useAct(ctx, path) {
  const cache = useQueryClient()

  return useMutation({
    mutationFn: async body => {
      const answer = await ctx.rest(path, { method: 'POST', body, timeoutMs: 70000 })

      if (!answer.ok) {
        throw new Error(answer.error)
      }

      return answer
    },
    onError: error => host.notify({ kind: 'error', message: error.message }),
    onSettled: () => cache.invalidateQueries({ queryKey: KEY })
  })
}

function Level({ label, level }) {
  if (!level || !level.totalMb) {
    return null
  }

  const known = typeof level.usedMb === 'number'
  const share = known ? Math.min(100, Math.round((level.usedMb / level.totalMb) * 100)) : 0

  return jsxs('div', {
    className: 'min-w-0 flex-1',
    children: [
      jsxs('div', {
        className: 'flex justify-between gap-3 text-xs',
        children: [
          jsx('span', { children: label }),
          jsx('span', {
            className: cn('tabular-nums', QUIET),
            children: known ? `${gb(level.usedMb)} of ${gb(level.totalMb)}` : gb(level.totalMb)
          })
        ]
      }),
      jsx('div', {
        role: 'meter',
        'aria-label': label,
        'aria-valuemin': 0,
        'aria-valuemax': 100,
        ...(known ? { 'aria-valuenow': share } : { 'aria-valuetext': 'Not known' }),
        className: 'mt-1.5 h-1.5 overflow-hidden rounded-full bg-(--ui-bg-quaternary)',
        children: jsx('div', { className: 'h-full rounded-full bg-primary', style: { width: `${share}%` } })
      })
    ]
  })
}

function Section({ title, side, children }) {
  return jsxs('section', {
    className: 'mt-8',
    children: [
      jsxs('div', {
        className: 'mb-1 flex min-h-8 items-center justify-between gap-4',
        children: [jsx('h2', { className: 'text-sm font-medium', children: title }), side]
      }),
      children
    ]
  })
}

function Table({ heads, children }) {
  return jsxs('table', {
    className: 'w-full border-collapse text-sm',
    children: [
      jsx('thead', {
        children: jsx('tr', {
          className: 'border-b border-(--ui-stroke-secondary) text-left text-xs',
          children: heads.map(({ name, number, hidden }) =>
            jsx('th', {
              scope: 'col',
              className: cn('py-1.5 pr-4 font-normal', QUIET, number && 'text-right'),
              children: hidden ? jsx('span', { className: 'sr-only', children: name }) : name
            }, name)
          )
        })
      }),
      jsx('tbody', { children })
    ]
  })
}

// Why a running model cannot answer this chat, or '' when it can.
function whyNotChat(run, listed, provider) {
  const { kind, maxContext } = listed.get(run.modelId) ?? {}
  const least = MIN_CONTEXT.toLocaleString('en')

  if (kind && kind !== 'chat') {
    return 'This model does not chat.'
  }

  if (!provider) {
    return 'To chat with it here, also install the plugin roundhouse-provider.'
  }

  if (typeof run.context === 'number' && run.context < MIN_CONTEXT) {
    if (typeof maxContext === 'number' && maxContext < MIN_CONTEXT) {
      return `Hermes needs a context of ${least} tokens for a chat. This model can take ${maxContext.toLocaleString('en')} at most.`
    }

    return `Its context is ${run.context.toLocaleString('en')} tokens, and Hermes needs ${least} or more for a chat. In RoundHouse, open Start settings for it, raise Context length, then stop it and start it again.`
  }

  return ''
}

function RunRow({ ctx, run, listed, provider, session, onUse, using }) {
  const stop = useAct(ctx, '/stop')
  const state = STATE[run.state] ?? STATE.stopped
  const no = run.state === 'ready' ? whyNotChat(run, listed, provider) : ''
  const note = run.state === 'failed' ? run.why || 'RoundHouse could not tell why. Its log is in RoundHouse, under Running.' : no

  return jsxs('tr', {
    className: 'border-b border-(--ui-stroke-secondary)',
    children: [
      jsxs('td', {
        className: CELL,
        children: [
          jsx('div', { children: run.model }),
          note && jsx('div', { className: cn('mt-0.5 max-w-prose text-xs', run.state === 'failed' ? 'text-destructive' : QUIET), children: note })
        ]
      }),
      jsx('td', {
        className: cn(CELL, 'whitespace-nowrap'),
        children: jsxs('span', {
          className: 'inline-flex items-center gap-2',
          children: [jsx(StatusDot, { tone: state.tone }), state.word]
        })
      }),
      jsx('td', { className: cn(CELL, 'whitespace-nowrap'), children: run.engine }),
      jsx('td', { className: cn(CELL, NUMBER), children: speed(run.tps) }),
      jsx('td', {
        className: 'py-1.5 text-right',
        children: jsxs('div', {
          className: 'flex justify-end gap-2',
          children: [
            run.state === 'ready' && !no && session &&
              jsx(Button, { size: 'sm', variant: 'secondary', disabled: using, onClick: () => onUse(run), children: 'Use in this chat' }),
            live(run) &&
              jsx(Button, {
                size: 'sm',
                variant: 'outline',
                loading: stop.isPending,
                'aria-label': `Stop ${run.model}`,
                onClick: () => stop.mutate({ id: run.id }),
                children: 'Stop'
              })
          ]
        })
      })
    ]
  })
}

function ModelRow({ ctx, model }) {
  const start = useAct(ctx, '/start')

  return jsxs('tr', {
    className: 'border-b border-(--ui-stroke-secondary)',
    children: [
      jsx('td', { className: CELL, children: model.name }),
      jsx('td', { className: cn(CELL, 'whitespace-nowrap'), children: model.engine }),
      jsx('td', { className: cn(CELL, 'whitespace-nowrap'), children: FIT[model.fit] ?? FIT.unknown }),
      jsx('td', { className: cn(CELL, NUMBER), children: gb(model.sizeMb) }),
      jsx('td', { className: cn(CELL, NUMBER), children: speed(model.lastTps) }),
      jsx('td', {
        className: 'py-1.5 text-right',
        children: jsx(Button, {
          size: 'sm',
          variant: 'outline',
          loading: start.isPending,
          'aria-label': `Start ${model.name}`,
          onClick: () => start.mutate({ model: model.id }),
          children: 'Start'
        })
      })
    ]
  })
}

// Hermes' own way to change the model of one chat: `--session` leaves the profile's usual model as it is.
function useInChat(session) {
  const [question, setQuestion] = useState(null)
  const send = (run, confirmed) =>
    host.request('config.set', {
      session_id: session,
      key: 'model',
      value: `${run.name} --provider roundhouse --session`,
      ...(confirmed ? { confirm_expensive_model: true } : {})
    })
  const told = (run, answer) =>
    host.notify({
      kind: 'success',
      message: answer?.deferred ? `${run.model} answers from your next message on.` : `${run.model} now answers in this chat.`
    })
  const use = useMutation({
    mutationFn: async run => {
      const answer = await send(run, false)

      if (answer?.confirm_required) {
        setQuestion({ run, text: answer.confirm_message })
      } else {
        told(run, answer)
      }
    },
    onError: error => host.notifyError(error, 'Hermes did not change the model of this chat')
  })
  const dialog = jsx(ConfirmDialog, {
    open: Boolean(question),
    onClose: () => setQuestion(null),
    onConfirm: async () => told(question.run, await send(question.run, true)),
    title: 'Use this model in the chat?',
    description: question?.text,
    confirmLabel: 'Use in this chat'
  })

  return { use, dialog }
}

function Loaded({ ctx, seen }) {
  const [words, setWords] = useState('')
  const focused = useValue(host.state.focusedSessionId)
  const active = useValue(host.state.activeSessionId)
  const session = focused || active
  const { use, dialog } = useInChat(session)
  const listed = new Map(seen.models.map(model => [model.id, model]))
  const can = seen.models.filter(model => model.engineId && model.fit !== 'no' && !model.running)
  const shown = can.filter(model => model.name.toLowerCase().includes(words.trim().toLowerCase()))
  const { gpu, ram } = seen.memory

  return jsxs('div', {
    children: [
      jsxs('div', {
        className: 'mt-6 flex flex-wrap gap-8',
        children: [jsx(Level, { label: 'Graphics card memory', level: gpu }), jsx(Level, { label: 'Main memory', level: ram })]
      }),
      jsx(Section, {
        title: 'Running',
        children: seen.running.length
          ? jsx(Table, {
              heads: [{ name: 'Model' }, { name: 'State' }, { name: 'Engine' }, { name: 'Speed', number: true }, { name: 'Actions', hidden: true }],
              children: seen.running.map(run =>
                jsx(RunRow, { ctx, run, listed, provider: seen.provider, session, onUse: use.mutate, using: use.isPending }, run.id)
              )
            })
          : jsx('p', { className: cn('py-2 text-sm', QUIET), children: 'No model is running. Start one below.' })
      }),
      jsx(Section, {
        title: 'Models that fit',
        side: can.length > 8 && jsx(SearchField, { placeholder: 'Find a model', 'aria-label': 'Find a model', value: words, onChange: setWords }),
        children: shown.length
          ? jsx(Table, {
              heads: [
                { name: 'Model' }, { name: 'Engine' }, { name: 'In memory' }, { name: 'Size', number: true },
                { name: 'Last speed', number: true }, { name: 'Actions', hidden: true }
              ],
              children: shown.map(model => jsx(ModelRow, { ctx, model }, model.id))
            })
          : jsx('p', {
              className: cn('py-2 text-sm', QUIET),
              children: can.length ? 'No model has that name.' : 'No other model here fits. Open Models in RoundHouse to get one.'
            })
      }),
      dialog
    ]
  })
}

function Page({ ctx }) {
  const { data, isPending, isError, isFetching, refetch } = useSummary(ctx)
  const again = jsx('div', {
    className: 'mt-4 flex justify-center',
    children: jsx(Button, { variant: 'secondary', loading: isFetching, onClick: () => refetch(), children: 'Try again' })
  })
  let body

  if (isPending) {
    body = jsxs('div', {
      className: 'mt-6 grid gap-3',
      'aria-label': 'Asking RoundHouse',
      children: [jsx(Skeleton, { className: 'h-8 w-full' }), jsx(Skeleton, { className: 'h-32 w-full' })]
    })
  } else if (isError || !data) {
    body = jsx('div', {
      className: 'mt-16',
      children: jsx(ErrorState, {
        title: 'The RoundHouse plugin did not answer',
        description: 'Turn it on with "hermes plugins enable roundhouse", restart Hermes, then try again.',
        children: again
      })
    })
  } else if (!data.ok) {
    body = jsxs('div', {
      className: 'mt-10',
      children: [jsx(EmptyState, { title: data.off ? 'Your local models will be here' : 'RoundHouse cannot be shown', description: data.error }), again]
    })
  } else {
    body = jsx(Loaded, { ctx, seen: data })
  }

  return jsx(ScrollArea, {
    className: 'h-full',
    children: jsxs('div', {
      className: 'mx-auto w-full max-w-5xl px-6 py-6',
      children: [
        jsxs('div', {
          className: 'flex items-center justify-between gap-4',
          children: [
            jsx('h1', { className: 'text-lg font-semibold', children: 'RoundHouse' }),
            data?.ok && jsx(Button, { size: 'sm', onClick: () => ctx.os.openExternal(data.app.url || HOME), children: 'Open RoundHouse' })
          ]
        }),
        body
      ]
    })
  })
}

// What the status bar says: the one thing worth knowing at a glance.
function glance(data) {
  if (!data?.ok) {
    return { tone: 'muted', text: 'RoundHouse', tip: data?.error || 'RoundHouse has not answered yet' }
  }

  const starting = data.running.find(run => run.state === 'starting')
  const ready = data.running.filter(run => run.state === 'ready')

  if (starting) {
    return { tone: 'warn', text: `Starting ${starting.model}`, tip: `On ${starting.engine}` }
  }

  if (ready.length === 1) {
    return { tone: 'good', text: [ready[0].model, speed(ready[0].tps)].filter(Boolean).join(' '), tip: `Ready on ${ready[0].engine}` }
  }

  if (ready.length) {
    return { tone: 'good', text: `${ready.length} local models`, tip: ready.map(run => run.model).join(', ') }
  }

  return { tone: 'muted', text: 'RoundHouse', tip: 'No local model is running' }
}

function StatusItem({ ctx }) {
  const { data } = useSummary(ctx)
  const { tone, text, tip } = glance(data)

  return jsx(Tip, {
    label: tip,
    children: jsxs('button', {
      type: 'button',
      className: 'inline-flex h-full max-w-64 items-center gap-1.5 px-1.5 text-[0.6875rem] text-(--ui-text-tertiary) hover:text-(--ui-text-primary)',
      'aria-label': `${text}. ${tip}. Show RoundHouse`,
      onClick: () => host.navigate(PATH),
      children: [jsx(StatusDot, { tone }), jsx('span', { className: 'truncate', children: text })]
    })
  })
}

export default {
  id: 'roundhouse',
  name: 'RoundHouse',
  register(ctx) {
    ctx.register({ id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => jsx(Page, { ctx }) })
    ctx.register({ id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: PATH, label: 'RoundHouse', codicon: 'server-process' } })
    ctx.register({ id: 'status', area: STATUSBAR_AREAS.right, order: 120, render: () => jsx(StatusItem, { ctx }) })
    ctx.register({
      id: 'show',
      area: PALETTE_AREA,
      data: { id: 'roundhouse.show', label: 'RoundHouse: show local models', keywords: ['local', 'model', 'start', 'stop', 'gpu'], run: () => host.navigate(PATH) }
    })
    ctx.register({
      id: 'open',
      area: PALETTE_AREA,
      data: {
        id: 'roundhouse.open',
        label: 'RoundHouse: open the app',
        keywords: ['local', 'model', 'engine'],
        run: async () => {
          const data = await ctx.rest('/summary', { timeoutMs: 15000 }).catch(() => null)

          if (data?.ok) {
            await ctx.os.openExternal(data.app.url || HOME)
          } else {
            host.notify({ kind: 'warning', message: data?.error || 'The RoundHouse plugin did not answer. Open its page to see why.' })
          }
        }
      }
    })
  }
}
