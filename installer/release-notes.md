**New in 0.2.1**

- The microphone in Chat works again. It did not in 0.2.0.
- Live voice: talk with models that hear and speak by themselves, such as Sophon-Realtime (with a one-click install) and LFM3-Omni on llama.cpp. Models that hear also get your recording itself in Chat, not only its words.
- Update all: every engine with a newer version, one after the other. It shows where each one stands, and the engines' own update buttons are off until it is done.
- Your own ComfyUI is found and started from the Engines page, and Qwen-Image 2.1 runs on it.
- Every installed engine that has a model to run has a Start button on its line.
- Engines and models can be filtered by what they do: chat, hearing, live voice, speech, pictures, video, music and more.
- vLLM and SGLang in WSL are no longer confused with the copies other engines bring. Strata's own Update button works again.
- A model is given its room on the graphics card once the memory of the one before it is really free.

| Your system | File |
| --- | --- |
| Windows 10 or 11 | the one ending in `windows-x64-setup.exe` |
| Mac with Apple silicon (M1 and later) | `macos-arm64.pkg` |
| Mac with an Intel processor | `macos-x64.pkg` |
| Linux | `linux-x64.run`, or `linux-arm64.run` for ARM. Run it with `sh`, in a terminal |
| Debian, Ubuntu and relatives, by double-click | `linux-x64.deb` or `linux-arm64.deb` (asks for an administrator password) |

Node.js is inside, so nothing else is needed. To update, download the newer file and open it: your settings stay.

These files are not signed yet, so Windows and macOS warn when you open them. The guide says what you will see and what to press: [docs/GUIDE.md](https://github.com/bilaliz/RoundHouse/blob/main/docs/GUIDE.md#download-and-install). `SHA256SUMS` lists the checksum of each file.
