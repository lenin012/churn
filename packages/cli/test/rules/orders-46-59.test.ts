// The rules orders-46 to orders-57 and orders-59 of docs/rules-catalogue.md. orders-58, and the driver's part of orders-57,
// are proved in packages/agents/test/rules and packages/wt/test/rules.
import { foreman as decides, factoryYaml } from "./landing-16-30-fixtures.ts";
import { granted } from "./orders-31-45-fixtures.ts";
import { type Laned, noted, noting, says, type Step, usesTool, watch } from "./orders-46-59-fixtures.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { FeatureDraft, LaneDefinitionDraft, OrderDraft, Questions } from "../../src/draft.ts";

const { commands, doubles, exitCode, live, newPid, printed } = await import("./project.ts");
const {
  addAnswer, addInput, addTask, adrNumbersOf, cancelOrder, claimTask, createRequest, failRequest, finishRequest,
  nextEvent, orderById, orderHistory, recordResult, requestById, requestEntries, requestRevision, requestRows,
  setDefaultLanding, setMerged, setPreTurn, setRunner, takenDefaults,
} = await import("../../src/db.ts");
const { check } = await import("../../src/check.ts");
const { runCheck } = await import("../../src/checks.ts");
const { curateAnswer, curateDiscard, curateHandIn, handInDraft } = await import("../../src/curate.ts");
const { handInDelegated } = await import("../../src/delegated-hand-in.ts");
const { confirmAction } = await import("../../src/delegation.ts");
const { wakeDetached, wakeQueued } = await import("../../src/detach.ts");
const { default: foremanTools } = await import("../../src/foreman.ts");
const { cancel } = await import("../../src/order.ts");
const { eventPrompt } = await import("../../src/prompt.ts");
const { report } = await import("../../src/report.ts");
const { wakeRun } = await import("../../src/wake.ts");

/** Every row of every table, to show that something changed no record. */
function records({ all }: Laned): Record<string, unknown[]> {
  const tables = all("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
  return Object.fromEntries(tables.map(({ name }) => [name, all(`SELECT * FROM "${name}"`)]));
}

let runs = 0;
/** Runs one `churn` command in this process, to its end. Gives its exit code and what it printed, but for a warning of the setup. */
async function churn(...args: string[]) {
  const { argv } = process;
  process.argv = [process.execPath, "churn", ...args];
  printed.length = 0;
  try {
    const code = await exitCode(() => import(`../../src/main.ts?run=${++runs}`));
    return { code, output: printed.filter((line) => !line.startsWith("No side is declared in ")).join("\n") };
  } finally {
    process.argv = argv;
  }
}

const common = {
  title: "A change", need: "Something is missing.", evidence: [], decisions: { follows: [], needs_adr: null },
  assumptions: [], decided: [],
};
const orderDraft = (extra: Partial<OrderDraft> = {}): OrderDraft => ({
  ...common, kind: "chore", outcome: [{ id: "o1", text: "It is there." }],
  acceptance: [{ outcome: "o1", check: "inspect", where: "notes.txt", shows: "it" }],
  scope: { change: [], add: ["notes.txt"], leave: [] }, ...extra,
});
const inLane = { lane: "docs", lane_reason: "It is a document." };
const slice = (id: string, after: string[], extra: Partial<FeatureDraft["slices"][number]> = {}) => ({
  id, title: `Slice ${id}`, kind: "feat" as const, change: "c", outcome: "o",
  proof: { check: "inspect" as const, where: "a.txt", shows: "s" }, touches: [], adds: [], after, ...extra,
});

/** The factory of the fixture as a value, to be changed and declared again. Its lane `docs` can take a feature. */
const factory = () => {
  const made = JSON.parse(factoryYaml({}));
  const { stages } = made["x-churn"].lanes.docs.blueprint;
  stages.work.to = "fix";
  stages.fix = { worker: "tester-fixer", prompt: "Verify.", to: "review" };
  return made;
};
const withoutLanes = (l: Laned) => {
  const made = factory();
  delete made["x-churn"].lanes;
  l.declare("factory.yaml", JSON.stringify(made));
};
const withCurator = (l: Laned) => l.declare("workers/curator/worker.md",
  "---\ndescription: The curator.\nharness: { type: pi, model: fake/fake }\n---\nDraft it.\n");
const revisionOf = (l: Pick<Laned, "db">,requestId: string) =>
  requestRevision(requestRows(l.db).find((row) => row.requestId === requestId)!);

/** An order that `churn start` made, which nobody handed to the foreman. Its first task has passed. */
function byHand(l: Laned) {
  const orderId = "t/hand";
  l.git.refs.set("churn/hand", l.first);
  const id = l.direct("hand");
  l.pass(id);
  return { orderId, eventId: `ended:${id}` };
}

/** Queues another task of the order, for this event. */
function queues(l: Laned, orderId: string, eventId: string) {
  const n = addTask(l.db, orderId, { role: "implementer", brief: "More.", checks: [] });
  const claimed = claimTask(l.db, {
    orderId, n, eventId, starterPid: process.pid, attempts: 2, workers: 0, minutes: { implementer: 1 },
    lastRunDir: () => 0, runDir: l.paths.attempt,
  });
  assert.ok("queued" in claimed, JSON.stringify(claimed));
}

/** The events that the foreman is asked about in a wake, which is an automatic one if `auto`. */
async function asked(orderId: string, auto: boolean) {
  const events: string[] = [];
  decides.acts = (_, event) => void events.push(event);
  if (auto) process.env.CHURN_AUTO_WAKE = "1";
  try {
    assert.equal(await exitCode(() => wakeRun(orderId)), 0, printed.join("\n"));
  } finally {
    delete process.env.CHURN_AUTO_WAKE;
    decides.acts = () => {};
  }
  return events;
}

test("orders-46 an automatic wake only starts the queued task of an order worked by hand, and asks no foreman", async (t) => {
  const l = noting(t);
  const { orderId, eventId } = byHand(l);
  assert.equal(orderHistory(l.db, orderId).firstInput, undefined);
  // With nothing queued it leaves the order as it is.
  const before = records(l);
  assert.deepEqual(await asked(orderId, true), []);
  assert.deepEqual(records(l), before);

  queues(l, orderId, eventId);
  assert.deepEqual(await asked(orderId, true), []);
  assert.deepEqual([l.attempts(orderId), l.queued()], [2, []]);
  // Its event waits for the owner's own wake, and the order is not blocked for an idle foreman.
  assert.deepEqual([l.unsettled(orderId), orderById(l.db, orderId).state], [[eventId], "open"]);
});

test("orders-46 the owner's wake, or a recorded first input, gives the order its foreman", async (t) => {
  const owners = noting(t);
  const { orderId, eventId } = byHand(owners);
  assert.deepEqual(await asked(orderId, false), [eventId]);

  const handed = noting(t);
  const first = orderHistory(handed.db, handed.orderId).firstInput!;
  assert.deepEqual(await asked(handed.orderId, true), [first]);

  // The owner's first words to an order worked by hand are its first input.
  const later = noting(t);
  const made = byHand(later);
  addInput(later.db, made.orderId, "Go on.");
  assert.equal((await asked(made.orderId, true)).length, 2);
});

test("orders-46 the wakes of the queue are automatic, and a wake that one starts for an event is not", async (t) => {
  const l = noting(t);
  const { orderId, eventId } = byHand(l);
  queues(l, orderId, eventId);
  await wakeQueued(l.db, l.paths);
  process.env.CHURN_AUTO_WAKE = "1";
  t.after(() => delete process.env.CHURN_AUTO_WAKE);
  wakeDetached(l.paths, { orderId, slug: "hand" });
  assert.deepEqual(
    noted.commands.map(({ command, env }) => [command, env.CHURN_AUTO_WAKE]),
    [[`wake-run ${orderId}`, "1"], [`wake-run ${orderId}`, undefined]],
  );
});

const question: Questions["questions"][number] = {
  field: "outcome.o1", question: "Which?", kind: "behavior", options: ["a", "b"], blocks: true,
};
const waiting: [state: string, reach: (l: Laned, requestId: string) => void][] = [
  ["asked", (l, id) => finishRequest(l.db, id, { kind: "questions", questions: [question] })],
  ["drafted", (l, id) => finishRequest(l.db, id, { kind: "order", order: orderDraft(inLane) })],
  ["failed", (l, id) => failRequest(l.db, id, "It broke.")],
];
/** A file with the owner's words. */
const words = (l: Laned, text = "Use b.") => {
  const path = join(l.dir, "answer.txt");
  writeFileSync(path, text);
  return path;
};

type Guard = NonNullable<Parameters<typeof curateHandIn>[1]>;
const answers = (l: Laned, requestId: string, guard: Guard) => curateAnswer(requestId, words(l), guard);
const guarded: [what: string, reach: (typeof waiting)[number][1], act: typeof answers, state: string, starts: string[]][] = [
  ...waiting.map(([state, reach]): (typeof guarded)[number] => [`answer when ${state}`, reach, answers, "running", ["curate-run"]]),
  ["Hand in", waiting[1]![1], (_, requestId, guard) => curateHandIn(requestId, guard), "handed_in", ["wake-run"]],
];

for (const [what, reach, act, state, starts] of guarded) {
  test(`orders-47 a guarded ${what} of another repository's request, or of one that changed, writes nothing`, async (t) => {
    const l = noting(t);
    const requestId = l.request("A request.");
    reach(l, requestId);
    const read = revisionOf(l, requestId)!;
    // Someone else answers, and the curator ends in the same state again.
    addAnswer(l.db, requestId, "An answer.");
    await sleep(2);
    reach(l, requestId);
    const before = records(l);
    for (const [guard, why] of [
      [{ repo: l.repository("other") }, /is not of .*other/],
      [{ ifCurrent: read }, /has changed since it was read/],
      [{ repo: l.repository("other"), ifCurrent: revisionOf(l, requestId)! }, /is not of .*other/],
      [{ repo: l.repo, ifCurrent: read }, /has changed since it was read/],
    ] as const) {
      await assert.rejects(act(l, requestId, { ...guard, key: "k" }), why);
      assert.deepEqual(records(l), before);
    }
    assert.equal(noted.commands.length, 0);

    await act(l, requestId, { repo: l.repo, ifCurrent: revisionOf(l, requestId)!, key: "k" });
    assert.equal(requestById(l.db, requestId).state, state);
    assert.deepEqual(noted.commands.map(({ command }) => command.split(" ")[0]), starts);
  });
}

test("orders-47 a guarded answer does not even fail a request whose run was killed", async (t) => {
  const l = noting(t);
  const requestId = l.request("A request.");
  const pid = newPid();
  live.delete(pid);
  setRunner(l.db, requestId, pid);
  const before = records(l);
  for (const guard of [{ repo: l.repository("other") }, { ifCurrent: "read" }]) {
    await assert.rejects(curateAnswer(requestId, words(l), guard));
    assert.deepEqual(records(l), before);
  }
});

test("orders-48 the tools of a foreman whose wake has ended refuse every call and change nothing", async (t) => {
  const l = noting(t);
  l.work();
  const wakePid = newPid();
  const { eventId } = nextEvent(l.db, l.orderId)!;
  const tools = new Map<string, (id: string, params: object) => Promise<{ content: { text: string }[] }>>();
  process.env.CHURN_FOREMAN = JSON.stringify({
    state: l.paths.root, order: l.orderId, slug: "a", event: eventId, wakePid,
    repo: orderById(l.db, l.orderId).repo, run: "run",
    roles: { implementer: { minutes: 1, checks: [] } }, attempts: 2, workers: 3, merge: true,
  });
  t.after(() => delete process.env.CHURN_FOREMAN);
  foremanTools({
    registerTool: ({ name, execute }: any) => void tools.set(name, execute), on: () => {},
  } as Parameters<typeof foremanTools>[0]);
  const calls: [tool: string, params: object, answer: RegExp][] = [
    ["merge", {}, /the merge starts when you stop/],
    ["add_task", { role: "implementer", brief: "# More" }, /added task 2/],
    ["start_attempt", { task: 2 }, /starts when you stop/],
    ["feedback", { text: "WISH: a note" }, /feedback recorded/],
    ["block", { reason: "Stuck." }, /the work order is blocked/],
  ];
  assert.deepEqual([...tools.keys()].sort(), calls.map(([tool]) => tool).sort());

  live.delete(wakePid);
  const before = records(l);
  for (const [tool, params] of calls) {
    await assert.rejects(tools.get(tool)!("call", params), /the wake of this run has ended/, tool);
    assert.deepEqual(records(l), before, tool);
  }
  // The same calls do act while the wake lives.
  live.add(wakePid);
  for (const [tool, params, answer] of calls) assert.match((await tools.get(tool)!("call", params)).content[0]!.text, answer);
  assert.equal(orderById(l.db, l.orderId).state, "blocked");
});

const MARKS = ["CHURN_WORKER", "CHURN_ATTEMPT", "CHURN_CHECK_ENV"];
const variables = {
  WANTED: "wanted", UNNAMED: "unnamed", ACCOUNT_TOKEN: "account", ROLE_TOKEN: "role", DROPPED: "dropped", PRIVATE_KEY: "private",
  // In place of the login of whoever runs the tests, which must neither decide a result nor be printed.
  ANTHROPIC_API_KEY: "synthetic",
};

/** A check that names every variable but one, in a factory whose worker and account have secrets. */
function withSecrets(t: TestContext) {
  const earlier = Object.fromEntries(Object.entries(process.env).filter(([name]) => Object.hasOwn(variables, name)));
  Object.assign(process.env, variables);
  t.after(() => {
    for (const name of [...Object.keys(variables), ...MARKS]) delete process.env[name];
    Object.assign(process.env, earlier);
  });
  const inheritEnv = ["WANTED", "ACCOUNT_TOKEN", "ROLE_TOKEN", "DROPPED", "PRIVATE_KEY", "ANTHROPIC_API_KEY", "ABSENT"];
  const l = noting(t, { checks: { typecheck: { inheritEnv } } });
  l.configure({
    accounts: { personal: { secretEnv: { ACCOUNT_TOKEN: "S" }, dropEnv: ["DROPPED", "PRIVATE_*"] } },
    secrets: { S: { env: "WANTED" }, ROLE_TOKEN: { env: "WANTED" } },
  });
  l.declare("workers/implementer/worker.md",
    "---\ndescription: The implementer.\nworkerRole: implement\nsecrets: [ROLE_TOKEN]\n---\nBuild it.\n");
  return l;
}

/** Of a check's environment, the variables of these tests and the marks. */
const shown = (env: Record<string, string>) =>
  Object.fromEntries(Object.entries(env).filter(([name]) => Object.hasOwn(variables, name) || name.startsWith("CHURN_")));

// The catalogue's defect of this rule stays open, and nothing here says that the code conforms to both ADRs:
// "**D-08 (orders-49).** `docs/adr/0022-launch-sets-the-login-and-marks-the-worker.md:37` says that checks also run with
// the worker's mark. The code removes `CHURN_WORKER` from a check's environment and sets `CHURN_CHECK`
// (`packages/cli/src/checks.ts:320-321`, `packages/cli/src/checks.ts:340`), which only `churn full-check` and
// `churn update` refuse (`packages/cli/src/main.ts:270-272`, `packages/cli/src/release-update.ts:11`)."
// These tests hold what the code does with the marks, which is what the rule and ADR 0095 say.
test("orders-49 a check inherits the baseline, its `inheritEnv` and what the runtime set, and never a mark", async (t) => {
  const l = noting(t);
  const source = {
    PATH: "/bin", HOME: "/home", WANTED: "w", SCRATCH: "s", UNNAMED: "u", CHURN_STATE_DIR: "/state",
    ...Object.fromEntries([...MARKS, "CHURN_CHECK", "CHURN_EVIDENCE", "CHURN_PLAN"].map((name) => [name, "inherited"])),
  };
  const run = (name: string, extra: object = {}, set?: string[]) =>
    runCheck({ name, run: name, inheritEnv: ["WANTED", "ABSENT", ...MARKS], ...extra } as Parameters<typeof runCheck>[0],
      l.git.worktree, join(l.dir, "check.log"), source, { set });
  await run("plain");
  await run("set", {}, ["SCRATCH", ...MARKS]);
  await run("own", { evidence: { dir: "/evidence", plan: "/plan" } });
  const inherited = { PATH: "/bin", HOME: "/home", WANTED: "w", CHURN_CHECK: "1" };
  assert.deepEqual(noted.checks, [
    inherited, { ...inherited, SCRATCH: "s" }, { ...inherited, CHURN_EVIDENCE: "/evidence", CHURN_PLAN: "/plan" },
  ]);
});

test("orders-49 a check that a worker asks for, and the one at its end, lack its secrets and what the account drops", async (t) => {
  const l = withSecrets(t);
  const { byWrapper, row } = await watch(t, l, async (does) => {
    const [env] = noted.agents as [Record<string, string>];
    assert.deepEqual([env.CHURN_WORKER, env.ACCOUNT_TOKEN, env.ROLE_TOKEN], ["1", "wanted", "wanted"]);
    // What the wrapper tells the worker's own `churn check` that it may pass on.
    assert.deepEqual(shown(JSON.parse(env.CHURN_CHECK_ENV!)), { WANTED: "wanted" });
    Object.assign(process.env, { CHURN_ATTEMPT: env.CHURN_ATTEMPT, CHURN_CHECK_ENV: env.CHURN_CHECK_ENV, CHURN_WORKER: "1" });
    assert.equal(await exitCode(() => check()), 0, printed.join("\n"));
    for (const name of MARKS) delete process.env[name];
    // So that the wrapper finds no pass of these files, and runs the check again.
    l.db.exec("DELETE FROM check_passes");
    await does(says("OUTCOME: done"));
  });
  assert.deepEqual([byWrapper, row.result], [false, "reported"]);
  assert.deepEqual(noted.checks.map(shown), Array(2).fill({ WANTED: "wanted", CHURN_CHECK: "1" }));
});

test("orders-49 the same check at a merge, which no worker asked for, gets the names that it declares", async (t) => {
  const l = withSecrets(t);
  Object.assign(process.env, Object.fromEntries(MARKS.map((name) => [name, "inherited"])));
  l.work(["typecheck"]);
  const { state, reason } = await l.merge();
  assert.equal(state, "merged", reason ?? printed.join("\n"));
  const { UNNAMED: _, ...named } = variables;
  assert.deepEqual(noted.checks.map(shown), [{ ...named, CHURN_CHECK: "1" }]);
});

/** An attempt of the foreman's order that hc no longer shows. */
function abandoned(l: Laned) {
  const { orderId, eventId } = l.withTask("b");
  const id = l.started(orderId, eventId);
  l.db.prepare("UPDATE attempts SET terminal = 't9' WHERE attempt_id = ?").run(id);
  l.settleAll(orderId);
  const row = () => l.all("SELECT result, outcome, summary, changed_lines FROM attempts WHERE attempt_id = ?", id)[0];
  const task = () => orderHistory(l.db, orderId).tasks[0]!;
  const ended = () => l.all("SELECT kind, payload FROM events WHERE event_id = ?", `ended:${id}`)
    .map(({ kind, payload }) => [kind, JSON.parse(payload as string).result]);
  return { orderId, id, row, task, ended };
}

for (const [what, result, outcome, summary, changed_lines] of [
  ["ends as lost", "lost", null, null, null],
  ["keeps the result that it had written", "reported", "done", "Did it.", 7],
] as const) {
  test(`orders-50 an attempt whose wrapper is gone ${what}, fails its task, is charged and gives one event`, async (t) => {
    const l = noting(t);
    const { orderId, id, row, task, ended } = abandoned(l);
    if (outcome) recordResult(l.db, id, { result, outcome, summary, changedLines: changed_lines, endedAt: new Date().toISOString() });
    assert.deepEqual(await l.reconciled(), [`wake-run ${orderId}`]);
    for (let again = 0; again < 2; again++) {
      assert.deepEqual(row(), { result, outcome, summary, changed_lines });
      assert.deepEqual([task().state, task().used, ended()], ["failed", 1, [["attempt_ended", result]]]);
      assert.deepEqual(l.unsettled(orderId), [`ended:${id}`]);
      await l.reconciled();
    }
  });
}

test("orders-50 an attempt whose agent had not begun is not lost, and is not charged", async (t) => {
  const l = noting(t);
  const { orderId, id, row, task } = abandoned(l);
  setPreTurn(l.db, id, "it waited at a prompt");
  assert.deepEqual(await l.reconciled(), []);
  assert.deepEqual([row()!.result, task().used, orderById(l.db, orderId).state], ["not_started", 0, "blocked"]);
});

/** The `Hand in:` lines that the foreman is shown for the newest event. */
const handInLines = ({ db }: Pick<Laned, "db">, orderId: string) =>
  eventPrompt(orderHistory(db, orderId), nextEvent(db, orderId)!, { roles: [], attempts: 2 })
    .split("\n").filter((line) => line.startsWith("Hand in:"));
const handedInAt = (l: Pick<Laned, "all">, requestId: string) =>
  l.all("SELECT updated_at FROM requests WHERE request_id = ?", requestId)[0]!.updated_at;

/** The foreman is told this of the request's order, also at a later event. */
function assertTold(l: Pick<Laned, "db" | "all" | "settleAll">, requestId: string, how: (at: unknown) => string, rest: string) {
  const [{ order_id: orderId }] = l.all("SELECT order_id FROM request_orders WHERE request_id = ?", requestId) as [any];
  const line = `Hand in: ${how(handedInAt(l, requestId))}; request origin: ${rest}`;
  assert.deepEqual(handInLines(l, orderId), [line]);
  l.settleAll(orderId);
  addInput(l.db, orderId, "I handed this in myself.");
  assert.deepEqual(handInLines(l, orderId), [line]);
}
const byOwner = (at: unknown) => `explicit, by the owner, at ${at}`;

test("orders-51 every prompt says that the owner handed the order in, and calls an unrecorded actor unknown", async (t) => {
  for (const origin of ["owner", "external"] as const) {
    for (const [lane, recorded] of [["docs", true], ["docs", false], [undefined, true], [undefined, false]] as const) {
      const l = noting(t);
      if (!lane) withoutLanes(l);
      const requestId = l.request("A request.", origin);
      finishRequest(l.db, requestId, { kind: "order", order: orderDraft(lane ? inLane : {}) });
      await (recorded ? curateHandIn(requestId) : handInDraft(l.paths, l.db, requestId, { wake: () => {} }));
      assertTold(l, requestId, recorded ? byOwner : (at) => `done at ${at}, actor unknown (not recorded)`,
        `${origin}; lane: ${lane ?? "default route"}`);
    }
  }
});

test("orders-51 a delegated Hand in is the grant's, or the owner's if they confirmed it", async (t) => {
  const l = await granted(t);
  const [under, confirmed] = [l.drafted(), l.drafted()];
  await l.handIn(under);
  assertTold(l, under, (at) => `by the factory under the owner's grant, not by the owner, at ${at}`, "external; lane: default route");
  const revision = revisionOf(l, confirmed)!;
  const { confirmationId } = confirmAction(l.db, l.authority, { action: "hand_in", target: confirmed, revision, input: null });
  await handInDelegated({ ...l, wake: () => {} }, { id: "yes", confirmationId, actor: "assistant" }, { requestId: confirmed, revision });
  assertTold(l, confirmed, byOwner, "external; lane: default route");
});

test("orders-51 a clean draft of the owner's own request that hands itself in is said to have", async (t) => {
  const l = noting(t);
  withoutLanes(l);
  withCurator(l);
  const requestId = l.request("A request.");
  const { state } = await l.curated(requestId, (call) => call("propose_order", orderDraft()));
  assert.equal(state, "handed_in", printed.join("\n"));
  const [{ order_id: orderId }] = l.all("SELECT order_id FROM request_orders WHERE request_id = ?", requestId) as [any];
  const line = `Hand in: automatic, as a clean draft of the owner's own request, at ${handedInAt(l, requestId)}; ` +
    "request origin: owner; lane: default route";
  assert.deepEqual(handInLines(l, orderId), [line]);

  // As the wake asks the foreman's model.
  l.git.refs.set(orderById(l.db, orderId).branch, l.first);
  noted.prompts.length = 0;
  await asked(orderId, false);
  assert.equal(noted.prompts.length, 1);
  assert.ok(noted.prompts[0]!.split("\n").includes(line), noted.prompts[0]);
});

test("orders-51 an order without a request was made by the owner only if that is recorded", (t) => {
  const l = noting(t);
  const { orderId } = l.order("direct");
  const { createdAt } = orderHistory(l.db, orderId);
  assert.deepEqual(handInLines(l, orderId),
    [`Hand in: none needed, the owner created this order directly at ${createdAt}; lane: default route`]);
  assert.deepEqual(handInLines(l, byHand(l).orderId), ["Hand in: not recorded for this order; lane: default route"]);
});

test("orders-52 a request that the owner, and no worker, discards takes no answer, Hand in or late result, and keeps its record", async (t) => {
  for (const [state, reach] of [["running", () => {}], ...waiting] as typeof waiting) {
    const l = noting(t);
    const requestId = l.request("A request.");
    reach(l, requestId);
    const entries = requestEntries(l.db, requestId);
    assert.equal(requestById(l.db, requestId).state, state);
    let before = records(l);
    process.env.CHURN_WORKER = "1";
    const refused = await churn("curate", "discard", requestId).finally(() => delete process.env.CHURN_WORKER);
    assert.match(refused.output, /a worker may run no churn command but/);
    assert.deepEqual([refused.code, records(l)], [1, before]);
    const { code, output } = await churn("curate", "discard", requestId);
    assert.equal(code, 0, output);
    assert.deepEqual(JSON.parse(output), { request: requestId, state: "discarded" });

    before = records(l);
    await assert.rejects(curateAnswer(requestId, words(l)), /is discarded/);
    await assert.rejects(curateHandIn(requestId), /is discarded/);
    await assert.rejects(curateDiscard(requestId), /is discarded/);
    finishRequest(l.db, requestId, { kind: "order", order: orderDraft(inLane) });
    failRequest(l.db, requestId, "It broke.");
    assert.deepEqual(records(l), before);
    assert.deepEqual([requestById(l.db, requestId).text, requestEntries(l.db, requestId)], ["A request.", entries]);
    assert.deepEqual(noted.commands, []);
  }
});

test("orders-52 a request that was handed in is not discarded, and the refusal names its work orders", async (t) => {
  const l = noting(t);
  const requestId = l.drafted({ kind: "order", order: orderDraft(inLane) });
  const [made] = await handInDraft(l.paths, l.db, requestId, { by: "owner_hand_in", wake: () => {} });
  const before = records(l);
  await assert.rejects(curateDiscard(requestId), new RegExp(`is handed_in\\. Cancel its work orders with .*: ${made!.orderId}$`));
  assert.deepEqual(records(l), before);
});

test("orders-52 a discard ends the curator only if its recorded start time is still that of the process", async (t) => {
  const starts: [what: string, started: (pid: number) => string | undefined, ends: boolean][] = [
    ["its own", (pid) => `start of ${pid}`, true],
    ["another process's", () => "start of another", false],
    ["none", () => undefined, false],
  ];
  for (const [what, started, ends] of starts) {
    const l = noting(t);
    const requestId = l.request("A request.");
    const pid = newPid();
    setRunner(l.db, requestId, pid, started(pid));
    const signalled: number[] = [];
    doubles.signalled = (group) => {
      signalled.push(group);
      live.delete(group);
    };
    // The wait for a curator that cannot be told apart passes at once.
    let now = Date.now();
    const clock = t.mock.method(Date, "now", () => (now += 1_000));
    await curateDiscard(requestId).finally(() => clock.mock.restore());
    assert.deepEqual(signalled, ends ? [pid] : [], what);
    assert.equal(requestById(l.db, requestId).state, "discarded", what);
    const warned = printed.some((line) => line.includes(`its curator's process group ${pid} could not be ended`));
    assert.equal(warned, started(pid) === undefined, what);
    live.delete(pid);
  }
  doubles.signalled = () => {};
});

/** Hands in a feature of two slices. With a spike it gets an order for each and one that lands them. */
async function feature(l: Laned, spike: boolean) {
  l.declare("factory.yaml", JSON.stringify(factory()));
  const slices = [slice("s1", [], spike ? { kind: "spike" } : {}), slice("s2", ["s1"])];
  const requestId = l.drafted({ kind: "feature", feature: { ...common, title: "Two parts", slices } });
  const orders = await handInDraft(l.paths, l.db, requestId, { lane: "docs", by: "owner_hand_in", wake: () => {} });
  assert.equal(orders.length, spike ? 3 : 1);
  return orders.map(({ orderId }) => orderId);
}
const states = (l: Laned, orders: string[]) => orders.map((orderId) => orderById(l.db, orderId).state);

/** Each order of a feature of one order, and of one with an order for each slice. */
const each = [[false, 0], [true, 0], [true, 1], [true, 2]] as const;

test("orders-53 a cancel through any order of a feature only lists its orders, and with --yes cancels all of them", async (t) => {
  for (const [spike, through] of each) {
    const l = noting(t);
    const orders = await feature(l, spike);
    const orderId = orders[through]!;
    const before = records(l);
    const listed = await churn("cancel", orderId);
    assert.deepEqual([listed.code, ...listed.output.split("\n")], [
      0, 'Feature "Two parts". Nothing has changed. A cancel of it cancels these work orders:',
      ...orders.map((id) => `  ${id}  ${orderById(l.db, id).slug}  open`),
      `To cancel them, run: churn cancel ${orderId} --yes`,
    ]);
    assert.throws(() => cancelOrder(l.db, orderId), /is part of a feature, whose cancel must be confirmed/);
    assert.deepEqual(records(l), before);

    const { code, output } = await churn("cancel", orderId, "--yes");
    assert.equal(code, 0, output);
    assert.deepEqual(states(l, orders), orders.map(() => "cancelled"));
    assert.deepEqual(JSON.parse(output).cancelled, orders);
    // Nothing of the feature starts any more, and no other order is touched.
    assert.deepEqual([l.queued(), noted.commands.length, orderById(l.db, l.orderId).state], [[], 0, "open"]);
    await assert.rejects(cancel(orderId, { yes: true }), /is cancelled/);
  }
});

test("orders-53 a merged slice stays merged, and the rest is cancelled only through an order that is not", async (t) => {
  const l = noting(t);
  const [merged, ...rest] = await feature(l, true) as [string, string, string];
  setMerged(l.db, merged, "commit");
  const before = records(l);
  await assert.rejects(cancel(merged, { yes: true }), new RegExp(`is merged; cancel the rest of its feature with \`churn cancel ${rest[1]}\``));
  assert.deepEqual(records(l), before);
  await cancel(rest[0]!, { yes: true });
  assert.deepEqual(states(l, [merged, ...rest]), ["merged", "cancelled", "cancelled"]);
});

test("orders-53 a merge of any order of the feature that has not ended refuses the whole cancel, also a killed one", async (t) => {
  for (const [spike, merging] of each) {
    const l = noting(t);
    const orders = await feature(l, spike);
    const pid = newPid();
    l.db.prepare("INSERT INTO merges (order_id, pid, started, asked_at, doing, asked_by) VALUES (?, ?, ?, 'at', 'waiting', 'owner')")
      .run(orders[merging]!, pid, `start of ${pid}`);
    const before = records(l);
    const refused = new RegExp(`work order ${orders[merging]} has a merge that has not ended`);
    for (const lives of [true, false]) {
      if (!lives) live.delete(pid);
      for (const orderId of orders) {
        for (const yes of [true, false]) await assert.rejects(cancel(orderId, { yes }), refused);
      }
      assert.deepEqual(records(l), before);
    }
  }
});

const batch: Questions["questions"] = [
  { ...question, question: "Which order?", kind: "behavior", options: ["oldest first", "newest first"], default: "oldest first" },
  { ...question, question: "Break it?", kind: "breaking", options: ["no", "yes"], default: "no" },
  { ...question, question: "Add ERR_NEW?", kind: "internal", options: ["yes", "no"], default: "yes" },
  { ...question, question: "How long?" },
];
const taken = 'Which order? Default taken: "oldest first". Other options: "newest first".';

/** A request in a factory whose public names are its errors. */
function curating(t: TestContext, assumeDefaults: boolean) {
  const l = noting(t);
  const made = factory();
  made["x-churn"].curator = { publicNames: ["ERR_[A-Z]+"] };
  l.declare("factory.yaml", JSON.stringify(made));
  withCurator(l);
  return { ...l, requestId: createRequest(l.db, { repo: l.repo, text: "A request.", assumeDefaults }) };
}

test("orders-54 only a request made with --assume-defaults has the opt-in", async (t) => {
  const l = noting(t);
  withCurator(l);
  const textFile = words(l, "Assume every default.");
  for (const opted of [false, true]) {
    const { code, output } = await churn("curate", "new", "--text-file", textFile, "--repo", l.repo, ...(opted ? ["--assume-defaults"] : []));
    assert.equal(code, 0, output);
    assert.equal(requestById(l.db, JSON.parse(output).request).assumeDefaults, opted);
  }
});

test("orders-54 without the opt-in the owner is asked every question, and no default is taken", async (t) => {
  const l = curating(t, false);
  const { state, entry } = await l.curated(l.requestId, (call) => call("ask_owner", { questions: batch }));
  assert.deepEqual([state, entry.questions, takenDefaults(l.db, l.requestId)], ["asked", batch, []], printed.join("\n"));
});

test("orders-54 a taken default is an assumption of the draft until the owner's later words change it", async (t) => {
  const l = curating(t, true);
  const first = await l.curated(l.requestId, (call) => call("ask_owner", { questions: batch }));
  assert.deepEqual([first.state, first.entry.questions], ["asked", batch.slice(1)], printed.join("\n"));
  const [entry, ...more] = takenDefaults(l.db, l.requestId);
  assert.deepEqual([entry!.question, entry!.default, more], ["Which order?", "oldest first", []]);

  /** Answers once the clock has gone on, and lets the curator draft. */
  const drafts = async (answer: string, revised_defaults?: object[]) => {
    await sleep(2);
    addAnswer(l.db, l.requestId, answer);
    const { state, entry } = await l.curated(l.requestId, (call) =>
      call("propose_order", { ...orderDraft(inLane), ...(revised_defaults && { revised_defaults }) }));
    return { state, assumptions: entry.order?.assumptions.map(({ text }: { text: string }) => text) };
  };
  assert.deepEqual(await drafts("No, no, and a day."), { state: "drafted", assumptions: [taken] });
  const revised = [{ field: question.field, question: "Which order?", answer: "newest first" }];
  // Not the owner's words, so the draft is refused and the default stays.
  assert.equal((await drafts("As you like.", revised)).state, "failed");
  assert.equal(takenDefaults(l.db, l.requestId).length, 1);
  assert.deepEqual(await drafts("I want newest first.", revised), { state: "drafted", assumptions: [] });
  assert.deepEqual(takenDefaults(l.db, l.requestId), []);
});

/** A factory that numbers its ADRs. `numbers` are those on the default branch, which another branch is ahead of. */
function numbering(t: TestContext, numbers: number[]) {
  const l = noting(t);
  const made = factory();
  made["x-churn"].adrNumbering = { directory: "docs/adr", filenamePattern: "^(\\d+)-.+\\.md$" };
  l.declare("factory.yaml", JSON.stringify(made));
  const files = (all: number[]) => Object.fromEntries(all.map((n) => [`docs/adr/${String(n).padStart(4, "0")}-x.md`, "x"]));
  l.git.commit("main", { ...files(numbers), "docs/adr/README.md": "x", "docs/9999-elsewhere.md": "x" });
  l.git.commit("churn/a", files([500]));
  const inMemory = l.git.git.bind(l.git);
  l.git.git = (args) => {
    if (!args.includes("--name-only") || !args.includes("ls-tree")) return inMemory(args);
    const [ref, , directory] = args.slice(-3) as [string, string, string];
    return Object.keys(l.git.files(ref)).filter((path) => path.startsWith(directory)).join("\0");
  };
  const handIn = async (draft: Parameters<Laned["drafted"]>[0], lane?: string) =>
    (await handInDraft(l.paths, l.db, l.drafted(draft), { lane, by: "owner_hand_in", wake: () => {} }))
      .map(({ orderId }) => orderId);
  const needs = (...needs_adr: string[]) => ({ decisions: { follows: [], needs_adr } });
  const given = (orderId: string) => adrNumbersOf(l.db, orderId).map(({ number }) => number);
  return {
    ...l, files, handIn, needs, given,
    /** Hands in an order that needs these ADRs. */
    needing: async (...adrs: string[]) =>
      (await handIn({ kind: "order", order: orderDraft({ ...inLane, ...needs(...adrs) }) }))[0]!,
  };
}

test("orders-55 Hand in reserves the next numbers above the default branch and above all that were ever reserved", async (t) => {
  const l = numbering(t, [3, 7]);
  const first = await l.needing("A store.", "A cache.");
  assert.deepEqual(adrNumbersOf(l.db, first).map(({ number, decision }) => [number, decision]), [[8, "A store."], [9, "A cache."]]);
  cancelOrder(l.db, first);
  const second = await l.needing("A log.");
  assert.deepEqual(l.given(second), [10]);
  setMerged(l.db, second, "commit");
  assert.deepEqual(l.given(await l.needing("A queue.")), [11]);
  l.git.commit("main", l.files([20]));
  assert.deepEqual(l.given(await l.needing("A lock.")), [21]);
});

test("orders-55 a landing order, a direct order and the order of a lane definition get no number and use none up", async (t) => {
  const l = numbering(t, [7]);
  const slices = [slice("s1", [], { kind: "spike", needs_adr: "One." }), slice("s2", ["s1"], { needs_adr: ["Two.", "Three."] })];
  const orders = await l.handIn({ kind: "feature", feature: { ...common, ...l.needs("One.", "Two.", "Three."), slices } }, "docs");
  assert.deepEqual(orders.map(l.given), [[8], [9, 10], []]);

  assert.deepEqual(l.given(l.order("direct").orderId), []);
  const lane_definition: LaneDefinitionDraft = {
    operation: "add", lane: "release", goal: "Release it.",
    stages: [{ id: "ship", role: "builder", purpose: "Release.", checks: [] }], new_roles: [], checks: [], approvals: [],
  };
  const scope = { change: [".factory/factory.yaml"], add: [], leave: [] };
  const [edit] = await l.handIn({ kind: "order", order: orderDraft({ ...l.needs("A lane."), scope, lane_definition }) });
  assert.deepEqual([l.given(edit!), orderById(l.db, edit!).lane], [[], null]);

  assert.deepEqual(l.given(await l.needing("Four.")), [11]);
});

const early = says("Early.\n\nOUTCOME: failed");
const late = says("Late.\n\nOUTCOME: done");
// The first look finds the report, and the 60 seconds run from it.
const quiet: [what: string, ends: boolean, steps: Step[]][] = [
  ["is ended once its report has rested, unchanged, for 60 seconds", true, [late, 60, false, 1, true]],
  ["that writes on is waited for again from its next report", true, [early, 60, usesTool, 200, false, late, 60, false, 1, true]],
  ["is left alone while hc shows a status, and only a later report counts", true,
    [early, 50, "working", 200, "no status", 200, false, late, 60, false, 1, true]],
  ["that wrote nothing is left to exit", false, [200, false]],
  ["whose last message is no report is left to exit", false, [says("Still thinking."), 200, false]],
  ["that worked on after its report is left to exit", false, [late, usesTool, 200, false]],
];
for (const [what, ends, steps] of quiet) {
  test(`orders-56 an agent without a status ${what}`, async (t) => {
    const l = noting(t, { checks: { typecheck: {} } });
    const { byWrapper, code, row, kept } = await watch(t, l, (does) => does(...steps));
    assert.deepEqual([byWrapper, row.end_reason, kept.endReason], ends ? [true, "transcript_quiet", "transcript_quiet"] : [false, null, undefined]);
    if (!ends) return;
    assert.deepEqual([code, row.result, row.outcome, row.summary], [0, "reported", "done", "Late."]);
    assert.deepEqual([kept.result, kept.outcome, kept.signal], ["reported", "done", "SIGTERM"]);
  });
}

const EVENTS = `applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit prepare-commit-msg commit-msg
  post-commit pre-rebase post-checkout post-merge post-rewrite pre-push pre-receive update proc-receive post-receive
  post-update push-to-checkout reference-transaction post-index-change pre-auto-gc`.split(/\s+/);
const noHooks = ["core.hooksPath=/dev/null", "core.fsmonitor=false", ...EVENTS.map((event) => `hook.${event}.enabled=false`)]
  .flatMap((setting) => ["-c", setting]);

test("orders-57 the Git calls that Churn makes on an order's worktree run no hook and no file-system monitor", async (t) => {
  const l = noting(t, { checks: { typecheck: {}, unit: {} }, review: true });
  const calls: string[][] = [];
  const inMemory = l.git.git.bind(l.git);
  l.git.git = (args) => {
    calls.push(args);
    return inMemory(args);
  };
  await l.wrapped("implementer", () => {});
  l.settleAll(l.orderId);
  l.review();
  const tester = await l.station("tester-fixer", ["typecheck", "unit"]);
  await tester.check();
  const id = l.all("SELECT attempt_id FROM attempts ORDER BY rowid DESC LIMIT 1")[0]!.attempt_id as string;
  l.end(id);
  l.review();
  l.git.commit("main", { "other.txt": "o" });
  await l.merge();

  const onWorktree = calls.filter((args) => args[args.indexOf("-C") + 1] === l.git.worktree);
  // The files of the change, the tree of its checks, and what a review read.
  for (const command of ["diff", "ls-files", "rev-parse", "write-tree"]) {
    assert.ok(onWorktree.some((args) => args.includes(command)), command);
  }
  for (const args of onWorktree) assert.deepEqual(args.slice(0, noHooks.length), noHooks, args.slice(noHooks.length).join(" "));
});

/** Two repositories in one database, of which `l.repo` has a landing whose measures were not all recorded. */
async function reported(t: TestContext) {
  const l = noting(t);
  const land = async (slug: string, repo: string, changedLines: number | null) => {
    const { orderId } = l.order(slug, { repo });
    setDefaultLanding(l.db, orderId, { attemptId: "a", target: "main", commit: slug, homeCommit: null, changedLines, firstPass: null });
    setMerged(l.db, orderId, slug);
    // The window of a report ends before the moment that it is asked for.
    await sleep(2);
  };
  const other = l.repository("other");
  await land("theirs", other, 41);
  return { ...l, other, land };
}
/** What `churn report` prints, as text or as JSON. */
async function reports(repo: string, json = false) {
  printed.length = 0;
  await report({ repo, json, previous: true });
  return printed.join("\n");
}

test("orders-59 a report covers one repository, changes no record and starts nothing", async (t) => {
  const l = await reported(t);
  const before = records(l);
  for (const [repo, landed, changedLines, openNow] of [[l.repo, 0, 0, 1], [l.other, 1, 41, 0]] as const) {
    const { repo: of, overall: { output } } = JSON.parse(await reports(repo, true));
    assert.deepEqual([of, output.landed, output.changedLines, output.openNow], [repo, landed, changedLines, openNow]);
  }
  assert.ok(!(await reports(l.repo)).includes("theirs"));
  assert.deepEqual(records(l), before);
  assert.deepEqual([commands, noted.agents, noted.checks, noted.prompts], [[], [], [], []]);
});

test("orders-59 a value that the records cannot prove is shown as not recorded, and never as a number", async (t) => {
  const l = await reported(t);
  await l.land("mine", l.repo, 12);
  const lines = async () => (await reports(l.repo)).split("\n").map((line) => line.trim());
  assert.ok((await lines()).includes("changedLines: 12"), printed.join("\n"));
  // One landing without the measure leaves the whole sum unproved.
  await l.land("unmeasured", l.repo, null);
  const text = await lines();
  assert.ok(text.includes("landed: 2") && text.includes("changedLines: not recorded"), text.join("\n"));
  // No record proves these of any project.
  for (const name of ["waitingForWorker", "waitingForOrder", "held", "firstPassYield"]) {
    assert.ok(text.includes(`${name}: not recorded`), name);
  }
  const { overall } = JSON.parse(await reports(l.repo, true));
  assert.deepEqual([overall.output.changedLines, overall.timeShares.held, overall.firstPassYield], [null, null, null]);
});
