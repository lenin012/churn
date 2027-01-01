// `churn full-check` runs every check of one commit in a copy of its own, and changes nothing.
import {
  churn, cli, finished, git, PROJECT_STATE_DIR, repo, root, started, TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { CheckSpec } from "@churn/contracts";
import { createOrder } from "../../src/db.ts";
import { mainOf, readSelection, selectionFile } from "../../src/release-state.ts";
import { ledger, mainHead, orderOf, rows, withDb } from "../feature-landing-env.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { integrationLane, integrationWorker } from "../integration-lane.ts";
import { commit, sourceRepo } from "../release-env.ts";

const limit = { timeout: TEST_LIMIT_MS };
const factoryFile = ".factory/factory.yaml";
const held = join(root, "held-full");
const failing = (name: string) => join(root, `fail-${name}`);
const command = (name: string, then = "") =>
  `echo "${name} $(git rev-parse HEAD)" >> ${ledger}; ${then}test ! -e ${failing(name)} || { echo BOOM-${name}; exit 1; }`;

const checks: Record<string, Partial<CheckSpec>> = {
  install: { run: command("install"), workerDefault: false, level: "merge" },
  typecheck: { run: command("typecheck"), level: "station" },
  unit: { run: command("unit"), level: "station", runFiles: { run: command("files"), files: "cases/*.txt" } },
  integration: { run: command("integration", `while test -e ${held}; do sleep 0.1; done; `), level: "full" },
};

const lanes = `  lanes:
    docs:
      goal: Change the documents.
      checks:
        links: ${JSON.stringify({ run: command("links"), level: "merge" })}
      blueprint:
        worker: foreman
        start: { to: write }
        stages:
          write:
            worker: implementer
            prompt: Write.
            x-churn: { checks: [typecheck, links] }
            to: review
          review:
            worker: reviewer
            prompt: Review.
            to:
              - stage: write
                when: Changes.
                x-churn: { outcomes: [changes_requested] }
              - stage: end
                when: Approved.
                x-churn: { outcomes: [approve] }
`;

const declare = () => {
  const path = join(repo, factoryFile);
  const block = Object.entries(checks).map(([name, spec]) => `    ${name}: ${JSON.stringify(spec)}\n`).join("");
  writeFileSync(path, readFileSync(path, "utf8")
    .replace(/  checks:\n(    .*\n)+/, () => `  layeredChecks: { enabled: true }\n  checks:\n${block}`)
    .replace("[install, typecheck, test]", "[install, typecheck, unit, integration]")
    .replace("\nblueprint:\n", () => `\n${lanes}${integrationLane()}blueprint:\n`));
  for (const [name, text] of Object.entries(integrationWorker)) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), text);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "checks");
};
declare();

const clearLedger = () => writeFileSync(ledger, "");
const ran = (sha: string) =>
  (existsSync(ledger) ? readFileSync(ledger, "utf8").split("\n") : [])
    .filter((line) => line.endsWith(sha)).map((line) => line.split(" ")[0]);
const everything = ["install", "typecheck", "unit", "integration", "links"];
const worktree = (slug: string) => `${repo}.churn-${slug}`;

async function attempt(role: string, slug: string, script: string) {
  const { terminal } = started(role, slug, script);
  await finished(terminal);
}

/** A reviewed work order of the lane `docs`, with its branch and head. */
async function reviewed(slug: string) {
  mkdirSync(PROJECT_STATE_DIR, { recursive: true });
  withDb((db) => {
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "", lane: "docs",
    });
    // Without its input the order is worked by hand, so no foreman run changes the records meanwhile.
    db.prepare("DELETE FROM events WHERE order_id = ?").run(orderId);
  });
  await attempt("implementer", slug, `write ${slug}-file yes\nsay Did it.\\nCOMMIT: test: add ${slug}-file\\nOUTCOME: done`);
  await attempt("reviewer", slug, "stub reviewer:\nsay OUTCOME: approve");
  clearLedger();
  return { branch: git(worktree(slug), "branch", "--show-current"), head: git(worktree(slug), "rev-parse", "HEAD") };
}

/** The folder of logs that a run printed. Its copy of the commit is gone. */
function logsOf(stdout: string) {
  const logs = /^logs in (.*)$/m.exec(stdout)?.[1];
  assert.ok(logs, stdout);
  assert.ok(!existsSync(join(dirname(logs), "copy")));
  return logs;
}
const discard = (stdout: string) => rmSync(dirname(logsOf(stdout)), { recursive: true, force: true });

function fullCheck(rev: string) {
  const result = churn(["full-check", rev]);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  return result.stdout;
}

/**
 * Every row of the database, the checkout's Git state, and the runtime selection. Without `all`, what a full check
 * writes while the switch is on is left out: the records of full runs, and the repair draft of a failing one.
 */
function state(all = false) {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: 5_000 });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
      .filter(({ name }) => all || !/^(full_check_\w+|requests|request_entries|outbox|sqlite_sequence)$/.test(String(name)));
    return {
      db: tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]),
      git: [git(repo, "for-each-ref"), git(repo, "rev-parse", "HEAD"), git(repo, "status", "--porcelain"),
        git(repo, "worktree", "list"), readFileSync(join(repo, ".git/config"), "utf8")],
      selection: readSelection(process.env.CHURN_STATE_DIR!),
    };
  } finally {
    db.close();
  }
}

test("every level runs on a commit of the default branch and of an order branch", limit, async () => {
  const { branch, head } = await reviewed("levels");
  const main = mainHead();
  const before = state();

  const onMain = fullCheck(main.slice(0, 10));
  assert.match(onMain, new RegExp(`full check of ${main}, of the branch main`));
  assert.match(onMain, /running docs:links/);
  assert.match(onMain, new RegExp(`every check passed on ${main}`));
  assert.deepEqual(ran(main), everything);
  discard(onMain);

  for (const rev of [branch, head]) {
    clearLedger();
    const onBranch = fullCheck(rev);
    assert.match(onBranch, new RegExp(`full check of ${head}, of work order t/levels`));
    assert.match(onBranch, /running links/);
    assert.deepEqual(ran(head), everything);
    discard(onBranch);
  }
  assert.deepEqual(state(), before);
});

test("a failure shows its output, the later checks still run, and the exit is 1", limit, () => {
  const main = mainHead();
  const before = state();
  clearLedger();
  writeFileSync(failing("typecheck"), "");
  try {
    const result = churn(["full-check", "main"]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /typecheck failed, log .*typecheck\.log/);
    assert.match(result.stdout, /BOOM-typecheck\nchurn: a check gets only a short environment\./);
    assert.match(result.stdout, new RegExp(`failed on ${main}: typecheck\n`));
    assert.deepEqual(ran(main), everything);
    assert.match(readFileSync(join(logsOf(result.stdout), "typecheck.log"), "utf8"), /BOOM-typecheck/);
    discard(result.stdout);
  } finally {
    rmSync(failing("typecheck"));
  }
  assert.deepEqual(state(), before);
});

test("a commit of no branch, a worker and a check are refused", limit, () => {
  const stray = git(repo, "commit-tree", "HEAD^{tree}", "-m", "stray");
  clearLedger();
  assert.match(churn(["full-check", stray]).stderr, /neither the default branch nor .*give a branch name/);
  assert.match(churn(["full-check", "main"], { CHURN_WORKER: "1" }).stderr, /a worker may run no churn command/);
  assert.match(churn(["full-check", "main"], { CHURN_CHECK: "1" }).stderr, /a check may not run/);
  assert.equal(readFileSync(ledger, "utf8"), "");
});

test("a landing completes while a full check is held open", limit, async () => {
  const { head } = await reviewed("landing");
  const base = mainHead();
  writeFileSync(held, "");
  const child = spawn(process.execPath, [cli, "full-check", "main"], { cwd: repo, stdio: ["ignore", "pipe", "inherit"] });
  const closed = once(child, "close");
  let stdout = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  try {
    await until(() => ran(base).includes("integration"), "the held check");
    const merge = churn(["merge", "t/landing"]);
    assert.equal(merge.status, 0, merge.stderr);
    await until(() => !rows("SELECT * FROM merges").length, "the merge");

    assert.equal(orderOf("landing").state, "merged", orderOf("landing").reason);
    assert.equal(mainHead(), head);
    assert.equal(child.exitCode, null);
  } finally {
    rmSync(held);
  }
  const [status] = await closed;
  assert.equal(status, 0, stdout);
  assert.match(stdout, new RegExp(`every check passed on ${base}`));
  assert.deepEqual(ran(base), everything);
  discard(stdout);
});

test("with the switch off, a full check changes nothing", limit, () => {
  const path = join(repo, factoryFile);
  const on = readFileSync(path, "utf8");
  const commitFactory = (yaml: string) => {
    writeFileSync(path, yaml);
    git(repo, "commit", "-q", "-am", "switch");
  };
  commitFactory(on.replace("layeredChecks: { enabled: true }", "layeredChecks: { enabled: false }"));
  try {
    const before = state(true);
    discard(fullCheck("main"));
    assert.deepEqual(state(true), before);
  } finally {
    commitFactory(on);
  }
});

test("a full check sees only declared variables, and a state folder of its own", limit, () => {
  const path = join(repo, factoryFile);
  const seen = join(root, "seen-by-full-check");
  const spec = {
    run: `echo "\${NAMED-unset} \${OTHER-unset} $CHURN_STATE_DIR" > ${seen}`,
    inheritEnv: ["NAMED"], required: false, level: "full",
  };
  writeFileSync(path, readFileSync(path, "utf8").replace("  checks:\n", () => `  checks:\n    seen: ${JSON.stringify(spec)}\n`));
  git(repo, "commit", "-q", "-am", "seen");

  const result = churn(["full-check", "main"], { NAMED: "yes", OTHER: "yes" });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const [named, other, state] = readFileSync(seen, "utf8").trim().split(" ");
  assert.deepEqual([named, other], ["yes", "unset"]);
  assert.match(state!, /churn-full-check-.*\/scratch\/state$/);
  discard(result.stdout);
});

test("a failing full check refuses `churn update` and leaves the selected runtime", limit, () => {
  const factory = (integration: string) => {
    const files = foremanFactory();
    const yaml = files[factoryFile]!.replace(/  checks:\n    fixed: .*\n/, () => `  layeredChecks: { enabled: true }
  checks:
    fixed: { run: "true", level: station }
    typecheck: { run: "true", level: station }
    integration: { run: "${integration}", level: full }
  lanes:
${integrationLane()}`).replace("checks: [fixed]", "checks: [fixed, typecheck, integration]");
    assert.notEqual(yaml, files[factoryFile]);
    return { ...files, ...integrationWorker, ".factory/workers/reviewer/worker.md": worker("review"), [factoryFile]: yaml };
  };
  const source = sourceRepo(join(root, "source"), factory("true"));
  // For the source's own code, which makes the first update.
  symlinkSync(fileURLToPath(new URL("../../../../node_modules", import.meta.url)), join(source, "node_modules"));
  const top = join(root, "installation");
  const update = (main: string, cwd: string) => spawnSync(process.execPath, [main, "update", "--commit", "refs/heads/main"], {
    cwd, env: { ...process.env, CHURN_STATE_DIR: top }, encoding: "utf8",
  });
  const first = update(mainOf(source), source);
  assert.equal(first.status, 0, first.stderr);
  const before = readFileSync(selectionFile(top), "utf8");

  commit(source, factory("false"));
  const refused = update(cli, root);
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /check integration failed[\s\S]*runtime release is unchanged/);
  assert.equal(readFileSync(selectionFile(top), "utf8"), before);
});
