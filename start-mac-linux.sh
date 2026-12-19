#!/bin/sh
# Starts ULTRON in the background and opens its window. Add --demo for the scripted demo.
cd "$(dirname "$0")/app" || exit 1
nohup node server.js "$@" >/dev/null 2>&1 &
echo "ULTRON is starting; its window will open in a moment."
