# Switchboard

One place to start any local model on any engine, on this computer.

Open it from the **Switchboard** shortcut on the desktop, or run `Switchboard.cmd` in this folder. On Linux, see
[On Linux](#on-linux).
It needs Node.js and nothing else: there is nothing to install or build.

## What it does

- **Models.** One library, read in place from the folders you list in Settings. It understands plain folders, the
  Hugging Face cache, Ollama's store and LM Studio's folders, so every engine uses the same file and nothing is
  downloaded twice. Scanning only reads names and sizes. It never moves, changes or deletes a file.
  The one exception is the Delete model button on a model's own sheet, which permanently deletes that model after
  showing which files will go and asking you to confirm.
- **Engines.** Each engine is one small file in `engines/`. Its options are read from the program's own `--help`,
  so the settings screen always matches the version you have installed.
- **Start.** Pick a model, pick an engine that runs its format, adjust what you want, press Start. Switchboard
  remembers the settings you used for that model and engine.
- **Use.** Chat in the app, or point any OpenAI-compatible app at `http://127.0.0.1:7777/v1`. That one address
  reaches every running model: the `model` name in the request chooses which. Each model also has its own address,
  shown on the Running page.

It listens on this computer only.

## Adding an engine

Engines page, **Add an engine**, choose the engine's program. Switchboard runs its `--help`, drafts the plug-in file
and shows it to you to adjust. A plug-in file looks like this:

```json
{
  "id": "llama-cpp",
  "name": "llama.cpp",
  "tagline": "GGUF models on the GPU, the CPU or both",
  "formats": ["gguf"],
  "executable": { "env": ["LLAMA_SERVER"], "candidates": ["llama-server"] },
  "command": ["{exe}", "--model", "{model}", "--host", "{host}", "--port", "{port}", "--alias", "{alias}"],
  "help": [["--help"]],
  "managed": ["--model", "--port", "--host", "--alias"],
  "ready": { "path": "/health" },
  "featured": [{ "flag": "--ctx-size", "label": "Context length", "hint": "Shown under the setting." }]
}
```

| Field | Meaning |
|---|---|
| `formats` | File extensions the engine runs. `safetensors` means a Hugging Face model folder. A new extension is picked up by the library automatically. |
| `executable` | Where to look for the program: environment variables first, then each candidate (a full path, or a name on the PATH). The location set on the Engines page wins over both. |
| `command` | How to start it, one part per item. Switchboard fills in `{exe}`, `{exe_dir}`, `{model}`, `{model_dir}`, `{model_name}`, `{port}`, `{host}` and `{alias}`, and also `{model_file}` (the file name), `{model_wsl}` and `{model_dir_wsl}` (`E:\a\b` as `/mnt/e/a/b`), `{model_repo}`, `{home}` and `{id}` (unique per start). The item `{options:before}` marks where options with `"place": "before"` go. |
| `cwd` | Optional folder to start it in. |
| `help` | The commands that print the options. Several are merged. `[]` reads none. |
| `options` | Optional settings the help text cannot provide, in the same shape the help parser makes (`flag`, `type`, `choices`, `default`, `desc`, `section`, `place`). They win over a parsed option with the same flag. |
| `managed` | Options Switchboard sets itself, hidden from the settings screen. |
| `ready` | The address that answers once the model has loaded. |
| `featured` | Options shown first, with a plain name and a hint. Everything else is under All options. |
| `env` | Optional environment variables for the engine. |
| `install` | Optional. For engines not on this computer: `url`, a one-sentence `summary` and `needs` (`windows`, `linux`, `wsl`, `docker` or `python`), shown in the "Available to add" list. |
| `detect` | Optional `command` that must exit with 0 for the engine to count as installed, for engines started through `wsl` or `docker`. Checked every 5 minutes and on Reread options. |
| `stop` | Optional `command` run at Stop before the process tree is ended, such as `docker stop switchboard-{id}`. |
| `accepts` | Optional per format: `nameMatches` (a pattern for the model name and repo) and `configHas` (keys that must be in the folder's `config.json`). |
| `logFiles` | Optional. Log files the engine writes itself, for engines that print little to the console. `*` stands for one folder or file name. The Log view follows whichever one grows after a start. |
| `platforms` | Optional. The systems the plug-in is for: `["windows"]`, `["linux"]` or both. Missing means both. A plug-in for the other system is not shown at all. |
| `windows`, `linux` | Optional. Fields that replace the plug-in's own on that system, such as a different `executable`, `command` or `install`. A whole field is replaced, not merged. `id`, `platforms` and `kind` stay as they are. The Edit screen changes the version this system uses and saves both. |

On Linux `{model}` is a Linux path and `{model_wsl}` is the same path. Write home-folder paths as `~/…` in
`executable` and `{home}` elsewhere; environment variables are `%NAME%` on both systems.

The engine must serve an OpenAI-style API on the port it is given.

**Service engines.** With `"kind": "service"` the engine is a program that is already running, or that Switchboard
starts once, and that loads models itself, such as Ollama or LM Studio. Its `service` section says, as HTTP calls or
commands, how to find it, list its models, load and unload one. Its models join the library: one that is already a
library file (an Ollama blob, a GGUF in LM Studio's folder) is the same item, runnable by every engine that takes it.
A loaded model shows on the Running page with its own address, and the shared address reaches it. The full shape is in
`docs/ENGINE-SPEC-v2.md`, section 7.

## On Linux

The same folder runs on Linux too, for example when this computer is started in Linux with the Windows drive
mounted. It needs Node.js 18 or later.

- Run `bash switchboard.sh` in this folder. It starts Switchboard if it is not running and opens it in its own
  Chromium, Chrome, Edge or Brave window, or in the default browser. `bash switchboard.sh --no-window` only starts it.
- Run `bash install-linux.sh` once to add Switchboard, with its icon, to the applications menu
  (`--desktop` also puts it on the desktop, `--remove` takes it away). It writes only into your home folder.
- Linux keeps its own settings, logs and option caches in `~/.local/share/switchboard`, so Windows paths never appear
  on Linux or the other way round. The first time, it offers the model folders Windows uses, where the same drive is
  mounted, and the usual Linux places (`~/.cache/huggingface/hub`, `~/.ollama/models`, `/usr/share/ollama/.ollama/models`,
  `~/.lmstudio/models`, `HF_HOME`). The same model files are used from both systems.
- Only engines for Linux are shown. Engines that run inside WSL on Windows have a native Linux plug-in instead.
- Switchboard adds the PATH a terminal would have (from your login shell) when it starts, so engines started from the
  menu find the same compilers and tools as in a terminal.
- Without zenity or kdialog there is no folder chooser: Switchboard asks you to type the path instead.

## Where things are

| Path | What |
|---|---|
| `engines/` | One plug-in file per engine. A removed engine is kept as `name.json.removed`. |
| `data/config.json` | Model folders, engine locations, remembered settings, on Windows. Linux keeps its own in `~/.local/share/switchboard/`. Set `SWITCHBOARD_DATA` to use another data folder, for example for a test copy on another `SWITCHBOARD_PORT`, and `SWITCHBOARD_ENGINES` to read plug-ins from another folder. |
| `data/logs/` | One log per model start. |
| `data/options/` | The options read from each engine, and the help text they came from. |
| `switchboard.sh`, `install-linux.sh` | The Linux launcher and the script that adds it to the applications menu. |
| `server.js`, `lib/`, `public/` | The app. `lib/platform.js` holds what differs between Windows and Linux. |

