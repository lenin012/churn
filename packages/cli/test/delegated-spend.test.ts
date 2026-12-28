import { root } from "./env.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TokenCounts, UserConfig } from "@churn/contracts";
import { authorityFrom } from "../src/admission.ts";
import { type Db, linkWork, openDb } from "../src/db.ts";
import {
  beginLaunch, boundOf, type Launch, type LaunchBound, launchRefusal, settleLaunch, SpendError, spendOf,
} from "../src/delegated-spend.ts";
import { type DelegationCode, DelegationError, issueGrant } from "../src/delegation.ts";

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

test("of two connections that launch, only the one that fits reserves", () => {
  const path = newPath();
  const [one, two] = [openDb(path), openDb(path)];
  delegate(one, 1000);
  beginLaunch(one, launch("1"), authority, priced);
  refused("exhausted", () => beginLaunch(two, launch("2"), authority, priced));
  assert.equal(held(two), 1);
});
