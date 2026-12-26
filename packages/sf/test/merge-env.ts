// The repository, fake model, and helpers that the merge tests share; each test process that imports it gets its own.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { finished, git, hc, makeRepo, PROJECT_STATE_DIR, repo, root, SF_STATE_DIR, sf, started, until } from "./env.ts";
import { type Call, fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

const files = foremanFactory();
// A test can make the check fail with a file `broken`, move main while the check runs with a file `move`, make the
// check slow with a file `slow`, or keep it running with a file `hold`.
export const slow = join(root, "slow");
export const move = join(root, "move");
export const hold = join(root, "hold");
const check = `if test -e ${move}; then rm ${move}; git -C ${repo} commit -q --allow-empty -m moved; fi; if test -e ${slow}; then sleep 2; fi; while test -e ${hold}; do sleep 0.1; done; test ! -e broken || { echo BROKEN-FILE; exit 1; }`;
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!.replace(/fixed: \{ run: .*\}/, `fixed: { run: "${check}" }`);
makeRepo(files);
export const model = await fakeModel(SF_STATE_DIR!, join(root, "h"));
export const options = { timeout: 120_000 };
export const withPi = { ...options, skip: withoutPi };

export function sql(statement: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "sf.sqlite"), { timeout: 5_000 });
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
export const worktree = (slug: string) => `${repo}.sf-${slug}`;
export const head = (ref: string) => git(repo, "rev-parse", ref);
export const hasBranch = (slug: string) => git(repo, "branch", "--list", `sf/${slug}`) !== "";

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
  const result = sf(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { order: `t/${slug}`, slug });
}

export async function merge(slug: string) {
  accepted(slug);
  await until(() => !running("merge-run", slug), `the merge of ${slug}`);
}

export function refused(slug: string, reason: RegExp) {
  const result = sf(["merge", `t/${slug}`]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, reason);
  assert.equal(result.stderr.trim().split("\n").length, 1);
}

export const rosterOrder = (slug: string) =>
  JSON.parse(sf(["roster", "--json"]).stdout).repos[0].orders.find((o: { slug: string }) => o.slug === slug);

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
  assert.equal(sf(["order", "--title", slug, "--goal-file", goal, "--direct"]).status, 0);
}

export const idle = (slug: string) => !running("wake-run", slug) && !running("merge-run", slug);
