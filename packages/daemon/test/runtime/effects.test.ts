import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFileAtomic } from "@sf/journal";
import { pathPattern } from "../../src/runtime/effects.ts";
import { launch, newItem, report, runRequest, SECRET, startCheck, world } from "./fakes.ts";
import { startSupervisor } from "../../src/runtime/index.ts";

const RUN = "sf-1/implement/1";

test("ensureRun starts one worker per launch number, also after it finished", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  const [first, second] = await Promise.all([w.effects.ensureRun(runRequest(item)), w.effects.ensureRun(runRequest(item))]);
  assert.deepEqual(first, second);
  w.hc.finish(first.terminal.address);
  assert.deepEqual(await w.effects.ensureRun(runRequest(item)), first);
  assert.equal(w.hc.requests.length, 1);
  assert.ok(first.transcriptPath?.endsWith("t.jsonl"));
  await w.effects.ensureRun(runRequest(item, 2));
  assert.equal(w.hc.requests.length, 2);
});

test("a worker starts through sf launch with the account and each secret; no secret value reaches hc", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  await launch(w, item);
  const [request] = w.hc.requests;
  assert.deepEqual(request!.command, {
    argv: [
      w.context.paths.sf,
      ...["launch", "--account", "work", "--secret", "npm-token", "--secret", "other", "--"],
      ...["agent", item.runs[0]!.sessionId],
    ],
  });
  assert.deepEqual(request!.env, { SF_STATE_DIR: "from-adapter", SF_CONFIG_DIR: w.env.SF_CONFIG_DIR });
  assert.equal(request!.cwd, item.worktree);
  assert.match(request!.name, /^[a-z0-9_-]{1,32}$/);
  assert.deepEqual(request!.labels, {
    "sf.state": w.context.paths.root,
    "sf.factory": "sf",
    "sf.item": "sf-1",
    "sf.stage": "implement",
    "sf.run": RUN,
    "sf.kind": "worker",
    "sf.launch": "1",
  });
  assert.ok(!JSON.stringify(w.hc.requests).includes(SECRET));
  assert.ok(existsSync(w.context.paths.brief(RUN)));
});

test("after a disconnected run the terminal is adopted if hc started it, else started once", async (t) => {
  for (const started of [true, false]) {
    const w = await world(t);
    const item = await newItem(w);
    w.hc.disconnect = { started };
    await w.effects.ensureRun(runRequest(item));
    assert.equal(w.hc.requests.length, 1);
  }
});

test("an account that may not run in the worktree starts nothing", async (t) => {
  const root = (await world(t)).root;
  const w = await world(t, { root, trees: `trees:\n  - path: ${root}\n    accounts: [personal]\n` });
  await assert.rejects(w.effects.ensureRun(runRequest(await newItem(w))), /may not run in/);
  assert.deepEqual(w.hc.requests, []);
});

test("steer types only into a working worker that has not reported", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  const address = await launch(w, item);
  // No status, and a dialog that hc shows as "done".
  assert.equal(await w.effects.steer(item, "stop"), false);
  w.hc.status(address, "done", 1);
  assert.equal(await w.effects.steer(item, "stop"), false);
  w.hc.status(address, "working");
  assert.equal(await w.effects.steer(item, "go left"), true);
  await report(w, RUN);
  assert.equal(await w.effects.steer(item, "stop"), false);
  assert.deepEqual(w.hc.typed, ["go left"]);
});

test("sendKeys presses once for two calls with one key, and nothing for an earlier prompt", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  const address = await launch(w, item);
  w.hc.status(address, "blocked", 1, "permission");
  const key = `${RUN}#1/1/permission`;
  w.hc.onKeys = () => w.hc.status(address, "working");
  const both = await Promise.all([1, 2].map(() => w.effects.sendKeys(item, RUN, key, ["1"])));
  assert.deepEqual(both, [true, false]);
  w.hc.status(address, "blocked", 2, "permission");
  assert.equal(await w.effects.sendKeys(item, RUN, key, ["1"]), false);
  assert.deepEqual(w.hc.pressed, [["1"]]);
});

test("sendKeys that changes no status reports the new screen under the same key", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  const address = await launch(w, item);
  w.hc.status(address, "blocked", 1, "question");
  w.hc.screen = "cursor moved";
  const key = `${RUN}#1/1/question`;
  assert.equal(await w.effects.sendKeys(item, RUN, key, ["down"]), true);
  assert.deepEqual(w.calls, [["noteWorker", "sf-1", RUN, { key, kind: "question", screen: "cursor moved" }]]);
});

test("ensureWorktree runs a failed creation hook again, and rejects loose files or a kept branch", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  await w.wt.remove(w.repo, item.branch);
  w.wt.hookRuns = 0;
  w.wt.hookFails = true;
  await assert.rejects(w.effects.ensureWorktree(item), /pre-start/);
  await w.effects.ensureWorktree(item);
  assert.equal(w.wt.hookRuns, 2);

  w.wt.worktrees.get(item.branch)!.dirty = true;
  await assert.rejects(w.effects.ensureWorktree(item), /dirty/);
  w.wt.worktrees.get(item.branch)!.dirty = false;
  w.wt.branchKept = true;
  await assert.rejects(w.effects.ensureWorktree(item), /was kept/);
});

test("merge refuses a dirty worktree and an unchecked head, and compares the trees", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  const worktree = w.wt.worktrees.get(item.branch)!;
  worktree.dirty = true;
  assert.equal((await w.effects.merge(item, "m")).status, "failed");
  worktree.dirty = false;
  assert.deepEqual(await w.effects.merge(item, "m"), { status: "target_moved" });
  assert.equal(w.wt.merges, 0);

  item.checks.push({ check: "test", commit: worktree.head, status: "passed" } as never);
  assert.deepEqual(await w.effects.merge(item, "m"), { status: "merged", targetHead: "squashed" });

  w.wt.landed.clear();
  worktree.head = "base";
  w.context.treeOf = async (_repo, commit) => commit;
  const result = await w.effects.merge(item, "m");
  assert.match(result.status === "failed" ? result.message : "", /differ/);
});

test("merge in progress, the target already holds the work: merged without merging again", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  w.wt.landed.add("base");
  assert.deepEqual(await w.effects.merge(item, "m"), { status: "merged", targetHead: "base" });
  assert.equal(w.wt.merges, 0);
});

test("a check runs once per id, marked as a worker, and stopChecks ends and saves it", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  const address = await startCheck(w, item);
  const request = { item, id: "sf-1/checks/1/test", line: "npm test", timeoutMinutes: 1 };
  const { logPath } = await w.effects.ensureCheck(request);
  assert.equal(logPath, w.context.paths.checkLog(request.id));
  assert.equal(w.hc.requests.length, 1);
  assert.deepEqual(w.hc.requests[0]!.env, { SF_WORKER: "1" });

  w.hc.screen = "one\ntwo\nthree\n\n";
  await w.effects.stopChecks(item);
  assert.equal(w.hc.terminals.get(address)!.state, "finished");
  assert.equal(readFileSync(logPath, "utf8"), w.hc.screen);
  assert.equal(await w.effects.checkTail(item, request.id, 2), "two\nthree");
  await w.effects.stopChecks(item);
});

test("a factory is found also when the daemon runs inside its checkout", async (t) => {
  const w = await world(t);
  const before = process.cwd();
  t.after(() => process.chdir(before));
  process.chdir(w.repo);
  assert.equal(await w.context.repo("sf"), w.repo);
});

test("protectedChanges matches the definition's patterns", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  w.wt.changed = [".github/workflows/ci.yml", "a/b.lock", "docs/adr/0001.md", "x/docs/adr/1.md", "src/a.ts", ".github"];
  assert.deepEqual(await w.effects.protectedChanges(item), [".github/workflows/ci.yml", "a/b.lock", "docs/adr/0001.md"]);
  assert.ok(pathPattern("**/secrets/*").test("a/b/secrets/k"));
});

test("cleanup ends and removes the terminals, and the worktree only when merged", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  await launch(w, item);
  await startCheck(w, item);
  await w.effects.cleanup(item);
  assert.equal(w.hc.killed.length, 2);
  assert.equal(w.hc.terminals.size, 0);
  assert.ok(w.wt.worktrees.has(item.branch));
  item.mergedAs = "squashed";
  await w.effects.cleanup(item);
  assert.ok(!w.wt.worktrees.has(item.branch));
});

test("the small effects read the journal's files and the target branch", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  assert.equal(await w.effects.targetHead("sf"), "base");
  assert.equal(await w.effects.readResult(item, RUN), undefined);
  await writeFileAtomic(w.context.paths.result(RUN), JSON.stringify({ runId: RUN, outcome: "done", text: "t" }));
  assert.deepEqual(await w.effects.readResult(item, RUN), { outcome: "done", text: "t" });
  assert.equal(await w.effects.isDirty(item), false);
});

test("a terminal of another ledger is not adopted, and every new one carries the state directory", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  const foreign = await w.hc.run({
    name: "old",
    cwd: item.worktree!,
    command: { line: "true" },
    env: {},
    labels: { "sf.check": "sf-1/checks/1/test", "sf.item": "sf-1", "sf.kind": "check", "sf.state": "/elsewhere" },
  });
  await startCheck(w, item);
  assert.equal(w.hc.requests.length, 2);
  assert.equal(w.hc.requests[1]!.labels["sf.state"], w.context.paths.root);
  await w.effects.cleanup(item);
  assert.deepEqual([...w.hc.terminals.keys()], [foreign.address]);
});

test("protected changes are those against the merge target, not against the item's old base", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  w.wt.changed = ["src/a.ts"];
  w.wt.upstream = [".github/other.yml"];
  assert.deepEqual(await w.effects.protectedChanges(item), []);
});

test("after a cancel the comparison starts no check again", async (t) => {
  const w = await world(t);
  const item = await newItem(w);
  await startCheck(w, item);
  const supervisor = await startSupervisor(w.context, w.engine, w.effects);
  t.after(() => supervisor.close());
  // The item still reads as "checking": the engine's last commit has not landed.
  await w.effects.cleanup(item);
  await supervisor.compare();
  assert.equal(w.hc.requests.length, 1);
});
