#!/bin/sh
# Copies this repository's herdr-app mods and layouts into the app home. Other mods and layouts are left alone.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
home="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
src="$here/mods"
dest="$home/mods"

mkdir -p "$home/layouts"
rsync -rc "$here/layouts/" "$home/layouts/"

for mod in "$src"/*/; do
  name="$(basename "$mod")"
  mkdir -p "$dest/$name"
  # -c without -t: an unchanged file is not rewritten, so the app does not reload it.
  rsync -rc --exclude=gpui-kit.d.ts --exclude=jsconfig.json "$mod" "$dest/$name/"
done
