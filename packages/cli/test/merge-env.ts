// The repository, fake model, and helpers that the merge tests share; each test process that imports it gets its own.
// The three files are cut in declaration order from the test times in this log, relative to the churn project state
// directory: orders/show-early-check-failures-in-fix-briefs/merge/368077c/test.log
// Estimated sums: tests 1–11 94.5 s, 12–24 91.3 s, 25–43 93.7 s; 279.6 s in total before per-part rounding.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { lock } from "../src/db.ts";
import { finished, git, hc, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, started, until } from "./env.ts";
import { type Call, fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

const files = foremanFactory();
// A test can make the check fail with a file `broken`, move main while the check runs with a file `move`, or keep it
// running with a file `hold`. A file `slow` holds only the suite of the full gate.
export const slow = join(root, "slow");
export const move = join(root, "move");
export const hold = join(root, "hold");
const check = `if test -e ${move}; then rm ${move}; git -C ${repo} commit -q --allow-empty -m moved; fi; while test -e ${hold}; do sleep 0.1; done; test ! -e broken || { echo BROKEN-FILE; exit 1; }`;
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!.replace(/fixed: \{ run: .*\}/, `fixed: { run: "${check}" }`);
makeRepo(files);
export const model = await fakeModel(CHURN_STATE_DIR!, join(root, "h"));
export const options = { timeout: 120_000 };
export const withPi = { ...options, skip: withoutPi };

export function sql(statement: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
  try {
    return db.prepare(statement).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
export const order = (slug: string) => sql("SELECT state, reason, merged_commit FROM orders WHERE slug = ?", slug)[0];
export const proofs = (slug: string, commit: string) =>
  sql("SELECT name, passed FROM proofs WHERE order_id = ? AND commit_sha = ?", `t/${slug}`, commit);
export const running = (command: string, slug: string) => spawnSync("pgrep", ["-f", `main.ts ${command} (--foreman )?t/${slug}$`]).status === 0;
export const mergeLog = (slug: string) => readFileSync(join(PROJECT_STATE_DIR, "orders", slug, "merge.log"), "utf8");
/** Waits until the merge of every order has stood in line. */
export const allWaiting = (slugs: string[]) =>
  until(
    () =>
      slugs.every(
        (slug) =>
          existsSync(join(PROJECT_STATE_DIR, "orders", slug, "merge.log")) &&
          mergeLog(slug).includes("waiting for the merges of"),
      ),
    `the merges of ${slugs.join(" and ")} to wait in line`,
  );
export const worktree = (slug: string) => `${repo}.churn-${slug}`;
export const head = (ref: string) => git(repo, "rev-parse", ref);
export const hasBranch = (slug: string) => git(repo, "branch", "--list", `churn/${slug}`) !== "";

export function commitOnMain(file: string, text: string) {
  writeFileSync(join(repo, file), text);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", `main: ${file}`);
}

/** Runs one stub worker to its end. It writes a file and commits it under the subject `add <file>`. */
export async function task(slug: string, file: string, text = "yes", role = "implementer", then = "") {
  const { terminal } = started(role, slug, `write ${file} ${text}\n${then}say Did it.\\nCOMMIT: add ${file}\\nOUTCOME: done`);
  await finished(terminal);
  await hc.rm(terminal);
}

export function accepted(slug: string) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { order: `t/${slug}`, slug });
}

export async function merge(slug: string) {
  accepted(slug);
  await until(() => !running("merge-run", slug), `the merge of ${slug}`);
}

export function refused(slug: string, reason: RegExp) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, reason);
  assert.equal(result.stderr.trim().split("\n").length, 1);
}

export const rosterOrder = (slug: string) =>
  JSON.parse(churn(["roster", "--json"]).stdout).repos[0].orders.find((o: { slug: string }) => o.slug === slug);

export const brief = (file: string) => `Do it.\n\nstub:\nwrite ${file} yes\nsay Did it.\\nOUTCOME: done`;
export const toolNames = (body: string): string[] => JSON.parse(body).tools.map((t: { function: { name: string } }) => t.function.name);

export const firstTask = (file: string): Call[] => [["add_task", { role: "implementer", brief: brief(file) }], ["start_attempt", { task: 1 }]];

/** The model adds one task, and asks to merge when it has passed. */
export function script(slug: string) {
  model.scripts[slug] = (prompt): Call[] => (prompt.includes("a new work order") ? firstTask(`${slug}-a`) : [["merge", {}]]);
  handIn(slug);
}

export function handIn(slug: string) {
  const goal = join(root, `${slug}.goal`);
  writeFileSync(goal, "The goal.\n");
  model.bodies.length = 0;
  assert.equal(churn(["order", "--title", slug, "--goal-file", goal, "--direct"]).status, 0);
}

export const idle = (slug: string) => !running("wake-run", slug) && !running("merge-run", slug);

export const mergeFailures = (slug: string) =>
  sql("SELECT payload FROM events WHERE order_id = ? AND kind = 'merge_failed' ORDER BY rowid", `t/${slug}`).map((e) =>
    JSON.parse(e.payload),
  );

/** An order of the foreman whose only task has passed, not merged because the policy is manual. */
export async function passed(slug: string, onFailure: Call[] = []) {
  model.scripts[slug] = (prompt): Call[] => {
    if (prompt.includes("a new work order")) return firstTask(`${slug}-a`);
    return prompt.includes("Event: the merge failed") ? onFailure : [];
  };
  handIn(slug);
  await until(
    () => idle(slug) && sql("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NOT NULL", `t/${slug}`).length === 2,
    `${slug} to pass`,
  );
}

/** Runs `run` under policy auto, with a factory changed by `change`. */
export async function underAuto(change: (factory: string) => string, run: () => Promise<void>) {
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  writeFileSync(factory, change(manual.replace("    target: main\n", "    target: main\n    policy: auto\n")));
  try {
    await run();
  } finally {
    writeFileSync(factory, manual);
  }
}

// The checks of a factory that opts into the full gate write here what ran, and on which commit.
export const ledger = join(root, "ledger");
export const failSuite = join(root, "fail-suite");
const note = (what: string) => `echo ${what} $(git rev-parse HEAD) >> ${ledger}`;
// A failed suite names its failure early, and then a later package passes with more lines than a tail holds.
const brokenSuite = `printf '✖ failing tests:\\n\\nearly-broken-test\\n'; seq 1 100 | sed 's/^/later package passed /'; echo BROKEN-SUITE`;
const suite = `${note("start")}; while test -e ${slow}; do sleep 0.1; done; test ! -e ${failSuite}; code=$?; test $code = 0 || { ${brokenSuite}; }; ${note("end")}; exit $code`;
const fullChecks = `    setup: { run: ${JSON.stringify(note("setup"))}, workerDefault: false }
    fixed: { run: ${JSON.stringify(note("fixed"))} }
    suite: { run: ${JSON.stringify(suite)}, runFiles: { run: "ls", files: "full*" }, required: false }
`;
// The task names the checks in another order than the factory declares them.
export const withFull = (factory: string) =>
  factory.replace(/ {4}fixed: .*\n/, () => fullChecks).replace("checks: [fixed] }", "checks: [suite, fixed, setup] }");

/** The model adds one task of the planner, which names no check, and does `then` on each later event. */
export function unchecked(slug: string, work: string, then: (prompt: string) => Call[] = () => [["merge", {}]]) {
  model.scripts[slug] = (prompt): Call[] =>
    prompt.includes("a new work order")
      ? [["add_task", { role: "planner", brief: work }], ["start_attempt", { task: 1 }]]
      : then(prompt);
  handIn(slug);
}

export const ended = (slug: string) => until(() => order(slug).state !== "open" && idle(slug), `${slug} to end`);

/** Holds the lock that the merges of the repository wait in line on. */
function holdMerges() {
  const key = createHash("sha256").update(repo).digest("hex").slice(0, 16);
  return lock(join(PROJECT_STATE_DIR, "merge", `${key}.lock`));
}

export const underWay = (slug: string) => rosterOrder(slug)?.merge;
export const doing = (slug: string, what: string) =>
  until(() => underWay(slug)?.doing === what && underWay(slug), `the merge of ${slug} to be ${what}`);

/** Holds the merges until the function it returns is first called. */
export function heldMerges() {
  let unlock: (() => void) | undefined = holdMerges();
  return () => {
    unlock?.();
    unlock = undefined;
  };
}

/** Runs `run` under policy auto, with the repository's merges held until it calls the function it is given. */
export async function heldAuto(run: (release: () => void) => Promise<void>) {
  const factory = join(repo, ".factory/factory.yaml");
  const manual = readFileSync(factory, "utf8");
  writeFileSync(factory, manual.replace("    target: main\n", "    target: main\n    policy: auto\n"));
  const release = heldMerges();
  try {
    await run(release);
  } finally {
    rmSync(hold, { force: true });
    release();
    writeFileSync(factory, manual);
  }
}
