#!/bin/sh
# Copies this repository's herdr-app mods into the app home. Other mods are left alone.
set -eu

src="$(cd "$(dirname "$0")" && pwd)/mods"
dest="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}/mods"

for mod in "$src"/*/; do
  name="$(basename "$mod")"
  mkdir -p "$dest/$name"
  # -c without -t: an unchanged file is not rewritten, so the app does not reload it.
  rsync -rc --exclude=gpui-kit.d.ts --exclude=jsconfig.json "$mod" "$dest/$name/"
done
