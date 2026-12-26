// Signals to a wrapper whose agent has exited: the real pi against a fake model, with stub workers in real hc terminals.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { cli, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, SF_STATE_DIR, sf, until } from "./env.ts";
import { type Call, fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

// The check and the commit each say that they have begun, and then wait while their hold file exists.
const checking = join(root, "checking");
const holdCheck = join(root, "hold-check");
const committing = join(root, "committing");
const holdCommit = join(root, "hold-commit");
const files = foremanFactory();
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!.replace(
  'fixed: { run: "',
  `fixed: { run: "touch ${checking}; while test -e ${holdCheck}; do sleep 0.1; done; echo checked; `,
);
makeRepo(files);
writeFileSync(
  join(repo, ".git/hooks/pre-commit"),
  `#!/bin/sh\ntouch ${committing}\nwhile test -e ${holdCommit}; do sleep 0.1; done\n`,
  { mode: 0o755 },
);
const model = await fakeModel(SF_STATE_DIR!, HOME!);
const options = { skip: withoutPi, timeout: 120_000 };

const brief = "Do it.\n\nstub:\nwrite fixed yes\nsay Did it.\\nOUTCOME: done";
const startsOne = (prompt: string): Call[] =>
  prompt.includes("a new work order")
    ? [["add_task", { role: "implementer", brief }], ["start_attempt", { task: 1 }]]
    : [];

function database(readOnly = true) {
  return new DatabaseSync(join(PROJECT_STATE_DIR, "sf.sqlite"), { readOnly, timeout: 5_000 });
}

function rows(sql: string, ...values: string[]): any[] {
  const db = database();
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const attempt = (slug: string) => rows("SELECT * FROM attempts WHERE order_id = ?", `t/${slug}`)[0];
const event = (attemptId: string) => rows("SELECT * FROM events WHERE event_id = ?", `ended:${attemptId}`)[0];
const tasks = (slug: string) => rows("SELECT state FROM tasks WHERE order_id = ?", `t/${slug}`).map((t) => t.state);
const unsettled = (slug: string) => rows("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NULL", `t/${slug}`).length;
const waking = (slug: string) => spawnSync("pgrep", ["-f", `main.ts wake t/${slug}$`]).status === 0;
const settled = (slug: string) =>
  until(() => !tasks(slug).includes("running") && unsettled(slug) === 0 && !waking(slug), `${slug} to settle`);

const wrappers = (runDir: string) =>
  spawnSync("pgrep", ["-f", `main.ts attempt ${runDir}`], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);

/** Hands in an order, and signals its wrapper while `hold` keeps the wrapper at the step that touches `marker`. */
async function signalled(slug: string, marker: string, hold: string) {
  rmSync(marker, { force: true });
  writeFileSync(hold, "");
  try {
    model.scripts[slug] = startsOne;
    const goal = join(root, `${slug}.goal`);
    writeFileSync(goal, `The goal of ${slug}.\n`);
    const handedIn = sf(["order", "--title", slug, "--goal-file", goal, "--direct"]);
    assert.equal(handedIn.status, 0, handedIn.stderr);
    await until(() => existsSync(marker), `${slug} to reach its hold`);

    const [wrapper] = wrappers(attempt(slug).run_dir);
    // Without this, a wrapper that is not found would signal the test's own process group.
    assert.ok(wrapper);
    process.kill(Number(wrapper), "SIGTERM");
    process.kill(Number(wrapper), "SIGHUP");
    await sleep(300);
    assert.deepEqual(wrappers(attempt(slug).run_dir), [wrapper]);
  } finally {
    rmSync(hold, { force: true });
  }
  await settled(slug);

  const { attempt_id: attemptId, result } = attempt(slug);
  assert.equal(result, "reported");
  assert.deepEqual(rows("SELECT name, passed FROM proofs WHERE order_id = ?", `t/${slug}`), [{ name: "fixed", passed: 1 }]);
  assert.ok(event(attemptId));
  assert.equal(model.prompts[slug]!.length, 2);
  assert.match(model.prompts[slug]![1]!, /Result: reported/);
  assert.match(model.prompts[slug]![1]!, /Checks: fixed passed/);
}

test("a wrapper signalled during a check finishes its work", options, () => signalled("in-check", checking, holdCheck));

test("a wrapper signalled during the commit finishes its work", options, () =>
  signalled("in-commit", committing, holdCommit),
);

test("closed output and an unknown terminal do not stop the wake", options, async () => {
  const { attempt_id: attemptId, run_dir: runDir } = attempt("in-check");
  const db = database(false);
  db.exec("DELETE FROM check_passes WHERE order_id = 't/in-check'");
  db.prepare("UPDATE events SET settled_at = NULL WHERE event_id = ?").run(`ended:${attemptId}`);
  db.close();

  rmSync(checking, { force: true });
  writeFileSync(holdCheck, "");
  const worktree = `${repo}.sf-in-check`;
  const wrapper = spawn(process.execPath, [cli, "attempt", runDir], {
    cwd: worktree,
    env: { ...process.env, HC_TERMINAL_ID: "none" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(wrapper, "exit");
  try {
    await until(() => existsSync(checking), "the check");
    wrapper.stdout.destroy();
    wrapper.stderr.destroy();
  } finally {
    rmSync(holdCheck, { force: true });
  }
  await exited;
  await settled("in-check");
  assert.ok(event(attemptId).settled_at);
});

test("a signal still ends `sf check`", options, async () => {
  const { run_dir: runDir } = attempt("in-check");
  const worktree = `${repo}.sf-in-check`;
  // New files, so that no earlier pass is taken.
  writeFileSync(join(worktree, "new"), "new\n");

  rmSync(checking, { force: true });
  writeFileSync(holdCheck, "");
  try {
    const check = spawn(process.execPath, [cli, "check", "fixed"], {
      cwd: worktree,
      env: { ...process.env, SF_ATTEMPT: runDir, SF_CHECK_ENV: JSON.stringify(process.env) },
      stdio: "ignore",
    });
    const exited = once(check, "exit");
    await until(() => existsSync(checking), "the check");
    check.kill("SIGTERM");
    assert.deepEqual(await exited, [1, null]);
  } finally {
    rmSync(holdCheck, { force: true });
  }
});
