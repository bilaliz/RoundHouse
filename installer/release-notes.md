**New in 0.2.0**

- Models that apps ask for by name now make room by what the next model really needs: its context length counts, and so does every graphics card.
- When an engine fails, every other choice is tried, and the one that failed is tried last for a while. An app is no longer left waiting when an error breaks off halfway.
- Services that list their models only while they run, such as LocalAI and Lemonade, have a Start button on the Engines page.
- RoundHouse's port can be changed in Settings, and quality and speed tests share one page.
- Every part of a model's name is explained when you point at it.
- An engine that has a default model shows its Update button too, beside Start default. Before, only Start default was shown.
- Updating or removing RoundHouse on a slow or busy computer now waits until it has really stopped. Before, it could keep running after its files were gone.

| Your system | File |
| --- | --- |
| Windows 10 or 11 | the one ending in `windows-x64-setup.exe` |
| Mac with Apple silicon (M1 and later) | `macos-arm64.pkg` |
| Mac with an Intel processor | `macos-x64.pkg` |
| Linux | `linux-x64.run`, or `linux-arm64.run` for ARM. Run it with `sh`, in a terminal |
| Debian, Ubuntu and relatives, by double-click | `linux-x64.deb` or `linux-arm64.deb` (asks for an administrator password) |

Node.js is inside, so nothing else is needed. To update, download the newer file and open it: your settings stay.

These files are not signed yet, so Windows and macOS warn when you open them. The guide says what you will see and what to press: [docs/GUIDE.md](https://github.com/bilaliz/RoundHouse/blob/main/docs/GUIDE.md#download-and-install). `SHA256SUMS` lists the checksum of each file.
