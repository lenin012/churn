import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { CuratorResult } from "../../src/curator.ts";
import {
  addAnswer, createRequest, failRequest, finishRequest, migrations, nextEvent, openDb, orderHistory, requestById,
  requestRows, setRunner,
} from "../../src/db.ts";
import { featureDraft, orderDraft, withLane } from "../../src/draft.ts";
import { eventPrompt } from "../../src/prompt.ts";
import {
  answered, asking, blocked, blockedOrder, clean, curateNew, draft, ended, handedIn, handIn, list, listed, model,
  newestOrder, noSecondRun, orderCount, prompts, proposing, rows, runEnded, said, say, settled, sliced, submit,
} from "../curate-env.ts";
import { configure, repo, root, churn, until } from "../env.ts";

/** The one `Hand in:` line of a foreman prompt. */
function handInOf(prompt: string): string {
  const lines = prompt.split("\n").filter((line) => line.startsWith("Hand in:"));
  assert.equal(lines.length, 1, prompt);
  return lines[0]!;
}

const handedInAt = (id: string) => rows("SELECT updated_at AS at FROM requests WHERE request_id = ?", id)[0].at;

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
  assert.deepEqual(requestById(db, id), {
    requestId: id, repo, text: "make it faster", state: "running", origin: "owner", assumeDefaults: false,
  });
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

test("--external and --assume-defaults are refused by every other command, which then does nothing", async () => {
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
    for (const flag of ["--external", "--assume-defaults"]) {
      const result = churn([...args, flag]);
      assert.equal(result.status, 1, `${args.join(" ")} ${flag}`);
      assert.match(result.stderr, /^usage:/, `${args.join(" ")} ${flag}`);
      assert.equal(result.stdout, "");
    }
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

test("each curator run of a request with no order keeps its own row, with NULL for what it did not say", async () => {
  const usage = { input: 5, cacheRead: 6, cacheWrite: 7, output: 8, cacheWrite1h: 3 };
  const id = submit({ ...asking, message: { model: "m", usage } });
  await ended(id);
  await runEnded(id);
  const stored = () =>
    rows(
      `SELECT kind, order_id, model, model_calls, input_tokens, cache_read_tokens, cache_creation_tokens, output_tokens,
         cache_creation_5m_tokens, cache_creation_1h_tokens FROM pi_runs WHERE request_id = ? ORDER BY rowid`,
      id,
    );
  const first = {
    kind: "curator", order_id: null, model: "m", model_calls: 1, input_tokens: 5, cache_read_tokens: 6,
    cache_creation_tokens: 7, output_tokens: 8, cache_creation_5m_tokens: 4, cache_creation_1h_tokens: 3,
  };
  assert.deepEqual(stored(), [first]);

  await answered(id, "43", asking);
  await runEnded(id);
  assert.deepEqual(stored(), [first, {
    kind: "curator", order_id: null, model: null, model_calls: 1, input_tokens: null, cache_read_tokens: null,
    cache_creation_tokens: null, output_tokens: null, cache_creation_5m_tokens: null, cache_creation_1h_tokens: null,
  }]);
});

test("a curator run keeps its last feedback under its recorded run, and out of the request and the next prompt", async () => {
  const noting = [["feedback", { text: "WISH: first-note" }], ["feedback", { text: "WISH: second-note" }]];
  const id = submit({ calls: [...noting, ...asking.calls] });
  assert.equal((await ended(id)).state, "asked");
  await runEnded(id);
  const [run, ...others] = rows("SELECT run_id FROM pi_runs WHERE request_id = ?", id);
  assert.deepEqual(others, []);
  const stored = () => rows("SELECT repo, role, run_id, order_id, request_id, note FROM feedback_notes");
  const kept = [{ repo, role: "curator", run_id: run.run_id, order_id: null, request_id: id, note: "WISH: second-note" }];
  assert.deepEqual(stored(), kept);

  const request = await answered(id, "43", proposing(draft));
  assert.equal(request.state, "drafted");
  assert.doesNotMatch(JSON.stringify(request.entries), /(first|second)-note/);
  assert.equal(prompts(id).length, 2);
  assert.doesNotMatch(prompts(id)[1]!, /(first|second)-note/);
  assert.deepEqual(stored(), kept);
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
  const { order, slug } = orders[0]!;
  await blocked(slug);
  const explicit =
    `Hand in: explicit, by the owner, at ${handedInAt(id)}; request origin: external; lane: default route`;
  assert.equal(handInOf(model.prompts[slug]![0]!), explicit);

  assert.deepEqual(handIn(id), []);
  assert.equal(say(order, "Go on.").status, 0);
  await until(() => model.prompts[slug]!.length === 2, `a second prompt for ${slug}`);
  await blocked(slug);
  assert.equal(handInOf(model.prompts[slug]![1]!), explicit);

  const own = submit(proposing(clean));
  await handedIn(own);
  assert.equal(listed(own).origin, "owner");
  assert.equal(orderCount(), before + 2);
  const made = newestOrder().slug;
  await blocked(made);
  assert.equal(
    handInOf(model.prompts[made]![0]!),
    `Hand in: automatic, as a clean draft of the owner's own request, at ${handedInAt(own)}; ` +
      "request origin: owner; lane: default route",
  );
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

/** The rows with only the columns of `like`, so a column that a later migration adds changes nothing. */
const pick = (from: Record<string, unknown>[], like: object) =>
  from.map((row) => Object.fromEntries(Object.keys(like).map((column) => [column, row[column]])));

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
  const added = { origin: "owner", lane: null, runner_started: null, assume_defaults: 0, taken_defaults: "[]" };
  assert.deepEqual(pick(after.requests, before.requests[0]!), before.requests);
  assert.deepEqual(pick(after.entries, before.entries[0]!), before.entries);
  assert.deepEqual(pick(after.requests, added), before.requests.map(() => added));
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

test("every order of a handed in feature shows the same Hand in line", async () => {
  const id = submit({ calls: [["propose_feature", sliced]] }, "--external");
  await settled(id);
  const orders = handIn(id);
  assert.equal(orders.length, 2);
  for (const { slug } of orders) await blocked(slug);
  const line = `Hand in: explicit, by the owner, at ${handedInAt(id)}; request origin: external; lane: default route`;
  assert.deepEqual(orders.map(({ slug }) => handInOf(model.prompts[slug]![0]!)), [line, line]);
});

test("an order that the owner creates shows that it needed no Hand in, and separately how it runs", async () => {
  const file = join(root, "goal.txt");
  writeFileSync(file, "Do it.");
  const result = churn(["order", "--title", "owner made", "--goal-file", file]);
  assert.equal(result.status, 0, result.stderr);
  const { order, slug } = JSON.parse(result.stdout);
  await blocked(slug);
  const [{ at }] = rows("SELECT created_at AS at FROM events WHERE order_id = ? AND kind = 'input'", order);
  const prompt = model.prompts[slug]![0]!;
  assert.equal(
    handInOf(prompt),
    `Hand in: none needed, the owner created this order directly at ${at}; lane: default route`,
  );
  assert.match(prompt, /^Direct: no$/m);
});

test("an order from before Hand in was recorded does not say who made it", () => {
  const path = join(root, "before-provenance.sqlite");
  const version = migrations.findIndex((migration) => migration.includes("ADD COLUMN lane"));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, version)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(version);
  old.prepare("INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("done", repo, "text", "handed_in", null, 1, "created", "handed in at", "owner");
  for (const slug of ["linked", "unlinked"]) {
    old.prepare(
      `INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
       VALUES (?, 't', ?, ?, 't', 'g', 'open', ?, 'h', 'created', 'created')`,
    ).run(`t/${slug}`, repo, slug, `churn/${slug}`);
    old.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES (?, ?, 'input', ?, 'created')")
      .run(`input:${slug}`, `t/${slug}`, JSON.stringify({ text: "g", direct: false }));
  }
  old.prepare("INSERT INTO request_orders (order_id, request_id) VALUES ('t/linked', 'done')").run();
  old.close();

  const migrated = openDb(path);
  const lines = ["t/linked", "t/unlinked"].map((id) =>
    handInOf(eventPrompt(orderHistory(migrated, id), nextEvent(migrated, id)!, { roles: [], attempts: 3 })));
  migrated.close();
  assert.deepEqual(lines, [
    "Hand in: done at handed in at, actor unknown (not recorded); request origin: owner; lane: default route",
    "Hand in: not recorded for this order; lane: default route",
  ]);
});

test("a factory with no curator refuses a request and stores nothing", () => {
  const before = list().length;
  rmSync(join(repo, ".factory/workers/curator"), { recursive: true });
  const result = curateNew({ calls: [] });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.factory\/workers\/curator\/worker\.md/);
  assert.equal(list().length, before);
});
