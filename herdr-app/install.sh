#!/bin/sh
# Copies this repository's Herdr layouts, themes and mods into the app home.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
home="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
src="$here/mods"
dest="$home/mods"

mkdir -p "$home/layouts" "$home/themes"
rsync -rc "$here/layouts/" "$home/layouts/"
rsync -rc "$here/themes/" "$home/themes/"

for mod in "$src"/*/; do
  name="$(basename "$mod")"
  mkdir -p "$dest/$name"
  # -c without -t: an unchanged file is not rewritten, so the app does not reload it.
  rsync -rc --exclude=gpui-kit.d.ts --exclude=jsconfig.json "$mod" "$dest/$name/"
done
