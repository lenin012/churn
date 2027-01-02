import assert from "node:assert/strict";
import { test } from "node:test";
import { priceChangeOf, priceChangeText } from "../../src/report-price-change.ts";
import { assembleReport, reportText } from "../../src/report.ts";
import type { Run } from "../../src/run-usage.ts";

const card = { path: "card", models: { cheap: { input_cost_per_token: 1 }, costly: { input_cost_per_token: 2 } } };
const run = (runId: string, role: string, endedAt: string, inputTokens: number, model = "cheap"): Run => ({
  runId, role, endedAt, startedAt: "2026-01-01T00:00:00Z", orderId: runId, requestId: null, model,
  inputTokens, cacheReadTokens: 0, cacheCreationTokens: 0, outputTokens: 0, cacheCreation5mTokens: null,
  cacheCreation1hTokens: null, modelCalls: null, refusedCalls: null, result: null, outcome: null,
});
const at = (day: number) => Date.parse(`2026-01-0${day}T00:00:00Z`);
const windowOf = (from: number, ordersLanded: number | null, listPriceUsdPerLanding: number | null) =>
  ({ from: at(from), to: at(from + 1), ordersLanded, listPriceUsdPerLanding });

test("attributes changes in runs, tokens and price with the boundary in the current window", () => {
  const runs = [run("a", "worker", "2026-01-01T12:00:00Z", 2),
    run("b", "worker", "2026-01-02T00:00:00Z", 4, "costly"),
    run("c", "worker", "2026-01-02T12:00:00Z", 4, "costly"),
    run("e", "worker", "2026-01-02T13:00:00Z", 4, "costly"),
    run("d", "reviewer", "2026-01-01T12:00:00Z", 3)];
  const found = priceChangeOf(runs, card, windowOf(1, 1, 5), windowOf(2, 2, 12));
  assert.deepEqual(found.roles, [
    { role: "reviewer", runsPerLanding: -3, tokensPerRun: 0, pricePerToken: 0 },
    { role: "worker", runsPerLanding: 1, tokensPerRun: 3, pricePerToken: 6 },
  ]);
  assert.deepEqual(found.contributions, { runsPerLanding: -2, tokensPerRun: 3, pricePerToken: 6 });
  assert.equal(found.sum, 7);
});

test("split runs count once, exclude unpriced parts and do not add reasoning tokens", () => {
  const part = (model: string, input: number) => ({ model, tokens: { input, cacheRead: 0, cacheCreation: 0, output: 0 } });
  const good = { ...run("good", "worker", "2026-01-01T12:00:00Z", 99), modelParts: [part("cheap", 1), part("cheap", 2)], reasoningOutputTokens: 50 };
  const bad = { ...run("bad", "worker", "2026-01-01T12:00:00Z", 99), modelParts: [part("cheap", 100), part("missing", 100)] };
  const found = priceChangeOf([good, bad, run("current", "worker", "2026-01-02T12:00:00Z", 6)], card,
    windowOf(1, 1, 3), windowOf(2, 1, 6));
  assert.equal(found.previous.unpricedRuns, 1);
  assert.equal(found.previous.unpriced[0]?.reason, "model not on the card");
  assert.deepEqual(found.contributions, { runsPerLanding: 0, tokensPerRun: 3, pricePerToken: 0 });
});

test("reports each unavailable window and its unpriced runs", () => {
  for (const [landings, price, reason] of [[null, null, "unknown landing count"], [0, null, "zero landings"], [1, null, "unavailable list price"]] as const) {
    for (const side of [0, 1]) {
      const windows = [windowOf(1, 1, 1), windowOf(2, 1, 1)];
      windows[side] = windowOf(side + 1, landings, price);
      const runs = [run("old-missing", "worker", "2026-01-01T12:00:00Z", 1, "missing"),
        run("new-missing", "reviewer", "2026-01-02T12:00:00Z", 1, "missing")];
      const found = priceChangeOf(runs, card, windows[0]!, windows[1]!);
      assert.equal(found[side ? "current" : "previous"].reason, reason);
      assert.equal(found.contributions, undefined);
      assert.equal(found.roles, undefined);
      assert.equal(found.sum, undefined);
      assert.equal("remainder" in found, false);
      const text = priceChangeText(found).join("\n");
      assert.match(text, new RegExp(reason));
      for (const [name, id, role] of [["previous", "old-missing", "worker"], ["current", "new-missing", "reviewer"]] as const) {
        assert.equal(found[name].unpricedRuns, 1);
        assert.deepEqual(found[name].unpriced, [{ runId: id, role, orderId: id, requestId: null, reason: "model not on the card" }]);
        assert.ok(text.includes(`${name}: ${found[name].reason ?? "available"}; unpricedRuns: 1`));
        assert.ok(text.includes(`${id}, role: ${role}, orderId: ${id}, requestId: null, reason: model not on the card`));
      }
      assert.doesNotMatch(text, /contributions:|  sum:|  remainder:/);
    }
  }
});

test("assembly adds the explanation only with the previous window", () => {
  const plain = assembleReport("repo", at(2), at(3), [], card);
  const found = assembleReport("repo", at(2), at(3), [], card, true);
  assert.equal("priceChange" in plain, false);
  assert.deepEqual(Object.keys(found.previous!), ["from", "to", "usage"]);
  assert.ok(found.priceChange);
  assert.doesNotMatch(reportText(plain), /Why the price per landing changed/);
  assert.match(reportText(found), /Previous window[\s\S]*Why the price per landing changed[\s\S]*Project/);
  assert.match(reportText(found), /The comparison replaces runs per landing/);
});

test("assembly renders an available comparison from its recorded landings and runs", () => {
  const groups: Parameters<typeof assembleReport>[3][number]["groups"] = [1, 2].map((day) => {
    const id = `order-${day}`;
    const endedAt = `2026-01-0${day}T12:00:00Z`;
    return { key: id, orders: [{ orderId: id, repo: "repo", slug: id, title: id, featureId: null, featureTitle: null, state: "merged",
      homePatch: 0, landing: 0, mergedCommit: null, blockCause: null, ownerActionKind: null, handedInAt: null,
      mergedAt: endedAt, restoredLandedAt: null, updatedAt: endedAt,
      createdAt: "2026-01-01T00:00:00Z", requestId: null, lane: null, landedLines: null,
      restoredLines: null, firstPass: null, restoredFirstPass: null }], attempts: [], gates: [], reviewReports: [],
    changes: [], events: [], ownerGates: [], started: new Set<string>(), runs: [] };
  });
  const records: Parameters<typeof assembleReport>[3] = [{ groups, fullRuns: [], sessions: [], feedback: [], notes: [],
    orders: [], attempts: [], attemptArtifacts: [], holdCoverage: [], holdIntervals: [],
    runs: [run("before", "worker", "2026-01-01T12:00:00Z", 2), run("after", "worker", "2026-01-02T12:00:00Z", 6)] }];
  const found = assembleReport("repo", at(2), at(3), records, card, true);
  assert.equal(found.previous!.usage.window.listPriceUsdPerLanding, 2);
  assert.equal(found.usage.window.listPriceUsdPerLanding, 6);
  assert.deepEqual(found.priceChange!.contributions, { runsPerLanding: 0, tokensPerRun: 4, pricePerToken: 0 });
  assert.equal(found.priceChange!.sum, found.usage.window.listPriceUsdPerLanding! - found.previous!.usage.window.listPriceUsdPerLanding!);
  assert.equal("remainder" in JSON.parse(JSON.stringify(found.priceChange)), false);
  const text = reportText(found);
  assert.match(text, /Previous window[\s\S]*Why the price per landing changed[\s\S]*Project/);
  assert.match(text, /The comparison replaces runs per landing, then tokens per run, then price per token, and credits combined effects to the later factor\./);
  assert.match(text, /contributions: runsPerLanding: \$0\.0000, tokensPerRun: \$4\.0000, pricePerToken: \$0\.0000/);
  assert.match(text, /sum: \$4\.0000/);
  assert.doesNotMatch(text, /remainder:/);
});

test("identical factors at a rounding midpoint have no contributions", () => {
  const midpointCard = { path: "card", models: { cheap: { input_cost_per_token: 0.03125 } } };
  const runs = [1, 2].flatMap((day) => Array.from({ length: 49 }, (_, i) =>
    run(`${day}-${i}`, "worker", `2026-01-0${day}T12:00:00Z`, i === 0 ? 1 : 0)));
  const found = priceChangeOf(runs, midpointCard, windowOf(1, 1, 0.03125), windowOf(2, 1, 0.03125));
  assert.deepEqual(found.contributions, { runsPerLanding: 0, tokensPerRun: 0, pricePerToken: 0 });
  assert.deepEqual(found.roles, [{ role: "worker", runsPerLanding: 0, tokensPerRun: 0, pricePerToken: 0 }]);
  assert.equal(found.sum, 0);
});

test("equal multi-role boundaries retain the anchored midpoint", () => {
  const midpointCard = { path: "card", models: {
    large: { input_cost_per_token: 0.03125 - 2 ** -58 },
    tiny: { input_cost_per_token: 2 ** -60 },
  } };
  const runs = [1, 2].flatMap((day) => [
    run(`${day}-a`, "a", `2026-01-0${day}T12:00:00Z`, 1, "large"),
    run(`${day}-b1`, "b", `2026-01-0${day}T12:00:00Z`, 1, "tiny"),
    run(`${day}-b2`, "b", `2026-01-0${day}T12:00:00Z`, 1, "tiny"),
  ]);
  const total = (0.03125 - 2 ** -58) + 2 ** -60 + 2 ** -60;
  const found = priceChangeOf(runs, midpointCard, windowOf(1, 1, total), windowOf(2, 1, total));
  assert.deepEqual(found.contributions, { runsPerLanding: 0, tokensPerRun: 0, pricePerToken: 0 });
  assert.deepEqual(found.roles, ["a", "b"].map((role) =>
    ({ role, runsPerLanding: 0, tokensPerRun: 0, pricePerToken: 0 })));
  assert.equal(found.sum, 0);
});

test("identical factors ignore usage total differences from run ordering", () => {
  const large = 0.03125 - 2 ** -58;
  const tiny = 2 ** -60;
  const midpointCard = { path: "card", models: {
    large: { input_cost_per_token: large }, tiny: { input_cost_per_token: tiny },
  } };
  const dayRuns = (day: number) => [
    run(`${day}-a`, "a", `2026-01-0${day}T12:00:00Z`, 1, "large"),
    run(`${day}-b1`, "b", `2026-01-0${day}T12:00:00Z`, 1, "tiny"),
    run(`${day}-b2`, "b", `2026-01-0${day}T12:00:00Z`, 1, "tiny"),
  ];
  const [a, b, c] = dayRuns(2);
  const found = priceChangeOf([...dayRuns(1), b!, c!, a!], midpointCard,
    windowOf(1, 1, large + tiny + tiny), windowOf(2, 1, tiny + tiny + large));
  assert.deepEqual(found.contributions, { runsPerLanding: 0, tokensPerRun: 0, pricePerToken: 0 });
  assert.deepEqual(found.roles, ["a", "b"].map((role) =>
    ({ role, runsPerLanding: 0, tokensPerRun: 0, pricePerToken: 0 })));
  assert.equal(found.sum, 0);
});

test("fractional allocations reconcile and zero token runs remain priced", () => {
  const runs = [run("a", "a", "2026-01-01T12:00:00Z", 1), run("b", "b", "2026-01-01T12:00:00Z", 1),
    run("c", "a", "2026-01-02T12:00:00Z", 0), run("d", "b", "2026-01-02T12:00:00Z", 1)];
  const found = priceChangeOf(runs, card, windowOf(1, 3, 2 / 3), windowOf(2, 3, 1 / 3));
  assert.deepEqual(found.roles, [
    { role: "a", runsPerLanding: 0, tokensPerRun: -0.3333, pricePerToken: 0 },
    { role: "b", runsPerLanding: 0, tokensPerRun: -0.0001, pricePerToken: 0 },
  ]);
  assert.deepEqual(found.contributions, { runsPerLanding: 0, tokensPerRun: -0.3334, pricePerToken: 0 });
  assert.equal(found.sum, -0.3334);
  assert.equal(found.sum, (Math.round(1 / 3 * 10000) - Math.round(2 / 3 * 10000)) / 10000);
  assert.match(priceChangeText(found).join("\n"), /sum: \$-0\.3334/);
});
