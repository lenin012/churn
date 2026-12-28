import { root } from "./env.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { UserConfig } from "@churn/contracts";
import { authorityFrom } from "../src/admission.ts";
import { type Db, openDb } from "../src/db.ts";
import {
  adjustGrant, type DelegationCode, DelegationError, type GrantInput, issueGrant, liveGrant, pauseGrant, resumeGrant,
  revokeGrant,
} from "../src/delegation.ts";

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

test("a bad path pattern is refused", () => {
  const db = newDb();
  for (const pattern of ["/etc/passwd", "../x", "src/../x", "src/*", "**", "src/**/a", "src/", ""]) {
    for (const scope of [{ paths: [pattern], leave: [] }, { paths: [], leave: [pattern] }]) {
      refused("bad_path", () => issueGrant(db, authority, "1", input({ scope }), before));
    }
  }
});
