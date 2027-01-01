// The rules lanes-01 to lanes-13 of docs/rules-catalogue.md: which lane an order is in, what that lane decides, and the
// owner gate of a lane.
import {
  docsLane, draftedFeature, draftedOrder, factoryFile, foremanCalls, laned, laneDefinition, someFiles, textFile,
  verifiedLane, webLane, yaml,
} from "./lanes-01-13-fixtures.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

const { exitCode, forSeeds, piRuns } = await import("./project.ts");
const {
  addInput, approvedOwnerGate, mergeRefusal, orderById, ownerDirections, reopenDelegated,
} = await import("../../src/db.ts");
const { handInDraft } = await import("../../src/curate.ts");
const { groundOrder } = await import("../../src/draft.ts");
const { fullCheck } = await import("../../src/full-check.ts");
const { merge } = await import("../../src/merge.ts");
const { order } = await import("../../src/order.ts");
const { hasOwnerGate, ownerGate, readEvidence } = await import("../../src/owner-gate.ts");
const { loadFactory, start } = await import("../../src/start.ts");

type Laned = ReturnType<typeof laned>;

/** Every order but `t/a`, with its lane and whether it returns a patch of the home. */
const made = ({ all }: Laned) =>
  all(`SELECT lane, EXISTS (SELECT 1 FROM home_patches WHERE home_patches.order_id = orders.order_id) AS patch
       FROM orders WHERE order_id != 't/a' ORDER BY rowid`).map(({ lane, patch }) => [lane, Boolean(patch)]);
const handIn = (l: Laned, requestId: string, lane?: string) =>
  handInDraft(l.paths, l.db, requestId, { lane, by: "owner_hand_in", wake: () => undefined });
/** `churn order`. */
const ordered = (l: Laned, options: { lane?: string; homePatch?: boolean } = {}) =>
  order({ title: "New", goalFile: textFile(l.dir, "Do it."), repo: l.repo, slug: "new", direct: true, ...options });
/** `churn start`. The branch of a new order is there, because the stand-in for `wt` makes none. */
const started = (l: Laned, slug: string, role: string, lane?: string) => {
  if (!l.git.find(`churn/${slug}`)) l.git.refs.set(`churn/${slug}`, l.first);
  return start({ order: slug, role, brief: textFile(l.dir, "Do it."), repo: l.repo, lane });
};

test("lanes-01 in a factory with lanes, new work of each kind names a declared lane, and is made in it", async (t) => {
  const refusals: [lane: string | undefined, why: RegExp][] = [
    [undefined, /a lane is required; this factory's lanes are:/], ["gone", /there is no lane "gone"/],
  ];
  const l = laned(t);
  const request = draftedOrder(l.db, l.repo);
  const before = l.rows();
  for (const [lane, why] of refusals) {
    await assert.rejects(ordered(l, { lane }), why);
    await assert.rejects(started(l, "new", "planner", lane), why);
    await assert.rejects(handIn(l, request, lane), why);
  }
  assert.deepEqual(l.rows(), before);

  await handIn(l, request, "docs");
  await ordered(l, { lane: "ui" });
  await started(l, "started", "planner", "docs");
  assert.deepEqual(made(l), [["docs", false], ["ui", false], ["docs", false]]);
});

test("lanes-01 in a factory without lanes, no lane may be named, and new work has none", async (t) => {
  const l = laned(t, { lanes: null }, { lane: null });
  const request = draftedOrder(l.db, l.repo);
  const before = l.rows();
  const why = /lane "docs" was asked for, but this factory declares no lanes/;
  await assert.rejects(ordered(l, { lane: "docs" }), why);
  await assert.rejects(started(l, "new", "planner", "docs"), why);
  await assert.rejects(handIn(l, request, "docs"), why);
  assert.deepEqual(l.rows(), before);

  await handIn(l, request);
  await ordered(l);
  await started(l, "started", "planner");
  assert.deepEqual(made(l), [[null, false], [null, false], [null, false]]);
});

test("lanes-01 a draft names a declared lane and why, or in a factory without lanes neither", (t) => {
  const { repo } = laned(t);
  const problems = (fields: object, lanes?: Record<string, string>) =>
    groundOrder({
      title: "Say more", kind: "docs", need: "n", evidence: [], outcome: [], acceptance: [],
      scope: { change: [], add: [], leave: [] }, decisions: { follows: [], needs_adr: null }, assumptions: [], decided: [],
      ...fields,
    }, repo, { mustAsk: [], publicNames: [], answers: "", exists: () => false, lanes });
  const lanes = { docs: "Change the documents.", web: "Change the site." };
  const [unknown, noReason] = ["lane must be one of: docs, web.", "lane_reason must say why the work belongs to its lane."];
  assert.deepEqual(problems({ lane: "docs", lane_reason: "It is text." }, lanes), []);
  assert.deepEqual(problems({}, lanes), [unknown, noReason]);
  assert.deepEqual(problems({ lane: "gone", lane_reason: "It is text." }, lanes), [unknown]);
  assert.deepEqual(problems({ lane: "docs", lane_reason: " " }, lanes), [noReason]);
  assert.deepEqual(problems({}), []);
  for (const fields of [{ lane: "docs" }, { lane_reason: "It is text." }]) {
    assert.deepEqual(problems(fields), ["This factory declares no lanes; leave out lane and lane_reason."]);
  }
});

test("lanes-01 an order for a patch of the project home is in no lane", async (t) => {
  const l = laned(t, {}, { home: true });
  await ordered(l, { homePatch: true });
  assert.deepEqual(made(l), [[null, true]]);
});

test("lanes-01 the order of a lane definition is in no lane, and takes none", async (t) => {
  for (const home of [false, true]) {
    const l = laned(t, {}, { home });
    const request = draftedOrder(l.db, l.repo, laneDefinition);
    const before = l.rows();
    await assert.rejects(handIn(l, request, "docs"), /a lane definition runs on the top-level blueprint/);
    assert.deepEqual(l.rows(), before);
    await handIn(l, request);
    assert.deepEqual(made(l), [[null, home]]);
  }
});

test("lanes-02 a start that names another lane than the order's is refused and changes nothing", async (t) => {
  for (const [lane, other, stored] of [["docs", "ui", 'lane "docs"'], [null, "docs", "no lane"]] as const) {
    const l = laned(t, {}, { lane });
    const before = l.rows();
    await assert.rejects(started(l, "a", "planner", other), new RegExp(`is in ${stored}, not in lane "${other}"`));
    assert.deepEqual(l.rows(), before);
  }
});

test("lanes-02 a start that names the order's lane, or none, works in the lane that the order was made with", async (t) => {
  for (const named of ["docs", undefined]) {
    const l = laned(t);
    // Its role is one of `docs`, and not of `ui`.
    await started(l, "a", "spiker", named);
    assert.equal(l.attempts(l.orderId), 1);
    assert.equal(orderById(l.db, l.orderId).lane, "docs");
    assert.deepEqual(l.all("SELECT checks FROM tasks"), [{ checks: JSON.stringify(["links", "extra"]) }]);
  }
});

test("lanes-03 the owner's lane decides, else the one that the draft proposes, and every order of the draft gets it", async (t) => {
  const cases: [proposed: string | undefined, named: string | undefined, lane: string][] = [
    ["docs", "ui", "ui"], ["docs", undefined, "docs"], [undefined, "ui", "ui"], ["gone", "docs", "docs"],
  ];
  for (const [proposed, named, lane] of cases) {
    const l = laned(t);
    const fields = { lane: proposed, lane_reason: "So." };
    for (const request of [draftedOrder(l.db, l.repo, fields), draftedFeature(l.db, l.repo, ["feat", "docs"], fields)]) {
      await handIn(l, request, named);
      assert.deepEqual(l.all("SELECT lane FROM requests WHERE request_id = ?", request), [{ lane }]);
    }
    assert.deepEqual(made(l), [[lane, false], [lane, false], [lane, false]]);
  }
});

test("lanes-03 the order that lands a feature is in the lane of its slices", async (t) => {
  const l = laned(t, { lanes: { whole: verifiedLane() } });
  await handIn(l, draftedFeature(l.db, l.repo, ["spike", "feat"], { lane: "docs", lane_reason: "So." }), "whole");
  assert.equal(l.all("SELECT 1 FROM features WHERE landing_order_id IS NOT NULL").length, 1);
  assert.deepEqual(made(l), [["whole", false], ["whole", false], ["whole", false]]);
});

test("lanes-03 a repair draft of failing full checks keeps the lane integration, and another lane is refused", async (t) => {
  for (const named of [undefined, "integration"]) {
    const l = laned(t, {
      layered: true, checks: { unit: { level: "station" }, slow: { level: "full" } },
      lanes: { docs: docsLane({ checks: { links: { level: "station" } } }) },
    });
    l.git.failing.add("slow");
    const cwd = t.mock.method(process, "cwd", () => l.repo);
    await exitCode(() => fullCheck("main")).finally(() => cwd.mock.restore());
    const request = l.all("SELECT request_id FROM full_check_periods")[0]!.request_id as string;

    const before = l.rows();
    await assert.rejects(handIn(l, request, "docs"), /its draft keeps its lane "integration"/);
    assert.deepEqual(l.rows(), before);
    await handIn(l, request, named);
    assert.deepEqual(made(l), [["integration", false]]);
  }
});

test("lanes-04 a lane has its own blueprint, and the factory's checks before its own", async (t) => {
  const { repo } = laned(t, { checks: { unit: {}, types: {} }, lanes: { web: webLane() } });
  const seen = async (lane: string | null) => {
    const { definition: { start, stages, checks } } = await loadFactory(repo, undefined, { lane });
    return [start, Object.keys(stages), Object.keys(checks)];
  };
  assert.deepEqual(await seen("docs"), ["plan", ["plan", "write", "polish", "review"], ["unit", "types", "links", "extra"]]);
  assert.deepEqual(await seen("web"), ["fix", ["fix"], ["unit", "types", "smoke", "spell"]]);
  assert.deepEqual(await seen(null), ["plan", ["plan", "work"], ["unit", "types"]]);
});

test("lanes-04 a definition whose lane has a check with the name of a shared one is refused", async (t) => {
  const l = laned(t, { checks: { unit: {} } });
  l.declare({ checks: { unit: {} }, lanes: { docs: docsLane({ checks: { links: {}, unit: { run: "other" } } }) } });
  await assert.rejects(loadFactory(l.repo),
    /\/x-churn\/lanes\/docs\/checks\/unit: check "unit" is already declared for the whole factory/);
});

test("lanes-05 a foreman is told of its lane's stages, roles and checks, and of no other's", async (t) => {
  const factory = { checks: { unit: {} }, lanes: { web: webLane() } };
  const views = {
    docs: {
      start: "plan",
      stages: {
        plan: { role: "planner", checks: [] }, write: { role: "spiker", checks: ["links"] },
        polish: { role: "spiker", checks: ["extra"] }, review: { role: "reviewer", checks: [] },
      },
      roles: { planner: [], spiker: ["links", "extra"], reviewer: [] },
      landing: "unit, links, extra",
      foreign: /smoke|spell|builder|Fix the site|Change the site/,
    },
    web: {
      start: "fix",
      stages: { fix: { role: "builder", checks: [] } },
      roles: { builder: [] },
      landing: "unit, smoke, spell",
      foreign: /links|extra|spiker|polish|Change the documents/,
    },
  };
  for (const [lane, view] of Object.entries(views)) {
    const l = laned(t, factory, { lane });
    await l.wake();
    assert.equal(l.asked.length, 1);
    const { context, prompt } = l.asked[0]!;
    assert.deepEqual([context.lane, context.start, context.stages], [lane, view.start, view.stages]);
    const roles = Object.fromEntries(Object.entries(context.roles).map(([name, { checks }]) => [name, checks]));
    assert.deepEqual(roles, view.roles);
    assert.ok(prompt.includes(`Lane: ${lane}\n`), prompt);
    assert.ok(prompt.includes(`Landing needs these checks: ${view.landing}\n`), prompt);
    assert.doesNotMatch(prompt, view.foreign);
  }
});

test("lanes-05 the worker of a task that the foreman adds gets the instructions and checks of its own stage", async (t) => {
  const stages = { write: ["Write the documents.", "links"], polish: ["Polish the documents.", "extra"] } as const;
  for (const [stage, [prompt, check]] of Object.entries(stages)) {
    const l = laned(t);
    l.work([], "planner");
    const answers = foremanCalls(
      ["add_task", { role: "spiker", brief: "Go on." }], ["add_task", { role: "builder", brief: "Go on." }],
      ["add_task", { role: "spiker", brief: "Go on.", stage }], ["start_attempt", { task: 2 }],
    );
    await l.wake();
    assert.match(answers[0]!, /refused: name the stage of this spiker task; its stages are: write, polish/);
    assert.match(answers[1]!, /refused: "builder" is not a role that may have a task in lane "docs"/);
    assert.match(answers[3]!, /starts when you stop/);
    assert.deepEqual(l.all("SELECT stage, checks FROM tasks WHERE n = 2"), [{ stage, checks: JSON.stringify([check]) }]);
    const brief = l.brief();
    assert.ok(brief.includes(`Stage: ${stage}\n\n${prompt}`), brief);
    for (const [other, [text]] of Object.entries(stages)) if (other !== stage) assert.ok(!brief.includes(text), brief);
  }
});

// D-09: without a project home the work follows the checkout as it is now. No test says so, because it breaks the rule.
test("lanes-06 with a project home, an order's foreman and worker follow the definition that it is pinned to", async (t) => {
  const l = laned(t, { lanes: { docs: docsLane({ plan: "Plan the old way." }) } }, { home: true });
  l.approveHome({ lanes: { docs: docsLane({ plan: "Plan the new way.", checks: { fresh: {}, extra: {} } }) } });
  foremanCalls(["add_task", { role: "planner", brief: "Begin." }], ["start_attempt", { task: 1 }]);
  await l.wake();
  assert.deepEqual(l.asked[0]!.context.stages!.write, { role: "spiker", checks: ["links"] });
  assert.match(l.asked[0]!.prompt, /Landing needs these checks: links, extra\n/);
  const brief = l.brief();
  assert.ok(brief.includes("Stage: plan\n\nPlan the old way."), brief);
  assert.ok(!brief.includes("new way"), brief);
});

test("lanes-06 an order lands by its lane as the current definition declares it, with a project home and without", async (t) => {
  const now = { checks: { unit: {} }, lanes: { docs: docsLane({ checks: { fresh: {}, extra: { run: "extra-now" } } }) } };
  for (const home of [true, false]) {
    const l = laned(t, { checks: { unit: {} } }, { home });
    l.reviewed();
    if (home) l.approveHome(now);
    else {
      l.declare(now);
      l.git.commit("main", { [factoryFile]: yaml(now) });
    }
    await l.merge();
    l.landed(l.git.at("churn/a"));
    assert.deepEqual(l.checks(), ["unit", "fresh", "extra-now"]);
  }
});

test("lanes-07 an order whose lane was removed is blocked by both merges, runs no check, and lands once the lane is back", async (t) => {
  const factory = { checks: { unit: {} } };
  const without = { ...factory, lanes: { docs: undefined } };
  for (const home of [true, false]) {
    const l = laned(t, factory, { home });
    const set = (now: typeof factory) => void (home ? l.approveHome(now) : l.declare(now));
    l.reviewed();
    const gone = /^merge: this factory no longer has the lane "docs"; its lanes are: integration, ui/;
    // It was asked for before the lane went.
    assert.equal(l.ask("foreman"), undefined);
    set(without);
    await l.run("foreman");
    l.stopped(gone, l.first);
    await assert.rejects(merge(l.orderId), /no longer has the lane "docs"/);
    l.stopped(gone, l.first);
    assert.deepEqual(l.checks(), []);

    set(factory);
    await l.merge("owner");
    l.landed(l.git.at("churn/a"));
    assert.deepEqual(l.checks(), ["unit", "links", "extra"]);
  }
});

test("lanes-07 a lane that the target's commit has not, whatever the checkout says, blocks the merge too", async (t) => {
  const l = laned(t, { checks: { unit: {} } });
  l.reviewed();
  const tip = l.git.commit("main", { [factoryFile]: yaml({ checks: { unit: {} }, lanes: { docs: undefined } }) });
  await l.merge();
  l.stopped(/no longer has the lane "docs"/, tip);
  assert.deepEqual(l.checks(), []);
});

test("lanes-08 an order in a named lane passes every shared check and the lane's own, and no sibling's", async (t) => {
  const l = laned(t, { checks: { unit: {}, types: {} }, lanes: { web: webLane() } });
  // Its tasks name only one of them.
  l.reviewed(["unit"]);
  const every = ["unit", "types", "links", "extra"];
  l.git.failing.add("extra");
  await l.merge();
  assert.deepEqual([l.checks(), l.git.at("main")], [every, l.first]);
  assert.deepEqual(l.failures().map(({ checks }) => checks.map(({ name }: { name: string }) => name)), [["extra"]]);

  l.git.failing.clear();
  l.git.commit("main", { "b.txt": "b" });
  await l.merge("owner");
  l.landed(l.git.at("churn/a"));
  assert.deepEqual(l.checks(), every);
});

test("lanes-08 of a sibling lane only the check that the order changes, adds or removes runs, at the owner's merge", async (t) => {
  const cases: [web: ReturnType<typeof webLane> | undefined, changed: string, ran: string[]][] = [
    [webLane({ smoke: { run: "smoke-now" }, spell: {} }), "web:smoke", ["smoke-now"]],
    [webLane({ smoke: {}, spell: {}, added: {} }), "web:added", ["added"]],
    // As the target declares it.
    [webLane({ smoke: {} }), "web:spell", ["spell"]],
    [undefined, "web:smoke, web:spell", ["smoke", "spell"]],
  ];
  const checks = { unit: {} };
  for (const [web, changed, ran] of cases) {
    const change = { [factoryFile]: yaml({ checks, lanes: { web } }) };
    const l = laned(t, { checks, lanes: { web: webLane() } }, { change });
    l.reviewed();
    await l.merge("foreman");
    l.stopped(new RegExp(`changes the declared checks ${changed}; only the owner merges it`), l.first);
    assert.deepEqual(l.checks(), []);
    await l.merge("owner");
    l.landed(l.git.at("churn/a"));
    assert.deepEqual(l.checks(), ["unit", "links", "extra", ...ran], changed);
  }
});

const layered = {
  layered: true,
  checks: { unit: { level: "station" }, slow: { level: "full", ...someFiles("slow") }, whole: { level: "full" } },
  lanes: {
    docs: docsLane({ checks: { links: { level: "merge" }, deep: { level: "full", ...someFiles("deep") } } }),
    web: webLane({ smoke: { level: "station" } }),
  },
} as const;
const file = "cases/new.txt";

test("lanes-08 layered checks leave out level full, but for the files of runFiles that the landing changes", async (t) => {
  const cases = [
    [{ "a.txt": "a" }, ["unit", "links"]],
    [{ [file]: "n" }, ["unit", "links", `slow-files ${file}`, `deep-files ${file}`]],
  ] as const;
  for (const [change, ran] of cases) {
    const l = laned(t, layered, { change });
    // A task that names one does not bring it back.
    l.reviewed(["whole"]);
    await l.merge();
    l.landed(l.git.at("churn/a"));
    assert.deepEqual(l.checks(), ran);
  }
});

test("lanes-08 with layered checks, a landing that changes a check runs those of level full too", async (t) => {
  const lanes = { ...layered.lanes, web: webLane({ smoke: { level: "station", run: "smoke-now" } }) };
  const l = laned(t, layered, { change: { [factoryFile]: yaml({ ...layered, lanes }) } });
  l.reviewed();
  await l.merge("owner");
  l.landed(l.git.at("churn/a"));
  assert.deepEqual(l.checks(), ["unit", "slow", "whole", "links", "deep", "smoke-now"]);
});

test("lanes-09 a second merge of a commit reuses the passes of shared checks, and runs each of the lane's own again", async (t) => {
  const l = laned(t, { ...layered, checks: { ...layered.checks, types: { level: "station" } } }, { change: { [file]: "n" } });
  l.reviewed();
  l.git.failing.add("types");
  await l.merge();
  const files = [`slow-files ${file}`, `deep-files ${file}`];
  assert.deepEqual([l.checks(), l.git.at("main")], [["unit", "types", "links", ...files], l.first]);
  const commit = l.git.at("churn/a");

  l.git.failing.clear();
  await l.merge();
  l.landed(commit);
  // Its own checks had passed on this very commit.
  assert.deepEqual(l.git.ran, ["types", "links", `deep-files ${file}`].map((check) => ({ check, commit })));
});

test("lanes-09 at the station too, a shared pass on the same files is reused, and one of the lane's own is not", async (t) => {
  const l = laned(t, { checks: { unit: {} } });
  const station = await l.station("spiker", ["unit", "links"]);
  for (const name of ["unit", "links", "unit", "links"]) await station.check(name);
  assert.deepEqual(l.checks(), ["unit", "links", "links"]);
});

/** Runs with evidence and a plan in the environment of this process, which no check may be told of. */
async function misled(run: () => Promise<unknown>) {
  Object.assign(process.env, { CHURN_EVIDENCE: "/inherited/evidence", CHURN_PLAN: "/inherited/plan" });
  try {
    await run();
  } finally {
    for (const name of ["CHURN_EVIDENCE", "CHURN_PLAN"]) delete process.env[name];
  }
}
const mockups = { "mockups/home.png": "mock of home", "mockups/menu.png": "mock of menu" };
const unset = [undefined, undefined];

test("lanes-10 at a landing only the lane's own checks see the order's evidence directory and plan", async (t) => {
  for (const planned of [true, false]) {
    const l = laned(t, { checks: { unit: {} } }, { change: mockups });
    let plan: string | undefined;
    if (planned) {
      l.work([], "planner");
      plan = join(l.newestRun(), "attempt-result.json");
      l.shoot("home", "menu");
    }
    l.reviewed();
    await misled(() => l.merge());
    // Also without a screenshot, which no lane has to have.
    l.landed(l.git.at("churn/a"));
    assert.deepEqual(l.told(), [["unit", ...unset], ["links", l.evidence, plan], ["extra", l.evidence, plan]]);
    const items = ["home", "menu"].map((name) => ({
      name, file: join(l.evidence, `${name}.png`), reference: join(l.git.worktree, `mockups/${name}.png`),
    }));
    assert.deepEqual(readEvidence(l.told()[1]![1]!, l.git.worktree).items, planned ? items : []);
  }
});

test("lanes-10 a sibling lane's changed check sees neither, beside the lane's own that do", async (t) => {
  const checks = { unit: {} };
  const change = { ...mockups, [factoryFile]: yaml({ checks, lanes: { web: webLane({ smoke: { run: "smoke-now" } }) } }) };
  const l = laned(t, { checks, lanes: { web: webLane({ smoke: {} }) } }, { change });
  l.shoot("home");
  l.reviewed();
  await misled(() => l.merge("owner"));
  l.landed(l.git.at("churn/a"));
  const own = [l.evidence, undefined];
  assert.deepEqual(l.told(), [["unit", ...unset], ["links", ...own], ["extra", ...own], ["smoke-now", ...unset]]);
});

test("lanes-10 at the station only the lane's own checks see them", async (t) => {
  const l = laned(t, { checks: { unit: {} } }, { change: mockups });
  l.order("second", { lane: "docs" });
  l.git.refs.set("churn/second", l.git.at("churn/a"));
  for (const planned of [true, false]) {
    const slug = planned ? "a" : "second";
    let plan: string | undefined;
    if (planned) {
      l.work([], "planner");
      plan = join(l.newestRun(), "attempt-result.json");
    }
    const evidence = join(l.paths.order(slug), "evidence");
    const station = await l.station("spiker", ["unit", "links"], slug);
    await misled(async () => {
      for (const name of ["unit", "links"]) await station.check(name);
    });
    assert.deepEqual(l.told().slice(-2), [["unit", ...unset], ["links", evidence, plan]]);
  }
});

test("lanes-10 no check of an order in no lane sees them", async (t) => {
  const atStation = laned(t, { checks: { unit: {} } }, { lane: null, change: mockups });
  atStation.work([], "planner");
  atStation.shoot("home");
  const station = await atStation.station("spiker", ["unit"]);
  await misled(() => station.check("unit"));
  assert.deepEqual(atStation.told(), [["unit", ...unset]]);

  const l = laned(t, { checks: { unit: {} } }, { lane: null, change: mockups });
  l.work([], "planner");
  l.shoot("home");
  l.work(["unit"]);
  await misled(() => l.merge());
  l.landed(l.git.at("churn/a"));
  assert.deepEqual(l.told(), [["unit", ...unset]]);
});

test("lanes-11 an owner gate is that of a review stage in a named lane, with a gate that opens on approve", async (t) => {
  const { repo } = laned(t);
  const { definition: ui } = await loadFactory(repo, undefined, { lane: "ui" });
  const { definition: docs } = await loadFactory(repo, undefined, { lane: "docs" });
  assert.equal(hasOwnerGate({ lane: "ui" }, ui), true);
  assert.equal(hasOwnerGate({ lane: "docs" }, docs), false);
  // The same stages, as those of the top-level blueprint.
  assert.equal(hasOwnerGate({ lane: null }, ui), false);

  const otherwise = structuredClone(ui);
  otherwise.stages.review!.gate!.openOn = ["changes_requested"];
  assert.equal(hasOwnerGate({ lane: "ui" }, otherwise), false);
  const elsewhere = structuredClone(ui);
  elsewhere.stages.work!.gate = elsewhere.stages.review!.gate;
  delete elsewhere.stages.review!.gate;
  assert.equal(hasOwnerGate({ lane: "ui" }, elsewhere), false);
});

test("lanes-11 an answer is affirmative exactly if its edge leads to the merge stage", async (t) => {
  const { repo } = laned(t);
  const { definition } = await loadFactory(repo, undefined, { lane: "ui" });
  const answers = (view: typeof definition) => ownerGate(view)!.answers.map(({ answer, to, affirmative }) => [answer, to, affirmative]);
  assert.deepEqual(answers(definition), [["ship", "land", true], ["redo", "work", false]]);
  // Neither the word nor the name of the stage decides it.
  const swapped = structuredClone(definition);
  for (const edge of swapped.stages.review!.to) {
    edge.outcomes = edge.outcomes.map((word) => ({ ship: "redo", redo: "ship" })[word] ?? word);
  }
  assert.deepEqual(answers(swapped), [["ship", "work", false], ["redo", "land", true]]);
  const working = structuredClone(definition);
  working.stages.land!.action = "work";
  assert.deepEqual(answers(working), [["ship", "land", false], ["redo", "work", false]]);
});

/** An order in the lane `ui` whose review has ended, and whose wake has not run yet. */
function judged(t: TestContext, outcome = "approve", lane = "ui") {
  const l = laned(t, {}, { lane, change: mockups });
  l.shoot("home", "menu");
  l.work([], lane === "docs" ? "spiker" : "builder");
  l.settleAll(l.orderId);
  l.review(outcome);
  return l;
}

test("lanes-12 a review that opens the owner gate blocks the order with each pair and the exact replies, and asks no model", async (t) => {
  const l = judged(t);
  assert.deepEqual(await l.wake(), []);
  assert.deepEqual([piRuns.length, l.all("SELECT * FROM decisions"), l.unsettled(l.orderId)], [0, [], []]);
  const { state, reason } = orderById(l.db, l.orderId);
  assert.equal(state, "blocked");
  const code = l.code();
  assert.match(code!, /^[0-9a-f]{12}$/);
  assert.equal(reason, [
    "Look.",
    ...["home", "menu"].map((name) =>
      `${name}\n  screenshot: ${join(l.evidence, `${name}.png`)}\n  mockup: ${join(l.git.worktree, `mockups/${name}.png`)}`),
    [
      "Reply with exactly one of these as the first line:", `  ship ${code}`,
      `  redo ${code}   (then your directions on the lines below)`, "Send it with: churn say t/a --text-file <file>",
    ].join("\n"),
  ].join("\n\n"));
  assert.equal(l.git.at("main"), l.first);
});

test("lanes-12 a review that opens no owner gate goes to the foreman", async (t) => {
  for (const [outcome, lane] of [["changes_requested", "ui"], ["approve", "docs"]] as const) {
    const l = judged(t, outcome, lane);
    await l.wake();
    assert.equal(piRuns.length, 1, `${outcome} in ${lane}`);
    assert.equal(l.code(), undefined);
  }
});

/** An order that waits at its owner gate for the second time, after a revision, with the code of each gate. */
async function waiting(t: TestContext) {
  const l = judged(t);
  await l.wake();
  const old = l.code()!;
  addInput(l.db, l.orderId, `redo ${old}\nSmaller.`);
  l.work([], "builder");
  l.settleAll(l.orderId);
  l.review();
  await l.wake();
  const code = l.code()!;
  assert.notEqual(code, old);
  return { ...l, old, current: code, refusal: () => mergeRefusal(l.db, l.orderId, "owner", true, { gate: true }) };
}

test("lanes-13 the affirmative answer with the current code as the first line passes the gate", async (t) => {
  for (const more of ["", "\n", "\nThank you.", "\r\nThank you."]) {
    const l = await waiting(t);
    assert.match(l.refusal()!, /owner gate/);
    addInput(l.db, l.orderId, `ship ${l.current}${more}`);
    assert.ok(approvedOwnerGate(l.db, l.orderId));
    assert.deepEqual([orderById(l.db, l.orderId).state, l.code(), l.refusal()], ["open", undefined, undefined]);
  }
});

test("lanes-13 a revision answers the gate with its directions, and permits no merge", async (t) => {
  for (const newline of ["\n", "\r\n"]) {
    const l = await waiting(t);
    addInput(l.db, l.orderId, `redo ${l.current}${newline}Move the button.${newline}`);
    assert.deepEqual([orderById(l.db, l.orderId).state, l.code()], ["open", undefined]);
    assert.equal(ownerDirections(l.db, l.orderId), "Move the button.");
    assert.equal(approvedOwnerGate(l.db, l.orderId), undefined);
    assert.match(l.refusal()!, /owner gate/);
  }
});

test("lanes-13 any other reply is refused, tells the exact ones, and changes nothing", async (t) => {
  const l = await waiting(t);
  const { current, old } = l;
  const before = l.rows();
  const refused = (text: string) => {
    assert.throws(() => addInput(l.db, l.orderId, text), (error: Error) =>
      ["nothing was recorded", `  ship ${current}\n`, `  redo ${current} `].every((part) => error.message.includes(part)),
    JSON.stringify(text));
    assert.deepEqual(l.rows(), before, JSON.stringify(text));
  };
  for (const text of ["", "Looks good to me.", "Try again.", `redo ${current}`, `redo ${current}\n \n`, `ship ${old}`]) {
    refused(text);
  }

  const refusals = new Set<string>();
  forSeeds(200, (random) => {
    const one = (values: string[]) => values[random(values.length)]!;
    const [lead, answer, gap] = [one(["", "", "", " ", "OK\n"]), one(["ship", "redo", "Ship", "land"]), one([" ", " ", "  ", "\t", ": "])];
    const [code, more] = [one([current, current, old, `${current}0`, current.slice(1)]), one(["", ".", " ", "\n \n", "\nSmaller."])];
    const exact = lead === "" && gap === " " && code === current &&
      ((answer === "ship" && (more === "" || more.startsWith("\n"))) || (answer === "redo" && more === "\nSmaller."));
    if (exact) return;
    const text = `${lead}${answer}${gap}${code}${more}`;
    refused(text);
    refusals.add(text);
  });
  assert.ok(refusals.size > 100, `${refusals.size} replies`);
});

test("lanes-13 no grant answers the gate, whatever it says, and it changes nothing", async (t) => {
  const l = await waiting(t);
  const before = l.rows();
  for (const text of ["Try again.", `ship ${l.current}`, `redo ${l.current}\nSmaller.`]) {
    assert.throws(() => reopenDelegated(l.db, l.orderId, text, "grant"), /waits at its owner gate, which only your reply answers/);
  }
  assert.deepEqual(l.rows(), before);
});

test("lanes-13 once a gate is answered, no code of the order is taken again", async (t) => {
  const l = await waiting(t);
  addInput(l.db, l.orderId, `ship ${l.current}`);
  const before = l.rows();
  for (const code of [l.current, l.old]) {
    assert.throws(() => addInput(l.db, l.orderId, `ship ${code}`), /is no longer current, and nothing was recorded/);
  }
  assert.deepEqual(l.rows(), before);
});
