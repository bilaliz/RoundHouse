// Where each engine's releases come from, and how Switchboard may install them. Plug-ins have no field for this, so the
// table lives here. Fields:
//   repo       GitHub "owner/name" whose releases are compared with the installed version
//   tag        which release tags count (pre-releases and release candidates are left out)
//   how        'llama' | 'basalt' | 'single' | 'zip'   Switchboard downloads and installs it (Windows only)
//              'strata'    Strata's own `strata update` does it
//              'self'      the app updates itself (Ollama): say so and link
//              'manual'    a short instruction to copy (vLLM in a Python environment)
//              'installer' only a setup program is published: Switchboard never runs one, so How to get it stays
//              'none'      nothing to compare (no releases); 'link' a closed app: a link to its changelog only
//   asset      picks the file(s) to download from a release's assets (names checked against the real releases)
//   exe        the program's file name once installed; folder: the folder under the runtime folder
//   versionOf  'llama' | 'vllm-windows' | 'vllm-wsl' | 'infernix': how to read the installed version when the plug-in has no version command
//   showTag    how a release tag is shown, when it is more than a version ("windows-2026.12.11" -> "2026.12.11")
'use strict';

const STABLE = /^v?\d+(?:\.\d+)+$/;
const byName = re => assets => { const a = assets.find(x => re.test(x.name)); return a ? [a] : []; };

module.exports = {
  'llama-cpp': { repo: 'ggml-org/llama.cpp', tag: /^b\d+$/, how: 'llama', exe: 'llama-server.exe', folder: 'llama.cpp', keepTag: true, versionOf: 'llama' },
  'ik-llama-cpp': { repo: 'ikawrakow/ik_llama.cpp', how: 'none', note: 'ik_llama.cpp is built from its source code and publishes no regular releases, so there is nothing to compare. Its recent changes are on its page.', link: 'https://github.com/ikawrakow/ik_llama.cpp/commits/main' },
  basalt: { repo: 'jesdga95/basalt', how: 'basalt', exe: 'basalt.exe', asset: byName(/^basalt-v[\d.]+-windows-x64\.zip$/), dirName: v => `v${v}` },
  koboldcpp: { repo: 'LostRuins/koboldcpp', how: 'single', exe: 'koboldcpp.exe' },             // the asset is chosen to match the installed copy
  ollama: { repo: 'ollama/ollama', how: 'self', note: 'Ollama updates itself. When an update is ready, its icon in the taskbar offers Restart to update.', link: 'https://ollama.com/download/windows' },
  strata: { repo: 'Niko1221/Strata', how: 'strata' },
  'vllm-windows': { repo: 'SystemPanic/vllm-windows', how: 'manual', versionOf: 'vllm-windows',
    note: 'Download the new wheel from the release page and install it into the same environment with its pip, adding --extra-index-url https://download.pytorch.org/whl/cu130. Switchboard does not change Python environments itself.' },
  'vllm-wsl': { repo: 'vllm-project/vllm', how: 'manual', versionOf: 'vllm-wsl', note: 'In the WSL terminal, update vLLM in its environment with this command.' },
  llamafile: { repo: 'mozilla-ai/llamafile', how: 'single', exe: 'llamafile.exe', asset: byName(/^llamafile-[\d.]+$/) },
  mistralrs: { repo: 'EricLBuehler/mistral.rs', how: 'manual', note: 'Its releases have only a CPU build for Windows. The CUDA build is made with its installer: run irm https://mistralrs.dev/install.ps1 | iex in PowerShell again.' },
  'mistralrs-gguf': { repo: 'EricLBuehler/mistral.rs', how: 'manual', note: 'Its releases have only a CPU build for Windows. The CUDA build is made with its installer: run irm https://mistralrs.dev/install.ps1 | iex in PowerShell again.' },
  tabbyapi: { how: 'none', note: 'TabbyAPI publishes no releases. To update it, run git pull in its folder, then start.bat once.', link: 'https://github.com/theroyallab/tabbyAPI/commits/main' },
  'lm-studio': { how: 'link', note: 'LM Studio updates itself from its own window.', link: 'https://lmstudio.ai/changelog' },
  rustingstrata: { repo: 'RustingStudio/RustingStrata', how: 'single', exe: 'rustingstrata.exe', asset: byName(/^rustingstrata-windows-x86_64\.exe$/) },
  flyx: { repo: 'enwove/flyx', how: 'single', exe: 'flyx.exe', asset: byName(/^flyx-[\d.]+-windows-x86_64-cuda13\.exe$/) },
  'ghost-infer': { repo: 'affifuddin-hazam/ghost-infer', how: 'installer' },
  kinetic: { repo: 'Veloresearch/kinetic', how: 'zip', exe: 'kinetic.exe', asset: (assets, env) => byName(env.nvidia ? /^kinetic-[\d.]+-windows-x86_64-cuda\.zip$/ : /^kinetic-[\d.]+-windows-x86_64-cpu\.zip$/)(assets) },
  tensorsharp: { repo: 'zhongkaifu/TensorSharp', how: 'zip', exe: 'TensorSharp.Server.Host.exe', asset: (assets, env) => byName(env.nvidia ? /^tensorsharp-server-[\d.]+-win-x64-cuda\.zip$/ : /^tensorsharp-server-[\d.]+-win-x64-cpu\.zip$/)(assets) },
  janas: { repo: 'prabanta-dev/janas', how: 'zip', exe: 'janas-server.exe', asset: byName(/^janas-windows-x86_64\.zip$/) },
  ignis: { repo: 'gpillon/ignis', how: 'zip', exe: 'ignis-server.exe', asset: byName(/^ignis-v[\d.]+-x86_64-pc-windows-msvc\.zip$/) },
  // the portable zip holds its own Python (portable_env\python.exe) beside textgen's server.py; CUDA 13 needs driver 580 or newer
  textgen: { repo: 'oobabooga/textgen', how: 'zip', exe: 'python.exe', asset: (assets, env) => byName(!env.nvidia ? /^textgen-portable-[\d.]+-windows-vulkan\.zip$/
    : env.driver >= 580 ? /^textgen-portable-[\d.]+-windows-cuda13[\d.]*\.zip$/ : /^textgen-portable-[\d.]+-windows-cuda12[\d.]*\.zip$/)(assets) },
  paddock: { repo: 'truespar/paddock', how: 'zip', exe: 'paddock-runner.exe', asset: byName(/^paddock-[\d.]+-x86_64-windows\.zip$/) },
  'openvino-model-server': { repo: 'openvinotoolkit/model_server', how: 'zip', exe: 'ovms.exe', asset: byName(/^ovms_windows\.zip$/) },
  // tags are "windows-2026.12.11"; the zip holds infernix-serve.exe (and its launcher) with their DLLs
  infernix: { repo: 'Wallawalla47/Infernix', tag: /^windows-\d{4}\.\d{1,2}\.\d{1,2}$/, how: 'zip', exe: 'infernix-serve.exe', asset: byName(/^infernix-[\d.]+-windows-x64\.zip$/),
    showTag: t => t.replace(/^windows-/, ''), versionOf: 'infernix' },
};
for (const s of Object.values(module.exports)) if (s.repo && !s.tag) s.tag = STABLE;
