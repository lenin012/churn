// The rules orders-01 to orders-15 of docs/rules-catalogue.md: the database and its keys and events, what may start, and
// what an attempt proves. No test here covers the defects D-01, D-02 and D-04 of the catalogue: a direct `churn start`
// beside a running task or above the worker limit, and `--key` on a command that takes none.
import { landing, someFiles } from "./landing-16-30-fixtures.ts";
import { addToFactory, type Agent, churn, enqueue, launched, limitReached, said, wrapper } from "./orders-01-15-fixtures.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";

const { commands, exitCode, forSeeds, newPid, piRuns, printed, project } = await import("./project.ts");
const {
  addInput, addTask, blockOrder, cancelOrder, claimAttempt, claimTask, createOrder, createRequest, failRequest, failRun,
  finishAttempt, finishRequest, handIn, holdOrder, migrations, once, openDb, orderById, outboxAfter, putBack,
  queuedStart, recordMergeFailure, recordResult, releaseOrder, reopenDelegated, setMerged,
  setNotStarted, settleLost, settleNotStarted, settleRejected, settleStopped,
} = await import("../../src/db.ts");
const { ownerMerge } = await import("../../src/merge.ts");
const { launchAttempt, loadFactory, start: startCommand } = await import("../../src/start.ts");
const { wakeRun } = await import("../../src/wake.ts");
const { workerRoles } = await import("../../src/worker-allowance.ts");

type Project = ReturnType<typeof project>;

/** Every row of every table. */
function records({ all }: Pick<Project, "all">) {
  const tables = all("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name");
  return Object.fromEntries(tables.map(({ name }) => [name, all(`SELECT * FROM "${name}"`)]));
}

const passed = "OUTCOME: done";

// orders-01

test("orders-01: a database with a newer schema is refused and left as it is", (t) => {
  const { dir } = project(t);
  for (const ahead of [1, 7]) {
    const path = join(dir, `newer-${ahead}.sqlite`);
    openDb(path).close();
    // It opens again while the schema is known.
    openDb(path).close();
    const newer = new DatabaseSync(path);
    newer.prepare("UPDATE schema_version SET version = ?").run(migrations.length + ahead);
    newer.exec("CREATE TABLE of_the_future (a TEXT); INSERT INTO of_the_future VALUES ('kept')");
    newer.close();
    const before = readFileSync(path);
    assert.throws(() => openDb(path), /newer than this churn/);
    assert.deepEqual(readFileSync(path), before);
  }
});

test("orders-01: a database that is not Churn's is refused and left as it is", (t) => {
  const { dir } = project(t);
  const path = join(dir, "other.sqlite");
  const other = new DatabaseSync(path);
  other.exec("CREATE TABLE orders (a TEXT); INSERT INTO orders VALUES ('kept')");
  other.close();
  const before = readFileSync(path);
  assert.throws(() => openDb(path), /is not a factory database/);
  assert.deepEqual(readFileSync(path), before);
});

// orders-02

test("orders-02: work with a key is done once for its command, and a refusal keeps no key", (t) => {
  const { db, all } = project(t);
  const names = ["say", "curate new", "curate answer", "curate hand-in", "curate discard"] as const;
  const seen = { done: 0, repeated: 0, refused: 0 };
  forSeeds(20, (random, seed) => {
    const answers = new Map<string, unknown>();
    for (let i = 0; i < 40; i++) {
      const command = names[random(names.length)]!;
      const key = `${seed}.${random(4)}`;
      const refuses = random(3) === 0;
      let ran = 0;
      const call = () => once(db, command, key, () => {
        ran++;
        db.prepare("INSERT INTO outbox (name, data, at) VALUES ('work', ?, '')").run(`{"i":"${seed}.${i}"}`);
        if (refuses) throw new Error("refused");
        return { i };
      });
      const known = answers.get(`${command} ${key}`);
      if (known !== undefined) {
        assert.deepEqual(call(), { result: known, repeated: true });
        assert.equal(ran, 0);
        seen.repeated++;
        continue;
      }
      if (refuses) assert.throws(call, /refused/);
      else {
        assert.deepEqual(call(), { result: { i }, repeated: false });
        answers.set(`${command} ${key}`, { i });
      }
      assert.equal(ran, 1);
      // What a refused call wrote is gone, with its key.
      assert.equal(all("SELECT 1 FROM outbox WHERE data = ?", `{"i":"${seed}.${i}"}`).length, refuses ? 0 : 1);
      seen[refuses ? "refused" : "done"]++;
    }
    assert.equal(all("SELECT 1 FROM command_keys WHERE key LIKE ?", `${seed}.%`).length, answers.size);
  });
  assert.ok(Math.min(...Object.values(seen)) > 50, JSON.stringify(seen));
});

const curator = {
  "workers/curator/worker.md":
    "---\ndescription: The curator of the test factory.\nharness:\n  type: pi\n  model: fake/fake\n---\nYou are the curator.\n",
};
const draft = {
  title: "A draft", kind: "fix", need: "n", scope: { change: ["a.txt"], add: [] }, decided: [], assumptions: [],
  decisions: { follows: [], needs_adr: null },
};

/** A project with a curator, a file with the owner's words, an order and a request that runs. */
function keyedProject(t: TestContext) {
  const made = project(t);
  addToFactory(made.repo, curator);
  const text = join(made.dir, "text.md");
  writeFileSync(text, "The owner's words.\n");
  const { orderId } = made.order("a");
  const requestId = createRequest(made.db, { repo: made.repo, text: "A request." });
  const setRequest = (state: string) => made.db.prepare("UPDATE requests SET state = ? WHERE request_id = ?").run(state, requestId);
  return { ...made, text, orderId, requestId, setRequest };
}
type Keyed = ReturnType<typeof keyedProject>;

/** Each command that takes a key, a state in which it is refused, the way out of that state, and the runs it starts. */
const keyed: {
  name: string; args: (k: Keyed) => string[]; refuse?: (k: Keyed) => void; allow?: (k: Keyed) => void; starts: RegExp[];
}[] = [
  {
    name: "say",
    args: ({ orderId, text }) => ["say", orderId, "--text-file", text],
    refuse({ db, orderId, text }) {
      const why = "merge: only the owner merges it";
      blockOrder(db, orderId, why, ownerMerge(why, orderById(db, orderId), "main", [], undefined).step);
      writeFileSync(text, " \n");
    },
    allow: ({ text }) => writeFileSync(text, "Rename it.\n"),
    starts: [/^wake-run t\/a$/],
  },
  { name: "curate new", args: ({ repo, text }) => ["curate", "new", "--repo", repo, "--text-file", text], starts: [/^curate-run /] },
  {
    name: "curate answer",
    args: ({ requestId, text }) => ["curate", "answer", requestId, "--text-file", text],
    refuse: () => {},
    allow: ({ db, requestId }) => finishRequest(db, requestId, { kind: "questions", questions: [] } as never),
    starts: [/^curate-run /],
  },
  {
    name: "curate hand-in",
    args: ({ requestId }) => ["curate", "hand-in", requestId],
    refuse: () => {},
    allow: ({ db, requestId }) => finishRequest(db, requestId, { kind: "order", order: draft } as never),
    starts: [/^wake-run t\/a-draft$/],
  },
  {
    name: "curate discard",
    args: ({ requestId }) => ["curate", "discard", requestId],
    refuse: ({ setRequest }) => void setRequest("handed_in"),
    allow: ({ setRequest }) => void setRequest("drafted"),
    starts: [],
  },
];

for (const { name, args, refuse, allow, starts } of keyed) {
  test(`orders-02: \`churn ${name}\` repeated with its key prints its first line and does nothing more`, async (t) => {
    const made = keyedProject(t);
    const call = () => churn(...args(made), "--key", "k");
    if (refuse) {
      refuse(made);
      const before = records(made);
      assert.equal((await call()).code, 1);
      assert.deepEqual(records(made), before);
      allow!(made);
    }
    commands.length = 0;
    const untouched = records(made);
    const first = await call();
    assert.equal(first.code, 0, first.lines.join("\n"));
    assert.notDeepEqual(records(made), untouched);
    assert.equal(commands.length, starts.length, commands.join(", "));
    starts.forEach((pattern, i) => assert.match(commands[i]!, pattern));

    commands.length = 0;
    const after = records(made);
    const again = await call();
    assert.deepEqual([again.code, again.lines[0]], [0, first.lines[0]]);
    assert.match(first.lines[0]!, /^\{/);
    assert.deepEqual([records(made), commands], [after, []]);
  });

  test(`orders-02: \`churn ${name}\` refuses an empty key and does nothing`, async (t) => {
    const made = keyedProject(t);
    allow?.(made);
    commands.length = 0;
    const before = records(made);
    for (const empty of [["--key", ""], ["--key="]]) {
      const { code, lines } = await churn(...args(made), ...empty);
      assert.equal(code, 1);
      assert.match(lines[0]!, /^usage:/);
    }
    assert.deepEqual([records(made), commands], [before, []]);
    // Without the empty key it is taken.
    assert.equal((await churn(...args(made))).code, 0, printed.join("\n"));
    assert.notDeepEqual(records(made), before);
  });
}

// orders-03

const PRIVATE = "PRIVATE";
const ending = { endedAt: "2026-01-01T00:00:00.000Z", summary: PRIVATE, changedLines: 1 };

/** An order with the lane, whose texts are all private, and an attempt of it that runs. */
function privateOrder(made: Project, slug: string, lane?: string) {
  const { db, repo } = made;
  const { orderId, eventId } = createOrder(db, {
    factory: "t", repo, slug, title: PRIVATE, goal: PRIVATE, need: PRIVATE, direct: true, definitionHash: "h", lane,
  });
  addTask(db, orderId, { role: "implementer", brief: PRIVATE, checks: [] });
  return { orderId, eventId };
}
const running = (made: Project, slug: string, lane?: string) => {
  const { orderId, eventId } = privateOrder(made, slug, lane);
  return { orderId, eventId, id: made.started(orderId, eventId) };
};
const blocked = (made: Project, slug: string, lane?: string) => {
  const { orderId } = privateOrder(made, slug, lane);
  blockOrder(made.db, orderId, PRIVATE);
  made.settleAll(orderId);
  return orderId;
};
const request = ({ db, repo }: Project) => createRequest(db, { repo, text: PRIVATE });

type Change = (made: Project, slug: string, lane?: string) => () => unknown;
/** Each change of state that has an outward event: what it needs, then the change itself. */
const changes: [what: string, names: string[], change: Change][] = [
  ["a foreman's start", ["attempt.started"], (made, slug, lane) => {
    const { orderId, eventId } = privateOrder(made, slug, lane);
    return () => made.start(orderId, eventId);
  }],
  ["a direct start", ["attempt.started"], (made, slug, lane) => {
    privateOrder(made, slug, lane);
    return () => made.direct(slug);
  }],
  ["the end of an attempt", ["attempt.ended"], (made, slug, lane) => {
    const { id } = running(made, slug, lane);
    recordResult(made.db, id, { result: "reported", outcome: "done", ...ending });
    return () => finishAttempt(made.db, id, false, PRIVATE);
  }],
  ["a launch that failed", ["attempt.ended"], (made, slug, lane) => {
    const { id } = running(made, slug, lane);
    return () => setNotStarted(made.db, id, PRIVATE);
  }],
  ["an agent that never began", ["attempt.ended", "order.blocked"], (made, slug, lane) => {
    const { id } = running(made, slug, lane);
    return () => settleNotStarted(made.db, id, PRIVATE);
  }],
  ["a lost attempt", ["attempt.ended"], (made, slug, lane) => {
    const { id } = running(made, slug, lane);
    return () => settleLost(made.db, id);
  }],
  ["an attempt that the allowance ended", ["attempt.ended"], (made, slug, lane) => {
    const { id } = running(made, slug, lane);
    const rejection = { window: "session", resetsAt: ending.endedAt } as const;
    return () => settleRejected(made.db, id, { result: "no_report", ...ending, rejection });
  }],
  ["a stopped attempt", ["attempt.ended"], (made, slug, lane) => {
    const { orderId, id } = running(made, slug, lane);
    holdOrder(made.db, orderId, "owner");
    return () => settleStopped(made.db, id);
  }],
  ["a start that is put back", ["attempt.ended"], (made, slug, lane) => {
    const { id } = running(made, slug, lane);
    return () => putBack(made.db, id, PRIVATE, null);
  }],
  ["a failed foreman run", ["attempt.ended", "order.blocked"], (made, slug, lane) => {
    const { orderId, eventId } = running(made, slug, lane);
    return () => failRun(made.db, orderId, eventId, PRIVATE);
  }],
  ["a block", ["order.blocked"], (made, slug, lane) => {
    const { orderId } = privateOrder(made, slug, lane);
    return () => blockOrder(made.db, orderId, PRIVATE);
  }],
  ["a reply that reopens", ["order.reopened"], (made, slug, lane) => {
    const orderId = blocked(made, slug, lane);
    return () => addInput(made.db, orderId, PRIVATE);
  }],
  ["a grant that reopens", ["order.reopened"], (made, slug, lane) => {
    const orderId = blocked(made, slug, lane);
    return () => reopenDelegated(made.db, orderId, PRIVATE, "grant");
  }],
  ["a failed merge that reopens", ["order.reopened"], (made, slug, lane) => {
    const orderId = blocked(made, slug, lane);
    return () => recordMergeFailure(made.db, orderId, { cause: "review", why: PRIVATE }, 9);
  }],
  ["a merge", ["order.merged"], (made, slug, lane) => {
    const { orderId } = privateOrder(made, slug, lane);
    return () => setMerged(made.db, orderId, "c");
  }],
  ["a question of the curator", ["request.asked"], (made) => {
    const id = request(made);
    return () => finishRequest(made.db, id, { kind: "questions", questions: [{ question: PRIVATE }] } as never);
  }],
  ["a draft of the curator", ["request.drafted"], (made) => {
    const id = request(made);
    return () => finishRequest(made.db, id, { kind: "order", order: { ...draft, title: PRIVATE } } as never);
  }],
  ["a failed run of the curator", ["request.failed"], (made) => {
    const id = request(made);
    return () => failRequest(made.db, id, PRIVATE);
  }],
];

const writes = ["orders", "tasks", "attempts", "events", "requests", "request_entries", "queued_starts", "holds", "outbox"]
  .flatMap((table) => ["INSERT", "UPDATE", "DELETE"].map((write) => [write, table] as const));

for (const [what, names, change] of changes) {
  test(`orders-03: ${what} and its event are written together or not at all`, (t) => {
    const made = project(t);
    const failed = new Set<string>();
    writes.forEach(([write, table], i) => {
      const run = change(made, `o${i}`);
      const before = records(made);
      made.db.exec(`CREATE TEMP TRIGGER fault BEFORE ${write} ON main.${table} BEGIN SELECT RAISE(ABORT, 'fault'); END`);
      let error: unknown;
      try {
        run();
      } catch (thrown) {
        error = thrown;
      }
      made.db.exec("DROP TRIGGER temp.fault");
      // It makes no such write.
      if (error === undefined) return;
      assert.match((error as Error).message, /fault/);
      assert.deepEqual(records(made), before, `${write} ${table}`);
      failed.add(table);
    });
    assert.ok(failed.has("outbox") && failed.size > 1, [...failed].join(", "));
  });

  test(`orders-03: the event of ${what} holds only ids, states, the repository and the lane`, (t) => {
    const made = project(t);
    for (const lane of [undefined, "docs"]) {
      const run = change(made, lane ?? "none", lane);
      const { cursor } = outboxAfter(made.db, 0);
      run();
      const { events } = outboxAfter(made.db, cursor);
      assert.deepEqual(events.map(({ name }) => name), names);
      for (const { name, data } of events) {
        const [kind] = name.split(".");
        const table = `${kind}s`;
        const [row] = made.all(`SELECT * FROM ${table} WHERE ${kind}_id = ?`, data.id);
        assert.deepEqual(data, {
          repo: made.repo, id: data.id, state: name === "order.reopened" ? "open" : row![kind === "attempt" ? "result" : "state"],
          ...(kind === "attempt" && { orderId: `t/${lane ?? "none"}` }),
          ...(lane && kind !== "request" && { lane }),
        });
        assert.ok(!JSON.stringify(data).includes(PRIVATE));
      }
    }
  });
}

// orders-04

const ends: [how: string, end: (made: Project, id: string) => void][] = [
  ["runs", () => {}],
  ["passed", ({ pass }, id) => pass(id)],
  ["failed", ({ db }, id) => finishAttempt(db, id, false)],
  ["was lost", ({ db }, id) => void settleLost(db, id)],
];
for (const [how, end] of ends) {
  test(`orders-04: an event whose attempt ${how} starts no other`, (t) => {
    const made = project(t);
    const { db, repo, withTask, start, started, attempts } = made;
    const { orderId, eventId } = withTask("a");
    addTask(db, orderId, { role: "planner", brief: "b", checks: [] });
    const id = started(orderId, eventId);
    end(made, id);
    for (const n of [1, 2]) {
      for (const fromQueue of [false, true]) {
        assert.deepEqual(start(orderId, eventId, { n, fromQueue }), { refused: "this event has already started an attempt" });
      }
    }
    // A direct start for the event is given the attempt that there is.
    const claimed = claimAttempt(db, {
      factory: "t", repo, slug: "a", title: "a", goal: "g", definitionHash: "h", role: "planner", checks: [], eventId,
      minutes: 1, lastRunDir: 0, runDir: (id) => id,
    });
    assert.ok("existing" in claimed);
    assert.equal(attempts(orderId), 1);
  });
}

test("orders-04: an attempt that was put back before its launch leaves its event to start one other", (t) => {
  const { db, withTask, start, started, attempts, queued } = project(t);
  const { orderId, eventId } = withTask("a");
  assert.ok(putBack(db, started(orderId, eventId), "not now", null));
  assert.deepEqual(queued(), ["t/a#1"]);
  started(orderId, eventId, { fromQueue: true });
  assert.deepEqual(start(orderId, eventId), { refused: "this event has already started an attempt" });
  assert.equal(attempts(orderId), 2);
});

test("orders-04: an attempt that was stopped leaves its event to start one other", (t) => {
  const { db, withTask, start, started, attempts } = project(t);
  const { orderId, eventId } = withTask("a");
  const id = started(orderId, eventId);
  holdOrder(db, orderId, "owner");
  assert.ok(settleStopped(db, id));
  releaseOrder(db, orderId);
  assert.equal(queuedStart(db, orderId)?.event.eventId, eventId);
  started(orderId, eventId, { fromQueue: true });
  assert.deepEqual(start(orderId, eventId), { refused: "this event has already started an attempt" });
  assert.equal(attempts(orderId), 2);
});

// orders-05

test("orders-05: a new order whose slug is taken, in any repository, gets the first free number", (t) => {
  const { db, repo, repository, all } = project(t);
  const repos = [repo, repository("elsewhere"), repository("third")];
  let numbered = 0;
  forSeeds(20, (random, seed) => {
    const taken = new Set<string>();
    for (let i = 0; i < 15; i++) {
      // Some ask for a slug that a number has given already.
      const slug = `s${seed}${["", "-2", "-3", "x"][random(4)]}`;
      let expected = slug;
      for (let n = 2; taken.has(expected); n++) expected = `${slug}-${n}`;
      const made = createOrder(db, {
        factory: "t", repo: repos[random(3)]!, slug, title: "t", goal: "g", direct: true, definitionHash: "h",
      });
      assert.deepEqual([made.slug, made.orderId], [expected, `t/${expected}`]);
      taken.add(expected);
      if (expected !== slug) numbered++;
    }
  });
  assert.ok(numbered > 50, `${numbered} numbered`);
  assert.deepEqual(all("SELECT slug FROM orders GROUP BY slug HAVING COUNT(*) > 1"), []);
});

test("orders-05: the orders of a hand-in get a number too", (t) => {
  const { db, repository, order } = project(t);
  order("a");
  const requestId = createRequest(db, { repo: repository("elsewhere"), text: "x" });
  db.prepare("UPDATE requests SET state = 'drafted' WHERE request_id = ?").run(requestId);
  const slice = (id: string) => ({ id, title: "a", slug: "a", goal: "g", after: [], kind: "fix", need: "n", files: [] });
  const made = handIn(db, requestId, { id: "t", hash: "h" }, () => [slice("one"), slice("two")]);
  assert.deepEqual(made.map(({ slug }) => slug), ["a-2", "a-3"]);
});

test("orders-05: a direct start makes no second order with a slug of another repository", (t) => {
  const { db, repo, repository, direct, all } = project(t);
  direct("a");
  try {
    claimAttempt(db, {
      factory: "t", repo: repository("elsewhere"), slug: "a", title: "a", goal: "g", definitionHash: "h", role: "implementer",
      checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => id,
    });
  } catch {
    // The rule does not say how it is refused.
  }
  assert.deepEqual(all("SELECT repo FROM orders WHERE slug = 'a'"), [{ repo }]);
});

// orders-06

test("orders-06: a cancelled order takes no input, start or task", (t) => {
  const made = project(t);
  const { db, order, withTask, start, direct, queued, attempts } = made;
  // One whose task waits, and one whose start is queued.
  const waiting = withTask("a");
  const queuing = withTask("b", { dependsOn: [order("c").orderId] });
  assert.deepEqual(start(queuing.orderId, queuing.eventId), { queued: true });
  for (const [slug, { orderId, eventId }] of [["a", waiting], ["b", queuing]] as const) {
    cancelOrder(db, orderId);
    assert.ok(!queued().includes(`${orderId}#1`));
    assert.equal(queuedStart(db, orderId), undefined);
    const before = records(made);
    assert.throws(() => addInput(db, orderId, "Go on."), /is cancelled/);
    assert.throws(() => addTask(db, orderId, { role: "implementer", brief: "b", checks: [] }), /is cancelled/);
    assert.throws(() => direct(slug), /is cancelled/);
    assert.throws(() => reopenDelegated(db, orderId, "Go on.", "grant"));
    for (const fromQueue of [false, true]) {
      assert.deepEqual(start(orderId, eventId, { fromQueue }), { refused: "the work order is cancelled" });
    }
    assert.deepEqual(records(made), before);
    assert.equal(attempts(orderId), 0);
  }
});

for (const cancelled of [true, false]) {
  test(`orders-06: the events of ${cancelled ? "a cancelled order settle without" : "an open order go to"} the foreman`, async (t) => {
    const { db, withTask, started, unsettled } = project(t);
    const { orderId, eventId } = withTask("a");
    finishAttempt(db, started(orderId, eventId), false);
    assert.equal(unsettled(orderId).length, 2);
    if (cancelled) cancelOrder(db, orderId);
    assert.equal(await exitCode(() => wakeRun(orderId)), 0, printed.join("\n"));
    assert.equal(piRuns.length > 0, !cancelled);
    if (!cancelled) return;
    assert.deepEqual(unsettled(orderId), []);
    assert.equal(orderById(db, orderId).state, "cancelled");
  });
}

// orders-07

test("orders-07: the foreman starts a task of an order exactly when no other of it runs", (t) => {
  const { db, all, order, start, direct } = project(t);
  const seen = { started: 0, refused: 0 };
  let events = 0;
  forSeeds(25, (random, seed) => {
    const slugs = ["x", "y"].map((name) => `s${seed}${name}`);
    const orders = slugs.map((slug) => order(slug).orderId);
    const run = new Map<string, string>();
    for (const orderId of orders) {
      for (let n = 0; n < 4; n++) addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
    }
    // The running task may be one that the owner started.
    if (random(2)) run.set(orders[0]!, direct(slugs[0]!, "planner"));
    for (let i = 0; i < 20; i++) {
      const orderId = orders[random(2)]!;
      const attemptId = run.get(orderId);
      if (attemptId && random(3) === 0) {
        finishAttempt(db, attemptId, false);
        run.delete(orderId);
        continue;
      }
      const claimed = start(orderId, `e${++events}`, { n: 1 + random(4), attempts: 99, fromQueue: random(2) === 0 });
      if (attemptId) {
        assert.ok("refused" in claimed);
        assert.match(claimed.refused, /only one task of a work order runs at a time/);
        seen.refused++;
      } else {
        assert.ok("attemptId" in claimed, JSON.stringify(claimed));
        run.set(orderId, claimed.attemptId);
        seen.started++;
      }
      assert.equal(all("SELECT 1 FROM tasks WHERE order_id = ? AND state = 'running'", orderId).length, 1);
    }
  });
  assert.ok(seen.started > 50 && seen.refused > 50, JSON.stringify(seen));
});

// orders-08

test("orders-08: a foreman's or a queued start takes only a waiting or failed task, not retired, of a role that there is", (t) => {
  const made = project(t);
  const { db, order, start } = made;
  let cases = 0;
  for (const state of ["waiting", "running", "passed", "failed"]) {
    for (const retired of [false, true]) {
      for (const role of ["implementer", "gone"]) {
        for (const fromQueue of [false, true]) {
          const { orderId, eventId } = order(`o${++cases}`);
          addTask(db, orderId, { role, brief: "b", checks: [] });
          db.prepare("UPDATE tasks SET state = ?, retired_at = ? WHERE order_id = ?").run(state, retired ? "now" : null, orderId);
          const allowed = (state === "waiting" || state === "failed") && !retired && role === "implementer";
          const before = records(made);
          const claimed = start(orderId, eventId, { fromQueue });
          assert.equal("attemptId" in claimed, allowed, JSON.stringify([state, retired, role, fromQueue, claimed]));
          if (allowed) continue;
          assert.ok("refused" in claimed);
          assert.deepEqual(records(made), before);
        }
      }
    }
  }
});

test("orders-08: the wake of a queued start whose role is gone from the factory starts nothing", async (t) => {
  const made = project(t);
  const { db, order, attempts, queued } = made;
  const { orderId, eventId } = order("a");
  addTask(db, orderId, { role: "gone", brief: "b", checks: [] });
  // The factory had the role when the start was queued.
  claimTask(db, {
    orderId, n: 1, eventId, starterPid: newPid(), attempts: 3, workers: 0, minutes: { gone: 1 }, lastRunDir: () => 0,
    runDir: made.paths.attempt,
  });
  assert.deepEqual(queued(), ["t/a#1"]);
  assert.equal(await exitCode(() => wakeRun(orderId)), 0, printed.join("\n"));
  assert.deepEqual([attempts(orderId), queued()], [0, []]);
  assert.match(orderById(db, orderId).reason!, /no role "gone"/);
});

// orders-09

test("orders-09: a start that the foreman asks for queues exactly when every worker is busy, once for its order", (t) => {
  const made = project(t);
  const { db, all, withTask, paths } = made;
  const seen = { started: 0, queued: 0, again: 0 };
  let events = 0;
  const running = new Map<string, string>();
  const waiting = new Set<string>();
  forSeeds(25, (random, seed) => {
    const workers = 1 + random(3);
    const orders = Array.from({ length: 5 }, (_, i) => withTask(`s${seed}-${i}`).orderId);
    for (const orderId of orders) addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
    for (let i = 0; i < 30; i++) {
      const orderId = orders[random(orders.length)]!;
      const attemptId = running.get(orderId);
      if (attemptId) {
        finishAttempt(db, attemptId, false);
        running.delete(orderId);
        continue;
      }
      const fromQueue = waiting.has(orderId) && random(2) === 0;
      const before = all("SELECT * FROM queued_starts");
      const claimed = claimTask(db, {
        orderId, n: 1 + random(2), eventId: `e${++events}`, starterPid: newPid(), attempts: 99, workers,
        minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: paths.attempt, fromQueue,
      });
      if (waiting.has(orderId) && !fromQueue) {
        assert.ok("refused" in claimed);
        assert.match(claimed.refused, /already waits for a free worker/);
        assert.deepEqual(all("SELECT * FROM queued_starts"), before);
        seen.again++;
      } else if (running.size >= workers) {
        assert.deepEqual(claimed, { queued: true });
        waiting.add(orderId);
        seen.queued++;
      } else {
        assert.ok("attemptId" in claimed, JSON.stringify(claimed));
        running.set(orderId, claimed.attemptId);
        waiting.delete(orderId);
        seen.started++;
      }
      assert.deepEqual(all("SELECT order_id FROM queued_starts").map((row) => row.order_id).sort(), [...waiting].sort());
      assert.ok(running.size <= workers);
    }
    // The next seed begins with free workers and an empty queue.
    for (const id of running.values()) finishAttempt(db, id, false);
    for (const orderId of orders) cancelOrder(db, orderId);
    running.clear();
    waiting.clear();
  });
  assert.ok(Math.min(...Object.values(seen)) > 40, JSON.stringify(seen));
});

// orders-10

/** Queues starts in an order that is not the one the orders were made in, and gives those that nothing holds back. */
function queueSome(made: Pick<Project, "db" | "paths" | "settleAll" | "order" | "withTask">) {
  const { db, order, withTask } = made;
  const dependency = order("dependency").orderId;
  made.settleAll(dependency);
  const slugs = ["q5", "held", "q2", "waits", "q4", "q1", "q3"];
  const orders = new Map([...slugs].sort().map((slug) =>
    [slug, withTask(slug, slug === "waits" ? { dependsOn: [dependency] } : {})]));
  for (const slug of slugs) {
    const { orderId, eventId } = orders.get(slug)!;
    enqueue(made, orderId, eventId);
    if (slug === "held") holdOrder(db, orderId, "owner");
  }
  return slugs.filter((slug) => slug.startsWith("q")).map((slug) => orders.get(slug)!.orderId);
}
const wakes = () => commands.filter((command) => command.startsWith("wake-run"));

test("orders-10: a wake fills the free places in the order of the queue, past what something else holds back", async (t) => {
  for (const free of [0, 1, 3, 9]) {
    const made = project(t);
    const file = join(made.repo, ".factory/factory.yaml");
    const text = readFileSync(file, "utf8");
    const limited = text.replace("    attempts: 2\n", `$&    workers: ${free + 1}\n`);
    assert.notEqual(limited, text);
    writeFileSync(file, limited);
    made.direct("running");
    const { orderId } = made.order("woken");
    made.settleAll(orderId);
    const eligible = queueSome(made);
    commands.length = 0;
    assert.equal(await exitCode(() => wakeRun(orderId)), 0, printed.join("\n"));
    assert.deepEqual(wakes(), eligible.slice(0, free).map((id) => `wake-run ${id}`), `${free} free`);
  }
});

test("orders-10: the end of an attempt fills the free places in the order of the queue", async (t) => {
  for (const free of [1, 3]) {
    const l = landing(t);
    const file = join(l.repo, ".factory/factory.yaml");
    const factory = JSON.parse(readFileSync(file, "utf8"));
    factory["x-churn"].limits.workers = free;
    writeFileSync(file, JSON.stringify(factory));
    l.settleAll(l.orderId);
    await l.station("spiker", []);
    const eligible = queueSome(l);
    commands.length = 0;
    await wrapper(l, { transcript: said(passed) });
    // The attempt's own order is woken after them, for its end.
    assert.deepEqual(wakes(), [...eligible.slice(0, free), l.orderId].map((id) => `wake-run ${id}`), `${free} free`);
  }
});

// orders-11

test("orders-11: the foreman, curator, lead and driver are never started as workers", async (t) => {
  const made = project(t, { lead: true });
  const { db, dir, repo, paths, all, order } = made;
  addToFactory(repo, {
    ...curator,
    "workers/driver/worker.md": "---\ndescription: The driver.\nharness:\n  type: pi\n  model: fake/fake\n---\nYou drive.\n",
  });
  const factory = await loadFactory(repo);
  const names = ["foreman", "curator", "lead", "driver"];
  assert.deepEqual(names.filter((name) => !factory.definition.roles[name]), []);
  assert.deepEqual(workerRoles(factory.definition).map(({ name }) => name).sort(), ["implementer", "planner"]);
  const brief = join(dir, "brief.md");
  writeFileSync(brief, "Do it.\n");
  for (const role of names) {
    const refusal = new RegExp(`"${role}" is the ${role}: it is (not|never) started as a worker`);
    await assert.rejects(startCommand({ role, brief, order: "direct", repo }), refusal);
    assert.deepEqual(all("SELECT * FROM attempts"), []);

    // A queued start of it, as a wake finds it.
    const { orderId, eventId } = order(`for-${role}`);
    addTask(db, orderId, { role, brief: "b", checks: [] });
    db.prepare("INSERT INTO queued_starts (order_id, n, event_id, queued_at) VALUES (?, 1, ?, 'now')").run(orderId, eventId);
    assert.equal(await exitCode(() => wakeRun(orderId)), 0, printed.join("\n"));
    assert.deepEqual(all("SELECT * FROM attempts"), []);
    assert.equal(orderById(db, orderId).state, "blocked");
  }
  // Nor is an attempt of one launched, had it been claimed.
  for (const role of names) {
    const id = made.direct(`claimed-${role}`, role);
    let asked = 0;
    const hc = { list: async () => [], run: async () => (asked++, { address: "t1" }) } as never;
    await assert.rejects(launchAttempt({ db, hc, paths, factory }, {
      id, order: `claimed-${role}`, role, repo, title: "a", brief: "b", checks: [], runDir: paths.attempt(id), startedAt: "now",
    }), /started as a worker/);
    assert.equal(asked, 0);
  }
});

// orders-12

const twoChecks = { typecheck: {}, test: {} };

test("orders-12: an attempt passes exactly when it reported `done` and every check of its role passed", async (t) => {
  for (const outcome of ["done", "needs_input", "failed"]) {
    for (const failing of [[], ["typecheck"], ["test"], ["typecheck", "test"]]) {
      const l = landing(t, { checks: twoChecks });
      await l.station("spiker", ["typecheck", "test"]);
      l.git.failing = new Set(failing);
      const ended = await wrapper(l, { transcript: said(`OUTCOME: ${outcome}`) });
      const what = `${outcome}, failing ${failing.join(" and ") || "nothing"}`;
      assert.equal(ended.result, "reported", what);
      assert.equal(ended.task, outcome === "done" && !failing.length ? "passed" : "failed", what);
      assert.deepEqual(ended.proofs, outcome === "done" ? ["test", "typecheck"] : [], what);
    }
  }
});

test("orders-12: a check that is no proof of the role does not decide its attempt", async (t) => {
  const l = landing(t, { checks: twoChecks });
  await l.station("tester-fixer", ["typecheck", "test"]);
  l.git.failing.add("test");
  const ended = await wrapper(l, { transcript: said(passed) });
  assert.deepEqual([ended.task, ended.proofs], ["passed", ["typecheck"]]);
});

test("orders-12: an attempt whose work cannot be committed does not pass, whatever it reported", async (t) => {
  const l = landing(t, { checks: twoChecks });
  await l.station("spiker", ["typecheck", "test"]);
  const ended = await wrapper(l, { transcript: said(passed), refusesCommit: true });
  assert.deepEqual([ended.task, ended.proofs, ended.ran], ["failed", [], []]);
});

// orders-13

const limits = (diffLines?: number) => (record: { limits: { minutes: number; diffLines?: number } }) => {
  record.limits.diffLines = diffLines;
};
const soon: Agent["edit"] = (record) => void (record.limits.minutes = 0.02);
const cases: [what: string, acts: Agent, result: string, task: string][] = [
  ["goes over its minutes", { transcript: said("Working."), hangs: true, edit: soon }, "over_minutes", "failed"],
  ["goes over its minutes after it reported", { transcript: said(passed), hangs: true, edit: soon }, "over_minutes", "failed"],
  ["goes over its changed lines", { transcript: said(passed), lines: [6, 5], edit: limits(10) }, "over_diff", "failed"],
  ["gives no report", { transcript: said("Working.") }, "no_report", "failed"],
  ["never began a turn", { missing: true }, "not_started", "waiting"],
  ["was ended by the allowance",
    { transcript: limitReached, edit: (record) => void (record.harness = "claude-code") }, "no_report", "waiting"],
];
for (const [what, acts, result, task] of cases) {
  test(`orders-13: an attempt that ${what} gets no commit and no proof run, and its task is ${task}`, async (t) => {
    const l = landing(t, { checks: twoChecks });
    await l.station("spiker", ["typecheck", "test"]);
    const ended = await wrapper(l, acts);
    assert.deepEqual(
      [ended.result, ended.task, ended.commits, ended.ran, ended.proofs], [result, task, 0, [], []], printed.join("\n"),
    );
  });
}

test("orders-13: an attempt at its limit of changed lines that reports in time is committed and proved", async (t) => {
  const l = landing(t, { checks: twoChecks });
  await l.station("spiker", ["typecheck", "test"]);
  const ended = await wrapper(l, { transcript: said(passed), lines: [5, 5], edit: limits(10) });
  assert.deepEqual([ended.result, ended.task, ended.commits, ended.ran], ["reported", "passed", 1, ["typecheck", "test"]]);
});

// orders-14

test("orders-14: an implementer step of a one-order feature stops above 1,200 changed lines, and only that", async (t) => {
  const rows: [kind: "whole" | "standalone", role: string, lines: Agent["lines"], result: string][] = [
    ["whole", "builder", [700, 500], "reported"],
    ["whole", "builder", [700, 501], "over_diff"],
    ["whole", "builder", [700, 499, 2], "over_diff"],
    ["whole", "tester-fixer", [700, 501], "reported"],
    ["standalone", "builder", [700, 501], "reported"],
  ];
  for (const [kind, role, lines, result] of rows) {
    const l = landing(t, { checks: { typecheck: {} } }, { kind });
    await l.station(role, ["typecheck"]);
    const ended = await wrapper(l, { transcript: said(passed), lines });
    const passes = result === "reported";
    assert.deepEqual(
      [ended.result, ended.task, ended.commits], [result, passes ? "passed" : "failed", Number(passes)], `${kind} ${role} ${lines}`,
    );
  }
});

// orders-15

const layers = {
  typecheck: { level: "station" }, unit: { level: "station", ...someFiles("unit") },
  integration: { level: "full", ...someFiles("integration") }, lint: { level: "station" },
} as const;
const all = Object.keys(layers);
const [mine, old] = ["cases/mine.txt", "cases/old.txt"];
/** The order adds `mine`, and main has `old`. */
const files = { change: { [mine]: "a" }, main: { [old]: "o" } };
const layered = (t: TestContext, options: Parameters<typeof landing>[2] = {}, checks: object = layers) =>
  landing(t, { layered: true, checks: checks as typeof layers }, { ...files, ...options });
const given = (l: ReturnType<typeof landing>) => launched(l).checks.map(({ name }) => name);

test("orders-15: without layered checks an implementer proves only the typecheck, in a lane too", async (t) => {
  for (const [lane, role] of [[undefined, "builder"], ["docs", "builder"], ["integration", "integration"]] as const) {
    const plain = Object.fromEntries(Object.entries(layers).map(([name, { level: _, ...spec }]) => [name, spec]));
    const l = landing(t, { checks: plain }, { ...files, lane });
    const station = await l.station(role, all);
    assert.deepEqual(given(l), ["typecheck"]);
    await station.check();
    const ended = await wrapper(l, { transcript: said(passed) });
    assert.deepEqual([ended.task, ended.proofs], ["passed", ["typecheck"]]);
  }
});

test("orders-15: with layered checks an implementer also proves the unit files that it adds or edits, or names", async (t) => {
  for (const named of [[], [old]]) {
    const l = layered(t);
    const station = await l.station("builder", all);
    assert.deepEqual(given(l), ["typecheck", "unit"]);
    if (named.length) await station.check("unit", named);
    const ended = await wrapper(l, { transcript: said(passed) });
    assert.equal(ended.task, "passed");
    assert.deepEqual(ended.proofs, ["typecheck", ...[mine, ...named].map((file) => `unit -- ${file}`)]);
  }
  // One that main has and the order edits counts too.
  const edits = layered(t, { change: { [old]: "edited" } });
  await edits.station("builder", all);
  assert.deepEqual((await wrapper(edits, { transcript: said(passed) })).proofs, ["typecheck", `unit -- ${old}`]);
  // A unit file that fails fails the task.
  const l = layered(t);
  await l.station("builder", all);
  l.git.failing.add("unit-files");
  assert.equal((await wrapper(l, { transcript: said(passed) })).task, "failed");
});

test("orders-15: the integration worker gets the integration files instead, and its runs prove nothing", async (t) => {
  for (const level of ["full", "merge"] as const) {
    const l = layered(t, { lane: "integration" }, { ...layers, integration: { ...layers.integration, level } });
    const station = await l.station("integration", all);
    assert.deepEqual(given(l), ["typecheck", "integration"]);
    await station.check();
    await station.check("integration", [old]);
    assert.deepEqual(station.turns.map(([check]) => check), ["typecheck", `integration-files ${mine}`, `integration-files ${old}`]);
    assert.deepEqual(station.turns.map(([, turn]) => turn), [false, true, true]);
    // Not even a failure of them counts at its end.
    l.git.failing.add("integration-files");
    const ended = await wrapper(l, { transcript: said(passed) });
    assert.deepEqual([ended.task, ended.proofs, ended.ran], ["passed", ["typecheck"], []]);
  }
});

test("orders-15: only the role `integration` in the lane `integration` is the integration worker", async (t) => {
  for (const [role, lane, checks] of [
    ["integration", undefined, ["typecheck", "unit"]],
    ["builder", "docs", ["typecheck", "unit", "integration"]],
  ] as const) {
    const l = layered(t, { lane });
    await l.station(role, all);
    assert.deepEqual(given(l), checks);
    assert.equal(launched(l).integrating, undefined);
  }
});

test("orders-15: another implementer in a lane runs only named integration files that its order changes, as no proof", async (t) => {
  const l = layered(t, { lane: "docs" });
  const station = await l.station("builder", all);
  await station.check();
  assert.deepEqual(station.turns.map(([check]) => check), ["typecheck", `unit-files ${mine}`]);
  await assert.rejects(station.check("integration"), /name the files/);
  await assert.rejects(station.check("integration", [old]), /the order has to add or change the file/);
  await assert.rejects(station.check("integration", [mine, old]), /the order has to add or change the file/);
  assert.equal(station.turns.length, 2);
  await station.check("integration", [mine]);
  assert.deepEqual(station.turns.at(-1)![0], `integration-files ${mine}`);

  l.git.failing.add("integration-files");
  const ended = await wrapper(l, { transcript: said(passed) });
  assert.deepEqual([ended.task, ended.proofs], ["passed", ["typecheck", `unit -- ${mine}`]]);

  // One that main has and the order edits may run too.
  const edits = await layered(t, { lane: "docs", change: { [old]: "edited" } }).station("builder", all);
  await edits.check("integration", [old]);
  assert.deepEqual(edits.turns.map(([check]) => check), [`integration-files ${old}`]);
});

test("orders-15: another implementer gets no integration without a lane, without `runFiles`, or if its task lacks it", async (t) => {
  const whole = { ...layers, integration: { level: "full" } };
  for (const [lane, checks, names] of [
    [undefined, layers, all], ["docs", whole, all], ["docs", layers, ["typecheck", "unit"]],
  ] as const) {
    const l = layered(t, { lane }, checks);
    const station = await l.station("builder", [...names]);
    assert.deepEqual(given(l), ["typecheck", "unit"]);
    await assert.rejects(station.check("integration", [mine]), /unknown check "integration"/);
  }
});

test("orders-15: a task of an implementer that names checks but no typecheck does not start", async (t) => {
  for (const [lane, role] of [[undefined, "builder"], ["docs", "builder"], ["integration", "integration"]] as const) {
    for (const isLayered of [false, true]) {
      const l = isLayered ? layered(t, { lane }) : landing(t, { checks: { unit: {}, lint: {} } }, { ...files, lane });
      await assert.rejects(l.station(role, ["unit", "lint"]), /runs only the check "typecheck", and this task has none/);
      assert.deepEqual(l.all("SELECT result, terminal FROM attempts"), [{ result: "not_started", terminal: null }]);
    }
  }
  // One that names no check starts.
  const l = layered(t);
  await l.station("builder", []);
  assert.deepEqual(given(l), []);
});
