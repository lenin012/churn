// The rules landing-31 to landing-43 of docs/rules-catalogue.md: the approval of a project home, what becomes of a landed
// branch, the full runs after landings and their repairs, and the landing of a lane definition.
import {
  answering, checks, driverRemove, factoryFile, factoryYaml, homed, layered, made, output, proposed, switched, wtOutcomes,
} from "./landing-31-43-fixtures.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

// Loaded after the fixtures: a static import could keep functions that they replace.
const { directorySource, loadDefinition } = await import("@churn/definition");
const { wtDriver } = await import("@churn/wt");
const { forSeeds, live, newPid } = await import("./project.ts");
const {
  addMerge, claimRun, completeHomePatch, linkWork, optInFullChecks, orderById, requestRevision, requestRows,
} = await import("../../src/db.ts");
const { authorityOf } = await import("../../src/admission.ts");
const { handInDraft } = await import("../../src/curate.ts");
const { handInDelegated } = await import("../../src/delegated-hand-in.ts");
const { issueGrant } = await import("../../src/delegation.ts");
const { approve } = await import("../../src/home.ts");
const { scheduleDue, settleLandings } = await import("../../src/periodic-full-checks.ts");

type Made = ReturnType<typeof made>;
const main = "refs/heads/main";

test("landing-31 an interactive yes approves the commit at the home's HEAD, and any other answer changes nothing", async (t) => {
  for (const reply of ["y\n", "YES\n", "n\n", "sure\n", ""]) {
    const h = homed(t);
    const commit = h.candidate("keep", "more");
    const asked = await answering(t, reply, () => approve({ repo: h.repo }));
    assert.deepEqual(asked, [`Approve ${commit}? [y/N] `]);
    const yes = /^y/i.test(reply);
    assert.equal(h.registered(), yes ? commit : h.approved, JSON.stringify(reply));
    assert.deepEqual(h.checks(), yes ? ["keep", "more"] : []);
  }
});

test("landing-31 without the question, only the full SHA of an existing commit is approved", async (t) => {
  const h = homed(t);
  const commit = h.candidate("keep");
  const newer = h.candidate("keep", "more");
  for (const rev of [undefined, "HEAD", "home", commit.slice(0, 12), commit.toUpperCase()]) {
    await assert.rejects(approve({ repo: h.repo, commit: rev, yes: true }), /--yes needs --commit with the full SHA/);
  }
  await assert.rejects(approve({ repo: h.repo, commit: "0".repeat(40), yes: true }), /has no commit 0{40}/);
  assert.equal(h.registered(), h.approved);
  // The one that is named, whatever the home's HEAD is.
  assert.equal(h.head(), newer);
  const asked = await answering(t, "", () => approve({ repo: h.repo, commit, yes: true }));
  assert.deepEqual([asked, h.registered()], [[], commit]);
});

test("landing-31 an approval with changed checks runs every check on the merge target, and a failed one refuses it", async (t) => {
  for (const failing of [undefined, "keep", "more", "gone"]) {
    const h = homed(t, { home: { checks: { keep: {}, gone: {} } } });
    const commit = h.candidate("keep", "more");
    if (failing) h.git.failing.add(failing);
    const approval = approve({ repo: h.repo, commit, yes: true });
    if (failing) await assert.rejects(approval, new RegExp(`failed: ${failing}, .*Nothing was changed`));
    else await approval;
    assert.equal(h.registered(), failing ? h.approved : commit);
    assert.deepEqual(h.git.ran, ["keep", "more", "gone"].map((check) => ({ check, commit: h.git.at("main") })));
  }
});

test("landing-31 an approval that changes no check runs none", async (t) => {
  const h = homed(t);
  h.git.failing.add("keep");
  const commit = h.git.commit("home", { "notes.txt": "n" });
  await approve({ repo: h.repo, commit, yes: true });
  assert.deepEqual([h.registered(), h.checks()], [commit, []]);
});

test("landing-31 an approval is refused if the target, the home's HEAD or the approved commit moves during its checks", async (t) => {
  type Homed = ReturnType<typeof homed>;
  const moves: [RegExp, (h: Homed) => void][] = [
    [/the branch main moved meanwhile/, (h) => h.git.commit("main", { "b.txt": "b" })],
    [/the revision HEAD of the home moved meanwhile/, (h) => h.candidate("keep", "other")],
    [/the approved commit moved meanwhile/, (h) => h.approve({ checks: { keep: {}, elsewhere: {} } })],
  ];
  for (const [why, move] of moves) {
    const h = homed(t);
    const commit = h.candidate("keep", "more");
    h.git.on.checking = () => {
      delete h.git.on.checking;
      move(h);
    };
    await assert.rejects(answering(t, "y\n", () => approve({ repo: h.repo })), why);
    assert.notEqual(h.registered(), commit);
  }
});

/** A home that is at its approved commit, and a finished order with a patch that adds the check `more`. */
function patched(t: TestContext) {
  const h = homed(t, { homePatch: true });
  h.work();
  const path = h.patch("keep", "more");
  completeHomePatch(h.db, h.direct("a"), path);
  return { ...h, path };
}

test("landing-31 a patch of the home is applied, proved and approved only by an interactive yes", async (t) => {
  for (const reply of ["y\n", "n\n", ""]) {
    const h = patched(t);
    await assert.rejects(approve({ repo: h.repo, yes: true }), /--yes needs --commit with the full SHA/);
    const asked = await answering(t, reply, () => approve({ repo: h.repo }));
    assert.deepEqual(asked, ["Apply, commit and approve the patch of t/a? [y/N] "]);
    if (reply === "y\n") {
      assert.notEqual(h.head(), h.approved);
      assert.equal(h.git.commits.get(h.head())!.parent, h.approved);
      assert.deepEqual([h.registered(), h.checks()], [h.head(), ["keep", "more"]]);
    } else assert.deepEqual([h.head(), h.registered(), h.checks()], [h.approved, h.approved, []]);
  }
});

test("landing-31 a named commit is approved without its waiting patch being taken", async (t) => {
  const h = patched(t);
  const commit = h.git.commit("elsewhere", { "notes.txt": "n" }, h.approved);
  await approve({ repo: h.repo, commit, yes: true });
  assert.deepEqual([h.registered(), h.head()], [commit, h.approved]);
});

test("landing-31 a patch is not taken if anything that the owner saw moves before the yes", async (t) => {
  type Patched = ReturnType<typeof patched>;
  const moves: [RegExp, (h: Patched) => void][] = [
    [/the home's HEAD moved/, (h) => h.candidate("keep", "other")],
    [/the registered home or approved commit moved/, (h) => h.approve({ checks: { elsewhere: {} } })],
    [/the home has uncommitted changes/, (h) => h.doubles.dirty.push("stray.txt")],
    [/the patch file changed/, (h) => writeFileSync(h.path, "{}")],
  ];
  for (const [why, move] of moves) {
    const h = patched(t);
    let after: string[] = [];
    const meanwhile = () => {
      move(h);
      after = [h.head(), h.registered()];
    };
    await assert.rejects(answering(t, "y\n", () => approve({ repo: h.repo }), meanwhile), why);
    assert.deepEqual([h.head(), h.registered()], after);
    assert.deepEqual(h.checks(), []);
  }
});

test("landing-31 a patch whose check fails, or whose commit a hook changed, is not approved", async (t) => {
  for (const [why, spoil] of [
    [/failed: more/, (h) => h.git.failing.add("more")],
    [/a hook changed the commit from what you reviewed/, (h) => (h.doubles.hook = { "added.txt": "x" })],
    [/Git could not commit the patch/, (h) => (h.doubles.hook = "refuses")],
  ] as [RegExp, (h: ReturnType<typeof patched>) => void][]) {
    const h = patched(t);
    spoil(h);
    await assert.rejects(answering(t, "y\n", () => approve({ repo: h.repo })), why);
    assert.equal(h.registered(), h.approved);
  }
});

const { remove } = wtDriver;

/** `wt` as it removes a worktree: it deletes the branch only if main holds its commits. */
function removing(t: TestContext, { git }: Made) {
  const asked: string[] = [];
  wtDriver.remove = async (_, branch) => {
    asked.push(branch);
    const branchKept = !git.history("main").includes(git.at(branch));
    if (!branchKept) git.refs.delete(branch);
    return { removed: true, branchKept };
  };
  // Not `t.mock`, which a second call in one test would leave in place.
  t.after(() => void (wtDriver.remove = remove));
  return asked;
}

test("landing-32 the branch of a landed order goes, and stays if it has a commit that did not land", async (t) => {
  for (const more of [false, true]) {
    for (const kind of ["standalone", "slice"] as const) {
      const l = made(t, { review: true }, { kind });
      const asked = removing(t, l);
      l.work();
      l.review();
      let later: string | undefined;
      if (more) l.git.on.pushed = () => (later = l.git.commit("churn/a", { "later.txt": "x" }));
      output();
      await l.merge();
      assert.equal(orderById(l.db, l.orderId).state, "merged");
      assert.deepEqual(asked, ["churn/a"]);
      assert.equal(l.git.refs.get("churn/a"), later, kind);
      assert.equal(/kept the branch churn\/a: it has commits that did not land/.test(output()), more, kind);
    }
  }
});

test("landing-32 the branch of an order that did not land stays, and its worktree too", async (t) => {
  const l = made(t, { checks: { test: {} } });
  const asked = removing(t, l);
  l.git.failing.add("test");
  l.work(["test"]);
  const head = l.git.at("churn/a");
  await l.merge();
  assert.deepEqual([asked, l.git.at("churn/a")], [[], head]);
});

test("landing-32 the driver says that a branch was kept only where wt retained unmerged commits, and refuses another answer", async () => {
  wtOutcomes.push("deleted", "retained_unmerged", "forced");
  assert.deepEqual(await driverRemove("/repo", "work"), { removed: true, branchKept: false });
  assert.deepEqual(await driverRemove("/repo", "work"), { removed: true, branchKept: true });
  await assert.rejects(driverRemove("/repo", "work"), /unexpected wt branch_outcome forced/);
});

test("landing-33 a landing that moves the default branch counts once, also after a replay and an outside commit", async (t) => {
  const l = layered(t);
  l.work();
  await l.merge();
  const commit = l.git.at("main");
  assert.deepEqual(l.landings(), [["t/a", commit, true]]);

  l.git.commit("main", { "outside.txt": "x" });
  // As when the removal of the branch was cut short.
  l.git.refs.set("churn/a", commit);
  const layeredReplay = { leftover: true, layered: true };
  assert.equal(addMerge(l.db, l.orderId, "owner", () => process.pid, layeredReplay), undefined);
  await l.run("owner");
  assert.deepEqual(l.landings(), [["t/a", commit, true]]);
});

test("landing-33 a slice, an order that lands nothing, a failed merge and a project with the switch off do not count", async (t) => {
  const slice = layered(t, undefined, { kind: "slice" }, { review: true });
  slice.work();
  slice.review();
  await slice.merge();
  slice.landed(slice.git.at("churn/a"));
  assert.deepEqual(slice.landings(), []);

  const empty = layered(t);
  empty.work();
  empty.git.refs.set("churn/a", empty.first);
  await empty.merge();
  empty.landed(empty.first);
  assert.deepEqual(empty.landings(), []);

  const failed = layered(t);
  failed.work();
  failed.git.failing.add("test");
  await failed.merge();
  assert.deepEqual([failed.git.at("main"), failed.landings()], [failed.first, []]);

  const off = made(t);
  off.work();
  await off.merge();
  off.landed(off.git.at("churn/a"));
  assert.deepEqual(off.all("SELECT * FROM full_check_landings"), []);
});

test("landing-33 a merge that lands on its second try counts once, at the commit that landed", async (t) => {
  const l = layered(t);
  l.work();
  l.git.on.pushing = () => {
    delete l.git.on.pushing;
    l.git.commit("main", { "b.txt": "b" });
  };
  await l.merge();
  assert.equal(l.git.rebases, 2);
  assert.deepEqual(l.landings(), [["t/a", l.git.at("main"), true]]);
});

test("landing-33 a killed merge counts once if the default branch holds its commit, and not if it does not", async (t) => {
  for (const at of ["pushed", "pushing"] as const) {
    const l = layered(t);
    l.work();
    await l.killed(at);
    const commit = l.git.at("churn/a");
    assert.deepEqual(l.landings(), [["t/a", commit, false]]);
    // Twice, as every reconcile does it.
    for (let i = 0; i < 2; i++) await settleLandings(l.db, l.repo, main);
    assert.deepEqual(l.landings(), at === "pushed" ? [["t/a", commit, true]] : []);
    await l.restarted();
    assert.deepEqual(l.landings(), [["t/a", l.git.at("main"), true]]);
  }
});

test("landing-34 the landing that completes the declared number starts one run, and no landing waits for it", async (t) => {
  for (const every of [1, 2, 4]) {
    for (const before of [every - 1, every - 2]) {
      if (before < 0) continue;
      const l = layered(t, every);
      l.counted(before);
      l.work();
      await l.merge();
      l.landed(l.git.at("churn/a"));
      const due = before === every - 1;
      assert.equal(l.begun().length, due ? 1 : 0, `${before + 1} of ${every}`);
      // The order has landed, and the run has not begun its checks.
      assert.deepEqual(l.runs().map(({ state, at }) => [state, at]), due ? [["running", null]] : []);
      assert.equal(l.unspent().length, due ? 0 : before + 1);
    }
  }
});

test("landing-34 a periodic run runs every declared check, those of the lanes too, on the tip of the default branch", async (t) => {
  const l = layered(t, 2);
  l.counted(2);
  await scheduleDue(l.db, l.paths, l.repo);
  const [runId] = l.begun();
  // It lands before the run looks at the branch.
  const tip = l.git.commit("main", { "late.txt": "x" });
  const inLine: unknown[] = [];
  l.git.on.checking = () => void inLine.push(...l.line());
  await l.periodic(runId!);
  assert.deepEqual(l.git.ran.map(({ check }) => check).sort(), ["links", "slow", "test"]);
  assert.ok(l.git.ran.every(({ commit }) => commit === tip));
  assert.deepEqual(inLine, []);
  assert.deepEqual(l.runs(), [{ source: "periodic", state: "passed", at: tip, restarted: 0 }]);
  assert.deepEqual(l.begun(), []);
});

test("landing-35 while a full run lives another is refused, and the landings meanwhile count toward the next periodic one", async (t) => {
  const l = layered(t, 2);
  l.counted(2);
  await scheduleDue(l.db, l.paths, l.repo);
  const [runId] = l.begun();
  await assert.rejects(l.manual(), /a full run of .* is under way/);
  assert.deepEqual(l.checks(), []);

  let looked = 0;
  l.git.on.checking = () => {
    if (looked++) return;
    l.counted(2);
    for (const source of ["manual", "periodic"] as const) {
      const claim = { repo: l.repo, source, commit: null, start: () => assert.fail("a second run started") };
      assert.throws(() => claimRun(l.db, claim), /is under way/);
    }
  };
  await l.periodic(runId!);
  assert.equal(l.begun().length, 1);
  assert.deepEqual(l.runs().map(({ state }) => state), ["passed", "running"]);
  assert.deepEqual(l.unspent(), []);
});

test("landing-35 a due periodic run waits for a manual one, and a run of another project does not count", async (t) => {
  const l = layered(t, 2);
  const elsewhere = { repo: l.repository("elsewhere"), source: "manual", commit: null, start: () => newPid() } as const;
  claimRun(l.db, elsewhere);
  l.git.on.checking = () => {
    delete l.git.on.checking;
    l.counted(2);
  };
  await l.manual();
  assert.equal(l.begun().length, 1);
  assert.deepEqual(l.runs().map(({ source, state }) => [source, state]), [
    ["manual", "running"], ["manual", "passed"], ["periodic", "running"],
  ]);
});

/** What a reconcile starts of the full runs. */
const recovered = async (l: ReturnType<typeof layered>) =>
  (await l.reconciled()).filter((command) => command.startsWith("full-check-run "));
const kill = (l: ReturnType<typeof layered>) =>
  live.delete(l.all("SELECT pid FROM full_check_runs WHERE state = 'running'")[0]!.pid as number);

test("landing-36 a dead periodic run starts once more on its commit, and after a second death its landings stay spent", async (t) => {
  for (const diesAgain of [false, true]) {
    const l = layered(t, 2);
    l.counted(2);
    await scheduleDue(l.db, l.paths, l.repo);
    const [runId] = l.begun();
    assert.deepEqual(await recovered(l), [], "a run that lives was started again");
    const commit = l.git.at("main");
    l.db.prepare("UPDATE full_check_runs SET commit_sha = ?").run(commit);
    kill(l);
    l.git.commit("main", { "later.txt": "x" });
    assert.deepEqual(await recovered(l), [`full-check-run ${runId}`]);
    assert.deepEqual(l.runs(), [{ source: "periodic", state: "running", at: commit, restarted: 1 }]);
    if (diesAgain) kill(l);
    else {
      await l.periodic(runId!);
      assert.ok(l.git.ran.length && l.git.ran.every((ran) => ran.commit === commit));
    }
    for (let i = 0; i < 2; i++) assert.deepEqual(await recovered(l), []);
    const state = diesAgain ? "interrupted" : "passed";
    assert.deepEqual(l.runs(), [{ source: "periodic", state, at: commit, restarted: 1 }]);
    assert.deepEqual(l.unspent(), []);
  }
});

test("landing-36 a dead manual run is not started again, and keeps no later run out", async (t) => {
  for (const reconciles of [true, false]) {
    const l = layered(t);
    await l.manual();
    const before = l.project();
    const claim = { repo: l.repo, source: "manual", commit: l.git.at("main") } as const;
    claimRun(l.db, { ...claim, start: () => newPid() });
    kill(l);
    if (reconciles) assert.deepEqual(await recovered(l), []);
    // Without a reconcile, the next run finds it dead.
    else claimRun(l.db, { ...claim, start: () => newPid() });
    const states = l.runs().map(({ state, restarted }) => [state, restarted]);
    assert.deepEqual(states, [["passed", 0], ["interrupted", 0], ...(reconciles ? [] : [["running", 0]])]);
    assert.deepEqual([l.project(), l.periods()], [before, []]);
  }
});

test("landing-37 a run whose check a signal ended or the shell could not start, or that changed the copy, changes no status", async (t) => {
  const l = layered(t);
  await l.manual();
  const passed = l.project();
  assert.equal(passed!.status, l.first);
  l.git.commit("main", { "b.txt": "b" });
  const cases: [string, () => void][] = [
    ...[null, 126, 127, 129, 137, 192].map((code): [string, () => void] =>
      [`exit ${code}`, () => l.doubles.endings.set("slow", code)]),
    ["a changed copy", () => (l.doubles.soils = true)],
    ["a changed copy and a failure", () => {
      l.doubles.soils = true;
      l.git.failing.add("slow");
    }],
  ];
  for (const [what, set] of cases) {
    set();
    await l.manual();
    assert.equal(l.runs().at(-1)!.state, "interrupted", what);
    assert.deepEqual([l.project(), l.periods()], [passed, []], what);
    l.doubles.endings.clear();
    l.doubles.soils = false;
    l.git.failing.clear();
  }
});

test("landing-37 a check that failed is a verdict, also when another one gave none", async (t) => {
  for (const [code, other] of [[1, undefined], [125, undefined], [128, undefined], [193, undefined], [1, 137]]) {
    const l = layered(t);
    l.doubles.endings.set("slow", code!);
    if (other) l.doubles.endings.set("test", other);
    await l.manual();
    assert.equal(l.runs()[0]!.state, "failed", `exit ${code}`);
    assert.equal(l.project()!.status, l.first);
    assert.deepEqual(l.periods(), [[l.first, l.first, true]]);
  }
});

test("landing-38 the order of commits decides the status, whatever the order of the results", (t) => {
  forSeeds(40, (random, seed) => {
    const l = layered(t);
    const branch = [l.first];
    for (let i = 1; i < 6; i++) branch.push(l.git.commit("main", { "n.txt": `${seed} ${i}` }));
    const aside = l.git.commit("aside", { "aside.txt": "x" }, l.first);
    const tip = random(3);
    optInFullChecks(l.db, l.repo, branch[tip]!, 1000);
    /** The newest result of each commit that may be judged. */
    const newest = new Map<number, string>();
    for (let step = 0; step < 10; step++) {
      const at = random(branch.length + 1);
      const state = random(2) ? "passed" : "failed";
      const before = { project: l.project()!, periods: l.periods() };
      l.result(branch[at] ?? aside, state);
      const judged = Math.max(-1, ...newest.keys());
      const project = l.project()!;
      if (at === branch.length || at < tip || at < judged) {
        assert.deepEqual({ project, periods: l.periods() }, before, "an older commit, or one off the branch, was judged");
        continue;
      }
      newest.set(at, state);
      assert.equal(project.status, branch[at]);
      assert.equal(project.pass, state === "passed" ? branch[at] : before.project.pass);
      const open = l.periods().filter(([, , open]) => open);
      assert.equal(open.length, state === "failed" ? 1 : 0);
    }
  });
});

test("landing-39 a project opts in at the tip of the default branch, not at the commit that is checked or lands", async (t) => {
  const landed = layered(t);
  landed.work();
  const tip = landed.git.commit("main", { "b.txt": "b" });
  await landed.merge();
  assert.notEqual(landed.git.at("main"), tip);
  assert.equal(landed.project()!.tip, tip);

  const checked = layered(t);
  const newer = checked.git.commit("main", { "b.txt": "b" });
  await checked.manual(checked.first);
  assert.equal(checked.project()!.tip, newer);
  // It stays there.
  checked.git.commit("main", { "c.txt": "c" });
  await checked.manual();
  assert.equal(checked.project()!.tip, newer);
});

test("landing-39 the landing that turns the switch on is the opt-in tip, and does not count", async (t) => {
  const on = switched(true);
  const l = made(t, { checks }, { change: { [factoryFile]: on } });
  l.work();
  // The fast-forward updates the checkout too.
  l.git.on.pushed = () => writeFileSync(join(l.repo, factoryFile), on);
  await l.merge();
  l.landed(l.git.at("churn/a"));
  assert.deepEqual(l.all("SELECT opted_in_commit FROM full_check_projects"), [{ opted_in_commit: l.git.at("main") }]);
  assert.deepEqual(l.all("SELECT * FROM full_check_landings"), []);
});

test("landing-39 turning the switch off forgets the tip, the count and the open failing period", async (t) => {
  for (const by of ["landing", "due run"]) {
    const l = layered(t, 3);
    l.counted(by === "landing" ? 2 : 3);
    const { tip } = l.project()!;
    const failed = l.git.at("main");
    l.result(failed, "failed");
    assert.deepEqual(l.periods(), [[tip, failed, true]]);

    l.declare(switched(false));
    if (by === "landing") {
      l.work();
      await l.merge();
      l.landed(l.git.at("churn/a"));
    } else await scheduleDue(l.db, l.paths, l.repo);
    assert.deepEqual([l.project(), l.landings(), l.begun()], [undefined, [], []], by);
    assert.deepEqual(l.periods(), [[tip, failed, false]]);

    // On again, it begins anew: another tip, no count, and a failure opens a period of its own.
    l.declare(switched(true, 3));
    const again = l.git.at("main");
    l.counted(1);
    assert.equal(l.project()!.tip, again);
    assert.equal(l.unspent().length, 1);
    const newer = l.git.at("main");
    l.result(newer, "failed");
    assert.deepEqual(l.periods(), [[tip, failed, false], [again, newer, true]]);
  }
});

const drafts = ({ db }: Made) => requestRows(db).toReversed();
const orderOf = (row: ReturnType<typeof requestRows>[number]) =>
  row.entries.at(-1)!.order as { lane: string; need: string };

test("landing-40 each failing period gets one external draft in the lane integration, which names the failing range", (t) => {
  const l = layered(t);
  l.counted(1);
  const { tip } = l.project()!;
  const next = () => l.git.commit("main", { "n.txt": `${l.git.commits.size}` });
  const bad = l.git.at("main");
  l.result(bad, "failed");
  l.result(bad, "failed");
  l.result(next(), "failed");
  assert.equal(drafts(l).length, 1);
  const [first] = drafts(l);
  assert.deepEqual([first!.state, first!.origin, orderOf(first!).lane], ["drafted", "external", "integration"]);
  assert.ok(orderOf(first!).need.includes(`The failing range is ${tip}..${bad}.`));

  const good = next();
  l.result(good, "passed");
  assert.equal(drafts(l).length, 1);
  const again = next();
  l.result(again, "failed");
  assert.equal(drafts(l).length, 2);
  assert.ok(orderOf(drafts(l)[1]!).need.includes(`The failing range is ${good}..${again}.`));
});

test("landing-40 a repair draft waits for the owner: neither a grant nor an automatic hand-in starts it", async (t) => {
  const l = layered(t);
  l.counted(1);
  l.result(l.git.at("main"), "failed");
  const signIn = join(l.dir, "sign-in");
  mkdirSync(signIn);
  writeFileSync(join(signIn, "auth.json"), "{}");
  l.configure({
    side: "personal", accounts: { personal: { piSignInDir: signIn } }, factories: [{ path: l.repo }],
    trees: [{ path: l.dir, accounts: ["personal"] }],
  });
  const authority = await authorityOf(l.repo);
  const { grantId } = issueGrant(l.db, authority, "issue", {
    level: "outcome", outcome: "checks pass",
    criteria: [{ id: "o1", text: "Every declared check passes on the default branch again.", check: "command", evidence: "automated" }],
    scope: { paths: ["src/**"], leave: [] }, actions: ["submit", "hand_in"], choices: [],
    limits: { retries: 1, concurrent: 2, ceilingMicros: null }, expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  const [row] = drafts(l);
  const { requestId } = row!;
  const scope = { paths: ["src/**"], leave: [] };
  linkWork(l.db, { subjectId: requestId, repo: authority.repo, kind: "request", grantId, scope });
  const orders = () => l.all("SELECT lane FROM orders WHERE order_id != ?", l.orderId);
  const wake = () => assert.fail("an order was woken");
  await assert.rejects(
    handInDelegated({ db: l.db, paths: l.paths, authority, wake }, { id: randomUUID(), grantId, actor: "assistant" },
      { requestId, revision: requestRevision(row!)! }),
    /a grant chooses none/,
  );
  assert.deepEqual(await handInDraft(l.paths, l.db, requestId, { automatic: true, wake }), []);
  assert.deepEqual([orders(), drafts(l)[0]!.state], [[], "drafted"]);

  await handInDraft(l.paths, l.db, requestId, { by: "owner_hand_in", wake: () => undefined });
  assert.deepEqual(orders(), [{ lane: "integration" }]);
});

/** `factory.yaml` whose lanes `edit` changes. */
function withLanes(edit: (lanes: Record<string, any>) => void, declared = { test: {} } as Record<string, object>) {
  const factory = JSON.parse(factoryYaml({ checks: declared }));
  edit(factory["x-churn"].lanes);
  return { [factoryFile]: JSON.stringify(factory) };
}
const edits = {
  add: ["guides", withLanes((lanes) => (lanes.guides = lanes.docs))],
  change: ["docs", withLanes((lanes) => (lanes.docs.goal = "Change the documents."))],
  remove: ["docs", withLanes((lanes) => delete lanes.docs)],
} as const;
const operations = ["add", "change", "remove"] as const;

test("landing-41 only the owner's merge lands the order of a lane definition, though it changes no protected path", async (t) => {
  for (const operation of operations) {
    const [lane, change] = edits[operation];
    const l = made(t, { checks: { test: {} } }, { change });
    proposed(l, operation, lane);
    l.work(["test"]);
    await l.merge("foreman");
    l.stopped(new RegExp(`changes the definition of lane "${lane}"; only the owner merges it`), l.first);
    assert.deepEqual(l.checks(), []);
    await l.merge("owner");
    l.landed(l.git.at("churn/a"));
  }
});

test("landing-41 the draft that was handed in makes it such an order, and not the change", async (t) => {
  const [, change] = edits.change;
  const l = made(t, { checks: { test: {} } }, { change });
  l.work(["test"]);
  await l.merge("foreman");
  l.landed(l.git.at("churn/a"));
});

test("landing-42 a check that every ordinary merge of this repository runs compares the ADRs with their index", async () => {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const loaded = await loadDefinition({ ...directorySource(root), defaultBranch: undefined });
  assert.ok(loaded.ok);
  const { layeredChecks, checks: { unit } } = loaded.definition;
  assert.equal(layeredChecks?.enabled, true);
  // An ordinary merge leaves out only the level `full`.
  assert.equal(unit!.level, "station");
  assert.match(unit!.run, /test-layers\.mjs run unit$/);
  assert.ok(matchesGlob("packages/cli/test/unit/adr-index.test.ts", unit!.runFiles!.files));
});

test("landing-42 a failure of such a check on the landing commit lands nothing, for the owner too", async (t) => {
  for (const by of ["owner", "foreman"] as const) {
    const l = layered(t, undefined, {}, { checks: { unit: { level: "station" }, slow: { level: "full" } } });
    l.work();
    l.git.failing.add("unit");
    await l.merge(by);
    assert.deepEqual([l.git.at("main"), l.checks()], [l.first, ["unit"]]);
    l.git.failing.clear();
    await l.merge("owner");
    l.landed(l.git.at("churn/a"));
  }
});

test("landing-43 not even the owner lands a lane definition that differs from the edit that was handed in", async (t) => {
  const { add, change, remove } = edits;
  const cases: [typeof operations[number], string, Record<string, string>, RegExp][] = [
    ["add", "guides", { "a.txt": "a" }, /"guides" is to be added, but is not declared/],
    ["add", "docs", change[1], /"docs" is already declared/],
    ["change", "docs", add[1], /"docs" is to be changed, but is as it was/],
    ["change", "docs", remove[1], /"docs" is to be changed, but is not declared/],
    ["remove", "docs", change[1], /"docs" is to be removed, but is still declared/],
    [
      "add", "guides", withLanes((lanes) => (lanes.guides = lanes.docs), { test: {}, more: {} }),
      /a lane edit keeps the factory-wide checks, but this changes more/,
    ],
  ];
  for (const [operation, lane, files, why] of cases) {
    const l = made(t, { checks: { test: {} } }, { change: files });
    proposed(l, operation, lane);
    l.work(["test"]);
    await l.merge("owner");
    l.stopped(why, l.first);
    assert.deepEqual(l.checks(), []);
  }
});
