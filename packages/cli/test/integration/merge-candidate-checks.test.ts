// The gate for a change of the declared checks (ADR 0062): the owner's merge proves the commit that lands.
import { finished, git, PROJECT_STATE_DIR, repo, root, churn, started, TEST_LIMIT_MS, until } from "../env.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { CheckSpec } from "@churn/contracts";
import { logName } from "../../src/checks.ts";
import { addMerge, createRequest, fileProof, finishRequest, newestAttempt, recordProof } from "../../src/db.ts";
import type { LaneDefinitionDraft, OrderDraft } from "../../src/draft.ts";
import { mergeRun } from "../../src/merge.ts";
import {
  blocked, deliver, enroll, ledger, mainHead, merged, model, options, orderOf, rows, slice, withDb,
} from "../feature-landing-env.ts";

type Checks = Record<string, Partial<CheckSpec>>;

const factoryFile = ".factory/factory.yaml";
const limit = { timeout: TEST_LIMIT_MS };
const failing = (name: string) => join(root, `fail-${name}`);
const moveOnce = join(root, "move-once");

const placeholder = (name: string) => `echo "placeholder ${name} $(git rev-parse HEAD)" >> ${ledger}`;
const candidate = (name: string) =>
  `echo "candidate ${name} $(git rev-parse HEAD)" >> ${ledger}; echo output of ${name}; test ! -e ${failing(name)}`;
const checksOf = (command: (name: string) => string): Checks => ({
  install: { run: command("install"), workerDefault: false },
  typecheck: { run: command("typecheck") },
  test: { run: command("test") },
});
const placeholders = checksOf(placeholder);
const candidates = checksOf(candidate);

/** `candidates`, whose test check also runs on the files that match `files`. */
const withFiles = (files: string): Checks => ({
  ...candidates,
  test: {
    ...candidates.test,
    runFiles: {
      files,
      run: `sh -c 'echo "candidate files $(git rev-parse HEAD) $*" >> ${ledger}; test ! -e ${failing("files")}' sh`,
    },
  },
});

/** Replaces the checks of the factory in `dir`, and commits everything there. */
function commitChecks(dir: string, checks: Checks) {
  const path = join(dir, factoryFile);
  const block = Object.entries(checks).map(([name, spec]) => `    ${name}: ${JSON.stringify(spec)}\n`).join("");
  writeFileSync(path, readFileSync(path, "utf8").replace(/  checks:\n(    .*\n)+/, () => `  checks:\n${block}`));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "checks");
}
commitChecks(repo, placeholders);

/** Declares these entries of `x-churn.lanes` in the factory in `dir`, and commits. */
function commitLanes(dir: string, lanes: string) {
  const path = join(dir, factoryFile);
  writeFileSync(path, readFileSync(path, "utf8").replace("\nblueprint:\n", () => `\n  lanes:\n${lanes}blueprint:\n`));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "lanes");
}

/** The lane `docs`, built by `builder`, with `extra` lines of its own. */
const docsLane = (builder = "implementer", extra = "") => `    docs:
      goal: Write docs.
${extra}      blueprint:
        worker: foreman
        start: { to: implement }
        stages:
          implement:
            worker: ${builder}
            prompt: Write.
            x-churn: { checks: [install, typecheck, test] }
            to: review
          review:
            worker: reviewer
            prompt: Review.
            to:
              - stage: implement
                when: Changes.
                x-churn: { outcomes: [changes_requested] }
              - stage: end
                when: Approved.
                x-churn: { outcomes: [approve] }
`;

/** Links the order to a request whose draft adds the lane `docs`. */
function linkLaneDraft(slug: string) {
  const lane_definition: LaneDefinitionDraft =
    { operation: "add", lane: "docs", goal: "Write docs.", stages: [], new_roles: [], checks: [], approvals: [] };
  withDb((db) => {
    const requestId = createRequest(db, { repo, text: "Add a docs lane." });
    finishRequest(db, requestId, { kind: "order", order: { lane_definition } as OrderDraft });
    db.prepare("INSERT INTO request_orders (order_id, request_id) VALUES (?, ?)").run(`t/${slug}`, requestId);
  });
}

const worktree = (slug: string) => `${repo}.churn-${slug}`;
const headOf = (slug: string) => git(worktree(slug), "rev-parse", "HEAD");
const clearLedger = () => writeFileSync(ledger, "");
const ran = () => (existsSync(ledger) ? readFileSync(ledger, "utf8").split("\n").filter(Boolean) : []);
const lines = (kind: string, commit: string, ...names: string[]) => names.map((name) => `${kind} ${name} ${commit}`);
const mergeLog = (slug: string) => readFileSync(join(PROJECT_STATE_DIR, "orders", slug, "merge.log"), "utf8");
const mergeProofs = (slug: string) =>
  rows(`SELECT name, commit_sha, passed FROM proofs WHERE order_id = 't/${slug}' AND instr(log_path, '/merge/')
    ORDER BY name, commit_sha`);
const passes = (commit: string, ...names: string[]) =>
  names.sort().map((name) => ({ name, commit_sha: commit, passed: 1 }));

async function attempt(role: string, slug: string, script: string) {
  const { terminal } = started(role, slug, script);
  await finished(terminal);
}

/** A reviewed work order whose branch declares `checks`, has `files`, and declares `lanes`. */
async function standalone(slug: string, checks?: Checks, files: string[] = [], lanes?: string) {
  commitChecks(repo, placeholders);
  await attempt("implementer", slug, `write ${slug}-file yes\nsay Did it.\\nCOMMIT: test: add ${slug}-file\\nOUTCOME: done`);
  for (const file of files) {
    mkdirSync(join(worktree(slug), file, ".."), { recursive: true });
    writeFileSync(join(worktree(slug), file), "yes\n");
  }
  if (checks) commitChecks(worktree(slug), checks);
  if (lanes) commitLanes(worktree(slug), lanes);
  // The goal in the review's brief holds the implementer's script, so this one names its role.
  await attempt("reviewer", slug, "stub reviewer:\nsay OUTCOME: approve");
  clearLedger();
}

async function ownerMerge(slug: string) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await until(() => !rows("SELECT * FROM merges").length, `the merge of ${slug}`);
}

async function foremanMerge(slug: string) {
  const refusal = withDb((db) => addMerge(db, `t/${slug}`, "foreman", () => process.pid, { review: true }));
  assert.equal(refusal, undefined);
  await mergeRun(`t/${slug}`, "foreman");
  // A blocked merge sets it, which would fail this file.
  process.exitCode = 0;
}

function assertLanded(slug: string, commit: string) {
  const order = orderOf(slug);
  assert.equal(order.state, "merged", order.reason);
  assert.equal(order.merged_commit, commit);
  assert.equal(mainHead(), commit);
}

/** The roster's step for the owner's merge of a change of checks, and the diff that it names. */
function assertHandoff(slug: string) {
  const result = churn(["roster", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const shown = JSON.parse(result.stdout).repos[0].orders.find((o: { order: string }) => o.order === `t/${slug}`);
  assert.deepEqual(shown.ownerAction, { kind: "merge", protectedPaths: [] });
  const diff = `git -C '${repo}' diff 'main...churn/${slug}'`;
  const head = git(repo, "rev-parse", `churn/${slug}`).slice(0, 7);
  assert.equal(
    shown.reason,
    `${orderOf(slug).reason}. Read the change at commit \`${head}\` with \`${diff}\`, then run \`churn merge t/${slug}\`. ` +
      `To send it back instead, put what to change in a file and run \`churn say t/${slug} --text-file <file>\``,
  );
  assert.match(execFileSync("/bin/sh", ["-c", diff], { cwd: root, encoding: "utf8" }), /factory\.yaml/);
}

test("the foreman leaves a change of checks to the owner, though .factory is not protected", limit, async () => {
  await standalone("changed", candidates);
  const main = mainHead();
  await foremanMerge("changed");

  assert.equal(orderOf("changed").state, "blocked");
  assert.match(orderOf("changed").reason!, /^merge: changes the declared checks .*; only the owner merges it$/);
  assert.equal(mainHead(), main);
  assert.deepEqual(ran(), []);
  assertHandoff("changed");
});

test("the owner's merge runs every command of the candidate, whatever passed before", limit, async () => {
  const main = mainHead();
  const head = headOf("changed");
  const names = ["install", "typecheck", "test"];
  withDb((db) => {
    for (const name of names) {
      recordProof(db, newestAttempt(db, "t/changed"), {
        name, commit: head, command: candidates[name]!.run!, exitCode: 0, passed: true, timedOut: false,
        logPath: join(root, "seeded.log"), outputSha256: "seeded", ranAt: new Date().toISOString(),
      });
    }
  });
  writeFileSync(failing("typecheck"), "");
  try {
    await ownerMerge("changed");
  } finally {
    rmSync(failing("typecheck"));
  }

  assert.equal(orderOf("changed").state, "blocked");
  assert.equal(orderOf("changed").reason, `merge: typecheck failed on ${head.slice(0, 7)}`);
  assert.equal(mainHead(), main);
  assert.deepEqual(ran(), lines("candidate", head, ...names));
  const log = join(PROJECT_STATE_DIR, "orders", "changed", "merge", head.slice(0, 7), "typecheck.log");
  assert.match(readFileSync(log, "utf8"), /output of typecheck/);
  assert.ok(mergeLog("changed").includes(`typecheck failed, log ${log}\n`), mergeLog("changed"));
  assert.match(mergeLog("changed"), /its commands run with the owner's rights/);

  clearLedger();
  await ownerMerge("changed");

  assertLanded("changed", head);
  assert.deepEqual(ran(), lines("candidate", head, ...names));
  assert.deepEqual(mergeProofs("changed").filter(({ commit_sha }) => commit_sha === head), passes(head, ...names));
});

test("a failing runFiles command blocks, and it runs on the first eligible file", limit, async () => {
  // "[" sorts before the letters, but a command would take it for a pattern.
  await standalone("selected", withFiles("cases/*.txt"), ["cases/b.txt", "cases/[x].txt", "cases/a.txt"]);
  const main = mainHead();
  const head = headOf("selected");
  const expected = [...lines("candidate", head, "install", "typecheck", "test"), `candidate files ${head} cases/a.txt`];
  writeFileSync(failing("files"), "");
  try {
    await ownerMerge("selected");
  } finally {
    rmSync(failing("files"));
  }

  assert.equal(orderOf("selected").reason, `merge: test failed on ${head.slice(0, 7)}`);
  assert.equal(mainHead(), main);
  assert.deepEqual(ran(), expected);
  const logDir = join(PROJECT_STATE_DIR, "orders", "selected", "merge", head.slice(0, 7));
  const log = join(logDir, logName("test", ["cases/a.txt"]));
  assert.ok(mergeLog("selected").includes(`test failed, log ${log}\n`), mergeLog("selected"));

  clearLedger();
  await ownerMerge("selected");

  assertLanded("selected", head);
  assert.deepEqual(ran(), expected);
  assert.deepEqual(
    mergeProofs("selected"),
    passes(head, "install", "typecheck", "test", fileProof("test", "cases/a.txt")),
  );
});

test("a runFiles with no file to run blocks before any command", limit, async () => {
  await standalone("unmatched", withFiles("absent/*.txt"));
  const main = mainHead();
  await ownerMerge("unmatched");

  assert.equal(orderOf("unmatched").state, "blocked");
  assert.match(
    orderOf("unmatched").reason!,
    /^merge: test has no file to run at [0-9a-f]{7} that matches "absent\/\*\.txt": add a matching tracked file or correct runFiles\.files$/,
  );
  assert.equal(mainHead(), main);
  assert.deepEqual(ran(), []);
});

test("an invalid candidate is named, and runs nothing", limit, async () => {
  await standalone("invalid", { ...candidates, test: {} });
  const main = mainHead();
  await ownerMerge("invalid");

  assert.equal(orderOf("invalid").state, "blocked");
  assert.match(orderOf("invalid").reason!, /^merge: invalid factory definition at [0-9a-f]{7}: \.factory\/factory\.yaml/);
  assert.equal(mainHead(), main);
  assert.deepEqual(ran(), []);
});

test("a target that moves under the gate is proved again from the start", limit, async () => {
  const move = `if test -e ${moveOnce}; then rm ${moveOnce}; git -C '${repo}' commit -q --allow-empty -m moved; fi`;
  await standalone("moved", { ...candidates, install: { ...candidates.install, run: `${candidate("install")}; ${move}` } });
  const head = headOf("moved");
  writeFileSync(moveOnce, "");
  await ownerMerge("moved");

  const landed = orderOf("moved").merged_commit!;
  assertLanded("moved", landed);
  assert.notEqual(landed, head);
  assert.match(git(repo, "log", "--format=%s", "main"), /^moved$/m);
  const names = ["install", "typecheck", "test"];
  assert.deepEqual(ran(), [...lines("candidate", head, ...names), ...lines("candidate", landed, ...names)]);
  assert.deepEqual(mergeProofs("moved").filter(({ commit_sha }) => commit_sha === landed), passes(landed, ...names));
});

test("a removed check still runs as the target declares it", limit, async () => {
  // No stage runs it, so it cannot be required.
  const lint: Checks = { ...placeholders, lint: { run: placeholder("lint"), required: false } };
  commitChecks(repo, placeholders);
  await attempt("implementer", "removed", "write removed-file yes\nsay Did it.\\nCOMMIT: test: add removed-file\\nOUTCOME: done");
  // The target gains the check after the branch began, and the branch then declares the others only.
  commitChecks(repo, lint);
  git(worktree("removed"), "rebase", "-q", "main");
  commitChecks(worktree("removed"), placeholders);
  await attempt("reviewer", "removed", "stub reviewer:\nsay OUTCOME: approve");
  clearLedger();
  const head = headOf("removed");
  await ownerMerge("removed");

  assertLanded("removed", head);
  assert.deepEqual(ran(), lines("placeholder", head, "install", "typecheck", "test", "lint"));
  assert.deepEqual(mergeProofs("removed"), passes(head, "install", "typecheck", "test", "lint"));
});

test("a reorder runs every check again in the new order", limit, async () => {
  const { install, typecheck, test: last } = placeholders;
  await standalone("reordered", { test: last!, install: install!, typecheck: typecheck! });
  const head = headOf("reordered");
  await ownerMerge("reordered");

  assertLanded("reordered", head);
  assert.deepEqual(ran(), lines("placeholder", head, "test", "install", "typecheck"));
});

test("unchanged declarations run the target's checks", limit, async () => {
  await standalone("unchanged");
  const head = headOf("unchanged");
  await ownerMerge("unchanged");

  assertLanded("unchanged", head);
  assert.deepEqual(ran(), lines("placeholder", head, "install", "typecheck", "test"));
  assert.doesNotMatch(mergeLog("unchanged"), /owner's rights/);
});

test("a slice's changed checks are proved when the whole feature lands on main", options, async () => {
  const landing = "land-a-changed-feature";
  commitChecks(repo, placeholders);
  clearLedger();
  const run = deliver("sliced", ["approve"]);
  model.scripts["sliced"] = (prompt) => {
    if (prompt.includes("(implementer) ended.")) commitChecks(worktree("sliced"), candidates);
    return run(prompt);
  };
  const main = mainHead();
  await enroll("A changed feature", [slice("s1", "sliced", [])], "");
  await merged("sliced");
  await blocked(landing);

  const { target } = rows("SELECT target FROM features")[0]!;
  assert.match(git(repo, "show", `${target}:${factoryFile}`), /candidate test/);
  assert.match(orderOf(landing).reason!, /^merge: changes the declared checks .*; only the owner merges it$/);
  assert.equal(mainHead(), main);
  assert.deepEqual(ran().filter((line) => line.startsWith("candidate ")), []);
  assertHandoff(landing);

  clearLedger();
  await ownerMerge(landing);

  const landed = orderOf(landing).merged_commit!;
  assertLanded(landing, landed);
  const names = ["install", "typecheck", "test"];
  assert.deepEqual(ran(), lines("candidate", landed, ...names));
  assert.deepEqual(mergeProofs(landing).filter(({ commit_sha }) => commit_sha === landed), passes(landed, ...names));
});

const brokenLanes: [string, string, string, RegExp][] = [
  ["a role that does not exist", "no-role", docsLane("nobody"), /\.factory\/factory\.yaml\/x-churn\/lanes\/docs\//],
  [
    "a lane check with a factory-wide name",
    "taken-name",
    docsLane("implementer", "      checks:\n        typecheck: { run: 'true' }\n"),
    /\.factory\/factory\.yaml\/x-churn\/lanes\/docs\/checks\/typecheck/,
  ],
];

for (const [name, slug, lanes, diagnostic] of brokenLanes) {
  test(`a lane edit with ${name} lands for no one`, limit, async () => {
    await standalone(slug, undefined, [], lanes);
    linkLaneDraft(slug);
    const main = mainHead();
    for (const mergeIt of [foremanMerge, ownerMerge]) {
      await mergeIt(slug);
      assert.equal(orderOf(slug).state, "blocked");
      assert.match(orderOf(slug).reason!, diagnostic);
      assert.equal(mainHead(), main);
    }
    assert.deepEqual(ran(), []);
  });
}

test("a check at a merge sees only the variables that it names", limit, async () => {
  const seen = `${candidate("install")}; echo "env \${NAMED-unset} \${OTHER-unset}" >> ${ledger}`;
  await standalone("inherits", { ...candidates, install: { ...candidates.install, run: seen, inheritEnv: ["NAMED"] } });
  const head = headOf("inherits");
  Object.assign(process.env, { NAMED: "yes", OTHER: "yes" });
  try {
    await ownerMerge("inherits");
  } finally {
    delete process.env.NAMED;
    delete process.env.OTHER;
  }

  assertLanded("inherits", head);
  assert.deepEqual(ran(), [`candidate install ${head}`, "env yes unset", ...lines("candidate", head, "typecheck", "test")]);
});

test("a title alone makes no order a lane edit", limit, async () => {
  await standalone("add-a-lane");
  withDb((db) => db.prepare("UPDATE orders SET title = 'add a lane' WHERE order_id = 't/add-a-lane'").run());
  const head = headOf("add-a-lane");
  await foremanMerge("add-a-lane");

  assertLanded("add-a-lane", head);
});

// The last test, because a start in a factory with lanes must name one.
test("the foreman leaves a lane edit to the owner, whose merge runs the checks and lands it", limit, async () => {
  await standalone("docs-lane", undefined, [], docsLane());
  linkLaneDraft("docs-lane");
  const main = mainHead();
  const head = headOf("docs-lane");
  await foremanMerge("docs-lane");

  assert.equal(orderOf("docs-lane").state, "blocked");
  assert.equal(orderOf("docs-lane").reason, 'merge: changes the definition of lane "docs"; only the owner merges it');
  assert.equal(mainHead(), main);
  assert.deepEqual(ran(), []);
  assertHandoff("docs-lane");

  await ownerMerge("docs-lane");

  assertLanded("docs-lane", head);
  assert.deepEqual(ran(), lines("placeholder", head, "install", "typecheck", "test"));
});
