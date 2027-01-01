import { churn, CHURN_STATE_DIR, configure, repo, root, until } from "../env.ts";
import {
  blocked, commitOnMain, mainHead, merged, model, options, orderOf, rows, withDb,
} from "../feature-landing-env.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { handInDraft } from "../../src/curate.ts";
import {
  createRequest, type Db, finishRequest, linkWork, nextEvent, openDb, orderHistory, packetRows, releaseWork, requestById,
  requestEntries, requestRevision, requestRows, storeTakenDefaults, workOf,
} from "../../src/db.ts";
import { eventPrompt } from "../../src/prompt.ts";
import { resolveIntent } from "../../src/delegated-blockers.ts";
import { project } from "../../src/supervision-state.ts";
import { compareDraft, handInDelegated, inScope } from "../../src/delegated-hand-in.ts";
import { type By, reviseDelegated } from "../../src/delegated-intake.ts";
import { currentAuthority } from "../../src/delegated-spend.ts";
import {
  confirmAction, type DelegationCode, DelegationError, type GrantInput, issueGrant, revokeGrant,
} from "../../src/delegation.ts";
import type { FeatureDraft, OrderDraft } from "../../src/draft.ts";
import { agentDir } from "../../src/pi.ts";
import { pathsOfRequest } from "../../src/state.ts";
import type { Call } from "../fake.ts";

configure(`side: personal\nfactories:\n  - path: ${repo}\ntrees:\n  - path: ${root}\n    accounts: [personal]\n`);
// With a side, pi has a directory of its own for the account's sign-in.
const agent = agentDir(CHURN_STATE_DIR!, join(root, "sign-in/auth.json"));
copyFileSync(join(CHURN_STATE_DIR!, "pi-agent/models.json"), join(agent, "models.json"));

const authority = await currentAuthority(repo, { account: "personal" });
const criterion = "An error has a name.";
const grantInput: GrantInput = {
  level: "outcome",
  outcome: "errors have names",
  criteria: [{ id: "o1", text: criterion, check: "test", evidence: "automated" }],
  scope: { paths: ["src/**"], leave: ["src/keep/**"] },
  actions: ["hand_in", "revise"],
  choices: [],
  limits: { retries: 1, concurrent: 2, ceilingMicros: null },
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
};
const draft: OrderDraft = {
  title: "Name the error",
  kind: "feat",
  need: "An error has no name.",
  evidence: [],
  outcome: [{ id: "o1", text: "An error has\na name." }],
  acceptance: [{ outcome: "o1", check: "test", where: "src/a.test.ts", shows: "the name" }],
  scope: { change: [], add: ["src/a.ts"], leave: [] },
  decisions: { follows: [], needs_adr: null },
  assumptions: [],
  decided: [],
};

const link = (db: Db, subjectId: string, grantId: string) =>
  linkWork(db, { subjectId, repo: authority.repo, kind: "request", grantId, scope: grantInput.scope });

function setUp(order: OrderDraft = draft) {
  const paths = statePaths({ CHURN_STATE_DIR: mkdtempSync(join(root, "hand-in-")) });
  const db = openDb(paths.db);
  const { grantId } = issueGrant(db, authority, "issue", grantInput);
  const requestId = createRequest(db, { repo, text: "name the error", origin: "external" });
  link(db, requestId, grantId);
  finishRequest(db, requestId, { kind: "order", order });
  const woken: [order: string, grant: string | undefined][] = [];
  const wake = (_: unknown, { orderId }: { orderId: string }) => void woken.push([orderId, workOf(db, orderId)?.grantId]);
  const by = (): By => ({ id: randomUUID(), grantId, actor: "assistant" });
  const revision = () => requestRevision(requestRows(db).find((row) => row.requestId === requestId)!)!;
  const orders = () => db.prepare("SELECT count(*) AS n FROM orders").get()!.n;
  return { db, paths, grantId, requestId, woken, wake, by, revision, orders, intake: { db, paths, authority, wake } };
}

/** The `Hand in:` lines that the foreman of an order is shown, and when its request was handed in. */
function handInOf(db: Db, orderId: string) {
  const prompt = eventPrompt(orderHistory(db, orderId), nextEvent(db, orderId)!, { roles: [], attempts: 3 });
  const lines = prompt.split("\n").filter((line) => line.startsWith("Hand in:"));
  const { at } = db.prepare(
    "SELECT updated_at AS at FROM request_orders JOIN requests USING (request_id) WHERE order_id = ?",
  ).get(orderId)!;
  return { lines, at };
}

const explicitLine = (at: unknown, lane = "default route") =>
  `Hand in: explicit, by the owner, at ${at}; request origin: external; lane: ${lane}`;

const refused = (code: DelegationCode) => (error: unknown) => error instanceof DelegationError && error.code === code;

test("a draft that fits makes its linked order once, and is woken only when linked", async () => {
  const made = setUp();
  const by = made.by();
  const at = { requestId: made.requestId, revision: made.revision() };
  const first = await handInDelegated(made.intake, by, at);
  const again = await handInDelegated(made.intake, by, at);
  assert.equal(made.orders(), 1);
  assert.equal(again.repeated, true);
  assert.deepEqual(again.orders, first.orders);
  assert.deepEqual(made.woken, [[first.orders[0]!.order, made.grantId]]);
  assert.equal(requestById(made.db, made.requestId).state, "handed_in");
  const { lines, at: handedIn } = handInOf(made.db, first.orders[0]!.order);
  assert.deepEqual(lines, [
    `Hand in: by the factory under the owner's grant, not by the owner, at ${handedIn}; ` +
      "request origin: external; lane: default route",
  ]);

  await assert.rejects(handInDelegated(made.intake, by, { ...at, revision: "other" }), refused("replay"));
});

test("no order is made of a draft that does not fit, or at another revision", async () => {
  const drafts: [string, Partial<OrderDraft>][] = [
    ["one more path", { scope: { change: ["docs/a.md"], add: ["src/a.ts"], leave: [] } }],
    ["one more outcome", { outcome: [...draft.outcome, { id: "o2", text: "It is faster." }] }],
    ["a protected path", { scope: { change: [], add: [".factory/config.yaml"], leave: [] } }],
    ["a weaker proof", { acceptance: [{ ...draft.acceptance[0]!, check: "inspect" }] }],
    ["a spike", { kind: "spike" }],
  ];
  for (const [name, changes] of drafts) {
    const made = setUp({ ...draft, ...changes });
    const at = { requestId: made.requestId, revision: made.revision() };
    await assert.rejects(handInDelegated(made.intake, made.by(), at), refused("ineligible"), name);
    assert.equal(made.orders(), 0, name);
    assert.deepEqual(made.woken, [], name);
  }
  const made = setUp();
  const stale = { requestId: made.requestId, revision: "old" };
  await assert.rejects(handInDelegated(made.intake, made.by(), stale), refused("revision"));
  assert.equal(made.orders(), 0);
});

test("a request that the owner took back is not handed in under the grant", async () => {
  const made = setUp();
  releaseWork(made.db, made.requestId);
  const at = { requestId: made.requestId, revision: made.revision() };
  await assert.rejects(handInDelegated(made.intake, made.by(), at), refused("request"));
  assert.equal(made.orders(), 0);
  assert.equal(workOf(made.db, made.requestId), undefined);
  assert.deepEqual(made.woken, []);
});

test("the owner's confirmation hands in the revision they saw, and links nothing", async () => {
  const made = setUp({ ...draft, kind: "spike" });
  const revision = made.revision();
  const { confirmationId } = confirmAction(made.db, authority,
    { action: "hand_in", target: made.requestId, revision, input: null });
  const { orders } = await handInDelegated(made.intake, { id: randomUUID(), confirmationId, actor: "assistant" },
    { requestId: made.requestId, revision });
  assert.deepEqual(made.woken, [[orders[0]!.order, undefined]]);
  const { lines, at } = handInOf(made.db, orders[0]!.order);
  assert.deepEqual(lines, [explicitLine(at)]);
});

test("a reworded criterion is corrected with fixed sentences, and nothing else is", async () => {
  const made = setUp({ ...draft, outcome: [{ id: "o1", text: "Errors are named." }] });
  const started: string[] = [];
  const intake = { ...made.intake, start: (_: unknown, __: unknown, id: string) => void started.push(id) };
  const at = { requestId: made.requestId, revision: made.revision() };
  const by = made.by();
  await reviseDelegated(intake, by, at);
  await reviseDelegated(intake, by, at);
  assert.deepEqual(started, [made.requestId]);
  assert.equal(requestEntries(made.db, made.requestId).at(-1)!.text, [
    `Add an outcome that is this approved criterion, word for word: ${criterion}`,
    "Remove every outcome that is not one of the approved criteria, word for word.",
  ].join("\n"));

  const fitting = setUp();
  await assert.rejects(
    reviseDelegated({ ...fitting.intake, start: intake.start }, fitting.by(),
      { requestId: fitting.requestId, revision: fitting.revision() }),
    refused("ineligible"),
  );
});

test("an ordinary hand-in of an external draft works as before", async () => {
  const made = setUp({ ...draft, kind: "spike" });
  const orders = await handInDraft(made.paths, made.db, made.requestId, { wake: made.wake });
  assert.deepEqual(made.woken, [[orders[0]!.orderId, undefined]]);
});

test("a grant makes no order of a draft that rests on a taken default, and the owner still may", async () => {
  const assumed: OrderDraft = {
    ...draft, assumptions: [{ field: "scope", text: "It goes in src/a.ts.", kind: "placement" }],
  };
  const unseen = setUp(assumed);
  await handInDelegated(unseen.intake, unseen.by(), { requestId: unseen.requestId, revision: unseen.revision() });
  assert.equal(unseen.orders(), 1);

  const made = setUp(assumed);
  storeTakenDefaults(made.db, made.requestId,
    [{ field: "scope", question: "Where?", kind: "placement", default: "src/a.ts", options: ["src/a.ts"], at: "at" }]);
  const revision = made.revision();
  await assert.rejects(handInDelegated(made.intake, made.by(), { requestId: made.requestId, revision }),
    (error: unknown) => refused("ineligible")(error) && /has not seen/.test((error as Error).message));
  assert.equal(made.orders(), 0);
  assert.deepEqual(made.woken, []);

  project(made.db, authority.repo);
  for (const { id } of made.db.prepare("SELECT id FROM intents WHERE state = 'pending'").all()) {
    await resolveIntent({ db: made.db, paths: made.paths, wake: made.wake }, id as string);
  }
  const [packet, ...others] = packetRows(made.db, authority.repo);
  assert.equal(others.length, 0);
  assert.match((packet!.body as { why: { stopped: string } }).why.stopped, /has not seen/);
  assert.equal(made.orders(), 0);

  const { confirmationId } = confirmAction(made.db, authority,
    { action: "hand_in", target: made.requestId, revision, input: null });
  await handInDelegated(made.intake, { id: randomUUID(), confirmationId, actor: "assistant" },
    { requestId: made.requestId, revision });
  assert.equal(made.orders(), 1);
});

/** Runs `run` while the factory declares a lane. */
async function withLane(run: () => Promise<void>) {
  const file = join(repo, ".factory/factory.yaml");
  const without = readFileSync(file, "utf8");
  const lane = `  lanes:
    docs:
      goal: Change the documents.
      blueprint:
        worker: foreman
        start: { to: write }
        stages:
          write: { worker: implementer, prompt: Do it., to: end }
`;
  writeFileSync(file, without.replace("\nblueprint:\n", () => `\n${lane}blueprint:\n`));
  try {
    await run();
  } finally {
    writeFileSync(file, without);
  }
}

const laned: OrderDraft = { ...draft, lane: "docs", lane_reason: "It is a document." };

test("with lanes a grant makes no order, and supervision asks the owner", () => withLane(async () => {
  const made = setUp(laned);
  const at = { requestId: made.requestId, revision: made.revision() };
  await assert.rejects(handInDelegated(made.intake, made.by(), at), refused("ineligible"));

  project(made.db, authority.repo);
  for (const { id } of made.db.prepare("SELECT id FROM intents WHERE state = 'pending'").all()) {
    await resolveIntent({ db: made.db, paths: made.paths, wake: made.wake }, id as string);
  }
  const [packet, ...others] = packetRows(made.db, authority.repo);
  assert.equal(others.length, 0);
  assert.match((packet!.body as { why: { stopped: string } }).why.stopped, /The owner hands in the draft/);
  assert.equal(made.orders(), 0);
  assert.deepEqual(made.woken, []);
}));

test("a confirmation hands in the lane that the owner saw", () => withLane(async () => {
  const made = setUp(laned);
  const revision = made.revision();
  const { confirmationId } = confirmAction(made.db, authority,
    { action: "hand_in", target: made.requestId, revision, input: null });
  const { orders } = await handInDelegated(made.intake, { id: randomUUID(), confirmationId, actor: "assistant" },
    { requestId: made.requestId, revision });
  assert.equal(made.db.prepare("SELECT lane FROM orders WHERE order_id = ?").get(orders[0]!.order)!.lane, "docs");
  const { lines, at } = handInOf(made.db, orders[0]!.order);
  assert.deepEqual(lines, [explicitLine(at, "docs")]);
}));

test("only a confirmation hands in a lane definition, also in a factory without lanes", async () => {
  const lane_definition = {
    operation: "add" as const, lane: "docs", goal: "Write docs.", stages: [], new_roles: [], checks: [], approvals: [],
  };
  const made = setUp({ ...draft, lane_definition });
  const revision = made.revision();
  await assert.rejects(handInDelegated(made.intake, made.by(), { requestId: made.requestId, revision }),
    (error: unknown) => refused("ineligible")(error) && /only the owner hands in/.test((error as Error).message));
  assert.equal(made.orders(), 0);

  const { confirmationId } = confirmAction(made.db, authority,
    { action: "hand_in", target: made.requestId, revision, input: null });
  const { orders } = await handInDelegated(made.intake, { id: randomUUID(), confirmationId, actor: "assistant" },
    { requestId: made.requestId, revision });
  assert.equal(made.db.prepare("SELECT lane FROM orders WHERE order_id = ?").get(orders[0]!.order)!.lane, null);
});

/** A foreman that has the script implemented and reviewed, and then merges. */
function landing(script: string, approved: () => void) {
  let tasks = 0;
  const run = (role: string, lines: string): Call[] => [
    ["add_task", { role, brief: `Do it.\n\nstub:\n${lines}` }],
    ["start_attempt", { task: ++tasks }],
  ];
  return (prompt: string): Call[] => {
    if (prompt.includes("a new work order")) return run("implementer", `${script}\nchurn check\nsay Did it.\\nCOMMIT: feat: deliver the requested change\\nOUTCOME: done`);
    if (prompt.includes("(implementer) ended.")) return run("reviewer", "say OUTCOME: approve");
    if (!prompt.includes("The review approved the change.")) return [];
    approved();
    return [["merge", {}]];
  };
}

/**
 * Hands in an order whose draft adds the file `slug`, under a grant over `paths`, or without a grant. The implementer
 * then does what `script` says, whatever the draft named.
 */
async function deliverOrder(
  slug: string,
  script: string,
  { paths, revoke = false }: { paths?: string[]; revoke?: boolean },
) {
  const order: OrderDraft = {
    ...draft, title: slug, acceptance: [{ ...draft.acceptance[0]!, where: slug }], scope: { change: [], add: [slug], leave: [] },
  };
  const { requestId, grantId } = withDb((db) => {
    const grant = paths && issueGrant(db, authority, slug, { ...grantInput, scope: { paths, leave: [] }, limits: {
      ...grantInput.limits, concurrent: 20,
    } });
    const id = createRequest(db, { repo, text: slug, origin: "external" });
    if (grant) link(db, id, grant.grantId);
    finishRequest(db, id, { kind: "order", order });
    return { requestId: id, grantId: grant?.grantId };
  });
  model.scripts[slug] = landing(script, () => {
    if (revoke) withDb((db) => revokeGrant(db, authority, `revoke ${slug}`, grantId!));
  });

  const at = pathsOfRequest(requestId);
  const db = openDb(at.db);
  try {
    if (!grantId) return void (await handInDraft(at, db, requestId));
    const revision = requestRevision(requestRows(db).find((row) => row.requestId === requestId)!)!;
    await handInDelegated({ db, paths: at, authority }, { id: randomUUID(), grantId, actor: "assistant" },
      { requestId, revision });
  } finally {
    db.close();
  }
}

test("the foreman lands a delegated change within its grant, and an order with no grant", options, async () => {
  await deliverOrder("kept-in", "write kept-in yes", { paths: ["kept-in"] });
  await merged("kept-in");
  assert.equal(mainHead(), orderOf("kept-in").merged_commit);

  await deliverOrder("ungranted", "write ungranted yes\nwrite elsewhere-too yes", {});
  await merged("ungranted");
});

test("a change that leaves the grant waits for the owner, who may land it", options, async () => {
  commitOnMain("old-name");
  commitOnMain("doomed");
  const cases: [slug: string, script: string, paths: string[], reason: RegExp, revoke?: boolean][] = [
    ["wrote-outside", "write wrote-outside yes\nwrite stray yes", ["wrote-outside"], /changes stray outside the grant's paths/],
    ["renamed-out", "churn rm old-name\nwrite renamed-out yes", ["renamed-out"], /changes old-name outside/],
    ["deleted-out", "churn rm doomed\nwrite deleted-out x", ["deleted-out"], /changes doomed outside/],
    ["guarded", "write guarded yes\nwrite guard-one yes", ["guarded", "guard-one"], /changes protected paths guard-one/],
    ["revoked", "write revoked yes", ["revoked"], /is revoked; only the owner merges it/, true],
  ];
  for (const [slug, script, paths, reason, revoke] of cases) {
    const main = mainHead();
    await deliverOrder(slug, script, { paths, revoke });
    await blocked(slug);
    assert.match(orderOf(slug).reason!, reason, slug);
    assert.equal(mainHead(), main, slug);
  }

  const asked = churn(["merge", "t/wrote-outside"]);
  assert.equal(asked.status, 0, asked.stderr);
  await until(() => orderOf("wrote-outside").state === "merged" && !rows("SELECT * FROM merges").length, "the owner's merge");
});

test("a draft is compared with the grant's criteria, paths and proofs", () => {
  assert.equal(inScope("src/a.ts", grantInput.scope), true);
  for (const path of ["src/keep/a.ts", "src/../a.ts", "/src/a.ts", "a.ts", "src/*.ts"]) {
    assert.equal(inScope(path, grantInput.scope), false, path);
  }
  const judge = (changes: Partial<OrderDraft>, protectedPaths: string[] = []) =>
    compareDraft(grantInput, { kind: "order", at: "", order: { ...draft, ...changes } }, protectedPaths).verdict;
  assert.equal(judge({}), "fits");
  assert.equal(judge({}, ["a.ts"]), "owner");
  assert.equal(judge({ outcome: [] }), "correct");
  assert.equal(judge({ decisions: { follows: [], needs_adr: "a store" } }), "owner");
  assert.equal(judge({ decisions: { follows: [], needs_adr: ["a", "b"] } }), "owner");
  assert.equal(judge({ assumptions: [{ field: "title", text: "N", kind: "public_name" }] }), "owner");
  assert.equal(judge({ scope: undefined }), "owner");

  const named = { ...grantInput, criteria: [{ ...grantInput.criteria[0]!, check: "command" as const, text: "`make x` passes." }] };
  const slice = {
    title: "t", kind: "feat" as const, change: "c", outcome: "`make x` passes.", touches: ["src/a.ts"], adds: [], after: [],
  };
  const feature = (where: string) => compareDraft(named, {
    kind: "feature", at: "",
    feature: {
      title: draft.title, need: draft.need, evidence: [], decisions: draft.decisions, assumptions: [], decided: [],
      slices: ["s1", "s2"].map((id) => ({ ...slice, id, proof: { check: "command", where, shows: "s" } })),
    } satisfies FeatureDraft,
  }, []).verdict;
  assert.equal(feature("make x"), "fits");
  assert.equal(feature("make"), "owner");
});
