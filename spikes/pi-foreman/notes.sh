#!/bin/bash
# 26 small events on run/d1's session, printing its size as it grows.
set -eu
S=/Users/bpallam2/Desktop/SocialSystemsLab/software-factories.spike-s7-pi-foreman/spikes/pi-foreman
for n in $(seq 1 26); do
  out=$("$S/ev.sh" d1 "{\"kind\":\"note\",\"order\":\"W1\",\"text\":\"Lint run $n finished. Reply ok.\"}")
  echo "$out" | python3 -I -c '
import json, sys
s = json.loads(sys.stdin.readline())
print(s["modelCalls"], len(s["calls"]), s["input"], s["output"], s["ms"], len(s["compactions"]), repr(s["text"][:20]))'
  [ $((n % 13)) -eq 0 ] && wc -lc "$S"/run/d1/sessions/*.jsonl
done
true
