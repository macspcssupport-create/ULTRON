#!/bin/sh
# ULTRON installer for macOS / Linux (Windows: use INSTALL ULTRON.bat)
set -e
cd "$(dirname "$0")/app"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20 or newer is needed. Install the LTS version from https://nodejs.org, then run this again."
  exit 1
fi
MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$MAJOR" -lt 20 ]; then
  echo "Node.js $MAJOR found; version 20 or newer is needed."
  exit 1
fi
command -v ffmpeg >/dev/null 2>&1 || echo "Tip: install ffmpeg for video editing (macOS: brew install ffmpeg)."
echo "Installing Ultron's engine (about 300 MB)..."
npm install --omit=dev --no-audit --no-fund --loglevel=error
echo "Done. Start ULTRON with ./start-mac-linux.sh"
