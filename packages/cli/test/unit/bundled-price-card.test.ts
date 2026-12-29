import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { directorySource, loadDefinition, type Source } from "@churn/definition";
import { bundledCard } from "../../src/list-price.ts";
import { renderStarter } from "../../src/onboard-starter.ts";
import { pricingModel } from "../../src/pricing-model.ts";

const rates = (input: number, output: number, fiveMinutes: number, oneHour: number | undefined, cacheRead: number) => ({
  input_cost_per_token: input,
  output_cost_per_token: output,
  cache_creation_input_token_cost: fiveMinutes,
  ...(oneHour === undefined ? {} : { cache_creation_input_token_cost_above_1hr: oneHour }),
  cache_read_input_token_cost: cacheRead,
});

test("the bundled card has the owner's rates for the factory models", () => {
  assert.deepEqual(bundledCard().models, {
    "claude-opus-5-6": rates(0.000004, 0.00002, 0.000005, 0.000008, 0.0000002),
    "claude-sonnet-5-6": rates(0.000002, 0.00001, 0.0000025, 0.000004, 0.0000001),
    "claude-fable-5-2": rates(0.000008, 0.00004, 0.00001, 0.000016, 0.0000002),
    "claude-haiku-5-5": rates(0.0000001, 0.0000005, 0.000000125, 0.0000002, 0.00000001),
    "gpt-6.2-sol": rates(0.000002, 0.00001, 0.0000025, undefined, 0.0000001),
    "gpt-6-luna": rates(0.0000001, 0.0000005, 0.000000125, undefined, 0.00000001),
  });
});

test("every role of this repository and of the starter has a model on the bundled card", async () => {
  const files = await renderStarter({ id: "id", account: "personal", owner: "local", name: "name", target: "main" });
  const starter: Source = {
    list: async (directory) => Object.keys(files).filter((path) => path.startsWith(`${directory}/`)),
    read: async (path) => files[path],
  };
  const repository = directorySource(fileURLToPath(new URL("../../../../", import.meta.url)));
  for (const source of [{ ...repository, defaultBranch: undefined }, starter]) {
    const loaded = await loadDefinition(source);
    assert.ok(loaded.ok, JSON.stringify(loaded.problems));
    for (const [name, { harness }] of Object.entries(loaded.definition.roles)) {
      const model = pricingModel(harness);
      assert.ok(model && Object.hasOwn(bundledCard().models, model), `${name}: ${harness.type} ${harness.model}`);
    }
  }
});

test("a declared name stands for a card model only under its own harness", () => {
  assert.equal(pricingModel({ type: "claude-code", model: "claude-haiku-5-5" }), "claude-haiku-5-5");
  for (const [type, model] of [
    ["claude-code", "haiku"],
    ["claude-code", "toString"],
    ["pi", "toString"],
    ["pi", "opus"],
    ["pi", "claude-opus-5-6"],
    ["pi", "openai-codex/gpt-6.3-astra"],
    ["toString", "opus"],
  ] as const) {
    assert.equal(pricingModel({ type, model }), undefined, `${type} ${model}`);
  }
});
