import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Db, insertOperation, openDb, readSnapshot } from "../../src/db.ts";
import { driverGrantReport } from "../../src/delegated-report.ts";
import { driverFloor } from "../../src/driver-floor.ts";
import { driverAuthority, issueDriverGrant, revokeDriverGrant } from "../../src/driver-grant.ts";

test("driver grants show only committed action targets of the project without writing", async () => {
  const root = mkdtempSync(join(tmpdir(), "floor-grant-"));
  const db = openDb(join(root, "state.sqlite"));
  const previous = { state: process.env.CHURN_STATE_DIR, config: process.env.CHURN_CONFIG_DIR, session: process.env.HC_SESSION };
  process.env.CHURN_STATE_DIR = join(root, "state");
  process.env.CHURN_CONFIG_DIR = join(root, "config");
  process.env.HC_SESSION = "floor-grant-test";
  try {
    const now = new Date("2027-01-01T00:00:00Z");
    const until = "2027-01-02T00:00:00.000Z";
    const authority = driverAuthority({ repo: root, side: "work", account: "account", route: "route" });
    const revoked = issueDriverGrant(db, authority, until, now);
    revokeDriverGrant(db, root, now);
    const active = issueDriverGrant(db, authority, until, now);
    const other = issueDriverGrant(db, { ...authority, repo: join(root, "other") }, until, now);
    const add = (action: string, target: string, result: unknown, outcome: "committed" | "refused" = "committed") =>
      insertOperation(db, { id: action + outcome, repo: root, grantId: active.grantId, confirmationId: null,
        actor: "driver", model: null, action, target, revision: "secret revision", inputHash: "secret hash", outcome, result });
    add("answer", "request-1", { text: "secret answer" });
    add("hand_in", "request-2", { orders: [{ order: "order-1", slug: "secret" }, { order: "order-2" }] });
    add("reply", "order-1", { text: "secret reply" });
    add("hold", "order-1", {});
    add("release", "order-1", {});
    add("retire_task", "order-1", { task: 3, reason: "secret reason" });
    add("merge", "order-1", { commit: "secret commit" });
    add("answer", "refused", {}, "refused");
    db.exec("PRAGMA query_only = ON");
    const grants = driverGrantReport(db, root, now);
    assert.deepEqual(grants.map(({ grantId, state }) => [grantId, state]), [[revoked.grantId, "revoked"], [active.grantId, "active"]]);
    assert.deepEqual(grants[1]!.operations, [
      { id: "answercommitted", action: "answer", request: "request-1" },
      { id: "hand_incommitted", action: "hand_in", request: "request-2", orders: ["order-1", "order-2"] },
      { id: "replycommitted", action: "reply", order: "order-1" },
      { id: "holdcommitted", action: "hold", order: "order-1" },
      { id: "releasecommitted", action: "release", order: "order-1" },
      { id: "retire_taskcommitted", action: "retire_task", order: "order-1", task: 3 },
    ]);
    assert.equal(driverGrantReport(db, root, new Date(until))[1]!.state, "expired");
    assert.deepEqual(driverGrantReport(db, join(root, "other"), now).map((g) => g.grantId), [other.grantId]);

    const deps = {
      project: async () => ({ repo: root, id: "test", account: "account", config: { factories: [], accounts: {} } }) as unknown as Awaited<ReturnType<typeof import("../../src/driver-project.ts").driverProject>>,
      read: <T>(read: (database: Db) => T) => ({ found: [readSnapshot(db, () => read(db))], unread: [] }),
      evidence: async () => ({ trace: {}, history: {}, sources: {} }) as never,
    };
    const originalLog = console.log;
    const output: string[] = [];
    console.log = (line: string) => { output.push(line); };
    try {
      await driverFloor(root, {}, deps);
      await driverFloor(root, { details: true }, deps);
    } finally {
      console.log = originalLog;
    }
    const compact = JSON.parse(output[0]!);
    const detailed = JSON.parse(output[1]!);
    assert.deepEqual(Object.keys(compact), ["about", "repo", "waiting", "running", "requests", "homePatches"]);
    const expected = driverGrantReport(db, root);
    assert.deepEqual(detailed.delegation.grants, expected);
    assert.deepEqual(detailed.delegation.grants.map((g: { grantId: string }) => g.grantId), [revoked.grantId, active.grantId]);
    assert.deepEqual(detailed.delegation.grants[1].operations, grants[1]!.operations);
  } finally {
    db.close();
    for (const [name, value] of Object.entries({ CHURN_STATE_DIR: previous.state, CHURN_CONFIG_DIR: previous.config, HC_SESSION: previous.session })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
