// Where each engine's releases come from, and how RoundHouse may install them. Plug-ins have no field for this, so the
// table lives here. Fields:
//   repo       GitHub "owner/name" whose releases are compared with the installed version
//   tag        which release tags count (pre-releases and release candidates are left out)
//   how        'llama' | 'basalt' | 'single' | 'zip'   RoundHouse downloads and installs it (Windows only)
//              'strata'    Strata's own `strata update` does it
//              'self'      the app updates itself (Ollama): say so and link
//              'manual'    a short instruction to copy (vLLM in a Python environment)
//              'installer' only a setup program is published: RoundHouse never runs one, so How to get it stays
//              'none'      nothing to compare (no releases); 'link' a closed app: a link to its changelog only
//              'commits'   no releases: the newest commit of "branch" (GitHub's commits feed) against the commit the
//                          installed copy is at (versionOf 'git-wsl', in the folders "dirs" inside WSL); update steps rebuild it
//   asset      picks the file(s) to download from a release's assets (names checked against the real releases)
//   exe        the program's file name once installed; folder: the folder under the runtime folder
//   versionOf  'llama' | 'vllm-windows' | 'vllm-wsl' | 'infernix' | 'git-wsl': how to read the installed version when the plug-in has no version command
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

module.exports = {
  'llama-cpp': { repo: 'ggml-org/llama.cpp', tag: /^b\d+$/, how: 'llama', exe: 'llama-server.exe', folder: 'llama.cpp', keepTag: true, versionOf: 'llama' },
  'ik-llama-cpp': { repo: 'ikawrakow/ik_llama.cpp', how: 'none', note: 'ik_llama.cpp is built from its source code and publishes no regular releases, so there is nothing to compare. Its recent changes are on its page.', link: 'https://github.com/ikawrakow/ik_llama.cpp/commits/main' },
  basalt: { repo: 'jesdga95/basalt', how: 'basalt', exe: 'basalt.exe', asset: byName(/^basalt-v[\d.]+-windows-x64\.zip$/), dirName: v => `v${v}` },
  koboldcpp: { repo: 'LostRuins/koboldcpp', how: 'single', exe: 'koboldcpp.exe' },             // the asset is chosen to match the installed copy
  ollama: { repo: 'ollama/ollama', how: 'self', note: 'Ollama updates itself. When an update is ready, its icon in the taskbar offers Restart to update.', link: 'https://ollama.com/download/windows',
    update: { note: 'Ollama closes while its setup runs and opens again afterwards, so apps using it are cut off for a minute.',
      steps: [{ setup: { repo: 'ollama/ollama', asset: '^OllamaSetup\\.exe$', args: ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART'] }, say: "Download Ollama's setup program from its newest release and run it without questions." }] } },
  strata: { repo: 'Niko1221/Strata', how: 'strata' },
  'vllm-windows': { repo: 'SystemPanic/vllm-windows', how: 'manual', versionOf: 'vllm-windows',
    note: 'Download the new wheel from the release page and install it into the same environment with its pip, adding --extra-index-url https://download.pytorch.org/whl/cu130.',
    update: { asset: '^vllm-[\\d.]+-cp312-cp312-win_amd64\\.whl$', exe: '{runtime}/vllm-windows/{version}/venv/Scripts/vllm.exe', dir: '{runtime}/vllm-windows/{version}',
      note: 'The new version goes into its own Python environment beside the current one (about 6 GB), so the current one keeps working if the new one does not start, and you can switch back. This is a community build: if it does not pass its check, the release notes may list a fix it needs.',
      steps: [
        { python: { venv: '{runtime}/vllm-windows/{version}/venv', version: '3.12', packages: ['{asset}'], args: ['--extra-index-url', 'https://download.pytorch.org/whl/cu130', '--index-strategy', 'unsafe-best-match'] },
          say: 'Make a Python 3.12 environment in {runtime}\\vllm-windows\\{version}\\venv and install vLLM {version} for Windows into it, with the CUDA 13 build of PyTorch.' },
        { copy: { from: '{runtime}/vllm-windows/{version}/venv/Lib/site-packages/nvidia/cu13/bin/x86_64', to: '{runtime}/vllm-windows/{version}/venv/Lib/site-packages/nvidia/cu13/bin', match: '\\.dll$' }, soft: true,
          say: "Copy CUDA's runtime files up one folder, where this build looks for them (a fix the 0.32.0 build needed)." },
      ] } },
  'vllm-wsl': { repo: 'vllm-project/vllm', how: 'manual', versionOf: 'vllm-wsl', note: 'In the WSL terminal, update vLLM in its environment with this command.',
    update: { needs: 'env', note: 'vLLM is updated in place in its environment inside WSL, the same way its own instructions do.',
      steps: [{ wsl: 'export PATH="$HOME/.local/bin:$PATH"\ncommand -v uv >/dev/null 2>&1 || curl -LsSf https://astral.sh/uv/install.sh | sh\nUV_HTTP_TIMEOUT=300 uv pip install --python "{env}/bin/python" -U vllm --torch-backend=auto',
        say: 'Update vLLM to {version} in its environment inside WSL ({env}) with uv, with the PyTorch build that suits this graphics card.' }] } },
  llamafile: { repo: 'mozilla-ai/llamafile', how: 'single', exe: 'llamafile.exe', asset: byName(/^llamafile-[\d.]+$/) },
  mistralrs: { repo: 'EricLBuehler/mistral.rs', how: 'manual', note: 'Its releases have only a CPU build for Windows. The CUDA build is made with its installer: run irm https://mistralrs.dev/install.ps1 | iex in PowerShell again.',
    update: { note: "mistral.rs's own installer builds the CUDA version again, in place. It can take a while.", steps: [{ script: 'https://mistralrs.dev/install.ps1', say: "Run mistral.rs's own installer again: it downloads and builds the newest version with CUDA." }] } },
  'mistralrs-gguf': { repo: 'EricLBuehler/mistral.rs', how: 'manual', note: 'Its releases have only a CPU build for Windows. The CUDA build is made with its installer: run irm https://mistralrs.dev/install.ps1 | iex in PowerShell again.',
    update: { note: "mistral.rs's own installer builds the CUDA version again, in place. It can take a while.", steps: [{ script: 'https://mistralrs.dev/install.ps1', say: "Run mistral.rs's own installer again: it downloads and builds the newest version with CUDA." }] } },
  tabbyapi: { how: 'none', note: 'TabbyAPI publishes no releases. To update it, run git pull in its folder, then start.bat once.', link: 'https://github.com/theroyallab/tabbyAPI/commits/main' },
  'lm-studio': { how: 'link', note: 'LM Studio updates itself from its own window.', link: 'https://lmstudio.ai/changelog' },
  rustingstrata: { repo: 'RustingStudio/RustingStrata', how: 'single', exe: 'rustingstrata.exe', asset: byName(/^rustingstrata-windows-x86_64\.exe$/) },
  flyx: { repo: 'enwove/flyx', how: 'single', exe: 'flyx.exe', asset: byName(/^flyx-[\d.]+-windows-x86_64-cuda13\.exe$/) },
  'ghost-infer': { repo: 'affifuddin-hazam/ghost-infer', how: 'installer',
    update: { steps: [{ setup: { repo: 'affifuddin-hazam/ghost-infer', asset: '^GhostSetup-[\\d.]+\\.exe$', args: ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'] }, say: "Download Ghost's setup program from its newest release and run it without questions (it closes Ghost while it replaces its files)." }] } },
  kinetic: { repo: 'Veloresearch/kinetic', how: 'zip', exe: 'kinetic.exe', asset: (assets, env) => byName(env.nvidia ? /^kinetic-[\d.]+-windows-x86_64-cuda\.zip$/ : /^kinetic-[\d.]+-windows-x86_64-cpu\.zip$/)(assets) },
  tensorsharp: { repo: 'zhongkaifu/TensorSharp', how: 'zip', exe: 'TensorSharp.Server.Host.exe', asset: (assets, env) => byName(env.nvidia ? /^tensorsharp-server-[\d.]+-win-x64-cuda\.zip$/ : /^tensorsharp-server-[\d.]+-win-x64-cpu\.zip$/)(assets) },
  janas: { repo: 'prabanta-dev/janas', how: 'zip', exe: 'janas-server.exe', asset: byName(/^janas-windows-x86_64\.zip$/) },
  ignis: { repo: 'gpillon/ignis', how: 'zip', exe: 'ignis-server.exe', asset: byName(/^ignis-v[\d.]+-x86_64-pc-windows-msvc\.zip$/) },
  // the portable zip holds its own Python (portable_env\python.exe) beside textgen's server.py; CUDA 13 needs driver 580 or newer
  textgen: { repo: 'oobabooga/textgen', how: 'zip', exe: 'python.exe', asset: (assets, env) => byName(!env.nvidia ? /^textgen-portable-[\d.]+-windows-vulkan\.zip$/
    : env.driver >= 580 ? /^textgen-portable-[\d.]+-windows-cuda13[\d.]*\.zip$/ : /^textgen-portable-[\d.]+-windows-cuda12[\d.]*\.zip$/)(assets) },
  // colibri: its Windows zip (and the CUDA zip unpacked over it), a Python of its own and a launcher that uses it, the
  // same steps as its first install (engines/colibri.json install.auto), each version in a copy of its own
  colibri: { repo: 'JustVugg/colibri', how: 'manual', note: 'RoundHouse installs colibri from its GitHub releases, each version in a copy of its own with a Python of its own, and updates it the same way.',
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
  paddock: { repo: 'truespar/paddock', how: 'zip', exe: 'paddock-runner.exe', asset: byName(/^paddock-[\d.]+-x86_64-windows\.zip$/) },
  'openvino-model-server': { repo: 'openvinotoolkit/model_server', how: 'zip', exe: 'ovms.exe', asset: byName(/^ovms_windows\.zip$/) },
  // its Windows builds are on the b<number> pre-releases (the v<version> releases have no files); the zip holds a Release
  // folder with whisper-server.exe and its DLLs, the CUDA one NVIDIA's runtime DLLs too (.github/workflows/release.yml)
  'whisper-cpp': { repo: 'ggml-org/whisper.cpp', tag: /^b\d+$/, keepTag: true, how: 'zip', exe: 'whisper-server.exe',
    asset: (assets, env) => byName(env.nvidia ? /^whisper-bin-win-cuda-12\.[\d.]+-x64\.zip$/ : /^whisper-blas-bin-x64\.zip$/)(assets) },
  // tags are "windows-2026.12.11"; the zip holds infernix-serve.exe (and its launcher) with their DLLs
  infernix: { repo: 'Wallawalla47/Infernix', tag: /^windows-\d{4}\.\d{1,2}\.\d{1,2}$/, how: 'zip', exe: 'infernix-serve.exe', asset: byName(/^infernix-[\d.]+-windows-x64\.zip$/),
    showTag: t => t.replace(/^windows-/, ''), versionOf: 'infernix' },
};
for (const s of Object.values(module.exports)) if (s.repo && !s.tag) s.tag = STABLE;
