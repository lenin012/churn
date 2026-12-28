import assert from "node:assert/strict";
import { test } from "node:test";
import { shortEnvironment } from "../../src/checks.ts";

const BASELINE = [
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TMP", "TEMP", "TERM", "COLORTERM", "LANG", "LANGUAGE", "LC_ALL",
  "LC_ADDRESS", "LC_COLLATE", "LC_CTYPE", "LC_IDENTIFICATION", "LC_MEASUREMENT", "LC_MESSAGES", "LC_MONETARY",
  "LC_NAME", "LC_NUMERIC", "LC_PAPER", "LC_TELEPHONE", "LC_TIME",
];
const baseline = Object.fromEntries(BASELINE.map((name) => [name, `${name}-value`]));

test("a check inherits only the baseline", () => {
  assert.deepEqual(shortEnvironment({ ...baseline, NPM_TOKEN: "secret", LC_OTHER: "x", CHURN_STATE_DIR: "/s" }), baseline);
});

test("a named variable is added, and an absent name stays absent", () => {
  const source = { PATH: "/bin", NPM_TOKEN: "secret", EMPTY: "" };
  assert.deepEqual(shortEnvironment(source, ["NPM_TOKEN", "EMPTY", "MISSING"]), source);
});

test("the factory's marks are never inherited", () => {
  const marks = ["CHURN_WORKER", "CHURN_ATTEMPT", "CHURN_CHECK", "CHURN_CHECK_ENV", "CHURN_EVIDENCE", "CHURN_PLAN"];
  const source = Object.fromEntries(marks.map((name) => [name, "1"]));
  assert.deepEqual(shortEnvironment(source, marks), {});
});

test("a name of an object's prototype takes nothing from it", () => {
  assert.deepEqual(shortEnvironment({}, ["__proto__", "constructor", "toString"]), {});
  assert.deepEqual(shortEnvironment(process.env, ["__proto__"]), shortEnvironment(process.env));
});
