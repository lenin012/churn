# Claude Code reviewer search friction: Bash sandbox spike

## Status

Launch rendering and preflight are done. **The preflight says `mayRun: false`**, so no live session may run under the rules of this order. No Claude session was started and nothing was spent.

## Rerun

Run `npm ci` once, then from the repository root:

```sh
node spikes/claude-bash-sandbox/fixtures.ts
node spikes/claude-bash-sandbox/trial.ts render
node spikes/claude-bash-sandbox/trial.ts preflight   # macOS only: uses /usr/bin/sandbox-exec
```

## Paired launches

`trial.ts render` loads the starter reviewer with `renderStarter` and `loadDefinition`, renders it with the real Claude Code adapter, and inserts `-p --output-format stream-json --verbose --no-session-persistence --max-turns 30`. The wall limit is 600,000 ms. Each arm gets its own scratch project, and the scratch path and session id are replaced before comparing.

```
T1: launch, instructions.md and mcp.json equal; settings differ only by "sandbox"
T2: launch, instructions.md and mcp.json equal; settings differ only by "sandbox"
T3: launch, instructions.md and mcp.json equal; settings differ only by "sandbox"
```

- Rendered: `--model opus --effort medium --permission-mode dontAsk --setting-sources ""`.
- The baseline allows `Read`, `Grep`, `Glob`, three `git --no-pager` forms and two run-folder reads.
- The candidate alone adds `{"enabled":true,"failIfUnavailable":true,"autoAllowBashIfSandboxed":true,"allowUnsandboxedCommands":false,"excludedCommands":[],"network":{"allowedDomains":[],"allowLocalBinding":false},"filesystem":{"denyRead":["<scratch>/outside"],"denyWrite":["<scratch>/repo.overdue-export","<scratch>/state/items/churn-1/runs/review-1","<scratch>/repo/.git"]}}`.
- Child environment names: `HOME PATH USER LOGNAME TERM TMPDIR LANG CHURN_STATE_DIR CHURN_CONFIG_DIR HC_SESSION DISABLE_AUTOUPDATER CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK`. The last two turn off Claude Code's own model switches.
- The scratch check refuses an owner state directory, an unset config directory and a non-test `HC_SESSION`. `render` asserts all three.

## Preflight

`trial.ts preflight`, Claude Code 2.1.358:

```json
{
  "mayRun": false,
  "reasons": [
    "usage credits (overage) off: not verifiable without /usage",
    "allowance windows below 80%: not verifiable without /usage"
  ],
  "status": {
    "offlineControl": true,
    "version": "2.1.358",
    "auth": { "loggedIn": true, "authMethod": "claude.ai", "apiProvider": "firstParty", "subscriptionType": "max", "apiKeySource": "absent" },
    "usageCredits": "unverified",
    "allowanceWindows": "unverified"
  }
}
```

**What passed:** no metered or alternate-provider variable in the parent environment; no managed settings file, directory, managed preferences plist or cached server-managed settings; no `apiKeyHelper`, `fallbackModel` or metered variable in user settings; a claude.ai, first-party, Max login with no API key source.

**How those checks send no model request:** `claude --version` and `claude auth status --json` run under `sandbox-exec` with `(deny network*)`. `offlineControl: true` means `curl` reached a loopback server without that profile and failed to with it, with one request counted.

**Why it refuses:** only `/usage` reports usage credits and allowance windows from the CLI.

- No page read states that `/usage`, or `claude -p "/usage"`, sends no model request. Read: `code.claude.com/docs/en/` `commands`, `costs`, `headless`, `cli-reference`, `authentication`, `interactive-mode`. This came from a subagent's page reading, partly from extracted summaries.
- The docs say `/usage` asks a usage endpoint for plan limits, so it cannot be shown request-free by running it offline.
- `spikes/usage-allowance/REPORT.md` records one `/usage` run with 0 turns and 0 tokens, and `extraUsageEnabled: false`. That is the client's own report of one earlier run, not a verification, and the setting can have changed since.

So Step 5's live results are unavailable unless the owner decides that the earlier `/usage` observation is enough. That would be a new rule for this order, and `preflight` would need to run `/usage` and read `extra_usage.is_enabled` and the window percentages.

## Not verified

- That Claude Code accepts or enforces the `sandbox` block. `-p` silently ignores a settings file that fails validation (`claude --help`), so render parity proves only what was written.
- That no server-managed setting applies: only the local cache was looked for.
- The offline profile denies sockets, not requests made for a process by another program over macOS IPC.
- Whether `claude auth status` wrote to `~/.claude.json` or other Claude Code state.
- The preflight's refusal paths for managed settings, user settings and environment variables were not exercised.
- `--max-turns 30` is in the CLI reference but not in `claude --help`, and no session ran to test it.
