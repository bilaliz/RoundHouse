@echo off
rem Opens RoundHouse. The same thing the desktop shortcut does.
start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0launch.ps1"
