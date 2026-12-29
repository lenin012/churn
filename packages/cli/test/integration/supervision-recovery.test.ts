import { configure, makeRepo, repo, root } from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import {
  addRuntimeWait, createOrder, createRequest, type Db, failRequest, finishRequest, linkWork, openDb, packetRows, requestById,
  blockOrder, orderById, requestEntries, settleEvent, setRunner, supervisionDue,
} from "../../src/db.ts";
import { submitDelegated } from "../../src/delegated-intake.ts";
import { currentAuthority } from "../../src/delegated-spend.ts";
import { adjustGrant, issueGrant, pauseGrant, resumeGrant, revokeGrant } from "../../src/delegation.ts";
import { superviseDetached } from "../../src/detach.ts";
import type { OrderDraft, Questions } from "../../src/draft.ts";
import { project } from "../../src/supervision-state.ts";
import { superviseRun } from "../../src/supervision-wake.ts";
import { foremanFactory } from "../foreman-factory.ts";

makeRepo(foremanFactory());
configure(`side: personal\nfactories:\n  - path: ${repo}\ntrees:\n  - path: ${root}\n    accounts: [personal]\n`);

const authority = await currentAuthority(repo, { account: "personal" });
const draft: OrderDraft = {
  title: "Name the error",
  kind: "feat",
  need: "An error has no name.",
  evidence: [],
  outcome: [{ id: "o1", text: "An error has a name." }],
  acceptance: [{ outcome: "o1", check: "test", where: "src/a.test.ts", shows: "the name" }],
  scope: { change: [], add: ["src/a.ts"], leave: [] },
  decisions: { follows: [], needs_adr: null },
  assumptions: [],
  decided: [],
};
type Result = Parameters<typeof finishRequest>[2];
const asks = (question: string, kind: Questions["questions"][number]["kind"] = "public_name"): Result => ({
  kind: "questions",
  questions: [{ field: "outcome.o1", question, kind, options: ["ERR_NEW", "ERR_OTHER"], default: "ERR_NEW", blocks: true }],
});
const minutesLater =(minutes: number) => new Date(Date.now() + minutes * 60_000);

/** Its own state directory, with a grant, and stand-ins for what the run starts. */
function setUp() {
  process.env.CHURN_STATE_DIR = mkdtempSync(join(root, "supervised-"));
  const paths = statePaths(process.env, "t");
  const db = openDb(paths.db);
  const { grantId } = issueGrant(db, authority, "issue", {
    level: "outcome",
    outcome: "errors have names",
    criteria: [{ id: "o1", text: "An error has a name.", check: "test", evidence: "automated" }],
    scope: { paths: ["src/**"], leave: [] },
    actions: ["submit", "answer", "revise", "hand_in", "retry"],
    choices: ["public_name"],
    limits: { retries: 1, concurrent: 9, ceilingMicros: null },
    expiresAt: minutesLater(180).toISOString(),
  });
  const woken: string[] = [];
  const started: string[] = [];
  const stand = {
    wake: (_: unknown, { orderId }: { orderId: string }) => void woken.push(orderId),
    start: (_: unknown, of: Db, id: string) => {
      setRunner(of, id, process.pid);
      started.push(id);
    },
  };
  /** A delegated request with a draft that fits, as the curator's run leaves it. */
  const drafted = (result: Result = { kind: "order", order: draft }) => {
    const requestId = randomUUID();
    submitDelegated({ db, paths, authority, start: stand.start }, { id: randomUUID(), grantId, actor: "assistant" },
      { requestId, text: "name the error" });
    finishRequest(db, requestId, result);
    return requestId;
  };
  return { db, paths, grantId, woken, started, stand, drafted };
}

test("a submitted request goes on to its order by itself, once, also for two runs at once", async () => {
  const { db, woken, stand, drafted } = setUp();
  const requestId = drafted();
  // A run that was killed before its operation committed leaves only the intent.
  project(db, authority.repo);
  assert.equal(supervisionDue(db, authority.repo), true);
  await Promise.all([superviseRun(authority.repo, stand), superviseRun(authority.repo, stand)]);
  assert.equal(requestById(db, requestId).state, "handed_in");
  assert.equal(woken.length, 1);
});

test("a start that was not made after its commit is made once by the next run", async () => {
  const { db, grantId, started, stand } = setUp();
  const requestId = createRequest(db, { repo, text: "x", origin: "external" });
  failRequest(db, requestId, "the disk was full");
  linkWork(db, { subjectId: requestId, repo: authority.repo, kind: "request", grantId, scope: { paths: [], leave: [] } });
  await superviseRun(authority.repo, { ...stand, start: () => { throw new Error("killed"); } });
  assert.equal(requestById(db, requestId).state, "running");
  setRunner(db, requestId, spawnSync("true").pid!);

  await superviseRun(authority.repo, stand);
  await superviseRun(authority.repo, stand);
  assert.deepEqual(started, [requestId]);
  assert.equal(requestEntries(db, requestId).length, 1);
});

test("a stall wakes the order once, and then asks the owner", async () => {
  const { db, grantId, woken, stand } = setUp();
  const { orderId, eventId } = createOrder(db, {
    factory: "t", repo, slug: "a", title: "a", goal: "g", direct: false, definitionHash: "",
  });
  settleEvent(db, eventId);
  linkWork(db, { subjectId: orderId, repo: authority.repo, kind: "order", grantId, scope: { paths: [], leave: [] } });

  const due = minutesLater(31);
  await superviseRun(authority.repo, { ...stand, now: due });
  await superviseRun(authority.repo, { ...stand, now: due });
  assert.deepEqual(woken, [orderId]);
  assert.equal(packetRows(db, authority.repo).length, 0);
  await superviseRun(authority.repo, { ...stand, now: minutesLater(62) });
  assert.deepEqual(woken, [orderId]);
  assert.equal(packetRows(db, authority.repo).length, 1);
});

test("a curator that never settles is sent back up to the retry limit, and then the owner is asked", async () => {
  const reworded = (n: number): Result =>
    ({ kind: "order", order: { ...draft, outcome: [{ id: "o1", text: `Wording ${n}.` }] } });
  for (const result of [reworded, (n: number) => asks(`Which name, time ${n}?`)]) {
    const { db, started, stand, drafted } = setUp();
    const id = drafted(result(1));
    await superviseRun(authority.repo, stand);
    finishRequest(db, id, result(2));
    await superviseRun(authority.repo, stand);
    await superviseRun(authority.repo, stand);
    // The submission, and one retry.
    assert.deepEqual(started, [id, id]);
    assert.equal(requestById(db, id).state, result === reworded ? "drafted" : "asked");
    const packets = packetRows(db, authority.repo);
    assert.equal(packets.length, 1);
    assert.match(JSON.stringify(packets[0]!.body), /its 1 retries are used up/);
  }
});

test("a delegated question without a default is left to the owner", async () => {
  const { db, started, stand, drafted } = setUp();
  const id = drafted({
    kind: "questions",
    questions: [{ field: "outcome.o1", question: "Which name?", kind: "public_name", options: ["ERR_NEW", "ERR_OTHER"], blocks: true }],
  });
  await superviseRun(authority.repo, stand);
  await superviseRun(authority.repo, stand);
  assert.equal(requestById(db, id).state, "asked");
  // The submission only.
  assert.deepEqual(started, [id]);
  const packets = packetRows(db, authority.repo);
  assert.equal(packets.length, 1);
  assert.match(JSON.stringify(packets[0]!.body), /no default/);
});

test("what a pause or a ceiling stopped goes on after the resume or the adjustment, and nothing else does", async () => {
  const { db, grantId, woken, stand, drafted } = setUp();
  const { orderId, eventId } = createOrder(db, {
    factory: "t", repo, slug: "a", title: "a", goal: "g", direct: false, definitionHash: "",
  });
  settleEvent(db, eventId);
  linkWork(db, { subjectId: orderId, repo: authority.repo, kind: "order", grantId, scope: { paths: [], leave: [] } });
  blockOrder(db, orderId, "the grant is paused", undefined, "grant");
  const requestId = drafted();
  const open = () => packetRows(db, authority.repo).filter(({ state }) => state === "open");
  const states = () => [requestById(db, requestId).state, orderById(db, orderId).state];
  const seen = new Set<string>();
  for (const round of [1, 2]) {
    pauseGrant(db, authority, `pause ${round}`, grantId);
    await superviseRun(authority.repo, stand);
    assert.deepEqual(states(), ["drafted", "blocked"]);
    assert.equal(open().length, 2);
    for (const { id } of open()) seen.add(id);
    resumeGrant(db, authority, `resume ${round}`, grantId);
    assert.equal(open().length, 0);
    assert.equal(supervisionDue(db, authority.repo), true);
  }
  // Each pause tells the owner anew.
  assert.equal(seen.size, 4);

  const asked = drafted(asks("Which behavior?", "behavior"));
  const cap = (ceilingMicros: number | null) =>
    adjustGrant(db, authority, `cap ${ceilingMicros}`, grantId, { limits: { retries: 1, concurrent: 9, ceilingMicros } });
  cap(10);
  await superviseRun(authority.repo, stand);
  assert.deepEqual(states(), ["handed_in", "blocked"]);
  assert.equal(open().length, 2);
  cap(null);
  await superviseRun(authority.repo, stand);
  assert.deepEqual(states(), ["handed_in", "open"]);
  assert.equal(woken.at(-1), orderId);
  assert.deepEqual(open().map(({ subjectId }) => subjectId), [asked]);
});

test("nothing starts after a revocation or an expiry", async () => {
  for (const stop of ["revoked", "expired"]) {
    const { db, grantId, woken, stand, drafted } = setUp();
    const requestId = drafted();
    if (stop === "revoked") revokeGrant(db, authority, "revoke", grantId);
    await superviseRun(authority.repo, { ...stand, ...(stop === "expired" && { now: minutesLater(181) }) });
    assert.equal(requestById(db, requestId).state, "drafted", stop);
    assert.deepEqual(woken, [], stop);
  }
});

test("a repository without delegated work starts no run", () => {
  process.env.CHURN_STATE_DIR = mkdtempSync(join(root, "plain-"));
  const paths = statePaths(process.env, "t");
  const db = openDb(paths.db);
  createRequest(db, { repo, text: "x" });
  assert.equal(superviseDetached(db, paths, authority.repo), undefined);
});

test("a repository that waits for a release starts no run, and its work stays due", () => {
  const { db, paths, drafted } = setUp();
  drafted();
  project(db, authority.repo);
  const { orderId } = createOrder(db, {
    factory: "t", repo, slug: "landed", title: "l", goal: "g", direct: true, definitionHash: "",
  });
  addRuntimeWait(db, { repo: authority.repo, orderId, target: "main", commit: "c", reason: "r" });

  assert.equal(superviseDetached(db, paths, authority.repo), undefined);
  assert.equal(supervisionDue(db, authority.repo), true);
});
