import assert from "node:assert/strict";
import { test } from "node:test";
import { cacheLifetimeOf, lifetimeRuns, type Run, summarize, wrongLifetime } from "../../src/run-usage.ts";
import type { Records } from "../../src/timing.ts";

test("a split run counts once, names each part without a price, and lacks a model only where a part does", () => {
  const part = (model: string | null) => ({ model, tokens: { input: 1, cacheRead: 0, cacheCreation: 0, output: 0 } });
  const run = (tokensLowerBound: number | null, ...models: (string | null)[]) => ({
    model: "known", inputTokens: models.length, cacheReadTokens: 0, cacheCreationTokens: 0, outputTokens: 0,
    cacheCreation5mTokens: null, cacheCreation1hTokens: null, modelParts: models.map(part), tokensLowerBound,
  }) as unknown as Run;
  const card = { path: "card", models: { known: { input_cost_per_token: 1 }, bare: {} } };
  const found = summarize([run(0, "known", "new", "bare"), run(1, "known"), run(null, "known", null)], card);
  assert.deepEqual(
    [found.runs, found.tokens?.input, found.listPriceUsd, found.unpricedRuns, found.partial, found.lowerBoundRuns],
    [3, 6, 1, 2, true, 1],
  );
  assert.deepEqual([found.missingPriceModels, found.missingModelRuns], [["bare", "new"], 1]);
});

test("the model counts add up to the priced runs, and an unpriced run is in none of them", () => {
  const run = (modelSource: string | null, over: object = {}) => ({
    model: "known", modelSource, harness: "claude-code", inputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0,
    outputTokens: 0, cacheCreation5mTokens: null, cacheCreation1hTokens: null, ...over,
  }) as unknown as Run;
  const card = {
    path: "card", models: { known: { input_cost_per_token: 1, cache_creation_input_token_cost_above_1hr: 1 } },
  };
  const part = { model: "known", tokens: { input: 1, cacheRead: 0, cacheCreation: 1, output: 0 } };
  const found = summarize([
    run(null, { modelParts: [part, part], inputTokens: 2, cacheCreationTokens: 2 }),
    run("restored", { cacheCreationTokens: 1 }),
    run("restored"),
    run("inferred"),
    run("inferred", { model: "new" }),
    run(null, { model: null }),
  ], card);
  assert.deepEqual(
    [found.runs, found.unpricedRuns, found.recordedModelRuns, found.restoredModelRuns, found.inferredModelRuns,
      found.oneHourRateRuns, found.fiveMinuteRateRuns],
    [6, 2, 1, 2, 1, 2, 0],
  );
});

const writes = (promptCacheTtl: "5m" | "1h" | null, total: number | null, five: number | null, hour: number | null) =>
  ({ promptCacheTtl, cacheCreationTokens: total, cacheCreation5mTokens: five, cacheCreation1hTokens: hour });

test("a write at the other lifetime is wrong, also beside writes that are not split", () => {
  assert.deepEqual(cacheLifetimeOf(writes("5m", 100, 60, 40)), { is: "wrong", tokens: 40 });
  assert.deepEqual(cacheLifetimeOf(writes("1h", 100, 40, 60)), { is: "wrong", tokens: 40 });
  assert.deepEqual(cacheLifetimeOf(writes("5m", 100, null, 30)), { is: "wrong", tokens: 30 });
  assert.deepEqual(cacheLifetimeOf(writes("5m", null, null, 30)), { is: "wrong", tokens: 30 });
});

test("only a full split at the declared lifetime is clean", () => {
  assert.deepEqual(cacheLifetimeOf(writes("5m", 100, 100, 0)), { is: "clean" });
  assert.deepEqual(cacheLifetimeOf(writes("1h", 100, null, 100)), { is: "clean" });
  for (const run of [
    writes(null, 100, 0, 100), writes("5m", 100, null, null), writes("5m", null, 100, 0), writes("5m", 100, 60, 0),
    writes("1h", 100, null, 60),
  ]) {
    assert.deepEqual(cacheLifetimeOf(run), { is: "unknown" }, JSON.stringify(run));
  }
});

test("a run that two models share counts once, from its own counts", () => {
  const part = { model: "m", tokens: { input: 0, cacheRead: 0, cacheCreation: 50, output: 0 } };
  const split = { ...writes("5m", 100, 60, 40), modelParts: [part, part] };
  assert.deepEqual(wrongLifetime([split, writes("5m", 100, 100, 0)]), { wrongLifetimeRuns: 1, wrongLifetimeTokens: 40 });
});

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
