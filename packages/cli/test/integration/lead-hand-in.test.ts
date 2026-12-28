// New work orders and the lead: the stand-in foreman and the real pi as lead, against a fake model. An
// order has started once the foreman has been asked about it. Its foreman asks for a worker, but the only one is busy, so every start is queued and the order stays open
// and unstarted. A blocked order would start further runs of the lead.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addTask, createOrder, createRequest, finishRequest, openDb, settleEvent } from "../../src/db.ts";
import type { FeatureDraft } from "../../src/draft.ts";
import { HOME, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, until } from "../env.ts";
import { type Call, fakeModel, withoutPi } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { drained, exited } from "../wait-state.ts";

const files = foremanFactory();
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!.replace("attempts: 2\n", "attempts: 2\n    workers: 1\n");
makeRepo({
  ...files,
  ".factory/workers/lead/worker.md": `---
description: The lead of the test factory.
harness:
  type: pi
  model: fake/fake
---
You are the lead of the test factory.
`,
});
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
const options = { timeout: 120_000 };
/** For a case that runs the lead, which is the real pi. */
const withLead = { ...options, skip: withoutPi };
const database = join(PROJECT_STATE_DIR, "churn.sqlite");

// Holds the only worker without a terminal, with a running task of an order in another repository.
{
  const db = openDb(database);
  const { orderId, eventId } = createOrder(db, {
    factory: "t", repo: join(root, "busy"), slug: "busy", title: "busy", goal: "g", direct: true, definitionHash: "h",
  });
  // So that `churn roster` and `churn reconcile` do not wake it.
  settleEvent(db, eventId);
  addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
  db.prepare("UPDATE tasks SET state = 'running' WHERE order_id = ?").run(orderId);
  db.close();
}

/** Makes the foreman ask for a worker for a new order, which queues the start. */
function queues(slug: string) {
  model.scripts[slug] = (prompt) =>
    prompt.includes("a new work order")
      ? [["add_task", { role: "implementer", brief: "Do it." }], ["start_attempt", { task: 1 }]]
      : [];
}

/** How often the lead has been asked. Its prompts name no work order, so they are under the slug "". */
const asked = () => model.prompts[""]?.length ?? 0;
const started = (slug: string) => model.prompts[slug] !== undefined;

/** The lead's answer: an entry for every order it was asked about. */
function answer(prompt: string, waits: Record<string, string[]> = {}): Call[] {
  const ids = prompt.split("\n").at(-1)!.replace("Answer for these orders: ", "").split(", ");
  return [["set_waits", { orders: ids.map((order) => ({ order, waitsFor: waits[order] ?? [], reason: "A test." })) }]];
}

/** Makes the lead give this answer, but not before the returned function is called. */
function holdLead(waits?: Record<string, string[]>) {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  model.scripts[""] = async (prompt) => {
    await held;
    return answer(prompt, waits);
  };
  return release;
}

// Every slug here starts with "led-", which keeps the wakes of other test files out. A run or a wake that was just
// started holds no lock yet, so the process table is asked.
const idle = () => drained(`main.ts (lead-run (--again )?${repo}$|wake-run t/led-)`);
const starts = (...slugs: string[]) => until(() => slugs.every(started), `${slugs.join(" and ")} to start`);

function file(name: string, text: string) {
  const path = join(root, name);
  writeFileSync(path, text);
  return path;
}

function succeed(args: string[]) {
  const result = churn(args);
  assert.equal(result.status, 0, result.stderr);
}

const order = (slug: string) => {
  queues(slug);
  succeed(["order", "--title", slug, "--goal-file", file(`${slug}.goal`, `The goal of ${slug}.\n`)]);
};

/** Hands in a feature of independent slices, as if the curator had drafted it. */
function handInFeature(...titles: string[]) {
  titles.forEach(queues);
  const feature: FeatureDraft = {
    title: "A feature",
    need: "It is missing.",
    evidence: [],
    decisions: { follows: [], needs_adr: null },
    assumptions: [],
    decided: [],
    slices: titles.map((title, i) => ({
      id: `s${i + 1}`, title, kind: "feat", change: title, outcome: title,
      proof: { check: "inspect", where: "true", shows: "It works." }, touches: [], adds: [], after: [],
    })),
  };
  const db = openDb(database);
  const requestId = createRequest(db, { repo, text: "Add a feature." });
  finishRequest(db, requestId, { kind: "feature", feature });
  db.close();
  succeed(["curate", "hand-in", requestId]);
}

function row(sql: string, ...values: string[]) {
  const db = openDb(database);
  try {
    return { ...db.prepare(sql).get(...values) };
  } finally {
    db.close();
  }
}

test("a single order in an empty queue starts without asking the lead", options, async () => {
  order("led-alone");
  await starts("led-alone");
  await idle();
  assert.equal(asked(), 0);
});

test("handed-in orders start only after the lead has answered, and only those that wait for nothing", withLead, async () => {
  const release = holdLead({ "t/led-three": ["t/led-two"] });
  handInFeature("led-one", "led-two", "led-three");
  await until(() => asked() === 1, "the lead to be asked");

  succeed(["reconcile"]);
  succeed(["say", "t/led-one", "--text-file", file("more", "More.")]);
  await drained("main.ts wake-run t/led-");
  assert.deepEqual(["led-one", "led-two", "led-three"].filter(started), []);

  release();
  await starts("led-one", "led-two");
  await idle();
  assert.equal(asked(), 1);
  assert.equal(started("led-three"), false);
  assert.deepEqual(row("SELECT COUNT(*) AS n FROM events WHERE order_id = ? AND settled_at IS NULL", "t/led-three"), { n: 1 });
});

test("orders handed in during a run of the lead share one further run", withLead, async () => {
  const before = asked();
  const release = holdLead({ "t/led-three": ["t/led-two"] });
  order("led-four");
  await until(() => asked() === before + 1, "the lead to be asked");
  order("led-five");
  order("led-six");
  // The further run drops the wait of the third slice.
  model.scripts[""] = (prompt) => answer(prompt);
  release();

  await starts("led-four", "led-five", "led-six", "led-three");
  await idle();
  assert.equal(asked(), before + 2);
});

test("a run of the lead that fails holds nothing back", withLead, async () => {
  model.scripts[""] = () => "fail";
  order("led-failed");
  await starts("led-failed");
  await idle();
  assert.match(readFileSync(join(PROJECT_STATE_DIR, "lead", "lead.log"), "utf8"), /fake model error/);
});

test("the orders of a killed run of the lead start at the next reconcile", withLead, async () => {
  const before = asked();
  const release = holdLead();
  try {
    order("led-killed");
    await until(() => asked() === before + 1, "the lead to be asked");
    const pid = row("SELECT lead_pid FROM orders WHERE slug = ?", "led-killed").lead_pid as number;
    process.kill(pid, "SIGKILL");
    await exited([pid]);
    await idle();
    assert.equal(started("led-killed"), false);

    succeed(["reconcile"]);
    await starts("led-killed");
    await idle();
  } finally {
    release();
  }
});

test("without a lead, an order starts at once", options, async () => {
  rmSync(join(repo, ".factory/workers/lead"), { recursive: true });
  const before = asked();
  order("led-without");
  assert.deepEqual(row("SELECT lead_pid FROM orders WHERE slug = ?", "led-without"), { lead_pid: null });
  await starts("led-without");
  await idle();
  assert.equal(asked(), before);
});
