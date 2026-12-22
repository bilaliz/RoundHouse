#!/bin/bash
# What a double-click on RoundHouse.app runs: the same launcher as in a copy from source.
APP="$(cd "$(dirname "$0")/../Resources/app" && pwd -P)"
exec /bin/bash "$APP/RoundHouse.command"
