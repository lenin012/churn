import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type HookRules, hookSettings } from "../../src/codex-hook.ts";

// A quote and a space, which the hook's command has to carry through a shell.
const box = realpathSync(mkdtempSync(join(tmpdir(), "churn codex's-")));
const worktree = join(box, "wt");
const state = join(box, "state");
const config = join(box, "config");
mkdirSync(worktree);
const rules: HookRules = {
  access: "write",
  worktree,
  protected: [join(state, "token"), config],
  allow: ["Bash(npm ci)"],
  deny: [],
  actions: { check: false, rm: false },
};
const rulesPath = join(box, "codex-rules.json");
writeFileSync(rulesPath, JSON.stringify(rules));

/** Codex's part: it runs a hook only if the state trusts it by key and hash, and reads the hook's exit. */
function fakeCodex(settings: string[], tool_name: string, tool_input: unknown): { allowed: boolean; stderr: string } {
  const value = (key: string) => settings.find((setting) => setting.startsWith(`${key}=`))!.slice(key.length + 1);
  const hook = /^\[\{matcher="\*",hooks=\[\{type="command",command=("(?:\\.|[^"\\])*"),onFailure="(\w+)"\}\]\}\]$/.exec(
    value("hooks.PreToolUse"),
  )!;
  const [, quoted, onFailure] = hook;
  const command = JSON.parse(quoted) as string;
  const identity =
    `{"event_name":"pre_tool_use","hooks":[{"async":false,"command":${JSON.stringify(command)},` +
    `"onFailure":"${onFailure}","timeout":600,"type":"command"}],"matcher":"*"}`;
  const hash = createHash("sha256").update(identity).digest("hex");
  const trusted = `{"/<session-flags>/config.toml:pre_tool_use:0:0"={trusted_hash="sha256:${hash}"}}`;
  if (value("hooks.state") !== trusted) return { allowed: true, stderr: "" };
  const input = JSON.stringify({ tool_name, tool_input, cwd: worktree });
  const { status, stderr } = spawnSync("/bin/sh", ["-c", command], { input, encoding: "utf8" });
  return { allowed: status === 0 || (status !== 2 && onFailure !== "block"), stderr };
}

const settings = hookSettings(rulesPath);
const bash = (command: string) => fakeCodex(settings, "Bash", { command });
const add = (path: string) =>
  fakeCodex(settings, "apply_patch", { command: `*** Begin Patch\n*** Add File: ${path}\n+x\n*** End Patch` });

test("is trusted by its exact key and hash", () => {
  const denied = bash("git commit");
  assert.equal(denied.allowed, false);
  assert.match(denied.stderr, /^CHURN-HOOK-DENY Bash: [^"\\\n]+\n$/);

  const changed = settings.map((setting) => setting.replace("pre-tool-use", "pre-tool-use "));
  assert.notEqual(changed[0], settings[0]);
  assert.equal(fakeCodex(changed, "Bash", { command: "git commit" }).allowed, true);
});

test("blocks the call when the hook crashes", () => {
  const crashed = fakeCodex(hookSettings(join(box, "gone.json")), "Bash", { command: "cat a.txt" });
  assert.equal(crashed.allowed, false);
  assert.ok(!crashed.stderr.includes("CHURN-HOOK-DENY"));
});

test("judges a direct call, and the calls nested in an exec", () => {
  assert.equal(bash("cat a.txt").allowed, true);
  assert.equal(fakeCodex(settings, "exec", "await tools.exec_command({cmd:'git push'})").allowed, true);
  assert.equal(bash("git push").allowed, false);
  assert.equal(add("../outside.txt").allowed, false);
});

test("refuses what a worker may not do", () => {
  const commands = [
    "git commit",
    "git -C . push",
    "/usr/bin/git merge",
    "env git commit",
    'sh -c "git commit"',
    "wt list",
    "hc connect",
    "cat .env",
    "cat sub/.env.local",
    "cat .env.*",
    "cat '../state/token'",
    "ls ../config",
    "node -i",
    "bash",
  ];
  for (const command of commands) assert.equal(bash(command).allowed, false, command);
});

test("allows a read, a listed command and a patch in the worktree", () => {
  assert.equal(bash("cat .env.example").allowed, true);
  assert.equal(bash("npm ci").allowed, true);
  assert.equal(add("src/a.ts").allowed, true);
});
