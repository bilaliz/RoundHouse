# RoundHouse guide

The reference for installing, using and extending RoundHouse. The [front page](../README.md) says what it is; the
[engine plug-in spec](ENGINE-SPEC-v2.md) has every plug-in field in full.

- [Download and install](#download-and-install)
- [Get it and run it](#get-it-and-run-it) (from the source)
- [The desktop icon](#the-desktop-icon)
- [Using it](#using-it)
- [Addresses for your apps](#addresses-for-your-apps)
- [Use it from a VM or another device](#use-it-from-a-vm-or-another-device)
- [Adding an engine](#adding-an-engine)
- [Plug-in file format](#plug-in-file-format)
- [On Linux](#on-linux)
- [On a Mac](#on-a-mac)
- [Where things are](#where-things-are)

The name comes from the railway: a roundhouse is the building where engines are kept, turned and sent out on the
right track.

From its source, RoundHouse needs [Node.js](https://nodejs.org) 24 or later and nothing else: no dependencies, nothing to build. The installers have Node.js inside.
It listens on `127.0.0.1` only, unless you turn on **Let other devices use my models** in Settings: a second address that
serves only the model API, and only to requests with one of your keys (see
[Use it from a VM or another device](#use-it-from-a-vm-or-another-device)).

## Download and install

The files are on the [Releases page](https://github.com/bilaliz/RoundHouse/releases): one for each system, with Node.js inside, so nothing has to be
there first and nothing is downloaded while it installs. The `.exe`, `.pkg` and `.run` install for you only, without
administrator rights.

| System | File | What it does |
|---|---|---|
| Windows 10 or 11 | `…-windows-x64-setup.exe` | Installs to `%LOCALAPPDATA%\Programs\RoundHouse`, adds a Start menu entry and, unless you take the tick away, a desktop icon |
| macOS 13.5 or later | `…-macos-arm64.pkg` (Apple silicon) or `…-macos-x64.pkg` (Intel) | Puts RoundHouse in the Applications folder inside your home folder, with a desktop icon unless you take the tick away |
| Linux | `…-linux-x64.run` or `…-linux-arm64.run` | Run it with `sh` and its name. Installs to `~/.local/share/roundhouse-app`, adds a menu entry and asks about a desktop icon; Enter means yes |
| Debian, Ubuntu and relatives | `…-linux-x64.deb` or `…-linux-arm64.deb` | Installs to `/opt/roundhouse` for everyone on the computer, so it asks for an administrator password. RoundHouse offers the desktop icon when it first starts |

**The files are not signed yet**, so Windows and macOS warn about them. A signature tells the system who made a file; without
one it can only say that it does not know. Download only from the Releases page above. To be sure of a file, compare its SHA-256
with the one in `SHA256SUMS` there (`Get-FileHash <file>` in PowerShell, `shasum -a 256 <file>` on a Mac, `sha256sum <file>` on Linux).

- **Windows** may show a blue window, "Windows protected your PC". Press **More info**, check that the name is the file you
  downloaded, then press **Run anyway**. On a computer managed by an organisation, or with Smart App Control on, Windows may offer
  no such button. Then use the source instead.
- **macOS** says it could not check the file. Close that message, open **System Settings > Privacy & Security**, scroll to
  **Security**, press **Open Anyway** and enter your password. The button is there for about an hour after you tried to open the
  file ([Apple's own steps](https://support.apple.com/en-us/102445)). macOS may also ask whether the installer may use your Desktop
  folder; that is for the icon.

**Update.** Press **Check for updates** in Settings. If there is a newer version, it opens the release page: download the file and
open it as the first time. It closes RoundHouse, replaces the program and keeps your settings.

**Remove.** Your settings, sign-ins and run history stay in the data folder (see [Where things are](#where-things-are)), and your
models are not touched.

- **Windows:** Settings > Apps > Installed apps > RoundHouse > Uninstall.
- **macOS:** quit RoundHouse in its Settings, then move RoundHouse from the Applications folder in your home folder, and its
  desktop icon, to the Trash. Or run `sh ~/Applications/RoundHouse.app/Contents/Resources/app/uninstall.sh` in Terminal, which does it all.
- **Linux:** `sh ~/.local/share/roundhouse-app/uninstall.sh`, or the `.run` file with `--uninstall`. For the `.deb`: first remove
  the icon in Settings, then `sudo apt remove roundhouse`.

**Without questions**, for example on many computers:

```sh
RoundHouse-<version>-windows-x64-setup.exe /VERYSILENT /SUPPRESSMSGBOXES          # add /MERGETASKS="!desktopicon" for no icon
installer -pkg RoundHouse-<version>-macos-arm64.pkg -target CurrentUserHomeDirectory
sh RoundHouse-<version>-linux-x64.run --yes                                       # add --no-desktop-icon for no icon
```

## Get it and run it

1. Install [Node.js](https://nodejs.org) 24 or later (`node --version` to check).
2. Get the code:

   ```sh
   git clone https://github.com/bilaliz/RoundHouse.git
   cd RoundHouse
   ```

   Or download the ZIP from the GitHub page (**Code → Download ZIP**) and unpack it.
3. Start it:
   - **Windows:** double-click `RoundHouse.cmd`, or run it from a terminal. It opens RoundHouse in a window
     of its own with Edge or Chrome, else in your browser.
   - **Linux:** run `bash roundhouse.sh`. See [On Linux](#on-linux) for adding it to your applications menu.
   - **From a terminal, on any system:** `node server.js` starts it without opening a window. It shows a sign-in link
     to open in your browser, which works once, for 10 minutes. For a new link, run `npm run sign-in` in this folder.
   - **macOS:** double-click `RoundHouse.command`. See [On a Mac](#on-a-mac) for what macOS says the first time. It has
     not yet been tried by hand on a Mac.

The first time, RoundHouse looks in the usual places for models: the Hugging Face cache, Ollama's store, LM Studio's
folders, llama.cpp's cache and `models` in your home folder. Add any other folder in **Settings**. RoundHouse reads them in
place: it never moves, copies or changes a file. Engines are not bundled: install the ones you want from the **Engines**
page. Most install in one click there, and each of the others says exactly why it cannot.

## The desktop icon

A double-click on the RoundHouse icon starts RoundHouse if it is not running, and opens it. If it cannot start, a window says why.

The installers offer the icon. A copy from the source offers it on **Home** the first time: **Add it** or **No thanks**. If you
choose neither, RoundHouse takes it as a yes and makes the icon when you start your first model, or the next time RoundHouse
starts, and says so, with **Remove it**. Once you have refused it, removed it or thrown it away, it is not offered or made again.
**Desktop icon** in Settings adds or removes it at any time. RoundHouse never makes one by itself over SSH, in WSL, in a
container or on a computer without a desktop.

If you move a RoundHouse folder that came from the source, remove the icon and add it again. A script can do it too:
`make-shortcut.ps1` on Windows, `install-linux.sh` on Linux.

## Using it

- **Models.** One library, read in place from the folders you list in Settings. It understands plain folders, the
  Hugging Face cache, Ollama's store and LM Studio's folders, so every engine uses the same file and nothing is
  downloaded twice. Scanning only reads: it never moves, changes or deletes a file. Your model folders change only when you
  ask for it: a download from Discover (it goes into a `roundhouse` folder inside a model folder), a converted copy, or
  **Delete model** on a model's own sheet, which permanently deletes that model after showing which files will go and
  asking you to confirm.
- **Engines.** Each engine is one small plug-in file (see [Where things are](#where-things-are)). Its options are
  read from the program's own `--help`, so the settings screen follows the version you have installed. A plug-in lists by
  hand only what its engine's help does not say.
- **Old engine versions.** An engine that RoundHouse downloads as a release gets a new folder for each version when you
  update it from the Engines page. **Old engine versions** in Settings says what happens to the copy it replaces:
  **Keep one** (the default) keeps it, so **Use previous version** still works, and removes older ones; **Keep none** removes it too, once the new copy
  has started a model (for an engine that runs as a service, Keep none works as Keep one); **Keep all** removes nothing.
  RoundHouse only ever removes copies it installed itself (marked with a `.roundhouse-copy.json` file in their folder,
  with a record of the files it put there), and only while they hold nothing you added since; never one in use. Older
  copies it did not install, and its own that hold files you added, are listed on the Storage page under Clean up, for
  you to remove.
- **Start.** Pick a model, pick an engine that runs its format, adjust what you want, press Start. RoundHouse
  remembers the settings you used for that model and engine.
- **Use.** Chat in the app, or point any OpenAI-compatible app at `http://127.0.0.1:7777/v1`. That one address
  reaches every running model: the `model` name in the request chooses which. Each model also has its own address,
  shown on the Running page.
- **Speed at a glance.** On **Home**, each running model shows how fast it is writing, or how fast its last answer was. Press the
  figure to turn to the next: typical (median), average, wait for the first word, and how fast it reads prompts. They cover the
  answers since the model started that went through the one address.
- **Start** on an engine's line lists the models it runs: choose one, look at its settings, start it. With a default model, **Start
  default** starts that one at once.
- **Update all** on the Engines page updates every engine that has a newer version, one after the other. It shows which one it is
  at and how far each has come; the engines' own Update buttons are off until it is done.
- **Your own ComfyUI** (from Comfy Desktop, comfy-cli, the portable version or Git) is found by itself, and **Start** brings it up. If it
  is somewhere unusual, press **Find it…** or **Another folder…** on its line.
- **Run history.** Open an engine's line on the Engines page, or a model on the Models page, to see its last runs in
  place, newest first: when, which model or engine, how long it ran, its speed and tokens, and how it ended (stopped by
  you, stopped by RoundHouse and why, never became ready, ended by itself, or found gone after RoundHouse was not
  running). Click a run for why it ended in plain words, the engine's last words, its numbers, the settings and command
  it was started with, and its logs. RoundHouse writes down why it stops a model before it stops it, so its own stops
  are never mistaken for a crash. When a model ends by itself while the window is open, a notice leads to that run. The
  newest 50 runs of each engine and each model are kept in the data folder (`metrics/runs`); prompts and answers are
  never kept, only counts and timings.
- **Share a result.** **Share** on a comparison, a finished test run, a model's measured speeds, a single run or runs side
  by side opens a post you can read and change: a Reddit thread with a table, or a short post for X, Bluesky, Threads or
  LinkedIn, and a picture of the chart to copy or save. The buttons open the site in your browser with the text filled
  in where the site takes it, and copy it too, so you can paste it if it is missing. You post it there with your own
  account; RoundHouse sends nothing and never asks for a sign-in. A post never holds file paths, ports, commands, error
  texts, keys or a prompt you wrote yourself, and one switch takes your graphics card and memory out of it.
- **Community sharing.** Off until you choose it, and in this version the collection has no address yet, so nothing can be
  sent and the parts below do not show, apart from what would be sent, in Settings. Once it opens there are three ways to
  share. *Everyday runs*, in Settings: each finished run adds one row with the engine, model, graphics card and whether it
  worked, never a speed. *One run*: the tick box beside Run does the same for that run only. It is empty every time, and
  the Running page can change it while the run goes. *One speed*: **Publish this speed** on a finished standard speed test (Tests, Speed). Rows of
  runs wait 10 minutes after the run ends, and each row carries this setup's random number so that you can delete it.
  The basic results on the community site are open to everyone; the detailed ones open for people who have shared a result,
  with **Open detailed results** in Settings. **Compare with others** on a standard speed test shows your figures beside those of
  other computers. It sends that test's row to be looked up, and the site does not keep it. Deleting everything you sent
  closes the detailed results again within 7 days. RoundHouse itself works the same whether you share or not.

Its window and settings are reachable from this computer only.

## Addresses for your apps

Everything is at `http://127.0.0.1:7777`. Apps on this computer need no key: where one insists, any text will do.

**Another port.** If another program needs 7777, open **Settings**, **Address on this computer**, type a number from 1024 to
65535 and choose **Change port**. It changes at once and stays: running models keep running, the window goes to the new
address, and connected coding tools find it by themselves. Give the new address to your other apps. If another program has the
port when you open RoundHouse, it offers a free one. By hand: `npm run port -- 7800`, used from the next start.

| App speaks | Base address | Answers |
|---|---|---|
| OpenAI | `http://127.0.0.1:7777/v1` | chat, completions, embeddings, rerank, classify, score, moderations, speech, transcription, translation, images and videos, as far as the running engine can |
| OpenAI Responses (Codex) | `http://127.0.0.1:7777/v1` | `/v1/responses`, translated for every chat engine, with tool calls. An earlier answer can be continued by its id for an hour. Web search and other tools that OpenAI's servers carry out are left out |
| Anthropic | `http://127.0.0.1:7777` | `/v1/messages`, translated for every chat engine |
| Ollama | `http://127.0.0.1:7777`, or `/ollama` under it | listing, chat, generate and embeddings. Downloading and deleting models is done in RoundHouse |

Chat can send your voice itself to a model that hears, such as Gemma 4 E2B or E4B or Qwen3-Omni on llama.cpp, started with its
projector file (mmproj). The model then hears how you say something, not only the words. In a voice conversation the line under
"Listening" says whether the model hears you or gets the words written down.

**Live talk**: Sophon-Realtime (Engines page, Windows with WSL 2 and a 24 GB NVIDIA card) hears you and speaks back by itself, and
you can talk over it. A smaller way, on any computer that runs llama.cpp: LFM3-Omni 2B (Models, Discover, Live voice; 2.4 GB with its
projector file, which it needs). It answers when you pause. Start one, choose it in Chat and press the voice conversation button.
Apps on this computer reach either at `ws://127.0.0.1:7777/v1/realtime`; with llama.cpp the app says when a turn is over.

**Finding what you need.** The buttons on the Engines page and on both parts of the Models page sort by what a thing can do.
**Hears you** is a model you speak to and that writes back; **Live voice** is one that speaks back too. An engine or a model is
under every kind it can do. Some engines, such as Sophon-Realtime, bring their own model, so there is nothing to download for them
on the Models page.

RoundHouse adds two addresses of its own: `/v1/audio/music` for songs and `/v1/documents` for reading documents
([spec, section 36](ENGINE-SPEC-v2.md#roundhouses-own-addresses)).

**Load on demand** is on unless you turn it off in Settings. A request that names a model nobody is running starts it,
waits until it is ready and answers. A model started this way stops after 15 minutes without a request; you can change the
time. When the graphics card has no room for the next one, the model started this way that was used least recently is stopped
first. How much room is needed is the same figure the start sheet shows, with the context length in it, on every card the
engine uses. A model you started yourself is never stopped for this.

If an engine fails before its answer begins, the request goes to the next one that can answer. The one that failed is **set
aside**: tried last for a minute, then two, and so on up to an hour while it keeps failing (ten minutes and up for one that
did not start). It is still asked when nothing else can answer, and one good answer ends it. Its card says so. An **alias**
is one name for several models and presets, tried in order. The answer's `X-RoundHouse-Model` header names the one that spoke. `GET /v1/models` lists every name you can use now.

### Coding tools

**Use in your coding tools** at the bottom of the sidebar, or **More**, **Coding tools**, lists the coding tools on this
computer: Claude Code, Codex, Hermes, Cursor, VS Code, OpenCode, Gemini CLI, goose and Zed.

- **Connect** adds RoundHouse to a tool. A sheet first shows what is added, where, and how to undo it; nothing happens before
  you press the button. RoundHouse uses the tool's own command where there is one. Otherwise it adds one entry to the tool's
  settings file, leaves the rest as it is and keeps a copy beside it. For goose you copy a few lines yourself.
- **Disconnect** takes away what Connect added.
- **Needs connecting again** means that RoundHouse was moved or updated, or was turned off in the tool.
- **Open with a local model** (Claude Code, Codex, Hermes and goose) starts the tool in a new terminal window, in a folder you
  choose, on a model of yours. It holds for that session only: the tool's settings and sign-in stay as they are. **Copy
  command** gives you the same as text. Hermes has to be connected first. A coding tool needs a context length of about
  32,768 tokens or more; the sheet says so when a model has less.

Connecting by hand, or a tool that is not listed:

A tool that takes MCP servers (Claude Code, Codex, Hermes, many editors) can show what RoundHouse runs, start and stop a
model, ask why one failed, and hand small jobs to a model on this computer. Give it this command, with RoundHouse's folder
in place of the dots:

```sh
node .../scripts/mcp.js
```

An installed RoundHouse brings its own Node.js: `node/node.exe` in its folder on Windows, `node/bin/node` elsewhere. Use that
if `node` is not found.

RoundHouse does not have to be open when the tool starts; the tool is told how to open it when it is needed. Tools that can
draw panels also show one with the running models, the memory and Start and Stop buttons. The command reads RoundHouse's key by
itself: never put it in a tool's settings. If you start RoundHouse with `ROUNDHOUSE_PORT` or `ROUNDHOUSE_DATA`, set the same for
this command.

To run a tool on a local model instead, use the addresses in the table: Claude Code speaks Anthropic's, Codex the
Responses one (`wire_api = "responses"`).

## Use it from a VM or another device

RoundHouse's own port (7777, unless you changed it) answers only on this computer, by design: a VM, phone or other computer never reaches it, whatever you do.
Other devices use a second address that serves only the model API (`/v1`, plus the Anthropic- and Ollama-style paths).

1. Open **Settings**, **Other devices**, and turn on **Let other devices use my models**. If there is no key yet, one
   is made and shown once: copy it. **Add key** makes one per device. RoundHouse keeps only a fingerprint of each key.
2. At first it listens on this computer only. In **Where to listen**, pick the network the device is on (or every
   network) and press **Save**. The port is 7778 unless you change it there.
3. On the device, use `http://<address>:7778/v1` as the base URL, where `<address>` is this computer's address on
   that network. Settings lists the address for the network you picked. For a VM it is usually the host's address on
   the VM's virtual adapter, which the VM sees as its default gateway (`ip route` on Linux, `ipconfig` on Windows).

```sh
curl http://<address>:7778/v1/models -H "Authorization: Bearer <key>"
```

Apps for Anthropic's or Ollama's style use the same address without `/v1`. Most Ollama apps cannot send a key: turn on keys
in the address in the same settings, and give the app `http://<address>:7778/key/<key>`. It is off at first, because an
address ends up in logs and app settings.

A 401 without a key, or with a wrong one, means the address is reachable. A 429 means 10 requests with a wrong key, or
with no key at all, came from that address within a minute; it clears when that minute is over. The limit counts per
address, so devices that reach RoundHouse through one address (behind the same router, or VMs sharing the host's) share
it. No answer at all means the network or a firewall is in
the way: RoundHouse adds no firewall rules. On Windows, the first time it listens on a network, Windows may ask
whether Node.js can accept connections: choose **Allow** for private networks. On Linux, if a firewall such as ufw or
firewalld is on, open the port there yourself.

## Adding an engine

On the Engines page, **Add an engine** has three ways in, and none of them asks you to write a file:

- **A server that is already running** on this computer: RoundHouse reads its model list and connects to it.
- **A program on this computer**: RoundHouse shows the help commands it will run, runs them once you agree, works out the
  start command, and asks about anything the help leaves open. **Try it** starts the engine once to prove it.
- **A project on GitHub**: RoundHouse reads its releases, picks the download for this system, processor and graphics card,
  shows every install step, and then goes on as for a program.

The engine must serve an OpenAI-style API on the port it is given. The few that come with RoundHouse and speak another
language have an adapter or a driver in RoundHouse itself (spec sections 30 and 36). The rules behind all three ways are in
[section 33 of the spec](ENGINE-SPEC-v2.md#33-plug-ins-made-by-add-an-engine-no-json-no-ai).

## Plug-in file format

An engine is one JSON file. A small one looks like this:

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
| `command` | How to start it, one part per item. RoundHouse fills in `{exe}`, `{exe_dir}`, `{model}`, `{model_dir}`, `{model_name}`, `{port}`, `{host}` and `{alias}`, and also `{model_file}` (the file name), `{model_wsl}` and `{model_dir_wsl}` (`E:\a\b` as `/mnt/e/a/b`), `{model_repo}`, `{home}` and `{id}` (unique per start). The item `{options:before}` marks where options with `"place": "before"` go. |
| `cwd` | Optional folder to start it in. |
| `help` | The commands that print the options. Several are merged. `[]` reads none. |
| `options` | Optional settings the help text cannot provide, in the same shape the help parser makes (`flag`, `type`, `choices`, `default`, `desc`, `section`, `place`). They win over a parsed option with the same flag. |
| `managed` | Options RoundHouse sets itself, hidden from the settings screen. |
| `ready` | The address that answers once the model has loaded. |
| `featured` | Options shown first, with a plain name and a hint. Everything else is under All options. |
| `env` | Optional environment variables for the engine. |
| `install` | Optional. For engines not on this computer: `url`, a one-sentence `summary` and `needs` (`windows`, `linux`, `mac`, `wsl`, `docker` or `python`), shown in the "Available to add" list. A shipped plug-in also has a one-click install there (`auto`, the steps in `lib/features/updates/recipes.js`) or `manual`, the exact reason it cannot have one, shown under "Why this one is not a one-click install" ([spec, section 1](ENGINE-SPEC-v2.md#1-install-for-engines-that-are-not-on-this-computer)). |
| `detect` | Optional `command` that must exit with 0 for the engine to count as installed, for engines started through `wsl` or `docker`. Checked every 5 minutes and on Read settings again. |
| `stop` | Optional `command` run at Stop before the process tree is ended, such as `docker stop roundhouse-{id}`. |
| `accepts` | Optional per format: `nameMatches` (a pattern for the model name and repo), `nameExcludes` (a pattern it must not match, for helper files named like the models) and `configHas` (keys that must be in the folder's `config.json`). |
| `verified` | Optional. `{ "on": "2026-12-20", "version": "1.2.21", "what": "set up and started …" }`: when the plug-in was run for real with RoundHouse, or `false`: written from the engine's source and never run. A plug-in with `false` (a service too), or a process plug-in with no `verified` that is set up per model (`modelSetup`, `engineDir`), shows **Not yet run by RoundHouse** until it has started a model on this computer, and is never picked by itself. |
| `logFiles` | Optional. Log files the engine writes itself, for engines that print little to the console. `*` stands for one folder or file name. The Log view follows whichever one grows after a start. |
| `platforms` | Optional. The systems the plug-in is for, of `"windows"`, `"linux"` and `"mac"`. Missing means all of them for a plug-in of your own; those that come with RoundHouse always say. A plug-in for another system is not shown at all. |
| `windows`, `linux`, `mac` | Optional. Fields that replace the plug-in's own on that system, such as a different `executable`, `command` or `install`. A whole field is replaced, not merged. `id`, `platforms` and `kind` stay as they are. A Mac uses `linux` when there is no `mac`. The Edit screen changes the version this system uses and saves both. |

On Linux `{model}` is a Linux path and `{model_wsl}` is the same path. Write home-folder paths as `~/…` in
`executable` and `{home}` elsewhere; environment variables are `%NAME%` on both systems.

These are the basics. The spec also has the fields for start presets, value ranges, defaults, pictures, videos, answer
settings, what a running model can change, FFmpeg and more: see its [section list](ENGINE-SPEC-v2.md).

**Service engines.** With `"kind": "service"` the engine is a program that is already running, or that RoundHouse
starts once, and that loads models itself, such as Ollama or LM Studio. Its `service` section says, as HTTP calls or
commands, how to find it, list its models, load and unload one. Its models join the library: one that is already a
library file (an Ollama blob, a GGUF in LM Studio's folder) is the same item, runnable by every engine that takes it.
A loaded model shows on the Running page with its own address, and the shared address reaches it. The full shape is in
[section 7 of the spec](ENGINE-SPEC-v2.md#7-kind-service-engines-that-manage-their-own-models-ollama-lm-studio).

**Engines set up once per model.** Some engines (Project Maya, PolyStrata, Speedy) need their own one-time setup for
each model, which writes a settings file the engine then starts with. RoundHouse finds that file for you. A model that
has none yet shows **Needs setup in <engine>** in its start sheet, the one-click Start picks another engine or opens
the sheet instead, and **Set up this model** opens the engine's own setup for that model. When it finishes, the
engine's line names the model and the settings file. The fields are in the [spec](ENGINE-SPEC-v2.md#23-modelsetup-engines-that-set-up-each-model-once),
sections 23 to 25.

## On Linux

The same folder runs on Linux too, for example when this computer is started in Linux with the Windows drive
mounted. It needs Node.js 24 or later.

- Run `bash roundhouse.sh` in this folder. It starts RoundHouse if it is not running and opens it in its own
  Chromium, Chrome, Edge or Brave window, or in the default browser. `bash roundhouse.sh --no-window` only starts it.
- Run `bash install-linux.sh` once to add RoundHouse to the applications menu. It asks whether you want the icon on your
  desktop too, and Enter means yes (`--yes` and `--no-desktop-icon` answer beforehand, `--remove` takes both away). It writes
  only into your home folder. Desktops without icons, such as plain GNOME, show only the menu entry.
- Linux keeps its own settings, logs and option caches in `~/.local/share/roundhouse`, so Windows paths never appear
  on Linux or the other way round. The first time, it offers the model folders Windows uses, where the same drive is
  mounted, and the usual Linux places (`~/.cache/huggingface/hub`, `~/.ollama/models`, `/usr/share/ollama/.ollama/models`,
  `~/.lmstudio/models`, `HF_HOME`). The same model files are used from both systems.
- Only engines for Linux are shown. Engines that run inside WSL on Windows have a native Linux plug-in instead.
- On an x86-64 computer, 80 of the 94 plug-ins for Linux install in one click: RoundHouse downloads a release, runs the project's own installer or makes a
  Python environment, and says what it will do first. An engine that cannot be one click says exactly why, also when it is
  only the arm64 build that is missing. Everything goes into your home folder or RoundHouse's own. Only missing packages of
  your distribution (a compiler, git) need administrator rights: Linux asks for your password in its own window, or, on a
  computer without a desktop, RoundHouse shows the one line to run in a terminal.
- RoundHouse adds the PATH a terminal would have (from your login shell) when it starts, so engines started from the
  menu find the same compilers and tools as in a terminal.
- Without zenity or kdialog there is no folder chooser: RoundHouse asks you to type the path instead.

## On a Mac

**RoundHouse has not yet been tried by hand on a Mac.** Its tests are set up to run on one (Apple silicon) for every push to `main` and every pull request, with
stand-ins for the engines, so the first real installs there are yours: please open an issue for anything that is wrong.
From its source it needs Node.js 24 or later, from nodejs.org or Homebrew.

- Double-click `RoundHouse.command` in this folder. It starts RoundHouse if it is not running and opens it in your
  browser. It goes on running when you close the Terminal window. `./RoundHouse.command --no-window` only starts it.
- **The first time**, macOS may say it could not check the file, when a browser downloaded the folder. Close that message,
  open **System Settings > Privacy & Security**, scroll to **Security** and press **Open Anyway**
  ([Apple's own steps](https://support.apple.com/en-us/102445)). A copy made with `git clone` is not asked about.
- Keep the folder outside Desktop, Documents and Downloads if RoundHouse should start when you sign in: macOS asks before
  a program may read those.
- Settings and logs are in `~/Library/Application Support/RoundHouse`.
- **Memory.** On Apple silicon the processor and the graphics share one memory, and macOS lets the graphics use about two
  thirds of it (up to 32 GB) or three quarters (above). RoundHouse compares models with that share, and with what is
  free now. If you set another limit (`iogpu.wired_limit_mb`), it uses yours.
- **Engines.** 39 install in one click on Apple silicon, among them llama.cpp, Ollama, LM Studio, KoboldCpp, mlx-lm,
  oMLX, whisper.cpp, stable-diffusion.cpp and RoundHouse's own copy of ComfyUI; five more say exactly why they cannot. Most projects publish their Mac
  program for Apple silicon only, so on an Intel Mac only llamafile, LM Studio, Magnitude, Ollama, Pocket TTS, TextGen and
  whisper.cpp install in one click, and the others say so.
- RoundHouse never asks for your password on a Mac and never turns a protection of macOS off. An engine that has to be
  compiled, or that needs git, uses Apple's Command Line Tools: macOS asks in its own window. Python engines get a Python
  of their own. Homebrew is used only if you have it, for the two engines whose own instructions name it.

## Where things are

| Path | What |
|---|---|
| `engines/` | The plug-in files that come with RoundHouse. Removing one hides it; the file is not changed. |
| The data folder | `%LOCALAPPDATA%\RoundHouse` on Windows, `~/.local/share/roundhouse` on Linux, `~/Library/Application Support/RoundHouse` on macOS. On Windows, a file named `portable` beside `server.js` keeps it in `data\` beside the app instead. Set `ROUNDHOUSE_DATA` to use another folder, for example for a test copy on another `ROUNDHOUSE_PORT`, and `ROUNDHOUSE_ENGINES` to read the shipped plug-ins from another folder. |
| `config.json` (in the data folder) | Model folders, engine locations, remembered settings. |
| `desktop-icon.json` (in the data folder) | What you decided about the desktop icon. |
| `engines/` (in the data folder) | Plug-ins you added or edited. A removed one is kept as `name.json.removed`. |
| `logs/` (in the data folder) | One log per model start. |
| `options/` (in the data folder) | The options read from each engine, and the help text they came from. |
| `roundhouse.sh`, `install-linux.sh` | The Linux launcher and the script that adds it to the applications menu. |
| `RoundHouse.command` | The Mac launcher. |
| `installer/`, `scripts/build-installer.js` | What the installers are made of, and the program that builds them. A `v*` tag builds and tries all of them on GitHub and leaves a draft release. |
| `docs/` | This guide, the [engine plug-in spec](ENGINE-SPEC-v2.md), and [how a feature is built](FEATURES.md). |
| `server.js`, `lib/`, `public/` | The app. `lib/platform.js` holds what differs between the systems, `lib/linux.js` and `lib/unpack.js` what installing on Linux needs, `lib/mac.js` what is read from a Mac. |

