#!/bin/bash
# Double-click this file in Finder to start Canvas Notes.
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo "Canvas Notes needs Node.js (version 18 or newer), which is not installed."
  echo "Install it from https://nodejs.org (or: brew install node), then run this again."
  read -r -p "Press Return to close."
  exit 1
fi
exec node server.js --open "$@"
