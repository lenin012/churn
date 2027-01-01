// Signals to a wrapper whose agent has exited: the stand-in foreman against a fake model, with stub workers in real hc terminals.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { alive } from "../../src/db.ts";
import { cli, git, HOME, makeRepo,PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, until } from "../env.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { waking } from "../wait-state.ts";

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
// Git runs no hooks in order worktrees (ADR 0095), but it signs inside `git commit`. The hold ends by itself after a minute.
const signer = join(root, "fake-gpg");
writeFileSync(
  signer,
  `#!/bin/sh
cat > /dev/null
pwd -P > '${committing}.tmp' && mv '${committing}.tmp' '${committing}'
n=0
while test -e '${holdCommit}'; do
  n=$((n + 1))
  test "$n" -le 600 || exit 1
  sleep 0.1
done
printf -- '-----BEGIN PGP SIGNATURE-----\\nsynthetic\\n-----END PGP SIGNATURE-----\\n'
printf '\\n[GNUPG:] SIG_CREATED ' >&2
`,
  { mode: 0o700 },
);
git(repo, "config", "gpg.program", signer);
git(repo, "config", "commit.gpgsign", "true");
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
const options = { timeout: 120_000 };

const brief = "Do it.\n\nstub:\nwrite fixed yes\nsay Did it.\\nCOMMIT: fix: write fixed marker\\nOUTCOME: done";
const startsOne = (prompt: string): Call[] =>
  prompt.includes("a new work order")
    ? [["add_task", { role: "implementer", brief }], ["start_attempt", { task: 1 }]]
    : [];

function database(readOnly = true) {
  return new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly, timeout: 5_000 });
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
const settled = (slug: string) =>
  until(() => !tasks(slug).includes("running") && unsettled(slug) === 0 && !waking(`t/${slug}`), `${slug} to settle`);

const wrappers = (runDir: string) =>
  spawnSync("pgrep", ["-f", `main.ts attempt ${runDir}`], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);

/** Hands in an order, and signals its wrapper while `hold` keeps the wrapper at the step that touches `marker`. */
async function signalled(slug: string, marker: string, hold: string, whileHeld?: () => void) {
  rmSync(marker, { force: true });
  writeFileSync(hold, "");
  try {
    model.scripts[slug] = startsOne;
    const goal = join(root, `${slug}.goal`);
    writeFileSync(goal, `The goal of ${slug}.\n`);
    const handedIn = churn(["order", "--title", slug, "--goal-file", goal, "--direct"]);
    assert.equal(handedIn.status, 0, handedIn.stderr);
    await until(() => existsSync(marker), `${slug} to reach its hold`);

    const [wrapper] = wrappers(attempt(slug).run_dir);
    // Without this, a wrapper that is not found would signal the test's own process group.
    assert.ok(wrapper);
    whileHeld?.();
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

test("a wrapper signalled during the commit finishes its work", options, async () => {
  await signalled("in-commit", committing, holdCommit, () => {
    assert.equal(readFileSync(committing, "utf8"), `${repo}.churn-in-commit\n`);
    assert.equal(attempt("in-commit").head_commit, null);
  });
  assert.ok(attempt("in-commit").head_commit);
});

test("closed output and an unknown terminal do not stop the wake", options, async () => {
  const { attempt_id: attemptId, run_dir: runDir } = attempt("in-check");
  const db = database(false);
  db.exec("DELETE FROM check_passes WHERE order_id = 't/in-check'");
  db.prepare("UPDATE events SET settled_at = NULL WHERE event_id = ?").run(`ended:${attemptId}`);
  db.close();

  rmSync(checking, { force: true });
  writeFileSync(holdCheck, "");
  const worktree = `${repo}.churn-in-check`;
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

test("a signal still ends `churn check`", options, async () => {
  const { run_dir: runDir } = attempt("in-check");
  const worktree = `${repo}.churn-in-check`;
  // New files, so that no earlier pass is taken.
  writeFileSync(join(worktree, "new"), "new\n");

  rmSync(checking, { force: true });
  writeFileSync(holdCheck, "");
  try {
    const check = spawn(process.execPath, [cli, "check", "fixed"], {
      cwd: worktree,
      env: { ...process.env, CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: JSON.stringify(process.env) },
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

test("a signalled `churn check` lets its check end what it started", options, async () => {
  const { run_dir: runDir } = attempt("in-check");
  const ready = join(root, "graceful-ready");
  const cleaned = join(root, "graceful-cleaned");
  const fixture = join(root, "graceful.mjs");
  writeFileSync(fixture, `
    import { spawn } from "node:child_process";
    import { once } from "node:events";
    import { renameSync, writeFileSync } from "node:fs";
    import { setTimeout as sleep } from "node:timers/promises";
    const child = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
    process.on("SIGTERM", async () => {
      await sleep(500);
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
      writeFileSync(${JSON.stringify(cleaned)}, "");
      process.exit(0);
    });
    writeFileSync(${JSON.stringify(`${ready}.tmp`)}, String(child.pid));
    renameSync(${JSON.stringify(`${ready}.tmp`)}, ${JSON.stringify(ready)});
    setInterval(() => {}, 1_000);
  `);
  const recordPath = join(runDir, "attempt.json");
  const original = readFileSync(recordPath, "utf8");
  const record = JSON.parse(original);
  record.checks.find((check: { name: string }) => check.name === "fixed").run =
    `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixture)} >/dev/null 2>&1`;
  let check: ReturnType<typeof spawn> | undefined;
  let started: number | undefined;
  try {
    writeFileSync(recordPath, JSON.stringify(record));
    check = spawn(process.execPath, [cli, "check", "fixed"], {
      cwd: `${repo}.churn-in-check`,
      env: { ...process.env, CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: JSON.stringify(process.env) },
      stdio: "ignore",
    });
    const exited = once(check, "exit");
    await until(() => existsSync(ready), "the check");
    started = Number(readFileSync(ready, "utf8"));
    check.kill("SIGTERM");
    assert.deepEqual(await exited, [1, null]);
    assert.equal(existsSync(cleaned), true);
    assert.equal(alive(started), false);
  } finally {
    writeFileSync(recordPath, original);
    check?.kill("SIGTERM");
    if (started && alive(started)) process.kill(started, "SIGKILL");
  }
});
