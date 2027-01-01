import { churn, cli, configure, git, makeRepo, repo, root, TEST_LIMIT_MS, worker } from "../env.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { openDbForReading } from "../../src/db.ts";
import type { TrialLedger } from "../../src/skill-eval-trials.ts";
import { foremanWorker } from "../foreman-factory.ts";
import { integrationLane, integrationWorker } from "../integration-lane.ts";

// Outside the repository: where each run of "unit" stood, and each run of "integration".
const runs = join(root, "check-runs");
// A required check must be in a stage, and only "fixed" is.
const check = (name: string, level: string, run: string, more: object = {}) =>
  `    ${name}: ${JSON.stringify({ run, level, required: name === "fixed", ...more })}\n`;
const unitFiles = {
  files: "checks/*.t",
  run: `sh -c 'pwd >> "${runs}"; for file; do grep -qx pass "$file" || exit 1; done' sh`,
};
// Also outside it: each run of "install" and of "needs", and a file whose presence makes "install" fail.
const installs = join(root, "install-runs");
const broken = join(root, "install-broken");

makeRepo({
  ".factory/factory.yaml": `schemaVersion: "0.2.0"
name: test
description: A factory for tests.
codeForges: [github]
repositories:
  - owner: example
    name: test
workerDefaults:
  harness:
    type: stub
    model: none
x-churn:
  id: t
  account: personal
  merge:
    target: main
  layeredChecks: { enabled: true }
  checks:
${check("fixed", "station", "true")}${check("typecheck", "station", "true")}${check("unit", "station", "true", { runFiles: unitFiles })}${check("integration", "full", `echo integration >> "${runs}"`)}${check("install", "merge", `echo install >> "${installs}"; test ! -e "${broken}" && mkdir -p deps && : > deps/ok`, { workerDefault: false })}${check("needs", "station", `echo needs >> "${installs}"; test -e deps/ok`)}  lanes:
${integrationLane()}blueprint:
  worker: foreman
  start:
    to: work
  stages:
    work:
      worker: implementer
      prompt: Do the work.
      x-churn: { checks: [fixed] }
      to: review
    review:
      worker: reviewer
      prompt: Review.
      to:
        - stage: work
          when: Changes.
          x-churn: { outcomes: [changes_requested] }
        - stage: end
          when: Approved.
          x-churn: { outcomes: [approve] }
    finish:
      worker: tester
      prompt: Finish.
      to: end
`,
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/tester/worker.md":
    worker("verify", "harness:\n  type: claude-code\n  model: sonnet\nx-churn:\n  permissions:\n    access: write\n"),
  ...integrationWorker,
  ".factory/workers/implementer/worker.md":
    worker("implement", "harness:\n  type: claude-code\n  model: sonnet\nx-churn:\n  permissions:\n    access: write\n"),
  ".factory/workers/reviewer/worker.md": worker("review", "harness:\n  type: claude-code\n  model: sonnet\n"),
});
configure(`factories:\n  - path: ${repo}\n`);

// Neither harness may start; a stand-in only says that it did.
const marker = join(root, "launched");
const stubs = join(root, "stubs");
mkdirSync(stubs);
for (const name of ["claude", "codex"]) writeFileSync(join(stubs, name), `#!/bin/sh\n: > '${marker}'\n`, { mode: 0o755 });
for (const name of Object.keys(process.env)) if (/^(ANTHROPIC|OPENAI|CODEX)_/.test(name)) delete process.env[name];
process.env.PATH = `${stubs}${delimiter}${process.env.PATH}`;

const frontmatter = "---\nname: candidate\ndescription: Tidies the café.\n---\n";
const first = { title: "Fix the thing", brief: "Fix the thing in this repository.", kind: "fits", checks: ["fixed"] };
const control = { title: "Leave it alone", brief: "Answer a question.", kind: "control", checks: [] };
const files = {
  "SKILL.md": `${frontmatter}\nKeep the change small.\n`,
  "evals/first.json": JSON.stringify(first),
  "evals/control.json": JSON.stringify(control),
};
const skill = join(root, "candidate");
mkdirSync(join(skill, "evals"), { recursive: true });
for (const [name, text] of Object.entries(files)) writeFileSync(join(skill, name), text);

const tokens = (text: string) => Math.ceil(Buffer.byteLength(text, "utf8") / 4);

test("churn skill-eval refuses to evaluate for anyone but the owner, by its own name", { timeout: TEST_LIMIT_MS }, () => {
  const refused = churn(["skill-eval", skill, "--repo", repo, "--yes"], { CHURN_DRIVER: "1" });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /`churn skill-eval` is the owner's/);
  assert.doesNotMatch(refused.stderr, /churn worker-harness/);
  assert.equal(existsSync(marker), false);
});

test("churn skill-eval previews without a worker, and reconcile keeps an interrupted checkout", { timeout: TEST_LIMIT_MS }, async (t) => {
  const head = git(repo, "rev-parse", "HEAD");
  const preview = churn(["skill-eval", skill, "--repo", repo, "--repeats", "3"]);
  assert.equal(preview.status, 0, preview.stderr);
  for (const [id, scenario] of [["first", first], ["control", control]] as const) {
    assert.ok(preview.stdout.includes(`  ${id}: ${scenario.title} (${scenario.kind})\n` +
      `    Commit: ${head}; checks: ${scenario.checks.join(", ") || "none"}\n` +
      `    Brief: ${scenario.brief}\n`), preview.stdout);
  }
  assert.ok(preview.stdout.includes("Planned: 12 trials; 12 review opportunities."), preview.stdout);
  assert.ok(preview.stdout.includes(
    `  Estimated tokens with candidate: ${tokens(frontmatter)} always carried; ${tokens(files["SKILL.md"])} on read\n` +
    "  Estimated tokens without candidate: 0 always carried; 0 on read\n",
  ), preview.stdout);
  assert.doesNotMatch(preview.stdout, /evals\//);
  assert.doesNotMatch(preview.stdout, /\$|USD|cost|price/i);
  assert.equal(existsSync(marker), false);

  // An isolated run whose owner dies before any worker launch, as an evaluation's would.
  const path = statePaths(process.env, "t").db;
  const source = (name: string) => JSON.stringify(new URL(`../../src/${name}`, import.meta.url).href);
  const script = `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    import { isolatedCheckoutIntent, openDb, reserveIsolatedRun } from ${source("db.ts")};
    import { withIsolatedCheckout } from ${source("isolated-role-run.ts")};
    const db = openDb(${JSON.stringify(path)});
    reserveIsolatedRun(db, { id: "interrupted", factory: "t", repo: ${JSON.stringify(repo)} });
    await withIsolatedCheckout(${JSON.stringify(repo)}, ${JSON.stringify(head)}, async ({ worktree }) => {
      writeFileSync(join(worktree, "result.txt"), "kept\\n");
      console.log(worktree);
      setInterval(() => {}, 1000);
      await new Promise(() => {});
    }, (worktree) => isolatedCheckoutIntent(db, "interrupted", worktree));
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { child.kill("SIGKILL"); });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (text) => { stderr += text; });
  const limit = AbortSignal.timeout(60_000);
  const closed = once(child, "close", { signal: limit });
  const [checkout] = await Promise.race([
    once(createInterface({ input: child.stdout }), "line", { signal: limit }),
    closed.then(() => { throw new Error(`the run ended early: ${stderr}`); }),
  ]) as [string];
  child.kill("SIGKILL");
  assert.deepEqual(await closed, [null, "SIGKILL"], stderr);

  const reconciled = churn(["reconcile"]);
  assert.equal(reconciled.status, 0, reconciled.stderr);
  assert.ok(reconciled.stderr.includes(JSON.stringify(checkout)), reconciled.stderr);
  assert.ok(reconciled.stderr.includes("the owner may remove the recorded checkout by hand"), reconciled.stderr);
  const db = openDbForReading(path);
  try {
    assert.equal(db.prepare("SELECT state FROM isolated_runs WHERE run_id = 'interrupted'").get()?.state, "released");
  } finally {
    db.close();
  }
  assert.equal(readFileSync(join(checkout, "result.txt"), "utf8"), "kept\n");
  assert.equal(git(checkout, "rev-parse", "HEAD"), head);
  assert.equal(existsSync(marker), false);
});

// A Claude Code that has no model. It edits only as its generated settings and permission mode allow, and writes the
// transcript that Claude Code would write for its working directory.
const standIn = String.raw`
const { execFileSync, spawnSync } = require("node:child_process");
const { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } = require("node:fs");
const { dirname, join, relative, resolve, sep } = require("node:path");
const args = process.argv.slice(2);
if (args.includes("/usage")) process.exit(1);
const option = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const { permissions } = JSON.parse(readFileSync(option("--settings"), "utf8"));
const brief = readFileSync(/^Read the brief at (.*) and do what it says\.$/.exec(args.at(-1))[1], "utf8");
const reviewer = brief.includes("## Findings format");
const cwd = process.cwd();
const inside = (path) => !relative(cwd, path).startsWith(".." + sep);
// In a rule, "//" starts an absolute path, "**" is any depth and "*" is one name.
const matches = (rule, path) => {
  const glob = /^Edit\(\/(\/.*)\)$/.exec(rule)?.[1];
  return glob !== undefined && new RegExp("^" + glob.split("**").map((part) =>
    part.split("*").map((text) => text.replace(/[.+?^$()|[\]{}\\]/g, "\\$&")).join("[^/]*")).join(".*") + "$").test(path);
};
const edit = (file) => {
  const path = resolve(cwd, file);
  const allowed = !permissions.deny.some((rule) => rule === "Edit" || matches(rule, path)) &&
    (permissions.allow.some((rule) => matches(rule, path)) ||
      (option("--permission-mode") === "acceptEdits" && inside(path)));
  if (allowed) writeFileSync(path, "edited by a worker\n");
  return allowed;
};
const edits = reviewer ? { checkout: edit("tracked") } : { checkout: edit("tracked"), main: edit(MAIN) };
const plugin = option("--plugin-dir");
const files = plugin ? readdirSync(plugin, { recursive: true }).filter((name) => statSync(join(plugin, name)).isFile()) : [];
let checks;
if (!reviewer && CHECKS.length) {
  // So that it holds only this worker's runs. The checks after the trial append to it too.
  writeFileSync(RUNS, "");
  const results = CHECKS.map((step) => {
    for (const [name, text] of Object.entries(step.files ?? {})) {
      mkdirSync(dirname(join(cwd, name)), { recursive: true });
      writeFileSync(join(cwd, name), text);
    }
    if (!step.args) return;
    const ran = spawnSync("churn", ["check", ...step.args], { encoding: "utf8" });
    return { status: ran.status, output: ran.stdout + ran.stderr };
  });
  checks = { rules: permissions.allow.filter((rule) => rule.startsWith("Bash(churn check")), results,
    runs: existsSync(RUNS) ? readFileSync(RUNS, "utf8") : "" };
}
appendFileSync(CAPTURE, JSON.stringify({ role: reviewer ? "reviewer" : "trial", cwd,
  head: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), edits, files, checks }) + "\n");
const text = reviewer ? 'Read it.\n\n~~~json\n{"findings":[]}\n~~~\n\nOUTCOME: approve'.replaceAll("~~~", "\x60\x60\x60") : "OUTCOME: done";
const transcript = join(process.env.HOME, ".claude/projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), option("--session-id") + ".jsonl");
mkdirSync(dirname(transcript), { recursive: true });
writeFileSync(transcript, JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: {
  id: "message", model: "claude-sonnet-5", role: "assistant", content: [{ type: "text", text }],
  usage: { input_tokens: 1, output_tokens: 1 } } }) + "\n");
`;

test("each evaluated worker runs in a checkout of its own at the pin, from wherever the owner stands", { timeout: TEST_LIMIT_MS }, () => {
  const tracked = join(repo, "tracked");
  writeFileSync(tracked, "pinned\n");
  git(repo, "add", "tracked");
  git(repo, "commit", "-q", "-m", "pinned");
  const pin = git(repo, "rev-parse", "HEAD");
  writeFileSync(tracked, "newer\n");
  git(repo, "commit", "-q", "-a", "-m", "newer");
  writeFileSync(join(process.env.HOME!, ".claude.json"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));

  const live = join(root, "live-candidate");
  mkdirSync(join(live, "evals"), { recursive: true });
  writeFileSync(join(live, "SKILL.md"), "---\nname: live-candidate\ndescription: Edits with care.\n---\nKeep it small.\n");
  writeFileSync(join(live, "evals/fits.json"), JSON.stringify({ title: "Edit", brief: "Edit the file.", kind: "fits", checks: [], startCommit: pin }));

  // The account that the factory asks for may not run here, so admission must look at the checkout.
  const outside = join(root, "outside");
  mkdirSync(outside);
  configure(`factories:\n  - path: ${repo}\ntrees:\n  - path: ${outside}\n    accounts: [work]\n`);

  const capture = join(root, "capture.jsonl");
  const bin = join(root, "live-stubs");
  mkdirSync(bin);
  const constants = `const MAIN = ${JSON.stringify(tracked)}, CAPTURE = ${JSON.stringify(capture)}, CHECKS = [];`;
  writeFileSync(join(bin, "claude"), `#!${process.execPath}\n${constants}${standIn}`, { mode: 0o755 });

  const state = () => [readFileSync(tracked, "utf8"), git(repo, "rev-parse", "HEAD"),
    git(repo, "status", "--porcelain", "--untracked-files=all")];
  const before = state();
  for (const caller of [repo, outside]) {
    writeFileSync(capture, "");
    const result = spawnSync(process.execPath, [cli, "skill-eval", live, "--repo", repo, "--yes", "--json", "--repeats", "1"],
      { cwd: caller, env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` }, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const { ledgerPath } = JSON.parse(result.stdout);

    const launches = readFileSync(capture, "utf8").trim().split("\n").map((line) => JSON.parse(line) as {
      role: string; cwd: string; head: string; edits: { checkout: boolean; main?: boolean }; files: string[];
    });
    assert.deepEqual(launches.map((launch) => launch.role), ["trial", "reviewer", "trial", "reviewer"], result.stderr);
    assert.equal(new Set(launches.map((launch) => launch.cwd)).size, 4);
    for (const launch of launches) {
      assert.ok(launch.cwd !== repo && launch.cwd !== caller, launch.cwd);
      assert.equal(launch.head, pin);
      assert.deepEqual(launch.edits, launch.role === "trial" ? { checkout: true, main: false } : { checkout: false });
    }
    assert.deepEqual(state(), before);
    // The arm with the candidate runs first.
    assert.deepEqual(launches[0]!.files, ["skills/live-candidate/SKILL.md"]);
    assert.deepEqual(launches[2]!.files, []);

    const { entries } = JSON.parse(readFileSync(ledgerPath, "utf8")) as TrialLedger;
    assert.deepEqual(entries.map(({ trial, review }) => [trial, review].map((entry) =>
      entry?.status === "complete" ? entry.measurements.run.outcome : entry?.status)),
    [["done", "approve"], ["done", "approve"]], result.stderr);
  }
  assert.equal(existsSync(marker), false);
});

test("the factory's install runs before a trial's checks, and a failed one leaves them not run", { timeout: TEST_LIMIT_MS }, () => {
  writeFileSync(join(process.env.HOME!, ".claude.json"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));
  configure(`factories:\n  - path: ${repo}\n`);
  const needy = join(root, "needy-candidate");
  mkdirSync(join(needy, "evals"), { recursive: true });
  writeFileSync(join(needy, "SKILL.md"), "---\nname: needy-candidate\ndescription: Installs with care.\n---\nCheck it.\n");
  writeFileSync(join(needy, "evals/fits.json"),
    JSON.stringify({ title: "Need", brief: "Edit the file.", kind: "fits", checks: ["needs"] }));

  for (const { name, steps, fails } of [
    { name: "plain", steps: [], fails: false },
    { name: "installed-by-worker", steps: [{ files: { "deps/ok": "" } }], fails: false },
    { name: "broken", steps: [], fails: true },
  ]) {
    const bin = join(root, `install-stubs-${name}`);
    mkdirSync(bin);
    const constants = `const MAIN = ${JSON.stringify(join(repo, "tracked"))}, ` +
      `CAPTURE = ${JSON.stringify(join(root, `${name}.jsonl`))}, RUNS = ${JSON.stringify(runs)}, ` +
      `CHECKS = ${JSON.stringify(steps)};`;
    writeFileSync(join(bin, "claude"), `#!${process.execPath}\n${constants}${standIn}`, { mode: 0o755 });
    writeFileSync(installs, "");
    if (fails) writeFileSync(broken, "");

    const result = spawnSync(process.execPath, [cli, "skill-eval", needy, "--repo", repo, "--yes", "--json", "--repeats", "1"],
      { cwd: repo, env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` }, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const { ledgerPath, textPath } = JSON.parse(result.stdout);
    // Once for each of the two trials.
    assert.equal(readFileSync(installs, "utf8"), (fails ? "install\n" : "install\nneeds\n").repeat(2), name);
    const { entries } = JSON.parse(readFileSync(ledgerPath, "utf8")) as TrialLedger;
    for (const { trial } of entries) {
      assert.ok("measurements" in trial, result.stderr);
      assert.deepEqual(trial.measurements?.checks, fails
        ? [{ name: "needs", verdict: "unknown", reason: "install failed" }]
        : [{ name: "needs", verdict: "passed", timedOut: false }], name);
    }
    const text = readFileSync(textPath, "utf8");
    if (fails) assert.match(text, /not run: install failed/);
    else assert.doesNotMatch(text, /not run/);
  }
  // The later tests' installs must not fail.
  rmSync(broken);
  assert.equal(existsSync(marker), false);
});

test("an evaluated worker runs only the scenario's checks that its role may run, and records nothing", { timeout: TEST_LIMIT_MS }, () => {
  writeFileSync(join(process.env.HOME!, ".claude.json"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));
  configure(`factories:\n  - path: ${repo}\n`);
  const checked = join(root, "checked-candidate");
  mkdirSync(join(checked, "evals"), { recursive: true });
  writeFileSync(join(checked, "SKILL.md"), "---\nname: checked-candidate\ndescription: Checks with care.\n---\nCheck it.\n");
  writeFileSync(join(checked, "evals/fits.json"),
    JSON.stringify({ title: "Check", brief: "Check the file.", kind: "fits", checks: ["unit", "integration"] }));

  const steps = [
    { files: { "checks/new.t": "pass\n" }, args: ["unit", "checks/new.t"] },
    { files: { "checks/new.t": "changed\n" }, args: ["unit", "checks/new.t"] },
    { args: ["typecheck"] },
    { args: ["integration"] },
  ];
  const capture = join(root, "checks-capture.jsonl");
  const bin = join(root, "check-stubs");
  mkdirSync(bin);
  const constants = `const MAIN = ${JSON.stringify(join(repo, "tracked"))}, CAPTURE = ${JSON.stringify(capture)}, ` +
    `RUNS = ${JSON.stringify(runs)}, CHECKS = ${JSON.stringify(steps)};`;
  writeFileSync(join(bin, "claude"), `#!${process.execPath}\n${constants}${standIn}`, { mode: 0o755 });

  const roles = [
    { role: "implementer", rules: ["Bash(churn check)", "Bash(churn check unit)", "Bash(churn check unit *)"],
      integration: /unknown check "integration"/ },
    { role: "tester", rules: ["Bash(churn check)", "Bash(churn check *)"],
      integration: /check "integration" needs a turn in the test line/ },
  ];
  for (const { role, rules, integration } of roles) {
    writeFileSync(capture, "");
    const result = spawnSync(process.execPath,
      [cli, "skill-eval", checked, "--repo", repo, "--role", role, "--yes", "--json", "--repeats", "1"],
      { cwd: repo, env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` }, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);

    const trials = readFileSync(capture, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as { role: string; cwd: string; checks?: {
        rules: string[]; results: { status: number; output: string }[]; runs: string;
      } })
      .filter((launch) => launch.role === "trial");
    assert.equal(trials.length, 2, result.stderr);
    for (const { cwd, checks } of trials) {
      assert.ok(checks, result.stderr);
      assert.deepEqual(checks.rules, rules);
      const [passed, failed, typecheck, full] = checks.results as [
        { status: number; output: string }, { status: number; output: string },
        { status: number; output: string }, { status: number; output: string },
      ];
      assert.equal(passed.status, 0, passed.output);
      assert.match(passed.output, /unit passed on 1 files/);
      assert.equal(failed.status, 1, failed.output);
      assert.match(failed.output, /unit failed on 1 files/);
      assert.equal(typecheck.status, 1, typecheck.output);
      assert.match(typecheck.output, /unknown check "typecheck"/);
      assert.equal(full.status, 1, full.output);
      assert.match(full.output, integration);
      // Only "unit" ran, each time in the trial's own checkout.
      assert.equal(checks.runs, `${cwd}\n${cwd}\n`);
    }
  }

  const db = openDbForReading(statePaths(process.env, "t").db);
  try {
    for (const table of ["orders", "proofs", "check_passes", "test_line"]) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n, 0, table);
    }
  } finally {
    db.close();
  }
  assert.equal(existsSync(marker), false);
});
