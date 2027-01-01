import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { type Authority } from "../../src/admission.ts";
import { boundGrants, grantOperations, openDb } from "../../src/db.ts";
import { issueGrant, liveGrant, revokeGrant } from "../../src/delegation.ts";
import { authorizeDriverGrant, driverAuthority, driverGrant, issueDriverGrant, revokeDriverGrant } from "../../src/driver-grant.ts";

const root = mkdtempSync(join(tmpdir(), "driver-grant-"));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const setup = () => openDb(join(root, `${++n}.sqlite`));
const now = new Date("2027-01-01T00:00:00Z");
const until = "2027-01-02T00:00:00Z";
const consoleAuthority: Authority = { repo: "/repo", side: "work", account: "account", route: "route" };
const authority = driverAuthority(consoleAuthority);

test("issue requires a future expiry and only one live grant; revoke and expiry permit reissue", () => {
  const db = setup();
  try {
    for (const value of ["", "invalid", now.toISOString()]) assert.throws(() => issueDriverGrant(db, authority, value, now));
    const first = issueDriverGrant(db, authority, until, now);
    assert.deepEqual(first.actions, ["answer", "hand_in", "reply", "hold", "release", "retire_task"]);
    assert.throws(() => issueDriverGrant(db, authority, until, now), /already has/);
    assert.equal(driverGrant(db, authority.repo, new Date(until))?.state, "expired");
    assert.throws(() => authorizeDriverGrant(db, first.grantId, authority, "hold", new Date(until)), /expired/);
    assert.equal(revokeDriverGrant(db, authority.repo, now).state, "revoked");
    const second = issueDriverGrant(db, authority, until, now);
    assert.notEqual(first.grantId, second.grantId);
    assert.throws(() => authorizeDriverGrant(db, first.grantId, authority, "hold", now), /revoked/);
    assert.equal(grantOperations(db, first.grantId).length, 2);
    assert.ok(issueDriverGrant(db, authority, "2027-01-03T00:00:00Z", new Date(until)));
    assert.throws(() => authorizeDriverGrant(db, second.grantId, authority, "hold", now), /expired/);
  } finally { db.close(); }
});

test("authorization compares the exact project, side, account and route", () => {
  const db = setup();
  try {
    const grant = issueDriverGrant(db, authority, until, now);
    assert.equal(authorizeDriverGrant(db, grant.grantId, authority, "hold", now).grantId, grant.grantId);
    for (const changed of [{ repo: "/other" }, { side: "personal" as const }, { account: "other" }, { route: "driver:other" },
      { route: "route" }]) {
      assert.throws(() => authorizeDriverGrant(db, grant.grantId, { ...authority, ...changed }, "hold", now));
    }
    assert.throws(() => revokeGrant(db, consoleAuthority, "revoke", grant.grantId, now), /dedicated/);
  } finally { db.close(); }
});

test("authorization allows only the actions that the grant stores", () => {
  const db = setup();
  try {
    const grant = issueDriverGrant(db, authority, until, now);
    db.prepare("UPDATE grants SET actions = ? WHERE grant_id = ?").run(JSON.stringify(["release"]), grant.grantId);
    assert.throws(() => authorizeDriverGrant(db, grant.grantId, authority, "hold", now), { code: "action" });
    assert.equal(authorizeDriverGrant(db, grant.grantId, authority, "release", now).grantId, grant.grantId);
  } finally { db.close(); }
});

test("driver grants do not replace or narrow console project bounds", () => {
  const db = setup();
  try {
    const input = { criteria: [], scope: { paths: ["src/**"], leave: [] }, actions: ["submit"], choices: [],
      limits: { retries: 2, concurrent: 3, ceilingMicros: 10 }, expiresAt: until };
    const bound = issueGrant(db, consoleAuthority, "bound", { ...input, level: "project" }, now);
    const outcome = issueGrant(db, consoleAuthority, "outcome", { ...input, level: "outcome", outcome: "work",
      criteria: [{ id: "a", text: "done", check: "test", evidence: "automated" }] }, now);
    const driver = issueDriverGrant(db, authority, until, now);
    assert.equal(boundGrants(db, authority.repo, undefined)[0]?.grantId, bound.grantId);
    assert.deepEqual(liveGrant(db, outcome.grantId, consoleAuthority, { now }).limits, input.limits);
    assert.throws(() => liveGrant(db, driver.grantId, authority, { now }), /bounds other grants/);
    assert.throws(() => issueGrant(db, authority, "bad", { ...input, level: "project" }, now), /dedicated/);
  } finally { db.close(); }
});
