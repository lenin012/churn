import { configure, repo, root } from "../env.ts";
import { commitOnMain } from "../feature-landing-env.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { CheckSpec } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import {
  createOrder, createRequest, discardRequest, fileProof, finishRequest, grantById, linkWork, openDb, operationById,
  pendingIntents, requestById, requestEntries, requestRevision, requestRows, setMerged,
} from "../../src/db.ts";
import { resolveIntent } from "../../src/delegated-blockers.ts";
import { handInDelegated } from "../../src/delegated-hand-in.ts";
import { checksOfLandings, delegatedReport, followUpId, repairableCriterion } from "../../src/delegated-report.ts";
import { currentAuthority } from "../../src/delegated-spend.ts";
import { type GrantInput, issueGrant } from "../../src/delegation.ts";
import type { OrderDraft } from "../../src/draft.ts";
import { project } from "../../src/supervision-state.ts";

configure(`side: personal\nfactories:\n  - path: ${repo}\ntrees:\n  - path: ${root}\n    accounts: [personal]\n`);

const authority = await currentAuthority(repo, { account: "personal" });
mkdirSync(join(repo, "src"), { recursive: true });
const commit = commitOnMain("src/a.test.ts");

const checks: Record<string, CheckSpec> = {
  test: { run: "t", timeoutMinutes: 1, required: true, runFiles: { run: "t", files: "**/*.test.ts" } },
};
const checksOf = () => checks;

const grantInput: GrantInput = {
  level: "outcome",
  outcome: "errors have names",
  criteria: [
    { id: "o1", text: "An error has a name.", check: "test", evidence: "automated" },
    { id: "o2", text: "The name is readable.", check: "test", evidence: "visual" },
  ],
  scope: { paths: ["src/**"], leave: [] },
  actions: ["submit", "hand_in"],
  choices: [],
  limits: { retries: 1, concurrent: 2, ceilingMicros: null },
  expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
};
const draft: OrderDraft = {
  title: "Name the error",
  kind: "feat",
  need: "PRIVATE-NEED",
  evidence: [],
  outcome: grantInput.criteria.map(({ id, text }) => ({ id, text })),
  acceptance: grantInput.criteria.map(({ id }) => ({ outcome: id, check: "test", where: "src/a.test.ts", shows: "it" })),
  scope: { change: [], add: ["src/a.ts"], leave: [] },
  decisions: { follows: [], needs_adr: null },
  assumptions: [],
  decided: [],
};

async function setUp() {
  const paths = statePaths({ CHURN_STATE_DIR: mkdtempSync(join(root, "report-")) });
  const db = openDb(paths.db);
  const { grantId } = issueGrant(db, authority, "issue", grantInput);
  const requestId = createRequest(db, { repo, text: "PRIVATE-TEXT", origin: "external" });
  linkWork(db, { subjectId: requestId, repo: authority.repo, kind: "request", grantId, scope: grantInput.scope });
  finishRequest(db, requestId, { kind: "order", order: draft });
  const revision = requestRevision(requestRows(db)[0]!)!;
  const { orders } = await handInDelegated({ db, paths, authority, wake: () => {} },
    { id: randomUUID(), grantId, actor: "assistant" }, { requestId, revision });
  const orderId = orders[0]!.order;
  const report = (now = new Date()) => delegatedReport(db, authority.repo, now, checksOf).grants[0]!;
  /** The order of a later slice of the same request. */
  const later = () => {
    const { orderId: id } = createOrder(db, {
      factory: "t", repo, slug: "later", title: "later", goal: "g", direct: false, definitionHash: "",
    });
    linkWork(db, { subjectId: id, repo: authority.repo, kind: "order", grantId, scope: grantInput.scope });
    db.prepare("INSERT INTO request_orders (order_id, request_id) VALUES (?, ?)").run(id, requestId);
    return id;
  };
  const started: string[] = [];
  /** One run of supervision. Returns the follow-up request, if there is one. */
  const supervise = async () => {
    project(db, authority.repo);
    const start = (_: unknown, __: unknown, id: string) => void started.push(id);
    for (const id of pendingIntents(db, authority.repo)) await resolveIntent({ db, paths, wake: () => {}, start }, id);
    return operationById(db, authority.repo, followUpId(grantId))?.target;
  };
  return { db, grantId, orderId, later, report, started, supervise };
}

/** A finished task, and the merge's passed proofs on `at`, one of each check that the factory requires. */
function prove(db: ReturnType<typeof openDb>, orderId: string, at: string) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
     VALUES ('task', ?, 1, 'implementer', 'b', 'passed', '["test"]', ?, ?)`,
  ).run(orderId, now, now);
  db.prepare(
    `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at, ended_at)
     VALUES ('attempt', ?, 'task', 1, '/run', 'reported', 1, ?, ?)`,
  ).run(orderId, now, now);
  db.prepare(
    `INSERT INTO proofs (order_id, name, commit_sha, task_id, attempt_id, command, exit_code, passed, timed_out, log_path,
       output_sha256, ran_at) SELECT ?, value, ?, 'task', 'attempt', 't', 0, 1, 0, '/merge/test.log', 'h', ?
     FROM json_each('["install", "typecheck", "test"]')`,
  ).run(orderId, at, now);
}

test("a proof on the landed commit verifies a criterion, and a visual one stays unverified", async () => {
  const made = await setUp();
  prove(made.db, made.orderId, commit);
  setMerged(made.db, made.orderId, commit);
  project(made.db, authority.repo);
  project(made.db, authority.repo);

  const found = made.report();
  assert.equal(found.ceiling, null);
  assert.equal(found.result, "landed, with unverified criteria");
  assert.deepEqual(found.work[0]!.criteria, [
    { criterion: "o1", status: "verified" },
    { criterion: "o2", status: "unverified", reason: "no visual or interaction evidence" },
  ]);
  const landed = found.milestones.filter(({ name }) => name === "landed");
  assert.equal(landed.length, 1);
  assert.equal(found.milestones.filter(({ name, subject }) => name === "built" && subject === made.orderId).length, 1);
  assert.doesNotMatch(JSON.stringify(found), /PRIVATE/);
});

test("a passed proof on another commit does not verify", async () => {
  const made = await setUp();
  prove(made.db, made.orderId, "0".repeat(40));
  setMerged(made.db, made.orderId, commit);
  assert.equal(made.report().work[0]!.criteria![0]!.status, "unverified");
});

test("a merge's proof of one file of a full check verifies a criterion, and no other proof does", async () => {
  const made = await setUp();
  prove(made.db, made.orderId, commit);
  setMerged(made.db, made.orderId, commit);
  const test: CheckSpec = { run: "t", timeoutMinutes: 1, required: true };
  const slow: CheckSpec = { ...test, run: "s", level: "full", runFiles: { run: "s", files: "**/*.test.ts" } };
  let declared: Record<string, CheckSpec> = { test, slow };
  const judged = () =>
    delegatedReport(made.db, authority.repo, new Date(), () => declared).grants[0]!.work[0]!.criteria![0];
  const reason = "no passed check is known to run src/a.test.ts";
  const unverified = { criterion: "o1", status: "unverified", reason };
  const insert = ({ file = "src/a.test.ts", at = commit, passed = 1, log = "/merge/slow.log" } = {}) =>
    made.db.prepare(
      `INSERT INTO proofs (order_id, name, commit_sha, task_id, attempt_id, command, exit_code, passed, timed_out,
         log_path, output_sha256, ran_at) VALUES (?, ?, ?, 'task', 'attempt', 's', 0, ?, 0, ?, 'h', ?)`,
    ).run(made.orderId, fileProof("slow", file), at, passed, log, new Date().toISOString());

  assert.deepEqual(judged(), unverified);
  for (const wrong of [{ passed: 0 }, { file: "src/b.test.ts" }, { at: "0".repeat(40) }, { log: "/run/slow.log" }]) {
    insert(wrong);
    assert.deepEqual(judged(), unverified, JSON.stringify(wrong));
    made.db.prepare("DELETE FROM proofs WHERE name LIKE 'slow%'").run();
  }
  insert();
  assert.deepEqual(judged(), { criterion: "o1", status: "verified" });

  made.db.prepare("UPDATE tasks SET checks = '[]'").run();
  declared = { slow };
  assert.deepEqual(judged(), { criterion: "o1", status: "verified" });
  made.db.prepare("DELETE FROM proofs WHERE name LIKE 'slow%'").run();
  assert.deepEqual(judged(), { ...unverified, reason: "no check is required of it" });
});

test("one follow-up is submitted for a missing proof, once no other work of the grant is unfinished", async () => {
  const { db, orderId, later, started, supervise } = await setUp();
  const second = later();
  setMerged(db, orderId, commit);
  assert.equal(await supervise(), undefined);

  setMerged(db, second, commit);
  const requestId = await supervise();
  assert.ok(requestId);
  assert.equal(requestById(db, requestId).text, grantInput.criteria[0]!.text);
  assert.equal(await supervise(), requestId);
  assert.deepEqual(started, [requestId]);
  assert.deepEqual(requestEntries(db, requestId), []);
});

test("a discarded request is reported as cancelled, is not in flight and holds back no follow-up", async () => {
  const { db, grantId, orderId, report } = await setUp();
  setMerged(db, orderId, commit);
  const id = createRequest(db, { repo, text: "given up", origin: "external" });
  linkWork(db, { subjectId: id, repo: authority.repo, kind: "request", grantId, scope: grantInput.scope });
  const grant = grantById(db, grantId)!;
  const shown = () => {
    const { inFlight, work } = report();
    return [inFlight.map(({ subject }) => subject), work.find(({ subject }) => subject === id)];
  };
  assert.deepEqual(shown(), [[id], { subject: id, result: "not landed" }]);
  assert.equal(await repairableCriterion(db, grant), undefined);

  discardRequest(db, id);
  assert.deepEqual(shown(), [[], { subject: id, result: "cancelled" }]);
  assert.equal((await repairableCriterion(db, grant))?.id, "o1");
});

test("no follow-up is submitted when only the coverage of the checks is unknown", async () => {
  const { db, orderId, supervise } = await setUp();
  // The factory of the repository declares no `runFiles`.
  prove(db, orderId, commit);
  setMerged(db, orderId, commit);
  assert.equal(await supervise(), undefined);
});

test("no follow-up is submitted for a criterion that another landing verifies", async () => {
  const factory = readFileSync(join(repo, ".factory/factory.yaml"), "utf8");
  const covering = commitOnMain(".factory/factory.yaml",
    factory.replace(/(\n    test: .*) \}\n/, `$1, runFiles: { run: "true", files: "**/*.test.ts" } }\n`).trimEnd());
  const { db, orderId, later, supervise } = await setUp();
  const verifying = later();
  prove(db, verifying, covering);
  setMerged(db, verifying, covering);
  setMerged(db, orderId, covering);
  assert.equal(await supervise(), undefined);
});

test("a finished worker with no merge is not landed, and cancelled and stalled differ from it", async () => {
  const made = await setUp();
  prove(made.db, made.orderId, commit);
  made.db.prepare("UPDATE events SET settled_at = created_at").run();
  assert.equal(made.report().result, "not landed");

  const later = new Date(Date.now() + 3_600_000);
  assert.equal(made.report(later).result, "stalled");

  made.db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(made.orderId);
  assert.equal(made.report(later).result, "cancelled");
});

const lane = (id: string, check: string, runFiles = "") => `    ${id}:
      goal: Change ${id}.
      checks:
        ${check}: { run: "true"${runFiles} }
      blueprint:
        worker: foreman
        start: { to: ${id}-work }
        stages:
          ${id}-work: { worker: implementer, prompt: Do it., x-churn: { checks: [${check}] }, to: end }
`;

test("a named lane needs a proof of each of its additions, and none of a sibling's", async () => {
  // Handed in before the factory declares lanes, and given one afterwards.
  const { db, orderId } = await setUp();
  const lanes = lane("docs", "links", ', runFiles: { run: "true", files: "**/*.test.ts" }') + lane("hotfix", "smoke");
  const factory = readFileSync(join(repo, ".factory/factory.yaml"), "utf8").trimEnd();
  const landed = commitOnMain(".factory/factory.yaml", factory.replace("\nblueprint:\n", () => `\n  lanes:\n${lanes}blueprint:\n`));
  db.prepare("UPDATE orders SET lane = 'docs' WHERE order_id = ?").run(orderId);
  prove(db, orderId, landed);
  setMerged(db, orderId, landed);

  const checksOf = await checksOfLandings(authority.repo, [{ commit: landed, home: null }]);
  const judged = () => delegatedReport(db, authority.repo, new Date(), checksOf).grants[0]!.work[0]!.criteria![0];
  assert.deepEqual(judged(), {
    criterion: "o1", status: "unverified", reason: "check links has no passed proof on the landed commit",
  });

  db.prepare(
    `INSERT INTO proofs (order_id, name, commit_sha, task_id, attempt_id, command, exit_code, passed, timed_out, log_path,
       output_sha256, ran_at) VALUES (?, 'links', ?, 'task', 'attempt', 'true', 0, 1, 0, '/merge/links.log', 'h', ?)`,
  ).run(orderId, landed, new Date().toISOString());
  assert.deepEqual(judged(), { criterion: "o1", status: "verified" });
});
