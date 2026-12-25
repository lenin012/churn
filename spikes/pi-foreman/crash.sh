#!/bin/bash
# Usage: ./crash.sh <name> <in-tool|before-answer>. SIGKILLs the pi this script started, then repeats the event.
set -eu
S=/Users/bpallam2/Desktop/SocialSystemsLab/software-factories.spike-s7-pi-foreman/spikes/pi-foreman
H="$S/run/$1"
[ ! -e "$H" ] || { echo "$H exists; pick another name"; exit 1; }
event='{"kind":"input","order":"W1","text":"Add a --version flag to the CLI."}'
# Ending the run after the tool saves a model call, but "before-answer" needs the second request.
if [ "$2" = in-tool ]; then export FOREMAN_TERMINATE=1; else export FOREMAN_TERMINATE=0; fi

state() {
  echo "--- rows"
  node -e "const {DatabaseSync}=require('node:sqlite');for (const r of new DatabaseSync('$H/factory.sqlite').prepare('SELECT call_id, role FROM attempts').all()) console.log(r.call_id, r.role)"
  echo "--- effects.log"
  cat "$H/effects.log"
  echo "--- session"
  python3 -I - "$H"/sessions/*.jsonl <<'EOF'
import json, sys
for line in open(sys.argv[1]):
    r = json.loads(line)
    m = r.get("message", {})
    if m.get("role") in ("user", "assistant", "toolResult"):
        parts = [p.get("type") + (" " + p["id"] if p.get("type") == "toolCall" else " " + p.get("text", "")[:50] if p.get("type") == "text" else "") for p in m["content"]]
        print(r["id"], "<-", r["parentId"], m["role"], m.get("toolCallId", ""), parts)
EOF
}

export PATH="/Users/bpallam2/.nvm/versions/node/v24.20.0/bin:$PATH"
echo "=== first run, killed $2"
FOREMAN_PROBE=1 PROBE_KILL="$2" "$S/ev.sh" "$1" "$event" | cut -c1-600
state
echo "=== same event again"
"$S/ev.sh" "$1" "$event" | cut -c1-900
state
