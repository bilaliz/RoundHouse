#!/usr/bin/env bash
# Adds Switchboard to the Linux applications menu (and, with --desktop, to the desktop), with its icon.
# The Linux counterpart of make-shortcut.ps1. Run again any time to recreate it; run with --remove to take it away.
# Writes only into your home folder: no sudo needed.
set -eu

ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ICONS="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/scalable/apps"
ENTRY="$APPS/switchboard.desktop"
DESKTOP_DIR="$(command -v xdg-user-dir >/dev/null 2>&1 && xdg-user-dir DESKTOP || echo "$HOME/Desktop")"

if [ "${1:-}" = "--remove" ]; then
  rm -f "$ENTRY" "$ICONS/switchboard.svg" "$DESKTOP_DIR/switchboard.desktop"
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS" >/dev/null 2>&1 || true
  echo "Removed the Switchboard menu entry."
  exit 0
fi

mkdir -p "$APPS" "$ICONS"
# The icon is copied into the home folder: the app folder may be on a drive that is not mounted at login.
cp "$ROOT/public/icon.svg" "$ICONS/switchboard.svg"

# Exec runs the launcher through bash, so it works even where the drive does not keep the "executable" flag (NTFS).
# Paths are quoted for the .desktop format: a space in the folder name is fine.
q() { printf '"%s"' "$(printf '%s' "$1" | sed -e 's/\\/\\\\\\\\/g' -e 's/"/\\\\"/g' -e 's/`/\\\\`/g' -e 's/\$/\\\\$/g')"; }
cat >"$ENTRY" <<EOF
[Desktop Entry]
Type=Application
Version=1.0
Name=Switchboard
GenericName=Local model launcher
Comment=Start any local model on any engine
Exec=bash $(q "$ROOT/switchboard.sh")
Path=$ROOT
Icon=$ICONS/switchboard.svg
Terminal=false
Categories=Development;Utility;
Keywords=LLM;AI;model;llama;vllm;
StartupNotify=false
EOF
chmod +x "$ENTRY" "$ROOT/switchboard.sh" 2>/dev/null || true
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS" >/dev/null 2>&1 || true
echo "Menu entry created: $ENTRY"

if [ "${1:-}" = "--desktop" ] && [ -d "$DESKTOP_DIR" ]; then
  cp "$ENTRY" "$DESKTOP_DIR/switchboard.desktop"
  chmod +x "$DESKTOP_DIR/switchboard.desktop"
  # GNOME shows a desktop file as an app only once it is marked trusted
  command -v gio >/dev/null 2>&1 && gio set "$DESKTOP_DIR/switchboard.desktop" metadata::trusted true 2>/dev/null || true
  echo "Desktop icon created: $DESKTOP_DIR/switchboard.desktop"
fi

# --- the community benchmarks: asked once here (Switchboard asks on first start when this is skipped) ---
if [ -t 0 ] && [ ! -f "$ROOT/data/community-choice" ]; then
  echo
  echo "Community benchmarks: when a run ends, Switchboard can send its figures (engine, model, settings,"
  echo "graphics card, how busy the computer was, speed, memory, failures) to the community benchmarks."
  echo "Prompts, answers, file names and anything that points at you are never sent. People who share"
  echo "can see every community figure. You can change this in Settings at any time."
  printf "Share your benchmarks? [y/N] "
  read -r answer || answer=""
  mkdir -p "$ROOT/data"
  case "$answer" in [yY]*) echo yes > "$ROOT/data/community-choice"; echo "Thank you. Sharing is on." ;; *) echo no > "$ROOT/data/community-choice"; echo "Sharing is off." ;; esac
fi
