#!/usr/bin/env bash
# Adds this folder's RoundHouse to the Linux applications menu and, unless you say no, puts its icon on the desktop.
#   bash install-linux.sh                     asks about the desktop icon; Enter means yes
#   bash install-linux.sh --yes               yes, without asking
#   bash install-linux.sh --no-desktop-icon   the menu entry only
#   bash install-linux.sh --remove            takes both away. RoundHouse, its settings and your models stay.
# Writes only into your home folder: no sudo needed. Run it again any time, for example after moving the folder.
set -eu

ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
WANT=ask
for a in "$@"; do
  case "$a" in
    --yes|-y|--desktop|--desktop-icon) WANT=yes ;;
    --no-desktop-icon) WANT=no ;;
    --remove) WANT=remove ;;
    *) sed -n '2,7s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"; [ "$a" = "--help" ] && exit 0; exit 2 ;;
  esac
done

NODE="$(bash "$ROOT/roundhouse.sh" --which-node)"
[ -n "$NODE" ] || { echo "RoundHouse needs Node.js 24 or later, and it was not found. Install it from nodejs.org or your package manager, then run this again." >&2; exit 1; }
rh() { "$NODE" "$ROOT/lib/installed.js" "$@"; }

if [ "$WANT" = remove ]; then
  rh undo
  echo "Removed the RoundHouse icon and menu entry."
  exit 0
fi

rh menu
if [ "$WANT" = ask ]; then
  WANT=yes
  if [ "$(rh can)" != yes ] || [ "$(rh decided)" = yes ]; then WANT=before     # nowhere to put it, or already answered
  elif [ -t 0 ]; then
    printf 'Put a RoundHouse icon on the desktop? [Y/n] '
    read -r answer || answer=""
    case "$answer" in [Nn]*) WANT=no ;; esac
  fi
  [ "$WANT" = yes ] && { rh icon || true; }
elif [ "$WANT" = yes ]; then rh icon --again || true
fi
[ "$WANT" = no ] && rh settle refused
exit 0
