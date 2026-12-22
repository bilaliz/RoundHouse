// Where each engine's releases come from, and how RoundHouse may install them. Plug-ins have no field for this, so the
// table lives here. Fields:
//   repo       GitHub "owner/name" whose releases are compared with the installed version
//   tag        which release tags count (pre-releases and release candidates are left out)
//   how        'llama' | 'basalt' | 'single' | 'zip'   RoundHouse downloads and installs it (Windows, and Linux with a "linux" block)
//              'strata'    Strata's own `strata update` does it
//              'self'      the app updates itself (Ollama): say so and link
//              'manual'    a short instruction to copy (vLLM in a Python environment)
//              'installer' only a setup program is published: RoundHouse never runs one, so How to get it stays
//              'none'      nothing to compare (no releases); 'link' a closed app: a link to its changelog only
//              'commits'   no releases: the newest commit of "branch" (GitHub's commits feed) against the commit the
//                          installed copy is at (versionOf 'git-wsl', in the folders "dirs" inside WSL); update steps rebuild it
//   asset      picks the file(s) to download from a release's assets (names checked against the real releases)
//   exe        the program's file name once installed; folder: the folder under the runtime folder
//   linux      what differs on Linux: these fields replace the entry's own there, and with a "how" RoundHouse can download
//              it is installed there too. Its asset picker also gets env.arch ('x64', 'arm64'), env.card (the NVIDIA card:
//              { compute, driver }), env.otherGpu, env.distro ({ id, like, version }) and env.current. More fields:
//              arm64     why there is no ready-made program for an arm64 processor
//              glibc, driver   the oldest its build runs with; why(env) any other reason this computer cannot use it
//              packages  what it needs from the distribution (names from lib/linux.js); uv: its Python packages need uv
//              own       only a copy RoundHouse made is updated this way; otherwise "own" says how the copy here is updated
//   mac        the same for macOS. Its asset picker gets env.arch and env.macos. x64: why there is no ready-made program for a
//              Mac with an Intel processor; macos: the oldest macOS it runs on; packages: ['build-essential'] is Apple's
//              Command Line Tools (lib/mac.js)
//   only       'linux': the entry does not exist on Windows (its plug-in installs another way there)
//   versionOf  'copy' (what RoundHouse wrote down when it made the copy) | 'llama' | 'vllm-windows' | 'vllm-wsl' | 'infernix' | 'git-wsl': how to read the installed version when the plug-in has no version command
//   showTag    how a release tag is shown, when it is more than a version ("windows-2026.12.11" -> "2026.12.11")
//   update     for an engine RoundHouse cannot download itself ('manual', 'installer', 'self'): the steps that update an
//              installed copy in one click, in the form of a plug-in's install.auto steps (lib/features/updates/recipes.js).
//              { steps, exe?, asset?, needs?, note? }. With "exe" the new version goes into its own place and is checked
//              there first: RoundHouse switches to it only when it works, and the copy it replaces stays (Use previous
//              version). "dir" is then the new copy's own folder, which RoundHouse makes and marks as its own, so the
//              "Old engine versions" setting may remove it once it is replaced. Without "exe" the steps update the copy in
//              place, and there is no old copy. Steps may use {version} and {tag} (the release),
//              {asset} (the address of its file that "asset" matches), {current} (the program now) and {env} (the
//              Python environment found by versionOf). "needs": 'env' means the update waits until that is known.
'use strict';

const STABLE = /^v?\d+(?:\.\d+)+$/;
const byName = re => assets => { const a = assets.find(x => re.test(x.name)); return a ? [a] : []; };
const { buildFor } = require('../../linux');
// Linux pickers. The names were read from each project's newest release on 2026-12-21 (test/fixtures/releases/linux.json).
const byArch = (x64, arm64) => (assets, env) => { const re = env.arch === 'arm64' ? arm64 : x64; return re ? byName(re)(assets) : []; };
// a project with one build for each generation of NVIDIA card: file(build, arch) is the pattern of the file's name
const byCard = (name, builds, file) => ({
  why: env => (env.card ? buildFor(name, builds[env.arch] || {}, env.card).why || null : `${name} runs on NVIDIA cards only, and none was found on this computer.`),
  asset: (assets, env) => { const b = buildFor(name, builds[env.arch] || {}, env.card); return b.build ? byName(file(b.build, env.arch))(assets) : []; } });
// the builds candle-vllm's and xinfer's own install.sh choose from, with the drivers they check for
const SM_BUILDS = { x64: { 70: 525, 75: 525, 80: 525, 89: 525, 90: 580, 100: 580, 120: 580 }, arm64: { 121: 580 } };
const SM121 = env => parseFloat((env.card || {}).compute) === 12.1;
const X64_ONLY = (name, more) => `${name} publishes its ready-made Linux program for x86_64 processors only. ${more}`;
const AS_ONLY = (name, more = '') => `${name} publishes its ready-made Mac program for Apple silicon only.${more ? ` ${more}` : ''}`;
const mistralMac = { how: 'zip', exe: 'mistralrs', folder: 'mistral.rs', note: null, asset: byName(/^mistralrs-metal-aarch64-apple-darwin\.tar\.gz$/) };
const mistral = {
  how: 'zip', exe: 'mistralrs', folder: 'mistral.rs', glibc: '2.35', note: null,
  // mistral.rs's install.sh takes the newest CUDA the driver runs and the build of the card's generation; CUDA 13.0 (driver
  // 580) and 12.8 (driver 570) are the two with a build for every generation
  why: env => (env.card ? buildFor('mistral.rs', MISTRAL_BUILDS[env.arch] || {}, env.card).why || null : null),
  asset: (assets, env) => { const cpu = env.arch === 'arm64' ? 'aarch64' : 'x86_64';
    if (!env.card) return byName(new RegExp(`^mistralrs-cpu-${cpu}-unknown-linux-gnu\\.tar\\.gz$`))(assets);
    const b = buildFor('mistral.rs', MISTRAL_BUILDS[env.arch] || {}, env.card); if (!b.build) return [];
    return byName(new RegExp(`^mistralrs-cuda${(parseInt(env.card.driver, 10) || 0) >= 580 ? 130 : 128}-sm${b.build}-${cpu}-unknown-linux-gnu\\.tar\\.gz$`))(assets); } };
const MISTRAL_BUILDS = { x64: { 80: 570, 86: 570, 89: 570, 90: 570, 100: 570, 120: 570 }, arm64: { 90: 570, 100: 570, 121: 580 } };

module.exports = {
  'llama-cpp': { repo: 'ggml-org/llama.cpp', tag: /^b\d+$/, how: 'llama', exe: 'llama-server.exe', folder: 'llama.cpp', keepTag: true, versionOf: 'llama',
    linux: { exe: 'llama-server' },
    // its macOS build has been for Apple silicon only since at least b13589; built for macOS 13.3 (.github/workflows/release.yml)
    mac: { exe: 'llama-server', macos: '13.3', x64: AS_ONLY('llama.cpp', 'On an Intel Mac it has to be compiled from its source, which its build guide explains.') } },
  'ik-llama-cpp': { repo: 'ikawrakow/ik_llama.cpp', how: 'none', note: 'ik_llama.cpp is built from its source code and publishes no regular releases, so there is nothing to compare. Its recent changes are on its page.', link: 'https://github.com/ikawrakow/ik_llama.cpp/commits/main' },
  basalt: { repo: 'jesdga95/basalt', how: 'basalt', exe: 'basalt.exe', asset: byName(/^basalt-v[\d.]+-windows-x64\.zip$/), dirName: v => `v${v}`,
    linux: { exe: 'basalt', packages: ['ffmpeg-libs'], asset: byArch(/^basalt-v[\d.]+-linux-x64\.tar\.gz$/, /^basalt-v[\d.]+-linux-arm64\.tar\.gz$/), glibc: '2.38', driver: 580, uv: true,
      notes: "Basalt loads NVIDIA's cuBLAS library when a model starts. If it says it cannot find it, install CUDA 13 (or its cuBLAS package) from NVIDIA." } },
  koboldcpp: { repo: 'LostRuins/koboldcpp', how: 'single', exe: 'koboldcpp.exe',
    mac: { exe: null, asset: byName(/^koboldcpp-mac-arm64$/), x64: AS_ONLY('KoboldCpp', 'Its guide has the steps to compile it on any other Mac.') },
    linux: { exe: null, arm64: X64_ONLY('KoboldCpp', 'On arm64 it has to be compiled from its source, with the compiler and graphics toolkit that suit the computer.'),
      asset: (assets, env) => { const here = env.current && assets.find(a => /^koboldcpp-linux-x64/.test(a.name) && a.name === require('path').basename(env.current)); return here ? [here] : byName(env.nvidia ? /^koboldcpp-linux-x64$/ : /^koboldcpp-linux-x64-nocuda$/)(assets); } } },             // the asset is chosen to match the installed copy
  // on Linux: the archive its install.sh unpacks, into RoundHouse's own folder and without root. The script itself has to run
  // as root (it writes to /usr and makes a system service), which RoundHouse does with nothing but the package manager
  ollama: { mac: { how: 'zip', exe: 'ollama', note: null, macos: '14', link: 'https://docs.ollama.com/macos', asset: byName(/^ollama-darwin\.tgz$/),
      notes: 'This copy is the command alone, for your user only: RoundHouse starts it when it is needed, and its models go in ~/.ollama/models. The Ollama app with its menu-bar icon is a separate download. On an Intel Mac it uses the processor only.',
      own: 'This Ollama was installed another way, as its app or with Homebrew. The app updates itself: click its icon in the menu bar. With Homebrew, run brew upgrade ollama in Terminal.' },
    linux: { how: 'zip', exe: 'ollama', note: null, link: 'https://docs.ollama.com/linux',
      asset: (assets, env) => { const a = byName(env.arch === 'arm64' ? /^ollama-linux-arm64\.tar\.zst$/ : /^ollama-linux-amd64\.tar\.zst$/)(assets); return env.amd && env.arch === 'x64' && a.length ? [...a, ...byName(/^ollama-linux-amd64-rocm\.tar\.zst$/)(assets)] : a; },
      notes: 'This copy is for your user only: RoundHouse starts it when it is needed, and its models go in ~/.ollama/models. It is not a system service.',
      own: "This Ollama was installed by its own installer, as a system service. Run that installer again in a terminal to update it: curl -fsSL https://ollama.com/install.sh | sh" },
    repo: 'ollama/ollama', how: 'self', note: 'Ollama updates itself. When an update is ready, its icon in the taskbar offers Restart to update.', link: 'https://ollama.com/download/windows',
    update: { note: 'Ollama closes while its setup runs and opens again afterwards, so apps using it are cut off for a minute.',
      steps: [{ setup: { repo: 'ollama/ollama', asset: '^OllamaSetup\\.exe$', args: ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART'] }, say: "Download Ollama's setup program from its newest release and run it without questions." }] } },
  // on Linux its installer is run again: it puts each version in a folder of its own and moves the link
  strata: { repo: 'Niko1221/Strata', how: 'strata',
    mac: { how: 'manual', note: "Strata's own installer updates it: it puts the new version beside the old one and switches to it.",
      update: { note: 'If a model is running on Strata, stop it first.', steps: require('../../../engines/strata.json').mac.install.auto.steps } },
    linux: { how: 'manual', note: "Strata's own installer updates it: it puts the new version beside the old one and switches to it.",
      update: { note: 'If a model is running on Strata, stop it first.', steps: require('../../../engines/strata.json').linux.install.auto.steps } } },
  'vllm-windows': { repo: 'SystemPanic/vllm-windows', how: 'manual', versionOf: 'vllm-windows',
    note: 'Download the new wheel from the release page and install it into the same environment with its pip, adding --extra-index-url https://download.pytorch.org/whl/cu130.',
    update: { asset: '^vllm-[\\d.]+-cp312-cp312-win_amd64\\.whl$', exe: '{runtime}/vllm-windows/{version}/venv/Scripts/vllm.exe', dir: '{runtime}/vllm-windows/{version}',
      note: 'The new version goes into its own Python environment beside the current one (about 6 GB), so the current one keeps working if the new one does not start, and you can switch back. This is a community build: if it does not pass its check, the release notes may list a fix it needs.',
      steps: [
        { python: { venv: '{runtime}/vllm-windows/{version}/venv', version: '3.12', packages: ['vllm[audio] @ {asset}'], args: ['--extra-index-url', 'https://download.pytorch.org/whl/cu130', '--index-strategy', 'unsafe-best-match'] },
          say: 'Make a Python 3.12 environment in {runtime}\\vllm-windows\\{version}\\venv and install vLLM {version} for Windows into it, with the CUDA 13 build of PyTorch.' },
        { copy: { from: '{runtime}/vllm-windows/{version}/venv/Lib/site-packages/nvidia/cu13/bin/x86_64', to: '{runtime}/vllm-windows/{version}/venv/Lib/site-packages/nvidia/cu13/bin', match: '\\.dll$' }, soft: true,
          say: "Copy CUDA's runtime files up one folder, where this build looks for them (a fix the 0.32.0 build needed)." },
      ] } },
  'vllm-wsl': { repo: 'vllm-project/vllm', how: 'manual', versionOf: 'vllm-wsl', note: 'In the WSL terminal, update vLLM in its environment with this command.',
    update: { needs: 'env', note: 'vLLM is updated in place in its environment inside WSL, the same way its own instructions do.',
      steps: [{ wsl: 'export PATH="$HOME/.local/bin:$PATH"\ncommand -v uv >/dev/null 2>&1 || curl -LsSf https://astral.sh/uv/install.sh | sh\nUV_HTTP_TIMEOUT=300 uv pip install --python "{env}/bin/python" -U vllm --torch-backend=auto',
        say: 'Update vLLM to {version} in its environment inside WSL ({env}) with uv, with the PyTorch build that suits this graphics card.' }] } },
  llamafile: { repo: 'mozilla-ai/llamafile', how: 'single', exe: 'llamafile.exe', asset: byName(/^llamafile-[\d.]+$/),
    mac: { exe: 'llamafile', packages: ['build-essential'], notes: "llamafile is one file that runs on several systems. On Apple silicon its first start builds a small loader with Apple's Command Line Tools." },
    linux: { exe: 'llamafile', notes: 'llamafile is one file that runs on several systems. On a Linux set up to open Windows programs with Wine it may not start; its troubleshooting page has the line that fixes that.' } },
  mistralrs: { mac: { ...mistralMac, x64: AS_ONLY('mistral.rs', 'Its own installer has a Metal build for no other Mac.') }, linux: mistral, repo: 'EricLBuehler/mistral.rs', how: 'manual', note: 'Its releases have only a CPU build for Windows. The CUDA build is made with its installer: run irm https://mistralrs.dev/install.ps1 | iex in PowerShell again.',
    update: { note: "mistral.rs's own installer builds the CUDA version again, in place. It can take a while.", steps: [{ script: 'https://mistralrs.dev/install.ps1', say: "Run mistral.rs's own installer again: it downloads and builds the newest version with CUDA." }] } },
  'mistralrs-gguf': { mac: { ...mistralMac, x64: AS_ONLY('mistral.rs', 'GGUF files run in the same program, so they need a Mac with Apple silicon too.') }, linux: mistral, repo: 'EricLBuehler/mistral.rs', how: 'manual', note: 'Its releases have only a CPU build for Windows. The CUDA build is made with its installer: run irm https://mistralrs.dev/install.ps1 | iex in PowerShell again.',
    update: { note: "mistral.rs's own installer builds the CUDA version again, in place. It can take a while.", steps: [{ script: 'https://mistralrs.dev/install.ps1', say: "Run mistral.rs's own installer again: it downloads and builds the newest version with CUDA." }] } },
  tabbyapi: { how: 'none', note: 'TabbyAPI publishes no releases. To update it, run git pull in its folder, then start.bat once.', link: 'https://github.com/theroyallab/tabbyAPI/commits/main' },
  'lm-studio': { how: 'link', note: 'LM Studio updates itself from its own window.', link: 'https://lmstudio.ai/changelog' },
  rustingstrata: { repo: 'RustingStudio/RustingStrata', how: 'single', exe: 'rustingstrata.exe', asset: byName(/^rustingstrata-windows-x86_64\.exe$/),
    linux: { exe: 'rustingstrata', asset: byName(/^rustingstrata-linux-x86_64$/), arm64: X64_ONLY('RustingStrata', 'Its installer says to build it from source on any other, which needs Rust and the CUDA toolkit.') } },
  flyx: { repo: 'enwove/flyx', how: 'single', exe: 'flyx.exe', asset: byName(/^flyx-[\d.]+-windows-x86_64-cuda13\.exe$/),
    linux: { how: 'zip', exe: 'flyx', asset: byName(/^flyx-[\d.]+-linux-x86_64-cuda13\.tar\.gz$/), glibc: '2.35', driver: 580, arm64: X64_ONLY('FlyX', 'It names no way to run it on arm64.') } },
  'ghost-infer': { repo: 'affifuddin-hazam/ghost-infer', how: 'installer',
    update: { steps: [{ setup: { repo: 'affifuddin-hazam/ghost-infer', asset: '^GhostSetup-[\\d.]+\\.exe$', args: ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'] }, say: "Download Ghost's setup program from its newest release and run it without questions (it closes Ghost while it replaces its files)." }] } },
  kinetic: { repo: 'Veloresearch/kinetic', how: 'zip', exe: 'kinetic.exe', asset: (assets, env) => byName(env.nvidia ? /^kinetic-[\d.]+-windows-x86_64-cuda\.zip$/ : /^kinetic-[\d.]+-windows-x86_64-cpu\.zip$/)(assets),
    // its Mac builds are on the releases named with a day (v0.1.1-20261215); the program says only 0.1.1, so the release
    // RoundHouse wrote down for its copy is the version
    mac: { exe: 'kinetic', tag: /^v\d+(?:\.\d+)+(?:-\d{8})?$/, versionOf: 'copy', asset: byName(/^kinetic-[\d.]+(?:-\d{8})?-macos-arm64-metal\.tar\.gz$/), x64: AS_ONLY('Kinetic', 'Its own installer stops on an Intel Mac.') },
    linux: { exe: 'kinetic', asset: (assets, env) => byName(env.nvidia ? /^kinetic-[\d.]+-linux-x86_64-cuda\.tar\.gz$/ : /^kinetic-[\d.]+-linux-x86_64-cpu\.tar\.gz$/)(assets), arm64: X64_ONLY('Kinetic', 'Its own installer stops on any other processor.') } },
  tensorsharp: { repo: 'zhongkaifu/TensorSharp', how: 'zip', exe: 'TensorSharp.Server.Host.exe', asset: (assets, env) => byName(env.nvidia ? /^tensorsharp-server-[\d.]+-win-x64-cuda\.zip$/ : /^tensorsharp-server-[\d.]+-win-x64-cpu\.zip$/)(assets),
    mac: { exe: 'TensorSharp.Server.Host', asset: byName(/^tensorsharp-server-[\d.]+-osx-arm64\.tar\.gz$/), x64: AS_ONLY('TensorSharp', 'Its releases have no osx-x64 file.') },
    linux: { exe: 'TensorSharp.Server.Host', why: env => (env.arch === 'arm64' && !SM121(env) ? "TensorSharp's only arm64 build for Linux is made for the graphics chip of NVIDIA's DGX Spark (GB10), which this computer does not have." : null),
      asset: (assets, env) => byName(env.arch === 'arm64' ? /^tensorsharp-server-[\d.]+-linux-arm64-cuda13-GB10\.tar\.gz$/ : env.nvidia ? /^tensorsharp-server-[\d.]+-linux-x64-cuda\.tar\.gz$/ : /^tensorsharp-server-[\d.]+-linux-x64-cpu\.tar\.gz$/)(assets) } },
  janas: { repo: 'prabanta-dev/janas', how: 'zip', exe: 'janas-server.exe', asset: byName(/^janas-windows-x86_64\.zip$/) },
  ignis: { repo: 'gpillon/ignis', how: 'zip', exe: 'ignis-server.exe', asset: byName(/^ignis-v[\d.]+-x86_64-pc-windows-msvc\.zip$/),
    // cards of compute capability 8.0 (A100) have a build of their own: the standard one refuses to start on them
    linux: { exe: 'ignis-server', glibc: '2.39', driver: 580, why: env => (env.arch === 'arm64' && !SM121(env) ? "Ignis's only arm64 build is made for the graphics chip of NVIDIA's DGX Spark (GB10), which this computer does not have." : null),
      asset: (assets, env) => byName(env.arch === 'arm64' ? /^ignis-v[\d.]+-aarch64-unknown-linux-gnu\.tar\.gz$/ : env.card && parseFloat(env.card.compute) === 8 ? /^ignis-v[\d.]+-x86_64-unknown-linux-gnu-archs-80-120a\.tar\.gz$/ : /^ignis-v[\d.]+-x86_64-unknown-linux-gnu\.tar\.gz$/)(assets) } },
  // the portable zip holds its own Python (portable_env\python.exe) beside textgen's server.py; CUDA 13 needs driver 580 or newer
  textgen: { repo: 'oobabooga/textgen', how: 'zip', exe: 'python.exe', asset: (assets, env) => byName(!env.nvidia ? /^textgen-portable-[\d.]+-windows-vulkan\.zip$/
    : env.driver >= 580 ? /^textgen-portable-[\d.]+-windows-cuda13[\d.]*\.zip$/ : /^textgen-portable-[\d.]+-windows-cuda12[\d.]*\.zip$/)(assets),
    mac: { exe: 'python3', macos: '13', asset: byArch(/^textgen-portable-[\d.]+-macos-x86_64\.tar\.gz$/, /^textgen-portable-[\d.]+-macos-arm64\.tar\.gz$/) },
    linux: { exe: 'python3', why: env => (env.arch === 'arm64' && !(env.nvidia && env.driver >= 580) ? "textgen's only arm64 build for Linux is for NVIDIA cards with CUDA 13, which needs driver 580 or newer." : null),
      asset: (assets, env) => byName(env.arch === 'arm64' ? /^textgen-portable-[\d.]+-linux-arm64-cuda13[\d.]*\.tar\.gz$/ : !env.nvidia ? (env.otherGpu ? /^textgen-portable-[\d.]+-linux-vulkan\.tar\.gz$/ : /^textgen-portable-[\d.]+-linux-cpu\.tar\.gz$/)
        : env.driver >= 580 ? /^textgen-portable-[\d.]+-linux-cuda13[\d.]*\.tar\.gz$/ : /^textgen-portable-[\d.]+-linux-cuda12[\d.]*\.tar\.gz$/)(assets) } },
  // colibri: its Windows zip (and the CUDA zip unpacked over it), a Python of its own and a launcher that uses it, the
  // same steps as its first install (engines/colibri.json install.auto), each version in a copy of its own
  colibri: { mac: { how: 'manual', update: { exe: '{runtime}/colibri/{version}/coli-roundhouse', dir: '{runtime}/colibri/{version}', steps: require('../../../engines/colibri.json').mac.install.auto.steps,
      note: 'The new version goes into its own folder beside the current one, so the current one keeps working if the new one does not start, and you can switch back.' } },
    linux: { how: 'manual', update: { exe: '{runtime}/colibri/{version}/coli-roundhouse', dir: '{runtime}/colibri/{version}', steps: require('../../../engines/colibri.json').linux.install.auto.steps,
      note: 'The new version goes into its own folder beside the current one, so the current one keeps working if the new one does not start, and you can switch back.' } }, repo: 'JustVugg/colibri', how: 'manual', note: 'RoundHouse installs colibri from its GitHub releases, each version in a copy of its own with a Python of its own, and updates it the same way.',
    update: { exe: '{runtime}/colibri/{version}/coli-roundhouse.cmd', dir: '{runtime}/colibri/{version}', steps: require('../../../engines/colibri.json').install.auto.steps,
      note: 'The new version goes into its own folder beside the current one (about 120 MB, 220 MB with the CUDA package), so the current one keeps working if the new one does not start, and you can switch back. Folders made by its import beside your GGUF files are shared by both.' } },
  // DwarfStar has no releases: its main branch's newest commit (GitHub's commits feed) is compared with the commit its
  // folder inside WSL is at, and an update pulls and builds again there, in place
  'ds4-wsl': { repo: 'antirez/ds4', how: 'commits', branch: 'main', tag: /^[0-9a-f]{40}$/, versionOf: 'git-wsl', dirs: ['"$DS4_DIR"', '~/ds4', '~/src/ds4', '~/git/ds4'],
    note: 'DwarfStar publishes no releases. RoundHouse compares the commit its folder inside WSL is at with the newest commit of its main branch.', link: 'https://github.com/antirez/ds4/commits/main',
    update: { note: 'DwarfStar is updated in place inside WSL: git pull, then make cuda-generic again (several minutes). While it builds, a model on it cannot start.',
      steps: require('../../../engines/ds4-wsl.json').install.auto.steps.filter(st => st.wsl && /make /.test(st.wsl)) } },
  // Magnitude's releases are tagged "@magnitudedev/cli@0.3.47"; its command-only install and its app update themselves
  magnitude: { repo: 'magnitudedev/magnitude', tag: /^@magnitudedev\/cli@\d+\.\d+\.\d+$/, how: 'self', showTag: t => t.replace(/^@magnitudedev\/cli@/, ''),
    note: 'Magnitude updates itself: the command-only install while magnitude serve runs, the desktop app from Settings, About. magnitude update pin keeps a version.', link: 'https://docs.magnitude.dev/installation/windows' },
  paddock: { repo: 'truespar/paddock', how: 'zip', exe: 'paddock-runner.exe', asset: byName(/^paddock-[\d.]+-x86_64-windows\.zip$/),
    mac: { exe: 'paddock-runner', macos: '26', asset: byName(/^Paddock-[\d.]+-macos-arm64-cli\.tar\.gz$/), x64: AS_ONLY('Paddock', 'It uses the Metal of macOS 26 on Apple silicon.'), notes: 'Paddock calls its Mac support pre-release.' },
    linux: { exe: 'paddock-runner', asset: byArch(/^paddock-[\d.]+-x86_64-linux\.tar\.gz$/, /^paddock-[\d.]+-aarch64-linux\.tar\.gz$/), glibc: '2.35', driver: 580, why: env => (env.arch === 'arm64' && !SM121(env) ? "Paddock's only arm64 build for Linux is made for NVIDIA's DGX Spark (GB10), which this computer is not." : null) } },
  'openvino-model-server': { repo: 'openvinotoolkit/model_server', how: 'zip', exe: 'ovms.exe', asset: byName(/^ovms_windows\.zip$/),
    // built on Ubuntu 24.04 (glibc 2.39), Ubuntu 26.04 and Red Hat 9 (glibc 2.34)
    linux: { exe: 'ovms', packages: ['libxml2'], glibc: '2.34', arm64: X64_ONLY('OpenVINO Model Server', "It is made for Intel's processors and graphics."),
      asset: (assets, env) => { const d = env.distro || {}; const old = env.glibc && parseFloat(String(env.glibc).split('.')[1]) < 39;
        return byName(d.id === 'ubuntu' && parseFloat(d.version) >= 26 ? /^ovms_ubuntu26\.tar\.gz$/ : /\b(rhel|fedora|centos)\b/.test(`${d.id} ${d.like}`) || old ? /^ovms_redhat9\.tar\.gz$/ : /^ovms_ubuntu24\.tar\.gz$/)(assets); } } },
  // its Windows builds are on the b<number> pre-releases (the v<version> releases have no files); the zip holds a Release
  // folder with whisper-server.exe and its DLLs, the CUDA one NVIDIA's runtime DLLs too (.github/workflows/release.yml)
  'whisper-cpp': { repo: 'ggml-org/whisper.cpp', tag: /^b\d+$/, keepTag: true, how: 'zip', exe: 'whisper-server.exe',
    asset: (assets, env) => byName(env.nvidia ? /^whisper-bin-win-cuda-12\.[\d.]+-x64\.zip$/ : /^whisper-blas-bin-x64\.zip$/)(assets),
    linux: { exe: 'whisper-server', asset: byArch(/^whisper-bin-ubuntu-x64\.tar\.gz$/, /^whisper-bin-ubuntu-arm64\.tar\.gz$/), notes: "whisper.cpp publishes no Linux build for graphics cards, so this one uses the processor." } },
  // stable-diffusion.cpp: --version does not say its release, so the version is the release tag RoundHouse wrote down for
  // the copy it made. A copy from elsewhere has none, and is never offered an update
  'sd-cpp': { repo: 'leejet/stable-diffusion.cpp', tag: /^master-\d+-[0-9a-f]+$/, how: 'manual', versionOf: 'copy', showTag: t => (t.match(/^master-(\d+)/) || [])[1] || t,
    update: { exe: '{runtime}/sd-cpp/{tag}/sd-server.exe', dir: '{runtime}/sd-cpp/{tag}', steps: require('../../../engines/sd-cpp.json').install.auto.steps,
      note: 'The new version goes into its own folder beside the current one, so the current one keeps working if the new one does not start, and you can switch back.' },
    mac: { how: 'zip', exe: 'sd-server', update: null, asset: byName(/^sd-master-[0-9a-f]+-bin-Darwin-macOS-[\d.]+-arm64\.zip$/), x64: AS_ONLY('stable-diffusion.cpp', 'The file it publishes is named for arm64.'),
      notes: 'The project builds this on its newest macOS and names no older one it runs on. If it does not start, update macOS first.' },
    linux: { how: 'zip', exe: 'sd-server', glibc: '2.39', arm64: X64_ONLY('stable-diffusion.cpp', 'On arm64 it has to be compiled from its source.'),
      asset: (assets, env) => byName(env.nvidia || env.otherGpu ? /^sd-master-[0-9a-f]+-bin-Linux-Ubuntu-[\d.]+-x86_64-vulkan\.zip$/ : /^sd-master-[0-9a-f]+-bin-Linux-Ubuntu-[\d.]+-x86_64\.zip$/)(assets),
      notes: 'stable-diffusion.cpp publishes no CUDA build for Linux. With a graphics card this is the Vulkan build, which uses NVIDIA, AMD and Intel cards.' } },
  // RoundHouse's own copy of ComfyUI (spec section 35): the source of a release and a Python environment of its own, the
  // same steps as its first install, each version in a folder of its own. Its version is the release RoundHouse wrote down
  'comfyui-own': { repo: 'Comfy-Org/ComfyUI', how: 'manual', versionOf: 'copy',
    update: { exe: '{runtime}/comfyui-own/{version}/.venv/Scripts/python.exe', dir: '{runtime}/comfyui-own/{version}', steps: require('../../../engines/comfyui-own.json').install.auto.steps,
      note: 'The new version goes into its own folder beside the current one, so the current one keeps working if the new one does not start, and you can switch back. Your models and pictures are kept outside both.' },
    linux: { how: 'manual', update: { exe: '{runtime}/comfyui-own/{version}/.venv/bin/python', dir: '{runtime}/comfyui-own/{version}', steps: require('../../../engines/comfyui-own.json').linux.install.auto.steps,
      note: 'The new version goes into its own folder beside the current one, so the current one keeps working if the new one does not start, and you can switch back. Your models and pictures are kept outside both.' } },
    mac: { how: 'manual', update: { exe: '{runtime}/comfyui-own/{version}/.venv/bin/python', dir: '{runtime}/comfyui-own/{version}', steps: require('../../../engines/comfyui-own.json').mac.install.auto.steps,
      note: 'The new version goes into its own folder beside the current one, so the current one keeps working if the new one does not start, and you can switch back. Your models and pictures are kept outside both.' } } },
  // for Linux only: on Windows these install another way, or are not offered
  tensorfold: { only: 'linux', repo: 'ashhart/TensorFold', how: 'none', mac: { how: 'zip', exe: 'tensorfold-native', asset: byName(/^tensorfold-[\d.]+-macos-arm64\.tar\.gz$/), x64: AS_ONLY('TensorFold', 'It runs on Metal, and names Apple silicon as what it needs on a Mac.') }, linux: { how: 'zip', exe: 'tensorfold-native', asset: byArch(/^tensorfold-[\d.]+-linux-x86_64\.tar\.gz$/, /^tensorfold-[\d.]+-linux-aarch64\.tar\.gz$/), glibc: '2.28', driver: 580 } },
  'candle-vllm': { only: 'linux', repo: 'EricLBuehler/candle-vllm', how: 'none', mac: { how: 'zip', exe: 'candle-vllm', asset: byName(/^candle-vllm-[\d.]+-darwin-arm64-metal\.tar\.gz$/), x64: AS_ONLY('candle-vllm', 'It is built with Metal, for no other Mac.') }, linux: { how: 'zip', exe: 'candle-vllm', ...byCard('candle-vllm', SM_BUILDS, (sm, arch) => new RegExp(`^candle-vllm-[\\d.]+-linux-${arch}-sm${sm}\\.tar\\.gz$`)) } },
  xinfer: { only: 'linux', repo: 'guoqingbao/xinfer', how: 'none', mac: { how: 'zip', exe: 'xinfer', asset: byName(/^xinfer-[\d.]+-darwin-arm64-metal\.tar\.gz$/), x64: AS_ONLY('xInfer', 'Its other builds are for Linux with an NVIDIA card.') }, linux: { how: 'zip', exe: 'xinfer', ...byCard('xInfer', SM_BUILDS, (sm, arch) => new RegExp(`^xinfer-[\\d.]+-linux-${arch}-sm${sm}\\.tar\\.gz$`)) } },
  // the archive its project makes for programs that bring Lemonade along: lemond and lemonade, no root, no service
  lemonade: { only: 'linux', repo: 'lemonade-sdk/lemonade', how: 'none',
    mac: { how: 'zip', exe: 'lemonade', asset: byName(/^lemonade-embeddable-[\d.]+-macos-arm64\.tar\.gz$/), x64: AS_ONLY('Lemonade', 'Its Metal backend needs Apple silicon.'),
      notes: 'This copy is for your user only: RoundHouse starts its server (lemond) when it is needed.',
      own: "This Lemonade was installed with its own .pkg: update it with the newest .pkg from Lemonade's releases, which asks for your password." }, linux: { how: 'zip', exe: 'lemonade', asset: byArch(/^lemonade-embeddable-[\d.]+-ubuntu-x64\.tar\.gz$/, /^lemonade-embeddable-[\d.]+-ubuntu-arm64\.tar\.gz$/), glibc: '2.39',
      notes: 'This copy is for your user only: RoundHouse starts its server (lemond) when it is needed. It is not a system service.',
      own: 'This Lemonade was installed as a package of your distribution: update it with your package manager.' } },
  // tags are "windows-2026.12.11"; the zip holds infernix-serve.exe (and its launcher) with their DLLs
  infernix: { repo: 'Wallawalla47/Infernix', tag: /^windows-\d{4}\.\d{1,2}\.\d{1,2}$/, how: 'zip', exe: 'infernix-serve.exe', asset: byName(/^infernix-[\d.]+-windows-x64\.zip$/), driver: 580, needs: ['vc'],
    showTag: t => t.replace(/^windows-/, ''), versionOf: 'infernix' },
};
for (const s of Object.values(module.exports)) if (s.repo && !s.tag) s.tag = STABLE;
