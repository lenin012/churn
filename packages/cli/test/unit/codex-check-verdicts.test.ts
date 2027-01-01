import { strict as assert } from "node:assert";
import { test } from "node:test";
import { CheckVerdicts } from "../../src/codex-worker-actions.ts";
import { CheckedTree, runSelectedCheck, withCheckedTree } from "../../src/check.ts";

test("checked tree requires agreement across every check and observation", () => {
  const stable = new CheckedTree();
  assert.equal(stable.value(), undefined);
  stable.add("new", "new", "new");
  stable.add("new", "new", "new");
  assert.equal(stable.value(), "new");
  const mixed = new CheckedTree();
  mixed.add("old", "old", "old");
  mixed.add("new", "new", "new");
  assert.equal(mixed.value(), undefined);
  const missing = new CheckedTree();
  missing.add("new", undefined, "new");
  assert.equal(missing.value(), undefined);
});

test("a check reports its checked tree after a wait, or unknown metadata", async () => {
  let tree: string | undefined = "old";
  const checks = new CheckVerdicts(() => tree);
  const first = checks.attach("a", 1);
  const checked = new CheckedTree();
  let used: string | undefined;
  let metadata: { type: "checked-tree"; tree?: string } | undefined;
  await withCheckedTree(checked, async () => {
    await runSelectedCheck(checked, async () => ({ tree: tree!, picked: ["file"] }), async () => { tree = "new"; },
      () => true, () => tree, async (selection) => { used = selection.tree; });
  }, async (message) => { metadata = message; });
  assert.equal(used, "new");
  assert.equal(metadata?.type, "checked-tree");
  const answer = checks.finish("a", first.pending, { output: "passed", isError: false, tree: metadata?.tree }, [1], false).get(1)!;
  assert.match(answer.output, /Checked tree: new.*current/);
  const second = checks.attach("a", 2);
  const unknown = checks.finish("a", second.pending, { output: "failed", isError: true }, [2], false).get(2)!;
  assert.match(unknown.output, /unknown or mixed.*unknown/);
  assert.equal(unknown.isError, true);
});

test("an unchanged running repeat followed by an edit after completion starts one replacement", () => {
  let tree = "old";
  const checks = new CheckVerdicts(() => tree);
  const call = (id: number) => checks.attach("a", id);
  const first = call(1);
  assert.equal(call(2).kind, "wait");
  checks.finish("a", first.pending, { output: "original", isError: false, tree }, [], true);
  tree = "new";
  const replacement = call(3);
  assert.equal(replacement.kind, "start");
  const answer = checks.finish("a", replacement.pending, { output: "replacement", isError: false, tree }, [3], false).get(3)!;
  assert.match(answer.output, /earlier verdict was dropped.*files changed/);
  assert.match(answer.output, /replacement[\s\S]*Checked tree: new.*current/);
});

test("a failed attachment probe does not block replacement after an edit", () => {
  let tree = "old";
  let failProbe = false;
  const checks = new CheckVerdicts(() => { if (failProbe) throw new Error("probe failed"); return tree; });
  const call = (id: number) => checks.attach("a", id);
  const first = call(1);
  failProbe = true;
  assert.equal(call(2).kind, "wait");
  failProbe = false;
  checks.finish("a", first.pending, { output: "original", isError: false, tree }, [], true);
  tree = "new";
  const replacement = call(3);
  assert.equal(replacement.kind, "start");
  const answer = checks.finish("a", replacement.pending, { output: "replacement", isError: false, tree }, [3], false).get(3)!;
  assert.match(answer.output, /earlier verdict was dropped.*files changed/);
  assert.match(answer.output, /replacement[\s\S]*Checked tree: new.*current/);
});

test("attachment survives another notice and an edit followed by a revert", () => {
  let tree = "old";
  const checks = new CheckVerdicts(() => tree);
  const call = (id: number) => checks.attach("a", id);
  const first = call(1);
  tree = "new";
  assert.equal(call(2).kind, "wait");
  tree = "old";
  checks.finish("a", first.pending, { output: "original", isError: false, tree: "old" }, [], true);
  const answer = call(3).verdict!;
  assert.match(answer.output, /original[\s\S]*stale.*Call `churn_check` again/);
  assert.equal(call(4).kind, "start");
});

test("an observed edit takes precedence over replacement when the current tree differs", () => {
  let tree = "old";
  const checks = new CheckVerdicts(() => tree);
  const first = checks.attach("a", 1);
  tree = "new";
  assert.equal(checks.attach("a", 2).kind, "wait");
  checks.finish("a", first.pending, { output: "original", isError: false, tree: "old" }, [], true);
  const collected = checks.attach("a", 3);
  assert.equal(collected.kind, "result");
  assert.match(collected.verdict!.output, /original[\s\S]*stale/);
});

test("a completed stale verdict starts one replacement and retains its explanation across a notice", () => {
  let tree = "old";
  const checks = new CheckVerdicts(() => tree);
  const first = checks.attach("a", 1);
  checks.finish("a", first.pending, { output: "old result", isError: false, tree }, [], true);
  tree = "new";
  const next = checks.attach("a", 2);
  assert.equal(next.kind, "start");
  checks.finish("a", next.pending, { output: "new result", isError: true, tree }, [], true);
  const collected = checks.attach("a", 3);
  assert.equal(collected.kind, "result");
  assert.match(collected.verdict!.output, /earlier verdict was dropped.*files changed/);
  assert.match(collected.verdict!.output, /new result/);
  assert.equal(collected.verdict!.isError, true);
});

test("running repeats detect edits at attachment and delivery and consume the verdict", () => {
  for (const before of [true, false]) {
    let tree = "old";
    const checks = new CheckVerdicts(() => tree);
    const first = checks.attach("a", 1);
    if (before) tree = "new";
    const repeat = checks.attach("a", 2);
    assert.equal(repeat.kind, "wait");
    tree = "new";
    const answer = checks.finish("a", first.pending, { output: "original", isError: false, tree: "old" }, [2], true).get(2)!;
    assert.match(answer.output, /original/);
    assert.match(answer.output, /stale.*Call `churn_check` again/);
    assert.equal(checks.attach("a", 3).kind, "start");
  }
});

test("unchanged repeats preserve passes and failures, and missing observations remain unknown", () => {
  for (const isError of [false, true]) for (const running of [false, true]) {
    let tree: string | undefined = "same";
    const checks = new CheckVerdicts(() => tree);
    const first = checks.attach("a", 1);
    if (running) {
      assert.equal(checks.attach("a", 2).kind, "wait");
      const answer = checks.finish("a", first.pending, { output: "original", isError, tree }, [2], true).get(2)!;
      assert.match(answer.output, /original.*\nChecked tree: same.*current/);
      assert.equal(answer.isError, isError);
    } else {
      checks.finish("a", first.pending, { output: "original", isError, tree }, [], true);
      const answer = checks.attach("a", 2).verdict!;
      assert.match(answer.output, /original.*\nChecked tree: same.*current/);
      assert.equal(answer.isError, isError);
    }
    const next = checks.attach("a", 3);
    tree = undefined;
    checks.attach("a", 4);
    tree = "same";
    const unknown = checks.finish("a", next.pending, { output: "mixed", isError: false }, [4], true).get(4)!;
    assert.match(unknown.output, /unknown or mixed.*unknown/);
    const known = checks.attach("a", 5);
    tree = undefined;
    checks.attach("a", 6);
    tree = "same";
    const missing = checks.finish("a", known.pending, { output: "known", isError: false, tree: "same" }, [6], true).get(6)!;
    assert.match(missing.output, /Checked tree: same.*Freshness unknown/);
  }
});
