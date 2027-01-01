// `churn worker-harness`: what it prints, what it keeps, and every reason it refuses a switch. Then what the choice does
// to each start, with the stand-in foreman, a stand-in `claude` as probe and worker, and the fake Codex.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, cli, finished, git, HOME, json, makeRepo, PROJECT_STATE_DIR, repo, root,
  start, started, TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { claimTask, openDb } from "../../src/db.ts";
import { order } from "../../src/order.ts";
import { fakeModel } from "../fake.ts";
import { codexHome, fake, installFakeCodex } from "../fake-codex.ts";
import { pending, waking } from "../wait-state.ts";

// Before the first test: the tests made before an `await` can all end during it, and then the root is removed.
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);

const alternate = (model: string) => `  alternateHarness: { type: codex, model: ${model}, effort: high }\n`;
const role = (kind: string, keys: string) => worker(kind, keys && `x-churn:\n${keys}`);

const files: Record<string, string> = {
  ".factory/factory.yaml": `schemaVersion: "0.2.0"
name: test
description: A factory for tests.
codeForges: [github]
repositories:
  - owner: example
    name: test
workerDefaults:
  harness:
    type: claude-code
    model: sonnet
x-churn:
  id: t
  account: personal
  merge:
    target: main
blueprint:
  worker: foreman
  start:
    to: plan
  stages:
    plan:
      worker: planner
      prompt: Plan.
      to: work
    work:
      worker: implementer
      prompt: Do the work.
      to: end
`,
  ".factory/workers/foreman/worker.md": worker("foreman", "harness:\n  type: pi\n  model: fake/fake\n"),
  ".factory/workers/planner/worker.md": role("spec", alternate("gpt-6.2-sol")),
  ".factory/workers/implementer/worker.md": role("implement", alternate("gpt-6.1-terra")),
};

makeRepo(files);
installFakeCodex();

const config = join(CHURN_CONFIG_DIR!, "config.yaml");
const db = join(PROJECT_STATE_DIR, "churn.sqlite");

function rows() {
  const open = new DatabaseSync(db, { readOnly: true });
  try {
    return open.prepare("SELECT repo, harness, changed_at FROM worker_harness ORDER BY repo").all().map((row) => ({ ...row }));
  } finally {
    open.close();
  }
}

function status(args: string[] = []) {
  const result = churn(["worker-harness", ...args]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function refused(args: string[], message: RegExp, env: Record<string, string> = {}) {
  const before = rows();
  const result = churn(["worker-harness", ...args], env);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, message);
  assert.deepEqual(rows(), before);
}

const claude = { type: "claude-code", model: "sonnet" };
const codex = {
  planner: { type: "codex", model: "gpt-6.2-sol", effort: "high" },
  implementer: { type: "codex", model: "gpt-6.1-terra", effort: "high" },
};

test("the status before any switch creates no state", () => {
  assert.deepEqual(status(), {
    repo, harness: null, changedAt: null, roles: { planner: claude, implementer: claude },
  });
  assert.equal(existsSync(db), false);
  assert.equal(existsSync(join(CHURN_STATE_DIR!, "churn.sqlite")), false);
});

test("the choice and its time are kept, and the same choice again keeps the time", () => {
  const chosen = status(["codex"]);
  assert.equal(chosen.harness, "codex");
  assert.deepEqual(chosen.roles, codex);
  // Each call is its own process.
  assert.deepEqual(status(), chosen);
  assert.deepEqual(status(["codex"]), chosen);
  const back = status(["claude-code"]);
  assert.equal(back.harness, "claude-code");
  assert.notEqual(back.changedAt, chosen.changedAt);
  assert.deepEqual(back.roles, { planner: claude, implementer: claude });
});

test("a switch leaves the choice of another repository alone", () => {
  const other = join(root, "other");
  cpSync(join(repo, ".factory"), join(other, ".factory"), { recursive: true });
  git(other, "init", "-q", "-b", "main");
  git(other, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "--allow-empty", "-m", "factory");
  const result = spawnSync(process.execPath, [cli, "worker-harness", "codex"], { cwd: other, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const kept = rows().find((row) => row.repo === other);
  status(["codex"]);
  status(["claude-code"]);
  assert.deepEqual(rows().find((row) => row.repo === other), kept);
  assert.equal(kept!.harness, "codex");
});

test("a work installation and every mark of the factory are refused", () => {
  const before = readFileSync(config, "utf8");
  writeFileSync(config, `side: work\n${before}`);
  refused(["codex"], /work installation/);
  refused(["claude-code"], /work installation/);
  writeFileSync(config, before);
  for (const mark of [
    "CHURN_CHECK", "CHURN_DRIVER", "CHURN_CONSOLE", "CHURN_FOREMAN", "CHURN_CURATOR", "CHURN_LEAD", "CHURN_AUTO_WAKE",
    "CHURN_ATTEMPT",
  ]) {
    refused(["codex"], new RegExp(`${mark} is set`), { [mark]: "1" });
  }
  // The guard of every worker command comes first.
  refused(["codex"], /a worker may run no churn command/, { CHURN_WORKER: "1" });
  for (const args of [["stub"], ["codex", "claude-code"], ["codex", "--repo", repo], ["--json"]]) {
    refused(args, /usage:|Unknown option/);
  }
});

test("a switch to codex names every role that cannot run there", () => {
  const planner = join(repo, ".factory/workers/planner/worker.md");
  const implementer = join(repo, ".factory/workers/implementer/worker.md");
  writeFileSync(planner, role("spec", ""));
  writeFileSync(implementer, role("implement", ""));
  refused(["codex"], /implementer: it declares no alternateHarness\n {2}planner: it declares no alternateHarness/);
  writeFileSync(planner, files[".factory/workers/planner/worker.md"]!);
  const permitting = (lines: string) =>
    writeFileSync(implementer, role("implement", `${alternate("gpt-6.1-terra")}  permissions:\n${lines}`));
  permitting(`    allow: [Read, Grep, Glob, "Bash(ls *)"]\n`);
  assert.equal(status(["codex"]).harness, "codex");
  permitting(`    allow: [Read, Grep, Glob, "Bash(ls *)", WebFetch]\n    deny: ["Edit(secret)"]\n`);
  refused(["codex"], /implementer: Codex cannot enforce its rules WebFetch, Edit\(secret\)\n/);
  // Switching back asks nothing of the roles.
  assert.equal(status(["claude-code"]).harness, "claude-code");
});

test("a switch to codex is refused without a Codex home or a switchable role", () => {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
  const before = readFileSync(config, "utf8");
  writeFileSync(config, `accounts:\n  personal: { env: { CODEX_HOME: ${join(root, "gone")} } }\n`);
  refused(["codex"], /the Codex home is not an existing folder/);
  writeFileSync(config, before);
  writeFileSync(join(repo, ".factory/workers/planner/worker.md"), role("custom", ""));
  writeFileSync(join(repo, ".factory/workers/implementer/worker.md"), role("custom", ""));
  refused(["codex"], /no role that can be switched to Codex/);
});

// What follows starts workers. `-p` of the stand-in `claude` is the usage probe, which reads `usage.json`. Else it is a
// worker, which waits while `gate-<slug>` exists, and with `leave-<slug>` leaves a file behind and reports nothing.
const bin = join(root, "bin");
mkdirSync(bin);
writeFileSync(
  join(bin, "claude"),
  `#!${process.execPath}
const fs = require("fs"), path = require("path");
const root = ${JSON.stringify(root)};
const argv = process.argv.slice(2);
const print = (...events) => events.forEach((event) => console.log(JSON.stringify(event)));
if (argv[0] === "-p") {
  const { session } = JSON.parse(fs.readFileSync(root + "/usage.json"));
  const resets_at = new Date(Date.now() + 3600000).toISOString();
  const limits = [{ kind: "session", percent: session, resets_at }, { kind: "weekly_all", percent: 10, resets_at }];
  print({ type: "assistant", usage_report: { rate_limits: { limits } } }, { type: "result", is_error: false });
} else {
  const slug = path.basename(process.cwd()).split(".churn-")[1];
  (function work() {
    if (fs.existsSync(root + "/gate-" + slug)) return setTimeout(work, 50);
    const leave = fs.existsSync(root + "/leave-" + slug);
    if (leave) fs.writeFileSync("dirty", "half done\\n");
    if (fs.existsSync(root + "/claude-write.json")) {
      const { file, content } = JSON.parse(fs.readFileSync(root + "/claude-write.json"));
      fs.writeFileSync(file, content);
    }
    const text = fs.existsSync(root + "/claude-report") ? fs.readFileSync(root + "/claude-report", "utf8") :
      leave ? "Stuck." : "The plan of " + slug + ".\\n" + (slug === "hand" ? "COMMIT: fix: finish inherited work\\n" : "") + "OUTCOME: done";
    const dir = path.join(process.env.HOME, ".claude/projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"));
    fs.mkdirSync(dir, { recursive: true });
    const message = { id: "m", content: [{ type: "text", text }] };
    const session = argv[argv.indexOf("--session-id") + 1];
    fs.writeFileSync(path.join(dir, session + ".jsonl"), JSON.stringify({ type: "assistant", message }) + "\\n");
  })();
}
`,
);
chmodSync(join(bin, "claude"), 0o755);
const accounts = `accounts:\n  personal: { env: { PATH: ${
  JSON.stringify(`${bin}:${dirname(fake("codex"))}:${process.env.PATH}`)}, CODEX_HOME: ${codexHome} } }\n`;

const options = { timeout: TEST_LIMIT_MS };

/** What the next probe says, which is due at once: every time in the cache moves two hours back. */
function usage(session: number) {
  writeFileSync(join(root, "usage.json"), JSON.stringify({ session }));
  const path = join(CHURN_STATE_DIR!, "allowance.json");
  if (!existsSync(path)) return;
  const earlier = (_: string, at: string) => JSON.stringify(new Date(Date.parse(at) - 7_200_000).toISOString());
  writeFileSync(path, readFileSync(path, "utf8").replace(/"(\d{4}-\d\d-\d\dT[\d:.]+Z)"/g, earlier));
}

/** A fresh reading of the recorded Codex meter. */
function meter(usedPercent: number) {
  const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
  const row = { window: "primary", usedPercent, windowMinutes: 300, resetsAt, observedAt: new Date().toISOString() };
  writeFileSync(join(CHURN_STATE_DIR!, "codex-meter.json"), JSON.stringify({ version: 1, codex: { personal: [row] } }));
}

function project(sql: string, ...values: string[]): any[] {
  const open = new DatabaseSync(db, { timeout: 5_000 });
  try {
    return open.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    open.close();
  }
}
const queuedRow = (slug: string) => project("SELECT * FROM queued_starts WHERE order_id = ?", `t/${slug}`)[0];
const attemptsOf = (slug: string) => project("SELECT * FROM attempts WHERE order_id = ? ORDER BY rowid", `t/${slug}`);
const launched = (slug: string) =>
  attemptsOf(slug).map((a) => [a.result, a.harness, a.launch_model, a.launch_effort, a.launch_account]);
const onCodex = ["reported", "codex", "gpt-6.1-terra", "high", "personal"];

function run(args = ["reconcile"]): string {
  const result = churn(args);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

/** Hands in an order whose foreman starts one implementer task, and waits until the foreman is done with that. */
async function handIn(slug: string) {
  model.scripts[slug] = (prompt) =>
    prompt.includes("a new work order")
      ? [["add_task", { role: "implementer", brief: "Do it." }], ["start_attempt", { task: 1 }]]
      : [];
  const goal = join(root, `${slug}.goal`);
  writeFileSync(goal, `The goal of ${slug}.\n`);
  run(["order", "--title", slug, "--goal-file", goal, "--direct"]);
  await until(() => !pending(`t/${slug}`) && !waking(`t/${slug}`), `the foreman on ${slug}`);
}

const settled = (slug: string) =>
  until(
    () => !queuedRow(slug) && attemptsOf(slug).some((a) => a.result === "reported") && !project(
      "SELECT 1 FROM tasks WHERE order_id = ? AND state = 'running'", `t/${slug}`,
    ).length && !pending(`t/${slug}`) && !waking(`t/${slug}`),
    `${slug} to settle`,
  );

/** One attempt of a direct start, run to its end. */
async function attempt(role: string, slug: string) {
  const { terminal, runDir } = started(role, slug, "unused");
  const done = await finished(terminal);
  return { record: json(runDir, "attempt.json"), brief: readFileSync(join(runDir, "brief.md"), "utf8"), done };
}

for (const harness of ["claude-code", "codex"] as const) {
  for (const [kind, subject] of [["valid", "feat(harness): record adapter work"], ["missing", undefined], ["malformed", "fix(): invalid"]] as const) {
    test(`${harness} completion with a ${kind} subject`, options, async () => {
      for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
      writeFileSync(config, accounts);
      writeFileSync(join(HOME!, ".claude.json"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));
      writeFileSync(fake("go"), "");
      status([harness]);
      if (harness === "codex") meter(10);
      else usage(10);
      const slug = `${harness}-${kind}`;
      const write = harness === "codex" ? fake("write.json") : join(root, "claude-write.json");
      const report = harness === "codex" ? fake("ending") : join(root, "claude-report");
      const text = `Done.\n${subject === undefined ? "" : `COMMIT: ${subject}\n`}OUTCOME: done`;
      writeFileSync(write, JSON.stringify({ file: "adapter-file", content: "adapter edit\n" }));
      writeFileSync(report, harness === "codex" ? JSON.stringify({ last_agent_message: text }) : text);
      try {
        const base = git(repo, "rev-parse", "main");
        const { record, done } = await attempt("implementer", slug);
        const head = git(repo, "rev-parse", `churn/${slug}`);
        assert.equal(readFileSync(join(record.worktree, "adapter-file"), "utf8"), "adapter edit\n");
        if (kind === "valid") {
          assert.equal(done.exit_code, 0);
          assert.equal(git(repo, "log", "-1", "--format=%B", head),
            `${subject}\n\nWork order ${slug}, attempt ${record.id}.`);
          assert.notEqual(head, base);
        } else {
          assert.equal(done.exit_code, 1);
          assert.equal(head, base);
          assert.deepEqual(project("SELECT state FROM tasks WHERE order_id = ?", `t/${slug}`).map((row) => row.state), ["failed"]);
          const events = project("SELECT payload FROM events WHERE order_id = ? AND kind = 'attempt_ended'", `t/${slug}`);
          assert.match(JSON.parse(events[0].payload).error, /Report a conventional `COMMIT:` subject.*Retry with the changes already in the worktree/);
          assert.deepEqual(project("SELECT * FROM proofs WHERE order_id = ?", `t/${slug}`), []);
        }
      } finally {
        rmSync(write, { force: true });
        rmSync(report, { force: true });
        status(["claude-code"]);
      }
    });
  }
}

test("a Claude hold alone keeps the choice, and the switch starts on Codex what it held", options, async () => {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
  writeFileSync(config, accounts);
  writeFileSync(join(HOME!, ".claude.json"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));
  // The Codex stand-in goes on by itself once its session is bound.
  writeFileSync(fake("go"), "");
  usage(96);
  await handIn("waits");
  assert.equal(queuedRow("waits").allowance_key, JSON.stringify(["claude", "personal", "sonnet"]));
  assert.equal(status().harness, "claude-code");

  status(["codex"]);
  await settled("waits");
  assert.deepEqual(launched("waits"), [onCodex]);
});

test("after a switch a queued start and a direct start run the alternate under Codex's key", options, async () => {
  meter(96);
  await handIn("codex-held");
  assert.equal(queuedRow("codex-held").allowance_key, JSON.stringify(["codex", "personal"]));
  meter(10);
  run();
  await settled("codex-held");
  assert.deepEqual(launched("codex-held"), [onCodex]);

  meter(10);
  const { record } = await attempt("implementer", "straight");
  assert.deepEqual([record.harness, record.model, record.effort], ["codex", "gpt-6.1-terra", "high"]);
});

test("a claim made before a switch is rechecked and launched on the new choice", options, async () => {
  status(["claude-code"]);
  usage(96);
  await handIn("claimed");
  const { event_id, allowance_key } = queuedRow("claimed");

  const open = openDb(db);
  const claim = claimTask(open, {
    orderId: "t/claimed", n: 1, eventId: event_id, starterPid: process.pid, attempts: 3, workers: 3,
    minutes: { implementer: 5 }, lastRunDir: () => 0, runDir: statePaths(process.env, "t").attempt,
    fromQueue: true,
    allowance: { implementer: { key: allowance_key, level: "open", reason: "" } },
  });
  open.close();
  assert.ok("attemptId" in claim, JSON.stringify(claim));
  project("UPDATE events SET settled_at = NULL WHERE event_id = ?", event_id);

  meter(10);
  status(["codex"]);
  run(["wake-run", "t/claimed"]);
  await settled("claimed");
  assert.deepEqual(launched("claimed"), [onCodex]);
});

test("a switch leaves a running Claude attempt as it is", options, async () => {
  status(["claude-code"]);
  usage(10);
  const gate = join(root, "gate-running");
  writeFileSync(gate, "");
  let terminal: string;
  const facts = () => attemptsOf("running").map((a) => [a.result, a.harness, a.terminal]);
  try {
    terminal = started("implementer", "running", "unused").terminal;
    status(["codex"]);
    assert.deepEqual(facts(), [["running", "claude-code", terminal]]);
  } finally {
    rmSync(gate);
  }
  await finished(terminal);
  assert.deepEqual(facts(), [["reported", "claude-code", terminal]]);
});

test("unfinished work is handed over between the harnesses, in the same worktree", options, async () => {
  status(["claude-code"]);
  usage(10);
  await attempt("planner", "hand");
  const leave = join(root, "leave-hand");
  writeFileSync(leave, "");
  const first = await attempt("implementer", "hand");
  const dirty = join(first.record.worktree, "dirty");
  assert.equal(readFileSync(dirty, "utf8"), "half done\n");

  status(["codex"]);
  meter(10);
  writeFileSync(fake("ending"), JSON.stringify({ last_agent_message: "Stuck." }));
  const second = await attempt("implementer", "hand");
  rmSync(fake("ending"));
  assert.ok(second.brief.includes(
    `The attempt \`${first.record.id}\` ran on claude-code, and this one runs on codex. The work is unfinished because ` +
      "it ended without a report.",
  ), second.brief);

  status(["claude-code"]);
  usage(10);
  rmSync(leave);
  const third = await attempt("implementer", "hand");
  assert.ok(third.brief.includes(`The attempt \`${second.record.id}\` ran on codex, and this one runs on claude-code.`));

  for (const { record, brief } of [second, third]) {
    assert.equal(record.resumes, undefined);
    assert.equal(record.worktree, first.record.worktree);
    assert.match(brief, /The plan of hand\./);
    assert.match(brief, /Do not stash, reset, rebase or commit unfinished changes\./);
  }
  assert.equal(readFileSync(dirty, "utf8"), "half done\n");
});

test("work that the Claude allowance ended still says so", options, async () => {
  usage(10);
  const leave = join(root, "leave-spent");
  writeFileSync(leave, "");
  const first = await attempt("implementer", "spent");
  // Only that the attempt has an ending by the allowance matters here.
  project("UPDATE attempts SET allowance = '{}' WHERE attempt_id = ?", first.record.id);
  rmSync(leave);
  const { brief } = await attempt("implementer", "spent");
  assert.ok(brief.includes(`The Claude allowance ended the attempt \`${first.record.id}\``), brief);
  project("UPDATE attempts SET allowance = NULL WHERE attempt_id = ?", first.record.id);
});

test("work that the Claude allowance ended goes on with the plan after a switch", options, async () => {
  usage(10);
  await attempt("planner", "moved");
  const leave = join(root, "leave-moved");
  writeFileSync(leave, "");
  const first = await attempt("implementer", "moved");
  rmSync(leave);
  project("UPDATE attempts SET allowance = '{}' WHERE attempt_id = ?", first.record.id);

  status(["codex"]);
  meter(10);
  const { record, brief } = await attempt("implementer", "moved");
  assert.equal(record.harness, "codex");
  assert.ok(brief.includes(`The Claude allowance ended the attempt \`${first.record.id}\``), brief);
  assert.match(brief, /The plan of moved\./);
  project("UPDATE attempts SET allowance = NULL WHERE attempt_id = ?", first.record.id);
  status(["claude-code"]);
});

// The rest is last, because a registered home refuses the work from before it.
test("an order pinned to a factory without an alternate waits, and goes on after the switch back", options, async () => {
  const home = join(root, "home-factory");
  cpSync(join(repo, ".factory"), join(home, ".factory"), { recursive: true });
  git(home, "init", "-q", "-b", "main");
  const approve = (implementer: string) => {
    writeFileSync(join(home, ".factory/workers/implementer/worker.md"), implementer);
    git(home, "add", ".");
    git(home, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
      "commit", "-q", "-m", "factory");
    writeFileSync(
      config,
      `factories: [{ path: ${repo}, home: { path: ${home}, commit: "${git(home, "rev-parse", "HEAD")}" } }]\n${accounts}`,
    );
  };
  approve(role("implement", ""));
  usage(96);
  await handIn("pinned");
  approve(files[".factory/workers/implementer/worker.md"]!);

  status(["codex"]);
  usage(10);
  meter(10);
  assert.match(
    run(["wake-run", "t/pinned"]),
    /still waits for the project runs its workers on Codex.*"implementer" there: it declares no alternateHarness/,
  );
  assert.ok(queuedRow("pinned"));
  assert.deepEqual(attemptsOf("pinned"), []);

  status(["claude-code"]);
  await settled("pinned");
  assert.deepEqual(attemptsOf("pinned").map((a) => a.harness), ["claude-code"]);
});

test("the copy of the home that a finished step leaves is not handed over as unfinished work", options, async () => {
  usage(10);
  meter(10);
  const gate = join(root, "gate-patch");
  writeFileSync(gate, "");
  model.scripts.patch = (prompt) =>
    prompt.includes("a new work order")
      ? [
        ["add_task", { role: "planner", brief: "Plan it." }],
        ["add_task", { role: "implementer", brief: "Do it." }],
        ["start_attempt", { task: 1 }],
      ]
      : attemptsOf("patch").length === 1 ? [["start_attempt", { task: 2 }]] : [];
  const goal = join(root, "patch.goal");
  writeFileSync(goal, "Adapt the factory.\n");
  try {
    await order({ title: "patch", goalFile: goal, repo, direct: true, homePatch: true });
    await until(() => attemptsOf("patch")[0]?.terminal, "the planner");
    status(["codex"]);
  } finally {
    rmSync(gate);
  }
  await until(
    () => attemptsOf("patch")[1]?.ended_at && !pending("t/patch") && !waking("t/patch"),
    "the implementer",
  );
  const [planned, built] = attemptsOf("patch");
  assert.deepEqual([planned.harness, planned.outcome, built.harness], ["claude-code", "done", "codex"]);
  assert.ok(existsSync(join(json(built.run_dir, "attempt.json").worktree, ".churn-home")));
  assert.doesNotMatch(readFileSync(join(built.run_dir, "brief.md"), "utf8"), /The work is unfinished|uncommitted changes are/);
});
