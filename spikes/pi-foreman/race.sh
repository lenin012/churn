#!/bin/bash
# Usage: ./race.sh <name>. First wakes for one order, a few milliseconds apart, without and with the lock. Fake model.
set -eu
export PATH="/Users/bpallam2/.nvm/versions/node/v24.20.0/bin:$PATH"
S=/Users/bpallam2/Desktop/SocialSystemsLab/software-factories.spike-s7-pi-foreman/spikes/pi-foreman
H="$S/run/$1"
[ ! -e "$H" ] || { echo "$H exists; pick another name"; exit 1; }
mkdir -p "$H/agent"
cp "$S/run/fake/agent/models.json" "$H/agent/models.json"
node "$S/fake.ts" >"$H/fake.log" &
server=$!
trap 'kill $server' EXIT
sleep 1
export FOREMAN_MODEL=fake/fake

for lock in none held; do
  order=W-$lock
  [ $lock = none ] && export FOREMAN_NO_LOCK=1 || unset FOREMAN_NO_LOCK
  "$S/ev_fake.sh" "$H" input "$order" "SLOW a" & a=$!
  sleep 0.05
  "$S/ev_fake.sh" "$H" input "$order" "SLOW b" & b=$!
  wait $a $b
  echo "=== lock $lock: session files for $order"
  for file in "$H"/sessions/*_"$order".jsonl; do
    echo "$(basename "$file"): $(grep -o 'SLOW [ab]' "$file" | tr '\n' ' ')"
  done
done
