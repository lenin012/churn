#!/bin/bash
# Usage: ./fake.sh <name>. Exit codes, a throwing tool, a stopping hook, and two wakes at once, on the fake model.
set -eu
export PATH="/Users/bpallam2/.nvm/versions/node/v24.20.0/bin:$PATH"
S=/Users/bpallam2/Desktop/SocialSystemsLab/software-factories.spike-s7-pi-foreman/spikes/pi-foreman
H="$S/run/$1"
[ ! -e "$H" ] || { echo "$H exists; pick another name"; exit 1; }
mkdir -p "$H/agent"
cat >"$H/agent/models.json" <<'JSON'
{ "providers": { "fake": { "baseUrl": "http://127.0.0.1:8765/v1", "api": "openai-completions", "apiKey": "none",
  "models": [{ "id": "fake" }] } } }
JSON
node "$S/fake.ts" >"$H/fake.log" &
server=$!
trap 'kill $server' EXIT
sleep 1
export FOREMAN_MODEL=fake/fake

"$S/ev_fake.sh" "$H" input W1 "first"

FLAGS=()
while IFS= read -r -d '' flag; do FLAGS+=("$flag"); done < <(
  node --input-type=module -e "import { flags } from '$S/wake.ts';
    for (const f of flags('$S/foreman.ts')) process.stdout.write(f + '\0');"
)
run() { # mode, prompt
  local status=0
  (cd "$H" && FOREMAN_HOME="$H" pi --mode "$1" -p "${FLAGS[@]}" --agent-dir "$H/agent" --no-session "$2" </dev/null >"$H/$2-$1.out" 2>"$H/$2-$1.err") || status=$?
  echo "=== --mode $1 '$2': exit $status; stderr: $(head -c 200 "$H/$2-$1.err")"
}
for prompt in hello FAIL THROW; do
  run text "$prompt"
  run json "$prompt"
done
grep -h -E '"type":"(tool_execution_end|auto_retry_start|agent_settled)"' "$H/THROW-json.out" "$H/FAIL-json.out" | cut -c1-400
grep '"type":"message_end"' "$H/FAIL-json.out" | tail -1 | cut -c1-700

echo "=== hook stops the run"
: >"$H/fake.log"
PROBE_STOP=1 FOREMAN_PROBE=1 "$S/ev_fake.sh" "$H" note W1 "MERGE"
cat "$H/fake.log"

echo "=== same new order, two wakes at once, no lock"
FOREMAN_NO_LOCK=1 "$S/ev_fake.sh" "$H" input W2 "SLOW a" & a=$!
FOREMAN_NO_LOCK=1 "$S/ev_fake.sh" "$H" input W2 "SLOW b" & b=$!
wait $a $b
ls "$H/sessions"

for lock in none held; do
  order=W3-$lock
  "$S/ev_fake.sh" "$H" input "$order" "first"
  [ $lock = none ] && export FOREMAN_NO_LOCK=1 || unset FOREMAN_NO_LOCK
  "$S/ev_fake.sh" "$H" note "$order" "SLOW a" & a=$!
  "$S/ev_fake.sh" "$H" note "$order" "SLOW b" & b=$!
  wait $a $b
  : >"$H/fake.log"
  "$S/ev_fake.sh" "$H" note "$order" "third"
  echo "=== existing session, lock $lock: what the third wake sent, and the file's tree (id <- parent)"
  cat "$H/fake.log"
  python3 -I - "$H"/sessions/*_"$order".jsonl <<'PY'
import json, sys
for line in open(sys.argv[1]):
    r = json.loads(line)
    m = r.get("message", {})
    if m.get("role") in ("user", "assistant"):
        print(f'  {r["id"]} <- {r["parentId"]}  {m["role"]}: {m["content"][0]["text"].splitlines()[-1][:40]}')
PY
done
