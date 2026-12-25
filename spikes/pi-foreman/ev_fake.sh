#!/bin/bash
# Usage: ./ev_fake.sh <home> <kind> <order> <text>
set -eu
S=/Users/bpallam2/Desktop/SocialSystemsLab/software-factories.spike-s7-pi-foreman/spikes/pi-foreman
node "$S/wake.ts" "$1" "{\"kind\":\"$2\",\"order\":\"$3\",\"text\":\"$4\"}" |
  python3 -I -c '
import json, sys
s = json.loads(sys.stdin.readline())
print({k: s[k] for k in ("exit", "ms", "modelCalls", "stopReason", "text")}, [(c["tool"], c["result"], c["isError"]) for c in s["calls"]])' || echo "wake exit $?"
