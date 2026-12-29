import assert from "node:assert/strict";
import { test } from "node:test";
import { lifetimeRuns } from "../../src/run-usage.ts";
import type { Records } from "../../src/timing.ts";

test("a request's curator runs count only with its first order, and an attempt that did not start is no run", () => {
  const orders = [{ orderId: "t/a", requestId: "r" }, { orderId: "t/b", requestId: "r" }];
  const records = {
    orders,
    attempts: [
      { orderId: "t/a", role: "implementer", result: "reported" },
      { orderId: "t/a", role: "implementer", result: "not_started" },
      { orderId: "t/b", role: "reviewer", result: "reported" },
    ],
    piRuns: [
      { kind: "curator", orderId: null, requestId: "r" },
      { kind: "foreman", orderId: "t/b", requestId: null },
    ],
  } as unknown as Records;
  const roles = (order: number) =>
    lifetimeRuns([records.orders[order]!], records).map((run) => run.role);
  assert.deepEqual(roles(0), ["implementer", "curator"]);
  assert.deepEqual(roles(1), ["reviewer", "foreman"]);
});
