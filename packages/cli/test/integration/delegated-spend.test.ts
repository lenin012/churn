import { configure, makeRepo, repo, root } from "../env.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { CuratorRules, HcDriver, Role, TokenCounts, UserConfig } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import { authorityFrom } from "../../src/admission.ts";
import { runCurator } from "../../src/curator-pi.ts";
import {
  blockOrder, claimAttempt, createOrder, type Db, linkWork, openDb, orderById, transaction, workOf,
} from "../../src/db.ts";
import {
  beginLaunch, boundOf, claimLaunch, currentAuthority, type Launch, type LaunchBound, launchRefusal, leadSpend,
  settleLaunch, SpendError, spendOf, spendOn,
} from "../../src/delegated-spend.ts";
import { type DelegationCode, DelegationError, issueGrant, releaseEnded, revokeGrant } from "../../src/delegation.ts";
import { runLead } from "../../src/lead-pi.ts";
import { runPi } from "../../src/pi.ts";
import { launchAttempt, loadFactory } from "../../src/start.ts";
import { foremanFactory } from "../foreman-factory.ts";

makeRepo(foremanFactory());
configure(`side: personal\nfactories:\n  - path: ${repo}\ntrees:\n  - path: ${root}\n    accounts: [personal]\n`);

const account = { env: {}, secretEnv: {} };
const config = { side: "personal", accounts: { main: account } } as unknown as UserConfig;
const authority = authorityFrom("/repo", config, { account: "main" });
const now = new Date("2026-01-01T00:00:00Z");
const after = new Date("2026-03-01T00:00:00Z");

const usage = {} as TokenCounts;
const bound: LaunchBound = { worst: 600, cost: () => 100 };
const priced = { bound, now };

const newPath = () => join(mkdtempSync(join(root, "spend-")), "churn.sqlite");

function delegate(db: Db, ceilingMicros: number | null): string {
  const { grantId } = issueGrant(db, authority, "issue", {
    level: "outcome",
    outcome: "it works",
    criteria: [{ id: "o1", text: "it works", check: "test", evidence: "automated" }],
    scope: { paths: ["src/**"], leave: [] },
    actions: [],
    choices: [],
    limits: { retries: 1, concurrent: 1, ceilingMicros },
    expiresAt: "2026-02-01T00:00:00Z",
  }, now);
  linkWork(db, { subjectId: "t/a", repo: "/repo", kind: "order", grantId, scope: { paths: [], leave: [] } });
  return grantId;
}

const launch = (launchId: string, changes: Partial<Launch> = {}): Launch => (
  { launchId, subjectId: "t/a", kind: "worker", ...changes }
);

const refused = (code: DelegationCode, run: () => unknown) =>
  assert.throws(run, (error) => error instanceof DelegationError && error.code === code);

const held = (db: Db) => db.prepare("SELECT count(*) AS n FROM reservations").get()!.n;

test("no route has a price", () => {
  assert.equal(boundOf(launch("1")), undefined);
});

test("work that is not delegated needs no reservation", () => {
  const db = openDb(newPath());
  assert.equal(beginLaunch(db, launch("1"), authority, priced), undefined);
  assert.equal(held(db), 0);
});

test("an unpriced launch is refused with a ceiling and allowed without one", () => {
  const capped = openDb(newPath());
  delegate(capped, 1000);
  assert.throws(
    () => beginLaunch(capped, launch("1"), authority, { bound: undefined, now }),
    (error) => error instanceof SpendError && error.code === "unpriced" && error.step.action.kind === "reply",
  );
  assert.equal(held(capped), 0);

  const open = openDb(newPath());
  delegate(open, null);
  assert.equal(beginLaunch(open, launch("1"), authority, { bound: undefined, now }), undefined);
  assert.equal(held(open), 0);
});

test("settlement frees the difference, and the ceiling is never passed", () => {
  const db = openDb(newPath());
  const grantId = delegate(db, 1000);
  beginLaunch(db, launch("1"), authority, priced);
  assert.equal(launchRefusal(db, launch("2"), authority, priced)?.code, "exhausted");
  refused("exhausted", () => beginLaunch(db, launch("2"), authority, priced));
  assert.equal(held(db), 1);

  settleLaunch(db, "1", usage, priced);
  assert.deepEqual(spendOf(db, grantId), { ceiling: 1000, spent: 100, held: 0, available: 900 });
  assert.equal(launchRefusal(db, launch("2"), authority, priced), undefined);
  assert.equal(held(db), 1);
  beginLaunch(db, launch("2"), authority, priced);
  assert.deepEqual(spendOf(db, grantId), { ceiling: 1000, spent: 100, held: 600, available: 300 });
});

test("unknown usage stays held", () => {
  const db = openDb(newPath());
  const grantId = delegate(db, 1000);
  beginLaunch(db, launch("1"), authority, priced);
  settleLaunch(db, "1", undefined, priced);
  assert.deepEqual(spendOf(db, grantId), { ceiling: 1000, spent: 0, held: 600, available: 400 });
});

test("a launch id reserves once, for the same launch only", () => {
  const db = openDb(newPath());
  delegate(db, 1000);
  const first = beginLaunch(db, launch("1"), authority, priced)!;
  assert.equal(first.repeated, false);
  assert.deepEqual(beginLaunch(db, launch("1"), authority, priced), { ...first, repeated: true });
  refused("replay", () => beginLaunch(db, launch("1", { kind: "foreman" }), authority, priced));
  refused("replay", () => beginLaunch(db, launch("1"), authority, { bound: { ...bound, worst: 1 }, now }));
  assert.equal(held(db), 1);
  settleLaunch(db, "1", usage, priced);
  refused("replay", () => beginLaunch(db, launch("1"), authority, priced));
});

test("an expiry seen by a refused launch survives its rollback", () => {
  const db = openDb(newPath());
  delegate(db, 1000);
  refused("expired", () => beginLaunch(db, launch("1"), authority, { bound, now: after }));
  refused("expired", () => beginLaunch(db, launch("1"), authority, priced));
  assert.equal(held(db), 0);
});

const definition = { account: "personal" };
const current = () => currentAuthority(repo, definition);
const live: LaunchBound = { worst: 600, cost: () => 100 };

/** A database whose grant covers these subjects. */
async function delegatedRepo(ceilingMicros: number | null, subjects: string[]) {
  const db = openDb(newPath());
  const authority = await current();
  const { grantId } = issueGrant(db, authority, "issue", {
    level: "outcome",
    outcome: "it works",
    criteria: [{ id: "o1", text: "it works", check: "test", evidence: "automated" }],
    scope: { paths: ["src/**"], leave: [] },
    actions: [],
    choices: [],
    limits: { retries: 1, concurrent: 9, ceilingMicros },
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  for (const subjectId of subjects) {
    linkWork(db, { subjectId, repo: authority.repo, kind: "order", grantId, scope: { paths: [], leave: [] } });
  }
  return { db, grantId, authority };
}

const standIn = join(root, "spend-pi.mjs");
const spawned = join(root, "spawned");
const answer = {
  role: "assistant", content: [], stopReason: "stop", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
};
/** A stand-in for pi, which notes that it ran and then answers, or dies. */
function standInFor(dies = false) {
  rmSync(spawned, { force: true });
  writeFileSync(standIn, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(spawned)}, "");
${dies ? `process.kill(process.pid, "SIGKILL");` : `console.log(${JSON.stringify(JSON.stringify({ type: "message_end", message: answer }))});`}
`, { mode: 0o700 });
}

const piRole = (name: "foreman" | "curator" | "lead") => ({
  name, kind: name, instructions: "i", harness: { type: "pi", model: "some/model" }, guidance: [], secrets: [],
  permissions: { access: "read", unlisted: "deny", allow: [], deny: [] }, limits: {}, mcpServers: {}, skills: [],
  setupCommands: [], hooks: [],
}) as unknown as Role;

const paths = () => statePaths({ CHURN_STATE_DIR: mkdtempSync(join(root, "spend-state-")) });

const reserved = (db: Db) =>
  db.prepare("SELECT kind, state, spent FROM reservations ORDER BY rowid").all().map((row) => ({ ...row }));

/** Each run of pi has a new launch id, as in the commands. */
const piSpend = (db: Db, subjectId: string, kind: Launch["kind"]) =>
  spendOn(db, { launchId: randomUUID(), subjectId, kind }, current, live);

const foreman = (db: Db) =>
  runPi(piRole("foreman"), { slug: "a" } as Parameters<typeof runPi>[1], paths(), "p", {
    command: standIn, spend: piSpend(db, "t/a", "foreman"),
  });

const curator = (db: Db) =>
  runCurator(piRole("curator"), { mustAsk: [], publicNames: [] } as unknown as CuratorRules,
    { paths: paths(), id: "r1", repo, prompt: "p", answers: [] },
    { command: standIn, spend: piSpend(db, "r1", "curator") });

test("a foreman and a curator reserve before pi starts, and a refusal starts nothing", async () => {
  // The stand-in proposes no draft, which the curator's run refuses after pi has ended.
  const runs: [subject: string, run: (db: Db) => Promise<unknown>][] = [
    ["t/a", foreman],
    ["r1", (db) => assert.rejects(curator(db), /without a draft/)],
  ];
  for (const [subject, run] of runs) {
    const { db, grantId, authority } = await delegatedRepo(1000, [subject]);
    standInFor();
    await run(db);
    assert.ok(existsSync(spawned), subject);
    assert.equal(spendOf(db, grantId).spent, 100, subject);

    revokeGrant(db, authority, "revoke", grantId);
    standInFor();
    await assert.rejects(subject === "r1" ? curator(db) : foreman(db), /is revoked/);
    assert.ok(!existsSync(spawned), subject);
    assert.equal(reserved(db).length, 1, subject);
  }
});

test("a pi that is killed leaves its reservation held", async () => {
  const { db, grantId } = await delegatedRepo(1000, ["t/a"]);
  standInFor(true);
  await assert.rejects(foreman(db), /ended by SIGKILL/);
  assert.deepEqual([spendOf(db, grantId).held, spendOf(db, grantId).spent], [600, 0]);
});

/** Two open orders of the repository, which the lead has to order. */
async function leadQueue(ceilingMicros: number | null) {
  const made = await delegatedRepo(ceilingMicros, []);
  const orders = ["a", "b"].map((slug) =>
    createOrder(made.db, { factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h" }).orderId);
  for (const subjectId of orders) {
    linkWork(made.db, { subjectId, repo: made.authority.repo, kind: "order", grantId: made.grantId, scope: { paths: [], leave: [] } });
  }
  return { ...made, orders };
}

const lead = (db: Db, bound: LaunchBound | undefined) =>
  runLead(db, piRole("lead"), { paths: paths(), repo }, {
    command: standIn, delegated: leadSpend(db, current, () => bound),
  });

test("a run of the lead reserves once for a grant, and blocks the orders that it may not run for", async () => {
  const { db, grantId } = await leadQueue(1000);
  standInFor();
  await assert.rejects(lead(db, live), /without setting the waits/);
  assert.ok(existsSync(spawned));
  assert.deepEqual(reserved(db), [{ kind: "lead", state: "settled", spent: 100 }]);
  assert.equal(spendOf(db, grantId).available, 900);

  const unpriced = await leadQueue(1000);
  standInFor();
  assert.equal(await lead(unpriced.db, undefined), undefined);
  assert.ok(!existsSync(spawned));
  for (const orderId of unpriced.orders) assert.equal(orderById(unpriced.db, orderId).state, "blocked");
});

/** A claimed attempt of the order t/a, and the worker launch of it with an hc that starts nothing. */
async function claimed(db: Db, bound: typeof boundOf = () => live) {
  const factory = await loadFactory(repo);
  const claim = claimAttempt(db, {
    factory: "t", repo, slug: "a", title: "a", goal: "g", definitionHash: factory.hash, role: "implementer",
    checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => join(mkdtempSync(join(root, "runs-")), id),
  });
  assert.ok("attemptId" in claim);
  const { attemptId: id, runDir, startedAt } = claim;
  const started: unknown[] = [];
  const hc = { run: async (request: unknown) => (started.push(request), { address: "t1" }), list: async () => [] };
  const run = () => launchAttempt(
    { db, hc: hc as unknown as HcDriver, paths: statePaths(process.env), factory, bound },
    { id, order: "a", role: "implementer", repo, title: "a", brief: "b", checks: [], runDir, startedAt },
  );
  return { id, run, started };
}

test("a worker reserves once for its attempt, and takes one launch", async () => {
  for (const ceiling of [1000, null]) {
    const { db, authority } = await delegatedRepo(ceiling, ["t/a"]);
    const { id, run, started } = await claimed(db);
    // What a wake that was killed before hc.run left behind.
    beginLaunch(db, launch(id), authority, { bound: live });
    await run();
    assert.equal(started.length, 1);
    assert.equal(reserved(db).length, ceiling === null ? 0 : 1);
    const taken = { attemptId: id, orderId: "t/a" };
    assert.equal(claimLaunch(db, taken, authority), true);
    assert.equal(claimLaunch(db, taken, authority), false);
  }
});

test("a worker is not started without a price or a live grant", async () => {
  const unpriced = await delegatedRepo(1000, ["t/a"]);
  const first = await claimed(unpriced.db, () => undefined);
  await assert.rejects(first.run(), SpendError);
  assert.equal(first.started.length, 0);

  const revoked = await delegatedRepo(1000, ["t/a"]);
  const second = await claimed(revoked.db);
  revokeGrant(revoked.db, revoked.authority, "revoke", revoked.grantId);
  await assert.rejects(second.run(), DelegationError);
  assert.equal(second.started.length, 0);
  assert.equal(held(revoked.db), 0);

  blockOrder(revoked.db, "t/a", "revoked");
  transaction(revoked.db, () => releaseEnded(revoked.db, "t/a", revoked.authority));
  assert.equal(workOf(revoked.db, "t/a"), undefined);
});

test("a reply leaves work with a live grant delegated", async () => {
  const { db, authority } = await delegatedRepo(1000, ["t/a"]);
  releaseEnded(db, "t/a", authority);
  assert.ok(workOf(db, "t/a"));
});

test("an allowance hold stops a grant that has headroom", async () => {
  const { db } = await delegatedRepo(1000, ["t/a"]);
  assert.throws(() => claimAttempt(db, {
    factory: "t", repo, slug: "a", title: "a", goal: "g", definitionHash: "h", role: "implementer", checks: [],
    minutes: 1, lastRunDir: 0, runDir: (id) => join(root, id),
    allowance: { key: "none", level: "hold", reason: "the allowance is used up" },
  }), /allowance is used up/);
  assert.equal(held(db), 0);
});

test("of two connections that launch, only the one that fits reserves", () => {
  const path = newPath();
  const [one, two] = [openDb(path), openDb(path)];
  delegate(one, 1000);
  beginLaunch(one, launch("1"), authority, priced);
  refused("exhausted", () => beginLaunch(two, launch("2"), authority, priced));
  assert.equal(held(two), 1);
});
