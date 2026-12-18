@echo off
rem Opens Switchboard. The same thing the desktop shortcut does.
start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0launch.ps1"
