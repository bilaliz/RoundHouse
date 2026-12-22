| Your system | File |
| --- | --- |
| Windows 10 or 11 | the one ending in `windows-x64-setup.exe` |
| Mac with Apple silicon (M1 and later) | `macos-arm64.pkg` |
| Mac with an Intel processor | `macos-x64.pkg` |
| Linux | `linux-x64.run`, or `linux-arm64.run` for ARM. Run it with `sh`, in a terminal |
| Debian, Ubuntu and relatives, by double-click | `linux-x64.deb` or `linux-arm64.deb` (asks for an administrator password) |

Node.js is inside, so nothing else is needed. To update, download the newer file and open it: your settings stay.

These files are not signed yet, so Windows and macOS warn when you open them. The guide says what you will see and what to press: [docs/GUIDE.md](https://github.com/bilaliz/RoundHouse/blob/main/docs/GUIDE.md#download-and-install). `SHA256SUMS` lists the checksum of each file.
