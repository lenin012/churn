// The owner hands in the lane of new work (ADR 0081). The curator tests' repository, with two lanes.
import {
  answered, asking, blocked, clean, ended, handedIn, handIn, listed, model, newestOrder, orderCount, proposing, rows,
  settled, sliced, submit, wakes,
} from "../curate-env.ts";
import { churn, configure, git, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until, worker } from "../env.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { handInDraft } from "../../src/curate.ts";
import type { CuratorResult } from "../../src/curator.ts";
import { createRequest, finishRequest, openDb, ordersInLane } from "../../src/db.ts";
import type { FeatureDraft, LaneDefinitionDraft, OrderDraft } from "../../src/draft.ts";
import { withPreview } from "../../src/lane-authoring.ts";
import { order } from "../../src/order.ts";
import { waking } from "../wait-state.ts";
import { pathsOfRequest } from "../../src/state.ts";

/** `docs` has one stage; `hotfix` is reviewed and verified, so a feature is one work order there. */
const lanes = `  lanes:
    docs:
      goal: Change the documents.
      blueprint:
        worker: foreman
        start: { to: docs-work }
        stages:
          docs-work: { worker: implementer, prompt: Do it., to: end }
    hotfix:
      goal: Fix an urgent bug.
      blueprint:
        worker: foreman
        start: { to: fix-work }
        stages:
          fix-work: { worker: implementer, prompt: Do it., to: fix-review }
          fix-review:
            worker: reviewer
            prompt: Review.
            to:
              - stage: fix-work
                when: Changes.
                x-churn: { outcomes: [changes_requested] }
              - stage: fix-finish
                when: Approved.
                x-churn: { outcomes: [approve] }
          fix-finish: { worker: tester-fixer, prompt: Verify., to: end }
`;

const factoryFile = join(repo, ".factory/factory.yaml");
const laneFree = readFileSync(factoryFile, "utf8");
const withLanes = laneFree.replace("\nblueprint:\n", () => `\n${lanes}blueprint:\n`);
for (const [name, text] of Object.entries({
  ".factory/factory.yaml": withLanes,
  ".factory/workers/reviewer/worker.md": worker("review"),
  ".factory/workers/tester-fixer/worker.md": worker("verify"),
})) {
  mkdirSync(dirname(join(repo, name)), { recursive: true });
  writeFileSync(join(repo, name), text);
}
git(repo, "add", ".factory");
git(repo, "commit", "-q", "-m", "lanes");

const proposed = { lane: "docs", lane_reason: "It is a document." };
const database = join(PROJECT_STATE_DIR, "churn.sqlite");

/** A drafted request, without a curator run. */
function drafted(result: CuratorResult): string {
  const db = openDb(database);
  const id = createRequest(db, { repo, text: "a lane" });
  finishRequest(db, id, result);
  db.close();
  return id;
}

/** Hands in within this process, waking nothing. */
async function handInTo(id: string, lane?: string) {
  const paths = pathsOfRequest(id);
  const db = openDb(paths.db);
  try {
    return await handInDraft(paths, db, id, { lane, wake: () => {} });
  } finally {
    db.close();
  }
}

const laneOfRequest = (id: string) => rows("SELECT lane FROM requests WHERE request_id = ?", id)[0].lane;
const lanesOf = (orders: { orderId: string }[]) =>
  orders.map(({ orderId }) => rows("SELECT lane FROM orders WHERE order_id = ?", orderId)[0].lane);
const feature = (slices: FeatureDraft["slices"] = sliced.slices): CuratorResult =>
  ({ kind: "feature", feature: { ...sliced, ...proposed, slices } });

test("a clean owner draft waits, and accepting it uses the proposed lane", async () => {
  const before = orderCount();
  const id = submit(proposing({ ...clean, ...proposed }));
  assert.equal((await settled(id)).state, "drafted");
  assert.equal(orderCount(), before);

  const [made] = handIn(id);
  assert.equal(laneOfRequest(id), "docs");
  assert.equal(rows("SELECT lane FROM orders WHERE order_id = ?", made!.order)[0].lane, "docs");
  await blocked(made!.slug);
});

test("the owner's lane decides the route, and is on the request and every order", async () => {
  const one = drafted(feature());
  const made = await handInTo(one, "hotfix");
  assert.equal(made.length, 1);
  assert.deepEqual([laneOfRequest(one), ...lanesOf(made)], ["hotfix", "hotfix"]);

  // With a spike, the slices stay orders of their own, and a landing order follows them.
  const spiked = drafted(feature([{ ...sliced.slices[0]!, kind: "spike" }, sliced.slices[1]!]));
  const orders = await handInTo(spiked, "hotfix");
  assert.deepEqual(lanesOf(orders), ["hotfix", "hotfix", "hotfix"]);

  // `docs` verifies nothing, so there a feature is its slices.
  assert.deepEqual(lanesOf(await handInTo(drafted(feature()))), ["docs", "docs"]);
});

test("an unknown lane, a missing one or a stale revision makes no order", () => {
  const id = drafted({ kind: "order", order: clean });
  const before = orderCount();
  for (const [args, message] of [
    [[], /a lane is required; this factory's lanes are:\n {2}docs: /],
    [["--lane", "nope"], /there is no lane "nope"/],
    [["--lane", "docs", "--if-current", "stale"], /has changed since it was read/],
  ] as const) {
    const result = churn(["curate", "hand-in", id, ...args]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  }
  assert.equal(orderCount(), before);
  assert.equal(listed(id).state, "drafted");
});

test("a repeated key with another lane prints the first result and changes nothing", async () => {
  const id = drafted({ kind: "order", order: { ...clean, ...proposed } });
  const run = (lane: string) => churn(["curate", "hand-in", id, "--key", "lane-repeat", "--lane", lane]);
  const first = run("docs");
  assert.equal(first.status, 0, first.stderr);
  const [made] = JSON.parse(first.stdout).orders;
  await blocked(made.slug);
  const woken = await wakes(made);
  const orders = rows("SELECT order_id, lane FROM orders");

  const again = run("hotfix");
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, first.stdout);
  assert.deepEqual(rows("SELECT order_id, lane FROM orders"), orders);
  assert.equal(laneOfRequest(id), "docs");
  assert.deepEqual(await wakes(made), woken);
});

test("order and a new start need a declared lane, and list the choices", () => {
  const file = join(root, "goal.md");
  writeFileSync(file, "A goal.\n");
  const before = orderCount();
  for (const args of [
    ["order", "--title", "Laned", "--goal-file", file],
    ["start", "implementer", "--brief", file, "--order", "laned"],
  ]) {
    for (const [lane, message] of [[[], /a lane is required/], [["--lane", "nope"], /there is no lane "nope"/]] as const) {
      const result = churn([...args, ...lane]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, message);
      assert.match(result.stderr, / {2}docs: Change the documents\.\n {2}hotfix: /);
    }
  }
  assert.equal(orderCount(), before);
});

test("an adaptation of a home with lanes asks for none and has none", async () => {
  const home = join(root, "home");
  git(root, "clone", "-q", repo, home);
  configure(`factories:\n  - path: ${repo}\n    home: { path: ${home}, commit: "${git(home, "rev-parse", "HEAD")}" }\n`);
  try {
    const goalFile = join(root, "adapt.md");
    writeFileSync(goalFile, "Adapt the factory.\n");
    await order({ title: "Adapt it", goalFile, repo, slug: "adapt-it", direct: true, homePatch: true });
    assert.deepEqual(rows("SELECT lane FROM orders WHERE slug = 'adapt-it'"), [{ lane: null }]);
    assert.equal(rows("SELECT 1 FROM home_patches WHERE order_id = 't/adapt-it'").length, 1);
    await blocked("adapt-it");
  } finally {
    configure();
  }
});

test("without lanes a clean owner draft is still handed in by itself", async () => {
  writeFileSync(factoryFile, laneFree);
  const id = submit(proposing(clean));
  await ended(id);
  await handedIn(id);
  assert.equal(laneOfRequest(id), null);
  await blocked(newestOrder().slug);
});

const commitFactory = (text: string) => {
  writeFileSync(factoryFile, text);
  git(repo, "commit", "-q", "--allow-empty", "-am", "factory");
};

/** A draft of a lane definition, with the preview that the owner read. */
function laneDraft(title: string, operation: LaneDefinitionDraft["operation"], lane: string,
  affected: ReturnType<typeof ordersInLane> = []): CuratorResult {
  const lane_definition = { operation, lane, goal: "Release it.", stages: [], new_roles: [], checks: [], approvals: [] };
  const scope = { change: [".factory/factory.yaml"], add: [], leave: [] };
  return { kind: "order", order: withPreview({ ...clean, title, scope, lane_definition }, affected) };
}

for (const [name, factory] of [["with lanes", withLanes], ["without lanes", laneFree]] as const) {
  test(`${name}, Hand in makes one order of a lane definition, in no lane`, async () => {
    commitFactory(factory);
    const id = drafted(laneDraft(`Add a lane ${name}`, "add", "release"));
    const before = orderCount();
    const run = (...args: string[]) => {
      const result = churn(["curate", "hand-in", id, ...args]);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    const first = run("--key", `lane ${name}`);
    const [made] = JSON.parse(first).orders;
    assert.equal(run("--key", `lane ${name}`), first);
    assert.deepEqual(JSON.parse(run()).orders, []);
    assert.equal(orderCount(), before + 1);
    assert.equal(laneOfRequest(id), null);
    assert.equal(rows("SELECT lane FROM orders WHERE order_id = ?", made.order)[0].lane, null);
    await blocked(made.slug);
  });
}

test("a lane definition takes no --lane, and adds no lane that was declared meanwhile", () => {
  commitFactory(withLanes);
  const before = orderCount();
  for (const [lane, args, message] of [
    ["release", ["--lane", "docs"], /takes no --lane/],
    ["docs", [], /the lane "docs" is already declared/i],
  ] as const) {
    const result = churn(["curate", "hand-in", drafted(laneDraft("Refused lane", "add", lane)), ...args]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  }
  assert.equal(orderCount(), before);
});

test("a new order in a lane refuses its removal once, and the refreshed draft is handed in", async () => {
  commitFactory(withLanes);
  const db = openDb(database);
  const shown = ordersInLane(db, repo, "hotfix");
  db.close();
  const id = drafted(laneDraft("Remove the hotfix lane", "remove", "hotfix", shown));
  const goal = join(root, "late.md");
  writeFileSync(goal, "A goal.\n");
  const late = churn(["order", "--title", "Late hotfix", "--goal-file", goal, "--lane", "hotfix"]);
  assert.equal(late.status, 0, late.stderr);
  const added = JSON.parse(late.stdout);
  await blocked(added.slug);
  const before = orderCount();

  const refused = churn(["curate", "hand-in", id]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /more orders are now in lane "hotfix"/);
  assert.equal(orderCount(), before);
  const { state, entries } = listed(id);
  assert.equal(state, "drafted");
  assert.ok(entries.at(-1).order.affected_orders.some(({ order }: { order: string }) => order === added.order));

  const [made] = handIn(id);
  assert.equal(orderCount(), before + 1);
  await blocked(made!.slug);
});

/** `laneFree` under the automatic merge policy, so that the foreman would merge what it may. */
const automatic = laneFree.replace("    target: main\n", "    target: main\n    policy: auto\n");
/** `text` with the lane `release`, built by `builder`. */
const withRelease = (text: string, builder: string) => text.replace("\nblueprint:\n", () => `
  lanes:
    release:
      goal: Release it.
      blueprint:
        worker: foreman
        start: { to: release-work }
        stages:
          release-work: { worker: ${builder}, prompt: Do it., x-churn: { checks: [fixed] }, to: end }
blueprint:
`);

/**
 * Hands in a draft that adds the lane `release`, and has the order's implementer make `edit` in `tree` of its worktree.
 * With `merges`, the foreman then asks to merge.
 */
async function writeLane(title: string, tree: string, edit: (file: string) => void, merges: boolean) {
  const slug = title.toLowerCase().replaceAll(" ", "-");
  const marker = join(root, `${slug}.started`);
  const go = join(root, `${slug}.go`);
  // A patch order may change nothing of the code, and runs no check.
  const fix = tree ? "" : "write fixed yes\n";
  const stub = `write ${marker} yes\n${fix}wait ${go}\nsay Done.\\n${tree ? "" : "COMMIT: fix: add intake marker\\n"}OUTCOME: done`;
  model.scripts[slug] = (prompt) => {
    if (prompt.includes("a new work order")) {
      return [["add_task", { role: "implementer", brief: `Do it.\n\nstub:\n${stub}` }], ["start_attempt", { task: 1 }]];
    }
    return merges && prompt.includes("(implementer) ended.") ? [["merge", {}]] : [];
  };
  const [made] = handIn(drafted(laneDraft(title, "add", "release")));
  assert.equal(made!.slug, slug);
  await until(() => existsSync(marker), `${slug} to start`);
  edit(join(`${repo}.churn-${slug}`, tree, ".factory/factory.yaml"));
  writeFileSync(go, "");
  return made!;
}

const options = { timeout: TEST_LIMIT_MS };
const settledOrder = (order: string, state: string) =>
  until(
    () => rows("SELECT state FROM orders WHERE order_id = ?", order)[0].state === state && !waking(order) &&
      !rows("SELECT 1 FROM merges").length,
    `${order} to be ${state}`,
  );
const reasonOf = (order: string) => rows("SELECT reason FROM orders WHERE order_id = ?", order)[0].reason;

test("a written lane loads, and waits for the owner's merge", options, async () => {
  commitFactory(automatic);
  const text = withRelease(automatic, "implementer");
  const made = await writeLane("Write the release lane", "", (file) => writeFileSync(file, text), true);
  await settledOrder(made.order, "blocked");
  assert.match(reasonOf(made.order), /changes the definition of lane "release"; only the owner merges it/);
  assert.equal(readFileSync(factoryFile, "utf8"), automatic);

  const result = churn(["merge", made.order]);
  assert.equal(result.status, 0, result.stderr);
  await settledOrder(made.order, "merged");
  assert.equal(readFileSync(factoryFile, "utf8"), text);
});

test("an invalid lane fails the attempt with its diagnostic", options, async () => {
  commitFactory(automatic);
  const text = withRelease(automatic, "nobody");
  const made = await writeLane("Write a broken lane", "", (file) => writeFileSync(file, text), false);
  await settledOrder(made.order, "blocked");
  const [{ payload }] = rows("SELECT payload FROM events WHERE order_id = ? AND kind = 'attempt_ended'", made.order);
  assert.match(JSON.parse(payload).error, /invalid factory definition at .*\.factory\/factory\.yaml\/x-churn\/lanes\/release/);
});

test("with a home, the order gives a patch and leaves the approved home as it is", options, async () => {
  commitFactory(automatic);
  const home = join(root, "lane-home");
  git(root, "clone", "-q", repo, home);
  // Only a planner and an implementer work on a patch order.
  writeFileSync(join(home, ".factory/workers/implementer/worker.md"), worker("implement"));
  git(home, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "-am", "implementer");
  const approved = git(home, "rev-parse", "HEAD");
  configure(`factories:\n  - path: ${repo}\n    home: { path: ${home}, commit: "${approved}" }\n`);
  try {
    const text = withRelease(automatic, "implementer");
    const made = await writeLane("Add a home lane", ".churn-home", (file) => writeFileSync(file, text), false);
    await settledOrder(made.order, "merged");
    const [{ patch_path: patch }] = rows("SELECT patch_path FROM home_patches WHERE order_id = ?", made.order);
    assert.match(readFileSync(patch, "utf8"), /^\+ {4}release:$/m);
    assert.equal(git(home, "rev-parse", "HEAD"), approved);
    assert.equal(git(home, "status", "--porcelain"), "");
  } finally {
    configure();
  }
});

const release: LaneDefinitionDraft = {
  operation: "add",
  lane: "release",
  goal: "Ship it.",
  stages: [{ id: "release-work", role: "implementer", purpose: "Do it.", checks: ["fixed"] }],
  new_roles: [],
  checks: [],
  approvals: [],
};
/** What the curator's model proposes; Churn adds the preview. */
const laneProposal = (lane_definition: LaneDefinitionDraft, extra: Partial<OrderDraft> = {}) => proposing({
  ...clean,
  title: "Define a lane",
  scope: { change: [".factory/factory.yaml"], add: [], leave: [] },
  lane_definition,
  ...extra,
});
const orderDrafted = (id: string): OrderDraft => listed(id).entries.at(-1).order;

test("an added lane that the owner did not name is asked about, and then previewed", async () => {
  commitFactory(withLanes);
  // The stand-in reads the request as its script, so the name is escaped to keep the word out of the owner's text.
  const file = join(root, "unnamed.json");
  writeFileSync(file, JSON.stringify(laneProposal(release)).replaceAll('"release"', '"rel\\u0065ase"'));
  const result = churn(["curate", "new", "--text-file", file]);
  assert.equal(result.status, 0, result.stderr);
  const id = JSON.parse(result.stdout).request;
  const refused = await ended(id);
  assert.equal(refused.state, "failed");
  assert.match(refused.reason, /ask the owner/);

  assert.equal((await answered(id, "Call it release.", laneProposal(release))).state, "drafted");
  const shown = orderDrafted(id).outcome.map(({ text }) => text);
  for (const text of [
    'Add the lane "release".',
    "Its goal: Ship it.",
    "Stage release-work, by the role implementer: Do it. Checks: fixed.",
  ]) assert.ok(shown.includes(text), shown.join("\n"));
});

test("a lane definition is never handed in by itself, and an external one waits too", async () => {
  const before = orderCount();
  for (const factory of [withLanes, laneFree]) {
    commitFactory(factory);
    const id = submit(laneProposal(release));
    assert.equal((await settled(id)).state, "drafted");
  }
  commitFactory(withLanes);
  const change = { ...release, operation: "change" as const, lane: "docs" };
  assert.equal((await settled(submit(laneProposal(change), "--external"))).state, "drafted");
  assert.equal(orderCount(), before);
});

test("a removal lists the real open and blocked orders, not those of the model", async () => {
  commitFactory(withLanes);
  const goal = join(root, "listed.md");
  writeFileSync(goal, "A goal.\n");
  const made = churn(["order", "--title", "Listed hotfix", "--goal-file", goal, "--lane", "hotfix"]);
  assert.equal(made.status, 0, made.stderr);
  await blocked(JSON.parse(made.stdout).slug);
  const db = openDb(database);
  const real = ordersInLane(db, repo, "hotfix");
  db.close();

  const removal = { ...release, operation: "remove" as const, lane: "hotfix", goal: "", stages: [] };
  const invented = [{ order: "t/made-up", title: "Made up", state: "open" }];
  const id = submit(laneProposal(removal, { affected_orders: invented }));
  assert.equal((await settled(id)).state, "drafted");
  const draft = orderDrafted(id);
  assert.deepEqual(draft.affected_orders, real);
  assert.ok(draft.outcome.some(({ text }) => text.includes("Listed hotfix")));
  assert.ok(!draft.outcome.some(({ text }) => text.includes("Made up")));
});

test("an unknown role and a check that is factory-wide already are refused", async () => {
  commitFactory(laneFree);
  const stage = release.stages[0]!;
  const refused: [LaneDefinitionDraft, RegExp][] = [
    [{ ...release, stages: [{ ...stage, role: "nobody" }] }, /has role nobody, which is neither declared nor in new_roles/],
    [{ ...release, checks: [{ name: "fixed", run: "true", why: "It is." }] }, /The added check fixed is factory-wide already/],
  ];
  for (const [definition, message] of refused) {
    const request = await ended(submit(laneProposal(definition)));
    assert.equal(request.state, "failed");
    assert.match(request.reason, message);
  }
});

test("with a home, the curator is told the definition of the approved commit", async () => {
  commitFactory(withLanes);
  const home = join(root, "facts-home");
  git(root, "clone", "-q", repo, home);
  const approved = git(home, "rev-parse", "HEAD");
  commitFactory(laneFree);
  configure(`factories:\n  - path: ${repo}\n    home: { path: ${home}, commit: "${approved}" }\n`);
  try {
    const id = submit(asking);
    await settled(id);
    const [, facts] = readFileSync(join(root, `${id}.system`), "utf8").split("The factory declares this now:");
    assert.match(facts ?? "", /"goal": "Fix an urgent bug\."/);
  } finally {
    configure();
  }
});

test("an ordinary draft still needs a lane in a factory with lanes", async () => {
  commitFactory(withLanes);
  const request = await ended(submit(proposing(clean)));
  assert.equal(request.state, "failed");
  assert.match(request.reason, /lane must be one of: docs, hotfix/);
});
