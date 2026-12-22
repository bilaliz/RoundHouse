#!/bin/sh
# RoundHouse @VERSION@ for Linux (@ARCH@). Installs for you only, into your home folder: no administrator rights, and
# nothing is downloaded (Node.js is inside). Run it with:  sh @FILE@
#   --yes               install without asking anything, with the desktop icon
#   --no-desktop-icon   without the desktop icon
#   --uninstall         remove RoundHouse. Your settings and models are kept
#   --help              show this
# The program itself follows the last line of this script, as a tar.gz.
set -eu
VERSION='@VERSION@'; ARCH='@ARCH@'; SKIP=@SKIP@; BYTES=@BYTES@; SUM='@SUM@'
APP="${XDG_DATA_HOME:-$HOME/.local/share}/roundhouse-app"
MODE=install; ASK=1; ICON=ask
for a in "$@"; do
  case "$a" in
    --yes|-y) ASK=0 ;;
    --no-desktop-icon) ICON=no ;;
    --uninstall) MODE=uninstall ;;
    --help|-h) sed -n '2,7s/^# \{0,1\}//p' "$0"; exit 0 ;;
    *) echo "RoundHouse does not know the option $a. Run it with --help to see the options." >&2; exit 2 ;;
  esac
done

# started by a double-click there is no terminal, so questions and problems come in a window where the desktop has one
WINDOW=""
if [ ! -t 0 ] && [ "$ASK" = 1 ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
  if command -v zenity >/dev/null 2>&1; then WINDOW=zenity; elif command -v kdialog >/dev/null 2>&1; then WINDOW=kdialog; fi
fi
tell() {
  echo "$1"
  case "$WINDOW" in zenity) zenity --info --no-markup --title=RoundHouse --text="$1" >/dev/null 2>&1 || true ;; kdialog) kdialog --title RoundHouse --msgbox "$1" >/dev/null 2>&1 || true ;; esac
}
fail() {
  echo "$1" >&2
  case "$WINDOW" in zenity) zenity --error --no-markup --title=RoundHouse --text="$1" >/dev/null 2>&1 || true ;; kdialog) kdialog --title RoundHouse --error "$1" >/dev/null 2>&1 || true ;; esac
  exit 1
}
yes_no() {   # Enter, and the button already chosen, mean yes
  case "$WINDOW" in
    zenity) zenity --question --no-markup --title=RoundHouse --text="$1" --ok-label="$2" --cancel-label="$3" >/dev/null 2>&1; return ;;
    kdialog) kdialog --title RoundHouse --yesno "$1" --yes-label "$2" --no-label "$3" >/dev/null 2>&1; return ;;
  esac
  [ -t 0 ] || return 0
  printf '%s [Y/n] ' "$1"; read -r answer || answer=""
  case "$answer" in [Nn]*) return 1 ;; esac
}

[ "$(id -u)" != 0 ] || fail "Run this without sudo: RoundHouse installs for one person, into the home folder."
if [ "$MODE" = uninstall ]; then
  [ -f "$APP/uninstall.sh" ] || fail "RoundHouse is not installed in $APP."
  said="$(sh "$APP/uninstall.sh")" || fail "RoundHouse could not be removed completely. $said"
  tell "$said"; exit 0
fi

[ "$(uname -s)" = Linux ] || fail "This file is for Linux. The page you got it from has one for Windows and for macOS."
case "$(uname -m)" in x86_64|amd64) HERE=x64 ;; aarch64|arm64) HERE=arm64 ;; *) HERE="$(uname -m)" ;; esac
[ "$HERE" = "$ARCH" ] || fail "This file is for $ARCH processors, and this computer has $HERE. Download the other Linux file."
if [ -e "$APP" ] && [ ! -f "$APP/installed.json" ]; then fail "$APP is already there and was not made by this installer. Move it away, then run this again."; fi
[ "$(tail -n "+$SKIP" "$0" | wc -c | tr -d ' ')" = "$BYTES" ] || fail "This file is not complete. Download it again."
if command -v sha256sum >/dev/null 2>&1; then
  [ "$(tail -n "+$SKIP" "$0" | sha256sum | cut -d ' ' -f 1)" = "$SUM" ] || fail "This file is damaged. Download it again."
fi

echo "Installing RoundHouse $VERSION into $APP"
NEW="$APP.new.$$"
trap 'rm -rf "$NEW"' EXIT
trap 'exit 1' HUP INT TERM
mkdir -p "$NEW"
tail -n "+$SKIP" "$0" | tar -xzf - -C "$NEW" || fail "RoundHouse could not be unpacked. Check that the disk of your home folder has 300 MB free."
"$NEW/node/bin/node" -e 0 2>/dev/null || fail "The Node.js inside does not run on this Linux: it needs glibc 2.28 or later and libstdc++. On Alpine and other musl systems, run RoundHouse from its source instead."
rh() { "$APP/node/bin/node" "$APP/lib/installed.js" "$@"; }
if [ -d "$APP" ]; then
  rh stop || fail "The RoundHouse that is running did not stop. Quit it in its Settings, then run this again."
  rm -rf "$APP.old"; mv "$APP" "$APP.old"
fi
mv "$NEW" "$APP"; rm -rf "$APP.old"
rh menu

CAN="$(rh can)"                                             # no on a computer without a desktop, over SSH, in WSL or a container
if [ "$ICON" = no ]; then rh settle refused
elif [ "$CAN" = yes ] && [ "$(rh decided)" = no ]; then
  if [ "$ASK" = 0 ] || yes_no "Put a RoundHouse icon on the desktop?" "Add icon" "No icon"; then rh icon || true; else rh settle refused; fi
fi

if [ "$ASK" = 1 ] && [ "$CAN" = yes ]; then
  echo "RoundHouse is installed. Opening it. Next time, use its icon or the applications menu."
  bash "$APP/roundhouse.sh" || true
else
  echo "RoundHouse is installed. Open it from the applications menu, or run: bash \"$APP/roundhouse.sh\""
fi
echo "To remove it: sh \"$APP/uninstall.sh\""
exit 0
