#!/bin/bash
# What a pi run loads, with and without the foreman's flags, and where sign-in comes from.
# No prompt is sent, so this makes no model calls.
set -eu

export PATH="/Users/bpallam2/.nvm/versions/node/v24.20.0/bin:$PATH"
S=/Users/bpallam2/Desktop/SocialSystemsLab/software-factories.spike-s7-pi-foreman/spikes/pi-foreman
H="$S/run/iso"
W="$H/work"
OWNER=/Users/bpallam2/.pi/agent

"$S/home.sh" iso >/dev/null
mkdir -p "$W/.pi/extensions" "$W/.pi/prompts" "$W/.agents/skills/canary-proj" \
  "$H/agent/extensions" "$H/agent/skills/canary-user" "$H/agent/prompts" "$H/empty"

echo CANARY-CWD-AGENTS >"$W/AGENTS.md"
echo CANARY-PROJ-APPEND >"$W/.pi/APPEND_SYSTEM.md"
echo CANARY-AGENTDIR-AGENTS >"$H/agent/AGENTS.md"
echo CANARY-AGENTDIR-SYSTEM >"$H/agent/SYSTEM.md"
echo CANARY-AGENTDIR-APPEND >"$H/agent/APPEND_SYSTEM.md"
echo 'export default (pi) => pi.registerCommand("canary-ext-proj", { description: "c", handler: async () => {} });' >"$W/.pi/extensions/c.ts"
echo 'export default (pi) => pi.registerCommand("canary-ext-agentdir", { description: "c", handler: async () => {} });' >"$H/agent/extensions/c.ts"
printf -- '---\nname: canary-proj\ndescription: canary skill\n---\nx\n' >"$W/.agents/skills/canary-proj/SKILL.md"
printf -- '---\nname: canary-user\ndescription: canary skill\n---\nx\n' >"$H/agent/skills/canary-user/SKILL.md"
echo 'canary prompt' >"$W/.pi/prompts/canary-proj-prompt.md"
echo 'canary prompt' >"$H/agent/prompts/canary-user-prompt.md"
echo '{"mcpServers":{"canary-mcp":{"command":"/usr/bin/false"}}}' >"$H/agent/mcp.json"

FLAGS=()
while IFS= read -r -d '' flag; do FLAGS+=("$flag"); done < <(
  node --input-type=module -e "import { flags } from '$S/wake.ts';
    for (const f of flags('$S/foreman.ts')) process.stdout.write(f + '\0');"
)
printf 'foreman flags:'; printf ' %q' "${FLAGS[@]}"; echo

probe() { # label, agent dir, pi args...
  local label=$1 agent=$2 status=0
  shift 2
  : >"$H/$label.jsonl"
  # RPC mode starts the session, fires session_start, and exits when stdin closes.
  (cd "$W" && sleep 3 | FOREMAN_HOME="$H" PROBE_OUT="$H/$label.jsonl" \
    pi --mode rpc --no-session --offline --agent-dir "$agent" "$@" -e "$S/probe.ts" >/dev/null 2>"$H/$label.err") || status=$?
  echo "=== $label (exit $status)"
  python3 -I - "$H/$label.jsonl" <<'EOF'
import json, re, sys
for line in open(sys.argv[1]):
    record = json.loads(line)
    if "activeTools" not in record:
        continue
    prompt = record.pop("systemPrompt")
    print(json.dumps(record))
    print("canaries in system prompt:", sorted(set(re.findall(r"CANARY-[A-Z-]+|canary-[a-z]+", prompt))), "| chars:", len(prompt))
    print("context files in prompt:", sorted(set(re.findall(r'/[^\s"<>]+(?:AGENTS|CLAUDE)\.md', prompt))))
EOF
  head -c 600 "$H/$label.err"
}

probe defaults-ourdir "$H/agent" --approve
probe foreman-ourdir "$H/agent" "${FLAGS[@]}"
probe defaults-ownerdir "$OWNER" --no-approve
probe foreman-ownerdir "$OWNER" "${FLAGS[@]}"

echo "=== sign-in"
for dir in "$H/empty" "$H/agent" "$OWNER"; do
  status=0
  answer=$(pi --agent-dir "$dir" auth check --provider google-ai-ultra) || status=$?
  echo "pi --agent-dir $dir auth check: $answer (exit $status)"
done
ls -A "$H/empty" "$H/agent"
