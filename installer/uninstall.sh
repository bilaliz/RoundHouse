#!/bin/sh
# Removes the RoundHouse this file belongs to, with its icon, menu entry and start at sign-in (Linux and macOS).
# Your settings, sign-ins, run history and models are kept; the last line says where the settings are.
main() {
  APP="$(cd "$(dirname "$0")" && pwd -P)" || exit 1
  [ -f "$APP/installed.json" ] && [ -x "$APP/node/bin/node" ] || { echo "$APP was not made by the RoundHouse installer, so nothing was removed." >&2; exit 1; }
  "$APP/node/bin/node" "$APP/lib/installed.js" clean
  [ $? != 3 ] || exit 1   # it still runs, and said so
  TOP="$APP"
  case "$APP" in *.app/Contents/Resources/app)
    TOP="${APP%/Contents/Resources/app}"
    pkgutil --volume "$HOME" --forget io.roundhouse.app >/dev/null 2>&1 ;;
  esac
  cd / && rm -rf "$TOP" || exit 1
  exit 0
}
main "$@"
