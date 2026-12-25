#!/bin/sh
# Usage: ./home.sh name. Makes run/name, a fresh foreman directory signed in through the owner's auth.json.
set -e
home="$(cd "$(dirname "$0")" && pwd)/run/$1"
mkdir -p "$home/agent"
[ -L "$home/agent/auth.json" ] || ln -s "$HOME/.pi/agent/auth.json" "$home/agent/auth.json"
[ -e "$home/agent/settings.json" ] || echo '{ "cacheWarming": "off" }' > "$home/agent/settings.json"
echo "$home"
