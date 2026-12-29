#!/bin/sh
# Takes every screenshot of Churn Studio in a Herdr of its own, after docs/screenshots/ of Herdr Power Tools
# (https://github.com/stefanoginella/herdr-powertools). Usage: sh herdr-app/test/shots.sh <output folder>
# SHOTS="<name> <name>" takes only those.
# With `--plan <plan> <evidence dir>` it takes only the plan's screens and records them (herdr-app/DESIGN.md).
set -eu

usage() { echo "usage: sh $0 <output folder> | sh $0 --plan <plan> <evidence dir>" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"
# The screens to take; empty takes all.
wanted="${SHOTS:+ $SHOTS}"
evidence=
if [ "${1:-}" = --plan ]; then
  [ $# -eq 3 ] || usage
  root="$(cd "$here/../.." && pwd)"
  plan="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
  mapping="$(cd "$root" && node "$here/check-layout.mjs" screens "$plan")"
  shots="$(sed -n -e 's/^ *shoot \([a-z0-9-]*\)$/\1/p' -e 's/^costs_at \([a-z0-9-]*\) .*/\1/p' "$here/shots.sh")"
  for name in $(printf '%s\n' "$mapping" | sed 's/ *=.*//'); do
    printf '%s\n' "$shots" | grep -qx -- "$name" ||
      { echo "shots: cannot take screen $name; it can take: $(echo $shots)" >&2; exit 1; }
    wanted="$wanted $name"
  done
  # The manifest names the committed tree of herdr-app.
  changed="$(git -C "$root" status --porcelain --untracked-files=normal -- herdr-app)"
  [ -z "$changed" ] || { printf 'shots: commit the changes under herdr-app first:\n%s\n' "$changed" >&2; exit 1; }
  mkdir -p "$3"
  evidence="$(cd "$3" && pwd)"
  rm -f "$evidence/manifest.json"
else
  [ $# -eq 1 ] || usage
  mkdir -p "$1"
  out="$(cd "$1" && pwd)"
fi
app="$(command -v herdr-app)"
hc="$(command -v hc)"

# Everything Herdr reads and writes is in this folder. Nothing of the caller's Herdr is kept.
made="$(mktemp -d /tmp/churn-shots.XXXXXX)" || { echo "shots: cannot make a temporary folder" >&2; exit 1; }
tmp="$(cd "$made" && pwd -P)"
for name in $(env | grep -E '^(HC|HERDR|CHURN|XDG)_' | cut -d= -f1); do unset "$name"; done
export HOME="$tmp/home" HERDR_APP_HOME="$tmp/app" HC_SOCKET="$tmp/c.sock" HC_SESSION=churn-shots
export CHURN_STATE_DIR="$tmp/state" CHURN_CONFIG_DIR="$tmp/config" CHURN_COMMAND="$here/churn.sh" TMPDIR="$tmp/tmp"
export SHELL=/bin/zsh HERDR_APP_NO_UPDATE=1 HERDR_APP_NO_SOUND=1 HERDR_TELEMETRY=0 GIT_CONFIG_NOSYSTEM=1

app_pid=
failed=0

running() { "$app" status >/dev/null 2>&1; }
cmd() { "$app" do "$@" >/dev/null; }

# start <width> <height>
start() {
  printf '{"state":"windowed","bounds":[0,25,%s,%s]}\n' "$1" "$2" >"$HERDR_APP_HOME/window.json"
  (cd "$tmp" && exec "$app" >>"$tmp/app.log" 2>&1) &
  app_pid=$!
  tries=0
  until running; do
    tries=$((tries + 1))
    [ $tries -lt 60 ] || { echo "shots: Herdr did not start, see its log: $(tail -3 "$tmp/app.log")" >&2; exit 1; }
    sleep 0.5
  done
  sleep 2
}

stop() {
  [ -n "$app_pid" ] || return 0
  "$app" do app.quit >/dev/null 2>&1 || true
  tries=0
  while kill -0 "$app_pid" 2>/dev/null; do
    tries=$((tries + 1))
    [ $tries -lt 20 ] || { kill "$app_pid" 2>/dev/null || true; break; }
    sleep 0.5
  done
  app_pid=
}

cleanup() {
  # Ends the terminals first, so that the core keeps none of them.
  for id in $spaces_made; do "$app" do space.close "{\"id\":\"$id\",\"confirmed\":true}" >/dev/null 2>&1 || true; done
  stop
  "$hc" server stop >/dev/null 2>&1 || true
  sleep 1
  rm -rf "$tmp"
}
spaces_made=
trap cleanup EXIT
trap 'exit 130' INT TERM

# ---- the home: a plain prompt, made-up projects, Studio and the helper that stages it ----

mkdir -p "$HOME/code/website" "$HOME/code/churn" "$HOME/code/docs-site" "$HERDR_APP_HOME/mods" "$CHURN_STATE_DIR" \
  "$CHURN_CONFIG_DIR" "$TMPDIR"
# A planned run keeps its screens here until all of them are taken.
if [ -n "$evidence" ]; then out="$tmp/shots"; mkdir "$out"; fi
printf 'PROMPT="%%F{4}%%~%%f main\n$ "\nHISTFILE=/dev/null\n' >"$HOME/.zshrc"

cat >"$HOME/shell.txt" <<'EOF'
$ git status -sb
## main...origin/main
 M src/retry.ts
$ npm test -- retry
 PASS  test/retry.test.ts
  ✓ requeues a failed send (12 ms)
  ✓ buries a job after 5 tries (3 ms)

Tests: 2 passed, 2 total
EOF
cat >"$HOME/driver.txt" <<'EOF'
09:41:07  CH-142  build   attempt 2 started
09:41:52  CH-141  test    running 48 checks
09:42:10  CH-144  blocked: needs the owner
09:43:31  CH-148  plan    started
EOF
cat >"$HOME/logs.txt" <<'EOF'
09:40:02 GET /          200  12 ms
09:40:02 GET /app.css   200   3 ms
09:40:11 GET /status    200  18 ms
EOF
cat >"$HOME/dev.txt" <<'EOF'
$ npm run dev

> website@1.4.0 dev
> vite

  Local:   http://localhost:5173/
  press h + enter to show help
EOF

docs="$HOME/code/docs-site"
printf '# Docs site\n' >"$docs/README.md"
git -C "$docs" init -q -b main
git -C "$docs" remote add origin https://example.com/you/docs-site.git
git -C "$docs" add README.md
git -C "$docs" -c user.name=you -c user.email=you@example.com commit -qm 'docs: start'

# Git repositories, so that a workspace's menu offers worktrees.
git -C "$HOME/code/website" init -q -b main
git -C "$HOME/code/churn" init -q -b main

sh "$here/../install.sh"
cp -R "$here/poke" "$HERDR_APP_HOME/mods/poke"
# The page of old records shows after two minutes. This copy waits one.
sed 's/STALE_AFTER = 120_000/STALE_AFTER = 60_000/' "$here/../mods/churn-studio/project.js" \
  >"$HERDR_APP_HOME/mods/churn-studio/project.js"
echo '{"zoom":1.0,"sounds":{"enabled":false},"telemetry":false,"updates":"off"}' >"$HERDR_APP_HOME/settings.json"
# Herdr's own welcome and update notice would cover the window.
version="$("$app" --version | awk '{ print $NF }')"
printf '{"last_run":"%s","presented":[]}\n' "$version" >"$HERDR_APP_HOME/update-notes.json"
echo '{"frame.welcomed":"done"}' >"$HERDR_APP_HOME/shared.json"

# ---- the steps a shot is made of ----

now() { echo "$(date +%s)000"; }

# showing <file>: the argv of a terminal that shows a file and stays open. A split runs its argv without a shell,
# and writes before its pane has a size, so it waits.
showing() { printf '["sh","-c","sleep 1; cat \\"$HOME/%s\\"; exec /bin/zsh"]' "$1"; }

# space <name>: a workspace in that project folder, its first terminal showing a file. Sets `made_space`.
space() {
  made_space="$("$app" do space.new "{\"name\":\"$1\",\"folder\":\"$HOME/code/$1\",\"machine\":\"\",\"argv\":[\"cat\",\"$HOME/$2\"]}" |
    sed -n 's/.*"space": *"\([^"]*\)".*/\1/p')"
  spaces_made="$spaces_made $made_space"
  at=$made_space
}

# select <space id>: `at` is the selected workspace, which view() names so that the panel keeps the project it gives.
select_space() { cmd space.select "{\"id\":\"$1\"}"; at=$1; }

# poke <json members>: puts them into shared state.
poke() {
  printf '{%s}\n' "$1" >"$HERDR_APP_HOME/poke.json"
  cmd mod.open '{"name":"poke"}'
  sleep 1
}

# view [filter] [open orders] [project]: what the factory shows. The keys are those of DESIGN.md.
view() {
  printf '"churn.studio.view":{"space":"%s","project":%s,"closed":{},"filter":%s,"groups":{},"open":{%s},"more":{},"sort":"oldest","listSort":"newest"},"churn.studio.open":false,"churn.studio.costs":null' \
    "$at" "${3:-\"/tmp/demo/churn\"}" "${1:-null}" "${2:-}"
}

# fresh <stand-in mode> <both|factory|terminals> [json members]: mods that start anew and read the stand-in.
fresh() {
  echo "$1" >"$CHURN_STATE_DIR/stand-in"
  cmd layout.switch '{"name":"main"}'
  sleep 1
  poke "${3:-$(view)}"
  cmd layout.switch '{"name":"churn-studio"}'
  case $2 in
    both) show sheet factory; hide rail ;;
    factory) show factory rail; hide sheet ;;
    terminals) show sheet; hide factory rail ;;
  esac
  sleep 4
}
show() { for id in "$@"; do cmd layout.show "{\"id\":\"$id\"}"; done; }
hide() { for id in "$@"; do cmd layout.hide "{\"id\":\"$id\"}"; done; }

# ask <what> [json members]: opens what a button would.
ask() {
  poke "\"churn.studio.show\":{\"at\":$(now),\"what\":\"$1\"${2:+,$2}}"
  sleep 2
}

close_overlay() { cmd overlay.close || true; sleep 1; }

# want <name>...: whether any of these shots is taken.
want() {
  [ -n "$wanted" ] || return 0
  for shot in "$@"; do
    case "$wanted " in *" $shot "*) return 0 ;; esac
  done
  return 1
}

# shoot <name>
shoot() {
  want "$1" || return 0
  sleep 1
  if "$app" shot "$out/$1.png" >/dev/null && [ -s "$out/$1.png" ] && "$app" status | grep -q '"errors": \[\]'; then
    echo "ok      $1.png"
  else
    echo "FAILED  $1.png"
    "$app" status >&2 || true
    failed=1
  fi
}

# ---- the shots ----

start 1280 820
cmd layout.switch '{"name":"churn-studio"}'
space website dev.txt
website=$made_space
space docs-site logs.txt
docs_space=$made_space
space churn shell.txt
churn=$made_space

if want both; then
  fresh normal both
  shoot both
fi

if want factory-overview work-list; then
  fresh normal factory
  shoot factory-overview
  shoot work-list
fi

# The Costs page, which the menu opens. `costs <days> [order]` is the shared key it sets, with the order that is open.
costs() { printf '%s,"churn.studio.costs":{"days":%s,"open":%s}' "$(view)" "$1" "${2:-null}"; }
if want costs; then
  fresh normal factory "$(costs 1)"
  shoot costs
fi
if want costs-7-days; then
  fresh normal factory "$(costs 7)"
  shoot costs-7-days
fi
if want costs-loading; then
  fresh costs-slow factory "$(costs 1)"
  shoot costs-loading
fi
if want costs-empty; then
  fresh costs-empty factory "$(costs 1)"
  shoot costs-empty
fi
if want costs-unreadable; then
  fresh costs-old factory "$(costs 1)"
  shoot costs-unreadable
fi

if want needs-you; then
  fresh normal factory "\"churn.studio.view\":{\"space\":\"$at\",\"project\":\"all\",\"closed\":{},\"filter\":null,\"groups\":{},\"open\":{},\"more\":{},\"sort\":\"oldest\",\"listSort\":\"newest\"},\"churn.studio.open\":true"
  shoot needs-you
fi

if want order-expanded; then
  fresh normal factory "$(view null '"/tmp/demo/churn\nchurn/rate-limit":true')"
  shoot order-expanded
fi

if want pipeline-test-selected; then
  fresh normal factory "$(view '"test"')"
  shoot pipeline-test-selected
fi

if want new-work project-switcher menu-and-commands action-form action-merge sidebar-menu; then
  text='Jobs disappear when a send fails. Requeue them with a backoff, and bury a job after five tries.'
  fresh normal both "$(view),\"churn.studio.drafts\":{\"/tmp/demo/churn\":{\"repo\":\"/tmp/demo/churn\",\"kind\":\"request\",\"title\":\"\",\"text\":\"$text\",\"origin\":\"owner\",\"attested\":{\"text\":\"$text\",\"title\":\"\"},\"pasted\":false,\"foreign\":false,\"submit\":{\"state\":\"editing\"}}}"
  poke "\"churn.studio.new\":$(now)"
  sleep 2
  shoot new-work
  close_overlay

  ask projects
  shoot project-switcher
  close_overlay

  ask guide
  shoot menu-and-commands
  close_overlay

  ask action '"id":"churn/rate-limit","action":"Reply"'
  shoot action-form
  close_overlay

  ask action '"id":"churn/owner-paths","action":"Merge"'
  shoot action-merge
  close_overlay

  ask side-menu "\"space\":\"$churn\""
  shoot sidebar-menu
  close_overlay
fi

# The terminals: a split beside the shell, and a second tab. A terminal keeps the lines as it first wrapped them,
# so the panes are made at the width they are shot at. `not-onboarded` shows them too.
if want tabs-terminals-only tabs-menu not-onboarded; then
  select_space "$website"
  fresh normal terminals
  cmd pane.split "{\"direction\":\"right\",\"argv\":$(showing driver.txt)}"
  cmd pane.rename '{"name":"build-box"}'
  cmd pane.split "{\"direction\":\"down\",\"argv\":$(showing logs.txt)}"
  cmd pane.rename '{"name":"Logs"}'
  cmd tab.new "{\"name\":\"Driver\",\"argv\":$(showing driver.txt),\"focus\":false}"
  sleep 2
  shoot tabs-terminals-only
  ask tab-menu
  shoot tabs-menu
  close_overlay
fi

# Later shots show this tab too.
select_space "$churn"
cmd tab.new "{\"name\":\"Driver\",\"argv\":$(showing driver.txt),\"focus\":false}"
if want work-list-both; then
  fresh normal both
  shoot work-list-both
fi

select_space "$docs_space"
cmd tab.rename "{\"name\":\"Onboard · docs-site\"}"
if want onboarding; then
  fresh onboarding both "$(view null '' "\"$docs\""),\"churn.studio.onboard\":{\"repo\":\"$docs\",\"at\":$(now)}"
  poke "\"churn.studio.ask\":{\"type\":\"project\",\"repo\":\"$docs\",\"at\":$(now)}"
  sleep 3
  shoot onboarding
fi

# A workspace whose repository is not onboarded: the panel follows it from a view that names none.
if want not-onboarded; then
  select_space "$website"
  fresh normal both '"churn.studio.view":{"project":null},"churn.studio.open":false'
  shoot not-onboarded
fi
select_space "$churn"

all=$(view null '' '"all"')
if want empty-not-installed; then
  fresh missing both "$all"
  shoot empty-not-installed
fi
if want empty-no-projects; then
  fresh empty both "$all"
  shoot empty-no-projects
fi
if want empty-nothing-needs-you; then
  fresh quiet both "$(view null '' '"all"' | sed 's/"churn.studio.open":false/"churn.studio.open":true/')"
  shoot empty-nothing-needs-you
fi
if want empty-unreadable; then
  fresh broken both "$all"
  shoot empty-unreadable
fi
if want empty-stale; then
  fresh quiet both
  echo broken >"$CHURN_STATE_DIR/stand-in"
  sleep 66
  shoot empty-stale
fi

# Other window sizes need a new window.
if want narrow-900; then
  stop
  start 900 820
  fresh normal both
  shoot narrow-900
fi

if want wide; then
  stop
  start 3440 1330
  fresh normal both "$(view null '"/tmp/demo/churn\nchurn/rate-limit":true')"
  shoot wide
  size="$(sips -g pixelWidth -g pixelHeight "$out/wide.png" | awk '/pixel/ { printf "%s ", $2 }')"
  echo "        wide.png is ${size}pixels"
fi

# The Costs page at the panel widths of DESIGN.md. The window is the panel and the rail (40) with the sidebar
# (232), which is folded (52) in a narrow window.
# costs_at <name> <window width> <height> [days] [open order]
costs_at() {
  want "$1" || return 0
  stop
  start "$2" "$3"
  fresh normal factory "$(costs "${4:-1}" "${5:-}")"
  shoot "$1"
}
# A tall window, so that the line about runs without a price is seen.
if want costs-partial; then
  stop
  start 1280 1380
  fresh costs-partial factory "$(costs 1)"
  shoot costs-partial
fi
costs_at costs-full 1280 1380
costs_at costs-narrow 532 1380
costs_at costs-500 592 1380
costs_at costs-860 1132 1380
costs_at costs-wide 1774 1000
# A panel of 1830, and a period whose landed count is not known and that has nothing before it.
costs_at costs-7-days-wide 2102 1100 7
costs_at costs-7-days-narrow 532 1380 7
costs_at costs-order-open 1280 1380 1 '"churn/retries-count"'
costs_at costs-order-open-wide 2102 1380 1 '"churn/retries-count"'
# A narrow page is taller than a screen before its list starts, so this copy draws the list alone.
if want costs-order-open-narrow; then
  sed 's/return \[headline, kinds, roles, models, waste, list\];/return [list];/' "$here/../mods/churn-studio/costs-view.js" \
    >"$HERDR_APP_HOME/mods/churn-studio/costs-view.js"
costs_at costs-order-open-narrow 532 1380 1 '"churn/retries-count"'
  cp "$here/../mods/churn-studio/costs-view.js" "$HERDR_APP_HOME/mods/churn-studio/costs-view.js"
fi
# The two states of an opened order's cost, taken while the answer is not there.
for state in slow broken; do
  if want "costs-order-$state"; then
    stop
    start 1280 1380
    fresh "timing-$state" factory "$(costs 1 '"churn/retries-count"')"
    shoot "costs-order-$state"
  fi
done

if want empty-no-terminals first-run first-run-no-churn; then
  stop
  start 1280 820
  for id in $spaces_made; do cmd space.close "{\"id\":\"$id\",\"confirmed\":true}"; done
  spaces_made=
  fresh normal both
  shoot empty-no-terminals
  fresh empty both "$all"
  shoot first-run
  fresh missing both "$all"
  shoot first-run-no-churn
fi

# The old evidence is replaced only by a whole new set.
if [ -n "$evidence" ] && [ $failed -eq 0 ]; then
  for name in $shots; do rm -f "$evidence/$name.png"; done
  cp "$out"/*.png "$evidence/"
  (cd "$root" && node "$here/check-layout.mjs" record "$plan" "$evidence")
fi

exit $failed
