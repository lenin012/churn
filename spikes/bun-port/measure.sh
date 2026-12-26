#!/bin/sh
# sh spikes/bun-port/measure.sh [section]. Run `npm ci` first. WARMUP and RUNS override time.mjs's counts.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
NODE_DIR=/Users/bpallam2/.nvm/versions/node/v24.20.0/bin
NODE="$NODE_DIR/node"
BUN=/Users/bpallam2/.bun/bin/bun
SF="$repo/packages/sf/src/main.ts"
sections="start tests-small tests-sf tests-sf-causes"

T=$(mktemp -d /tmp/bp.XXXXXX)
trap 'rm -rf "$T"' EXIT
trap 'exit 1' INT TERM
mkdir "$T/h" "$T/bin" "$T/factory"
HC_TEST="bp-$(od -An -N4 -tx4 /dev/urandom | tr -d ' ')"
SAFE_PATH="$T/bin:$NODE_DIR:${BUN%/*}:$(dirname "$(command -v git)"):/usr/bin:/bin"

# Stand-ins: anything that reaches for a model or a terminal is logged and fails.
for name in hc pi claude ai-memory; do
  printf '#!/bin/sh\necho "%s $*" >> "%s/calls.log"\nexit 1\n' "$name" "$T" > "$T/bin/$name"
  chmod +x "$T/bin/$name"
done

# Every child gets this environment and nothing else. $1 names the state: it has its own state and config.
safe() {
  name=$1
  shift
  mkdir -p "$T/$name/config"
  [ -f "$T/$name/config/config.yaml" ] || printf 'factories:\n  - path: %s\n' "$T/factory" > "$T/$name/config/config.yaml"
  (cd "$T" && env -i USER="$USER" LANG="${LANG:-en_US.UTF-8}" HOME="$T/h" SF_STATE_DIR="$T/$name/state" \
    SF_CONFIG_DIR="$T/$name/config" HC_SESSION="$HC_TEST" PATH="$SAFE_PATH" \
    ${WARMUP:+WARMUP="$WARMUP"} ${RUNS:+RUNS="$RUNS"} ${OUT:+OUT="$OUT"} "$@")
}

# time_sf <section> <state> <set> [sf arguments...]
time_sf() {
  section=$1 state=$2 set=$3
  shift 3
  safe "$state" "$NODE" "$here/time.mjs" "$section" "$set" "$NODE" "$SF" "$@" :: "$BUN" "$SF" "$@"
}

section_start() {
  echo "node $("$NODE" --version), bun $("$BUN" --version)"

  # Makes the small database before anything is timed.
  safe small "$NODE" "$SF" roster --json > /dev/null
  time_sf start small small-usage
  time_sf start small small-roster roster --json
  time_sf start small small-factories factories --json
  time_sf start small small-curate-list curate list --json

  for runtime in "$NODE" "$BUN"; do
    echo "== lock handling, ${runtime##*/}"
    safe small "$runtime" "$here/lock.mjs" "$T/lock-${runtime##*/}"
  done

  # The owner's database is not read, so these stand in for a state of real size.
  for mib in 1 10; do
    echo "== synth-${mib}mb"
    safe "synth$mib" sh -c 'mkdir -p "$SF_STATE_DIR"'
    safe "synth$mib" "$NODE" "$here/synth.mjs" "$T/synth$mib/state/sf.sqlite" "$mib"
    time_sf start "synth$mib" "synth-${mib}mb-roster" roster --json
    time_sf start "synth$mib" "synth-${mib}mb-curate-list" curate list --json
  done

  assert_isolated
}

# The tests of the six small packages need the real hc and wt. PACKAGES narrows the set.
section_tests_small() {
  echo "node $("$NODE" --version), bun $("$BUN" --version)"
  rm "$T/bin/hc"
  ln -s "$(command -v hc)" "$(command -v wt)" "$T/bin/"
  mkdir -p "$T/tmp"
  outside=$(git -C "$repo" status --porcelain -- . ':!spikes/bun-port')
  safe tests env TMPDIR="$T/tmp" T="$T" "$NODE" "$here/tests.mjs" "$NODE" "$BUN" ${PACKAGES:-}
  for runtime in "$NODE" "$BUN"; do
    echo "== child processes, ${runtime##*/}"
    safe tests "$runtime" "$here/children.mjs"
  done
  # Bun's test limit is 5000 ms. This tells a slow test from one that never ends.
  echo "== bun test --timeout 30000, the hc test with no hc program"
  safe tests sh -c 'cd "$1" && "$2" test --timeout 30000 -t "a missing hc program" test/fake.test.ts 2>&1 || true' \
    sh "$repo/packages/hc" "$BUN" | grep -E '^\(pass\)|^\(fail\)|timed out| pass$| fail$' | sort -u
  if [ "$(git -C "$repo" status --porcelain -- . ':!spikes/bun-port')" != "$outside" ]; then
    echo "FAIL: the tests changed files outside spikes/bun-port"
    git -C "$repo" status --porcelain
    exit 1
  fi
  assert_isolated
}

# The tests of sf also need the real pi, which talks only to the tests' fake model on this machine.
# A shorter check writes to a throwaway directory, unless OUT names one, so it never mixes into the full results.
section_tests_sf() {
  echo "node $("$NODE" --version), bun $("$BUN" --version)"
  rm "$T/bin/hc" "$T/bin/pi"
  ln -s "$(command -v hc)" "$(command -v wt)" "$(sh -c 'command -v pi')" "$T/bin/"
  mkdir -p "$T/tmp"
  if [ -z "${OUT:-}" ] && { [ "${RUNS:-20}" -lt 20 ] || [ "${WARMUP:-3}" -lt 3 ]; }; then OUT="$T/out"; fi
  [ -z "${OUT:-}" ] || mkdir -p "$OUT"
  outside=$(git -C "$repo" status --porcelain -- . ':!spikes/bun-port')
  safe tests env TMPDIR="$T/tmp" T="$T" SUITE="${1:-tests-sf}" "$NODE" "$here/tests.mjs" "$NODE" "$BUN" sf
  if [ "$(git -C "$repo" status --porcelain -- . ':!spikes/bun-port')" != "$outside" ]; then
    echo "FAIL: the tests changed files outside spikes/bun-port"
    git -C "$repo" status --porcelain
    exit 1
  fi
  assert_isolated
}

# Each test file of sf on its own, once on Node and once on Bun. Not a timing.
section_tests_sf_causes() {
  WARMUP=0 RUNS=1 OUT="${OUT:-$here/results}"
  section_tests_sf tests-sf-causes
}

assert_isolated() {
  echo "== isolation"
  if [ -f "$T/calls.log" ]; then
    echo "FAIL: a stand-in was called:"
    cat "$T/calls.log"
    exit 1
  fi
  echo "stand-ins: no call"
  # A detached `sf wake` or `curate-run` would name main.ts and this worktree, and not $T, in its arguments.
  if ps -axo pid=,command= | grep -F -e "$T" -e "$SF" | grep -v grep; then
    echo "FAIL: a process is left"
    exit 1
  fi
  echo "processes naming $T or this worktree's sf: none"
  left=$(find "$T" -type d \( -name orders -o -name requests \))
  if [ -n "$left" ]; then
    echo "FAIL: $left"
    exit 1
  fi
  echo "order or request directories: none"
}

for section in ${1:-$sections}; do
  case " $sections " in
    *" $section "*) "section_$(echo "$section" | tr - _)" ;;
    *) echo "unknown section: $section (have: $sections)" >&2; exit 2 ;;
  esac
done
