// The ordinary merge gate of a factory with layered checks: every check but those of level `full`.
import { configure, finished, git, PROJECT_STATE_DIR, repo, root, churn, started, TEST_LIMIT_MS, until } from "../env.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { CheckSpec } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import {
  addMerge, createOrder, createRequest, fileProof, finishRequest, linkWork, newestAttempt, openDb, recordMergeFailure,
  recordProof, requestRevision, requestRows, setMerged,
} from "../../src/db.ts";
import { handInDelegated } from "../../src/delegated-hand-in.ts";
import { checksOfLandings, delegatedReport } from "../../src/delegated-report.ts";
import { currentAuthority } from "../../src/delegated-spend.ts";
import { type GrantInput, issueGrant } from "../../src/delegation.ts";
import type { OrderDraft } from "../../src/draft.ts";
import { mergeRun } from "../../src/merge.ts";
import { commitOnMain, ledger, mainHead, orderOf, rows, withDb } from "../feature-landing-env.ts";
import { integrationLane, integrationWorker } from "../integration-lane.ts";

type Checks = Record<string, Partial<CheckSpec>>;

const factoryFile = ".factory/factory.yaml";
const limit = { timeout: TEST_LIMIT_MS };
const failing = (name: string) => join(root, `fail-${name}`);
const command = (name: string) => `echo "${name} $(git rev-parse HEAD)" >> ${ledger}; test ! -e ${failing(name)}`;

const checks: Checks = {
  install: { run: command("install"), workerDefault: false, level: "merge" },
  typecheck: { run: command("typecheck"), level: "station" },
  unit: { run: command("unit"), level: "station", runFiles: { run: command("files"), files: "cases/*.txt" } },
  integration: { run: command("integration"), level: "full" },
};
const layered = ["install", "typecheck", "unit", "links"];
const everything = ["install", "typecheck", "unit", "integration", "links"];

const lanes = `  lanes:
    docs:
      goal: Change the documents.
      checks:
        links: ${JSON.stringify({ run: command("links"), level: "merge" })}
      blueprint:
        worker: foreman
        start: { to: write }
        stages:
          write:
            worker: implementer
            prompt: Write.
            x-churn: { checks: [typecheck, links] }
            to: review
          review:
            worker: reviewer
            prompt: Review.
            to:
              - stage: write
                when: Changes.
                x-churn: { outcomes: [changes_requested] }
              - stage: end
                when: Approved.
                x-churn: { outcomes: [approve] }
`;

/**
 * Replaces the switch and the factory-wide checks of the factory in `dir`, and commits everything there. The factory
 * has the lane `integration` only with the switch on.
 */
function commitChecks(dir: string, declared: Checks = checks, enabled = true) {
  const path = join(dir, factoryFile);
  const block = Object.entries(declared).map(([name, spec]) => `    ${name}: ${JSON.stringify(spec)}\n`).join("");
  const lane = integrationLane();
  // No run of every check starts from the landings of this file.
  const value = enabled ? "{ enabled: true, fullEveryMerges: 1000 }" : "{ enabled: false }";
  let yaml = readFileSync(path, "utf8")
    .replace(`  lanes:\n${lane}`, "")
    .replace(lane, "")
    .replace(/(  layeredChecks: .*\n)?  checks:\n(    .*\n)+/, () => `  layeredChecks: ${value}\n  checks:\n${block}`)
    .replace("[install, typecheck, test]", "[install, typecheck, unit, integration]");
  if (enabled) {
    const header = yaml.includes("\n  lanes:\n") ? "" : "  lanes:\n";
    yaml = yaml.replace("\nblueprint:\n", () => `\n${header}${lane}blueprint:\n`);
  }
  writeFileSync(path, yaml);
  for (const [name, text] of Object.entries(integrationWorker)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "checks");
}

const clearLedger = () => writeFileSync(ledger, "");
const ran = () => (existsSync(ledger) ? readFileSync(ledger, "utf8").split("\n").filter(Boolean) : []);
const lines = (commit: string, names: string[]) => names.map((name) => `${name} ${commit}`);
const worktree = (slug: string) => `${repo}.churn-${slug}`;
const headOf = (slug: string) => git(worktree(slug), "rev-parse", "HEAD");

async function attempt(role: string, slug: string, script: string) {
  const { terminal } = started(role, slug, script);
  await finished(terminal);
}

/** A reviewed work order of the lane `docs`, on a main that declares `checks` with the switch at `enabled`. */
async function reviewed(slug: string, { enabled = true, branch }: { enabled?: boolean; branch?: () => void } = {}) {
  commitChecks(repo, checks, enabled);
  mkdirSync(PROJECT_STATE_DIR, { recursive: true });
  withDb((db) => {
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "", lane: "docs",
    });
    // Without its input the order is worked by hand: no attempt's end wakes the foreman, and a failed merge blocks it.
    db.prepare("DELETE FROM events WHERE order_id = ?").run(orderId);
  });
  await attempt("implementer", slug, `write ${slug}-file yes\nsay Did it.\\nOUTCOME: done`);
  branch?.();
  await attempt("reviewer", slug, "stub reviewer:\nsay OUTCOME: approve");
  clearLedger();
}

async function ownerMerge(slug: string) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await until(() => !rows("SELECT * FROM merges").length, `the merge of ${slug}`);
}

async function foremanMerge(slug: string) {
  const refusal = withDb((db) => addMerge(db, `t/${slug}`, "foreman", () => process.pid, { review: true }));
  assert.equal(refusal, undefined);
  await mergeRun(`t/${slug}`, "foreman");
  // A blocked merge sets it, which would fail this file.
  process.exitCode = 0;
}

function assertLanded(slug: string, commit: string) {
  const order = orderOf(slug);
  assert.equal(order.state, "merged", order.reason);
  assert.equal(mainHead(), commit);
}

// The hand-in is under a factory with no lane, so that the handed-in order needs none.
test("a landed enabled order is not reported as lacking a full check", limit, async () => {
  const file = "src/a.test.ts";
  mkdirSync(join(repo, "src"), { recursive: true });
  const declared = { ...checks, unit: { ...checks.unit, runFiles: { run: "true", files: "**/*.test.ts" } } };
  commitChecks(repo, declared);
  const landed = commitOnMain(file);
  // A grant cannot hand in to a factory with lanes. The landing keeps the factory of its own commit.
  commitChecks(repo, declared, false);
  // Only an installation with a side delegates. The other tests need none.
  configure(`side: personal\nfactories:\n  - path: ${repo}\ntrees:\n  - path: ${root}\n    accounts: [personal]\n`);
  const authority = await currentAuthority(repo, { account: "personal" });
  const grant: GrantInput = {
    level: "outcome",
    outcome: "errors have names",
    criteria: [{ id: "o1", text: "An error has a name.", check: "test", evidence: "automated" }],
    scope: { paths: ["src/**"], leave: [] },
    actions: ["submit", "hand_in"],
    choices: [],
    limits: { retries: 1, concurrent: 2, ceilingMicros: null },
    expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
  };
  const draft: OrderDraft = {
    title: "Name the error",
    kind: "feat",
    need: "A name.",
    evidence: [],
    outcome: grant.criteria.map(({ id, text }) => ({ id, text })),
    acceptance: [{ outcome: "o1", check: "test", where: file, shows: "it" }],
    scope: { change: [], add: ["src/a.ts"], leave: [] },
    decisions: { follows: [], needs_adr: null },
    assumptions: [],
    decided: [],
  };
  const db = openDb(statePaths({ CHURN_STATE_DIR: mkdtempSync(join(root, "report-")) }).db);
  try {
    const paths = statePaths({ CHURN_STATE_DIR: mkdtempSync(join(root, "report-")) });
    const { grantId } = issueGrant(db, authority, "issue", grant);
    const requestId = createRequest(db, { repo, text: "Name errors.", origin: "external" });
    linkWork(db, { subjectId: requestId, repo: authority.repo, kind: "request", grantId, scope: grant.scope });
    finishRequest(db, requestId, { kind: "order", order: draft });
    const revision = requestRevision(requestRows(db)[0]!)!;
    const { orders } = await handInDelegated({ db, paths, authority, wake: () => {} },
      { id: randomUUID(), grantId, actor: "assistant" }, { requestId, revision });
    const orderId = orders[0]!.order;

    // What an ordinary merge proves: every check but `integration`.
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
       VALUES ('task', ?, 1, 'implementer', 'b', 'passed', '["integration"]', ?, ?)`,
    ).run(orderId, now, now);
    db.prepare(
      `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, minutes, started_at, ended_at)
       VALUES ('attempt', ?, 'task', 1, '/run', 'reported', 1, ?, ?)`,
    ).run(orderId, now, now);
    db.prepare(
      `INSERT INTO proofs (order_id, name, commit_sha, task_id, attempt_id, command, exit_code, passed, timed_out,
         log_path, output_sha256, ran_at) SELECT ?, value, ?, 'task', 'attempt', 't', 0, 1, 0, '/merge/test.log', 'h', ?
       FROM json_each('["install", "typecheck", "unit"]')`,
    ).run(orderId, landed, now);
    setMerged(db, orderId, landed);

    const checksOf = await checksOfLandings(authority.repo, [{ commit: landed, home: null }]);
    const judged = (of = checksOf) => delegatedReport(db, authority.repo, new Date(), of).grants[0]!.work[0]!.criteria![0];
    assert.deepEqual(judged(), { criterion: "o1", status: "verified" });

    // A test file that only the `full` check takes is not known to have run.
    const only = checksOf(landed, null, null)!;
    const { runFiles } = only.unit!;
    assert.deepEqual(judged(() => ({ ...only, unit: { ...only.unit!, runFiles: undefined },
      integration: { ...only.integration!, runFiles } })),
      { criterion: "o1", status: "unverified", reason: `no passed check is known to run ${file}` });
  } finally {
    db.close();
    configure();
  }
});

test("an ordinary merge runs all but the full checks, with the lane's additions", limit, async () => {
  const path = join(repo, factoryFile);
  writeFileSync(path, readFileSync(path, "utf8").replace("\nblueprint:\n", () => `\n${lanes}blueprint:\n`));
  for (const [slug, merge] of [["ordinary", ownerMerge], ["foreman", foremanMerge]] as const) {
    await reviewed(slug);
    const head = headOf(slug);
    await merge(slug);

    assertLanded(slug, head);
    assert.deepEqual(ran(), lines(head, layered));
  }
});

test("a task or an earlier failure does not bring a full check back", limit, async () => {
  // Before the review, because the foreman may merge again only after a later event.
  const fail = () => withDb((db) => recordMergeFailure(db, "t/named",
    { cause: "check", commit: headOf("named"), checks: [{ name: "integration", logPath: "" }] }, 5));
  await reviewed("named", { branch: () => assert.ok(fail()) });
  withDb((db) =>
    db.prepare("UPDATE tasks SET checks = ? WHERE order_id = 't/named'").run('["typecheck","integration"]'));
  const head = headOf("named");
  await foremanMerge("named");

  assertLanded("named", head);
  assert.deepEqual(ran(), lines(head, layered));
});

test("a station proof of one file does not replace the whole check", limit, async () => {
  await reviewed("selected");
  const head = headOf("selected");
  withDb((db) => recordProof(db, newestAttempt(db, "t/selected"), {
    name: fileProof("unit", "cases/a.txt"), commit: head, command: checks.unit!.runFiles!.run, exitCode: 0, passed: true,
    timedOut: false, logPath: join(root, "seeded.log"), outputSha256: "seeded", ranAt: new Date().toISOString(),
  }));
  await ownerMerge("selected");

  assertLanded("selected", head);
  assert.deepEqual(ran(), lines(head, layered));
});

test("without the switch every check runs", limit, async () => {
  await reviewed("off", { enabled: false });
  const head = headOf("off");
  await ownerMerge("off");

  assertLanded("off", head);
  assert.deepEqual(ran(), lines(head, everything));
});

const changes: [slug: string, was: boolean, is: boolean, declared: Checks, reason: RegExp][] = [
  ["turned-on", false, true, checks, /x-churn\.layeredChecks/],
  ["turned-off", true, false, checks, /x-churn\.layeredChecks/],
  ["one-level", true, true, { ...checks, unit: { ...checks.unit, level: "merge" } }, /declared checks unit;/],
];

for (const [slug, was, is, declared, reason] of changes) {
  test(`a change of the switch or of a level needs the owner's merge of every check: ${slug}`, limit, async () => {
    await reviewed(slug, { enabled: was, branch: () => commitChecks(worktree(slug), declared, is) });
    const main = mainHead();
    const head = headOf(slug);
    await foremanMerge(slug);

    assert.equal(orderOf(slug).state, "blocked");
    assert.match(orderOf(slug).reason!, reason);
    assert.match(orderOf(slug).reason!, /only the owner merges it$/);
    assert.deepEqual(ran(), []);

    writeFileSync(failing("integration"), "");
    try {
      await ownerMerge(slug);
    } finally {
      rmSync(failing("integration"));
    }
    assert.equal(orderOf(slug).reason, `merge: integration failed on ${head.slice(0, 7)}`);
    assert.equal(mainHead(), main);
    assert.deepEqual(ran(), lines(head, everything));

    clearLedger();
    await ownerMerge(slug);
    assertLanded(slug, head);
    assert.deepEqual(ran(), lines(head, everything));
  });
}
