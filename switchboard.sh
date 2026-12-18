#!/usr/bin/env bash
# Opens Switchboard on Linux: starts the server if it is not running, then shows the window.
# The same thing launch.ps1 does on Windows. Run it from a terminal, or from the menu entry that
# install-linux.sh adds.
set -u

ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
PORT="${SWITCHBOARD_PORT:-7777}"
URL="http://127.0.0.1:${PORT}/"
DATA="${SWITCHBOARD_DATA:-${XDG_DATA_HOME:-$HOME/.local/share}/switchboard}"

problem() {
  if command -v zenity >/dev/null 2>&1 && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then zenity --warning --title=Switchboard --text="$1" >/dev/null 2>&1
  elif command -v kdialog >/dev/null 2>&1 && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then kdialog --title Switchboard --sorry "$1" >/dev/null 2>&1
  elif command -v notify-send >/dev/null 2>&1; then notify-send Switchboard "$1"
  fi
  echo "Switchboard: $1" >&2
}

# Switchboard answers (any answer: an older one has no /api/ping)
up() {
  if command -v curl >/dev/null 2>&1; then curl -sS -m 2 -o /dev/null "${URL}api/ping" 2>/dev/null
  elif command -v wget >/dev/null 2>&1; then wget -q -T 2 -O /dev/null "${URL}api/ping" 2>/dev/null
  else (exec 3<>"/dev/tcp/127.0.0.1/${PORT}") 2>/dev/null
  fi
}

# Node.js: on the PATH, or where nvm, volta, fnm or a manual unpack put it (a menu entry does not see a terminal's PATH)
find_node() {
  local n
  n="$(command -v node 2>/dev/null)"; case "$n" in /mnt/[a-z]/*) n="" ;; esac   # inside WSL, not the Windows node.exe
  if [ -z "$n" ]; then n="$(bash -lc 'command -v node' 2>/dev/null | tail -n 1)"; case "$n" in /mnt/[a-z]/*|"") n="" ;; esac; fi
  if [ -z "$n" ]; then
    for c in "$HOME/node/bin/node" "$HOME/.volta/bin/node" "$HOME/.local/bin/node" /usr/local/bin/node /usr/bin/node \
             $(ls -d "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node 2>/dev/null | sort -V -r); do
      [ -x "$c" ] && { n="$c"; break; }
    done
  fi
  printf '%s' "$n"
}

if ! up; then
  NODE="$(find_node)"
  if [ -z "$NODE" ]; then problem "Switchboard needs Node.js, and it was not found. Install it from nodejs.org or your package manager, then open Switchboard again."; exit 1; fi
  mkdir -p "$DATA"
  cd "$ROOT" || exit 1
  # its own session, so closing the terminal or the menu entry does not stop it (or the models it started)
  setsid "$NODE" server.js >"$DATA/switchboard.log" 2>"$DATA/switchboard.err.log" </dev/null &
  for _ in $(seq 1 66); do up && break; sleep 0.3; done
  if ! up; then problem "Switchboard did not start. The reason is in: $DATA/switchboard.err.log"; exit 1; fi
fi

[ "${1:-}" = "--no-window" ] && { echo "Switchboard is running at $URL"; exit 0; }

# signed in: a one-time code for this window, asked for with the key only this user can read
# The key goes only to a program that first proves it holds the same key (another program may have taken the port while
# Switchboard was down), and never on a command line, where other users of this computer could read it.
NODE="${NODE:-$(find_node)}"
if [ -r "$DATA/launch.key" ] && [ -n "$NODE" ] && command -v curl >/dev/null 2>&1; then
  NONCE="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
  GOT="$(curl -sS -m 5 "${URL}api/ping?nonce=$NONCE" 2>/dev/null | sed -n 's/.*"proof":"\([0-9a-f]*\)".*/\1/p')"
  WANT="$("$NODE" -e "const c=require('crypto'),f=require('fs');process.stdout.write(c.createHmac('sha256',f.readFileSync(process.argv[1],'utf8').trim()).update('switchboard-ping:'+process.argv[2]).digest('hex'))" "$DATA/launch.key" "$NONCE" 2>/dev/null)"
  if [ -n "$GOT" ] && [ "$GOT" = "$WANT" ]; then
    CODE="$(printf 'X-Switchboard-Key: %s\n' "$(cat "$DATA/launch.key")" | curl -sS -m 5 -X POST -H 'Content-Type: application/json' -H @- -d '{}' "${URL}api/auth/code" 2>/dev/null | sed -n 's/.*"code":"\([A-Za-z0-9_-]*\)".*/\1/p')"
    [ -n "$CODE" ] && URL="${URL}#code=${CODE}"
  fi
fi

# its own window when Chromium, Chrome, Edge or Brave is here, else a tab in the default browser
for b in chromium chromium-browser google-chrome google-chrome-stable microsoft-edge microsoft-edge-stable brave-browser; do
  if command -v "$b" >/dev/null 2>&1; then
    setsid "$b" "--app=$URL" --window-size=1320,900 >/dev/null 2>&1 </dev/null &
    exit 0
  fi
done
if command -v xdg-open >/dev/null 2>&1; then setsid xdg-open "$URL" >/dev/null 2>&1 </dev/null & exit 0; fi
echo "Switchboard is running. Open $URL in a browser."
