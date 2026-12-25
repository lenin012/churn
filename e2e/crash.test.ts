// SIGKILL to the daemon at points spread over the golden path (ADR 0016).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { WorkItem } from "@sf/contracts";
import { scripts, suite, until, world, type World } from "./world.ts";

interface Point {
  name: string;
  /** Returns at the moment to kill, with an item already created. */
  reached(w: World): Promise<unknown>;
  /** Returns, while the daemon is down, when the world has moved on without it. */
  meanwhile?(w: World): Promise<unknown>;
}

const fine = 2;

describe("a daemon killed with SIGKILL and started again", { timeout: 280_000 }, () => {
  const shared = suite();

  const terminal = (w: World, label: string, value: string) =>
    until(() => w.terminals().find((t) => t.labels[label] === value), `a terminal with ${label}=${value}`, 30_000, fine);
  /** Until that terminal's program has ended, so that its end happens while no daemon listens. */
  const ended = (label: string, value: string) => (w: World) =>
    until(async () => {
      const [found] = await shared.hc.list({ "sf.state": w.state, [label]: value }, { all: true });
      return found?.state === "finished";
    }, `the end of ${label}=${value}`);

  const gateOpen = (w: World) => w.reach("waiting");
  const mainAt = (w: World) => readFileSync(join(w.repo, ".git/refs/heads/main"), "utf8").trim();

  async function approve(w: World) {
    await gateOpen(w);
    assert.ok((await w.answer("merge", "e2e-1", "approve")).ok);
  }

  const points: Point[] = [
    { name: "the item was just created", reached: async () => {} },
    {
      name: "wt has made the worktree",
      reached: (w) => until(() => readdirSync(w.dir).some((n) => n.startsWith("repo.")), "the worktree", 30_000, fine),
    },
    { name: "the setup command runs", reached: (w) => terminal(w, "sf.stage", "setup"), meanwhile: ended("sf.stage", "setup") },
    { name: "the planner has started", reached: (w) => terminal(w, "sf.run", "e2e-1/plan/1") },
    {
      name: "the planner has reported",
      reached: (w) => until(() => existsSync(w.paths.result("e2e-1/plan/1")), "the report", 30_000, fine),
    },
    {
      name: "the implementer works, and finishes while the daemon is down",
      reached: (w) => terminal(w, "sf.run", "e2e-1/implement/1"),
      meanwhile: ended("sf.run", "e2e-1/implement/1"),
    },
    {
      name: "the work was just committed",
      reached: (w) =>
        until(() => {
          const [branch] = w.git("branch", "--list", "sf/*", "--format=%(objectname)").split("\n");
          return branch && branch !== w.base;
        }, "the commit", 30_000, fine),
    },
    { name: "a check runs, and ends while the daemon is down", reached: (w) => terminal(w, "sf.check", "e2e-1/checks/1/good"), meanwhile: ended("sf.check", "e2e-1/checks/1/good") },
    {
      name: "the reviewer works, and finishes while the daemon is down",
      reached: (w) => terminal(w, "sf.run", "e2e-1/review/1"),
      meanwhile: ended("sf.run", "e2e-1/review/1"),
    },
    { name: "the gate is open", reached: gateOpen },
    { name: "the owner has just approved", reached: approve },
    {
      name: "the merge has just landed",
      async reached(w) {
        await approve(w);
        await until(() => mainAt(w) !== w.base, "main to move", 30_000, 1);
      },
    },
  ];

  for (const point of points) {
    test(`killed when ${point.name}`, async (t) => {
      const w = await world(shared);
      t.after(() => w.stop("SIGKILL"));
      await w.open();
      await w.create(scripts());
      await point.reached(w);
      await w.stop("SIGKILL");
      await point.meanwhile?.(w);
      await w.start();

      const item: WorkItem = await until(async () => {
        const found = await w.item();
        assert.notEqual(found.status, "blocked", JSON.stringify(found.attention));
        if (found.attention?.kind === "gate") await w.answer("merge", "e2e-1", "approve");
        return found.status === "done" && found;
      }, "the item to be done", 45_000, 100);

      assert.equal(w.landed().length, 1, "one merge commit");
      assert.match(w.landed()[0]!, /^Work-Item: e2e-1$/m);
      assert.equal(w.git("show", "main:a.txt"), "good");
      assert.equal(item.mergedAs, w.git("rev-parse", "main"));
      assert.deepEqual(
        item.runs.map((run) => `${run.id}#${run.launch}`),
        ["e2e-1/plan/1#1", "e2e-1/implement/1#1", "e2e-1/review/1#1"],
        "no run was lost or done twice",
      );
      assert.deepEqual(
        w.terminals().map((x) => x.labels["sf.check"] ?? `${x.labels["sf.run"]}#${x.labels["sf.launch"]}`).sort(),
        ["e2e-1/checks/0/setup-1", "e2e-1/checks/1/good", "e2e-1/implement/1#1", "e2e-1/plan/1#1", "e2e-1/review/1#1"],
        "one terminal for each launch and check",
      );
      await w.nothingLeft(shared.hc);
    });
  }
});
