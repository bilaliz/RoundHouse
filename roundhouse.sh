#!/usr/bin/env bash
# Opens RoundHouse on Linux: starts the server if it is not running, then shows the window.
# The same thing launch.ps1 does on Windows. Run it from a terminal, or from the menu entry that
# install-linux.sh adds.
set -u

ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
DATA="${ROUNDHOUSE_DATA:-${XDG_DATA_HOME:-$HOME/.local/share}/roundhouse}"
# the same rule as lib/port.js: ROUNDHOUSE_PORT, else the port chosen in Settings, else 7777
address() { PORT="$1"; URL="http://127.0.0.1:${PORT}/"; }
CHOSEN="$(head -n 1 "$DATA/port.txt" 2>/dev/null | tr -cd '0-9')"; case "$CHOSEN" in ????|?????) ;; *) CHOSEN="" ;; esac
address "${ROUNDHOUSE_PORT:-${CHOSEN:-7777}}"

problem() {
  if command -v zenity >/dev/null 2>&1 && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then zenity --warning --title=RoundHouse --text="$1" >/dev/null 2>&1
  elif command -v kdialog >/dev/null 2>&1 && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then kdialog --title RoundHouse --sorry "$1" >/dev/null 2>&1
  elif command -v notify-send >/dev/null 2>&1; then notify-send RoundHouse "$1"
  fi
  echo "RoundHouse: $1" >&2
}

# RoundHouse answers (any answer: an older one has no /api/ping)
up() {
  if command -v curl >/dev/null 2>&1; then curl -sS -m 2 -o /dev/null "${URL}api/ping" 2>/dev/null
  elif command -v wget >/dev/null 2>&1; then wget -q -T 2 -O /dev/null "${URL}api/ping" 2>/dev/null
  else (exec 3<>"/dev/tcp/127.0.0.1/${PORT}") 2>/dev/null
  fi
}

# RoundHouse needs Node.js 24. What is too old is kept only to say so.
new_enough() { [ "$("$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 24 ] 2>/dev/null; }

# Node.js: the copy an installer put beside RoundHouse, else on the PATH, or where nvm, volta, fnm or a manual unpack put it (a menu entry does not see a terminal's PATH)
find_node() {
  local n c old=""
  [ -x "$ROOT/node/bin/node" ] && { printf '%s' "$ROOT/node/bin/node"; return; }
  n="$(command -v node 2>/dev/null)"; case "$n" in /mnt/[a-z]/*) n="" ;; esac   # inside WSL, not the Windows node.exe
  if [ -n "$n" ] && ! new_enough "$n"; then old="$n"; n=""; fi
  if [ -z "$n" ]; then n="$(bash -lc 'command -v node' 2>/dev/null | tail -n 1)"; case "$n" in /mnt/[a-z]/*|"") n="" ;; esac; fi
  if [ -n "$n" ] && ! new_enough "$n"; then old="$n"; n=""; fi
  if [ -z "$n" ]; then
    for c in "$HOME/node/bin/node" "$HOME/.volta/bin/node" "$HOME/.local/bin/node" /usr/local/bin/node /usr/bin/node \
             $(ls -d "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node 2>/dev/null | sort -V -r); do
      [ -x "$c" ] && new_enough "$c" && { n="$c"; break; }
    done
  fi
  printf '%s' "${n:-$old}"
}

# for install-linux.sh, which needs the same Node.js
[ "${1:-}" = "--which-node" ] && { find_node; exit 0; }

# Another program has the port: offers one that is free, and keeps it for the next time.
ask() {
  case "${ROUNDHOUSE_NO_DIALOG:-}" in yes) return 0 ;; ?*) return 1 ;; esac
  if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v zenity >/dev/null 2>&1; then zenity --question --no-markup --title=RoundHouse --text="$1" >/dev/null 2>&1
  elif [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v kdialog >/dev/null 2>&1; then kdialog --title RoundHouse --yesno "$1" >/dev/null 2>&1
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
if up && command -v curl >/dev/null 2>&1 && ! curl -sS -m 5 "${URL}api/ping" "$URL" 2>/dev/null | grep -qE '"app": *"(roundhouse|switchboard)"|<title>(RoundHouse|Switchboard)'; then move_port; fi
if ! up; then
  NODE="$(find_node)"
  if [ -z "$NODE" ]; then problem "RoundHouse needs Node.js, and it was not found. Install it from nodejs.org or your package manager, then open RoundHouse again."; exit 1; fi
  if [ "$NODE" != "$ROOT/node/bin/node" ] && ! new_enough "$NODE"; then problem "RoundHouse needs Node.js 24 or later, and this computer has $("$NODE" -v 2>/dev/null). Install a newer one from nodejs.org, then open RoundHouse again."; exit 1; fi
  mkdir -p "$DATA"
  cd "$ROOT" || exit 1
  # its own session, so closing the terminal or the menu entry does not stop it (or the models it started)
  start() {
    setsid "$NODE" server.js >"$DATA/roundhouse.log" 2>"$DATA/roundhouse.err.log" </dev/null &
    SERVER=$!
    for _ in $(seq 1 200); do up && break; kill -0 "$SERVER" 2>/dev/null || break; sleep 0.3; done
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
if [ -n "$NODE" ]; then
  LINK="$(ROUNDHOUSE_PORT="$PORT" ROUNDHOUSE_DATA="$DATA" "$NODE" "$ROOT/scripts/sign-in-link.js" --url 2>/dev/null)"
  [ -n "$LINK" ] && URL="$LINK"
fi

# its own window when Chromium, Chrome, Edge or Brave is here, else a tab in the default browser
for b in chromium chromium-browser google-chrome google-chrome-stable microsoft-edge microsoft-edge-stable brave-browser; do
  if command -v "$b" >/dev/null 2>&1; then
    setsid "$b" "--app=$URL" --window-size=1320,900 >/dev/null 2>&1 </dev/null &
    exit 0
  fi
done
if command -v xdg-open >/dev/null 2>&1; then setsid xdg-open "$URL" >/dev/null 2>&1 </dev/null & exit 0; fi
echo "RoundHouse is running. Open $URL in a browser."
