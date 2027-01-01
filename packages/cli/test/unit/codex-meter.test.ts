import assert from "node:assert/strict";
import { test } from "node:test";
import type { CodexWindow } from "@churn/contracts";
import { evaluateCodexMeter, freshPercent } from "../../src/codex-meter.ts";
import { reasonOf } from "../../src/worker-allowance.ts";

const now = new Date("2027-01-01T12:00:00.000Z");
const window = (age: number, overrides: Partial<CodexWindow> = {}): CodexWindow => ({
  window: "primary",
  usedPercent: 42,
  windowMinutes: 300,
  observedAt: new Date(now.getTime() - age).toISOString(),
  resetsAt: "2027-01-01T13:00:00.000Z",
  ...overrides,
});

test("Codex readings are fresh through exactly one hour for admission and usage", () => {
  for (const [age, level, percent] of [
    [59 * 60_000, "open", 42],
    [60 * 60_000, "open", 42],
    [60 * 60_000 + 1, "slow", null],
    [61 * 60_000, "slow", null],
  ] as const) {
    const primary = window(age);
    const secondary = window(age, { window: "secondary" });
    assert.deepEqual(evaluateCodexMeter([primary, secondary], now), { level });
    assert.equal(freshPercent(primary, now), percent);
  }
});

test("incomplete, stale, future and reset readings are slow", () => {
  const primary = window(0);
  const future = window(-1);
  const reset = window(0, { resetsAt: now.toISOString() });
  for (const rows of [
    [primary, window(60 * 60_000 + 1, { window: "secondary" })],
    [window(0, { window: "secondary" })],
    [future],
    [reset],
  ]) assert.deepEqual(evaluateCodexMeter(rows, now), { level: "slow" });
  assert.equal(freshPercent(future, now), null);
  assert.equal(freshPercent(reset, now), null);
});

test("old unreset readings hold until the latest qualifying reset", () => {
  const old = 61 * 60_000;
  const later = window(old, { window: "secondary", usedPercent: 95, windowMinutes: 10080, resetsAt: "2027-01-02T12:00:00.000Z" });
  const rows = [
    window(old, { usedPercent: 99 }),
    later,
    window(old, { usedPercent: 100, resetsAt: now.toISOString() }),
    window(old, { usedPercent: 94, resetsAt: "2027-01-03T12:00:00.000Z" }),
  ];
  assert.deepEqual(evaluateCodexMeter(rows, now), { level: "hold", windowMinutes: 10080, until: later.resetsAt });
});

test("Codex slow explanation names the freshness limit and one-task limit", () => {
  const reason = reasonOf("Codex", evaluateCodexMeter([window(60 * 60_000 + 1)], now));
  assert.match(reason, /fresh for 60 minutes/);
  assert.match(reason, /so only one task of the factory runs at a time/);
});
