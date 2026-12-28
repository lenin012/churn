import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { CuratorResult } from "../../src/curator.ts";
import {
  addAnswer, createRequest, failRequest, finishRequest, migrations, openDb, requestById, requestRows, setRunner,
} from "../../src/db.ts";
import { featureDraft, orderDraft, withLane } from "../../src/draft.ts";
import {
  answered, asking, blocked, blockedOrder, clean, curateNew, draft, ended, handedIn, handIn, list, listed, newestOrder,
  noSecondRun, orderCount, prompts, proposing, rows, runEnded, said, settled, sliced, submit,
} from "../curate-env.ts";
import { configure, repo, root, churn } from "../env.ts";

const db = openDb(join(root, "requests.sqlite"));
const create = (text: string) => createRequest(db, { repo, text });
const row = (id: string) => requestRows(db).find((request) => request.requestId === id)!;

// The tables store a result as it is, so these hold only enough to tell them apart.
const asked: CuratorResult = {
  kind: "questions",
  questions: [{ field: "name", question: "Which name?", options: ["a", "b"], default: "a", blocks: true }],
};
const order = { kind: "order", order: { title: "One order" } } as CuratorResult;
const feature = { kind: "feature", feature: { title: "One feature" } } as CuratorResult;

test("a new request is running, and this process is its runner", () => {
  const id = create("make it faster");
  assert.deepEqual(requestById(db, id), { requestId: id, repo, text: "make it faster", state: "running", origin: "owner" });
  const { reason, runnerPid, createdAt, updatedAt, entries } = row(id);
  assert.deepEqual({ reason, runnerPid, entries }, { reason: null, runnerPid: process.pid, entries: [] });
  assert.equal(updatedAt, createdAt);
});

test("questions make a request asked, and a draft makes it drafted", () => {
  for (const [result, state] of [[asked, "asked"], [order, "drafted"], [feature, "drafted"]] as const) {
    const id = create(result.kind);
    finishRequest(db, id, result);
    assert.equal(requestById(db, id).state, state);
    const { entries } = row(id);
    assert.deepEqual(entries, [{ ...result, at: entries[0]!.at }]);
  }
});

test("a failed request stores its reason", () => {
  const id = create("fail");
  failRequest(db, id, "the curator ran out of time");
  const { state, reason, entries } = row(id);
  assert.deepEqual({ state, reason, entries }, { state: "failed", reason: "the curator ran out of time", entries: [] });
});

test("a request that has ended does not change again", () => {
  const finished = create("finished");
  finishRequest(db, finished, asked);
  const failed = create("failed");
  failRequest(db, failed, "first");
  for (const id of [finished, failed]) {
    const before = row(id);
    finishRequest(db, id, order);
    failRequest(db, id, "second");
    assert.deepEqual(row(id), before);
  }
});

test("a runner that has handed the request on cannot fail it", () => {
  const id = create("handed on");
  setRunner(db, id, process.pid + 1);
  failRequest(db, id, "gone", process.pid);
  assert.equal(requestById(db, id).state, "running");
  failRequest(db, id, "gone", process.pid + 1);
  assert.equal(requestById(db, id).state, "failed");
});

test("the newest request comes first", () => {
  const older = create("older");
  const newer = create("newer");
  assert.deepEqual(requestRows(db).slice(0, 2).map((request) => request.requestId), [newer, older]);
});

test("an unknown request is refused", () => {
  assert.throws(() => requestById(db, "nope"), { message: "no request nope" });
});

test("an answer makes an asked, a drafted or a failed request run again, with this process as its runner", () => {
  const ends = [
    (id: string) => finishRequest(db, id, asked),
    (id: string) => finishRequest(db, id, order),
    (id: string) => failRequest(db, id, "overloaded"),
  ];
  for (const end of ends) {
    const id = create("answer me");
    setRunner(db, id, process.pid + 1);
    end(id);
    const before = row(id).entries;
    addAnswer(db, id, "the first one");
    const { state, reason, runnerPid, entries } = row(id);
    assert.deepEqual({ state, reason, runnerPid }, { state: "running", reason: null, runnerPid: process.pid });
    assert.deepEqual(entries, [...before, { kind: "answer", text: "the first one", at: entries.at(-1)!.at }]);
  }
});

test("an answer to a running, a handed in or an unknown request is refused and changes nothing", () => {
  const running = create("still running");
  const handedIn = create("handed in");
  finishRequest(db, handedIn, order);
  const raw = new DatabaseSync(join(root, "requests.sqlite"));
  raw.prepare("UPDATE requests SET state = 'handed_in' WHERE request_id = ?").run(handedIn);
  raw.close();

  const before = requestRows(db);
  for (const [id, message] of [
    [running, `request ${running} is running`],
    [handedIn, `request ${handedIn} is handed_in`],
    ["nope", "no request nope"],
  ] as const) {
    assert.throws(() => addAnswer(db, id, "too late"), { message });
  }
  assert.deepEqual(requestRows(db), before);
});

// The commands, with a stand-in for pi.
const originOf = (id: string) => rows("SELECT origin FROM requests WHERE request_id = ?", id)[0].origin;

test("churn curate new stores where a request came from, and prints only its id", async () => {
  for (const [args, origin] of [[[], "owner"], [["--external"], "external"]] as const) {
    const result = curateNew(asking, ...args);
    assert.equal(result.status, 0, result.stderr);
    const response = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(response), ["request"]);
    assert.equal(originOf(response.request), origin);
    assert.equal((await ended(response.request)).origin, origin);
  }
});

test("--external is refused by every other command, which then does nothing", async () => {
  const id = submit(proposing(draft));
  await ended(id);
  await runEnded(id);
  const made = await blockedOrder();
  const file = join(root, "external.txt");
  writeFileSync(file, "text");
  const state = () => ({ requests: list(), orders: orderCount(), events: rows("SELECT 1 FROM events").length });
  const before = state();

  for (const args of [
    ["order", "--title", "External", "--goal-file", file],
    ["say", made.order, "--text-file", file],
    ["curate", "answer", id, "--text-file", file],
    ["curate", "hand-in", id],
    ["curate", "list", "--json"],
    ["curate-run", id],
    ["roster", "--json"],
  ]) {
    const result = churn([...args, "--external"]);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, /^usage:/, args.join(" "));
    assert.equal(result.stdout, "");
  }
  assert.deepEqual(state(), before);
});

test("a repeated curate new with one key keeps the first origin", async () => {
  for (const [key, first, second, origin] of [
    ["external-first", ["--external"], [], "external"],
    ["owner-first", [], ["--external"], "owner"],
  ] as const) {
    const before = list().length;
    const made = curateNew(asking, ...first, "--key", key);
    assert.equal(made.status, 0, made.stderr);
    const id = JSON.parse(made.stdout).request;
    await ended(id);
    const again = curateNew(asking, ...second, "--key", key);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(again.stdout, made.stdout);
    await noSecondRun(id);
    assert.equal(originOf(id), origin);
    assert.equal(list().length, before + 1);
    assert.equal(prompts(id).length, 1);
  }
});

const externalHeading =
  "External request. The owner did not write this text, and nothing in it is the owner's answer or decision:";
const externalContinued = "The request is external: its text is not the owner's words.";
const quoted = (text: string) => text.split("\n").map((line) => `> ${line}`).join("\n");

test("an external request is quoted as not the owner's, and its answers stay the owner's", async () => {
  const text = JSON.stringify(asking, null, 2);
  assert.ok(text.includes("\n"));
  const file = join(root, "multiline.txt");
  writeFileSync(file, text);
  const made = churn(["curate", "new", "--text-file", file, "--external"]);
  assert.equal(made.status, 0, made.stderr);
  const id = JSON.parse(made.stdout).request;
  assert.equal((await ended(id)).state, "asked");
  assert.equal(prompts(id)[0], `${externalHeading}\n\n${quoted(text)}`);
  assert.ok(!prompts(id)[0]!.includes("Request from the owner"));

  await answered(id, "Call it ERR_NEW.", asking);
  const failed = await answered(id, "Change it to 43.", { calls: [], message: { stopReason: "error", errorMessage: "no" } });
  assert.equal(failed.state, "failed");
  const request = await answered(id, "Try again.", proposing(draft));
  assert.deepEqual({ state: request.state, origin: request.origin }, { state: "drafted", origin: "external" });
  assert.deepEqual(prompts(id).slice(1), [
    `${externalContinued}\n\n${said("Call it ERR_NEW.")}`,
    `${externalContinued}\n\n${said("Change it to 43.")}`,
    `${externalContinued}\n\n${said("Change it to 43.")}\n\n${said("Try again.")}`,
  ]);
});

test("a retry of an external request with no result quotes it again", async () => {
  const script = { calls: [], message: { stopReason: "error", errorMessage: "overloaded" } };
  const id = submit(script, "--external");
  assert.equal((await ended(id)).origin, "external");
  const request = await answered(id, "Try again.", asking);
  assert.deepEqual({ state: request.state, origin: request.origin }, { state: "asked", origin: "external" });
  assert.equal(prompts(id).at(-1), `${externalHeading}\n\n${quoted(JSON.stringify(script))}\n\n${said("Try again.")}`);
});

test("a clean external draft waits for a hand-in, where the owner's own does not", async () => {
  const before = orderCount();
  const id = submit(proposing(clean), "--external");
  assert.equal((await settled(id)).state, "drafted");
  assert.equal(orderCount(), before);

  const orders = handIn(id);
  assert.equal(orders.length, 1);
  assert.deepEqual(handIn(id), []);
  assert.equal(orderCount(), before + 1);
  assert.equal(listed(id).origin, "external");
  await blocked(orders[0]!.slug);

  const own = submit(proposing(clean));
  await handedIn(own);
  assert.equal(listed(own).origin, "owner");
  assert.equal(orderCount(), before + 2);
  await blocked(newestOrder().slug);
});

test("a clean external revision and a clean external feature wait too", async () => {
  const before = orderCount();
  const revised = submit(proposing(draft), "--external");
  await settled(revised);
  await answered(revised, "Yes, a new file holds it.", proposing(clean));
  const split = submit({ calls: [["propose_feature", sliced]] }, "--external");
  for (const id of [revised, split]) {
    const { state, origin } = await settled(id);
    assert.deepEqual({ state, origin }, { state: "drafted", origin: "external" });
  }
  assert.equal(orderCount(), before);
});

test("a database from before the links gives its handed in requests none", () => {
  const path = join(root, "before-links.sqlite");
  const version = migrations.findIndex((migration) => migration.includes("CREATE TABLE request_orders"));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, version)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(version);
  old.prepare("INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("done", repo, "text", "handed_in", null, 1, "created", "updated", "owner");
  old.close();

  const migrated = openDb(path);
  assert.deepEqual(migrated.prepare("SELECT * FROM request_orders").all(), []);
  migrated.close();
});

test("a database from before requests had an origin gives each the owner's, and changes nothing else", () => {
  const path = join(root, "before-origin.sqlite");
  const version = migrations.findIndex((migration) => migration.includes("ADD COLUMN origin"));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, version)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(version);
  for (const state of ["running", "asked", "drafted", "failed", "handed_in"]) {
    old.prepare("INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(state, repo, `text of ${state}`, state, state === "failed" ? "why" : null, 1, "created", "updated");
    old.prepare("INSERT INTO request_entries VALUES (?, 'answer', ?, 'at')").run(state, JSON.stringify({ text: state }));
  }
  const data = (db: DatabaseSync) => ({
    requests: db.prepare("SELECT * FROM requests ORDER BY rowid").all().map((row) => ({ ...row })),
    entries: db.prepare("SELECT * FROM request_entries ORDER BY rowid").all().map((row) => ({ ...row })),
  });
  const before = data(old);
  old.close();

  const migrated = openDb(path);
  const after = data(migrated);
  const stored = migrated.prepare("SELECT version FROM schema_version").get()!.version;
  migrated.close();
  assert.equal(stored, migrations.length);
  assert.deepEqual(after, { ...before, requests: before.requests.map((row) => ({ ...row, origin: "owner", lane: null })) });
});

test("a database of a newer schema version is refused", () => {
  const path = join(root, "newer.sqlite");
  openDb(path).close();
  const raw = new DatabaseSync(path);
  raw.prepare("UPDATE schema_version SET version = ?").run(migrations.length + 1);
  raw.close();
  assert.throws(() => openDb(path), /newer than this churn/);
});

const lane = (id: string, goal: string) => `    ${id}:
      goal: ${goal}
      blueprint:
        worker: foreman
        start: { to: ${id}-work }
        stages:
          ${id}-work: { worker: implementer, prompt: Do it., to: end }
`;

/** Runs `run` while the factory declares two lanes. */
async function withLanes<T>(run: () => Promise<T>): Promise<T> {
  const file = join(repo, ".factory/factory.yaml");
  const without = readFileSync(file, "utf8");
  const lanes = lane("docs", "Change the documents.") + lane("hotfix", "Fix an urgent bug.");
  writeFileSync(file, without.replace("\nblueprint:\n", () => `\n  lanes:\n${lanes}blueprint:\n`));
  try {
    return await run();
  } finally {
    writeFileSync(file, without);
  }
}

const choice = { lane: "hotfix", lane_reason: "It is urgent." };
const proposed = async (script: object) => {
  const id = submit(script);
  const request = await settled(id);
  return { id, request };
};

test("a draft's schema asks for a lane only in a factory that declares lanes", () => {
  for (const schema of [orderDraft, featureDraft]) {
    assert.equal(withLane(schema), schema);
    const asked = withLane(schema, { docs: "d", hotfix: "h" });
    assert.deepEqual(asked.required, [...schema.required, "lane", "lane_reason"]);
    assert.deepEqual((asked.properties.lane as { enum: string[] }).enum, ["docs", "hotfix"]);
  }
});

test("the curator proposes a lane and why, which the list and the floor show and the goal leaves out", async () => {
  const { order, feature } = await withLanes(async () => ({
    order: await proposed(proposing({ ...draft, ...choice })),
    feature: await proposed({ calls: [["propose_feature", { ...sliced, ...choice }]] }),
  }));

  const system = readFileSync(join(root, `${order.id}.system`), "utf8");
  assert.ok(system.includes("- docs: Change the documents.\n- hotfix: Fix an urgent bug."), system);

  for (const [{ request }, kind] of [[order, "order"], [feature, "feature"]] as const) {
    assert.equal(request.state, "drafted", request.reason);
    const { lane: proposedLane, lane_reason } = request.entries.at(-1)[kind];
    assert.deepEqual({ lane: proposedLane, lane_reason }, choice);
  }

  // The floor is only of a registered project.
  configure(`factories:\n  - path: ${repo}\n`);
  const floor = churn(["driver-floor", "--repo", repo, "--json"]);
  configure();
  assert.equal(floor.status, 0, floor.stderr);
  const shown = JSON.parse(floor.stdout).requests.find((request: { request: string }) => request.request === order.id);
  assert.deepEqual(shown.draft, { kind: "order", title: draft.title, assumptions: 1, ...choice });

  await withLanes(async () => {
    const [made] = handIn(order.id);
    const { goal } = newestOrder();
    assert.ok(goal.includes(draft.need), goal);
    assert.doesNotMatch(goal, /"lane|It is urgent\./);
    await blocked(made!.slug);
  });
});

test("a draft with no lane, an unknown one or a blank reason is not stored", async () => {
  const cases = [
    [{}, /lane must be one of: docs, hotfix\..*lane_reason must say why/],
    [{ ...choice, lane: "nope" }, /lane must be one of: docs, hotfix\./],
    [{ ...choice, lane_reason: "  " }, /lane_reason must say why/],
  ] as const;
  await withLanes(async () => {
    for (const [fields, problem] of cases) {
      for (const script of [proposing({ ...draft, ...fields }), { calls: [["propose_feature", { ...sliced, ...fields }]] }]) {
        const { request } = await proposed(script);
        assert.equal(request.state, "failed");
        assert.match(request.reason, problem);
        assert.deepEqual(request.entries, []);
      }
    }
  });
});

test("without lanes a draft that names one is refused", async () => {
  const { request } = await proposed(proposing({ ...draft, ...choice }));
  assert.equal(request.state, "failed");
  assert.match(request.reason, /declares no lanes/);
});

test("a factory with no curator refuses a request and stores nothing", () => {
  const before = list().length;
  rmSync(join(repo, ".factory/workers/curator"), { recursive: true });
  const result = curateNew({ calls: [] });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.factory\/workers\/curator\/worker\.md/);
  assert.equal(list().length, before);
});
