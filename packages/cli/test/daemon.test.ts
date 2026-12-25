import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AgentAdapter, HcTerminal } from "@sf/contracts";
import { startDaemon } from "@sf/daemon/main";
import { statePaths, writeFileAtomic } from "@sf/journal";
import { FakeHc, FakeWt, until } from "../../daemon/test/runtime/fakes.ts";
import { cli, git, program, read, world, type World } from "./helpers.ts";

/** Stands in for Claude Code, so that no test starts a model session. */
const agent: AgentAdapter = {
  harness: "claude-code",
  async prepare() {
    return { argv: ["claude"], env: {} };
  },
  async direction() {
    return undefined;
  },
  async isTrusted() {
    return undefined;
  },
};

/** A daemon in this process with fake hc and wt. A worker reports `outcomes[stage]` at once, if there is one. */
async function daemon(t: TestContext, w: World, outcomes: Record<string, string> = {}) {
  const hc = new FakeHc();
  const paths = statePaths(w.env);
  hc.onRun = (terminal: HcTerminal) =>
    void setImmediate(async () => {
      const { "sf.kind": kind, "sf.run": runId, "sf.stage": stage } = terminal.labels;
      if (kind === "check") return hc.finish(terminal.address, 0);
      const outcome = outcomes[stage!];
      if (!outcome) return hc.status(terminal.address, "working");
      await writeFileAtomic(paths.result(runId!), JSON.stringify({ runId, outcome, text: `${stage} is done.` }));
      hc.status(terminal.address, "done", 1);
    });
  const started = await startDaemon({
    env: w.env,
    cli,
    hc,
    wt: new FakeWt(join(w.root, "worktrees")),
    adapters: [agent],
    treeOf: async () => "tree",
    log: () => {},
    timing: { keysWaitMs: 20 },
  });
  t.after(() => started.stop());
  return hc;
}

async function ok(w: World, args: string[]) {
  const result = await w.sf(args);
  assert.equal(result.code, 0, `sf ${args.join(" ")}: ${result.stderr}${result.stdout}`);
  return result.stdout;
}

async function refused(w: World, args: string[], message: RegExp) {
  const result = await w.sf(args);
  assert.equal(result.code, 1, args.join(" "));
  assert.match(result.stderr, message);
}

const item = async (w: World, id = "sf-1") => JSON.parse(await ok(w, ["show", id, "--json"])).item;

test("plan and apply", async (t) => {
  const w = await world(t);
  await daemon(t, w);

  const plan = await ok(w, ["plan"]);
  assert.match(plan, /^\+ 4 roles, \+ 2 checks, \+ 4 stages/);
  assert.match(plan, /^\+ roles\.implementer$/m);

  await refused(w, ["apply"], /does not trust .*; run `sf trust/);
  w.trust();
  w.configure(`factories:\n  - path: ${w.repo}\ntrees:\n  - path: ${w.root}\n    accounts: [work]\n`);
  await refused(w, ["apply"], /may not run in/);
  w.configure("");
  await refused(w, ["apply"], /is not registered; run `sf register/);
  w.configure();

  assert.match(await ok(w, ["apply"]), /^sf: applied [0-9a-f]{7}\n$/);
  assert.equal(await ok(w, ["apply"]), "sf: no changes\n");
  assert.equal(await ok(w, ["plan"]), "sf: no changes\n");

  const file = join(w.repo, ".factory/factory.yaml");
  writeFileSync(file, read(file).replace("timeoutMinutes: 5", "timeoutMinutes: 6"));
  assert.match(await ok(w, ["plan"]), /~ checks\.typecheck\.timeoutMinutes: 5 -> 6\nnote: .* `sf apply` would refuse it/);
  await refused(w, ["apply"], /differs from the one committed on main/);
  assert.match(await ok(w, ["apply", "--working-copy"]), /^sf: applied /);
  git(w.repo, "commit", "-am", "slower");
  assert.equal(await ok(w, ["apply"]), "sf: no changes\n");
});

test("a work item goes from the command line to merged", async (t) => {
  const w = await world(t);
  w.trust();
  const hc = await daemon(t, w, { plan: "done", implement: "done", review: "approve" });
  await refused(w, ["work", "Too early"], /has no applied definition/);
  await ok(w, ["apply"]);

  assert.equal(await ok(w, ["work", "Add", "a flag", "--body", "To ls."]), "sf: created sf-1\n");
  await until(async () => (await item(w)).status === "waiting");
  assert.match(await ok(w, ["ls"]), /^sf-1 {2}waiting {2}review {2}Add a flag {2}\(needs you\)$/m);
  assert.equal(JSON.parse(await ok(w, ["ls", "--json"]))[0].body, "To ls.");
  assert.match(await ok(w, ["show", "sf-1"]), /answer with: sf answer sf-1 <merge\|revise> \[note\]/);
  await refused(w, ["keys", "sf-1", "1"], /has no open prompt/);
  await refused(w, ["attach", "sf-1"], /has no running worker/);
  await refused(w, ["answer", "sf-1", "perhaps"], /sf: /);

  await ok(w, ["answer", "sf-1", "merge"]);
  await until(async () => (await item(w)).status === "done");
  assert.ok(hc.requests.every((request) => request.labels["sf.item"] === "sf-1"));
  await refused(w, ["show", "sf-9"], /does not know items\/sf-9/);
});

test("steering a running worker", async (t) => {
  const w = await world(t);
  w.trust();
  const hc = await daemon(t, w);
  await ok(w, ["apply"]);
  await ok(w, ["work", "A thing", "--factory", "sf"]);
  await refused(w, ["work", "A thing", "--factory", "no"], /there is no factory no; the factories are: sf/);
  const worker = () => [...hc.terminals.values()].find((t) => t.labels["sf.kind"] === "worker" && t.state === "live");
  await until(() => worker()?.status?.state === "working");
  const { address } = worker()!;

  assert.equal(await ok(w, ["attach", "sf-1"]), `hc attach ${address}\n`);
  await ok(w, ["say", "sf-1", "Keep the table output unchanged"]);
  await until(() => hc.typed.includes("Keep the table output unchanged"));

  hc.status(address, "blocked", 1, "permission");
  await until(async () => (await item(w)).attention?.kind === "prompt");
  await refused(w, ["keys", "sf-1", "f1"], /the keys are enter, esc/);
  await ok(w, ["keys", "sf-1", "1"]);
  assert.deepEqual(hc.pressed, [["1"]]);
  await refused(w, ["answer", "sf-1", "merge"], /has no open question/);

  await ok(w, ["pause", "sf-1"]);
  await until(async () => (await item(w)).status === "paused");
  await ok(w, ["resume", "sf-1"]);
  await until(async () => (await item(w)).status === "running");
  await ok(w, ["retry", "sf-1", "Start", "over"]);
  await until(async () => (await item(w)).runs.length === 2);
  await ok(w, ["cancel", "sf-1"]);
  await until(async () => (await item(w)).status === "cancelled");
});

test("ui, status, pid, and logs", async (t) => {
  const w = await world(t);
  await daemon(t, w);
  program(w.bin, "open", `echo "$1" > ${join(w.root, "opened")}`);

  assert.equal(await ok(w, ["ui"]), "sf: opened the web app\n");
  const link = read(join(w.root, "opened")).trim();
  assert.match(link, new RegExp(`^http://127\\.0\\.0\\.1:${w.port}/login\\?code=`));
  assert.equal((await fetch(link, { redirect: "manual" })).status, 302);

  assert.equal(await ok(w, ["daemon", "status"]), `sf: running, pid ${process.pid}, http://127.0.0.1:${w.port}\n`);
  assert.equal(await ok(w, ["daemon", "pid"]), `${process.pid}\n`);
  await refused(w, ["daemon", "logs"], /there is no log at/);
  writeFileSync(join(w.state, "daemon.log"), "one\ntwo\n");
  assert.equal(await ok(w, ["daemon", "logs"]), "one\ntwo\n");
});
