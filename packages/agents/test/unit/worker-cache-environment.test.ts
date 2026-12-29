// A worker's prompt cache lifetime comes from its role alone (ADR 0108). Nothing is started.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UserConfig } from "@churn/contracts";
import { launchEnvironment } from "../../src/launch.ts";

const names = [
  "FORCE_PROMPT_CACHING_5M",
  "CLAUDE_CODE_PROMPT_CACHE_TTL",
  "CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL",
  "ENABLE_PROMPT_CACHING_1H",
];
const all = (value: string) => Object.fromEntries(names.map((name) => [name, value]));

const config = (values: Record<string, string>, secretEnv: Record<string, string>): UserConfig => ({
  factories: [],
  trees: [],
  maxWorkers: 1,
  allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
  accounts: { a: { env: values, secretEnv } },
  secrets: Object.fromEntries(["CHURN_TEST_SOURCE", ...names].map((name) => [name, { env: "CHURN_TEST_SOURCE" }])),
});
process.env.CHURN_TEST_SOURCE = "secret";
const inherited = all("inherited");

/** The four variables of a launch in which every source that can set one does. */
function cacheVariables(options: { harness?: string; promptCacheTtl?: "5m" | "1h" }, driver = false) {
  const conflicting = [
    { config: config(all("account"), {}), secrets: [] },
    { config: config({}, Object.fromEntries(names.map((name) => [name, "CHURN_TEST_SOURCE"]))), secrets: [] },
    { config: config({}, {}), secrets: names },
  ];
  return conflicting.map(({ config, secrets }) => {
    const env = launchEnvironment(config, { account: "a", secrets, ...options }, inherited, { driver });
    return Object.fromEntries(names.filter((name) => env[name] !== undefined).map((name) => [name, env[name]]));
  });
}
const every = (expected: Record<string, string>) => [expected, expected, expected];

test("a Claude Code worker gets only the variables of its role's lifetime", () => {
  const harness = "claude-code";
  assert.deepEqual(cacheVariables({ harness, promptCacheTtl: "5m" }), every({ FORCE_PROMPT_CACHING_5M: "1" }));
  assert.deepEqual(
    cacheVariables({ harness, promptCacheTtl: "1h" }),
    every({ CLAUDE_CODE_PROMPT_CACHE_TTL: "1h", CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "1h" }),
  );
  assert.deepEqual(cacheVariables({ harness }), every({}));
});

test("another harness, the driver and a launch without a harness keep their values", () => {
  // Inherited `CLAUDE*` variables are dropped from every launch, and nothing else of the four is.
  const kept = { FORCE_PROMPT_CACHING_5M: "inherited", ENABLE_PROMPT_CACHING_1H: "inherited" };
  const expected = [all("account"), { ...kept, ...all("secret") }, { ...kept, ...all("secret") }];
  assert.deepEqual(cacheVariables({ harness: "pi", promptCacheTtl: "5m" }), expected);
  assert.deepEqual(cacheVariables({ harness: "claude-code", promptCacheTtl: "5m" }, true), expected);
  assert.deepEqual(cacheVariables({ promptCacheTtl: "5m" }), expected);
});
