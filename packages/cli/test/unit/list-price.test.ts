import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { bundledCard, configuredCard, loadPriceCard, type PriceCard, priceOf, type RunTokens } from "../../src/list-price.ts";

const root = mkdtempSync(join(tmpdir(), "churn-price-"));
after(() => rmSync(root, { recursive: true, force: true }));

const million = 1_000_000;
const run = (over: Partial<RunTokens> = {}): RunTokens => ({
  model: "claude-sonnet-5-6", inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, outputTokens: 0,
  cacheCreation5mTokens: null, cacheCreation1hTokens: null, ...over,
});

function priced(over: Partial<RunTokens>, card: PriceCard = bundledCard()) {
  const price = priceOf(run(over), card);
  assert.ok("usd" in price, JSON.stringify(price));
  // Dollars are not rounded, so compare them to nine places.
  const usd = Object.fromEntries(Object.entries(price.usd).map(([kind, value]) => [kind, Number(value.toFixed(9))]));
  return { usd, fiveMinuteRate: price.fiveMinuteRate, ...(price.oneHourRate && { oneHourRate: true }) };
}

const file = (name: string, content: unknown) => {
  const path = join(root, name);
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
};

test("the bundled card prices each kind of token at its own rate", () => {
  const all = { inputTokens: million, cacheReadTokens: million, cacheCreationTokens: 2 * million, outputTokens: million };
  assert.deepEqual(priced({ ...all, cacheCreation5mTokens: million, cacheCreation1hTokens: million }), {
    usd: { input: 2, cacheRead: 0.1, cacheCreation: 6.5, output: 10 },
    fiveMinuteRate: false,
  });
});

test("cache creation with no recorded lifetime is priced at the 5-minute rate, and that is said", () => {
  const creation = (price: ReturnType<typeof priced>) => [price.usd.cacheCreation, price.fiveMinuteRate];
  assert.deepEqual(creation(priced({ cacheCreationTokens: million })), [2.5, true]);
  const partly = { cacheCreationTokens: 3 * million, cacheCreation5mTokens: million, cacheCreation1hTokens: million };
  assert.deepEqual(creation(priced(partly)), [9, true]);
});

test("cache creation of Claude Code with no recorded lifetime is priced at the 1-hour rate", () => {
  const creation = (over: Partial<RunTokens>) => {
    const price = priced({ cacheCreationTokens: 3 * million, ...over });
    return [price.usd.cacheCreation, price.fiveMinuteRate, price.oneHourRate ?? false];
  };
  const partly = { cacheCreation5mTokens: million, cacheCreation1hTokens: million };
  const fully = { cacheCreation5mTokens: 2 * million, cacheCreation1hTokens: million };
  assert.deepEqual(creation({ harness: "claude-code" }), [12, false, true]);
  assert.deepEqual(creation({ harness: "claude-code", ...partly }), [10.5, false, true]);
  assert.deepEqual(creation({ harness: "claude-code", ...fully }), [9, false, false]);
  for (const harness of ["pi", null, undefined]) {
    assert.deepEqual(creation({ harness }), [7.5, true, false], String(harness));
    assert.deepEqual(creation({ harness, ...partly }), [9, true, false], String(harness));
  }
  const part = { model: "claude-sonnet-5-6", tokens: { input: 0, cacheRead: 0, cacheCreation: million, output: 0 } };
  assert.deepEqual(creation({ harness: "claude-code", modelParts: [part, part] }), [8, false, true]);
});

test("without the rate that it needs a run has no price, and the other rate is not used", () => {
  const card: PriceCard = {
    path: "card",
    models: { five: { cache_creation_input_token_cost: 1 }, hour: { cache_creation_input_token_cost_above_1hr: 1 } },
  };
  const why = (model: string, harness: string, over: Partial<RunTokens> = {}) =>
    priceOf(run({ model, harness, cacheCreationTokens: 1, ...over }), card);
  assert.deepEqual(why("five", "claude-code"), { unpriced: "no rate" });
  assert.deepEqual(why("hour", "pi"), { unpriced: "no rate" });
  assert.ok("usd" in why("five", "claude-code", { cacheCreation5mTokens: 1 }));
  assert.ok("usd" in why("hour", "claude-code"));
});

test("zero tokens cost nothing, and unknown tokens, model or card entry leave a run unpriced", () => {
  assert.deepEqual(priced({}).usd, { input: 0, cacheRead: 0, cacheCreation: 0, output: 0 });
  const why = (over: Partial<RunTokens>) => priceOf(run(over), bundledCard());
  assert.deepEqual(why({ outputTokens: null }), { unpriced: "no tokens" });
  assert.deepEqual(why({ model: null }), { unpriced: "no model" });
  for (const model of ["claude-sonnet-5", "anthropic/claude-sonnet-5-6", "toString"]) {
    assert.deepEqual(why({ model }), { unpriced: "model not on the card" }, model);
  }
});

test("a missing or null rate matters only for tokens of its kind, and a zero rate is a price", () => {
  const card = loadPriceCard(file("partial.json", { m: { input_cost_per_token: 0, output_cost_per_token: null } }));
  assert.deepEqual(priced({ model: "m", inputTokens: million }, card).usd, {
    input: 0, cacheRead: 0, cacheCreation: 0, output: 0,
  });
  for (const over of [{ outputTokens: 1 }, { cacheReadTokens: 1 }, { cacheCreationTokens: 1 }]) {
    assert.deepEqual(priceOf(run({ model: "m", ...over }), card), { unpriced: "no rate" }, JSON.stringify(over));
  }
});

const tokens = (input: number, cacheRead: number, cacheCreation: number, output: number) =>
  ({ input, cacheRead, cacheCreation, output });

test("a split run is priced part by part, and not at all if one part has no price", () => {
  const rates = (rate: number) => ({
    input_cost_per_token: rate, output_cost_per_token: 2 * rate, cache_read_input_token_cost: 3 * rate,
    cache_creation_input_token_cost: 4 * rate, cache_creation_input_token_cost_above_1hr: 5 * rate,
  });
  const card: PriceCard = { path: "card", models: { a: rates(1), b: rates(10), bare: {} } };
  const first = { model: "a", tokens: tokens(1, 1, 2, 1), cacheLifetimes: { fiveMinutes: 1, oneHour: 1 } };
  const second = { model: "b", tokens: tokens(1, 1, 1, 1) };
  const split = { model: "a", inputTokens: 2, cacheReadTokens: 2, cacheCreationTokens: 3, outputTokens: 2 };
  assert.deepEqual(priced({ ...split, modelParts: [first, second] }, card), {
    usd: { input: 11, cacheRead: 33, cacheCreation: 49, output: 22 },
    fiveMinuteRate: true,
  });
  assert.equal(priced({ ...split, modelParts: [first] }, card).fiveMinuteRate, false);
  for (const [model, unpriced] of [[null, "no model"], ["c", "model not on the card"], ["bare", "no rate"]] as const) {
    const modelParts = [first, { ...second, model }];
    assert.deepEqual(priceOf(run({ ...split, modelParts }), card), { unpriced }, String(model));
  }
  assert.deepEqual(priced({ model: "a", inputTokens: 1, modelParts: null }, card).usd.input, 1);
});

test("a bad card is refused by its path, and a bad rate also by model and field", () => {
  const missing = join(root, "none.json");
  for (const path of [missing, file("text.json", "{"), file("array.json", []), file("flat.json", { m: 1 })]) {
    assert.throws(() => loadPriceCard(path), (error: Error) => error.message.startsWith(`${path}: `), path);
  }
  for (const rate of ["0.1", -1, true]) {
    const path = file("rate.json", { m: { input_cost_per_token: rate } });
    assert.throws(() => priceOf(run({ model: "m" }), loadPriceCard(path)), {
      message: `${path}: m input_cost_per_token is not a price`,
    });
  }
});

test("the card that the config names replaces the bundled one, and never falls back to it", async () => {
  const config = (text: string) => file("config.yaml", text);
  config("maxWorkers: 2\n");
  assert.equal(await configuredCard(root), bundledCard());
  const own = file("own.json", { m: {} });
  config(`reporting: { priceCardPath: ${JSON.stringify(own)} }\n`);
  assert.deepEqual(await configuredCard(root), { path: own, models: { m: {} } });
  config(`reporting: { priceCardPath: ${JSON.stringify(join(root, "gone.json"))} }\n`);
  await assert.rejects(configuredCard(root), /gone\.json: the price card cannot be read/);
});
