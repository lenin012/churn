import { root } from "../env.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { UserConfig } from "@churn/contracts";
import { authorityFrom } from "../../src/admission.ts";
import { type Db, linkWork, openDb, orderRevision, releaseWork, workOf } from "../../src/db.ts";
import {
  act, adjustGrant, confirmAction, type DelegationCode, DelegationError, type GrantInput, issueGrant, liveGrant,
  type Operation, pauseGrant, resumeGrant, revokeGrant,
} from "../../src/delegation.ts";

const account = { env: { ROUTE: "a" }, secretEnv: { TOKEN: "mine" } };
const config = { side: "personal", accounts: { main: account, other: account } } as unknown as UserConfig;
const authority = authorityFrom("/repo", config, { account: "main" });
const before = new Date("2026-01-01T00:00:00Z");
const after = new Date("2026-03-01T00:00:00Z");
const limits = { retries: 3, concurrent: 2, ceilingMicros: null };

const newDb = () => openDb(join(mkdtempSync(join(root, "delegation-")), "churn.sqlite"));

const input = (changes: Partial<GrantInput> = {}): GrantInput => ({
  level: "outcome",
  outcome: "it works",
  criteria: [{ id: "o1", text: "it works", check: "test", evidence: "automated" }],
  scope: { paths: ["src/**", "README.md"], leave: ["src/old.ts"] },
  actions: ["hand_in", "land"],
  choices: ["internal", "placement"],
  limits,
  expiresAt: "2026-02-01T00:00:00Z",
  ...changes,
});

const refused = (code: DelegationCode, run: () => unknown) =>
  assert.throws(run, (error) => error instanceof DelegationError && error.code === code);

const live = (db: Db, id: string, now = before, of = authority, session?: string) =>
  liveGrant(db, id, of, { now, session });

test("the owner issues, pauses, resumes, adjusts and revokes a grant", () => {
  const db = newDb();
  const { grantId } = issueGrant(db, authority, "1", input(), before);
  assert.equal(live(db, grantId).state, "active");

  pauseGrant(db, authority, "2", grantId, before);
  refused("paused", () => live(db, grantId));
  resumeGrant(db, authority, "3", grantId, before);
  assert.equal(live(db, grantId).version, 3);

  const adjusted = adjustGrant(db, authority, "4", grantId, { limits: { ...limits, retries: 1 } }, before);
  assert.equal(adjusted.limits.retries, 1);
  refused("bad_input", () => adjustGrant(db, authority, "5", grantId, { actions: [] } as object, before));

  revokeGrant(db, authority, "6", grantId, before);
  refused("revoked", () => live(db, grantId));
  refused("revoked", () => resumeGrant(db, authority, "7", grantId, before));
  const rows = db.prepare("SELECT actor, outcome FROM operations").all();
  assert.equal(rows.length, 5);
  assert.ok(rows.every((row) => row.actor === "owner" && row.outcome === "committed"));
});

test("bounds only narrow a grant", () => {
  const db = newDb();
  const { grantId } = issueGrant(db, authority, "1", input(), before);
  issueGrant(db, authority, "2", input({
    level: "project",
    scope: { paths: ["src/a/**", "docs/**", "README.md"], leave: ["src/a/b.ts"] },
    actions: ["hand_in", "merge"],
    limits: { retries: 9, concurrent: 1, ceilingMicros: 500 },
    expiresAt: "2026-04-01T00:00:00Z",
  }), before);
  issueGrant(db, authority, "3", input({
    level: "session",
    session: "s",
    scope: { paths: ["src/**", "README.md"], leave: [] },
    choices: ["internal"],
    limits: { retries: 0, concurrent: 5, ceilingMicros: null },
    expiresAt: "2026-01-15T00:00:00Z",
  }), before);

  const grant = live(db, grantId, before, authority, "s");
  assert.deepEqual(grant.scope, { paths: ["src/a/**", "README.md"], leave: ["src/old.ts", "src/a/b.ts"] });
  assert.deepEqual([grant.actions, grant.choices], [["hand_in"], ["internal"]]);
  assert.deepEqual(grant.limits, { retries: 0, concurrent: 1, ceilingMicros: 500 });
  assert.equal(grant.expiresAt, "2026-01-15T00:00:00.000Z");
  assert.deepEqual(live(db, grantId).choices, ["internal", "placement"]);
});

test("an expired grant stays expired after the clock goes back", () => {
  const db = newDb();
  const { grantId } = issueGrant(db, authority, "1", input(), before);
  refused("expired", () => live(db, grantId, after));
  refused("expired", () => live(db, grantId, before));
  refused("expired", () => adjustGrant(db, authority, "2", grantId, { expiresAt: "2026-05-01T00:00:00Z" }, before));

  const other = issueGrant(db, authority, "3", input(), before).grantId;
  refused("expired", () => resumeGrant(db, authority, "4", other, after));
  refused("expired", () => live(db, other, before));
});

test("another repository, side, account or route is refused", () => {
  const db = newDb();
  const { grantId } = issueGrant(db, authority, "1", input(), before);
  const route = { ...account, env: { ROUTE: "b" } };
  refused("repo", () => live(db, grantId, before, authorityFrom("/else", config, { account: "main" })));
  refused("side", () => live(db, grantId, before, authorityFrom("/repo", { ...config, side: "work" }, { account: "main" })));
  refused("account", () => live(db, grantId, before, authorityFrom("/repo", config, { account: "other" })));
  refused("route", () =>
    live(db, grantId, before, authorityFrom("/repo", { ...config, accounts: { main: route } }, { account: "main" })));
});

test("a repeated key applies once, and a changed input is refused", () => {
  const db = newDb();
  const first = issueGrant(db, authority, "1", input(), before);
  assert.deepEqual(issueGrant(db, authority, "1", input(), before), first);
  assert.equal(db.prepare("SELECT count(*) AS n FROM grants").get()!.n, 1);
  refused("key_reused", () => issueGrant(db, authority, "1", input({ outcome: "else" }), before));

  const paused = pauseGrant(db, authority, "2", first.grantId, before);
  assert.deepEqual(pauseGrant(db, authority, "2", first.grantId, before), paused);
  refused("key_reused", () => revokeGrant(db, authority, "2", first.grantId, before));
});

const addOrder = (db: Db, id: string, repo = "/repo", state = "open") =>
  db.prepare(
    `INSERT INTO orders (order_id, factory, repo, slug, title, goal, state, branch, definition_hash, created_at, updated_at)
     VALUES (?, 't', ?, ?, 't', 'g', ?, 'b', 'h', 'now', 'now')`,
  ).run(id, repo, id, state);

const records = (db: Db) =>
  ["orders", "requests"].map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());

const operation = (db: Db, grantId: string, changes: Partial<Operation> = {}): Operation => ({
  id: "op",
  grantId,
  actor: "assistant",
  action: "land",
  target: "t/a",
  revision: orderRevision(db, "t/a")!,
  input: { words: "secret words" },
  ...changes,
});

const link = (db: Db, subjectId: string, grantId: string) =>
  linkWork(db, { subjectId, repo: "/repo", kind: "order", grantId, scope: { paths: [], leave: [] } });

/** A database with a grant and an order of it, and an effect that changes the order and counts its runs. */
function gated(changes: Partial<GrantInput> = {}) {
  const db = newDb();
  addOrder(db, "t/a");
  const { grantId } = issueGrant(db, authority, "issue", input(changes), before);
  link(db, "t/a", grantId);
  const runs = { n: 0 };
  const effect = () => {
    runs.n++;
    db.prepare("UPDATE orders SET reason = 'acted' WHERE order_id = 't/a'").run();
    return runs.n;
  };
  return { db, grantId, runs, effect };
}

test("a refused operation runs no effect and changes no order or request", () => {
  type Setup = ReturnType<typeof gated>;
  const cases: [DelegationCode, (setup: Setup) => [Partial<Operation>, typeof authority?, Date?], Partial<GrantInput>?][] = [
    ["unknown_grant", () => [{ grantId: "none" }]],
    ["expired", () => [{}, authority, after]],
    ["paused", ({ db, grantId }) => (pauseGrant(db, authority, "p", grantId, before), [{}])],
    ["revoked", ({ db, grantId }) => (revokeGrant(db, authority, "r", grantId, before), [{}])],
    ["repo", ({ db }) => (addOrder(db, "t/else", "/else"), [{ target: "t/else", revision: orderRevision(db, "t/else")! }])],
    ["repo", () => [{}, authorityFrom("/else", config, { account: "main" })]],
    ["route", () => [{}, { ...authority, route: "changed" }]],
    ["action", () => [{ action: "merge" }]],
    ["revision", () => [{ revision: "old" }]],
    ["revision", () => [{ revision: null }]],
    ["request", ({ db }) => (releaseWork(db, "t/a"), [{}])],
    ["request", ({ db }) => (addOrder(db, "t/own"), [{ target: "t/own", revision: orderRevision(db, "t/own")! }])],
    ["over_limit", () => [{ action: "hand_in" }], { limits: { ...limits, concurrent: 0 } }],
  ];
  for (const [code, arrange, changes] of cases) {
    const setup = gated(changes);
    const { db, grantId, runs, effect } = setup;
    const [altered, of = authority, now = before] = arrange(setup);
    const asked = operation(db, grantId, altered);
    const unchanged = records(db);
    refused(code, () => act(db, asked, of, effect, now));
    assert.equal(runs.n, 0, code);
    assert.deepEqual(records(db), unchanged, code);
    const rows = db.prepare("SELECT * FROM operations WHERE outcome = 'refused'").all();
    assert.equal(rows.length, 1, code);
    assert.notEqual(rows[0]!.operation_id, "op");
    assert.equal(rows[0]!.result, JSON.stringify({ code }));
    assert.ok(!JSON.stringify(rows).includes("secret words"));
  }
});

test("a true replay runs the effect once, and a mismatched one is refused", () => {
  const { db, grantId, runs, effect } = gated();
  const asked = operation(db, grantId);
  assert.deepEqual(act(db, asked, authority, effect, before), { result: 1, repeated: false });
  assert.deepEqual(act(db, asked, authority, effect, before), { result: 1, repeated: true });
  const unchanged = records(db);
  refused("replay", () => act(db, { ...asked, input: "else" }, authority, effect, before));
  refused("replay", () => act(db, { ...asked, session: "s" }, authority, effect, before));
  assert.equal(runs.n, 1);
  assert.deepEqual(records(db), unchanged);
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM operations WHERE actor != 'owner'").all()).includes("secret words"));
});

test("an expiry seen by a refused operation survives its rollback", () => {
  const { db, grantId, runs, effect } = gated();
  refused("expired", () => act(db, operation(db, grantId), authority, effect, after));
  refused("expired", () => act(db, operation(db, grantId), authority, effect, before));
  refused("expired", () => live(db, grantId, before));
  assert.equal(runs.n, 0);
});

test("linked work counts against concurrent until it is finished", () => {
  const { db, grantId, effect } = gated({ limits: { ...limits, concurrent: 1 } });
  addOrder(db, "t/b");
  link(db, "t/b", grantId);
  assert.equal(workOf(db, "t/b")!.grantId, grantId);
  const asked = operation(db, grantId, { action: "hand_in" });
  refused("over_limit", () => act(db, asked, authority, effect, before));
  db.prepare("UPDATE orders SET state = 'merged' WHERE order_id = 't/b'").run();
  assert.equal(act(db, asked, authority, effect, before).repeated, false);
});

test("a confirmation allows one exact action once", () => {
  const { db, runs, effect } = gated();
  const asked = operation(db, "", { grantId: undefined });
  const confirm = () => confirmAction(db, authority, asked, before).confirmationId;
  const confirmationId = confirm();
  const unchanged = records(db);
  for (const altered of [{ action: "merge" }, { input: "else" }, { target: "t/b", revision: null }]) {
    refused("confirmation_mismatch", () => act(db, { ...asked, ...altered, confirmationId }, authority, effect, before));
  }
  refused("confirmation_mismatch", () =>
    act(db, { ...asked, confirmationId }, { ...authority, route: "changed" }, effect, before));
  assert.equal(runs.n, 0);
  assert.deepEqual(records(db), unchanged);

  act(db, { ...asked, confirmationId }, authority, effect, before);
  refused("confirmation_used", () => act(db, { ...asked, id: "again", confirmationId }, authority, effect, before));
  const late = confirm();
  refused("confirmation_expired", () => act(db, { ...asked, id: "late", confirmationId: late }, authority, effect, after));
  refused("confirmation_used", () => act(db, { ...asked, id: "late", confirmationId: late }, authority, effect, before));
  assert.equal(runs.n, 1);
});

test("a revoke stops an operation only when it commits first", () => {
  for (const revokeFirst of [true, false]) {
    const path = join(mkdtempSync(join(root, "delegation-")), "churn.sqlite");
    const [owner, assistant] = [openDb(path), openDb(path)];
    addOrder(owner, "t/a");
    const { grantId } = issueGrant(owner, authority, "issue", input(), before);
    link(owner, "t/a", grantId);
    const asked = operation(assistant, grantId);
    const run = () => act(assistant, asked, authority, () => "done", before);
    if (revokeFirst) {
      revokeGrant(owner, authority, "r", grantId, before);
      refused("revoked", run);
    } else {
      run();
      revokeGrant(owner, authority, "r", grantId, before);
    }
    const committed = owner.prepare("SELECT 1 FROM operations WHERE operation_id = 'op' AND outcome = 'committed'").all();
    assert.equal(committed.length, revokeFirst ? 0 : 1);
  }
});

test("a bad path pattern is refused", () => {
  const db = newDb();
  for (const pattern of ["/etc/passwd", "../x", "src/../x", "src/*", "**", "src/**/a", "src/", ""]) {
    for (const scope of [{ paths: [pattern], leave: [] }, { paths: [], leave: [pattern] }]) {
      refused("bad_path", () => issueGrant(db, authority, "1", input({ scope }), before));
    }
  }
});
