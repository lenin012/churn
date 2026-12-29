// The rule orders-57 of docs/rules-catalogue.md, for the Git and `wt` calls of the driver. `spawn` is a stand-in, put in
// place before the driver is loaded, so no process starts.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { beforeEach, test } from "node:test";

Object.assign(process.env, {
  CHURN_STATE_DIR: join(tmpdir(), "churn-wt-rules-state"),
  CHURN_CONFIG_DIR: join(tmpdir(), "churn-wt-rules-config"),
  HC_SESSION: "churn-wt-rules-test",
});

const EVENTS = `applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit prepare-commit-msg commit-msg
  post-commit pre-rebase post-checkout post-merge post-rewrite pre-push pre-receive update proc-receive post-receive
  post-update push-to-checkout reference-transaction post-index-change pre-auto-gc`.split(/\s+/);
const disabled = {
  "core.hooksPath": "/dev/null", "core.fsmonitor": "false",
  ...Object.fromEntries(EVENTS.map((event) => [`hook.${event}.enabled`, "false"])),
};
/** What the owner's own environment tells Git. */
const owners = {
  GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "/owner/hooks",
  GIT_CONFIG_KEY_1: "core.fsmonitor", GIT_CONFIG_VALUE_1: "/owner/monitor",
};

type Call = { command: string; env: Record<string, string> };
const calls: Call[] = [];
type Answer = { code?: number; stdout?: string };
/** What the commands print, by a part of their text. The first one that fits answers. */
let answers: [part: string, answer: Answer | (() => Answer)][] = [];

Object.assign(childProcess, {
  spawn(file: string, args: string[], { env }: { env: Record<string, string> }) {
    const command = [file, ...args].join(" ");
    calls.push({ command, env });
    const answer = answers.find(([part]) => command.includes(part))?.[1] ?? {};
    const { code = 0, stdout = "" } = typeof answer === "function" ? answer() : answer;
    const child = Object.assign(new EventEmitter(), { pid: undefined, stdout: new PassThrough(), stderr: new PassThrough() });
    child.stdout.end(stdout);
    child.stderr.end();
    child.stdout.on("end", () => child.emit("close", code, null));
    return child;
  },
});
syncBuiltinESMExports();
const { wtDriver } = await import("../../src/index.ts");

/** The settings that Git takes from the environment, where the last of a name wins. */
function settings(env: Record<string, string>): Record<string, string> {
  const length = Number(env.GIT_CONFIG_COUNT ?? 0);
  return Object.fromEntries(Array.from({ length }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`]!, env[`GIT_CONFIG_VALUE_${i}`]!]));
}

const worktree = { path: "/repo.a", changes: {} };
const listed = (row?: object) =>
  ({ stdout: JSON.stringify({ schema: 2, items: row ? [{ branch: "churn/a", head: { sha: "h" }, ...row }] : [] }) });

beforeEach(() => {
  for (const name of Object.keys(process.env)) if (name.startsWith("GIT_CONFIG_")) delete process.env[name];
  calls.length = 0;
});

const isSetup = ({ command }: Call) => / hook (pre|post)-start /.test(command);

const base: typeof answers = [
  [" list ", listed({ worktree })],
  [" switch ", { stdout: "{}" }],
  [" remove ", { stdout: JSON.stringify([{ branch_outcome: "deleted" }]) }],
  ["--format=%s%x00%b", { stdout: "A subject\0" }],
  ["merge-tree", { code: 1, stdout: "tree\0a.txt\0\0" }],
];
const inWorktree: [what: string, call: () => Promise<unknown>, answers?: typeof base][] = [
  ["ensure of a branch that has a worktree", () => wtDriver.ensure("/repo", "churn/a", "main")],
  // It stays pruned for the stand-in, so the call ends after the removal and the switch.
  ["ensure of a branch whose worktree was pruned", () => assert.rejects(wtDriver.ensure("/repo", "churn/a", "main"), /made no worktree/),
    [[" list ", listed({ worktree: { ...worktree, prunable: true } })]]],
  ["find", () => wtDriver.find("/repo", "churn/a")],
  ["commit", () => wtDriver.commit("/repo.a", "A message."), [["status", { stdout: " M a.txt\n" }]]],
  ["commit of a resolved conflict", () => wtDriver.commit("/repo.a", "A message."), [
    ["--format=%s%x00%b", { stdout: `churn: unresolved\0${JSON.stringify({ files: ["a.txt"], notes: [], subjects: ["One."] })}` }],
    ["--quiet HEAD^", { code: 1 }],
  ]],
  ["rebase", () => wtDriver.rebase("/repo.a", "main")],
  ["leaveConflict", () => wtDriver.leaveConflict("/repo.a", "main")],
  ["unresolved", () => wtDriver.unresolved("/repo.a")],
  ["fastForward", () => wtDriver.fastForward("/repo.a", "main")],
  ["fastForward that is refused", () => wtDriver.fastForward("/repo.a", "main"), [["step push", { code: 1 }]]],
  ["remove", () => wtDriver.remove("/repo", "churn/a")],
  ["resolve", () => wtDriver.resolve("/repo.a", "HEAD")],
  ["isAncestor", () => wtDriver.isAncestor("/repo.a", "main", "HEAD")],
  ["changedPaths", () => wtDriver.changedPaths("/repo.a", "main")],
  ["diff", () => wtDriver.diff("/repo.a", "main")],
];

test("orders-57 every method of the driver is called here", () => {
  const called = new Set(inWorktree.map(([what]) => what.split(" ")[0]));
  assert.deepEqual([...called].sort(), Object.keys(wtDriver).sort());
});

for (const [what, call, own = []] of inWorktree) {
  test(`orders-57 ${what} runs no Git hook and no file-system monitor, whatever the owner's environment sets`, async () => {
    for (const inherited of [{}, owners]) {
      Object.assign(process.env, inherited);
      calls.length = 0;
      answers = [...own, ...base];
      await call();
      assert.ok(calls.length > 0);
      for (const { command, env } of calls) {
        assert.deepEqual(settings(env), disabled, command);
        assert.ok(!isSetup({ command, env }), command);
      }
    }
  });
}

test("orders-57 only the owner's setup of a new worktree keeps the hooks and the monitor", async () => {
  for (const projectHooks of [true, false]) {
    for (const inherited of [{}, owners]) {
      for (const name of Object.keys(owners)) delete process.env[name];
      Object.assign(process.env, inherited);
      calls.length = 0;
      const made = () => calls.some(({ command }) => command.includes(" switch --create "));
      answers = [
        [" switch --create ", { stdout: JSON.stringify({ path: "/repo.a" }) }],
        [" list ", () => listed(made() ? { worktree } : undefined)],
      ];
      await wtDriver.ensure("/repo", "churn/a", "main", { projectHooks });

      const setup = calls.filter(isSetup);
      const filter = projectHooks ? "" : "user: ";
      assert.deepEqual(setup.map(({ command }) => command), [
        `wt -C /repo.a hook pre-start ${filter}--base=main -y`, `wt -C /repo.a hook post-start ${filter}--base=main -y`,
      ]);
      const kept = inherited === owners ? { "core.hooksPath": "/owner/hooks", "core.fsmonitor": "/owner/monitor" } : {};
      for (const { command, env } of setup) assert.deepEqual(settings(env), kept, command);

      const others = calls.filter((call) => !isSetup(call));
      assert.ok(others.some(({ command }) => command.includes(" switch --create ") && command.includes("--no-hooks")));
      for (const { command, env } of others) assert.deepEqual(settings(env), disabled, command);
    }
  }
});
