// The memory write at the end of a merge, with a fake ai-memory: the real one is never run.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "node:test";
import { finished, hc, makeRepo, repo, PROJECT_STATE_DIR, root, CHURN_STATE_DIR, churn, started, TEST_LIMIT_MS, until, WAIT_LIMIT_MS } from "../env.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { merging, pending, waking } from "../wait-state.ts";

// Before anything starts hc, so that every process of this file finds the fake first.
const bin = join(root, "bin");
const memory = join(root, "memory");
mkdirSync(bin);
mkdirSync(memory);
writeFileSync(
  join(bin, "ai-memory"),
  `#!/bin/sh
echo call >> ${memory}/calls
if test -e ${memory}/hang; then echo $$ > ${memory}/pid; exec sleep 600; fi
if test -e ${memory}/fail; then printf 'no server\\nat all\\n' >&2; exit 1; fi
printf '%s\\0' "$@" > ${memory}/args
pwd > ${memory}/cwd
cat > ${memory}/stdin
`,
);
chmodSync(join(bin, "ai-memory"), 0o700);
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

makeRepo(foremanFactory());
const model = await fakeModel(CHURN_STATE_DIR!, join(root, "h"));
const options = { timeout: TEST_LIMIT_MS };
const marker = join(repo, ".ai-memory.toml");

beforeEach(() => {
  for (const name of ["calls", "hang", "fail", "pid", "args", "cwd", "stdin"]) rmSync(join(memory, name), { force: true });
  rmSync(marker, { force: true });
});

const read = (name: string) => readFileSync(join(memory, name), "utf8");
const mergeLog = (slug: string) => readFileSync(join(PROJECT_STATE_DIR, "orders", slug, "merge.log"), "utf8");
const notWritten = (slug: string) => mergeLog(slug).split("\n").filter((line) => line.includes("memory page not written: "));

function sql(statement: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: WAIT_LIMIT_MS });
  try {
    return db.prepare(statement).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const state = (slug: string) => sql("SELECT state FROM orders WHERE slug = ?", slug)[0]?.state;

async function merge(slug: string) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await until(() => !merging(`t/${slug}`), `the merge of ${slug}`);
}

/** Merges an order whose one stub worker has passed. */
async function mergeStubOrder(slug: string) {
  const { terminal } = started("implementer", slug, `write fixed ${slug}\nsay Did it.\\nCOMMIT: test: add ${slug}\\nOUTCOME: done`);
  await finished(terminal);
  await hc.rm(terminal);
  await merge(slug);
  assert.equal(state(slug), "merged", mergeLog(slug));
}

test("a merged order's page is written from the order's repository", options, async () => {
  writeFileSync(marker, "");
  const script = "Do it.\n\nstub implementer/1:\nsay First.\\nOUTCOME: done\nstub implementer/2:\nwrite fixed yes\nsay Second.\\nCOMMIT: fix: add fixed file\\nOUTCOME: done";
  model.scripts["tried-twice"] = (prompt): Call[] => {
    if (prompt.includes("a new work order")) {
      return [["add_task", { role: "implementer", brief: script }], ["start_attempt", { task: 1 }]];
    }
    return prompt.includes("Task 1 is now failed") ? [["start_attempt", { task: 1 }]] : [];
  };
  const goal = join(root, "tried-twice.goal");
  writeFileSync(goal, "The goal of the order.\n");
  const handedIn = churn(["order", "--title", "Tried twice", "--goal-file", goal, "--direct"]);
  assert.equal(handedIn.status, 0, handedIn.stderr);
  await until(
    // The order of the reads matters: an attempt's end changes its task and adds its event in one step.
    () =>
      sql("SELECT 1 FROM tasks WHERE order_id = 't/tried-twice' AND state = 'passed'").length === 1 &&
      !pending("t/tried-twice") &&
      !waking("t/tried-twice"),
    "the task to pass",
  );
  await merge("tried-twice");

  assert.equal(state("tried-twice"), "merged", mergeLog("tried-twice"));
  assert.equal(read("calls"), "call\n");
  assert.deepEqual(read("args").split("\0").slice(0, -1), [
    "write-page", "--path", "orders/tried-twice.md", "--title", "Tried twice",
    "--kind", "fact", "--tier", "episodic", "-t", "work-order", "--body", "-",
  ]);
  assert.equal(read("cwd"), `${repo}\n`);
  assert.match(read("stdin"), /> The goal of the order\./);
  assert.match(read("stdin"), /> Second\./);
  assert.match(read("stdin"), /^Failed checks: fixed$/m);
  assert.deepEqual(notWritten("tried-twice"), []);
});

test("a repository without .ai-memory.toml writes nothing", options, async () => {
  await mergeStubOrder("unmarked");

  assert.ok(!existsSync(join(memory, "calls")));
  assert.deepEqual(notWritten("unmarked"), []);
});

test("a write that fails leaves the order merged and logs one line", options, async () => {
  writeFileSync(marker, "");
  writeFileSync(join(memory, "fail"), "");
  await mergeStubOrder("refused");

  const lines = notWritten("refused");
  assert.equal(lines.length, 1, mergeLog("refused"));
  assert.match(lines[0]!, /memory page not written: ai-memory exited with 1: no server at all$/);
});

test("a write that hangs is killed, and the order stays merged", options, async () => {
  writeFileSync(marker, "");
  writeFileSync(join(memory, "hang"), "");
  await mergeStubOrder("stuck");

  assert.equal(notWritten("stuck").length, 1, mergeLog("stuck"));
  assert.match(notWritten("stuck")[0]!, /ETIMEDOUT/);
  assert.throws(() => process.kill(Number(read("pid")), 0), { code: "ESRCH" });
});
