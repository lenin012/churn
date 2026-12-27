import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccountAllowance, AllowanceHold, AllowanceWindow } from "@sf/contracts";
import { applyReading, evaluateAllowance } from "../src/allowance.ts";

const NOW = new Date("2026-12-26T12:00:00.000Z");
const THRESHOLDS = { slowPercent: 80, holdPercent: 95 };
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();

const row = (window: AllowanceWindow["window"], usedPercent: number, resetsAt: string | null = at(60), model: string | null = null) =>
  ({ window, model, usedPercent, resetsAt });
const session = (percent: number, resetsAt?: string | null) => row("session", percent, resetsAt);
const weekly = (percent: number, resetsAt?: string | null) => row("weekly_all", percent, resetsAt);
const fable = (percent: number, resetsAt?: string | null) => row("weekly_scoped", percent, resetsAt, "Fable");

const entry = (windows: AllowanceWindow[], readAt = at(0), holds: AllowanceHold[] = []): AccountAllowance => ({
  probe: { startedAt: readAt, endedAt: readAt },
  reading: { readAt, windows },
  holds,
});
const evaluate = (value: AccountAllowance | undefined, model = "sonnet", thresholds = THRESHOLDS) =>
  evaluateAllowance(value, thresholds, model, NOW);
const level = (value: AccountAllowance | undefined, model?: string) => evaluate(value, model).level;

const held = (window: AllowanceWindow["window"], until: string | null, model: string | null = null, since = at(-30)) =>
  ({ window, model, since, until });
/** A probe started at `readAt` reads `windows` over the recorded holds. */
const apply = (holds: AllowanceHold[], windows: AllowanceWindow[], readAt = at(0)) =>
  applyReading({ probe: { startedAt: readAt, endedAt: null }, holds }, { readAt, windows }, 95);

test("the thresholds are inclusive", () => {
  for (const [percent, expected] of [[79.9, "open"], [80, "slow"], [94.9, "slow"], [95, "hold"]] as const) {
    assert.equal(level(entry([session(percent), weekly(10)])), expected, `${percent}`);
  }
  const custom = { slowPercent: 10, holdPercent: 20 };
  for (const [percent, expected] of [[9.9, "open"], [10, "slow"], [19.9, "slow"], [20, "hold"]] as const) {
    assert.equal(evaluate(entry([session(percent), weekly(0)]), "sonnet", custom).level, expected, `${percent}`);
  }
});

test("a one-model window and hold apply only to that model's family", () => {
  const scoped = entry([session(10), weekly(10), fable(96)]);
  assert.equal(level(scoped, "Fable"), "hold");
  assert.equal(level(scoped, "claude-fable-5-2"), "hold");
  assert.equal(level(scoped, "opus"), "open");
  assert.equal(level(scoped, "default"), "open");

  const labelled = entry([session(10), weekly(10), row("weekly_scoped", 96, at(60), "Opus 5")]);
  assert.equal(level(labelled, "claude-opus-5-6"), "hold");

  const recorded = entry([session(10), weekly(10)], at(0), [held("weekly_scoped", at(60), "Fable")]);
  assert.equal(level(recorded, "fable"), "hold");
  assert.equal(level(recorded, "opus"), "open");
});

test("a reading is usable for five minutes", () => {
  const read = (minutes: number) => level(entry([session(10), weekly(10)], at(minutes)));
  assert.equal(read(-5), "open");
  assert.equal(read(-5 - 1 / 60_000), "slow");
  assert.equal(read(1), "slow");
  assert.deepEqual(evaluate(entry([session(99), weekly(10)], at(-6))), { level: "slow" });
});

test("a missing entry, a missing window and an expired window are slow", () => {
  assert.equal(level(undefined), "slow");
  assert.equal(level({ holds: [] }), "slow");
  assert.equal(level(entry([session(10)])), "slow");
  assert.equal(level(entry([weekly(10)])), "slow");
  assert.equal(level(entry([session(99, at(0)), weekly(10)])), "slow");
  assert.equal(level(entry([session(10), weekly(99, at(-1))])), "slow");
  assert.equal(level(entry([session(10), weekly(10), fable(99, at(-1))]), "fable"), "slow");
  assert.equal(level(entry([session(10), weekly(10), fable(99, at(-1))]), "opus"), "open");
  assert.equal(level(entry([session(10, null), weekly(10, null)])), "open");
});

test("a failed refresh is slow, and a recorded hold outlives it", () => {
  const failed = { ...entry([session(10), weekly(10)], at(-2)), probe: { startedAt: at(-1), endedAt: at(-1) } };
  assert.equal(level(failed), "slow");
  assert.equal(level({ ...failed, probe: { startedAt: at(-1), endedAt: null } }), "slow");
  assert.equal(level({ ...failed, holds: [held("session", at(-10))] }), "hold");
});

test("the hold that ends last is reported, an unknown reset after all others", () => {
  const value = entry([session(96, at(10)), weekly(10)], at(0), [held("weekly_all", at(90))]);
  assert.deepEqual(evaluate(value), { level: "hold", window: "weekly_all", model: null, until: at(90) });
  assert.deepEqual(evaluate(entry([session(96, null), weekly(96)])), { level: "hold", window: "session", model: null, until: null });
});

test("a reading at the hold threshold records a hold and never shortens it", () => {
  assert.deepEqual(apply([], [session(95), weekly(10), fable(99, null)]).holds, [
    held("session", at(60), null, at(0)),
    held("weekly_scoped", null, "Fable", at(0)),
  ]);
  assert.deepEqual(apply([held("session", at(30))], [session(96)]).holds, [held("session", at(60))]);
  assert.deepEqual(apply([held("session", at(90))], [session(96)]).holds, [held("session", at(90))]);
  assert.deepEqual(apply([held("session", null)], [session(96)]).holds, [held("session", null)]);
  assert.deepEqual(apply([], [session(99, at(0))]).holds, []);
});

test("only a later reading below the threshold ends a hold", () => {
  const hold = held("session", at(-10));
  const kept = (windows: AllowanceWindow[], readAt?: string) => assert.deepEqual(apply([hold], windows, readAt).holds, [hold]);
  kept([session(10)], at(-31));
  kept([session(10)], hold.since);
  kept([session(10)], at(-10));
  kept([session(10)], at(-11));
  kept([]);
  kept([weekly(10)]);
  kept([session(10, at(0))]);

  const cleared = apply([hold], [session(85), weekly(10)]);
  assert.deepEqual(cleared.holds, []);
  assert.equal(level(cleared), "slow");
});

test("a reading of another probe changes nothing", () => {
  const value: AccountAllowance = { probe: { startedAt: at(0), endedAt: null }, holds: [held("session", null)] };
  assert.equal(applyReading(value, { readAt: at(-1), windows: [session(10)] }, 95), value);
});

test("the session hold and the Fable hold end independently", () => {
  const holds = [held("session", at(-10)), held("weekly_scoped", at(-10), "Fable")];
  assert.deepEqual(apply(holds, [session(10)]).holds, [holds[1]]);
  assert.deepEqual(apply(holds, [fable(10)]).holds, [holds[0]]);
});
