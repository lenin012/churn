import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AccountAllowance, AllowanceHold, AllowanceWindow, UserConfig } from "@churn/contracts";
import { applyReading, evaluateAllowance, readAllowance, recordHold, refreshAllowance } from "../../src/allowance.ts";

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

test("a report without a session window is whole", () => {
  assert.equal(level(entry([weekly(10)])), "open");
  assert.equal(level(entry([weekly(10), fable(10)]), "fable"), "open");
  assert.deepEqual(evaluate(entry([weekly(80)])).level, "slow");
  assert.deepEqual(evaluate(entry([weekly(95)])).level, "hold");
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

test("a missing entry, a missing weekly window and an expired window are slow", () => {
  assert.equal(level(undefined), "slow");
  assert.equal(level({ holds: [] }), "slow");
  assert.equal(level(entry([session(10)])), "slow");
  assert.equal(level(entry([session(10), fable(10)]), "fable"), "slow");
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
  assert.deepEqual(apply([held("session", at(90))], [session(96, null)]).holds, [held("session", at(90))]);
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

function temporary(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "churn-allowance-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** An empty state directory, and a repository where accounts `a` and `b` may run. */
function setup(t: TestContext) {
  const top = join(temporary(t), "state");
  const repo = temporary(t);
  const account = { env: {}, secretEnv: {} };
  const config: UserConfig = {
    factories: [],
    accounts: { a: account, b: account, c: account },
    trees: [{ path: repo, accounts: ["a", "b"] }],
    secrets: {},
    maxWorkers: 3,
    allowance: { claude: THRESHOLDS },
  };
  /** Refreshes `name` at `minutes` after NOW with a reader that gives `windows`, and counts the reads. */
  let reads = 0;
  const refresh = (minutes: number, windows: AllowanceWindow[] | undefined, name = "a") =>
    refreshAllowance(top, config, name, repo, {
      now: () => new Date(at(minutes)),
      read: async () => (reads++, windows),
    });
  return { top, repo, config, refresh, reads: () => reads };
}

const stored = (top: string) => readFileSync(join(top, "allowance.json"), "utf8");

test("hold writes of concurrent processes are all kept", async (t) => {
  const { top } = setup(t);
  const src = JSON.stringify(new URL("../../src/allowance.ts", import.meta.url).href);
  const holds = Array.from({ length: 8 }, (_, n) => held("weekly_scoped", at(60), `Model ${n}`));
  const codes = await Promise.all(
    holds.map(async (hold) => {
      const script = `
        import { recordHold } from ${src};
        for (let n = 0; n < 5; n++) recordHold(${JSON.stringify(top)}, "a", ${JSON.stringify(hold)});
      `;
      const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
        cwd: import.meta.dirname,
        stdio: ["ignore", "inherit", "inherit"],
      });
      return (await once(child, "exit"))[0];
    }),
  );
  assert.deepEqual(codes, holds.map(() => 0));
  const kept = readAllowance(top, "a")!.holds.toSorted((a, b) => a.model!.localeCompare(b.model!));
  assert.deepEqual(kept, holds);
});

test("a recorded hold extends the one of its window and model only", (t) => {
  const { top } = setup(t);
  recordHold(top, "a", held("session", at(60), null, at(-20)));
  recordHold(top, "a", held("weekly_scoped", at(30), "Fable"));
  recordHold(top, "a", held("session", at(30), null, at(-10)));
  assert.deepEqual(readAllowance(top, "a")!.holds, [
    held("weekly_scoped", at(30), "Fable"),
    held("session", at(60), null, at(-10)),
  ]);
});

test("concurrent refreshes ask the provider once and share the result", async (t) => {
  const { top, repo, config } = setup(t);
  let reads = 0;
  const read = async () => {
    reads++;
    await new Promise((resolve) => setTimeout(resolve, 300));
    return [session(10), weekly(10)];
  };
  const entries = await Promise.all(
    [1, 2, 3].map(() => refreshAllowance(top, config, "a", repo, { now: () => NOW, read })),
  );
  assert.equal(reads, 1);
  for (const value of entries) {
    assert.deepEqual(value, readAllowance(top, "a"));
    assert.equal(level(value), "open");
  }
});

test("a failed probe keeps the last reading and throttles for 60 seconds", async (t) => {
  const { refresh, reads } = setup(t);
  await refresh(0, [session(10), weekly(10)]);
  await refresh(1, undefined);
  assert.equal(reads(), 1);

  const failed = await refresh(6, undefined);
  assert.equal(reads(), 2);
  assert.deepEqual(failed.reading, { readAt: at(0), windows: [session(10), weekly(10)] });
  assert.deepEqual(failed.probe, { startedAt: at(6), endedAt: at(6) });
  assert.equal(evaluateAllowance(failed, THRESHOLDS, "sonnet", new Date(at(6))).level, "slow");

  await refresh(6 + 59 / 60, [session(10)]);
  assert.equal(reads(), 2);
  await refresh(7, [session(10)]);
  assert.equal(reads(), 3);
});

test("a hold past its reset is probed, and one recorded during a probe survives it", async (t) => {
  const { top, repo, config, refresh, reads } = setup(t);
  await refresh(0, [session(10), weekly(10)]);
  recordHold(top, "a", held("session", at(1), null, at(0.5)));
  await refresh(0.9, []);
  assert.equal(reads(), 1);

  const during = held("weekly_all", null, null, at(2.5));
  const value = await refreshAllowance(top, config, "a", repo, {
    now: () => new Date(at(2)),
    read: async () => {
      recordHold(top, "a", during);
      return [session(10), weekly(10)];
    },
  });
  assert.deepEqual(value.holds, [during]);
  assert.deepEqual(readAllowance(top, "a"), value);
});

test("a superseded probe does not overwrite the newer claim", async (t) => {
  const { top, repo, config, refresh } = setup(t);
  const slow = Promise.withResolvers<AllowanceWindow[]>();
  const first = refreshAllowance(top, config, "a", repo, { now: () => NOW, read: () => slow.promise });
  await refresh(2, [session(10), weekly(10)]);
  const newer = stored(top);
  slow.resolve([session(99), weekly(99)]);
  assert.deepEqual(await first, readAllowance(top, "a"));
  assert.equal(stored(top), newer);
});

test("an account that may not run in the repository touches no file and reads nothing", async (t) => {
  const { top, refresh, reads } = setup(t);
  for (const name of ["c", "nobody"]) await assert.rejects(refresh(0, [session(10)], name));
  assert.equal(reads(), 0);
  assert.throws(() => statSync(top), { code: "ENOENT" });
});

test("the file is private and holds only the known fields", async (t) => {
  const { top, refresh } = setup(t);
  await refresh(0, [{ ...session(10), secret: "s3cret" } as AllowanceWindow, weekly(96)]);
  const file = JSON.parse(stored(top));
  file.token = "s3cret";
  file.claude.a.accountId = "s3cret";
  file.claude.a.probe.output = "s3cret";
  file.claude.a.reading.raw = "s3cret";
  file.claude.a.holds[0].token = "s3cret";
  writeFileSync(join(top, "allowance.json"), JSON.stringify(file));
  assert.doesNotMatch(JSON.stringify(readAllowance(top, "a")), /s3cret/);

  recordHold(top, "a", { ...held("session", null), token: "s3cret" } as AllowanceHold);
  assert.doesNotMatch(stored(top), /s3cret/);
  assert.equal(statSync(join(top, "allowance.json")).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(top).toSorted(), ["allowance.json", "allowance.lock"]);
});

test("each account has its own entry, and an unparsable file is empty", async (t) => {
  const { top, refresh, reads } = setup(t);
  await refresh(0, [session(96), weekly(10)], "a");
  await refresh(0, [session(10), weekly(10)], "b");
  assert.equal(reads(), 2);
  assert.equal(level(readAllowance(top, "a")), "hold");
  assert.equal(level(readAllowance(top, "b")), "open");

  writeFileSync(join(top, "allowance.json"), "{");
  assert.equal(readAllowance(top, "a"), undefined);
});
