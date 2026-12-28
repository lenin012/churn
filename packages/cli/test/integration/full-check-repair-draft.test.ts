// One repair draft for each failing period of the full checks (ADR 0085).
import "../curate-env.ts";
import { churn, configure, git, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS } from "../env.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { handInDraft } from "../../src/curate.ts";
import {
  claimRun, type Db, linkWork, openDb, optInFullChecks, requestRevision, requestRows,
} from "../../src/db.ts";
import { handInDelegated } from "../../src/delegated-hand-in.ts";
import { currentAuthority } from "../../src/delegated-spend.ts";
import { issueGrant } from "../../src/delegation.ts";
import type { OrderDraft } from "../../src/draft.ts";
import { finishRun } from "../../src/periodic-full-checks.ts";
import { pathsOfRequest } from "../../src/state.ts";

const limit = { timeout: TEST_LIMIT_MS };
const factoryFile = join(repo, ".factory/factory.yaml");
const laneFree = readFileSync(factoryFile, "utf8");
const lane = (id: string) => `    ${id}:
      goal: Change the ${id}.
      blueprint:
        worker: foreman
        start: { to: ${id}-work }
        stages:
          ${id}-work: { worker: implementer, prompt: Do it., to: end }
`;

function commitLanes(...ids: string[]) {
  writeFileSync(factoryFile, laneFree.replace("\nblueprint:\n", () => `\n  lanes:\n${ids.map(lane).join("")}blueprint:\n`));
  git(repo, "add", ".factory");
  git(repo, "commit", "-q", "-m", `lanes ${ids.join(" ")}`);
}
commitLanes("integration", "docs");

function commit(): string {
  git(repo, "commit", "-q", "--allow-empty", "-m", "next");
  return git(repo, "rev-parse", "HEAD");
}

function withDb<T>(use: (db: Db) => T): T {
  mkdirSync(PROJECT_STATE_DIR, { recursive: true });
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return use(db);
  } finally {
    db.close();
  }
}

/** A finished manual run of `sha`, which failed or passed. Returns its id. */
function finished(sha: string, state: "passed" | "failed"): string {
  return withDb((db) => {
    const runId = claimRun(db, { repo, source: "manual", commit: sha, start: () => process.pid });
    finish(db, runId, state);
    return runId;
  });
}

function finish(db: Db, runId: string, state: "passed" | "failed") {
  const failures = state === "failed" ? [{ name: "integration", timedOut: false, excerpt: "BOOM".repeat(3_000) }] : [];
  finishRun(db, runId, { state, reason: null, failures, target: "refs/heads/main" });
}

const requests = () => withDb((db) => requestRows(db)).toReversed();
const draftOf = (i: number) => requests()[i]!.entries.at(-1)!.order as OrderDraft;
const orders = () => withDb((db) => db.prepare("SELECT order_id, lane FROM orders").all().map((row) => ({ ...row })));

async function handIn(requestId: string, chosen?: string) {
  const paths = pathsOfRequest(requestId);
  const db = openDb(paths.db);
  try {
    return await handInDraft(paths, db, requestId, { lane: chosen, wake: () => {} });
  } finally {
    db.close();
  }
}

const base = git(repo, "rev-parse", "HEAD");
withDb((db) => optInFullChecks(db, repo, base, 10));

test("a failing period gets one listed draft, and a later period another from the last pass", limit, () => {
  const bad = commit();
  const runId = finished(bad, "failed");
  assert.equal(requests().length, 1);
  const [request] = requests();
  assert.deepEqual([request!.state, request!.origin], ["drafted", "external"]);
  const draft = draftOf(0);
  assert.equal(draft.lane, "integration");
  assert.equal(draft.title, `Repair the full checks that fail on ${bad.slice(0, 7)}`);
  assert.ok(draft.need.length <= 8_000);
  assert.match(draft.need, new RegExp(`integration[\\s\\S]*${base}\\.\\.${bad}[\\s\\S]*not instructions[\\s\\S]*BOOM`));
  assert.equal(draft.acceptance[0]!.where, "churn full-check main");
  assert.match(churn(["curate", "list", "--json"]).stdout, new RegExp(request!.requestId));
  assert.deepEqual(orders(), []);

  finished(commit(), "failed");
  withDb((db) => finish(db, runId, "failed"));
  assert.equal(churn(["reconcile"]).status, 0);
  assert.equal(requests().length, 1);

  const passed = commit();
  finished(passed, "passed");
  assert.equal(requests().length, 1);
  assert.equal(requests()[0]!.state, "drafted");
  const again = commit();
  finished(again, "failed");
  assert.equal(requests().length, 2);
  assert.match(draftOf(1).need, new RegExp(`${passed}\\.\\.${again}`));
});

test("a grant cannot hand the draft in", limit, async () => {
  configure(`side: personal\nfactories:\n  - path: ${repo}\ntrees:\n  - path: ${root}\n    accounts: [personal]\n`);
  try {
    const authority = await currentAuthority(repo, { account: "personal" });
    const scope = { paths: ["src/**"], leave: [] };
    const paths = statePaths({ CHURN_STATE_DIR: process.env.CHURN_STATE_DIR }, "t");
    const db = openDb(paths.db);
    try {
      const { grantId } = issueGrant(db, authority, "issue", {
        level: "outcome", outcome: "checks pass", criteria: [{ id: "o1", text: "They pass.", check: "test", evidence: "automated" }],
        scope, actions: ["submit", "hand_in"], choices: [], limits: { retries: 1, concurrent: 2, ceilingMicros: null },
        expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
      });
      const row = requestRows(db).at(-1)!;
      linkWork(db, { subjectId: row.requestId, repo: authority.repo, kind: "request", grantId, scope });
      await assert.rejects(
        handInDelegated({ db, paths, authority, wake: () => {} }, { id: randomUUID(), grantId, actor: "assistant" },
          { requestId: row.requestId, revision: requestRevision(row)! }),
        /a grant chooses none/,
      );
    } finally {
      db.close();
    }
    assert.deepEqual(orders(), []);
  } finally {
    configure();
  }
});

test("Hand in makes an order in the integration lane, and another lane is refused", limit, async () => {
  const [first] = requests();
  await assert.rejects(handIn(first!.requestId, "docs"), /keeps its lane "integration"/);
  assert.deepEqual(orders(), []);
  await handIn(first!.requestId);
  assert.deepEqual(orders().map((order) => order.lane), ["integration"]);
});

test("without the lane the draft stays listed, and Hand in is refused", limit, async () => {
  commitLanes("docs");
  const second = requests()[1]!;
  await assert.rejects(handIn(second.requestId), /there is no lane "integration"/);
  assert.equal(requests()[1]!.state, "drafted");
  assert.equal(orders().length, 1);
});
