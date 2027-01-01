# Engine plug-in spec, version 2

Working contract for adding the remaining inference engines to RoundHouse. The core builder implements it; the
plug-in authors write `engines/*.json` files against it. If something here turns out to be wrong or missing, do not
invent a private variant: open an issue describing the problem so it can be settled for everyone.

Version 1 is described in [`GUIDE.md`](GUIDE.md#plug-in-file-format) and is what `engines/llama-cpp.json` and `engines/basalt.json` use. Everything
in version 1 keeps working unchanged. Version 2 adds the fields below. All are optional.

## 1. `install`: for engines that are not on this computer

```json
"install": { "url": "https://…", "summary": "One plain sentence on how to get it.", "needs": "windows" }
```

`needs` is one of `windows` (a native Windows program), `wsl` (runs inside WSL 2 Linux), `docker`, `python`
(a Python package or venv), `linux`, `mac`. The UI shows engines whose program is not found in a compact
"Available to add" list with this text and link, instead of as a broken card.

**The one-click rule.** Every shipped plug-in, on every system it is offered on (`platforms`, section 9), either
installs in one click or says exactly why not:

- one click: its `install.auto` steps (the step kinds are listed at the top of `lib/features/updates/recipes.js`), or an
  entry in `lib/features/updates/sources.js` with `how` `llama`, `basalt`, `single` or `zip`, which RoundHouse downloads,
  checks and unpacks itself (on Windows, and on Linux or macOS where the entry has a `linux` or `mac` block). Either way the install ends with the plug-in's own `detect` and `requires`
  passing, or it failed.
- or `install.manual`: the exact reason, in one or two plain sentences that name the step that cannot be automated and
  why. For example "Its only download is a setup program that asks questions RoundHouse cannot answer for you", or "It is
  built from source and needs NVIDIA's CUDA toolkit, which only an administrator can install". An empty reason, one under
  30 characters or over 400, one that only says "manual", "not supported" or "not yet", and a `manual` beside `auto`
  mark the plug-in as broken, with why.

```json
"install": { "url": "https://…", "summary": "…", "needs": "windows",
             "manual": "It is compiled with Visual Studio's C++ tools and NVIDIA's CUDA toolkit, …" }
```

Give a system its own `install` in its block (section 9) when its way differs: a `linux` block's `install` replaces the
whole field, so it needs its own `auto` or `manual`; the same goes for a `mac` block. No system has a shared reason: every
plug-in has steps, a download or a `manual` of its own on each system it is offered on, and the tests refuse one that has
none, or two that say the same. A build that is missing for one processor is said beside the steps: `install.auto.arm64`
on Linux, `install.auto.x64` on macOS (section 37). `test/unit/oneclick.test.js`
checks every shipped plug-in and system. A plug-in a person adds themselves is never marked broken for having neither:
the Engines page says "No one-click install" for it. Where there is a reason, the page shows it under "Why this one is
not a one-click install", beside How to get it, in "Available to add" and on the engine's line on the Engines page while its program is not
found.

**The install steps**, and the systems each runs on (`KINDS_ON` in `lib/oneclick.js`; every option is described at the top
of `lib/features/updates/recipes.js`):

| Step | What it does | Windows | Linux | macOS |
|---|---|---|---|---|
| `docker` | pull an image, make a container, or another docker command | yes | yes | yes |
| `git` | clone, or update a clone | yes | yes | yes |
| `run` | a program the project ships, once | yes | yes | yes |
| `copy`, `file`, `rescan` | copy files, write a small file (a launcher), look for models again | yes | yes | yes |
| `fetch` | a file of the newest GitHub release, checked and unpacked | yes | yes | yes |
| `python` | a Python environment made with uv | yes | yes | yes |
| `sh` | the project's own shell installer | no | yes | yes |
| `packages` | what is missing from the system: the distribution's package manager, as root, on Linux; Apple's Command Line Tools, through Apple's own window, on macOS | no | yes | yes |
| `brew` | a Homebrew package, only when Homebrew is there and the project's own instructions name it | no | no | yes |
| `script` | the project's own PowerShell installer | yes | no | no |
| `setup`, `winget`, `window` | a setup program, a winget package, a setup window the person answers | yes | no | no |
| `wsl`, `wsl-python` | a script or a Python environment inside WSL | yes | no | no |

**On Linux:**

- `{ "sh": "https://…/install.sh", "args": [], "env": {} }` is downloaded whole over https from the project's own host, which
  the plan shows with its address before anything runs. It runs as the person, never as root, with no input and no
  terminal, so a script that asks a question fails instead of waiting: give it the arguments or variables that answer. It
  gets what an engine gets from RoundHouse's environment (`lib/envpolicy.js`), not all of it.
- `{ "packages": ["build-essential", "git-lfs"] }` is the only thing RoundHouse does as root, and it takes names from the
  table in `lib/linux.js` only, with the package names for apt, dnf and pacman. What is there already is left out. Root is
  reached by the first of these that works: RoundHouse is root, `sudo` without a password, or `pkexec`, for which the
  desktop shows its own password window. Without any (a server, SSH) the plan has the exact line to run once in a
  terminal, and the rest stays one click.
- Archives (`.tar.gz`, `.tar.zst`, `.zip`) are unpacked by `lib/unpack.js`, which refuses one with an entry that would be
  written outside its folder: `..`, an absolute name, or a link that leads out.
- `"glibc"` and `"driver"` beside the steps are the oldest a ready-made build runs with, and `"arm64"` is the exact reason
  there is none for an arm64 processor. All three are said before anything is downloaded. A `fetch` may name a file for each
  processor: `"asset": { "x64": "…", "arm64": "…" }`. The same fields are in the `linux` block of an entry in `sources.js`.

## 2. `detect`: when "the program file exists" is not enough

```json
"detect": { "command": ["wsl", "-e", "sh", "-lc", "command -v vllm"], "timeoutSec": 20 }
```

The engine counts as installed only when `executable` resolves **and** this command exits with code 0. The result
is cached for 5 minutes and re-checked by "Read settings again". Needed for engines started through `wsl` or `docker`,
where the executable (`wsl.exe`, `docker.exe`) is always present. Variables from section 3 are filled in.
An optional `"why"` is the plain sentence shown (with the command's last line) when it fails. Basalt uses detect to
import its server with the Python in its `.venv`, so a missing package shows on the Engines page, not at the first start.
After an install by the updates feature the new copy must pass `detect` (and `requires`, section 19) before it is used.

## 3. More template variables

Usable in `command`, `cwd`, `help`, `detect.command`, `stop.command`, `version` and `env` values.

| Variable | Value |
|---|---|
| `{exe}`, `{exe_dir}`, `{model}`, `{model_dir}`, `{model_name}`, `{port}`, `{host}`, `{alias}` | As in version 1. `{model}` is a Windows path: a file, or a folder for `safetensors` models. |
| `{model_file}` | The file name only, such as `x.gguf` (the folder name for folder models). |
| `{model_wsl}`, `{model_dir_wsl}` | The same paths as seen from WSL: `E:\a\b` becomes `/mnt/e/a/b`. |
| `{mount_dir}`, `{model_rel}` | For containers: the folder to mount, and the model's path inside it with `/` separators. They equal `{model_dir}` and `{model_file}` unless the model's files are links to somewhere else (the Hugging Face cache), in which case the folder is wide enough to hold the link targets too. Use `-v {mount_dir}:/models:ro` and `/models/{model_rel}`. |
| `{model_repo}` | The Hugging Face repo id (`org/name`) when the library knows it, else the model name. |
| `{home}` | The user's home folder. |
| `{id}` | A short unique id for this start, safe in a container name. |
| `{run_dir}`, `{run_dir_wsl}` | This start's scratch folder, made only for plug-ins with `prepare` (section 18). |
| `{engine_dir}` | The engine's own folder, found from the program by its marker files (`engineDir`, section 24). In `command`, `cwd`, `help`, `env`, `logFiles`, `requires`, `detect`, `version` and `modelSetup`. |
| `{config}`, `{config_dir}` | The settings file the engine's own setup wrote for this model, and its folder, for plug-ins with `modelSetup` (section 23). In `command`, `cwd`, `env` and `logFiles` only. |

Engines inside WSL or Docker must listen on all interfaces inside their own network (pass `0.0.0.0` literally, not
`{host}`), because `127.0.0.1` inside them is not this computer. Docker engines publish with `-p 127.0.0.1:{port}:<inner port>`.

## 4. `stop`: when ending the process tree is not enough

```json
"stop": { "command": ["docker", "stop", "roundhouse-{id}"], "timeoutSec": 30 }
```

Run first when the user presses Stop; the normal process-tree kill follows. Needed for Docker (the container
outlives `docker.exe`) and usually for WSL (`["wsl", "-e", "pkill", "-f", "<something unique including {port}>"]`).

## 5. `options`: settings the help text cannot provide

```json
"options": [
  { "flag": "--gpus", "type": "text", "desc": "…", "default": "all", "section": "Container" },
  { "flag": "--dtype", "type": "enum", "choices": ["auto", "half", "float16"], "desc": "…" }
]
```

Same shape the help parser produces: `flag`, `type` (`bool`, `number`, `text`, `path`, `enum`), optional `choices`,
`default`, `desc`, `section`, `aliases` (default `[]`), `negate`, `value`. They are merged with the options read
from `help`; an entry here wins over a parsed option with the same flag. An engine may set `"help": []` and rely on
`options` alone.

An option may carry `"place": "before"` to be inserted before the model/engine part of the command instead of at
the end. For that the `command` contains the literal item `"{options:before}"` at the point where such options go
(for example Docker's own flags, which must come before the image name). Options without `place` are appended at
the end as in version 1.

## 6. `formats` and model matching

`formats` stays a list of formats the engine runs: file extensions (`gguf`, `basalt`, `exl2`…) or `safetensors`
for a Hugging Face model folder (a folder with `config.json` and `.safetensors` files).

New optional `"accepts"` narrows it when a format is too broad:

```json
"accepts": { "safetensors": { "configHas": ["quantization_config.bits"] , "nameMatches": "exl[23]" } }
```

`nameMatches` is a case-insensitive regular expression tested against the model name and repo. `configHas` lists
dotted keys that must exist in the folder's `config.json`. `nameExcludes` is a pattern of the same kind that a model
must NOT match: for helper files named like the models the engine runs (Project Maya's
`"nameExcludes": "mmproj|refusal-?direction|-vocab\\b"` keeps out `mmproj-GLM-5.3-Flash-F16.gguf`,
`GLM-5.3-Flash-refusal-direction.gguf` and `GLM-5.3-Flash-vocab.gguf`). A model must pass every test given. Use it sparingly:
when in doubt leave it out and let the user try.

## 7. `kind: "service"`: engines that manage their own models (Ollama, LM Studio…)

The default kind is `process`: RoundHouse starts one process per model. A `service` engine is a daemon that is
already running (or that RoundHouse starts once) and loads models itself. Process plug-in authors can ignore this
section. `engines/ollama.json` (HTTP) and `engines/lm-studio.json` (CLI) are the worked examples. The example below
shows every field at once; the real Ollama plug-in sends only the load settings its `/v1` route does not undo
(`num_gpu`, and `keep_alive`, which it also sends with every request; section 28.1): a context length set at load would
be replaced by Ollama's own on the first request, with a reload.

```json
"kind": "service",
"formats": ["ollama"],
"help": [],
"service": {
  "address": { "env": ["OLLAMA_HOST"], "command": ["{exe}", "server", "status", "--json"], "port": "port", "candidates": ["http://127.0.0.1:11434"] },
  "health":  { "http": "GET /api/version", "expect": "version" },
  "start":   { "command": ["{exe}", "serve"], "background": true, "env": { "OLLAMA_NOPRUNE": "1" }, "waitSec": 30 },
  "models":  { "http": "GET /api/tags", "list": "models", "id": "name", "name": "name", "path": "path", "size": "size", "category": "type" },
  "loaded":  { "http": "GET /api/ps", "list": "models", "id": "name" },
  "load":    { "http": "POST /api/generate", "body": { "model": "{service_model}", "keep_alive": -1, "options": "{options}" }, "timeoutSec": 900 },
  "unload":  { "http": "POST /api/generate", "body": { "model": "{loaded_id}", "keep_alive": 0 } },
  "loadedId": "{service_model}",
  "openai": "/v1",
  "request": { "keep_alive": -1 },
  "library": { "source": "Ollama", "id": "tag" },
  "format": "ollama"
}
```

**Actions.** `health`, `start`, `models`, `loaded`, `load` and `unload` are each one of:

- HTTP: `"http": "METHOD /path"` against the service address, with an optional JSON `"body"`. Template variables are
  filled in every string of the body; a string that is exactly `"{options}"` becomes an object of the chosen load
  settings (`{ "num_ctx": 8192 }`; `number` options are sent as numbers, `bool` as true/false). It fails on a non-2xx
  status or a JSON answer with an `error` field, whose text is shown to the user.
- Command: `"command": [...]`, run without a shell. An item that is exactly `"{options}"` becomes the chosen settings
  as words (`--context-length 8192`); without it they are appended. It fails on a non-zero exit code. `"env"` adds
  environment variables. `"background": true` (for `start` only) starts a daemon and leaves it running.

Every action takes `"timeoutSec"` (default 30). Extra template variables: `{service_model}` (the model's id in the
service's own list), `{loaded_id}` (what the loaded model answers to, from `loadedId`), `{alias}`, and in `load` the model's own record `{service_entry.…}` (section 16).

**Fields.**

| Field | Meaning |
|---|---|
| `address` | Where the service answers. Tried in this order and the first that passes `health` wins, so an environment variable that names the wrong port does not mislead it: the address set for the engine in `data/config.json` (`engines.<id>.address`, used alone when set), each variable in `env` (`host:port` or a URL; `0.0.0.0` means this computer), a `command` whose JSON output names the `port` (dotted path) or a `url`, then `candidates`. |
| `health` | Answers when the service is up. `expect` is a dotted path that must exist in the JSON answer. Default: `GET <openai>/models`. |
| `start` | Optional. Run when the service is not answering at Start; RoundHouse then waits up to `waitSec` for `health`. Without it the user is told to start the service. |
| `models` | The models the service has. `list` is the dotted path to the array in the JSON answer (`""` for the answer itself); `id`, `name`, `path`, `size`, `category` are dotted paths inside each entry. |
| `loaded` | The models in memory now, read the same way (`id` must give the `loadedId`). Checked after a load and every few seconds while loaded; a model that stays missing for over two minutes is shown as stopped. For a service that lists every model with its state (Magnitude's `models list --json`), `"where": { "<dotted path>": <value> }` keeps only the entries whose paths hold exactly those values (text, number or true/false; every pair must match), and `"failed"` (same shape) names the entries whose load failed, with `"failedReason"` the dotted path of the service's own reason. `where` may also narrow `models`. |
| `load`, `unload` | Load runs at Start; the Running entry shows "Loading" until it returns. Unload runs at Stop. `"waitSec"` (1 to 3600, needs `loaded`) is for a service whose load answers before the model is in memory: RoundHouse then asks `loaded` once a second until it lists the model, and the start fails when an entry matches `failed` ("<service> could not load <model>: <reason>", or "…reported the load of <model> as failed." without one; a failure the service already showed before this load counts only after 15 seconds) or when the time runs out ("<service> did not finish loading <model> within 30 minutes."). Stop during the wait stops it as during the load. |
| `loadedId` | What the loaded model is called in the service's API. Default `{service_model}`. LM Studio uses `{alias}` with `--identifier {alias}`. |
| `openai` | The service's OpenAI-compatible path. Default `/v1`. |
| `request` | Optional JSON fields added to every request the shared `/v1` address passes to this service, unless the request sets them itself. |
| `library` | Optional. Library items whose `source` matches are this service's models, with the id taken from the item field named by `id` (the scanner sets `tag` on Ollama blobs to Ollama's own name, such as `qwen3:latest`). |
| `format` | The format given to models only the service has. Default: the engine's first `formats` entry. Use a name no other engine lists. |

**The library.** A service model is matched to a library item, so one model is one item that every engine able to run
it can start: through `library` (Ollama's blobs), or through the entry's `path` (absolute, or relative to the
service's models folder and matched against the end of a library path, as LM Studio reports it). An entry whose path
lies inside a library item (a part of an image pipeline) is left out. Any other entry becomes its own library item
with the service's `format`, so only that engine runs it.

**Running.** A loaded model is a Running entry like any other: status, the service's own address, chat, and Stop
(which unloads it). The shared `/v1` address routes to it by its alias and replaces the request's `model` with
`loadedId`. Load settings come from `options` (section 5); a service has no extra-arguments box.

## 8. Rules for every plug-in

- Only ship a plug-in when the start command, the port option, the model option and the OpenAI-compatible route
  are confirmed from the engine's own documentation or its `--help` output. Put the source URL in `website` and note
  the engine version you checked in `notes` only if it matters to the user.
- `id`: lowercase letters, digits and dashes. `tint`: a hex colour, distinct from existing engines.
- `tagline`: one plain sentence saying what the engine is good at. `notes` (optional): one or two plain sentences a
  user needs before the first start. No marketing words.
- `featured`: at most 9 options a typical user changes, each with a plain `label` and a `hint` that says what it
  does and what the trade-off is. Use `suggest` for common values.
- `managed`: every option RoundHouse sets itself or that would break it (model, port, host, alias, config-file
  options that replace the command line, "open browser" options).
- `ready.path`: an address that returns HTTP 200 only once the model can answer (`/health`, `/v1/models`).
- `install`: a one-click install on every system the plug-in is offered on (`install.auto`, or a release RoundHouse
  downloads itself), or `install.manual` with the exact reason it cannot be one (section 1). Never neither: a shipped
  plug-in without one fails `test/unit/oneclick.test.js`. Each install step says in plain words what it does, sizes are
  named where known, and the install ends with the plug-in's own `detect` passing.
- An engine that cannot run on this kind of computer at all (for example Apple-only) gets no plug-in: open an
  issue naming it and the reason.
- `order`: llama.cpp is 10, Basalt 20. Use 30 to 90; lower shows first.

## 9. Running on Linux as well as Windows

RoundHouse itself must run on both Windows and Linux (the same computer is sometimes booted into Linux, with the
same model drive mounted somewhere). A plug-in says where it applies and may differ per system.

```json
"platforms": ["windows", "linux"],
"linux":   { "executable": { "candidates": ["llama-server", "~/llama.cpp/build/bin/llama-server"] } },
"windows": { "executable": { "candidates": ["llama-server", "%USERPROFILE%/…/llama-server.exe"] } }
```

- `platforms`: the systems the plug-in is offered on. Missing means both. A plug-in that does not apply to the
  current system is not shown at all (not even under "Available to add").
- `linux` / `windows`: an object of top-level fields that replace the plug-in's own on that system (a whole field
  is replaced, not merged: give the complete `executable`, `command`, `install`, `detect`, `stop`… you want there).
  Any field may be overridden except `id`, `platforms` and `kind`.
- One engine, one plug-in where the engine is the same program on both systems (llama.cpp, KoboldCpp, Basalt,
  Ollama, LM Studio's `lms`): add a `linux` block. Where the way of running it is different in kind, use separate
  plug-ins: `vllm-wsl` is `"platforms": ["windows"]`, and a native `vllm` plug-in is `"platforms": ["linux"]`.
  Docker plug-ins apply to both.
- `mac`: the same for macOS (section 37). A Mac takes the `mac` block, or, only when there is none, the `linux` one: a
  `mac` block replaces the `linux` one as a whole, so repeat in it what a Mac needs too. Every shipped plug-in writes its
  `platforms` out: one without is loaded on every system, which is right only for a person's own.
- `install` differs on nearly every engine: a `linux` block needs its own (section 1). A plug-in never uses a Windows step
  there, and one that cannot be one click on Linux gives its own exact reason.
- On Linux `{model}` is a Linux path and `{model_wsl}` equals `{model}`. `~` and `$HOME`-style paths: use `~/…`
  in `executable.candidates` and `{home}` elsewhere; environment variables are written `%NAME%` on both systems.
- Settings that are per computer (model folders, engine locations, remembered launch settings) are kept separately
  for each system, so Windows paths never appear on Linux and the other way round.
- The same model files are used from both systems. The library must recognise them under their Linux mount path
  (including NTFS drives mounted by Linux, where Windows symbolic links and hard links may look different).

## 10. Readiness that needs more than "200", and launchers that exit

```json
"ready": { "path": "/health", "match": "\"loaded\"\\s*:\\s*true", "timeoutSec": 900 }
```

- When `ready.path` is given, it is the only address asked. (`/health` and `/v1/models` are tried only when a plug-in
  gives no path, because some engines answer those before the model is loaded.)
- `ready.failMatch` is a regular expression looked for in the log while the model is loading. When it is found, the
  start has failed even though the program is still running, and RoundHouse ends it. vLLM needs this: its outer
  process stays alive after the part that loads the model has died.
- `ready.match` is a regular expression the answer's text must fit as well as being a 200. Use it for an engine whose
  health address says 200 with something like `"loaded": false` while it is still loading.

```json
"detached": true,
"stop": { "command": ["{exe}", "launch", "--stop", "--port", "{port}"], "timeoutSec": 60 }
```

`detached` is for a start command that starts the real server in the background and then exits with code 0. The
exit is not a failure: readiness comes from `ready.path` on `{port}` as usual, the model counts as stopped when that
address has not answered for about 20 seconds, and `ready.timeoutSec` (default 900) is how long a start may take.
RoundHouse has no process to end for such an engine, so `stop.command` is required and must be enough on its own.
A launcher that exits with any other code is a failed start. The log shows only what the launcher printed; point
`logFiles` at the server's own log if it writes one.

## 11. `servedAs`: engines with no alias option

```json
"servedAs": "{model_file}"
```

RoundHouse's shared address picks the running model by its alias. An engine that has an alias option is started with
`{alias}` and nothing more is needed. An engine that has none knows the model under its own name (often the file
name) and may refuse a request that names anything else. `servedAs` is that name, as a template; requests passed to
the engine have their `model` field rewritten to it. Leave it out when the engine ignores the `model` field.

`"servedAs": "auto"` is for an engine that makes up its own name for the model (Strata does). When the model becomes
ready, RoundHouse asks the engine's `/v1/models` and uses the first id it lists.

## 12. `folders`: an engine's own folder format

```json
"formats": ["mlc"],
"folders": [{ "format": "mlc", "has": ["mlc-chat-config.json"] }]
```

Some engines load a folder that is neither a Hugging Face model folder (`config.json` plus safetensors) nor a
single file: MLC-LLM's compiled folders, OpenVINO's converted folders. `folders` tells the library how to know one:
a folder that holds every file named in `has` (names compared without regard to case) is one model of that
`format`, and the library does not look inside it for other models. `{model}` is the folder. The format id must
not be a real file extension. Marker folders are checked before the Hugging Face folder rule, so name files that
only this format has.

## 13. Small additions for services

- `models` and `loaded` may point at a list of plain names (`["a", "b"]`); each name is read as the id.
- `loaded` may give `"model"`: the dotted path to the service's own model id in each loaded entry, when a loaded copy
  answers to another name (LM Studio: `"id": "identifier", "model": "modelKey"`). Default: the `id`. At Start, a model
  the service already has loaded for another app is used as it is (no load, so its settings do not change and no second
  copy is loaded), the plug-in's `request` fields are not added to its requests, and Stop leaves it loaded.
- `"sizeUnit": "gb"` (or `"mb"`, `"kb"`) beside `size` is for a service that does not report sizes in bytes.
- Pressing Stop on a model the service has already dropped on its own (to make room for another) marks it stopped
  instead of reporting the failed unload.

## 14. Adding to an environment variable

```json
"env": { "PATH+": "{exe_dir}/../Library/bin" }
```

A name that ends in `+` adds its value in front of what the computer already has for that variable, with the
system's separator, instead of replacing it. Use it when an engine needs a folder on the PATH (a conda environment's
tools, a folder of DLLs).

## 15. `catalog`: where an engine's models are published

```json
"catalog": {
  "official": [{ "author": "jesdga", "filter": ["basalt"], "label": "Basalt's own builds" }],
  "community": { "filter": ["basalt"] },
  "note": "Shown above the results.",
  "link": "https://example.org/supported-models"
}
```

Drives the Browse models screen. Each `official` entry is one place the project itself publishes models: a
Hugging Face `author` (case matters), tags to `filter` by, words to `search` for. `community` is the wider search
for models others have made for this engine; without it the engine's first format decides (GGUF files for `gguf`,
text-generation model folders for `safetensors`, the format's name as a tag otherwise), and `false` turns it off.
`mode` overrides what one download is: `gguf` (one quantisation), `ext` (one file of the engine's own format) or
`repo` (the whole model folder). Downloads go to `<model folder>/roundhouse/<owner>/<repo>/`.

## 16. Reading inside values, and load bodies built from the service's own record

Template values may be read inside: `{name.a.b}` is field `b` of field `a` of the value `name`, and a number reads a list
item (`{service_entry.model_engine.0}`). In text the found value is written as text (an object or list as JSON, a
missing one as nothing); `{x.y}` whose `x` is not a known value is left as written.

For a service, `{service_entry}` is the model's own record in the answer to `models` (one item of its `list`, or the
plain name for a list of names). It is read again just before `load` runs, and only when `load` uses it, so a service
whose load needs more than the model's name can take the rest from what it listed:

```json
"load": { "http": "POST /v1/models", "body": {
  "model_uid": "{alias}",
  "model_name": "{service_entry.model_name}",
  "model_size_in_billions": "{service_entry.model_size_in_billions}",
  "...": "{options}" } }
```

Two rules for JSON bodies (and for JSON files written by `prepare`, section 18):

- A string that is exactly one dotted value, such as `"{service_entry.model_size_in_billions}"`, becomes that value
  with its own JSON type (a number stays a number, a list a list); it becomes `null` when the record has no such field.
- The key `"..."` merges the object it stands for into the object around it, at the place it is written: later keys
  win over it, and it wins over earlier keys. With `"{options}"` the chosen settings become top-level fields of the
  body instead of one nested object, so a setting can also replace a value taken from the record (Xinference's
  `model_engine`).

If the service no longer lists the model when it is started, the start fails with that reason. "Show command" fills
the record in when the service is answering.

## 17. Addresses printed as plain text

```json
"address": { "command": ["{exe}", "server", "status"], "match": "https?://[^\\s\"',;)\\]]+", "candidates": ["http://127.0.0.1:39839"] }
```

For a service whose status command prints text rather than JSON, `match` is a regular expression (case ignored) run
over the command's output, colour codes removed. Every match is tried as an address, in order, before `candidates`;
the first capture group is used when the pattern has one, else the whole match. With `match`, `port` and `url` are
not read. As always the first address that passes `health` wins, so a pattern that also catches other links is
harmless. A service with a changing port should also give a fixed port in its `start` action and list it in
`candidates`, so the address is known once RoundHouse has started it.

## 18. `prepare`: files written before the start, in a scratch folder

```json
"prepare": { "files": [
  { "path": "{run_dir}/model_repo/{alias}/config.pbtxt", "content": "backend: \"vllm\"\n" },
  { "path": "{run_dir}/model_repo/{alias}/1/model.json", "content": { "model": "/models/{model_rel}", "...": "{options}" } }
] },
"command": ["{exe}", "run", "-v", "{run_dir}:/roundhouse:ro", "…"]
```

For engines that do not take a bare model path but a folder laid out their own way (Triton's model repository), or a
configuration file. Each start of a process engine has its own scratch folder, `{run_dir}`
(`<data>/runs/<id>/`; `{run_dir_wsl}` is the same folder as WSL sees it). Before the start every file in
`prepare.files` is written there, its folders made as needed:

- `path` is a template and must end up inside `{run_dir}`; anything else fails the start.
- `content` is either text (a template: values in braces are filled in, other braces are left alone) or any JSON
  value, which is filled in by the rules of sections 7 and 16 and written as JSON.
- In JSON content, `"{options}"` stands for the settings whose option has `"place": "file"`, typed as in a service
  body (numbers as numbers, `bool` as true/false, the JSON name taken from the option's `key`, else its `flag`).
  Those settings are not added to the command line.
- `"prepare": { "dir": true }` makes an empty `{run_dir}` with no files, for an engine that writes there itself.

The log shows each file written. The folder is removed when the model stops or fails, and folders left behind (by a
crash) are removed when RoundHouse starts. `{run_dir}` is filled in for previews too, but the folder only exists for
a start with `prepare`. `engines/triton-docker.json` is the worked example.

## 19. `requires`: what the engine needs beside the program

```json
"requires": [
  { "path": "{exe_dir}/../.venv/Scripts/python.exe", "why": "Basalt runs its server with the Python environment in .venv…" },
  "{exe_dir}/../serve/server.py"
]
```

Files or folders (templates with the `{exe}` values of section 3, relative paths taken from the program's folder) that
must exist for the engine to run: a Python environment a release download does not include, a script the command
names, a DLL a manual fix put in place. When one is missing the engine counts as not installed and the Engines page and
the Start error show `why` (plain words, with the missing path). Checked before `detect`, and on the new copy after an
install by the updates feature. Give a `linux` block its own list (or `[]`) when the paths differ there.

## 20. `check`: the engine's own self-check

```json
"check": { "command": ["{exe}", "doctor"], "timeoutSec": 60 }
```

A read-only command the engine offers to say whether it is set up (`kinetic doctor`, `strata doctor`,
`llama-server --list-devices`). The updates feature runs it on the new copy after an install, and on the copy it
replaces: a failure, or a line the old copy's output had that the new one lacks (numbers ignored, so `CUDA0: …`
disappearing is caught), is shown on the engine's line on the Engines page after the update, with anything the old copy had next to it
that the new one lacks (a `.venv`, DLLs, settings, a models folder). None of this blocks the switch.

## 21. How RoundHouse runs a process engine (what a plug-in can rely on)

- **Windows: a console of its own, without a window.** Engines are started through a small helper
  (`lib/win/sbproc.cs`, compiled once with the C# compiler that is part of Windows into `<data>\bin`). The engine gets
  a console that has no window, so the programs it starts in turn without passing on their output handles (Basalt's
  Python server, PyInstaller's inner process, the Linux side of `wsl.exe`) inherit that console and their output goes
  to the log. Before, they opened a console window of their own (a Windows Terminal window on Windows 11) where their
  error went, and closing that window ended the engine. The engine also gets its own process group, leaves any job
  object RoundHouse runs in where Windows allows it (so it keeps running when RoundHouse is ended), and is put with
  everything it starts in a job named `Local\RoundHouse-<id>` that Stop empties. The helper appends
  `[roundhouse] exit code: N` to the log when the engine ends. Without the helper engines start the old way.
- **Environment:** `PYTHONUNBUFFERED=1` and `PYTHONIOENCODING=utf-8` are set unless the computer or the plug-in sets
  them, so a Python engine's last lines reach the log and a character outside the code page does not stop it.
- **Ports:** a port is used only when nothing accepts a connection on it (a bind test alone misses a program on
  `0.0.0.0` or `[::]`), and a port rests for 20 seconds after an instance on it ended.
- **Readiness:** without `ready.match`, a 200 whose body says `"loaded": false` (or `"ready"`, `"model_loaded"`,
  `"is_loaded"`), or `"status": "loading"`/`"starting"`/`"initializing"`, is not ready. On Windows an answer counts only
  if the program listening on the port started after this start (engines reached through `wsl` or `docker` excepted:
  their listener is a relay); otherwise the log says which program answers and the instance keeps loading.
- **Stop:** the engine's children first, then (after up to 5 seconds, so a launcher that waits for them can tidy up:
  KoboldCpp deletes its 1 GB unpacked copy in `%TEMP%`) the engine, then whatever is left in its job. Stop returns once
  those processes are gone and nothing answers on the port any more (up to 15 seconds; the log says if something still
  does). An engine that ends on its own has what it left behind ended the same way.
- **Restart of RoundHouse:** a model that was loading is taken back as loading; one that does not answer at that
  moment shows as loading until it does; a process id is taken back only if its start time (or name) still matches. One
  that ended while RoundHouse was not running is listed as stopped, with the reason its log gives.
- **Failure reason:** the Running card shows a plain reason (a hint matched against the log's error lines, the meaning
  of a Windows exit code such as `0xC0000135`, a DLL is missing, or "it printed nothing") and, under it, the engine's
  own last error lines.

## 22. `hardware` and `tasks`: what the engine needs, and what kind of model it runs

```json
"hardware": { "gpu": ["nvidia", "amd"], "arch": ["x64"], "minCompute": 8.6, "minVramGb": 8, "note": "CUDA 12.4 or newer" },
"tasks": ["text-to-image", "image-to-image"]
```

- **`hardware`** (optional). Leaving a key out means any. `gpu`: at least one graphics card from one of these makers
  (`nvidia`, `amd`, `intel`, `apple`). `arch`: the processor type (`x64`, `arm64`). `minCompute`: the oldest NVIDIA
  generation, as compute capability (8.0 = RTX 30 and A100, 8.9 = RTX 40, 12.0 = RTX 50). `minVramGb`: graphics memory.
  `note`: one sentence shown with the reason.
  **Only hard facts grey an engine out:** no card from a maker it needs, or another processor type. `minCompute` and
  `minVramGb` are warnings shown on the card ("It is made for newer NVIDIA cards…"), not a reason to hide it, unless
  the plug-in adds `"strict": true`. An engine that has run a model on this computer (`data/proof.json`: a model
  became ready, or a request through it was answered) always fits, whatever the rules say. When the graphics cards
  cannot be read at all, no engine is greyed for its card. Write a requirement only when the project states it.
  RoundHouse reads the computer once at start (`lib/hardware.js`: `nvidia-smi`, the Windows display adapter list,
  `/sys/class/drm` on Linux, Apple silicon on a Mac). An engine whose needs are not met is listed on the Engines page
  under **Can't run on this computer**, greyed, with the reason ("It needs an NVIDIA graphics card. This computer has
  AMD Radeon 780M."). It is never offered to start a model, and Discover never lists it.
  To see the app as another computer would, start RoundHouse with `ROUNDHOUSE_HARDWARE` naming a JSON file whose keys
  replace what was read, for example `{"gpus":[{"vendor":"amd","name":"Radeon 780M","vramMb":4096}]}`.
- **`tasks`** (optional): the Hugging Face pipeline tags of the models it runs. Without it an engine is taken to run
  text models (`text-generation`, `image-text-to-text` and the like). Discover uses it so a GGUF picture model is not
  offered to a text engine: `sd-cpp` lists `text-to-image`, `whisper-cpp` `automatic-speech-recognition`.
- **Systems:** `platforms` may also name `mac`. A Mac takes a plug-in's `mac` block, else its `linux` block.

- **A missing Python environment** (a `requires` path that is a `.venv`'s interpreter) is made by RoundHouse when the
  folder holds `uv.lock` + `pyproject.toml` (`uv sync --frozen`), `requirements.txt`, or a `pyproject.toml` with
  `[project] dependencies` (`lib/pyenv.js`): during an update, on every try, and from **Repair** on the Engines page (section 38).
  The Python is the one the previous copy's `.venv` was made with.

## 23. `modelSetup`: engines that set up each model once

```json
"engineDir": ["serve/server.py", "maya.py"],
"modelSetup": {
  "configs": "{engine_dir}/maya-*.json",
  "skip": "\\.shared-settings\\.json$",
  "names": ["{installer.gguf}", "{installer.gguf_dir}", "{installer.model_dir}", "{installer.models_dir}/{installer.quant}",
            "arg:--glm-pack", "arg:--pack", "arg:--model", "arg:--gguf"],
  "base": "{cwd}",
  "how": "START-MAYA.bat --setup (Linux: ./maya.sh --setup)",
  "setupLog": "{engine_dir}/maya-setup.log",
  "warnings": [{ "has": "api_key", "say": "{file} sets an API key, so Project Maya refuses RoundHouse's requests. Remove \"api_key\" from {file}." }]
},
"cwd": "{engine_dir}",
"command": ["{exe}", "{engine_dir}/serve/server.py", "--engine", "maya", "--config", "{config}", "--port", "{port}", "--host", "{host}"],
"logFiles": ["{config_dir}/maya-*.log"]
```

For engines whose own setup is run once per model and writes a settings file of its own (Project Maya's
`maya-<model>.json`, PolyStrata's and Speedy's `strata-<model>.json`), which the engine is then started with instead of
the model file. The plug-in says where those files are and where in them the model is named; RoundHouse finds the file
for the model being started and fills it in as `{config}` (`{config_dir}` is its folder). A start command never looks
for the file itself: no script in `command` (a check over every plug-in fails on one that searches folders).

- `configs`: a pattern, or a list of them, for the settings files (`*` stands for any part of the file name, and is
  allowed in the file name only, not in a folder). The `{exe}` values of section 3, `{engine_dir}` (section 24) and
  `%NAME%` are filled in. A folder on a network share (`\\host\share\…`) works. At most 200 files are read per
  plug-in, and a file over 1 MB is not read (it is listed as too large). When the engine's own folder is not
  found, the start says so ("…'s own folder was not found from <the program's folder>") instead of asking for a setup. `skip` (optional): a pattern; files whose name fits it are not
  settings files (the server's own `*.shared-settings.json` beside them).
- `names`: where a settings file names its model, tried in order. `"{a.b}"` is filled from the file's JSON (as in
  section 16), and is used only when every value in it is non-empty text: `"{installer.models_dir}/{installer.quant}"`
  with no quant is skipped, never shortened to the library folder. `"arg:--flag"` is the value after that flag in the
  file's `"args"` list (or `--flag=value`). Name only the flags that hold the model: never "any path in args", which
  would count an engine's other files (Maya's `--ablate` names a refusal-direction GGUF that is in the library too).
- `base` (optional): a template for the folder relative names are taken from (a field of the file, such as its own
  `"cwd"`); else the settings file's own folder.
- `how` (optional): how to do the setup by hand, in a few words; `setupLog` (optional): the log the engine's setup
  keeps, named when a setup window closed without writing anything.
- `warnings` (optional): `[{ "has": "<setting>", "say": "<sentence>" }]`. When the settings file a model starts with
  has that setting (a dotted name, such as `api_key` or `server.api_key`, the file's own keys only) with a value that
  is not empty, `false` or `0`, the sentence (`{file}`: the settings file's name) is shown when the start is made
  from the window, and written into the start's log as `[roundhouse] Warning: …`. For a setting that makes the engine
  refuse RoundHouse, such as an API key.

**Which file is a model's.** Fixed in RoundHouse, the same for every engine (`lib/modelsetup.js`). Each name is read
as a path in its own style (a Windows path, or a Linux one; `\\?\E:\…` is `E:\…`, and `//host/share` is
`\\host\share`) and scores: 3 when it is the model file or another part of the same `-00001-of-00003` split; 2 when
it is the model's folder; 1 when it lies inside that folder and is not itself a model file. A named model file (one with
the extension of a model format: `.gguf`, `.safetensors` or one of the plug-in's `formats`) is that file or nothing: a
settings file naming `Q2_K.gguf` is not for the `Q4_K_M.gguf` beside it (a folder model's own files, such as the
`.safetensors` shards in a safetensors folder, are inside it). 2 and 1 count only when that folder is not one of the
model folders in Settings and holds no other model directly (vision projectors and image models do not count): a
settings file that names a folder with two models in it is for neither. 1 counts only when, walking up from the named path, the first
folder that directly holds a library model is the model's own: `Maya-XS-IQ1_S\pack` is the GLM file's beside it, but a
path under `Maya-XS-IQ1_S\vision\` belongs to the models in `vision`. Links and junctions are followed: a name and a
model that lead to the same place on disk match, whichever path each is written with (a path on a network share is
taken as written: it is never looked up, since an unreachable share can make that wait). The highest score wins, then
the newest file. Paths are compared without case on Windows only.

**Before a start.** An engine with `modelSetup` starts a model only with its file. Without one, Start answers 409
`{ "error": "<why, in plain words>", "setup": { "engine": "<id>", "model": "<model id>" } }` and the window offers
**Set up this model**, which runs the plug-in's `install.auto.models` steps for that model. The library marks such
models per engine (`"setup": { "<engine id>": "needed" }`); the library, a model asked for by name and Start always give
the same answer. A model with no file (one a service holds) is not started by such an engine. The log of a start begins with
`[roundhouse] Starting with <file>`. A preview fills `{config}` when there is a file and shows it unfilled when not.

**Where a setup runs.** **Set up this model** and the card's **Set up a model** run the steps in the copy of the engine
that RoundHouse starts models with (its program on the Engines page): `{dir}` is the folder at or above that program
that holds the window's launcher (`{dir}/START-MAYA.bat`). When no such folder is found, nothing opens: the answer says
which folder RoundHouse starts the engine from and that its setup is run there by hand (`how`).

**After a setup.** In `install.auto.models` the `window` step takes no `expect` and no `soft`: the settings files are
read before the window opens (kept in `windows.json`, so a restart of RoundHouse still knows) and again after the
steps. The setup ends as done when a file it wrote or changed is for the model it was started for (from the engine's
card: for any model in the library), naming the model and the file; as done with a warning when the file is for another
model, or for none in the library (the warning lists every path the file names, to report or to add a test case from);
as done when it wrote nothing but the model starts already (its file was there before), saying so; and as failed when
the window closed without writing one, or when nothing it wrote can be read (closed while the engine was writing it). A setup started from a model that wrote exactly one file naming nothing in the
library is recorded as that model's (`setups.json` in the data folder), with the paths the file names; the record
counts only while the file names exactly those paths, and a file the rule above links to a model always wins over it.
Nothing is recorded when the model has left the library, or when the file names a model file that is on disk and is
not of the same family as the model (by the plug-in's `accepts` `nameMatches`: the part of both names it matches must
be the same, such as `glm-5.3` and `GLM5.3`; without a `nameMatches` such a file is never recorded). Records whose file
is gone or whose model has left the library are dropped at each rescan (never when the library is empty).

**Tests.** Each plug-in with `modelSetup` needs at least one case in `test/fixtures/setups/<engine id>/<case>/`: the
settings files the engine wrote (or would write, from its source), with the library folder written `{models}`, the
engine's folder `{root}` and the home folder `{home}`, keys and anything personal removed; and a `case.json`:
`{ "source": "real" | "from-source", "recorded": "2026-12-20", "engineVersion": "…", "roots": ["{models}"],
"library": ["{models}/…"], "expect": { "<model path>": "<settings file>" | null } }`. Every case runs with Windows
and with Linux paths. `engines/project-maya.json` is the worked example. `npm run record-setup -- <engine id>` (`scripts/record-setup.js`)
writes such a case from this computer's settings files: read only, redacted, with what the rule above answers now for
each model, for a person to check before it is kept (`--exe`, `--roots`, `--out`, `--case`, `--version`). Every model
folder becomes `{models}`, `{models2}`…, the engine's folder `{root}` and the home folder `{home}`; keys, tokens,
passwords, `Bearer …`, `user:pass@host` and token-shaped values are removed. When an absolute path of this computer or
something that looks like a secret is left, it removes what it wrote and stops with the list (`--force` keeps it).

**What the settings file holds** (optional `modelSetup.settings`, read-only). The real load settings of such an engine
live in the file its setup wrote, which RoundHouse passes with `--config`. `settings.items` says which values to show:

```json
"settings": { "items": [
  { "key": "context", "label": "Context length", "read": "arg:--max-context", "type": "number", "unit": "tokens" },
  { "key": "gpu", "label": "Graphics card numbers", "read": "{gpu}" },
  { "answer": "temperature", "read": "{sampling.temperature}" }
] }
```

`read` uses the grammar of `names`, for one value: `"arg:--flag"` is the value after that flag in the file's `args`,
`"{dotted.path}"` a value in the file as it is (a number, a word or a list). `type: "number"` turns a written number
into one; `unit` and `hint` are shown with it. An item with `answer` (an answer setting of section 27) names the engine's
own fallback for that setting: it is not listed, but "How it answers" says "Empty: the app decides, else <engine>'s own
0.7". For the settings file the readiness check chose for the model, the start sheet and the model's Settings view show
**Set in <engine>'s settings for this model** with each value, the file's name, and that they were chosen in the
engine's own setup and cannot be changed from RoundHouse yet. A value the file does not have is left out, never
guessed. An item RoundHouse cannot read marks the plug-in as broken, with the reason. Write `items` only from the
engine's real settings files or its source. (`GET /api/engines/<id>/setup-settings?model=<id>`.)

## 24. `engineDir`: the engine's own folder, whatever depth the program is at

```json
"engineDir": ["serve/server.py", "polystrata.py"],
"cwd": "{engine_dir}",
"command": ["{exe}", "{engine_dir}/serve/server.py", "--engine", "strata", "--config", "{config}", "…"]
```

For an engine whose program is a Python interpreter that can sit at different depths in the engine's folder
(`terminal\.venv\Scripts\python.exe`, an embedded `terminal\python\python.exe`, `.venv/bin/python` on Linux).
`engineDir` lists files, relative to that folder, that are all there only in it. RoundHouse walks up from the program's
folder to the first folder that holds every one of them and gives it as `{engine_dir}`, usable in
(`command`, `cwd`, `help`, `env`, `logFiles`, `requires`, `detect`, and `modelSetup`'s `configs` and `setupLog`).
Use it instead of a fixed `{exe_dir}/../..`. When no folder holds them, `{engine_dir}` is left as written (a preview shows
it), every start is refused saying the engine's own folder was not found from the program's folder, and an engine with
`modelSetup` is not offered a setup. RoundHouse never spawns a command or folder that still holds `{engine_dir}`,
`{config}` or `{config_dir}`. The
answer is kept for 10 seconds. (Not `{home}`: that is the user's home folder.)

## 25. `verified`: a plug-in that has been run for real

```json
"verified": { "on": "2026-12-20", "version": "1.2.21", "what": "set up and started GLM-5.3-Flash Maya-XS" }
"verified": false
```

Optional. Written by the person who ran the engine with RoundHouse: the day (`YYYY-MM-DD`), the engine's version, and
what was done. `false` says the plug-in was written from the engine's source and never run (Chitu and the two Kyojin
plug-ins, and the Magnitude service). A plug-in with `"verified": false`, of either kind, or a process plug-in with no
`verified` whose start depends on reading another program's files (`modelSetup` or `engineDir`), is labelled **Not yet
run by RoundHouse** on its card and in the start sheet until it has started (for a service: loaded) a model on this
computer (`data/proof.json`) or is given a `verified` record. A service with no `verified` is not labelled. Such an engine is never picked by itself: not for one-click Start, not for Home's Run, and not
for a model an app asks for by name. It can still be chosen in the start sheet. Do not write "not run on this computer"
in `notes` (a check over every plug-in fails on it): leave `verified` out instead. A `verified` that is not in this
shape marks the plug-in as broken, with the reason.

## 26. Reading an engine's settings: failed reads, `helpStamp`, `noOptions` and the featured floor

RoundHouse reads an engine's start settings by running its `help` commands (default `--help`), parsing what they print,
taking out `managed` flags and merging `options` (section 5) on top. The reading is kept in the data folder
(`options/<id>.json`, and the help text it came from in `options/<id>.help.txt`) until the program file, `help`,
`options`, `managed` or the `helpStamp` answer changes, or the user presses **Read settings again**.

**A failed read never replaces a good one.** A help run failed when it:

- did not finish within its time (`helpTimeoutSec`: 25 seconds, 120 through Docker), or could not be run at all;
- printed one of these and exited with an error or listed nothing: Docker's "failed to connect to the docker API" /
  "Cannot connect to the Docker daemon" / "error during connect"; "Unable to find image … locally" / "No such image";
  "'nvidia-smi' command not found" (a container that could not reach the GPU); "… not found inside WSL" / "There is no
  distribution with the supplied name"; "No module named …"; a Python "Traceback (most recent call last):";
- or exited with an error having listed no setting.

Then the last good reading stays (or, without one, only the plug-in's own `options`), the reason is kept beside it as
`helpError` (one plain sentence, what to do, and when), the failed text is kept in `options/<id>.help-failed.txt`, and
the help is tried again after 10 minutes or at once on Read settings again. A help that exits with an error but lists
its settings is a good reading, as before. For a help that runs `-m package.module`, "No module named package" says
the Python chosen does not have the engine installed and to choose the right one with Change location.

**What the Engines page shows** (`settings` in `GET /api/engines`: `state`, `count`, and `why`, `fix`, `from`, `at`
where they apply):

| `state` | The card says |
|---|---|
| `absent` | Not installed |
| `reading` | Reading its settings… |
| `failed` | Could not read its settings: *why*, and whether the settings shown are an earlier reading (`from: "earlier"`) or only the plug-in's own (`from: "plugin"`). The start sheet shows the same reason at its top with what to do. |
| `none` | No start settings: *the plug-in's `noOptions`*, or a plain default |
| `ok` | *N* settings |

```json
"noOptions": "Its one voice model is always loaded, so there is nothing to set at start.",
"helpStamp": ["image", "inspect", "--format", "{{.Id}}", "vllm/vllm-openai:latest"]
```

- `noOptions` (optional): one sentence shown when the engine truly has nothing to set at start. Must be text.
- `helpStamp` (optional): a command run through the engine's program (like `help`) whose output joins the cache key,
  so a changed Docker image or Python environment is read again. It must only look, never pull an image or change
  anything. Run at most every 10 minutes; when it fails the cache key ignores it. Every shipped Docker plug-in with a
  help command has one (its image's id), and every Docker help command says `--pull never`.

**The featured floor.** Every `featured` setting is offered in the start sheet even when the help did not list it
(the help could not be read, or this version of the engine does not print it). It is then typed from the featured
entry's own optional `type` (`bool`, `number`, `text`, `path`, `enum`) and `choices`, else from the typical values for
its name, else as text when the entry has `suggest` values, else from the plug-in's sourced `usual` value for it
(section 42: a number makes it a number, true or false a switch), and marked **listed by the plug-in** so the user knows
RoundHouse could not confirm it with the engine. An entry with none of these is shown but cannot be set: "RoundHouse
cannot tell what kind of setting this is until it can read <engine>'s settings" (it can still go in the extra
arguments box), because a value typed into what is really a switch would break the start. So give a featured switch
`"type": "bool"`, but only when its own help or documentation shows it is one.

A check over the shipped plug-ins (`test/unit/plugins-options.test.js`) asks that a process engine has a help command,
`options` or `noOptions`; that a service has `options` or `noOptions`; that the featured flags of an engine read
through `docker` or `wsl` are in its `options` or in a recorded help (`test/fixtures/help/<id>.txt`); and that every
recorded help still lists its plug-in's featured flags. Plug-ins that cannot pass yet are on a list in that file, each
with its reason.

**Which value wins.** One rule (`lib/startsettings.js`), the same for the start sheet, one click, a model asked for by
name, presets, start with the computer, Compare and the model tests. The closest one wins:

1. what was given for this start (the start sheet, a preset, a comparison's or a test's settings, "Start again");
2. what was set for this model on this engine;
3. the model's load settings, which go with it to every engine (section 28);
4. the engine's startup settings (`config.defaults["<engine>"]`: `{ values, extra }`), for every model started with it;
5. the engine's own default, for which nothing is sent.

`config.launches["<engine>::<model>"]` keeps what a model last started with on an engine, whole, and beside it `base`,
the engine's startup settings at that moment, and `shared`, the flags that came from its load settings. Only what
differs from those is the model's own; the rest follows the engine, so a startup setting saved today reaches models
started before without losing what was set for a model on purpose. A record without `base` (from an older RoundHouse)
gives exactly the values it holds until somebody changes something: when the engine's startup settings are first
changed, it is given the ones from before as its `base`.

**Where a person sets them.** Start settings on the engine's line on the Engines page (4); a model's Settings, saved without a start
(2, and 3 for the load settings); the start sheet, which "Start settings" beside every one-click start opens (1);
Change settings on a running model (section 29). All four show every setting the engine has through the same list
(`settingsPanel` in `public/app.js`, over `public/features/settings-list.js`): the featured ones first, then all, with a
search and **Changed only**, which look through all of them. Under each value it says where the value comes from, with
a button that clears it back to the next one down.

- A value the engine would refuse (a word where it takes a number, a choice it does not list, a flag RoundHouse sets
  itself in the extra arguments) is refused before it is saved, with the setting's name.
- A saved setting that a good reading of the engine no longer lists is shown under "No longer offered by this version of
  <engine>" and not sent. A failed reading proves nothing, so then everything is sent as before.
- A list that would be empty or short says exactly why: not installed yet (the settings the plug-in lists are shown, the
  rest appear once installed), the program could not be read (with **Read settings again**), or the engine has none to
  set (its `noOptions`). One that is installed but not complete (section 38) shows what could be read, says what is
  missing and offers **Repair**.
- A setting passed as a variable (`"place": "env"`, section 36) is saved, checked and cleared like any other. The command
  shown lists it above the program as `NAME=value`, since it is not one of the command's words. `test/e2e/settings-every-engine.test.js` walks every plug-in in `engines/` for this, and
  `test/e2e/settings-every-model.test.js` every kind of model.

**Groups.** The sections a program's help prints are kept. A long list without any is grouped by what the settings are
about (`lib/optiongroups.js`: Memory and cache, Graphics cards, Context and batching, Answers, Speculative decoding,
Pictures, sound and video, Server and network, Logging and measuring, Other). Nothing is ever left out: a setting that
fits nowhere is under Other.

| Route | What it does |
|---|---|
| `GET /api/engines/<id>/options?model=` | the settings, and `start` (the values and extra arguments a start would get), `layers` (`engine`, `shared`: where they come from), `gone`, `state` and `install` (what is missing when the install is not complete, else null). An engine that is not installed answers with its plug-in's own settings |
| `POST /api/engines/<id>/defaults` | `{ values, extra }` saves the startup settings (400 with `error` and `flag` when one is refused); `{}` takes them all out; with `dry: true` nothing is saved and the command they give comes back |
| `POST /api/loads/<model>` | with `own: true`, `{ engine, values, extra, cleared, drop }` keeps the settings of this model on this engine without a start; `drop` names the gone ones to forget |

## 27. `answers`: how an engine takes the answer settings ("How it answers")

The user can give each model answer settings, and give some to every model: temperature, top-p, top-k, min-p, repeat
penalty, presence and frequency penalty, longest reply (`max_tokens`), seed, stop words, a system prompt and a thinking
level (`reasoning_effort`). They are kept in `config.json` as `"answers": { "all": {…}, "models": { "<model id>": {…} } }`
and belong to the model, not to an engine. RoundHouse fills them into requests at its own address (`lib/answers.js`),
so they work with every engine. Which wins: the request > the model's settings > the settings for every model > the
engine's own defaults.

- Only `POST /v1/chat/completions`, `/v1/completions` and `/v1/responses` with a JSON object body; never embeddings,
  audio, images, rerank or uploads.
- A field is filled only when the request does not have it or has `null`. `0`, `false`, `""` and `[]` were set by the
  app. RoundHouse never invents a value, never adds tools or `tool_choice`, and never sets a response format.
- Chat: `max_tokens` only when `max_tokens` and `max_completion_tokens` are both missing; the system prompt as a first
  `{ "role": "system" }` message only when there is no system or developer message; the thinking level only when
  `reasoning_effort`, `reasoning`, `chat_template_kwargs.enable_thinking` and `chat_template_kwargs.reasoning_effort`
  are all missing.
- Completions: the number settings and stop words only.
- Responses: temperature and top-p, the longest reply as `max_output_tokens`, the system prompt as `instructions`, the
  thinking level as `reasoning.effort`. The other settings are not Responses fields (some servers refuse unknown
  ones), so they are skipped.
- `/v1/responses` works in front of every engine: RoundHouse translates it into a chat request, so the chat rules above
  apply. A plug-in with `"responses": "native"` says that its engine's own `/v1/responses` was checked with an app that
  uses it (streaming, tool calls and their answers); its requests are passed on as they are and get the Responses rules.
  Leave it out when in doubt: many engines have the address but not all of its events.
- Requests through Anthropic- and Ollama-style addresses reach the gateway as chat requests after their own mapping,
  and the same rules apply. Anthropic-style apps send `max_tokens`, so the longest reply is not filled in for them.
- Requests from other devices ("Access from other devices") get the same settings.
- If the gateway sends a request on to another model (plan B), the settings are worked out again from the app's own
  body for that model.
- The response carries `X-RoundHouse-Defaults: temperature=0.6; max_tokens=8192; system=yes` naming what was filled
  in (never the prompt or the stop words themselves). A request with `X-RoundHouse-Defaults: off` gets none. The
  Running card says what the last request used.

A plug-in may say how its engine takes them:

```json
"answers": {
  "rename": { "repeat_penalty": "repetition_penalty" },
  "ignores": ["min_p"],
  "limits": { "top_k": [0, 64] },
  "thinking": { "effort": { "field": "reasoning_effort", "values": ["none", "low", "high", "max"] }, "budget": "thinking_budget", "off": { "chat_template_kwargs": { "enable_thinking": false } } },
  "checked": "1.2.21"
}
```

- `rename`: the engine's own name for a number setting. `ignores`: settings the engine does not use; RoundHouse does
  not send them and reports them as skipped. `limits`: `[lowest, highest]` a number is kept within.
- `thinking.effort`: the request field the level goes in (`field`) and the levels the engine knows (`values`; another
  level is skipped). `thinking.off`: the fields sent instead when the level is `none`. `thinking.budget`: the field for
  a thinking budget in tokens, for the record; RoundHouse does not fill it.
- `checked`: the engine version these were checked with.
- These apply to RoundHouse's own values only: an app's own fields are never renamed, kept within limits or dropped.
- Write it only from the engine's own source or documentation. Without it, the standard fields are sent and the page
  says "not checked with <engine> yet". A wrong `answers` block marks the plug-in as broken, with the reason.

## 28. `roles` and `readback`: how a model loads ("How it loads")

Every engine names the same ideas differently (`--ctx-size`, `--max-model-len`, `--context-length`, `--max-context`…).
RoundHouse maps an engine's options (its help, `options` and the featured floor, section 26) to shared **roles**
(`lib/roles.js`), so the start sheet shows the same rows in the same order for every engine, a model's load settings
follow it from one engine to the next, and what the engine says it uses can be checked against what was asked.

| Role | Row in the start sheet | Kept per model | Found by itself from |
|---|---|---|---|
| `context` | Context length | yes, above 0 | names `ctx-size`, `n-ctx`, `ctx`, `contextsize`, `context-size`, `context-length`, `max-context`, `max-model-len`, `max-seq-len`, `max-context-length`, `max-context-tokens`, `max-ctx`, `max-ctx-size`, `context`, `model-max-context`; label "Context length" |
| `gpuLayers` | Graphics card use | no | `gpu-layers`, `n-gpu-layers`, `gpulayers`, `ngl`; label "GPU layers" |
| `gpuMemory` | Graphics card use | no | `gpu-memory-utilization`, `mem-fraction-static`; label "GPU memory share" |
| `gpuOffload` | Graphics card use | no | label "GPU offload" (a 0-1 ratio, `max`, `off`) |
| `gpuDevices` | Graphics card use | no | `device`, or labels "GPUs", "Devices", "Graphics card numbers", only when its description or hint says it picks which cards ("which GPUs", "nvidia-smi", "split the layers across", "comma-separated list of devices"): "How many GPUs" is not it |
| `parallel` | Requests at once | no: llama.cpp's slots split the context, vLLM's `--max-num-seqs` is a batch, so a number on one means something else on the other | `parallel`, `np`, `n-parallel`, `parallel-requests`, `max-num-seqs`, `max-running-requests`, `max-concurrent-requests`, `max-concurrency`; labels "Parallel requests", "Requests at once", "Parallel conversations" |
| `threads` | CPU threads | yes, above 0 | `threads`, `n-threads`; label "CPU threads" |
| `batch` | (under More settings) | no | `batch-size`, `n-batch`; label "Batch size" |
| `kvType` | KV cache | yes, as `f16`, `q8` or `q4` | `cache-type-k` with `cache-type-v`, `kv-cache-dtype`, `kv-cache-type`, `kvcache-dtype`, `kv-dtype`; labels "Cache precision" (also "(K)", "(V)"), "Cache format", "Cache bits", "Conversation memory format", "Conversation cache format" |
| `projector` | Picture reader | no | `mmproj`, `clip-model-path`; label "Vision projector" |
| `draftModel` | Draft model | no | `model-draft`, `draft-model`; labels "Draft model", "Drafter file" |
| `thinkingBudget` | Thinking budget | yes, above 0 (0 is "off" on llama.cpp and "no limit" elsewhere; -1 is unlimited) | `reasoning-budget`, `reasoning-budget-tokens`, `thinking-budget`, `model-thinking-budget`; label "Thinking budget" |
| `idleUnload` | Unload when idle | yes, above 0, in seconds | `idle-unload`, `ttl`, `idle-timeout`, `unload-after`, `sleep-idle-seconds`; label "Unload when idle" |
| `flash` | (no row) | no | `flash-attn`, `flash-attention`, `flashattention` and the same with `no` before it; label "Flash attention" |
| `drafting` | (no row) | no | `spec`, `spec-type`, `drafter`, `drafting`, `draft-mode`, `draft-policy`, when it takes a word; labels "Drafting", "Drafter", "Draft mode" |
| `mtp` | (no row) | no | `mtp`, when it is a switch |
| `ngram` | (no row) | no | `ngram`, when it is a number |

The roles with no row only say what a speed was measured with when a person publishes one (`lib/ranwith.js`), and a
plug-in's `roles` may name them like the others. Such a setting is sent only as a word or number of a closed list, taken
from what the engine reported (`readback`), what it was given, or its documented own value (section 42), in that order.

A name is the flag without its dashes, lower case, with `_` read as `-`. A label is a `featured` entry's own `label`,
or a `modelSetup.settings` item's (section 23). A role is taken by itself only when exactly one option fits (a cache's
K and V count as one); when several fit it is shown as "Not sure which of <engine>'s settings" and they stay under All
options. The values offered by name (`lib/typical.js`, section 41) are built from the same names. The KV cache's shared words are found
among the option's own `choices` or its featured `suggest` values (`f16`/`fp16`/`float16`, `q8_0`/`q8`, `q4_0`/`q4`);
an engine with none of them takes its own values only. A role is never a flag in the plug-in's `managed` list. A number
is carried from or to an engine only when it is above 0 (0 and -1 mean something of each engine's own) and the
engine's suggested values or choices for that option are not sizes such as "32K" (an engine that counts that way gets
no number of tokens).

**`roles`** (optional) fills in or overrides what is found, and only with what the engine's own help, source or
documentation proves:

```json
"roles": {
  "context": "--ctx-size",
  "kvType": { "flags": ["--cache-type-k", "--cache-type-v"], "values": { "f16": "f16", "q8": "q8_0", "q4": "q4_0" } },
  "gpuDevices": null,
  "why": { "gpuDevices": "It always uses the first card." }
}
```

- a flag: the option that is the role. `{ "flags": [...] }`: several options set to the same value (`values`, for
  `kvType` only, maps the shared words to the engine's own).
- `{ "setting": "<item key>" }`: held in the engine's own settings file for the model (section 23), shown read-only.
- `{ "service": "<where, in plain words>" }`: a service sets it itself, for all its models ("OLLAMA_CONTEXT_LENGTH").
- `null`: the engine has no such setting; `why` gives the reason shown beside "Not offered by <engine>".
- `{ "carry": false }` (alone, or beside `flags`): the role is found as usual and shown as the engine's own row, but a
  model's stored value is never sent to it nor taken from it, because nothing on hand proves its values mean the same as
  on other engines; `why` gives the reason the sheet shows. The shipped plug-ins whose KV cache words come only from the
  plug-in's own choices say this for `kvType`.

**The rows.** Each row is exactly one of: the engine's option, editable, with the values offered for it (section 41) (Graphics card use
shows whichever kind the engine has, each under its own label: layers, memory share, offload ratio or card list);
"Set in <engine>'s settings: 131,072 tokens" (a settings-file item); "<engine> itself, for all its models"; or a grey
"Not offered by <engine>", with the plug-in's reason when it gives one. Below the rows, "More <engine> settings" holds
the remaining featured settings, then All options, extra arguments and Show command as before; an option shown as a
row is not repeated there. An engine for which no role is found and that states no reason looks exactly as before.

**Load settings per model** (`config.loads["<model id>"]`, the roles marked "kept per model" above): written when a
model starts from the start sheet (the roles the engine offers take the sheet's values; roles the engine does not have
are kept), and saved from the model's Settings view with an engine chosen there. A row that is empty at the start takes
the model's setting out only when the page says the user emptied a value the row showed when it opened, or changed it
to one that does not carry (the request's `cleared`, a list of roles; values a feature fills into the sheet, such as
"Explain what went wrong"'s "Start again with…", count as shown, not as the user's change). A start that sends no
`cleared` (run history's "Start again", which repeats an old run as it was, or an older page) writes nothing. Before a model has any, the role values in its remembered starts (`config.launches`, newest
first) fill only the rows this engine's own last values leave empty, and nothing is written until the user starts or
saves; once written, an emptied set stays empty rather than going back to the old starts. Which value a start
gets is the one rule of section 26 ("Which value wins"). A value of these roles that means something on one engine only
("0" for the model's own limit) is this model's on this engine, so it stands above the load settings there; one that
carries is the load setting itself. A load setting is not added
when the extra arguments give its flag. When they give it at a start from the sheet, the engine gets their value, so that is the value kept for
the model when it carries ("-c 4096" beside a Context length of 32768 keeps 4096); one that does not ("-c 0") leaves the
stored value as it was. The row says so: "The extra arguments give -c 4096, which is used instead." Starts by name (`startModel`) take the values they bring as chosen for this
start unless they say `pinned: false` (an app asking for a model with the last settings, a default model without a
preset, start with the computer with the last settings, the helpers). The start sheet says before the start which of the model's load settings the engine does not take ("Requests
length: Project Maya takes it from its own settings for this model, so it is not sent."). Features and tests may give role values as `"@context":
32768` among the values; they become the engine's own flags (for a service, its load body or command).

**`readback`** (optional): where a running engine says what it uses, and the dotted path of each role's value:

```json
"readback": { "http": "GET /props", "context": "default_generation_settings.n_ctx", "parallel": "total_slots" }
```

For a service, inside `service`: `"readback": { "from": "loaded", "context": "context_length" }` reads the service's
own entry for the model in its `loaded` list. Once an instance is ready RoundHouse asks once (4 seconds at most); it
never holds up or fails the start, and a failure is one line in the instance's log. The numbers are kept as
`reported` with the instance and its run record, beside `asked` (the start's own value, or the settings file's). The
Running card says "Context 65,536 tokens (as <engine> reports)", or in amber "You asked for 131,072 tokens; <engine>
reports 32,768." (llama.cpp reports the context of each request slot: when that times the slots is what was asked, it is a match and
the line says so). A reported 0 (an engine still settling) counts as no answer. The answer is read from the instance's
own port on 127.0.0.1, at most 1 MB and 4 seconds in all. Without
`readback`, a run's details fall back on the `n_ctx` its log prints. Declare it only where the engine's own source or a
recorded answer proves the address and the field.

### 28.1 Services: load settings, their own settings, read-back and models another app loaded

A service engine (section 7) gets the same rows. Each one is exactly one of three things:

1. **Set for this load**: the service takes it for each model when it is asked to load it. It is one of the plug-in's
   `options`, editable in the start sheet like a process engine's, kept per model and carried between engines by the
   rules above. A service's option may be a plain name (`"num_gpu"`) rather than a flag, and a role may point at it
   (`"gpuLayers": "num_gpu"`). The option's `key` says where its value goes in a JSON load body; a dotted key puts it
   inside an object (`"options.num_gpu"` gives `{ "options": { "num_gpu": 20 } }`), so with `"...": "{options}"`
   (section 16) one load body takes fields at its top and inside it:

   ```json
   "options": [
     { "flag": "num_gpu", "key": "options.num_gpu", "type": "number" },
     { "flag": "keep_alive", "key": "keep_alive", "type": "number", "everyRequest": true }
   ],
   "service": { "load": { "http": "POST /api/generate", "body": { "model": "{service_model}", "keep_alive": -1, "...": "{options}" } } }
   ```

   `"everyRequest": true` (a service's option with a plain key only) is for a setting the service also reads from every
   request and would otherwise reset: the load's own value then replaces the plug-in's `request` field of that name in
   every request the shared `/v1` address passes on (Ollama's `keep_alive`, which its OpenAI-style requests carry).
2. **Set in <service> itself**: `{ "service": "<its name>" }` (section 28). RoundHouse never sets it. The row shows the
   value where the service shows it without changing anything, else "Not shown by <service>", and one line on how the
   person changes it, from `service.wide.how`. `"read": { "http": "GET /path", "value": "dotted.path" }` beside
   `service` names that place (a GET only; `{service_model}` is filled in), asked when the sheet opens, 4 seconds at
   most. The role's `why` is shown with it.
3. **Not offered by <service>**: `null`, with the `why` the service's own documentation gives.

```json
"wide": {
  "how": { "windows": "Quit Ollama, set {name} under Edit environment variables for your account, then open Ollama again.", "linux": "…", "mac": "…" },
  "settings": [{ "name": "OLLAMA_FLASH_ATTENTION", "label": "Flash attention", "hint": "…" }],
  "perModel": false
}
```

`service.wide` (optional): `how` is one plain sentence, or one per system (`windows`, `linux`, `mac`; the start sheet
shows the one for the computer RoundHouse runs on), with `{name}` for the setting's name; it should say that the person
restarts the service. `settings` lists the service's other settings for all its models that are not roles, each shown
as a read-only row with its `label` and `hint`. `perModel: true` says the service keeps these for each model rather
than for all of them (Docker Model Runner's `docker model configure`), and the rows say "for this model".

**Read-back** for a service (`"from": "loaded"`) may also give `"memory": { "gpu": "<bytes in graphics memory>",
"total": "<bytes of the whole model>" }`, paths in the service's loaded entry. The Running card then says "All in
graphics memory", or in amber "62% in graphics memory, the rest in main memory" (or "All in main memory").

**A model another app loaded** (section 13): the start sheet asks the service's `loaded` list when it opens and, when
another app has the model loaded, says so above the rows, shows what the service reports for it in place of the
editable rows, and sends nothing; the instance has no `asked` and no `request` fields, so its read-back is shown as
that app's choice, never as a mismatch.

A wrong `roles` entry, `read`, `service.readback`, `service.wide`, option `key` or `everyRequest` marks the plug-in as
broken, with the reason. Declare each row only from the service's own help, documentation or source: Ollama's from its
0.40.25 source (`openai/openai.go` has no field for `num_ctx`, `num_thread` or `num_batch`, and `server/sched.go`
reloads a model when a request's runner options differ, except `num_gpu` left to Ollama, so those three are Ollama's
own), LM Studio's from `lms load --help` and `lms ps --json`, Docker Model Runner's from its `docker model configure`
help and source.
`everyRequest` settings carry the chip **with each request** and the others **when it loads**, so the three kinds (per
load, per request, for the whole service) are told apart on every sheet.

## 29. `live`: what a running model can change ("Change settings")

Every running model's card has **Change settings**. Its sheet shows the rows of "How it loads" (section 28), in the same
order and with the same words, each in one of these states:

- **Changes now**: the plug-in's `live` names the role. Apply sends it to the engine, RoundHouse reads back what the
  engine now uses and shows "Now 65,536 tokens (as Project Maya reports)", or the engine's own refusal in plain words,
  with the old value kept.
- **Needs a restart**: an option the engine takes at its start (a row the start sheet can set). "Restart with these
  settings" stops the instance and starts it again through the normal start path, with its own values and the changed
  rows (precedence, the port hold, run history and the model's load settings behave as for a start from the start
  sheet). A flag of a changed row that its extra arguments give is taken out of them first, and the log says so. When
  the instance is answering a request through RoundHouse, the sheet says so and asks before it restarts (the restart
  answers 409 with `busy` unless the page says `confirm`).
  The model's last values and load settings are written by a restart only once the new instance is ready (the start
  sheet's own Start writes them when it starts, as before). When the new settings do not come up (the engine refuses the
  start, or the new run ends before it is ready, or a service refuses the load), nothing runs; the card says "<model> did
  not start with the changed settings (Context length 131,072). <the reason>." and offers **Start again with the
  settings it had** (a service: **Load again with the settings it had**): the values and extra arguments of the run
  before the change, through the normal start path (started `by: "live-back"`), writing nothing as the model's settings
  (`POST /api/instances/<id>/live/back`). The failed run is an ordinary failed run in the history.
- As in the start sheet otherwise: "Set in <engine>'s settings: …", "<engine> itself, for all its models", or "Not
  offered by <engine>".

Below the rows, **The other start settings** lists every other start setting of the engine with the search of section 26,
filled with what the model runs with. Each needs the restart above, which takes them together with the changed rows and
offers the same way back.

The answer settings ("How it answers", section 27) are not part of it: they apply to each request already.

```json
"live": {
  "context": { "http": "POST /api/context", "body": { "max_context": "{value}" }, "min": 4096,
               "range": { "http": "GET /api/context", "min": "min", "max": "max" },
               "wait": { "http": "GET /api/context", "state": "reload.state", "done": ["done"], "failed": ["failed"], "error": "reload.error", "timeoutSec": 3600 },
               "takes": "reload", "saved": true },
  "thinkingBudget": { "http": "POST /api/thinking-budget", "body": { "budget": "{value}" }, "min": 256, "max": 262144, "also": [0],
                      "confirm": "budget", "current": { "http": "GET /api/thinking-budget", "value": "budget" },
                      "takes": "next-request", "saved": true }
}
```

A key is a role (section 28), or, for an engine's own setting with no role, its option flag or settings key with a
`label`. `why` (optional, one sentence) says what the engine offers while it runs when that is nothing, shown at the
top of the sheet. Each entry:

- `http` (required): `POST`, `PUT` or `PATCH` and a fixed path on the instance's own port. Never a query and never a
  placeholder: nothing typed reaches a path or a header.
- `body` (required): the JSON body, with the string `"{value}"` exactly once, as a whole value; it becomes the checked
  value (a number stays a number). No other string in it may hold a brace.
- `type`: `number` (a whole number, the default) or `enum` with `choices` (the engine's own words). `min`, `max`:
  limits; `also`: whole numbers allowed outside them (`0` for "no limit"). `range` (optional): where the engine gives its
  limits now (`GET` and the dotted paths of `min` and `max`); RoundHouse keeps the value within both. A value that does
  not pass is not sent: "Use a whole number from 256 to 262,144, or 0."
- `takes` (required): when the change takes effect: `now`, `next-request` (requests already answering keep the old
  value), or `reload` (the engine loads the model again itself, refusing requests meanwhile). The sheet says which.
- `wait` (optional): for an engine that makes the change in the background and answers at once: where it says how it
  went (`GET`, the dotted path of its `state`, the states that mean `done` and `failed`, and of its `error`), asked every
  second up to `timeoutSec` (default 900). A failed state is a refusal with the engine's own error.
- How the new value is confirmed, never assumed (one is required): `confirm`, the dotted path of the value in the
  change's own answer (not with `wait`); else `current`, where the engine gives the value now (`GET` and `value`); else
  the plug-in's `readback` (section 28) when it names the role. The value read there is shown as "Now …" and kept as
  the instance's `reported` value; the instance's `asked` value is the new one, so the Running card's line stays true.
- `saved` (optional): `true` when the engine also writes the change into its own settings for the model, so its next
  start keeps it (the sheet says so).

Requests go only to 127.0.0.1 and the instance's own port (the runner's own-port helper), as JSON, with no `Origin`,
10 seconds at most for the change (`ROUNDHOUSE_LIVE_MS`) and 4 for each read, and at most 1 MB of answer. The engine's
refusal is taken from `error.message`, `error`, `message` or `detail`, as plain text of at most 300 characters. Each
change is a line in the instance's log, and is added to the instance and its run record as `changes: [{ at, role, from,
to, reported }]` (a restart: `{ at, role, from, to, restart: true, was: "<the instance it replaced>" }` on the new run),
which the run's details in run history list. When the role is kept per model (section 28) and the value carries, the
model's load settings take it too ("Also kept for this model's next start"). The old run of a restart ends as stopped by
RoundHouse with `why: "live-restart"`; the new one is started `by: "live"`.

A service engine (`kind: "service"`) has no port of its own to ask, so none of its rows changes now. A row the service
takes per load (section 28.1, "Set for this load") is changed by unloading the model and loading it again through the
normal service start path: "Changing this unloads the model from <service> and loads it again (about N seconds;
anything it is answering is cut off)", with **Load again with these settings**. The new load's values for a setting the
service also wants in every request (`everyRequest`) go with every request passed to it, as after any load. A row set
in the service itself for all its models shows as in the start sheet, read-only, with its value where the service
shows it and the line on how to change it; it is never part of a reload. A model another app had loaded (`attached`)
is not RoundHouse's to change: the sheet shows what the service reports and says "<service> had this model loaded for
another app, so RoundHouse did not set these and cannot change them here.", with nothing to apply, and the server
answers 409 with the same words to a change or a restart.
Write `live` only from what the engine's own source or documentation proves. A `live` that is not in this shape marks the plug-in as broken, with the reason.

`GET /api/instances/<id>/live` gives the rows' states and each changeable row's value now; `POST
/api/instances/<id>/live` with `{ "role", "value" }` applies one; `POST /api/instances/<id>/live/restart` with
`{ "values": { "--flag": value }, "confirm" }` restarts (any start setting may be among the values; the answer lists the
changed `roles` and the changed `flags`, and a value the engine would refuse is a 400 before anything stops). All need a signed-in window, as the other instance routes.

**The shipped plug-ins** (checked against the engines' source on 2026-12-21):

- **Project Maya 1.2.21**: Context length (`POST /api/context`, `{"max_context": n}`; it answers 202 at once and
  reloads the engine with the new context after the request in flight, refusing new requests with 503 meanwhile; a
  context that does not fit puts the old one back and says why; a good one is written into the model's
  `maya-<model>.json` as `--max-context`) and Thinking budget (`POST /api/thinking-budget`, `{"budget": n}`, 0 or 256 to
  262,144, from the next request, written into the same file; a model without a thinking block refuses it). Its other
  settings (`POST /api/models/settings`) are written into the file and apply from the next start only, since RoundHouse
  starts `serve/server.py` itself rather than through `maya.py`.
- **PolyStrata**: nothing while it runs. Its `GET`/`POST /config` writes the run config, which it reads when it starts.
- No other shipped engine's own documentation on this computer proves a way to change these while it runs; they restart.

## 30. `attach`, `driver` and `cannot`: services RoundHouse only uses, and ones that run workflows (ComfyUI)

ComfyUI has no "model + prompt" call and no OpenAI-style address: it runs workflows (graphs of nodes) from a queue that is
the person's own. Section 7's JSON actions cannot describe that, so the format gains three things, and RoundHouse a driver.

```json
"kind": "service",
"service": {
  "attach": true,
  "driver": "comfyui",
  "address": { "candidates": ["http://127.0.0.1:8188", "http://127.0.0.1:8000"], "loopback": true },
  "health": { "http": "GET /system_stats", "expect": "system.comfyui_version", "timeoutSec": 3 }
}
```

- **`attach: true`**: RoundHouse uses the service where it already runs and never starts, stops or updates it (ComfyUI alone has a Start, below). It needs
  no program: `executable` may be left out (the plug-in file stands in for it), the card says "None needed" and, when
  nothing answers, "Not answering at <the addresses it tried>. Open <service>; RoundHouse does not start it." It has no
  Change location; its address is the setting (`engines.<id>.address`).
- **`address.loopback: true`**: only an address on this computer (`127.0.0.1`, `localhost`, `[::1]`) is ever used. An
  address in the settings or a candidate that is not one is dropped, so nothing is sent to another computer.
- **`driver`**: the name of a part of RoundHouse (not of the plug-in: a plug-in never brings code) that speaks the
  service's own interface. A driver needs `attach: true`. It gives the service's models (in place of `models`), checks a
  start (in place of `load`), does what Stop does (in place of `unload`), says whether the service still answers (in
  place of `loaded`; there is no "another app loaded it" for a driver), and answers the requests the shared `/v1`
  address routes to its models itself. Drivers: `comfyui` (`lib/comfy`). An unknown driver marks the plug-in as broken.
- **`cannot`** (a model entry from a driver, or any service list later): the service holds the model but RoundHouse
  cannot start it, and why. Such a model is in the library with that service as its source and no engine that runs it;
  its row says "In <service> only", the start sheet gives the reason, and a start is refused with 409 and the same words,
  so there is never a Start that fails. `note` says how RoundHouse runs a model it can start ("RoundHouse's FLUX.1
  workflow"). A service model's `category` may be `media` (a picture model); a picture engine (`tasks` with
  `text-to-image`) counts those on its card.

### Starting the person's own ComfyUI

`lib/comfy/installed.js` looks for it in this order: Comfy Desktop's list of installations (`installations.json` in its settings
folder), the workspace in comfy-cli's settings, then folders with "comfy" in their name in the home folder, Desktop, Documents,
Downloads, and at most two folders down from a drive's top. A copy counts when it has `main.py`, `nodes.py` and `comfy`, and can be
started when it has a Python of its own: `.venv` or `venv`, `python_embeded`, `standalone-env`. The computer's Python is never
used. RoundHouse's own copy (`comfyui-own`) is left out. **Another folder** on its line names one that was not found.

**Start** runs `python -s main.py --listen 127.0.0.1 --port <port> --disable-auto-launch` with the options the person gave in Comfy
Desktop, its model folders file and its input and output folders. Options for the address are left out: the port is the one
RoundHouse looks at (8188, or the address the person set). If another program has it, Start says so. It keeps running when
RoundHouse closes. **Stop** ends only a ComfyUI that RoundHouse started, also after RoundHouse was restarted
(`data/comfyui/started.json`). Its output is in `data/logs/comfyui.log`. The first, older Desktop app (2024) is not found by itself.

### The ComfyUI driver (checked against ComfyUI 0.48.2's `server.py`, `execution.py` and `folder_paths.py`)

**Models.** `GET /models` names the model folders this ComfyUI has; RoundHouse reads `checkpoints`, `diffusion_models`,
`unet` (older versions; 0.48.2 lists `models/unet` inside `diffusion_models` and answers 404 for `/models/unet`) and
`unet_gguf` (added by the ComfyUI-GGUF custom node) with `GET /models/<folder>`. Each file is one model, id
`<folder>/<file>`. LoRAs, VAEs, text encoders and the rest are never models. ComfyUI gives no sizes.

**Templates.** A model runs with a workflow template: a workflow in ComfyUI's API format (what ComfyUI's "Export (API)"
saves) with named slots. RoundHouse's own are in `lib/comfy/templates/*.json`; a person's own go in
`<data>/comfyui/workflows/*.json` in the same shape and win over a shipped one with the same `id`. A file that cannot be
used is reported (`GET /api/comfyui/workflows`), never half used.

```json
{
  "id": "flux1", "name": "FLUX.1", "makes": "pictures", "order": 40,
  "from": "where the workflow comes from",
  "match": { "folders": ["diffusion_models"], "name": "flux[-_. ]?1", "notName": "fill|kontext" },
  "swap": [{ "ext": ".gguf", "node": "1", "class_type": "UnetLoaderGGUF", "drop": ["weight_dtype"] }],
  "slots": {
    "model":    { "type": "file", "at": [["1", "unet_name"]] },
    "encoder2": { "type": "file", "at": [["2", "clip_name2"]], "pick": "t5[-_]?xxl", "what": "a text encoder named like t5xxl" },
    "prompt":   { "type": "text", "at": [["4", "text"]] },
    "width":    { "type": "int", "at": [["6", "width"]], "min": 256, "max": 2048, "multiple": 16, "default": 1024 },
    "seed":     { "type": "int", "at": [["7", "seed"]], "min": 0, "max": 9007199254740991 }
  },
  "byName": [{ "name": "schnell", "defaults": { "steps": 4 } }],
  "output": "9",
  "workflow": { "1": { "class_type": "UNETLoader", "inputs": { "unet_name": "", "weight_dtype": "default" } } }
}
```

- `slots`: where values go, each `at` one or more `[node id, input name]` that hold a value (never a link). The slots a
  request fills are `prompt` and `negative` (`text`), `seed`, `width`, `height`, `steps`, `count` (`int`) and `guidance`
  (`number`), each with `min` and `max` (and `multiple`, `default`). `model` (`file`) is the model's own file. `image` (`image`) is the picture a
  request sends (section 35.5). Any other
  slot is a `file` with `pick`: a pattern RoundHouse matches against the list ComfyUI itself gives for that node input
  (a text encoder, a VAE); `what` names it in the reason when none is found. `prompt` is required (unless there is
  an `image` slot), and `model` too when there is a `match`.
- `match`: the folders a model must come from, and patterns its file name must (`name`) and must not (`notName`) fit.
- `swap`: for a model file of that extension, the node is given another class (inputs in `drop` removed), such as a GGUF
  loader. Used only when ComfyUI has that node.
- `byName`: other defaults for files whose name fits. `output`: the node whose pictures are the answer (else every
  picture in the result). `order`: lower is tried first.

**Matching.** A model gets the first template (by `order`) whose `match` takes it and that this ComfyUI can run, judged
from `GET /object_info/<class>` for every class the templates use (kept a minute): every node exists; every input the
node now requires is given; every fixed choice (a sampler, a text encoder `type`) is one the node offers; the model file
is in the list the model slot's node gives; and every `pick` finds a file in its node's list. Else the model is
`cannot`: "Runs in ComfyUI itself; " and the first reason (such as "RoundHouse's FLUX.1 workflow needs a text encoder
named like t5xxl, and ComfyUI lists none for its DualCLIPLoader node."), or "RoundHouse has no ready-made workflow for
this kind yet." when no template's name rules take it. Shipped (each from ComfyUI 0.48.2's own blueprints, its
`script_examples/basic_api_example.py` or Comfy-Org's templates, as their `from` says): Stable Diffusion 1.x/2.x and XL
checkpoints, FLUX.1, Qwen-Image, Qwen-Image 2.1 and Z-Image-Turbo; and for videos (section 35.6) Wan 2.2, LTX-Video 2B
and LTX-2.5.

**Start and Stop.** A start loads nothing (ComfyUI loads a model's files when a workflow first uses them): it checks that
ComfyUI lists the file and a template still fits, and the model is ready. While it runs, RoundHouse asks `/system_stats`
every few seconds; a ComfyUI that stops answering for 30 seconds shows the model as stopped. ComfyUI cannot unload one
model, and `POST /free` unloads everything it holds, so Stop sends `{ "unload_models": true, "free_memory": true }` only
when all of these hold: the person pressed Stop, RoundHouse made a picture with this model, ComfyUI's queue is empty, and
the newest job in its history is RoundHouse's own. The log says which of them did not hold otherwise.

**A picture.** `POST /v1/images/generations` for such a model (`prompt`, `n`, `size` as `WxH` or `auto`, `seed`,
`response_format` `b64_json` (the default) or `url`, and the common extras `negative_prompt`, `steps`, `cfg_scale`): every
value is checked against its slot before anything is sent ("The width must be from 256 to 2,048, in steps of 16; it was
3000."), a value the template has no slot for is refused, and ComfyUI's lists are read again so a file it no longer lists
is never sent. `n` is the workflow's `count` (batch size) where it has one, else `n` workflows with seeds one apart. The
workflow goes to `POST /prompt` with RoundHouse's own `client_id` and its own `prompt_id` (a UUID; an older ComfyUI that
makes its own id has that one used). RoundHouse follows `/ws?clientId=…` for `progress` (steps) and `executing`, and asks
`GET /history/<id>` for the result and `GET /queue` for how many jobs are ahead; each picture comes from
`GET /view?filename&subfolder&type`. The answer is OpenAI's `{ created, data: [{ b64_json | url, seed }] }`; a `url` is
RoundHouse's own (`/v1/images/files/<id>.png`, kept in memory for an hour). The template's save node also keeps the
picture in ComfyUI's output folder under `RoundHouse/`. ComfyUI's refusals and failures are answered as 502
`comfyui_error` in plain words with the node's name ("ComfyUI does not have the node UnetLoaderGGUF, which this workflow
needs. A custom node may not be installed.", "ComfyUI stopped at KSampler (node 7): …"). At most 8 of RoundHouse's
pictures wait in ComfyUI at once (429 beyond); one not done in 30 minutes is cancelled (504).

**Cancel** (`POST /api/comfyui/cancel { job | instance }`, the Try page's Cancel, or an app that hangs up): only
RoundHouse's own job: `POST /interrupt { prompt_id }` while `GET /queue` shows it running, `POST /queue { delete: [id] }`
while it waits. RoundHouse never clears, reorders or deletes anything else in ComfyUI's queue or history.

**What is never sent.** Only the GETs above, `/prompt` with a filled template, `/upload/image` with a picture a request
brought (section 35.5), and `/interrupt`, `/queue {delete}` and `/free` as described. A prompt is text placed only in a text slot; sizes and steps are numbers within the template's
limits; file names are ones ComfyUI listed; nothing from a picture, a model's answer or a page becomes part of a workflow.

## 31. `pictures`: how an engine takes the Try page's picture settings

The Try page's Images tab has six settings: `steps`, `guidance` (shown as Prompt strength), `negative` (Leave out),
`seed`, `size` and `count` (Pictures). Engines name them differently, and some take only a few. A plug-in says how its
engine takes them, as section 27 does for answer settings:

```json
"pictures": {
  "names":    { "steps": "num_inference_steps", "guidance": "guidance_scale" },
  "limits":   { "steps": [1, 200], "guidance": [0, 20], "count": [1, 10] },
  "ignores":  ["negative"], "why": { "negative": "One plain sentence on why." },
  "inPrompt": { "tag": "sd_cpp_extra_args", "settings": ["steps", "guidance", "negative", "seed"] },
  "slots":    true,
  "usual":    [{ "match": "z-?image-?turbo", "steps": 9, "guidance": 0, "source": "https://…" }],
  "ask":      { "http": "GET /v1/capabilities", "usual": { "steps": "defaults.steps" } },
  "seed":     "random",
  "checked":  "0.34.0"
}
```

- `names`: the request field for a setting; a dotted name puts it inside an object (`sample_params.sample_steps`).
  A setting not named goes as the page always sent it: `steps`, `cfg_scale`, `negative_prompt`, `seed`, `size`, `n`.
- `limits`: `[lowest, highest]` for `steps`, `guidance`, `seed` and `count`. A value outside is not sent: the page says
  "Steps must be from 1 to 200 for vLLM-Omni; it was 250." `ignores`: settings the engine does not take (never `size`),
  with an optional `why` each. The page greys such a setting with the reason and does not send it.
- `inPrompt`: settings the engine reads from a JSON tag inside the prompt (`<tag>{…}</tag>` after the prompt's text),
  by their `names`; never `size` or `count`.
- `slots: true` (ComfyUI): which settings a model takes depends on the workflow RoundHouse runs it with (section 30). The
  driver gives each model's entry `pictures: { has, limits, workflow }`, from its template's slots; a setting the
  workflow has no slot for is greyed ("RoundHouse's FLUX.1 workflow has no place for it…") and not sent, since the driver
  refuses a value with no slot. `size` and `count` are always taken (a workflow without a count slot is run once per picture,
  at most 4).
- `usual`: what `size`, `steps` and `guidance` are when nobody sets them, per model, by the rules of section 34. The
  page shows them in the boxes ("SGLang diffusion's own") and sends a setting only once it was changed. `ask`: where the
  running engine says so itself (`usual`: dotted paths for `size`, or `width` with `height`, `steps`, `guidance`); its
  answer comes before the plug-in's word. `GET /api/pictures/usual?instance=<id>` gives `{ usual, words, offers }`. A
  ComfyUI workflow's own values come with its `pictures` (`usual`). An engine with no `pictures` block is always sent a
  size, 512x512 unless another is chosen, and the box says that RoundHouse asks for it.
- `seed: "random"`: the engine uses one fixed seed when it is given none, so the same words would give the same picture
  each time; the page then sends a random one.
- `checked`: the engine version or source the block was checked against.

The window builds the request (`public/features/media-pictures.js`, shared with the plug-in check and the tests); the
shared `/v1` address passes it on unchanged, and an app's own fields are never renamed. A block that is not in this shape
marks the plug-in as broken, with the reason. Write it only from the engine's own request schema. The shipped ones:

- **stable-diffusion.cpp**: `size` and `n` at the top; steps, guidance, negative prompt and seed inside
  `<sd_cpp_extra_args>` as `sample_params.sample_steps`, `sample_params.guidance.txt_cfg`, `negative_prompt`, `seed`
  (its `examples/server/api.md`: the block uses the native API's schema). No limits are documented.
- **vLLM-Omni** (all three): `num_inference_steps` (1 to 200), `guidance_scale` (0 to 20), `n` (1 to 10),
  `negative_prompt`, `seed`, `size` (`vllm_omni/entrypoints/openai/protocol/images.py`, `ImageGenerationRequest`).
- **SGLang diffusion** (all three): `num_inference_steps`, `guidance_scale`, `negative_prompt`, `seed`, `n`, `size`, with
  no limits declared (`python/sglang/multimodal_gen/runtime/entrypoints/openai/protocol.py`, `ImageGenerationsRequest`).
- **ComfyUI**: `slots: true`; the driver reads `steps`, `cfg_scale`, `negative_prompt`, `seed`, `size` and `n`.

**`voices`**: where a speech engine lists its voices, so the Try page's Text to speech offers the engine's own names (and its default, or
else the first) instead of RoundHouse's suggestions, whose `alloy` a model may not have:

```json
"voices": { "http": "GET /v1/audio/voices", "list": "voices", "id": "id", "default": "default_voice" }
```

`http` is a GET on the running model's own address (a service's address and path prefix); `list` the dotted path to the
list, whose items are names or objects whose `id` (dotted, default `id`) is the name; `default` the dotted path to the
engine's default voice, if it gives one. The window asks `GET /api/media/voices?instance=<id>`, 5 seconds and 1 MB at
most. Shipped: vLLM-Omni (`list_voices` in `vllm_omni/entrypoints/openai/api_server.py`: `{ "voices": [names],
"uploaded_voices": […] }`, 404 for a model without speech) and Kokoro-FastAPI (`api/src/routers/openai_compatible.py`:
`{ "voices": [{ "id", "name" }], "default_voice" }`, or a plain list of names from older versions). An engine with no
`voices` keeps the page's own suggestions.

## 32. `imports`, and install steps for one chosen model

```json
"formats": ["colibri", "safetensors", "gguf"],
"imports": { "formats": ["gguf"], "as": "{model_dir}/{model_base}.colibri", "has": "gguf.json", "how": "coli.cmd import <the .gguf file>" },
"install": { "auto": { "models": [{ "run": ["{exe}", "import", "{model}"], "say": "…" }, { "rescan": true }] } }
```

For an engine that runs a file of some format only through a folder its own import makes from it once (colibri's
`coli import` writes `<name>.colibri` beside a GGUF). `formats` lists those formats, each one of the plug-in's own; `as`
is where the folder goes, beside the file (`{model_base}` is the file's name without its extension and without the
`-00001-of-00003` of a split model's first part); `has` names a file the import writes into it; `how` (optional) says in
a few words how to import by hand. `imports` cannot be combined with `modelSetup` (section 23).

- While the folder (with `has`) is not there, the library marks the model `"setup": { "<engine id>": "needed" }`, an app
  asking for it by name does not get this engine, and Start answers 409 with `setup` like section 23, so the window offers
  **Set up this model**. That runs the plug-in's `install.auto.models` steps that name `{model}` for that model only,
  after showing them: `{model}`, `{model_dir}`, `{model_file}`, `{model_base}` are the chosen file's, and `{exe}` is the
  program RoundHouse starts the engine with. Such a step is never part of a whole install, and the engine's line on the Engines page offers
  no "Set up a model" when its model steps all need a chosen model.
- Once the folder is there, a start of the file starts the engine with the folder as `{model}` (its log says
  `[roundhouse] Starting with <folder>, the folder <engine>'s import made from <file>.`). The folder is also a model of
  its own in the library when the plug-in's `folders` (section 12) knows it.
- A `run` step whose program is a batch file is refused when an argument holds `& | < > ^ % !` (a model's file name).

Three more install step kinds and options (lib/features/updates/recipes.js): `fetch` downloads a file of the project's
newest GitHub release, checks its SHA-256 and unpacks it into a folder over what is there (a second archive over the
first); in an install, `{version}` and `{tag}` are that release's. `file` writes a small text file (a launcher) inside
RoundHouse's runtime folder. `"when": "nvidia>=8.0"` keeps a step for a computer with an NVIDIA card of at least that
compute capability. `install.auto.copy` (`"{dir}/{version}"`) is the new copy's own folder: the install is checked and
switched to like an update, and the folder is marked as RoundHouse's, so "Old engine versions" may remove it once a
newer copy replaces it.

## 33. Plug-ins made by "Add an engine" (no JSON, no AI)

A person adds an engine from the Engines page without writing this file: **Add an engine** has three ways in, and each
ends in a plug-in in the person's own engines folder (`<data>/engines/<id>.json`) that has passed the same checks as a
shipped one (`lib/addengine/check.js`: the loader's own, Save's, and the rule below) before it is written. The feature is
`lib/features/addengine.js`; the parts that need no program or server are in `lib/addengine/`.

**Every such plug-in installs in one click or says why it cannot.** `install.auto` (section 1, way 3), or
`"install": { "manual": "<the reason>" }` (sections 1 and 8, `lib/oneclick.js`): "It was added as a server that was already running on this computer, so there was nothing to install." (way 1) or
"It was added from a program that was already on this computer, so RoundHouse had nothing to install." (way 2). It is never `none`. `verified` (section 25) is the record of the try that worked with those
same settings, else `false`, so an untried plug-in is labelled "Not yet run by RoundHouse" until it starts a model.

**Way 1, a server already running.** An address on this computer (typed, or one of the listening ports that answer
`GET /v1/models` with a list; RoundHouse's own port and ports it knows are marked) becomes an `attach` service
(section 30): `address.candidates` and `loopback: true`, `health`, `models` and `loaded` all `GET <openai>/models`
(`data`, or `models` for servers that answer so), `load` and `unload` the same GET (nothing is loaded or unloaded: the
server keeps its own models; Start checks it still lists the model), `format` and `formats` `attach-<id>` (no other
engine lists it), `noOptions`, and `tasks` (section 22) from what its models' names say they are and the route that
answered the try (`text-generation`, `feature-extraction`, `text-to-image`, `automatic-speech-recognition`,
`text-to-speech`), so each model lands on the right Try page tab and only chat models are offered for chat. Only `GET /v1/models` and `GET /health` are sent before the person presses Try it, which
sends one chat request (`max_tokens` 8) or one embedding request. An address on another computer is read only after the
person confirms it, and then has no `loopback`. No sign-in header or cookie is ever sent; a server that answers 401 or
403 is said to ask for a key.

**Way 2, a program on this computer** (also what way 3 hands over to). RoundHouse runs only help and version commands,
listed exactly before any runs and confirmed once for that program: `--help`; `-h` when `--help` lists nothing; the help
of each command the program's own help lists (`serve`, `server` and `api` first, and no further once one of those is
read; never `help`; at most 12); `--version` only when it lists it.
Each runs without a shell, 25 seconds and 400 KB at most. A batch file (`.bat`, `.cmd`, such as colibri's `coli.cmd`)
is run by `cmd.exe /d /c` as Windows runs it, here and wherever RoundHouse runs an engine's helper commands
(`lib/engines.js`), and an argument or a path holding `& | < > ^ % !` is refused before anything runs, as the install step
`run` and a start refuse it; a PowerShell or VBScript script or a shortcut is refused. For a Python or Node script the words before its options (`serve.py`, `-m pkg.server`) come first in every
command. The rules (`lib/addengine/rules.js`) read the help with `lib/helpparse.js` and settle each part only when
exactly one candidate fits:

| Part | Rule |
|---|---|
| Subcommand | `serve`, `server` or `api`, from argparse's `{a,b}`, a "Commands:" table, or the usage line; else any listed command whose own help has a model and a port setting (Strata's `launch`); else a `--server` switch whose text says server, or the one the help was read with |
| Model | an option named `--model`, `--model-path`, `--model-file`, `-m` (only when its text is about a model), `--model-artifact`, `--model-dir`, `--gguf`, `--weights`, `--checkpoint`… that takes a path; an option that only takes a name (a Hub id or a size) loses to one that takes a path; helper models (draft, projector, adapter) never count; when the usage line shows `MODEL`, `[MODEL]` or `model_tag` on its own and no option says it takes a path, the model goes on its own |
| Port | `--port`, else the one option named like `--listen-port`, `--http-port`, `--api-port` (not metrics, admin, dashboard…); else an address option (`--addr`, `--bind`, `--server-bind`…) whose text shows host and port together, given `{host}:{port}` |
| Address | `--host`, else the one of `--hostname`, `--listen-ip`, `--bind-host`…; none: it listens where it does by default |
| Name apps use | `--alias`, `--served-model-name`, or `--name` when its text says the API reports it (never a container's name); none: `servedAs: "auto"` when the try saw `/v1/models` answer |
| Quiet | `--no-browser`, `--no-open`, `--skiplauncher` are added; `--open`, `--launch`, `--api-key` and the parts above go in `managed` |
| Formats | the file types the model option (or the model word) names, the shared `gguf` first, the engine's own next, `safetensors` for "safetensors" or a Hugging Face model folder |
| Featured | each role (section 28) found by itself, with the role's own label |

What no rule settles is a question in the form, with the candidates the rules found ("Which of these is the port
setting?"), and an answer must be a flag. Every flag in a draft appears in the help text it came from. Measured on the
help texts of 20 shipped engines (`test/unit/addengine-rules.test.js`): 17 get the subcommand, model, port and address the
shipped plug-in has, 14 of them with no question at all.

**Try it** shows the command (with `<a free port>`) and, once confirmed, starts it as RoundHouse starts any engine
(section 21: its environment rules, a free port, readiness on `/health` and `/v1/models`, its log), sends one tiny chat or
embedding request to `127.0.0.1:<port>`, and always stops it (the run history says "try finished", `why:
"add-engine-try"`). A try counts only for the answers it was made with. The `verified` record says which model file,
which port, how long until ready, and which route answered.

**Way 3, a project on GitHub.** `owner/name` or a github.com link. RoundHouse reads `repos/<r>`, `releases/latest`,
`releases?per_page=10` and `readme` from api.github.com (GET only, no key) and picks the download by fixed rules
(`lib/addengine/github.js`): this system and processor (file names say `win`/`windows`/`msvc`/`.exe`, `linux`/`ubuntu`/
`manylinux`, `mac`/`darwin`; `x64`/`x86_64`/`amd64`, `arm64`/`aarch64`), then the graphics: CUDA (no newer than the
driver takes: 580 or newer for CUDA 13, 525 for 12), ROCm, SYCL then OpenVINO, Vulkan, CPU; setup programs, checksums,
source archives, web pages, debug builds and older-processor builds set aside or last. The newest full release with a
download here is used, else the newest pre-release with one (llama.cpp publishes its builds so), said so. Every
candidate is listed and the person may pick another. The install is `install.auto` with a `fetch` step for that file in
the newest release whose tag looks like this one (`"tag"` for pre-releases), plus the CUDA runtime archive beside a CUDA
build when the release has one; a `python` step when the README's only way is a `pip install <name>` it recognises; a
`docker` pull of the image its README's `docker run` names. When there is no download here it says which: no releases,
a setup program, Python packages for other systems only, or Docker only. The steps are shown by the install-steps runner
before anything runs (`lib/features/updates/recipes.js`, the same words as a shipped plug-in's install) and run as an
install job into RoundHouse's runtime folder; then the programs it put there are offered, the most likely server first,
and way 2 takes over with `install.auto.exe` set to `{dir}/<the program>`. A Docker engine is not made into a plug-in yet:
the image is downloaded, and the page says so.

The `fetch` step takes `"tag"`: a pattern of release tags, pre-releases included (the newest whose tag fits and that has
the file); without it, the latest release. A file that is not an archive is put in place, not unpacked.

**The optional helper.** Where a question is open, a chat model on this computer may propose an answer
(`lib/addengine/helper.js`). It is chosen as "Explain what went wrong" chooses (one running now, the more capable first;
else one that last ran fine and fits, started only when the person says so and stopped after), named before it is asked,
and asked through RoundHouse's own `/v1` address with `X-RoundHouse-Defaults: off` and thinking off where the engine
allows. It is given only the lines of the help (and README) about that question, at most about 3,000 tokens, secrets
masked and fenced as data, and must answer `ANSWER: <the option>`; only flags that appear in that text are kept. A
proposal is a choice marked "proposed", never an answer: the try proves it and shows the command first. It never writes
install steps, addresses or paths. With no chat model it offers Qwen3 0.6B Q4_K_M (397 MB) for the person to download:
nothing under 100 MB is up to the job (the only instruction model in GGUF under 100 MB is SmolLM2 135M at 88 to 94 MB,
with an 8K context and little skill at picking one item out of a technical text; Gemma 3 270M starts at 180 MB). It can be
turned off in Settings, and everything works without it.

**Sharing.** "Save a copy to share" writes the person's plug-in, cleaned (`lib/addengine/share.js`), into a folder they
choose: the program as its name on the PATH or a path under `~`, paths in its commands as `{exe_dir}` or `{home}`, no
address but 127.0.0.1, no user name; a copy that would still hold the home folder is refused. Nothing is uploaded.

**Remove** on the card of an engine added here puts its file aside (`.removed`) and, for one installed from GitHub,
offers to move the copy RoundHouse installed to the Recycle Bin. It refuses while a model runs on it.

## 34. `videos`: how an engine makes a video

A running video model is asked at the shared address in OpenAI's shape, and RoundHouse keeps the jobs (`lib/videos.js`):

| Request | Answer |
|---|---|
| `POST /v1/videos` | JSON or a form (`multipart/form-data`): `model`, `prompt`, `seconds`, `size` (`WxH`), `input_reference` (a picture: a file in a form, or a data URL; PNG, JPEG or WebP, up to 20 MB; never a web address). Beyond OpenAI's: `fps`, `seed`, `steps` (or `num_inference_steps`), `guidance_scale` (or `cfg_scale`), `negative_prompt`, `width` with `height`. Answers at once with the video's record |
| `GET /v1/videos` | `{ object: "list", data, first_id, last_id, has_more }`, newest first; `limit` (20, at most 100), `after`, `order` |
| `GET /v1/videos/{id}` | `{ id, object: "video", model, status, progress, created_at, completed_at, expires_at, size, seconds, …, error }`; `status` is `queued`, `in_progress`, `completed` or `failed` |
| `GET /v1/videos/{id}/content` | The file, with `Range` for seeking; 409 while it is being made |
| `DELETE /v1/videos/{id}` | Cancels it, or removes the finished file. `note` says so when the engine did not confirm that it stopped |

Only the POST names a model. RoundHouse makes the id and remembers which running model and which of the engine's jobs it
stands for, so load on demand, access keys and the guards work for the POST as for any request, and the others need no
model. A network key sees only the videos it asked for, and this computer only its own: any other id is answered as one
that does not exist. RoundHouse follows a video to its end whether or not anybody asks. If the model is stopped, or its
engine ends, the video is `failed` with that reason. After RoundHouse restarts it goes on following jobs whose model
still runs. A finished file is streamed into `<data>/videos`, checked by its first bytes, and kept 7 days and 4 GB in all,
the oldest going first. The prompt is never written down. At most 8 videos wait or run per model, 32 in all (429).

**What it is asked of** is a target: a running model, or one of a person's own ComfyUI workflows (`workflow/<id>`, section
35.6), which is no running model. A feature gives the second kind (its `target` hook, docs/FEATURES.md) with `at`, plain
data that is kept with the job and finds the same place again after a restart. Everything else is the same for both: the
status, cancelling, who may see it, and the 8 per target and 32 in all.

**Who makes it.** The first of these that has one: the `videos` of the driver its plug-in names (sections 30 and 35.1, a
service's or a process's, by the rule the shared address uses for every request), the adapter's `videos`,
the plug-in's own `"videos"` block. Each is the same provider:

```
limits(target)      -> { image: 'no'|'optional'|'required', sizes?: ['WxH'], seconds?: [min,max], fps?, steps?, guidance?, seed?: bool, negative?: bool,
                         usual?, words?, ours?, offers? }
create(target, job) -> { id }            job = { prompt, negative?, size?, seconds?, fps?, seed?, steps?, guidance?, image?: { buf, type } }
status(target, id)  -> { status: 'queued'|'in_progress'|'completed'|'failed', progress?: 0..100, error?: text }
content(target, id) -> { type, stream | buf }
cancel(target, id)  -> true | false      only RoundHouse's own job
forget(target, id)                       optional: RoundHouse has the file, so the engine may drop its copy
```

A setting missing from `limits` is one the engine does not take: a request with it is refused with the reason, and the
Try page does not show it. `sizes` missing means any size; `[]` means it takes none.

The last four of `limits` say what a setting is when nobody sets it: `usual`, such as
`{ size: "832x480", seconds: 5, fps: 16, steps: 40, guidance: 5 }`; `words`, at most 60 characters on what decides a
setting whose value is not known; `ours`, the settings of `usual` RoundHouse itself fills in; `offers: { sizes }`, the
sizes the makers name for the model, where any other may be asked for too. The page shows such a value in the box with
"<engine>'s own" (or "RoundHouse asks for this") under it, sends it only once it was changed, and offers useful values
within the limits; anything can be typed. With neither, the box says "The model's own number".

An error thrown with `gone: true`
from `status` ends the job at once, one with `status: 404` after 10 seconds of the same; any other is tried again for a
minute.

**The block**, for an engine with video addresses of its own (`lib/videos/block.js`):

```json
"videos": {
  "create":  {"http": "POST /v1/videos", "as": "form"},
  "status":  {"http": "GET /v1/videos/{id}", "status": "status", "progress": "progress", "error": ["error.message"],
              "states": {"queued": ["queued"], "in_progress": ["in_progress"], "completed": ["completed"], "failed": ["failed"]}},
  "content": {"http": "GET /v1/videos/{id}/content"},
  "cancel":  {"http": "DELETE /v1/videos/{id}"},
  "names":   {"prompt": "prompt", "model": "model", "image": "input_reference", "size": "size", "seconds": "seconds"},
  "limits":  {"steps": [1, 200]},
  "picture": {"take": "optional", "as": "file"},
  "checked": "0.34.0"
}
```

- `create`: `as` is `json` or `form`; `id` the dotted path of the job's id (`id` when left out); `add` plain values the
  engine always wants; `pack` top fields sent as JSON text inside a string. `withPicture` has the same shape, for an
  engine with another address for a start picture; its `without` lists settings that address does not take.
- `status`: `states` lists the engine's own words for each state (`cancelled` too, if it has one). `progress` is a
  dotted path to a percentage, or `{ "done", "of" }`. The state is read before the HTTP status, since vLLM-Omni answers
  a failed job's record with an error status.
- `content`: the file itself, or JSON with the video at `base64`, which is decoded as it streams.
- `answer` instead of `status` and `content`, for an engine that answers in one long call: `{ "body": true }` or
  `{ "base64": "data.0.b64_json" }`. RoundHouse holds the call open and shows it as a job. Cancel closes the
  call; whether the engine stops working then is up to the engine. A RoundHouse restart loses it, and the video says so.
- `cancel`, `forget`: addresses with `{id}`. Leave out what the engine does not have.
- `names`: the engine's field for each setting it takes; a dotted name puts it inside an object. A setting not named is
  not taken. `width` and `height` instead of `size`; `frames` instead of `seconds`, sent as seconds x fps + 1, which needs
  `defaults` with both.
- `limits`: `[lowest, highest]` for `seconds`, `fps`, `steps`, `guidance`, and a list of `sizes`. Without one
  RoundHouse's own wide bounds hold (600 seconds, 120 frames per second, 1,000 steps, guidance 100).
- `picture`: `take` (`no`, `optional`, `required`), `as` (`file`, `base64`, `dataUrl`), `maxMb`.
- `usual`: a list, the most exact entry first; each setting takes the first entry that fits the model and names it:
  `{ "match"?, "size"?, "seconds"?, "fps"?, "steps"?, "guidance"?, "text"?: { "size": "…" }, "sizes"?: ["832x480"], "source" }`.
  `match` follows section 40.1 and is compared with the model's name; `source` is the makers' https page. A value outside
  the limits is not shown. `defaults` come first, since RoundHouse sends them: with `names.seconds` it may give a length
  for an engine that would otherwise make one still frame.
- `seed: "random"`: the engine uses one fixed seed when it is given none, so RoundHouse sends a random one.
- `ask`: where the running model says what it is: `http` (a GET, may name `{model}`), `value` (dotted path), and
  `picture`, what each kind means for a start picture. A model with none of these kinds is said not to make videos.
  Its `usual` may name where the same answer gives the values used when nobody sets them (as in section 31, with `seconds`
  and `fps` too); they come before the plug-in's `usual`.

A block not in this shape marks the plug-in as broken, with the reason. The shipped ones, each from the engine's source:

- **vLLM-Omni** 0.34.0 (all three): `/v1/videos`, form, jobs; steps 1 to 200, guidance 0 to 20. Asked for no
  length it makes one frame, so RoundHouse asks for 5 seconds.
- **SGLang diffusion** 1.0.0 (all three): `/v1/videos`, form, jobs; `/model_info` says whether a model needs a picture.
  Its own seed is always 42, so a random one is sent.
- **stable-diffusion.cpp** b76a6c3: `/sdcpp/v1/vid_gen` and `/sdcpp/v1/jobs/{id}`; the file is base64 inside the job. Its
  capabilities give the size, steps and guidance it was started with. Its video models come in parts, which the plug-in cannot start yet, so `sd-cpp` has no video `tasks`.
- **Lemonade** 2026.51.5: `/v1/videos`, JSON, jobs; a start picture up to 6 MB.
- **LocalAI** 5.3.0 (both): `/video`, one long call.
- **Xinference** 5.0.0 (both): `/v1/video/generations`, and `…/image` for a start picture; one long call.

**Which models.** `tasks` (section 22) `text-to-video` and `image-to-video` put an engine's models on the Try page's
Videos tab. An engine that makes pictures too tells them apart by the model (`public/features/media-kinds.js`): its
card's task, its pipeline (`_class_name` in `model_index.json`), then its name (Wan, LTX, HunyuanVideo, CogVideoX…).

## 35. ComfyUI that RoundHouse runs, and a person's own workflows

Section 30 is about a ComfyUI the person runs. This one is about a second engine, `engines/comfyui-own.json` ("ComfyUI
(RoundHouse's copy)"), which RoundHouse installs, starts and stops. The two are separate engines with separate names, and
the person's own comes first wherever a model runs on both.

### 35.1 `"driver"` on a process plug-in

A plug-in with a `command` may say `"driver": "comfyui"`: RoundHouse starts and stops the program as any engine (its
start settings, log, readiness, run history and scratch folder), and the driver (`lib/comfy`) is how it lists models and
answers requests. The gateway asks the driver at the instance's own port; apps see RoundHouse's address. A driver may
have:

| Function | What it does |
|---|---|
| `onDisk(roots)` | the models it could run, before anything is started: service entries (section 30) with `path` (full), `onDisk: true` and `cannot` or `note`. Asked only while the engine is installed |
| `prepare({ manifest, exe, model, vars, args })` | before a start: `{ files, args, notes, inst }`: files to write into `{run_dir}`, flags to add, sentences for the log, and what the instance keeps. An error it throws is the reason the start is refused |
| `learn(base)` | asked of the *person's* service when it answers: what that says that helps the copy (GETs only) |

`{data_dir}` in a `command` is RoundHouse's data folder.

### 35.2 The install

Read from ComfyUI 0.49.0 (its source and `docs/installation.md`). The portable Windows archive is not used: its own
instructions do not recommend it, and it exists for Windows only. The same steps serve the install and every update:

1. `fetch` with `"source": true`: the project's source at the release's tag (`https://github.com/<repo>/archive/refs/tags/<tag>.zip`),
   into `{dir}/{version}`. GitHub publishes no checksum for a source archive; the step says so.
2. Only where the usual PyTorch build is wrong: `"when": "nvidia<7.5"` (every NVIDIA card older than compute 7.5: Python
   3.12 with the CUDA 12.6 build) or, on Windows, `"when": "amd"` (an AMD card with its own memory and no NVIDIA card:
   AMD's own pinned build from AMD's package address).
3. `python`: everything in the release's `requirements.txt`, in `{dir}/{version}/.venv`, with `"torch": true` choosing the
   PyTorch build (NVIDIA, Intel, AMD on Linux, or processor).

`detect` proves it: in the copy's own Python it compares every line of `requirements.txt` with what is installed (missing,
or another version than an exact `==`), imports PyTorch and the other large packages, and then runs `main.py --help`. Only
when all of that ends well is the engine ready.

On a Mac it needs Apple silicon and macOS 14: the same three steps, with PyTorch's usual Mac build, which uses Metal. ComfyUI's
own guide names no oldest macOS ("any recent"); 14 is what the packages in its `requirements.txt` are built for (PyTorch
2.16 and PyAV 19, for v0.49.0). `--cpu` is added only when PyTorch finds no Metal. An Intel Mac cannot install that list:
`comfy-angle` has no build for one, and PyTorch's last is 2.2.2.

### 35.3 A start

One ComfyUI per started model, on a free port on 127.0.0.1. `--base-directory` is the run's scratch folder, so its input,
temporary and user folders are its own and go with the run; the database is in memory; no custom nodes; no browser.
Pictures are also saved in `<data>/comfyui/pictures`. Every other setting of `main.py --help` is in the window. The ones
RoundHouse keeps (`managed`): address, port, TLS and CORS; every folder and the database; the two that open a browser;
custom nodes and their manager; multi-user; and the two that print or test and exit.

ComfyUI stops at start on a computer where PyTorch finds no graphics card. RoundHouse asks PyTorch once per copy and adds
`--cpu` then, saying so in the log; with a graphics memory mode chosen as well, it refuses the start and says which
setting to take out.

### 35.4 The person's models

Nothing is copied, moved or linked. Two places are read: folders with ComfyUI's names (`checkpoints`, `diffusion_models`
or `unet`, `text_encoders` or `clip`, `vae`, `loras`…) anywhere under the library's folders, and the folders the person's
own ComfyUI names at `GET /internal/folder_paths` when it is seen running (kept in `<data>/comfyui/their-folders.json`).
A folder with `model_index.json` is a pipeline, not ComfyUI's; `custom_nodes` is never read or passed on. Depth, folders
and files are capped. For each start they are written to `{run_dir}/model-paths.yaml` and given with
`--extra-model-paths-config`, the chosen model's folder first.

Whether a model can run is worked out from those files with the templates of section 30, so a missing text encoder or VAE
gives the same exact reason before anything is started. A file both ComfyUIs have is one model in the library. RoundHouse
does not delete a model it only knows from a ComfyUI models folder.

### 35.5 A person's own workflows

The page **Your workflows** (`public/features/workflows.js`, reached from both ComfyUI cards and from Try, Images) adds,
checks, tries, edits, copies, downloads and deletes workflows. Each is one file in `<data>/comfyui/workflows`, in the
shape of section 30, so a hand-written file is listed and used the same way; one that cannot be used is listed with the
reason. A deleted file is kept beside the others as `<id>.json.removed`.

**What can be added** (`lib/comfy/workflows.js` `read`): the file ComfyUI's **Export (API)** saves; what an app posts to
`/prompt`; a file downloaded from this page; a PNG picture ComfyUI saved, whose `prompt` text entry holds the workflow it
ran. A workflow as ComfyUI's window saves it is recognised and refused with how to export the other form. At most 2 MB
and 500 nodes. Reading and saving never sends anything to ComfyUI.

**The slots** are worked out by following the links from the saving node back: the last sampler (or a "custom" one's
guider, noise and sigmas), its positive and negative texts, the size its first latent has, the model loader, a
`LoadImage`. A value that comes from a node that only holds a value is changed there. The steps of a run split over two
samplers by step numbers are left alone. The person can choose any other input of the right kind for a slot, take a slot
away, or name it (`label`). Without `match` a workflow is used only by its own name, with the model file inside it; with
`match` it is also used when a model of that folder (and name) is started.

**Its name for apps** is `workflow/<id>`: `POST /v1/images/generations`, or `/v1/images/edits` (a form with `image`,
`prompt` and the usual fields) for one with an `image` slot, or `/v1/videos` for one that makes videos (35.6). `GET /v1/models` lists them, each once, while a
ComfyUI answers. It runs
in the person's ComfyUI, or in a copy RoundHouse runs now when the first is closed or lacks something. The picture sent is
uploaded with ComfyUI's own `POST /upload/image` into `roundhouse` in its input folder, named by its contents. PNG, JPEG
and WebP, up to 32 MB; no mask.

**Check** asks `/object_info` for each node type and lists every node, model file, choice and input this ComfyUI lacks.

**Nodes that are not ComfyUI's own.** `/object_info` gives each node's `python_module`: `nodes` and `comfy_extras.*` are
ComfyUI's own, `custom_nodes.*` is somebody else's program, `comfy_api_nodes.*` sends the request to a paid online
service. A workflow with any but the first kind is refused (409, `roundhouse_workflow_approval`) until the person allows
those nodes, once, on the page. What was allowed is kept in `<data>/comfyui/approved.json` with a fingerprint of the
workflow and where each node comes from: a changed workflow, a copy, or a node from elsewhere is asked about again. This
holds for a workflow used through `match` as well.

Only the inputs a slot names are ever changed. A feature lists such names with `moreModels` (docs/FEATURES.md).

### 35.6 Videos

The ComfyUI driver has the `videos` provider of section 34 (`lib/comfy/index.js`), for templates whose `makes` is
`videos`. ComfyUI's prompt id is the job's id; `/history/<id>` and `/queue` say how it goes, so a job is followed after a
RoundHouse restart too, and `/ws` adds the progress over all of a workflow's samplers. The file is streamed from `/view`.
Cancel touches only a job whose id RoundHouse sent, or whose queue entry carries a `roundhouse-…` client id. A picture to
start from is uploaded as in 35.5. A request for a picture from such a model is refused with a pointer to `/v1/videos`.

**A person's own video workflow** is asked for with `"model": "workflow/<id>"` at `POST /v1/videos`, as JSON or a form, with
a start picture where it has a slot for one, and is offered on the Try page's Videos tab. It runs in the first ComfyUI
that has what it needs, and the job remembers which: that ComfyUI is asked how it goes, whatever is opened or closed
meanwhile, after a RoundHouse restart, and also when the workflow was deleted since. A ComfyUI of the person's that stops
answering ends the video after a minute; RoundHouse's own copy being stopped ends it at once. While it works, that copy
counts as in use. The one-time allowing of nodes that are not ComfyUI's own (35.5) holds here too, and for network keys: the
answer is 409, and it is allowed only on RoundHouse's own page on this computer, which is not offered to other devices.

A template may say more for this:

- slot `seconds` with `"frames": { "fps", "step", "plus" }`: the input holds a number of frames, sent as the nearest
  multiple of `step` plus `plus`; slot `fps`.
- `sizes`: the sizes offered, the usual one first. Without it any size within the slots' limits is taken.
- `withPicture`: what changes when a start picture is given: `add` (nodes), `set` (`[node, input, value]`), `at` (where the
  picture's name goes) and `slots` (more places for a slot's value, in the added nodes).
- `partner`: `{ "name", "why" }`, a file that is the second half of this model: it is listed with that reason instead of
  being started. A file slot's `like`: `["high", "low"]` picks the half named like the model that is started.

Shipped, each from ComfyUI's own published template (the `from` in the file names it and its version of
`workflow_templates`), with inputs checked against ComfyUI 0.49.0's node sources:

| Template | Starts from | Files beside the model |
|---|---|---|
| Wan 2.2 5B | words, or a picture | umt5_xxl, wan2.2_vae |
| Wan 2.2 14B, text to video | words | its low-noise half, umt5_xxl, wan_2.1_vae |
| Wan 2.2 14B, picture to video | a picture | its low-noise half, umt5_xxl, wan_2.1_vae |
| LTX-Video 2B 0.9 and 0.9.5 | words, or a picture | t5xxl |
| LTX-2.5 distilled, with sound | words, or a picture | its text encoder, video VAE, audio VAE and spatial upscaler x2 |

The 14B templates leave out the official switch for a 4-step LoRA, and their steps are fixed at 20 (10 for each half).
LTX-2.5 leaves out the second language model that rewrites the prompt, and its steps and strength are fixed, as the
distilled model needs. None has been run against a real ComfyUI.

## 36. `adapter`: engines whose own interface is not OpenAI's

An engine RoundHouse starts (`"kind": "process"`) may answer in a shape of its own. Its plug-in then names the part of
RoundHouse that translates:

```json
"adapter": "pocket-tts"
```

It is always a name, never code: the adapters are `lib/adapters/<name>.js`, listed in `lib/adapters/index.js`. A name
RoundHouse does not have, or an `adapter` on a service (which has `service.driver`, section 30), marks the plug-in as
broken with the reason. An engine that has OpenAI's addresses needs no adapter (WhisperLive).

The engine's own port keeps the engine's own interface, so everywhere the window shows an address for such a model it is
the shared one (`http://127.0.0.1:<RoundHouse's port>/v1`); RoundHouse's own calls (voices, transcripts) go the same way.

An adapter exports:

- `routes`: `{ "/v1/audio/speech": async ({ req, parsed, body, target, signal }) => answer }`. `target` is the running
  instance, `signal` ends when the app goes away. The answer is `{ buf, type }` or `{ json }`. A thrown error with a
  `status` below 500 is the app's to fix; any other is a 502. Another path answers 404 and names the ones it has.
- `passes`: paths the engine already answers in OpenAI's shape, which go to it unchanged.
- `voices(target)` → `{ voices, default }`; `speech`: `{ formats, speed: false }`; `cloning: true`, with
  `sampleText: true` when the words of the sample are needed.
- `videos`: `{ limits, create, status, content, cancel }`, the provider `/v1/videos` uses.

An adapter asks only the instance's own port (`lib/adapters/call.js`: capped answers, a time limit, none of the app's
headers), never passes on a web address or a path from a request, and writes nothing of a request to a log or to disk.

| Adapter | Engine and version read | Address |
| --- | --- | --- |
| `pocket-tts` | Pocket TTS 4.0.1, `pocket_tts/main.py` | `/v1/audio/speech` (always WAV; no speed) |
| `fish-speech` | Fish-Speech v3.0.0-beta, `tools/server/views.py` | `/v1/audio/speech` (mp3, wav, opus, pcm; no speed) |
| `ace-step` | ACE-Step 1.5 v0.1.8, `acestep/api/http` | `/v1/audio/music` |
| `mineru` | MinerU 4.4.6, `mineru/parser/api_server.py` | `/v1/documents` |
| `lightx2v` | LightX2V 0.6.1, `lightx2v/server` | `videos`; `/v1/images/generations` and `/edits` pass through |

**`ownModel`**: an engine that brings and downloads its own model has no file in the library. It names the model, and says
what the first start downloads, how much and from where; the start sheet shows that before Start:

```json
"ownModel": { "name": "Pocket TTS", "repo": "kyutai/pocket-tts", "note": "The first start downloads it from Hugging Face…" }
```

While the engine is installed the library lists that model (`file: ""`, `own: { engine, note }`), in the plug-in's first
format, and only that engine runs it. Use a format name of its own, such as `"ace-step"`.

**`"place": "env"`** on an option passes it as an environment variable, not an argument: its `flag` is the variable's name
in capitals. On and off become `true` and `false`; one left alone is not passed. The log says which were.

### RoundHouse's own addresses

OpenAI has none for music or documents. Both have the guards of every other `/v1` address (keys, network rules, 64 MB), and
a request that names no model goes to a running model of that kind.

**`POST /v1/audio/music`**, JSON: `prompt` (style, mood, instruments) and/or `lyrics`; optional `model`, `seconds`
(10 to 600), `seed`, `steps`, `bpm`, `language`, `response_format` (mp3, wav, flac, opus, aac). Answers the audio.

**`POST /v1/documents`**, a form with `file`, or JSON with `file` (base64) and `name`; optional `model`, `pages`
(`"1-5,8"`), `ocr` (auto, txt, ocr), `response_format` (json, markdown). `markdown` answers the text alone. `json`:

```json
{ "object": "document", "name": "letter.pdf", "format": "markdown", "text": "# …",
  "pieces": [{ "name": "images/a.jpg", "type": "image/jpeg", "data": "<base64>" }], "structure": [], "tier": "basic" }
```

`pieces` are the pictures the text points to, by the same names (at most 500 and 100 MB; `pieces_left_out` counts the
rest); `structure` is the engine's own list of the document's parts.

**`POST /v1/audio/speech`** also takes `voice_sample` (WAV, MP3, FLAC or OGG as base64, at most 15 MB) and
`voice_sample_text` for an adapter with `cloning`. The sample is held in memory for that one request. OpenAI's voice names
mean "any voice" to an engine that does not have them.

## 37. macOS

Written on 2026-12-21 from Apple's documentation, the projects' releases and their sources, and tested with stand-ins. No
engine has been installed or started by hand on a Mac yet, and the pages say so.

**The `mac` block.** Which plug-ins are offered is `platforms`; what differs is the `mac` block (section 9). On the steps
of `install.auto`, and on an entry's `mac` block in `lib/features/updates/sources.js`:

- `x64`: the reason there is no install on a Mac with an Intel processor. It is held to the same rule as `manual`.
- `macos`: the oldest macOS the project's build runs on, such as `"15"`. On an older one the install is refused with both
  versions and where to update. A version that could not be read stops nothing.
- Node made for Intel runs on Apple silicon too and then calls itself x64. RoundHouse looks at the processor, so the
  engine chosen is the one for the Mac.

**What an install never does.** Nothing runs as root and `sudo` is never used. No protection is turned off, no quarantine
mark is removed and no file is signed. Three facts this rests on:

- On Apple silicon macOS starts no arm64 program without a signature. The one a compiler adds by itself ("ad hoc") is
  enough, and programs for Intel have no such rule ([Apple, Big Sur 11.0.1 Universal Apps release
  notes](https://developer.apple.com/documentation/macos-release-notes/macos-big-sur-11_0_1-universal-apps-release-notes)).
  When a new program does not start and `codesign -v` says it is unsigned or changed, that is the reason given.
- The quarantine mark is put on a file by the program that downloads it, when that program opts in
  (`LSFileQuarantineEnabled`). Node does not, so RoundHouse's downloads carry none, as with curl. They are checked against
  the SHA-256 GitHub publishes. RoundHouse's own folder does carry it when a browser downloaded it, which is why
  `RoundHouse.command` may be refused once ([Apple's steps](https://support.apple.com/en-us/102445)).
- Until Apple's Command Line Tools are installed, `git`, `python3`, `make` and the compilers in `/usr/bin` are stand-ins
  that open a window (xcode-select(1), Technical Note TN2339). `lib/mac.js` knows their names; none is run or counted as
  found before `xcode-select -p` names a folder that has the tools.

**Steps on macOS.** `packages` knows `build-essential` and `git` (Apple's Command Line Tools: `xcode-select --install`
opens Apple's window, and the install waits up to an hour for it) and `curl` and `openssl`, which macOS has. `python`
always uses a Python that uv fetches (`UV_PYTHON_PREFERENCE=only-managed`), never one found on the Mac. `brew` installs one
Homebrew package. When Homebrew is not there, the install says so before anything runs: Homebrew's own installer asks for
the password. A `fetch` may give `asset` per processor (`{ "arm64": "…", "x64": "…" }`). An engine that comes only as a
`.dmg` or `.pkg` has none of these ways, and no engine needed one.

**The completeness check and Repair on macOS** (section 38). A program that macOS ends or refuses is asked about with
`codesign`, so the answer names a missing or broken signature instead of a crash; one made for a newer macOS or for the
other processor is said to be that. An environment is made and filled by uv from start to end (`macSteps` in
`lib/pyenv.js`), and a Repair installs uv first when it is not there. A Repair of a `brew` step uses `brew reinstall` when
Homebrew has the package, and one of a download also gives a program back its right to run.

**Pocket TTS, ACE-Step and MinerU.** Pocket TTS installs its project's own program for macOS, which needs no Python and is
published for both processors (built for macOS 11). ACE-Step 0.1.8 and MinerU 4.4.6 need Apple silicon, by their own
package lists: PyTorch's last build for Intel is 2.2.2. ACE-Step needs macOS 13 (MLX) and MinerU 14 (docvortex). ACE-Step
makes MP3 files with a program named `ffmpeg`, which its install brings on every system (section 39); WAV and FLAC need none.

**Memory.** Apple silicon has one memory. Metal lets its graphics use a part of it (`recommendedMaxWorkingSetSize`), and
Apple publishes no rule for how much. Read from Macs: two thirds up to 32 GB
([llama.cpp issue 3606](https://github.com/ggml-org/llama.cpp/issues/3606): 21845.34 MB of 32 GB), three quarters above
([whichllm pull request 224](https://github.com/Andyyyy64/whichllm/pull/224); Strata's `docs/MAC.md`: 107.5 GB of 128 GB).
`gpuShareMb` in `lib/mac.js` uses those, or the person's own `iogpu.wired_limit_mb` when it is above 0. That share is the
"graphics card" in the meters and the estimates. What is free is the rest of the share or of the whole memory, whichever is
less. The use now is read with `vm_stat` and `ioreg` (`IOAccelerator`, `PerformanceStatistics`, which Apple does not
document: a value that is missing is left out).

**Processes and ports.** `ps` and `lsof` in place of `/proc`; only the person's own programs are listed. A folder that a
program runs from can be renamed on macOS, so old copies of an engine are kept when `ps` lists a program from it, or cannot
be read.

**Start at sign-in** is a launch agent, `~/Library/LaunchAgents/io.roundhouse.start.plist`, that runs `RoundHouse.command`
once (`RunAtLoad`) and leaves what it started alone (`AbandonProcessGroup`, launchd.plist(5)).

**Offered with a reason:** Crane (compiled with Rust), PolyStrata and Speedy (their own `setup.sh` asks questions in a
terminal), RamaLama (needs a Podman virtual machine set up by hand).

**Not offered, and why:**

- exo answers in OpenAI's shape at `/v1/chat/completions` on port 52415, but breaks "local addresses only": its address is
  fixed at `0.0.0.0` in `src/exo/api/listening_socket.py`, with no option to change it, and by default it joins every other
  exo on the network. Its ready-made build is a menu-bar app in a `.dmg` that asks for access to the local network. It can
  come in when it has an option for its address.
- vLLM publishes no ready-made packages for Apple silicon, only a build from source. fastllm's own steps are for Linux and
  Windows, and its package is for Linux. LitGPT, Infinity and TabbyAPI name no Mac in the documentation that was read.
- Engines that need an NVIDIA card, and the plug-ins that run in a container: Docker Desktop passes a graphics card to
  containers on Windows only ([Docker's GPU page](https://docs.docker.com/desktop/features/gpu/)). Docker Model Runner is
  offered, because on a Mac its engine does not run in a container.

## 38. An install proves itself complete

"Its files are there" is not "it is installed". An install, an update, a switch back and a repair are done only when the
installed program itself has run; an engine that cannot run is never shown as ready, picked or started, and says which
part is missing (`lib/installcheck.js`).

**The check.** One per plug-in, the first of these it has, so most plug-ins write nothing:

| | What runs | Good when |
|---|---|---|
| 1 | `"complete": { "command": [...], "timeoutSec" }` | exit 0. For an engine whose help and version RoundHouse does not read. With `"container": "<name>"` the command runs in a throw-away container of the image that container was made from |
| 2 | its first `help` (default `--help`) | exit 0, or any exit code when it lists settings; else its `version` answers |
| 3 | `version` | exit 0 |
| 4 | `detect`, when it runs or imports the program | exit 0 |

A `detect` or `complete` that only looks for files, or asks `find_spec`, does not count
(`test/unit/installcheck-plugins.test.js` holds every installable plug-in, on every system, to this). A check never loads
a model, opens a window or downloads: a `docker run` in one has `--pull never`. Times: 25 s for a page (120 s for Docker,
or `helpTimeoutSec`), at least 5 minutes for an install. A service with `attach` has none: RoundHouse does not install it.

**The answer** is `ok`, `broken` (a package or library is missing, a Windows code such as 0xC0000135, a crash, a Python
error, an image that is not there, a file that is no program) or `unsure` (too slow, Docker off, the graphics card, the
network or a permission, an exit code that says nothing). Only `broken` blocks. A copy that has run a model before
(`lib/proof.js`) is never blocked: it gets a warning. Answers are kept in `<data>/install-checks.json` by the program's
stamp (size and time, its packages folder, the requirements files) so pages run nothing twice: a good one for 30 days (one
day for Docker and WSL, which have no stamp), any other for 10 minutes. The help run is shared with the reading of settings.

**Python.** For an environment made for the engine (it has a `pyvenv.cfg`; never the computer's own Python) two more
questions, which on a page are only a warning: which packages of the project's own requirements file are not installed (the
files the plug-in's `python` step names after `-r`, else `requirements.txt` beside the environment; for a server with
`engineDir` and no such file, the names in the step), and what `pip check` says. An install fails when its own list is
not all there. `pip check` never fails anything: it cannot know whether a package is used, and it says nothing of one
that was never asked for.

**States.** `GET /api/engines` gives `incomplete` (with `found: false`, `problem: "Installed, but not complete: the
package jinja2 is missing."` and `repair`), `warning` (usable, with something to say) and `verifying` (the first check is
still running: not called broken, and a start waits up to 30 s for it).

**Installs.** The `python` step installs everything the server needs to start, from the project's own list; a `window`
belongs in `models` and only adds models. A soft step that failed, and a window that was closed (also while RoundHouse was
not running), end in a stated result. A new version is checked before RoundHouse switches to it; the old one stays in use
when it fails. "Use previous version" checks the old copy first.

**What it needs of the computer** is looked at before the first download: `"driver": 580` (the oldest NVIDIA driver) and
`"needs": ["vc"]` (the Visual C++ runtime, installed as the first step when it is not there; a `python` step with
`torch` asks for it by itself) in `install.auto` or `sources.js`, on Windows in `lib/needs.js` and on Linux in
`lib/linux.js`; and Docker, WSL, winget, git and uv for the steps that use them.

**Repair** (`lib/features/updates/repair.js`, `POST /api/engines/<id>/repair`; `{ "dry": true }` gives the plan the dialog
shows). An environment that is missing is made (`lib/pyenv.js`); one that lacks packages gets them, in place, by the
plug-in's own `python` steps; a downloaded program is downloaded again in the same release, and files that are missing or
damaged are put back; anything else runs its install steps again, without windows and model steps. Settings files that are
there and models are never touched, it refuses while a model runs, and the engine is checked again after. Only a copy
RoundHouse installed is changed: one in its runtime folder, one with its marker, or one in `<data>/updates/installed.json`
(written since this section). For any other the dialog shows the command to run.

**When a start fails** for a missing package or library, the failed card and "Explain what went wrong" say that the install
is incomplete and offer the same Repair (`missingIn` reads the log the same way as a check).

### Update all

**Update all** in the head of the Engines page (`lib/features/updates/all.js`) updates every installed engine with a newer version, one
after the other, each through the plan, checks and switch of its own Update button. It asks once, with the list, the sizes known
and what is left out: an engine updated outside RoundHouse, one that needs a line in a terminal or asks something, and one the
person went back from. An engine with a running model is left out unless the person ticks that its models may be stopped. One that
fails keeps its old version, and the next goes on. "Stop after this one" lets the one under way finish. `GET /api/updates/all`
gives the list, `POST` begins (`{ "stop": true }` for running models), `/halt` and `/clear`; `features.updates.all` in the
status says how it goes. Meanwhile every engine's own Update and Use previous version is off, and `POST /api/updates/install` and
`/previous` answer 409 for an installed engine. The page shows which engine it is at, a bar with a part for each engine, and a line
for each with its state (waiting, the step or download it is at, updated, failed, left out); the sidebar says "2/7" on every page.

## 39. `ffmpeg`: engines that call FFmpeg

Engines that read or make sound and video often run programs named `ffmpeg` and `ffprobe`, and few bring them. A plug-in
that needs them says what does not work without them (`lib/media.js`):

```json
"ffmpeg": { "for": "MP4 videos" }
```

`for` is up to 120 characters and ends the sentence "it needs them for …". A system's own block may have another. With
`"libraries": true` the engine loads FFmpeg's libraries instead of running its programs (Basalt).

- **The install** brings both programs, as steps after its own, when the computer does not have both on its PATH. They go
  into `<runtime>/ffmpeg/<version>`, one copy for every engine, and are run once. The files are written in `lib/media.js`
  with their size and SHA-256, so nothing is looked up: gyan.dev's shared build 9.1 on Windows, ffmpeg-static b6.1.1 on
  macOS and Linux. No password is asked. Updates bring them too.
- **A start**, a service's start and the helper commands get that folder first on their PATH.
- **The check** (section 38) runs both. An install without them fails; an engine that is there and lost them still runs,
  with a warning and Repair. Repair brings only FFmpeg, also for a copy the person installed, which is not changed.
- **In WSL** the plug-in has a `wsl` step as root that installs the distribution's `ffmpeg`; it is asked there after an
  install. **In Docker** the image brings it.
- **Libraries on Linux** come from the distribution (`"packages": ["ffmpeg-libs"]`: `ffmpeg` with apt and pacman,
  `ffmpeg-free` with dnf), and that can ask for the password. On Windows the shared build holds them.

Not covered: Opus and AAC from ACE-Step, whose PyTorch needs the libraries (its plug-in says so).

## 40. Ready-made presets

Every engine with settings at start has four ready-made presets, for every model, whether or not anybody wrote anything
about them in its plug-in:

| id | name in the window | what it is |
| --- | --- | --- |
| `recommended` | Creator's recommendation | what the engine's makers publish as recommended, with the page, and the sampling numbers the model's makers ship beside the model |
| `maximum` | Maximum | the most the engine and the model can do, whether it fits or not |
| `minimum` | Minimum | the lightest that still answers a chat |
| `best` | Best for this computer | worked out from the model, the engine, this computer and the memory that is free at that moment |

### 40.1 The plug-in field "presets"

```json
"presets": {
  "recommended": { "values": { "--flag": 4 }, "source": "https://…", "checked": "2026-12-21", "say": "One plain sentence." },
  "maximum": { "values": { "--flag": 8, "--other": null }, "say": "One plain sentence." },
  "minimum": { "values": { "--flag": 1 } },
  "best": { "values": { "--flag": { "of": "cpu.cores", "max": 16 } }, "offload": "layers", "reserve": "none" }
}
```

RoundHouse fills the settings that have a role (section 28) by itself for every engine. A plug-in lists only its other
settings, or a role's where the ordinary rule would give a value the engine refuses.

- A value is a text, a number, `true`, `false`, or `{ "of": …, "times"?, "min"?, "max"? }`, where `of` is one of
  `model.context`, `model.layers`, `cpu.cores`, `cpu.threads`, `gpu.count` and `context` (the context length this preset
  arrived at). `null` leaves the setting alone in this preset, also one RoundHouse would have filled.
- `recommended` has `values` with `source` (an https page of the makers) and `checked` (the day it was read), or `why`: one
  sentence saying the makers publish none. A recommendation is never made up.
- `recommended.models` is advice for one model, on top of the general values: a list of
  `{ "match", "card"?: { "min"?, "max"? }, "values", "source", "say"?, "checked"? }`. The first entry that fits is used.
  `match` is a pattern (at most 120 characters, lower case) looked for in the model's name, file name and repository name; a
  repeat of a group that itself repeats or has a choice in it, look-around and back-references are refused, since they
  could take very long. `card` is the graphics memory of the computer in GB. With only `models`, `why` stays and is shown for
  every other model.
- `cardNames` (beside the four) lists how a model's page writes this engine's start command, such as `["vllm serve"]`, when
  that is not the program, module or image of its own `command`.
- `best.offload` says what the engine does with a model larger than the graphics card: `auto` (it fits the model itself),
  `layers`, `experts` (of a mixture-of-experts model), or `none`. Left out: `layers` when it has the `gpuLayers` role, else
  `none`, and the window says RoundHouse is not sure.
- `best.disk: true`, beside `"offload": "auto"`, is for an engine that by design reads from the disk, while it answers, what
  fits neither on the card nor in main memory (the Strata family, Basalt). Such a model is called very slow, not one that
  will probably not start. An engine with `--load-mode` or `--no-mmap` needs no mark: it maps the file into memory.
- `best.reserve` is `share` for an engine that sets aside a share of the graphics card at start. Left out: `share` when it
  has the `gpuMemory` role.
- `say` is one plain sentence shown with the preset.

A preset never sets an address, a port, a key, a name, logging, telemetry, a file or folder, a licence, anything that
lowers security or runs code that comes with a model, or anything the engine's own help calls experimental, unsafe or
deprecated (`forbidden` in `lib/startpresets/field.js`). A plug-in that tries is refused with the reason. "Edit plug-in"
gives the same reasons before it saves, and also checks each flag and value against the engine's own list of settings
once RoundHouse has read it.

### 40.2 What each preset sets

`lib/startpresets.js` works the four out from the plug-in, the engine's own list of settings, the model and what is free. It
is a pure module; `lib/features/startpresets.js` gathers what it needs. The first three leave alone what they do not name.

- **Creator's recommendation**: for one setting, the first of these that says something: the start command on the model's own
  page (40.4), the entry of `recommended.models` for this model, the answer settings the model's makers ship with it
  (`generation_config.json`, or `general.sampling.*` in a GGUF file), the plug-in's general `values`, a recommendation the
  engine's own help states ("recommended: 4"; only when the plug-in has no `recommended`), and else the engine's default.
- **Maximum**: the whole context the model was trained for, every layer on the graphics card, full-precision cache, no
  thinking limit, switches that only make it faster, and the highest known value of every other setting where more means
  something (section 43). It is never blocked: the row says what it needs and what is free.
- **Minimum**: a context of 2,048 (or the model's own limit when lower), one request at a time, the smallest cache format,
  small batches, no draft model, and the lowest known value that still does the job for the others (section 43). Where the
  model runs stays the engine's own choice.
- **Best for this computer**: 40.3, and for a picture or video model 43.4.

### 40.3 "Best for this computer"

`lib/fit.js` decides, and the sum of the memory a model needs is `public/features/estimate-sum.js`, the same one the
window's estimate uses. In this order: it starts; the whole model is on the graphics card; the context reaches 8K, then as
much as fits, up to what the model was trained for; the cache stays in full precision, and is 8-bit only when that is what
reaches 32K. 4-bit is never chosen. When the model does not fit wholly on the card, the 8-bit type its makers advise for this
model (their entry in `recommended.models`, or the model's page) is used, since a smaller cache leaves more of the model there.
A cache type set by hand wins over all of this (40.5), 4-bit too, so the context is counted with that one.

- It counts on 95% of the free graphics memory (90% of the free main memory), less about 0.8 GB for working memory.
- Too big for the card: the engine's own fitting (`best.offload` `auto`), else layers or experts in main memory, else the row
  says that it does not fit and what size would.
- An engine that fits a model larger than the card itself gets a context of up to 32K instead of 8K, when that takes no more
  than a tenth of the free graphics memory.
- The memory line says what the engine does. A context nobody set is shortened by an engine with `--fit` and `--fit-ctx`
  (llama.cpp), so the line counts the shortened one and names it. "It will probably not start" is only for weights or a
  chosen context that fit nowhere the engine can put them, or for all layers forced onto a card that is too small.
- An engine with a settings file per model (section 27: PolyStrata, Project Maya) counts the context written there under
  the key `context`, and the cache type under `kv`. Before that setup the line says the context comes on top.
- A setting a service keeps for all its models (section 28: Ollama's `OLLAMA_CONTEXT_LENGTH`) is not set; the row says which
  value would fit and where to set it.
- A `.basalt` file tells its own shape (`lib/basaltfile.js`): its first 64 KB and its `meta` section are read, never the
  weights. Each model takes its own values of `--kv`, known by the architecture in the file; for one that is not in that
  list `--kv` is left alone. Bytes that never go into memory together (the per-layer embedding table, the picture reader)
  are not counted.
- An engine that sets aside a share of the card gets a share worked out from what is free, at most 0.9.
- Load on demand uses the same sum to decide whether a model has room beside the idle ones it started (`needs` in
  `lib/startpresets.js`), so a model with this preset is not squeezed in beside one that could go.
- Threads are the processor's physical cores. Requests at once is 1, unless the engine shares one cache between requests.
- Without a graphics card it can use, the context stops at 32K, since a longer one is slow there. On a Mac the limit is the
  part of the shared memory the graphics may use (section 37). An AMD or Intel card tells no program what is free, so
  90% of its size is counted on.
- Past runs of the same model on the same engine correct the sum, only upwards: a run that took more than the sum said adds
  the difference; one that ran out of memory keeps the next context at three quarters of it, until it has worked since.
- A model whose shape cannot be read gets only what can be known, and the row says what is left out.

### 40.4 The model's own page

A model that came from Hugging Face has a page with, often, the exact command to start it. RoundHouse reads that page
without any AI (`lib/startpresets/card.js`): the `README.md` beside the model, else the one of its repository, at most
512 KB, kept for a week in `cards/` of the data folder. It waits for it at most 2.5 seconds; offline is fine. Only code
blocks are looked at, only a command that starts this engine (its program, module or image, or `cardNames`), only settings
the engine lists, only values they take, and never a kind 40.1 forbids. KTransformers is started
through SGLang's own command: one with a `--kt-` setting is KTransformers', one without is SGLang's. The window says "From the model's page" and links
it. The text is never run, shown or passed on.

### 40.5 How a choice is kept

Choosing fills the sheet; nothing is saved or started. Save and Start send `"preset": { "id", "shown", "level" }` beside the
values (`shown`: what of them came from the preset; `{ "id": null }`: none any more). The choice is kept by its name beside
the values set by hand, in `config.defaults[engine]` and `config.launches["engine::model"]`:

- `preset`: one of the four, or on a model `"own"`, which holds against the engine's choice;
- `left`: settings of the preset the person emptied; `values` holds only what was set by hand.

The preset is worked out again at every start, so "Best for this computer" follows the memory that is free at that moment,
also when an app asks for the model by name, with the computer, or in a comparison or a test. A value set by hand always
wins. Chosen for an engine, a preset lies under everything else and is worked out per model; chosen for a model, it lies
over the engine's startup settings and the model's shared ones. A person's own saved preset (section 26) is used as it is.
Without a choice nothing changes: a start is what it was before this section.

`GET /api/engines/<id>/presets?model=<id>&running=<instance>` gives
`{ presets: [{ id, label, say, values, from, depends, rules, memory, source, fill }], keeps, chosen, engineChoice, model }`.
`depends` names, when no model is given, the settings that are worked out for each model. `running` counts that instance's
memory as free, for Change settings. An engine without start settings gives an empty list.

Without a model, each preset also has `each`: `{ "<flag>": [{ id, name, value }] }`, what the settings it leaves empty become
for the models here. In an engine's Start settings such a box shows that number (or the lowest to the highest) in place of
the engine's own default, with every model's number under it. It asks no website and stops after two seconds.

For tests, `ROUNDHOUSE_MEMORY` names a JSON file, read each time, with the `gpus` and `ram` to pretend, and
`ROUNDHOUSE_HF_CARDS` a server on 127.0.0.1 that answers for the model pages.

## 41. Values offered for a setting

Every setting that takes a number offers values from its lowest to its highest, in sensible steps, in a drop-down beside
its box: in the start sheet, an engine's startup settings, a model's Settings, Change settings, How it answers and
Compare. `lib/ranges.js` makes them on the server, so every place shows the same ones. Any value can still be typed.

**The rules.** The lowest and highest come from the first of these that knows:

| `range.from` | Where it comes from |
| --- | --- |
| `plugin` | the plug-in's `ranges` (below) |
| `choices` | the setting's own choices; it stays a list to choose from |
| `help` | a limit the engine's help states: `<0...100>`, `(1-64)`, `(default: 300; 0..=3600)`, `in range [0;1)`, `must be at least 4` |
| `model`, `computer` | the chosen model (context length, layers) or this computer (processor threads, graphics cards, memory) |
| `name` | what the setting is by its name (`lib/typical.js`) |
| `common` | the kind of number and the default only. The list says "Common values"; they are never called limits |

A model or computer end also lowers a higher one from the plug-in or the help. A number that merely stands in a help text
is not a limit ("fits a 12-16 GB card", "up to 8 at a time"); a range the default does not fit is not used. When in doubt
the next rule decides.

**The steps.** About 6 to 14: doubling for sizes, even steps for shares, whole numbers for small counts, times in words.
Context length keeps its finer steps. The lowest, the highest, the engine's default (marked) and the plug-in's own
`suggest` values are always among them, and the window adds the value set now. A value that stands for something ("-1, no
limit") comes with its meaning, apart from the others. An engine that writes sizes as `32K` or `4G` is offered them so.

**Past a limit.** The value is kept and used; a short line under the box says which limit it passes and whose it is.

**The plug-in's field.** Only what the engine documents, one entry for each flag, every key optional:

```json
"ranges": {
  "--parallel": { "min": 1, "max": 64 },
  "--threads": { "min": 1, "max": { "of": "cpu.threads" } },
  "--batch": { "min": 32, "max": { "of": "context", "times": 0.5, "max": 8192 }, "step": 32, "unit": "tokens" },
  "--predict": { "min": 1, "special": { "-1": "no limit" } },
  "--level": { "values": [0, 1, 2, 3] }
}
```

`of` is `model.context`, `model.layers`, `cpu.cores`, `cpu.threads`, `gpu.count` or `context` (the length chosen), with
`times`, `min` and `max`. While what it depends on is not known, its own `max` is used, else the next rule. `unit` is
`tokens`, `GB`, `MB`, `seconds`, `share`, `layers` or `threads`. A mistake is explained when the plug-in is saved.
`cpu.cores` is the number of real cores, `cpu.threads` what the system counts, which is more where a core runs two
threads. The system is asked once (`lib/hardware.js`: `cpu.physical`, and `cpu.fast` where it mixes fast and slow
cores). Where it does not say, half the threads stand in for the real cores, and the window says "usually".

**Ports** start with the engine's own, then the usual others; the one RoundHouse itself uses is left out.

**The answer.** `GET /api/engines/<id>/options?model=<id>` gives each such option `typical`, a list of
`[value, note, "special"?]`, and `range`: `from`, `min` and `max` with `minFrom` and `maxFrom` (only for known limits),
`minOpen` and `maxOpen` (the end itself is not allowed), `unit`, `default`, `special` and `common`.

**An engine just added** needs nothing written: rules 2 to 6 give its values from its own help. Words, lists, paths, names
and token ids get none. `test/unit/ranges-report.test.js` walks every recorded help and every plug-in; with
`RANGES_REPORT=1` it prints the count for each rule and the settings that only got common values.

## 42. What a setting is when nobody sets it

No box in a settings sheet is empty, and none says only "Default". Every setting shows what the engine uses when nobody
sets it, in every place that lists settings: the start sheet, an engine's Start settings, a model's Settings and Change
settings.

**In the window.**
- A value RoundHouse knows is in the box itself, or is the chosen entry of the list, with "<engine>'s default" under it.
- What is only known in words stands in the box in grey: "The model's own, else 8,192", "All free graphics memory",
  "Not used", "Same folder as the model".
- A switch shows on or off, never a third position called Default.
- Where the engine's makers say nothing, it says so: "<engine> does not say".
- Such a value is shown, never saved and never passed to the engine, so an engine's update may still change its default.
  Changing the box sets it; emptying the box, or Clear, brings the usual value back. Choosing the usual value where the
  engine's startup settings or the model's own say something else does set it.

**The answer.** `GET /api/engines/<id>/options?model=<id>` gives every option `usual`:
`{ "value"?, "text", "from", "url"? }`. `value` is there only when it is exactly what the engine would use and the setting
takes it. `text` is at most 60 characters and always there. `from` is the first of these that knows:

| `from` | Where it comes from |
| --- | --- |
| `model` | the chosen model: an entry of the plug-in's `usual.models`, or what the model's makers ship with it, for a setting whose help says the model file decides |
| `plugin` | the plug-in's `usual` (below), for the version it was read from |
| `help` | the engine's own help: a plain default, or its words ("default: the model's own budget, else 8192") |
| `kind` | what follows from the kind of setting: a switch without an off form is off, a file nobody names is not used |
| `none` | nobody says |

The help of the installed engine wins over the plug-in when it gives a plain value, since it is about the version here.

**The plug-in's field.** For what the engine's help leaves out, from the makers' own page or source:

```json
"usual": {
  "--steps": { "value": 20, "source": "https://…" },
  "--video-steps": { "text": "The model's own number of steps", "models": [{ "match": "minimax[-_]?h3", "value": 20 }], "source": "https://…" },
  "--vae": { "text": "The one inside the model", "source": "https://…" }
}
```

`match` follows the rules of section 40.1. A mistake is explained when the plug-in is saved. A `value` on a text or a path
fills the box as it is, a word such as `auto` too; on a number or a list only when the setting is known to take it, else it
is shown in words. On a featured setting whose kind nothing else tells (section 26), a number or true/false tells it, so
the setting can be set; write such a value as a number or as `true`/`false`, and only for what is really a switch.

A help that prints Python's `None` with no word on what it means shows "Not set". `test/unit/usual-report.test.js` walks
every plug-in and every recorded help; with `USUAL_REPORT=1` it prints how many settings of each engine nobody says
anything about, which is what a plug-in's `usual` can fill in.

## 43. What the presets reach

Maximum and Minimum move every setting where more or less means that the engine does more, or does it better, at the cost of
memory or time. `lib/startpresets/reach.js` finds them in the engine's own list of settings, so an engine somebody just added
gets the same. The settings with a role (section 28) keep their own rules (40.2), and the plug-in's `presets` values win over
everything here; `null` still leaves a setting alone.

### 43.1 Which settings

By what a setting means, from its name and its help. Never because it is a number.

| Meaning | Such as |
| --- | --- |
| size of a picture or video | `--width`, `--video-height`, a `--resolution` with a list |
| frames, frames per second, steps, seconds of video or music | `--video-frames`, `--fps`, `--steps`, `--duration` |
| pictures or videos in one request | `--image-max-n`, `--batch-count` |
| detail read from a picture or video | `--image-max-tokens`, `--visionmaxres`, `--video-max-tokens` |
| length of a sound clip, longest answer | `--speech-max-clip-seconds`, `--max-tokens`, `--predict` |
| requests at once, where each does not take a context of its own | `--speech-max-sessions`, `--concurrency` |
| main memory for conversations it keeps | `--cache-ram`, `--conversation-cache-mib` |
| batch sizes, readings tried at once | `--ubatch-size`, `--beam-size` |
| precision, on an engine that does not chat | `--dtype` with a list |
| an ability that can be turned on or off | `--vision`, `--no-audio`, `--language-model-only` |

Everything else is left alone: ports, seeds, temperatures and other matters of taste, timeouts, intervals, logs, tests,
drafting, queues, and what 40.1 forbids. Also left alone is a setting whose help says that it needs another one, cannot stand
beside one, should stay unset, or that a wrong value stops the start. Width and height are set together or not at all. Settings
for making pictures or video are not set for a chat model. FPS that only changes the playback speed is not touched.

### 43.2 Maximum

- The highest value, only when it is known: from the plug-in's `ranges`, the help, the model, this computer or the setting's
  own list (`maxFrom`, section 41), or a value the engine says means "no limit". Common values are no limit, so there the
  setting is left.
- Where an engine that makes pictures or video names no such limit, the row says for which of those settings.
- Requests at once stays as in section 40 on an engine with a context length: each request may take a context of its own.
- Main memory for kept conversations: half of the computer's memory in whole GB, divided over the settings of that kind, also
  where the engine would allow all of it or has a value for "no limit". All of it would leave none for the model and the
  computer. Memory the engine takes whole at its start, a cache on the disk and one on the graphics card are left alone.
- An answer limited only by the context gets half of it, so the question still fits.
- An ability is turned on only where the makers say the setting is for the models that have it.

### 43.3 Minimum

- The lowest known value that still does the job. A picture or video is at least 256 pixels on each side, 16 frames and 8
  frames per second, and gets at least half of the engine's own number of steps. Batches go to a quarter of the default. A
  default that is lower already stays.
- 0 is used only where it means off, for the memory of kept conversations. Where another setting says it needs that memory, it
  is left alone.
- Reading pictures and sound is turned off for a chat model. Making them never is.
- A limit under which work is turned away stays, and so does the longest answer: the short context already ends it, and a lower
  one could stop a model while it still thinks.

For a chosen picture or video model whose own size, frames or steps are known (section 42), Maximum never goes below that
number and Minimum never above it, whatever the plug-in's `presets` say. The setting is then left alone, and the row says so.

### 43.4 Best for this computer, for a picture or video model

What such a model needs in memory cannot be worked out. It gets the engine makers' own numbers for that model
(`recommended.models`, 40.1) where there are any; else the settings keep the engine's own values. The row says which. The
plug-in's `best.values` still win. The creator's recommendation is what it was: nothing is made up.

### 43.5 What a person sees

The row says how many settings the preset sets, and that the others keep the engine's own values. The memory line adds what
kept conversations may take. In the settings for every model, what does not depend on the model is filled in at once; the rest
is in `depends` and `each` (40.5), which on an engine that makes pictures, video or sound also counts those models.

`node scripts/presets-report.js <options.json> --full all` prints what each preset sets for every engine, to read through after
a change; with `tests` in place of the file it uses the plug-ins' own settings.

### 43.6 A value that cannot stand beside another setting

Some engines refuse to start when two settings are given together, and the person may have set the other one. A preset's
entry in the plug-in says so with `unless`, in any of the four:

```json
"maximum": { "values": {}, "unless": { "--conversation-cache-mib": ["--kv-disk"] } }
```

- It holds for the preset's value whether the plug-in or a general rule gave it.
- When a setting in the list is switched on, under any of its names, the preset leaves its own value out. Off, no, none, false,
  disabled and 0 are not switched on. It counts wherever it was set: in this start, for the model, in its shared load settings, in the engine's
  startup settings, or in the extra arguments, also when this copy of the engine does not list it.
- The setting left out keeps the engine's own value. One the person set by hand is never touched, so two that were both set by
  hand are both sent.
- Every way of starting does this (`beside` in `lib/startsettings.js`), and so does a restart from Change settings. The sheet
  follows while the person types (`makeRoom` in `public/features/start-presets.js`): the value goes, and comes back when the
  other setting does. The row says which was left out and because of what.
- The check refuses an empty list, a name that is no setting, a setting that rules itself out, and one the same preset sets.
- `GET /api/engines/<id>/presets` gives it as `unless: [{ flag, names, label }]`, with every name of the settings in the way.

## 44. `does`: the kinds an engine is listed under

```json
"does": {
  "chat": "https://github.com/o/r/blob/<commit>/docs/server.md#L12",
  "sees": "https://github.com/o/r/blob/<commit>/docs/vision.md#L3",
  "live": { "source": "https://…", "note": "RoundHouse has not tried live voice with it yet." }
}
```

The Engines page and both parts of the Models page have one row of buttons for what a thing can do. An engine or a model is
under every kind it can do and under no other. The list is in `public/features/kinds.js`, for the window and the server:

| Kind | Button | An engine has it when |
|---|---|---|
| `chat` | Chat | it answers chat requests with text |
| `sees` | Sees pictures | its chat takes pictures, with a model that can |
| `hears` | Hears you | its chat takes sound itself, with a model that can |
| `live` | Live voice | the model hears and speaks by itself in one going connection at `/v1/realtime`, all the time or in turns. Speech to text, chat and text to speech in a row are not that |
| `stt` | Speech to text | it writes down recordings |
| `tts` | Text to speech | it reads text aloud |
| `pictures`, `video`, `music` | Makes pictures, Makes video, Makes music | it makes them |
| `documents` | Reads documents | turning documents into text is what it is for |
| `embeddings` | Embeddings | it gives embeddings or reranks |

- **Only what works through RoundHouse counts.** What the engine can do in a way the plug-in cannot start is left out: sd.cpp
  makes videos, but its video models come in parts the plug-in does not start.
- Each kind names the page of the engine's makers that shows it, an `https` address: a file at a fixed commit where there is one.
  `note` is one sentence said under the engine's line while that kind is shown.
- Without `does` the kinds follow from `tasks` (section 22), and with neither it is `chat`. `does` replaces both and changes
  nothing else: `tasks` still decides where a model of the engine is tried. A shipped plug-in needs `does` unless its `tasks`
  are all for models that do not chat (`test/unit/kinds.test.js`).
- `GET /api/engines` gives `kinds` and `kindNotes`; `GET /api/library` gives each model's `kinds`.

**A model's kinds** come from its card's task, its files, its architecture and its name. It sees or hears when its
`config.json` has a `vision_config` or an `audio_config`, when its GGUF holds those layers, or when the picture reader found for
it says so (`clip.has_vision_encoder`, `clip.has_audio_encoder`); a reader that is only a guess does not count. The model an
engine brings itself has the engine's kinds. An add-on file has none, and is under Everything only.

**Discover** asks the sites for the chosen kind (`TASKS` in `lib/hub.js`). Where a site has no one word for it, it is asked by
the tag the makers use (`full-duplex` for live voice, `ocr` for documents) or twice, with the answers put together.
