// Times what many @sf/sf test files share, inside one test process. Run through shared-costs.mjs.
import { spawnSync } from "node:child_process";
import { after, test } from "node:test";

const times: Record<string, number> = {};
const timed = async <T>(name: string, run: () => T | Promise<T>): Promise<T> => {
  const t = performance.now();
  const value = await run();
  times[name] = Math.round(performance.now() - t);
  return value;
};

// `after` hooks run in the order they were registered, so these two enclose the one in env.ts.
let cleanup = 0;
after(() => void (cleanup = performance.now()));
const env = await timed("import env.ts", () => import("../../packages/sf/test/env.ts"));
after(() => {
  times["env.ts after cleanup"] = Math.round(performance.now() - cleanup);
  console.log(`COSTS ${JSON.stringify(times)}`);
});

const { foremanFactory } = await import("../../packages/sf/test/foreman-factory.ts");
await timed("pi --version", () => {
  const { status } = spawnSync("pi", ["--version"]);
  if (status !== 0) throw new Error("pi --version failed");
});
await timed("makeRepo", () => env.makeRepo(foremanFactory()));
const { fakeModel } = await timed("import fake.ts (runs pi --version)", () => import("../../packages/sf/test/fake.ts"));
await timed("fakeModel", () => fakeModel(env.SF_STATE_DIR!, env.HOME!));

test("shared costs", async () => {
  await timed("sf --help (one sf CLI start)", () => {
    const { status, stderr } = env.sf(["--help"]);
    if (status !== 0) throw new Error(stderr);
  });
  if (process.env.COSTS_START !== "yes") return;
  const { terminal } = await timed("sf start with a new worktree", () => env.started("implementer", "cost", "say Done.\\nOUTCOME: failed"));
  await timed("the stub attempt to finish", () => env.finished(terminal));
});
