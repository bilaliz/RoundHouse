#!/bin/bash
# Opens RoundHouse on a Mac: starts the server if it is not running, then shows it in your browser. The same thing
# launch.ps1 does on Windows and roundhouse.sh on Linux. Double-click it in Finder, or run it from Terminal.
# It uses only what every Mac has (bash 3.2, curl, sed), and never git, python3 or make: until Apple's Command Line Tools
# are installed, those open a window that asks for them.
set -u

SELF="${BASH_SOURCE[0]}"
while [ -L "$SELF" ]; do
  TO="$(readlink "$SELF")"; case "$TO" in /*) SELF="$TO" ;; *) SELF="$(dirname "$SELF")/$TO" ;; esac
done
ROOT="$(cd "$(dirname "$SELF")" && pwd)"
DATA="${ROUNDHOUSE_DATA:-$HOME/Library/Application Support/RoundHouse}"
# the same rule as lib/port.js: ROUNDHOUSE_PORT, else the port chosen in Settings, else 7777
address() { PORT="$1"; URL="http://127.0.0.1:${PORT}/"; }
CHOSEN="$(head -n 1 "$DATA/port.txt" 2>/dev/null | tr -cd '0-9')"; case "$CHOSEN" in ????|?????) ;; *) CHOSEN="" ;; esac
address "${ROUNDHOUSE_PORT:-${CHOSEN:-7777}}"

# said in a window too, because Finder and a start at sign-in show no text (not over ssh, where nobody sees the screen)
problem() {
  echo "RoundHouse: $1" >&2
  if [ -z "${SSH_CONNECTION:-}" ] && [ -z "${ROUNDHOUSE_NO_DIALOG:-}" ] && command -v osascript >/dev/null 2>&1; then
    osascript -e 'on run argv' -e 'display dialog (item 1 of argv) with title "RoundHouse" buttons {"Close"} default button 1 giving up after 120' -e 'end run' "$1" >/dev/null 2>&1
  fi
}

# Something takes connections on the port. Not "it answers in time": on a busy computer an answer can take many seconds, and
# RoundHouse would then be taken for closed and started a second time.
up() { (exec 3<>"/dev/tcp/127.0.0.1/${PORT}") 2>/dev/null; }

# RoundHouse needs Node.js 24. What is too old is kept only to say so.
new_enough() { [ "$("$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 24 ] 2>/dev/null; }

# Node.js: the copy an installer put beside RoundHouse, else on the PATH, or where its own installer, Homebrew, nvm, volta or fnm put it (Finder does not see Terminal's PATH)
find_node() {
  local n c v old=""
  [ -x "$ROOT/node/bin/node" ] && { printf '%s' "$ROOT/node/bin/node"; return; }
  n="$(command -v node 2>/dev/null)"
  if [ -n "$n" ] && ! new_enough "$n"; then old="$n"; n=""; fi
  if [ -z "$n" ]; then
    for c in /usr/local/bin/node /opt/homebrew/bin/node "$HOME/.volta/bin/node" "$HOME/.local/bin/node" "$HOME/node/bin/node"; do
      [ -x "$c" ] && new_enough "$c" && { n="$c"; break; }
    done
  fi
  if [ -z "$n" ]; then   # the newest of the versions nvm or fnm keeps
    n="$(for c in "$HOME"/.nvm/versions/node/*/bin/node "$HOME/Library/Application Support/fnm/node-versions"/*/installation/bin/node "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node; do
      [ -x "$c" ] || continue
      v="$(printf '%s' "$c" | sed -n 's|.*/v\([0-9]*\)\.\([0-9]*\)\.\([0-9]*\)/.*|\1 \2 \3|p')"; [ -n "$v" ] || continue
      # shellcheck disable=SC2086
      printf '%05d%05d%05d %s\n' $v "$c"
    done | sort -r | sed -n '1s/^[0-9]* //p')"
  fi
  printf '%s' "${n:-$old}"
}

# Another program has the port: offers one that is free, and keeps it for the next time.
ask() {
  case "${ROUNDHOUSE_NO_DIALOG:-}" in yes) return 0 ;; ?*) return 1 ;; esac
  if [ -z "${SSH_CONNECTION:-}" ] && command -v osascript >/dev/null 2>&1; then
    osascript -e 'on run argv' -e 'display dialog (item 1 of argv) with title "RoundHouse" buttons {"Cancel", "Use port " & (item 2 of argv)} default button 2 cancel button 1' -e 'end run' "$1" "$2" >/dev/null 2>&1
  elif [ -t 0 ]; then printf 'RoundHouse: %s [y/N] ' "$1" >&2; read -r REPLY; case "$REPLY" in [yY]*) return 0 ;; esac; return 1
  else return 1; fi
}
move_port() {
  local free=""
  [ -n "$NODE" ] || NODE="$(find_node)"
  [ -z "${ROUNDHOUSE_PORT:-}" ] && [ -n "$NODE" ] && free="$(ROUNDHOUSE_DATA="$DATA" "$NODE" "$ROOT/scripts/port.js" --free 2>/dev/null)"
  if [ -n "$free" ] && ask "Another program is using port $PORT, which RoundHouse needs. Open RoundHouse on port $free instead? It then stays on that port, and apps that use it need the new address: http://127.0.0.1:$free/v1" "$free" \
    && ROUNDHOUSE_DATA="$DATA" "$NODE" "$ROOT/scripts/port.js" "$free" >/dev/null; then address "$free"; return; fi
  problem "Another program is using port $PORT, which RoundHouse needs. Close that program, then open RoundHouse again."; exit 1
}

NODE=""
# another program can sit on the same port: only RoundHouse gives its name there (an old one in its page's title)
if up && ! curl -sS -m 30 "${URL}api/ping" "$URL" 2>/dev/null | grep -qE '"app": *"(roundhouse|switchboard)"|<title>(RoundHouse|Switchboard)'; then move_port; fi
if ! up; then
  NODE="$(find_node)"
  if [ -z "$NODE" ]; then problem "RoundHouse needs Node.js 24 or newer, and it was not found. Install it from nodejs.org, then open RoundHouse again."; exit 1; fi
  if [ "$NODE" != "$ROOT/node/bin/node" ] && ! new_enough "$NODE"; then problem "RoundHouse needs Node.js 24 or later, and this Mac has $("$NODE" -v 2>/dev/null). Install a newer one from nodejs.org, then open RoundHouse again."; exit 1; fi
  mkdir -p "$DATA"
  cd "$ROOT" || exit 1
  # its own session, so closing the Terminal window does not stop it (or the models it started). macOS has no setsid
  # command, so Node starts the server apart from itself.
  start() {
  SERVER="$("$NODE" -e 'const fs = require("fs"), d = process.argv[1]; const f = n => fs.openSync(require("path").join(d, n), "w");
    const c = require("child_process").spawn(process.execPath, ["server.js"], { detached: true, stdio: ["ignore", f("roundhouse.log"), f("roundhouse.err.log")] }); c.unref(); console.log(c.pid);' "$DATA")"
  i=0; while [ $i -lt 200 ]; do up && break; kill -0 "$SERVER" 2>/dev/null || break; sleep 0.3; i=$((i + 1)); done
  }
  start
  if ! up && grep -q '^Port [0-9]* is in use' "$DATA/roundhouse.err.log" 2>/dev/null; then move_port; start; fi   # a program that is no website has the port
  if ! up; then problem "RoundHouse did not start. $(grep -m 1 'Error: ' "$DATA/roundhouse.err.log" 2>/dev/null || grep -v '^[[:space:]]*$' "$DATA/roundhouse.err.log" 2>/dev/null | tail -n 1)"$'\n'"More is in $DATA/roundhouse.err.log"; exit 1; fi
fi

[ "${1:-}" = "--no-window" ] && { echo "RoundHouse is running at $URL"; exit 0; }

# signed in: a one-time code for this window, asked for with the key only this user can read
# The key goes only to a program that first proves it holds the same key (another program may have taken the port while
# RoundHouse was down), and never on a command line, where other users of this computer could read it.
[ -n "$NODE" ] || NODE="$(find_node)"
if [ -r "$DATA/launch.key" ] && [ -n "$NODE" ]; then
  NONCE="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
  GOT="$(curl -sS -m 30 "${URL}api/ping?nonce=$NONCE" 2>/dev/null | sed -n 's/.*"proof":"\([0-9a-f]*\)".*/\1/p')"
  WANT="$("$NODE" -e "const c=require('crypto'),f=require('fs');process.stdout.write(c.createHmac('sha256',f.readFileSync(process.argv[1],'utf8').trim()).update('roundhouse-ping:'+process.argv[2]).digest('hex'))" "$DATA/launch.key" "$NONCE" 2>/dev/null)"
  if [ -n "$GOT" ] && [ "$GOT" = "$WANT" ]; then
    CODE="$(printf 'X-RoundHouse-Key: %s\n' "$(cat "$DATA/launch.key")" | curl -sS -m 30 -X POST -H 'Content-Type: application/json' -H @- -d '{}' "${URL}api/auth/code" 2>/dev/null | sed -n 's/.*"code":"\([A-Za-z0-9_-]*\)".*/\1/p')"
    [ -n "$CODE" ] && URL="${URL}#code=${CODE}"
  fi
fi

if open "$URL" 2>/dev/null; then echo "RoundHouse is running and open in your browser. You can close this window."; exit 0; fi
echo "RoundHouse is running. Open http://127.0.0.1:${PORT}/ in a browser."
