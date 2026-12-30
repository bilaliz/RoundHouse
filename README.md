<p align="center">
  <img alt="RoundHouse. Every local model, every engine, one place to run them. A half circle of engine stalls, with llama.cpp lit and the track lined up with it" src=".github/assets/header.png" width="100%">
</p>

<p align="center">
  <b>RoundHouse runs every local AI model on your computer, on any engine that can read it, from one window and one API address.</b>
</p>

<p align="center">
  <a href="https://github.com/bilaliz/RoundHouse/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/bilaliz/RoundHouse/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="Licence: Apache 2.0" src="https://img.shields.io/badge/licence-Apache_2.0-blue"></a>
  <a href="package.json"><img alt="Node 24 or later" src="https://img.shields.io/badge/node-24%2B-339933"></a>
  <a href="package.json"><img alt="Dependencies: none" src="https://img.shields.io/badge/dependencies-0-brightgreen"></a>
  <a href="#quick-start"><img alt="Runs on Windows, Linux and macOS" src="https://img.shields.io/badge/runs_on-Windows_%7C_Linux_%7C_macOS-555"></a>
</p>

<p align="center">
  <a href="#what-it-does">What it does</a> ·
  <a href="#engineering">Engineering</a> ·
  <a href="#engines">Engines</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#status">Status</a> ·
  <a href="docs/GUIDE.md">Guide</a> ·
  <a href="docs/ENGINE-SPEC-v2.md">Engine spec</a> ·
  <a href="SECURITY.md">Security</a>
</p>

Local AI is split across dozens of engines. Each has its own install, its own flags, its own port and often its own copy
of the same model file. Trying a second engine means starting again.

RoundHouse puts one layer over all of them. It reads the models you already have, where they already are. It installs,
starts, watches and stops the engines. Your apps talk to `http://127.0.0.1:7777`, whatever runs behind it. It is one
Node.js program with no dependencies, and its window is served from your own computer.

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/home-dark.png"><img alt="The Home page: the models that are running, and every model on this computer with a Run button" src=".github/assets/home.png" width="100%"></picture>
</p>

## What it does

### Models and engines

- **One library, read in place.** Plain folders, the Hugging Face cache, Ollama's store and LM Studio's folders become one
  list. Every engine is given the same file, so nothing is downloaded twice.
- **Engines as plug-ins.** Each engine is one JSON file. Its settings are read from the `--help` of the version you have
  installed, so a new flag shows up without a new RoundHouse.
- **Installs that prove themselves.** RoundHouse shows every step first, runs them on your click, and then runs the
  installed program. If that cannot run, the install has failed: RoundHouse names the missing part and offers Repair.
- **Your own engine, without code.** Point RoundHouse at a running server, a program or a GitHub project. It works out the
  plug-in, asks about what it cannot tell, and tries it.

### Starting a model

- **Four presets for every model,** on every engine that has start settings: Creator's recommendation, Maximum, Minimum, and
  Best for this computer. The last one is worked out again at each start from the model, the engine and the memory that is
  free.
- **No blank settings.** Every setting shows the value the engine will use if you leave it alone, says what that
  depends on, or says that the engine does not state it. Settings that take a number come with a list of sensible values.
- **Change it while it runs.** Settings an engine can change live are changed live. The others offer a restart with the new
  values, and a way back to the old ones if the model does not start with them.

### One address for your apps

- **Three API styles.** OpenAI (with its Responses format), Anthropic and Ollama apps all use the same address, with any chat engine behind it.
- **Inside your coding tools.** Connect Claude Code, Codex, Hermes, Cursor and others from one page. See what runs, start and
  stop models, let the assistant hand small jobs to a local one, or open the tool on a local model for one session.
  Connecting never changes a tool's own model or sign-in.
- **Load on demand, with a plan B.** A request for a model that is not running starts it. If that engine fails before the
  answer begins, the next one that can answer takes over, and the one that failed is tried last for a while. Models started
  this way stop when nothing uses them, or to make room for the next one, worked out from what that one really needs.
- **Keys for other devices.** A second address for your phone, laptop or VM. It is off until you turn it on, needs a key,
  and offers the model API only.

### Using and judging models

- **Beyond chat.** Chat, pictures, video, speech in both directions, music and reading documents, each with its own page or
  tab. ComfyUI workflows can be used as models.
- **Model tests.** 21 built-in suites, graded by program: maths, reasoning, instructions, tool calling, code, long context
  and more. Each answer can be opened to see why it passed or failed.
- **Speed tests.** One prompt or a standard test on several engines, one at a time so they never share the graphics card, with speeds side by side. Quality and speed results are kept in one list.
- **Share.** Any result becomes a Reddit thread, a short post for X, Bluesky, Threads or LinkedIn, or a picture. You read and change every word, and post it yourself: RoundHouse opens the site and sends nothing.
- **Run history.** What ran, how fast, how it ended and why, with its command and logs. A failed run is explained from its
  log, and a model on your own computer can be asked for more.

<table>
  <tr>
    <td width="50%"><img alt="The start sheet with the four presets and the engine's settings" src=".github/assets/start.png"><br><sub><b>Start.</b> Four presets, and every setting with its real value.</sub></td>
    <td width="50%"><img alt="The Engines page: a table of installed engines with what each one runs, where it runs and its state" src=".github/assets/engines.png"><br><sub><b>Engines.</b> What is installed, what each one runs, and whether it is ready.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img alt="The Tests page: a choice of quick, standard, full or custom test run, and the models to test" src=".github/assets/tests.png"><br><sub><b>Tests.</b> Pick the size of the run and the models. A program grades every answer.</sub></td>
    <td width="50%"><img alt="The run history of a model, with a failed start opened and its reason explained" src=".github/assets/history.png"><br><sub><b>Run history.</b> Every run, and the reason it ended.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img alt="The Coding tools page: Claude Code and Codex connected, with a Connect button for Hermes, Cursor and Gemini CLI" src=".github/assets/coding-tools.png"><br><sub><b>Coding tools.</b> Your local models inside the tools you already use.</sub></td>
    <td width="50%"><img alt="The Home page in the Code rain theme: green on black, with falling code in the sidebar" src=".github/assets/code-rain.png"><br><sub><b>Themes.</b> Nine ready-made, or your own colours. This one is Code rain.</sub></td>
  </tr>
</table>

<sub>Screenshots show a demo library with stand-in engines and coding tools.</sub>

## Engineering

Each row links to the file that proves it.

| Claim | Fact | Where |
|---|---|---|
| Engines are data, not code | 120 plug-in files. Six engines whose own interface is not OpenAI's have a small adapter or driver in the app | [`engines/`](engines), [`lib/adapters/`](lib/adapters), [`lib/comfy/`](lib/comfy) |
| No dependencies | No `dependencies` in the package file: about 40,000 lines that use only what is part of Node | [`package.json`](package.json) |
| Tested | 1006 tests in 160 files (on Windows 980 pass and 26 are skipped), run against stand-in engines that answer in the real engines' shapes | [`test/`](test) |
| Three systems | Every push to `main` and every pull request runs the checks and tests on Windows, Ubuntu and macOS | [`ci.yml`](.github/workflows/ci.yml) |
| Locked-down CI | Actions pinned by commit, a read-only token, no secrets | [`ci.yml`](.github/workflows/ci.yml) |
| No leaked keys or paths | A scan for tokens, private keys and personal paths, in CI and in a pre-commit hook | [`secret-scan.js`](scripts/secret-scan.js), [`pre-commit`](.githooks/pre-commit) |
| Local by default | The server binds to `127.0.0.1`. It refuses other host names and requests from other websites, and its own API needs a sign-in | [`server.js`](server.js), [`guard.js`](lib/guard.js) |
| Keys kept as fingerprints | Device keys are stored as SHA-256 hashes and compared in constant time. Ten wrong tries in a minute block an address for the rest of it | [`network.js`](lib/features/network.js) |
| Checked downloads | A release file is compared with the SHA-256 published with it on GitHub, where there is one, and is not used if they differ. Model downloads are compared with the site's SHA-256 in the same way | [`updates.js`](lib/features/updates.js), [`recipes.js`](lib/features/updates/recipes.js), [`hub.js`](lib/hub.js) |
| Installs must run to count | The installed program itself is run. A check that only looks for files does not pass the tests | [`installcheck.js`](lib/installcheck.js), [its test](test/unit/installcheck-plugins.test.js) |
| One click, or the exact reason | A test fails if any plug-in has neither, on any system it is offered on | [`oneclick.test.js`](test/unit/oneclick.test.js) |
| Engines see little | Engines get an allowlist of environment variables, so a key in your shell is not passed on unless you or the plug-in names it | [`envpolicy.js`](lib/envpolicy.js) |
| Safe settings writes | Settings are written to a new file, then swapped in. An unreadable file is copied aside, not lost | [`server.js`](server.js) |
| A crash does not stop models | If RoundHouse itself ends unexpectedly, running models carry on, and it picks them up when it starts again. Quit stops them | [`runner.js`](lib/runner.js) |
| Tests that run model-written code | Off until you allow it. Then each answer runs in its own Node process with no file access, 128 MB and 10 seconds | [`coderun.js`](lib/features/evals/coderun.js) |

## How it fits together

```mermaid
flowchart TD
  apps["Your apps<br>OpenAI, Anthropic or Ollama style"] --> address["Shared address<br>127.0.0.1:7777"]
  window["RoundHouse window"] --> address
  address --> router["Router<br>load on demand, plan B"]
  plugins["Engine plug-ins<br>one JSON file each"] --> router
  router --> engines["Engines<br>llama.cpp, vLLM, ComfyUI and more"]
  models[("Models on disk<br>read in place")] --> engines
  router --> history[("Run history<br>kept on this computer")]
```

A plug-in says where the program is, which formats it reads and how to start it. The router finds the model named in a
request, starts it if needed, and passes the request to the engine that has it. Each run leaves a record.

## Engines

120 plug-ins, each counted once under its main use. Some engines have more than one: a Windows version, one in WSL and one in
Docker, for example.

| Kind | Plug-ins | Among them |
|---|---:|---|
| Text | 85 | llama.cpp, vLLM, SGLang, KoboldCpp, llamafile, TensorRT-LLM, MLX LM, OpenVINO Model Server, TabbyAPI, KTransformers |
| Pictures and video | 11 | ComfyUI, stable-diffusion.cpp, SGLang diffusion, vLLM-Omni, LightX2V |
| Speech and audio | 6 | whisper.cpp, WhisperLive, Kokoro TTS, Fish-Speech, Pocket TTS, ACE-Step (music) |
| Documents | 1 | MinerU |
| Embeddings and ranking | 6 | Text Embeddings Inference, Infinity, SIE |
| Services that manage their own models | 11 | Ollama, LM Studio, LocalAI, Lemonade, Docker Model Runner, Foundry Local, Xinference |

| System | Offered | One-click install | Says exactly why not |
|---|---:|---:|---:|
| Windows | 96 | 87 | 9 |
| Linux, x86-64 | 94 | 80 | 14 |
| macOS, Apple silicon | 44 | 39 | 5 |

Many projects publish builds for some processors only. On Linux arm64, 63 of the 94 install in one click; on an Intel Mac,
7 of the 44. The Engines page lists engines this computer's hardware cannot run apart from the rest.

## Quick start

**With an installer:** the [Releases page](https://github.com/bilaliz/RoundHouse/releases) has one for Windows, macOS and Linux,
with Node.js inside. They are not signed yet, so Windows and macOS warn first:
[what you will see, and what to press](docs/GUIDE.md#download-and-install).

**From the source:** you need [Node.js](https://nodejs.org) 24 or later.

```sh
git clone https://github.com/bilaliz/RoundHouse.git
cd RoundHouse
```

| System | Start it |
|---|---|
| Windows | Double-click `RoundHouse.cmd` |
| Linux | `bash roundhouse.sh` |
| macOS | Double-click `RoundHouse.command` ([the first time](docs/GUIDE.md#on-a-mac)) |
| Any, from a terminal | `node server.js`, then open the sign-in link it prints |

The first time, RoundHouse offers to put its icon on your desktop. A double-click on it starts RoundHouse, if needed, and opens it.

Install an engine on the **Engines** page, pick a model on **Home** and press **Run**. If your models are in a folder of your
own, add it in **Settings** first.

See which names you can use, then ask one of them. No key is needed on this computer.

```sh
curl http://127.0.0.1:7777/v1/models

curl http://127.0.0.1:7777/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model": "<a name from the list>", "messages": [{"role": "user", "content": "Hello"}]}'
```

The same from Python, with OpenAI's client (`pip install openai`):

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:7777/v1", api_key="local")  # any text works as the key

answer = client.chat.completions.create(
    model="<a name from the list>",
    messages=[{"role": "user", "content": "Hello"}],
)
print(answer.choices[0].message.content)
```

## Security and privacy

- **Your prompts stay here.** RoundHouse sends them only to the engine you use. The run history keeps counts and timings,
  never prompts or answers, though an engine may write more in its own log. Conversations are saved on your computer.
- **What goes out.** RoundHouse asks GitHub about engine releases and project pages, and Hugging Face for a model's public
  page when it works out presets. Searches and downloads happen when you ask for them. The release check can be turned off.
- **Sharing is off.** The app has an opt-in way to share whether an engine worked with a model, for every run or for one
  run you tick, and a button to publish one speed you measured, with its settings. You can see the exact rows first. On the
  community site the basic results are for everyone, and the detailed ones open for people who share. Comparing a speed
  with other computers sends that one row to be looked up, not kept. In this version there is no address to send anything to.
  The Share button on a result sends nothing: it opens a site you choose with a post for you to read, change and send.
- **Engines are other people's programs.** RoundHouse shows what an install will do before it runs, but does not review or
  sandbox the engine.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Status

Version 0.2.1, an early release.

- **macOS has not been tried by hand.** The tests are set up to run on Apple silicon in CI, with stand-ins for the engines.
- **New engines are labelled.** A plug-in that has not been tried yet says so in the app until it has started a model on your
  computer, and RoundHouse never picks it by itself.
- **The automated tests use stand-ins.** They check RoundHouse, not the engines. A new engine release can still change
  something a plug-in relies on.
- **The installers are not signed yet,** so Windows and macOS warn before they open one.

## Documentation

- [Guide](docs/GUIDE.md): installing, using, other devices, adding an engine, Linux, macOS, where things are.
- [Engine plug-in spec](docs/ENGINE-SPEC-v2.md): every plug-in field, and the rules behind presets, installs and settings.
- [Writing a feature](docs/FEATURES.md): how the app is put together, and how to add to it.
- [Security policy](SECURITY.md): how to report a problem, and what is in scope.

## Contributing

Issues and pull requests are welcome. Turn on the pre-commit scan once, then run the checks CI runs:

```sh
git config core.hooksPath .githooks
npm run check
npm run scan
npm test
```

There is nothing to install first. The tests use stand-in engines and never download a model. A new engine is usually one
file in [`engines/`](engines): see the [plug-in file format](docs/GUIDE.md#plug-in-file-format).

## Licence

[Apache License 2.0](LICENSE). Benchmark suites, method documents, run cards and published data are under CC BY 4.0 unless
stated otherwise: see [NOTICE](NOTICE). Each engine and model has a licence of its own.
