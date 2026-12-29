# Writing a RoundHouse feature

A feature adds to RoundHouse without changing its core files. It is two to three files:

- `lib/features/<name>.js`: the server side (optional)
- `public/features/<name>.js`: the window side (optional)
- `public/features/<name>.css`: its styles (optional)

Files load in name order. A feature that fails to load is reported in `roundhouse.err.log` in the data folder
(`%LOCALAPPDATA%\RoundHouse` on Windows, `~/.local/share/roundhouse` on Linux, `~/Library/Application Support/RoundHouse` on macOS, `data/` beside `server.js` for a
portable copy, or wherever `ROUNDHOUSE_DATA` points) and the rest of RoundHouse carries on.

## Server side

```js
'use strict';
module.exports = ctx => ({
  api: async ({ p, M, body, url, req, res }) => { /* return true when it answered */ },
  beforeRoute: async ({ req, res, url, parsed, wanted }) => { /* return true when it answered */ },
  listModels: async readyInstances => null,   // or an array of OpenAI model objects for GET /v1/models
  moreModels: async () => [],                // more of them, for names this feature answers itself in beforeRoute
  target: async (name, at) => null,          // a video can be asked of this name, which is no running model (see Videos)
  requestStarted: r => {}, afterRequest: r => {},
  started: (instance, { by, from, share }) => {},   // share: only from the window's own Start, when the person ticked it for this run
  status: () => ({}),                           // shown to the window in /api/status as features.<name>
  http: async ({ req, res, url }) => {},        // return true when it answered a non-API path
  rawRoute: async ({ req, res, url, via }) => {}, // return true when it answered; offered every request first
  ready: async () => {}, quit: async () => {},
});
```

### What `ctx` holds

| Name | What it is |
|---|---|
| `DATA`, `ROOT`, `HOST`, `PORT` | RoundHouse's data folder, its own folder, and the address it serves on |
| `config`, `saveConfig()` | The settings in `data/config.json`. Keep a feature's own settings under `config.<feature name>` |
| `lib()` | The library now: `{ models, roots, problems, missing, scannedAt }` |
| `engines` | `lib/engines.js`: `load()`, `resolveExe`, `options(m, exe)`, `runsOn(m, model)`, `version`, `probe` |
| `runner` | `lib/runner.js`: `list()`, `get(id)`, `stop(id, why)`, `logs(id, from)`, `buildArgs(...)`, and `events` (below) |
| `services`, `hub`, `platform`, `accounts` | The other core modules |
| `manifestOf(id)` | One engine's plug-in, or undefined |
| `installed(m, wait)` | `{ exe, found }` for one plug-in. `incomplete` and `problem` when it is there but cannot run, `warning` when it runs with something missing, `verifying` while its first check runs (spec section 38) |
| `startModel({ engine, model, values, extra, by, pinned })` | Starts a model the way the Start button does. `values` are used as given (`pinned`, the default: a preset, a test's or comparison's settings); with `pinned: false` (the last settings used or an engine's startup settings, as `settingsFor` gives them) they count as remembered, not chosen, and the rule of engine spec section 26 applies; role values may be given as `"@context": 32768`. Gives the instance; throws an Error with the reason (with `setup: { engine, model }` when the engine needs its one-time setup for the model first) |
| `roomFor({ engine, model, values, extra, pinned, idle })` | What a start would need and get: `{ now, alone, holds }`, each of the first two `{ kind, need, free, fits, ctx, onCard }` in bytes, `alone` once the instances in `idle` are stopped; `holds`: what each of those holds, `{ card, ram }` in MB. Null when no graphics card tells what is free |
| `autoHold(m, exe, model)` | Why an engine must not be picked by itself for a model (not yet run by RoundHouse, or not set up for that model), or null. A start where nobody chose the engine skips such engines |
| `waitReady(id, ms)` | true once ready, false if it failed or the time ran out |
| `stopModel(id, why)` | Stops one instance, saying why (see "Stopping a model" below) |
| `forgetVersion(exe)` | Makes the Engines page read a program's version again (after an update) |
| `gpus(fresh)`, `ram()` | `[{ name, totalMb, usedMb, util, temp }]` (at most two seconds old; `fresh`: read now) and `{ totalMb, freeMb }` |
| `rescan()` | Reads the model folders again |
| `gateway(req, res, url)` | Passes a request to the shared `/v1` address as if it came in there |
| `readBody(req)` | A request's body as a Buffer |
| `send(res, code, obj)`, `fail(res, code, message)` | Answer with JSON |
| `features()` | Every loaded feature |
| `rolesOf(m, options)`, `loadsOf(model)`, `keepLoads(m, model, options, values, cleared, extra)` | "How it loads" (engine spec section 28): what each role is on an engine, a model's load settings (`{ loads, from }`), and keeping them after a start the way the start sheet's Start does |

**Start settings.** Which value a start gets is decided in one place, `lib/startsettings.js` (engine spec section 26,
"Which value wins"); never read `config.launches` or `config.defaults` yourself. `ctx.settingsFor(engineId, modelId)`
gives `{ values, extra, … }` as a one-click start would use them. `ctx.readingOf(plugin, exe)` gives the engine's
settings, featured ones included. `ctx.remember(plugin, model, reading, values, extra)` keeps what a model started with
on an engine (call `ctx.saveConfig()` after it).

**Ready-made presets** (engine spec section 40). `ctx.startPresets.build(plugin, model, reading)` gives the four presets of an
engine for a model as they are now. A start with `pinned: false` and `ctx.settingsFor` already use the one that was chosen:
never store its numbers, since "Best for this computer" is worked out again at each start. An instance started with one has
`preset: { id, shown }`. Which settings Maximum and Minimum reach, for any engine, is in `lib/startpresets/reach.js` (section 43);
`node scripts/presets-report.js tests --full all` prints them.

### Stopping a model: say why

Every stop goes through `ctx.stopModel(id, why)` (or `ctx.runner.stop(id, why)`), and every stop says why. The run
history (`lib/features/perf.js`, `lib/features/history.js`) shows it, and it is what tells a stop apart from a crash:
the runner writes `why` into the instance (`stopWhy`, kept in `instances.json`) before it stops anything, so even a
RoundHouse that is ended halfway through a stop reports it as that stop after its restart. An instance that ends with
no `stopWhy` ended by itself.

`why` is `{ by: 'user' }` when the person pressed Stop, else `{ by: 'roundhouse', why }` with one of:

| `why` | Used by | The page says |
|---|---|---|
| `quit` | Quit (`/api/quit`, the tray's Quit) | RoundHouse quit |
| `make-room` | Load on demand, freeing the graphics card for another model | to make room |
| `idle` | Load on demand and Chat helpers, a model no app used for a while | not used for a while |
| `not-ready-in-time` | Load on demand and Chat helpers, a model still loading after the wait | still loading after a long wait |
| `compare-done` | A speed test, when an engine's turn is over | comparison finished |
| `test-done` | Model tests, when a model's test is over | test finished |
| `update` | The Engines page, stopping what runs on an engine before updating it (`POST /api/instances/<id>/stop` with `{ "why": "update" }`) | to update the engine |
| `vision-restart` | Chat helpers, starting a model again with its vision add-on | to add its vision add-on |
| `explain-done` | Explain what went wrong, a model it started to read a failed run's log, when the person stops it or it is not used for 5 minutes | explanation finished |
| `live-restart` | Change settings (`lib/features/live.js`), restarting a model with changed start settings | to change its settings |
| `add-engine-try` | Add an engine (`lib/features/addengine.js`), when a try of a new engine is over | try finished |
| `add-engine-helper` | Add an engine, a model it started to ask about a help text, once it has answered | question answered |
| `other` | Anything that gives no reason (avoid it: add a value here and in `public/features/history.js`) | (nothing) |

`ctx.startModel({ …, by })` says the other end: how a run was started. The core sends `started(instance, { by, from })`
to every feature; `by` is `user` (with `from`: `sheet`, `one-click`, `home` or `again`), `default`, `ondemand`, `assist`,
`autostart`, `compare`, `tests`, `explain`, `tools` (a coding tool, `lib/features/codingtools.js`), `add-engine` (Add an engine's helper), `live` (started again by Change settings) or `live-back` (started again with the settings it had, after changed settings did not come up).

`ctx.runner.events` (an EventEmitter) tells `start`, `ready`, `reported` (what the engine says it uses, engine spec section 28), `changed` (a setting
changed while it runs, or the restart that changed it: `instance.changes`, engine spec section 29), `stopping` and `end`, each with the instance, as they
happen. A listener must be quick and must not throw.

### API routes

`api` is offered every request under `/api/` before the core's own routes. `p` is the path split into parts
(`/api/presets/x` gives `['presets', 'x']`). Use your feature's name as `p[0]` so routes never collide. Requests
that change something must send `Content-Type: application/json`; the core already rejects others and requests
from other sites.
To open the window while you work on one, start RoundHouse with `node server.js` in a terminal: it shows a sign-in
link that works once, for 10 minutes. `npm run sign-in` (`scripts/sign-in-link.js`) prints a new one.

### The port (`lib/port.js`)

`ROUNDHOUSE_PORT`, else `port.txt` in the data folder (the number alone, so the launchers can read it), else 7777. Settings
changes it while RoundHouse runs (`POST /api/port`, `movePort` in `server.js`), so read `ctx.PORT` each time and never keep it.
A feature that wrote the port somewhere returns `moved()`, called after a change. Test: `test/e2e/port.test.js`.

### Requests to the shared address

`beforeRoute` runs for every `/v1/...` request before RoundHouse picks the running model. `wanted` is the
`model` named in the request. Load on demand uses it to start the model first and then let the request carry on
(return nothing). Return true only if the feature sent the answer itself. A feature that answers names of its own this
way lists them with `moreModels()`: entries for `GET /v1/models`, added to the running models (ComfyUI workflows).

A feature may also give a request a plan B: set `req.sbFallback` in `beforeRoute` to an async function `why => alias`
that gets another model ready (starting it if need be) and gives the name it runs under, or null when it knows no other. The
core calls it each time a model fails, so it must come to an end: load on demand gives each model once. It is called only for a JSON body (never an upload), and only before any byte of the answer has gone to the app: when the
engine cannot be reached, or answers 5xx (that error is held back meanwhile). The request is then passed again with
`model` set to that name. Load on demand uses this for aliases (the entries after the one that failed, then those before
it) and for models it started (the same model on the next engine in the priority order). A feature that passes a request on with `ctx.gateway` should copy
`req.sbFallback`, `req.via` and `req.sbKey` onto the new request object. `req.sbKey` is the id of the network key that
asked (set by `lib/features/network.js`; missing for this computer): a video belongs to the key that asked for it.

**Set aside.** Load on demand remembers, in memory, which engine failed for which model, and tries it last for a while: 1 minute,
doubling to 60 while it keeps failing; from 10 minutes for a start that failed, kept for that preset only. It is never refused,
and nothing is started, stopped or asked only to find out: the next real request is the test. A failure is an engine that
could not be reached, an answer that broke off, a start that did not get ready, or a 5xx (not 501) when another model then
answered the same request. A 4xx, an app that went away, a stop and a slow load are not. A whole good answer to a request
begun after the failure ends it, as does a person starting the model. `status().aside` lists `{ engine, model, kind, why, until }`.
Tests: `test/unit/ondemand.test.js` (the rules, with a clock the test moves) and `test/e2e/failover.test.js`.

**Making room.** Before a start, load on demand asks `ctx.roomFor` what the model needs now and what it would get without the
idle models it started itself. It stops the least recently used of them until the model fits, wholly as much on the cards as it
would be without them, with the same context or at least 32K. Test: `test/e2e/ondemand-room.test.js`.

`requestStarted` and `afterRequest` get one object per request:
`{ instance, engine, model, alias, path, method, via, stream, startedAt, firstAt, endedAt, status, usage, client, origin, retry, retried, modelId, tried, fault, whole }`.
`retry` is set on a try that failed and was sent on ("answered 500; sent on to …"); `retried` on the next try, saying
which model failed and how. `tried` lists the earlier ones (`{ engine, model, status, name }`), `fault` is `unreachable` or `cut`
(the answer broke off), and `whole` is true once all of the answer came.
`via` is what the request object passed to `gateway` carried as `req.via` (the compat feature sets `'anthropic'` or
`'ollama'`), else null for an ordinary OpenAI-style request.
`firstAt` is when the first byte of the answer came back. `usage` is the token counts when the engine reported
them (a streamed answer reports them only when asked with `stream_options: { include_usage: true }`).

### Answering any path first

`rawRoute` is offered every request on RoundHouse's own address before the core looks at it (before `/v1`, `/api`
and the window's files), with `via: 'local'`. The network listener (`lib/features/network.js`) offers it every request
that passed its key check, with `via: 'network'`, before it passes `/v1` on. Return true only for the paths the
feature owns, and return quickly for everything else. The core's checks for `/api` (JSON only, no other sites) have not
run yet: a feature answering under `/api` makes its own. The compat feature uses it for Anthropic's `/v1/messages` and
Ollama's `/api/tags`, `/api/chat`… (see `lib/features/compat.js`), and the responses feature for OpenAI's
`/v1/responses`, which Codex speaks (`lib/features/responses.js`). Both send the translated request through
`lib/translate.js`.

A body read with `ctx.readBody(req)` is kept on the request (`req.sbBody`), so a feature can look at it and still leave
the request to the core, which then reads the same bytes.

### Coding tools (`lib/features/codingtools.js`, `lib/mcp.js`)

`GET /api/tools/summary`, `POST /api/tools/start` and `POST /api/tools/stop` are a small, steady API for panels in other
tools; `scripts/mcp.js` offers the same as MCP tools on stdin and stdout, and `lib/mcp-panel.html` as a panel. The shapes are
in [CODING-TOOLS.md](CODING-TOOLS.md). The server-side copies of "which engine Run uses" and "does it fit" are there too:
change them together with `pickEngine` and `fitOf` in `public/app.js`.

### Pictures from ComfyUI (`lib/features/comfyui.js`)

There are two ComfyUI engines: the person's own, used where it runs, and **ComfyUI (RoundHouse's copy)**, which RoundHouse
installs in one click, starts for one model at a time and stops (engine spec section 35, `lib/comfy/own.js`). The copy has
its own folder, port, queue and settings, and reads the model files the person already has without copying them. On a Mac
it needs Apple silicon and macOS 14.

### FFmpeg for the engines that need it (`lib/media.js`)

Many engines read or make sound and video with programs named `ffmpeg` and `ffprobe`. An engine that needs them says so in
its plug-in (`"ffmpeg"`, engine spec section 39): its install brings them on a computer that has none, every start finds
them, and an engine that lost them says what does not work and offers Repair. RoundHouse keeps one copy for all engines.

ComfyUI is a service with a driver (engine spec section 30): the driver (`lib/comfy`) lists its models, matches them to
workflow templates and answers `/v1/images/generations` for them at the shared address itself, after the gateway has
picked the model (so load on demand, `requestStarted` and `afterRequest` work as for any engine). The feature adds what
the window and apps need around it:

| Route | What it does |
|---|---|
| `GET /api/comfyui/jobs` | RoundHouse's own pictures in ComfyUI now: `{ id, instance, state: queued, running, done, failed or cancelled, ahead, step, steps }` |
| `POST /api/comfyui/cancel` | `{ job }` or `{ instance }`: cancels RoundHouse's own job(s) only (`/interrupt` with its id while it runs, `/queue` delete while it waits) |
| `POST /api/comfyui/address` | `{ address }`: where ComfyUI answers; refused (400) unless it is on this computer |
| `GET /api/comfyui/workflows` | The templates RoundHouse has, a person's own included (`<data>/comfyui/workflows`), and files that could not be used, with why |
| `POST /api/comfyui/workflows/read`, `/slot`, `/save` | What a workflow file is and the slots worked out; one slot for a chosen input; checks and writes the file (engine spec section 35.5). None of them sends anything to ComfyUI |
| `GET /api/comfyui/workflows/<id>`, `POST …/<id>/check`, `/allow`, `/duplicate`, `/delete` | One of the person's own: its file; what ComfyUI lacks for it; allowing its nodes that are not ComfyUI's own; a copy; putting it aside |
| `GET /v1/images/files/<id>.png` | A picture answered with `response_format: "url"`, kept in memory for an hour (`rawRoute`) |

`status()` gives `{ jobs }` while there are any. In the window (`public/features/comfyui.js`): `modelRowEl` and
`modelSheet` add **Open ComfyUI** to a model RoundHouse has no workflow for (the core shows its `cannot` reason),
`modelSheet` says which workflow a startable one uses, `engineCard` adds **Change address** and **Open ComfyUI**, and
`window.SBComfy.progress(instance)` gives the Try page's line for a picture in progress (its place in ComfyUI's queue,
"Step 12 of 25", and **Cancel**), which `public/features/media.js` shows while a ComfyUI model makes a picture. The
page **Your workflows** (`public/features/workflows.js`, view `workflows`) adds and looks after a person's own workflows;
`window.SBWorkflows.instances()` gives them to the Try page as `workflow/<id>` while ComfyUI answers. Videos go through the
driver's `videos` (engine spec section 35.6).

### Videos (`lib/videos.js`, `lib/features/videos.js`)

`/v1/videos` and the addresses below it are answered by `lib/videos.js` (engine spec section 34), which the gateway asks
before it picks a model. One video is one request to the other features: `requestStarted` comes when it is asked for and
`afterRequest` when its file is there (status 200), it failed (502) or was cancelled (499), so a model is not stopped as
idle while it works, and apps asking how it is going are not counted.

A feature's `target(name, at)` lets a video be asked of a name that is no running model: it gives `{ id, alias, modelName,
engine, engineName, kind, status, reason?, at, on? }`, null for a name that is not its own, or throws `{ status }` with why
it cannot. `at` is plain data kept with the job; called with it, the hook gives the same place again, with its `status`
(`failed` once it is gone). `on` is the running model that does the work, which then counts as in use.

`ctx.videos` has `provider(instance)`, `limits(instance)` and `status()`. The feature adds
`GET /api/videos/limits?instance=<id>` (a running model or `workflow/<id>`; `{ limits }`, or `{ none: why }`) and `status().videos`:
`{ sig, active, keep: { text, maxMb } }`. An adapter's own `videos` is found through
`adapterOf`. In the window, `public/features/videos.js` draws the Try page's Videos tab
(`window.SBTryVideos`) and `public/features/media-videos.js` (`window.SBVideos`) holds what the window, the server and the
plug-in check share. `ROUNDHOUSE_VIDEO_KEEP_MS` and `ROUNDHOUSE_VIDEO_KEEP_MB` change how long and how much is kept.

What a video or picture setting is when nobody sets it (engine spec sections 31 and 34, `usual`): `public/features/media-ask.js`
(`window.SBAsk`) holds the check of a plug-in's list, picks the entries for a model and draws the box that shows the value;
`lib/mediausual.js` reads what a running engine itself answers. Videos get it with their limits; for pictures it is
`GET /api/pictures/usual?instance=<id>` (`lib/features/pictures.js`): `{ usual, words, offers }`.

### Engines with an interface of their own (`lib/adapters`)

Spec section 36. `server.js` `gateway()` hands a request for such an instance (`inst.adapter`) to `lib/adapters/index.js`
`answer()`; its `endpoint` is the shared address. `/v1/audio/music` and `/v1/documents` are RoundHouse's own and are in
`lib/guard.js` `PASSED`. `lib/features/media.js` `voicesOf` asks the adapter. Tests: `test/e2e/adapters.test.js` against
`test/fake-adapters.js`, which answers in the engines' own shapes; a fixture's command may name a stand-in with
`{script:fake-adapters.js}`.

The Try page takes tabs from other files: push `{ id, label, what, path, how, panel(inst, { run, post, ms }) }` onto
`window.SBTryTabs` in a file named `media-<something>.js` (it loads before `media.js`), and give the kind its tasks in
`media-kinds.js`. Such a tab is always there. The order of the row is `MEDIA_TABS` in `media.js` (a tab it does not name comes
last); its Speech tab holds two kinds, `speech` (Speech to text) and `speak` (Text to speech), chosen below the row. Every tab offers only running models that can do it (`kindsOf`); with none,
`mediaStart(tab)` in `media.js` shows what to start (a library model an installed engine runs), else which installed engine
lacks a model, else engines to install, else `how`. `POST /api/media/transcribe` refuses a model that cannot. Test:
`test/e2e/try-page.test.js`. Music (`media-music.js`) and Documents
(`media-documents.js`) are built so; the voice sample on Speech, Text to speech is `media-voice.js`.

### Discover (`public/features/discover.js`, `lib/hub.js`)

The engine chosen on the left is part of the search: `GET /api/hub/discover?engine=` asks the site for that engine's models
(`engineSpec`: the tag in its `catalog.community.filter`, else its file type, else what its own makers publish). It stays
chosen when the site, the format, the order, the words or the kind of model change, and a list with nothing for it says so;
it is never swapped for the list of every engine. Typing a name until one engine is left chooses it too. ModelScope is
asked in its own words for the kind and the order (`MS_KIND`). Tests: `test/unit/hub-discover.test.js`,
`test/e2e/discover.test.js`.

### What it can do (`public/features/kinds.js`)

The one list of kinds behind the buttons on the Engines page and on both parts of the Models page: Chat, Sees pictures, Hears
you, Live voice and seven more ([spec, section 44](ENGINE-SPEC-v2.md#44-does-the-kinds-an-engine-is-listed-under)). The window
has it as `window.SBKinds`, the server requires the same file. `enginesOfKind(id)` opens the Engines page on one kind,
`findModels(id)` opens Discover on it, `findEngine(name)` looks for one engine under every kind. It does not replace a model's
`category`, which still decides how a model is started. Tests: `test/unit/kinds.test.js`, `test/e2e/kinds.test.js`.

### Tests (`public/features/evals.js`, `compare.js`)

One page, three tabs. **Quality** scores models (`/api/evals`). **Speed** (`window.SBCompare.setup`) runs a model on several
engines: one prompt (`/api/compare`), or the standard speed test, which is the `gen-speed` suite of `/api/evals` with
`settings: "none"` for the engine's own defaults. No ready-made size of a quality test has that suite. **Past results** lists
both kinds. The server refuses to start either kind while the other runs (409), so two never share the graphics card.
Test: `test/e2e/tests-page.test.js`.

### Add an engine (`lib/features/addengine.js`)

Adds an engine without writing JSON and without AI: a server already running, a program on this computer, or a project
on GitHub (engine spec section 33). Its pure parts are in `lib/addengine/` (`rules.js` help text to draft, `attach.js` a
running server's plug-in, `github.js` the download for this computer and its install steps, `helper.js` the optional
model's question and what is kept of its answer, `share.js` the copy to share, `check.js` the checks before saving).

| Route | What it does |
|---|---|
| `GET /api/addengine` | The engines added here (`<data>/addengine/added.json`: way, when, from, the copy installed) |
| `GET /api/addengine/found` | Ports on this computer that answer `/v1/models` with a list (`ROUNDHOUSE_ADDENGINE_PORTS` limits them, for tests) |
| `POST /api/addengine/server/read`, `/try`, `/save` | `{ address, confirm }`; `{ address, model, kind }`; `{ address, name }` |
| `POST /api/addengine/program/plan`, `/read`, `/answer`, `/try`, `/save` | The help commands it would run; run them (`confirm`); the command the answers make; a try (`confirm`, `waitSec`); the plug-in |
| `GET /api/addengine/job/<id>`, `POST …/cancel` | A try as it goes |
| `POST /api/addengine/github/read`, `/plan`, `/install`, `/program`; `GET …/install/<session>` | Read a project (`ROUNDHOUSE_ADDENGINE_GITHUB`, a 127.0.0.1 address, stands in for api.github.com in tests); its install steps; install (`confirm`); the programs it put there; way 2 on one |
| `GET /api/addengine/helper`, `POST …/settings`, `POST …/propose` | Which model would be asked; on or off (`config.addengine.helper`); one proposal (`start: true` lets it start the model) |
| `POST /api/addengine/share`, `/remove` | The cleaned copy (with `folder`, written there); what Remove would take, then (`confirm`, `copy`) does it |

`status()` gives `{ added, trying }`. Two small loans from other features: updates gives `recipePlan(m)` and
`runRecipe(m, plan)` (the install-steps runner for a plug-in not saved yet), and explain gives `choose()` (its choice of
a model on this computer). In the window (`public/features/addengine.js`): `window.SBAddEngine.open(way)` opens the sheet
(the Engines page's Add an engine button calls it), `engineCardEl` adds "Added by you", "Save a copy to share" and its own
Remove to the card of an engine added here, and `settings` the helper's switch. Not built yet: a Docker engine made into a
plug-in (the image is downloaded and the page says so), and the "unknown servers"
that the engine scan could hand over (it finds only engines it has plug-ins for).

## Window side

`public/features/<name>.js` is placed inside the window's own script, so every helper is there to use: `h`,
`put`, `icon`, `I`, `api`, `toast`, `attempt`, `copy`, `ask`, `askPath`, `choosePath`, `sheet`, `closeSheet`, `go`,
`renderMain`, `renderNav`, `head`, `S`, `VIEWS`, `NAV`, `gb`, `mb`, `kctx`, `clock`, `engineById`, `enginesFor`,
`live()`, `openRun`, `openLog`, `poll`. Read `public/app.js` before writing one.

Beside a one-click start, put `settingsStartBtn(model, engineId)` (opens the start sheet first; `{ text: true }` for a
button with words). `openStartup(engine)` opens an engine's Start settings, `openAnswers(model, engineId)` a model's
Settings. A sheet that lists start settings uses `settingsPanel`, so it has the search, the groups, where each value
comes from and the reason when there are none; the rules behind it are in `window.SBSettings`
(`public/features/settings-list.js`), which tests load in Node. `test/window.js` runs the window's own script without a
browser, for tests of what a screen shows.

- **A new page:** `NAV.splice(index, 0, ['id', 'Label'])`, `I.id = 'svg path data'`, `VIEWS.id = () => element`.
- **Replacing a page:** assign `VIEWS.chat` again; the core's version is not used.
- **Adding to the core's screens:** push a function onto one of `HOOKS`:

| Hook | Called with | Where its result shows |
|---|---|---|
| `modelSheet` | `{ model, st, engine(), apply(values, extra) }` | In a model's start sheet, above the settings |
| `modelSheetStart` | `{ model, st, engine }` | Just before Start; return `false` to cancel |
| `modelsHead` | nothing | Top of the Models page |
| `engineCard` | the engine | Among an installed engine's buttons |
| `engineCardEl` | the engine, the card element | Once the card is built; may change or add to it (the run history makes it open in place) |
| `modelRowEl` | the model, the row element | Once a Models page row is built; what it gives is shown under the row |
| `availableRow` | the engine | Among a not-installed engine's buttons |
| `runningHead` | nothing | Top of the Running page |
| `runningCard` | the instance | Among a running model's buttons |
| `settings` | nothing | On the Settings page, above "RoundHouse" |
| `poll` | the latest `/api/status` | Every 1.5 seconds (its result is not shown) |
| `boot` | nothing | Once, before the first page is drawn |

An opened run in the run history (`public/features/history.js`) also shows what each function in `window.SBRunExtra` gives,
called with the run and its details; `window.SBHistory.showLine(run, log, offset, text)` marks a line of one of its logs
and scrolls to it (Explain what went wrong, `public/features/explain.js`, uses both).

### Values offered for a setting (`lib/ranges.js`)

On the server, `ranges.annotate(options, ctx.rangesFor(manifest, model))` gives each option that takes a number `typical`
(the values) and `range` (where they come from); engine spec section 41 has the rules. `ctx.rangesFor` gathers what they
depend on: the plug-in, the model's context length and layers, this computer.

In the window, `combo(input, items, pick, { label, note })` puts the drop-down beside a text box. `items` is a list of
`[value, note, 'special'?]` or a function that gives it each time it opens; `SBSettings.withCurrent(items, value)` adds the
value set now. `SBSettings.limitNote(option, value, engineName)` gives the line for a value past a known limit, or null:
show it, never refuse the value. `optionControl()` does all of this for a start setting.

### What a setting is when nobody sets it (`lib/usual.js`)

Engine spec section 42. `usual.annotate(options, { usual, model, sampling, name })` gives every option
`usual: { value?, text, from, url? }`; `usual.usualOf(option, ctx)` does one. `ctx.rangesFor(plugin, model)` has that second
argument as its `usual`. It reads the help's own words: a plain default is a `value`, anything that depends on something
is `text`. `USUAL_REPORT=1 node --test test/unit/usual-report.test.js` prints, per engine, how many settings show a value,
words, or that nobody says.

In the window, `optionControl` shows it in every kind of box, with the class `usual` while nobody set the setting, and the
sheet's `values()` never hold it. The rules are in `public/features/settings-list.js`: `usualOf`, `isUsual`, `saidBelow` (a
lower layer says something else, so choosing the engine's own value must be set), `usualLine` and `withUsual` (marks it in a
box's list). `fillUsual(el, engine, modelId, instance)` puts what the engine does with an unset temperature, top-p and so
on into the empty boxes marked `data-usual="temperature"` (Chat's Options, How it answers).

### Explanations on hover

RoundHouse has one knowledge dictionary: what each part of a model name means (Q4_K_M, UD, unsloth, 30B-A3B, GGUF,
Instruct…), what each engine is, and what each setting does. Anything a page shows can be explained from it, and an
explanation is never written twice.

- **The words** are data in `lib/glossary/terms/*.json`, one file per kind. An entry is
  `{ "id", "category", "words", "patterns", "owners", "flags", "title", "text", "forYou", "brief" }`: `words` are whole
  parts of a name (lower case, matching ignores case; a word may hold `-` or `_`, such as `lmstudio-community`),
  `patterns` are regular expressions for a whole part (`qwen[\\d.]*`), `owners` are Hugging Face accounts (the part before
  the `/`), `flags` are engine option names without their dashes (`ctx-size`), `text` is one or two plain sentences and
  `forYou` what it means for the person (bigger or smaller, faster or slower, which engines read it). `brief` is the few
  words shown beside a download choice. The categories are in `categories.json`, with `templates`: the wording for parts
  read from their pieces (Q5_K_L, IQ2_XXS, 35B-A3B, 4.0bpw, 00001-of-00002, 2507…). Adding a term is adding an entry;
  `test/unit/glossary.test.js` checks that no two entries claim the same word, and that no text is longer than
  `LIMITS` in `lib/glossary/index.js` or holds a link. Write only what is sure; where a word means different things for
  different publishers, say "usually". `npm run names` lists the words of popular models that have no entry yet, most common
  first.
- **Words the dictionary does not know** (`lib/names.js`): no list can hold the names that come out every day, so no part of
  a name is left without an explanation. Unknown parts that stand together are one word (`G.parts`, "Neutrino-2"). It is
  explained by the page of the model whose name it comes from: the model's own, or that of the one it was made from
  (`base_model`, up to four steps back). The sentence that says what the word is wins, else the one that says what the
  model is; it is shown as a quote, with the page it is from. A page is somebody else's text: it is cut to short plain
  text without links, and every pattern that reads it has a limit, so a badly made page cannot hold RoundHouse up.
  Pages are kept in `names/` in the data folder for a week, read again when the model changed, and used as they were while
  the site is away. Lists on the Models page have theirs read ahead (`SBGlossary.prepare`). The name of a first model is
  remembered (`words.json`), for files that do not say where they came from; for those nothing is sent anywhere, and a word
  nobody explains is said to be unknown. `GET /api/names`; tests: `test/unit/names.test.js`, `test/e2e/names.test.js`.
- **Engines** explain themselves: an engine's name gives its plug-in's `name`, `tagline` and `formats`, and a file type only
  an engine reads (its own format) gives the engines that read it.
- **In the window**, one call:
  - `nameEl(text)` gives a model or file name as an element, each part underlined and explained (`{ repo: false }` when a
    `/` is not account/name; `{ of: { source, repo, base, updated, task } }` for a model that is not in the library);
  - `explained(el, key)` explains one element: `key` is an entry id (`'temperature'`, `'engine:llama-cpp'`),
    `{ owner: true }` for a Hugging Face account, or nothing to read the element's own text as one part;
  - `SBGlossary.flag(el, flag)` explains an engine option by its flag, `SBGlossary.text(id)` gives an entry's text (the
    hints under "How it answers" are these), `SBGlossary.brief(label)` the one-line summary of a download choice, and
    `SBGlossary.select(selectEl, value => key)` makes a drop-down explain the value chosen in it on hover and on focus.

  The explanation opens on hover, on keyboard focus (a control that holds explained parts, such as a model's row, shows all
  of them when it gets focus) and on a tap on a touch screen; Escape, scrolling or moving away closes it. Parts inside a
  button never set the button off with a mouse, and on a touch screen the first tap explains, the next one presses.
- **A second source.** `lib/glossary/index.js`'s `load({ extra: [{ source, entries }] })` adds entries from elsewhere (a
  plug-in's own terms, later): they may add words, never replace one. Such an entry keeps its `source`. Nothing reads
  terms from plug-ins yet.

The window's design rules: plain words, no jargon; verbs on buttons; a confirm dialog naming the thing for
anything destructive; follow the look of the existing cards, rows, sheets and buttons (`.card`, `.rows`, `.btn`,
`.btn.primary`, `.chip`, `.notice`, `.section-title`, `.seg`, `.field`); never `innerHTML`; dark and light themes
both work through the CSS variables in `app.css`.

## Models that hear (voice in Chat)

`lib/features/hearing.js` tells which running models take sound themselves, as `features.hearing` of `GET /api/status`:
llama.cpp says so at `/props` (`modalities.audio`, decided by the projector file), vLLM and SGLang by the model's type.
Chat sends such a model the recording as an `input_audio` part and writes nothing down, in a message and in a voice
conversation; any other model still gets the words from the speech-to-text model. A recording is kept inside the conversation
(`message.voice = { id, secs }`, the sound beside the pictures), and up to ten minutes of earlier speech goes along with each
message. The answer is text; in a voice conversation it is read aloud. Test: `test/e2e/voice-heard.test.js`.

## Live voice

`lib/realtime.js` takes WebSocket connections at `/v1/realtime?model=<name>` and passes them on, both ways and unchanged, to the
running model that talks live (`features.hearing` is `"live"`: Sophon-Realtime, and by their type MiniCPM-o, PersonaPlex and
Haru on vLLM-Omni; or `"turns"`, below). Pages of other websites are refused by their Origin, and keys and cookies stay here. It is for this computer
only: other devices do not get it. The conversation counts as a request, so load on demand does not stop the model meanwhile.
Chat's voice conversation uses it for such a model (`public/features/live-voice.js`): the microphone goes out as 16 kHz floats
all the time, the model decides when to answer and stops when it is talked over, and each answer is kept as a turn with the
recording before it. Tests: `test/e2e/realtime.test.js`, `test/e2e/voice-live.test.js`; the stand-in in `test/fake-engine.js`
sends what Sophon-Realtime 4B sent on an RTX 5090 Laptop (24 GB) on 2026-12-29.

**In turns.** llama.cpp holds a conversation at the same address with a model that hears and speaks (LFM3-Omni, LFM3-Audio), but the
app says when a turn is over. `lib/features/hearing.js` finds out by opening such a session once, when a model that hears is
ready, and reading its first message. Chat then listens for the pause itself (`ear()` in `live-voice.js`: just under a second),
sends only what was said, as 16-bit samples, and asks for the answer (`response.create`). Speaking while it answers
sends `response.cancel`. An app that uses the address itself must do the same. Tried in Chat with LFM3-Omni 2B (Q8_0) on
llama.cpp b13642 on 2026-12-29: first sound 0.1 to 0.3 s after the pause was heard.

The microphone is read by `public/mic-tap.js`, a file of its own: the page's security policy refuses a script the page makes
itself. The tests play the microphone, so a change there needs a try in a real browser.

## Memory that comes back late

A program that ends gives its graphics memory back in steps. `atRest()` (server.js) holds each reading of the cards against the
last one and, before a model is sized, waits until nothing has come back for 3 seconds, 25 at most. When that was not enough, or
the card was simply full, a model load on demand started with a much smaller context than it could have (less than 32K, and
half as much again would fit) is started again once there is room (`grow()` in `lib/features/ondemand.js`): after two looks
10 seconds apart, in a pause of its requests; without a pause for a minute, new requests wait while those being answered
finish, 90 seconds at most, and then go to the new one. Not more than once in ten minutes, never for a model a person started,
one with a context of its own, or a preset asked for by name. Tests: `test/e2e/ondemand-room.test.js`.
