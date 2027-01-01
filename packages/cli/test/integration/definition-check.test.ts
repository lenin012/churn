// The `definition` check reads the source that each gate proves. The real hc, wt and git, and a stub worker.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, configure, finished, git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root,
  started, TEST_LIMIT_MS, until,
} from "../env.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { commitSource } from "@churn/definition";
import { runCheck } from "../../src/checks.ts";
import { DEFINITION_COMMAND, validateSource } from "../../src/validate-definition.ts";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";

// Before the first test: during an await between two, the first could end the file, and `env.ts` would clean up.
await fakeModel(CHURN_STATE_DIR!, HOME!);

const limit = { timeout: TEST_LIMIT_MS };
const ledger = join(root, "ledger");
const AGENTS_WARNING = "warning: .factory/../AGENTS.md: no role lists this file as guidance\n";

/** The test factory, whose `fixed` check writes where it runs and what it sees, beside the definition check. */
function factory(note: string) {
  const files = foremanFactory();
  const fixed = { run: `echo "${note} $(pwd -P) \${NAMED-unset} \${OTHER-unset}" >> ${ledger}`, inheritEnv: ["NAMED"] };
  const definition = { run: DEFINITION_COMMAND, required: false, workerDefault: false };
  files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!.replace(
    /^ +fixed: \{ run: .*\}$/m,
    () => `    fixed: ${JSON.stringify(fixed)}\n    definition: ${JSON.stringify(definition)}`,
  );
  return files;
}

const write = (dir: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
};

function commit(dir: string, files: Record<string, string>) {
  write(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "factory");
  return git(dir, "rev-parse", "HEAD");
}

makeRepo(factory("code"));

function merging() {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: 60_000 });
  try {
    return db.prepare("SELECT * FROM merges").all().length > 0;
  } finally {
    db.close();
  }
}

/** A work order with one passed task, merged by the owner. Returns what the merge ran and logged. */
async function landed(slug: string, file: string, edit?: (worktree: string) => void) {
  const { terminal } = started("implementer", slug, `write ${file} x\nsay Did it.\\nCOMMIT: test: add ${file}\\nOUTCOME: done`);
  await finished(terminal);
  const worktree = `${repo}.churn-${slug}`;
  edit?.(worktree);
  writeFileSync(ledger, "");
  const asked = churn(["merge", `t/${slug}`], { NAMED: "yes", OTHER: "yes" });
  assert.equal(asked.status, 0, asked.stderr);
  await until(() => !merging(), `the merge of ${slug}`);
  const head = git(repo, "rev-parse", "main");
  const logs = join(PROJECT_STATE_DIR, "orders", slug, "merge", head.slice(0, 7));
  return { worktree, ran: readFileSync(ledger, "utf8"), log: readFileSync(join(logs, "definition.log"), "utf8") };
}

test("a merge reads the candidate, and an ordinary check is as before", limit, async () => {
  // Only the candidate has the file that the loader warns of.
  const { worktree, ran, log } = await landed("embedded", "AGENTS.md");
  assert.equal(log, `${AGENTS_WARNING}The factory definition is valid.\n`);
  assert.equal(ran, `code ${worktree} yes unset\n`);

  // A change of the declared checks takes the other gate.
  const changed = await landed("changed", "changed.txt", (dir) => commit(dir, factory("changed")));
  assert.equal(changed.log, `${AGENTS_WARNING}The factory definition is valid.\n`);
  assert.equal(changed.ran, `changed ${changed.worktree} yes unset\n`);
});

test("an invalid source fails beside a valid default branch, and so does no source", async () => {
  const check = { name: "definition", run: DEFINITION_COMMAND, timeoutMinutes: 5, required: false };
  git(repo, "checkout", "-q", "-b", "broken");
  const broken = commit(repo, { ".factory/factory.yaml": "nonsense: true\n" });
  git(repo, "checkout", "-q", "main");
  const run = async (rev?: string) => {
    const log = join(root, "direct", "definition.log");
    const definition = rev === undefined ? undefined : () => validateSource(commitSource(repo, rev));
    const result = await runCheck({ ...check, definition }, repo, log, process.env, { quiet: true });
    return { ...result, log: readFileSync(log, "utf8") };
  };

  assert.equal((await run("main")).passed, true);
  const invalid = await run(broken);
  assert.deepEqual([invalid.command, invalid.exitCode, invalid.passed, invalid.timedOut], [check.run, 1, false, false]);
  assert.match(invalid.log, /\.factory\/factory\.yaml/);
  const none = await run();
  assert.deepEqual([none.exitCode, none.passed], [1, false]);
  assert.match(none.log, /no definition source was given/);
  assert.match((await run("no-such-commit")).log, /the definition source could not be checked: /);
});

test("approval, merge and full check of a home read the home commit that they are of", limit, async () => {
  const home = join(root, "home");
  mkdirSync(home);
  git(home, "init", "-q", "-b", "main");
  git(home, "config", "user.name", "test");
  git(home, "config", "user.email", "test@example.invalid");
  git(home, "config", "commit.gpgsign", "false");
  const approved = commit(home, factory("old"));
  // Its check differs, so that the approval runs every check.
  const proposed = commit(home, { ...factory("home"), "AGENTS.md": "x\n" });
  commit(home, { ".factory/factory.yaml": "nonsense: true\n" });
  rmSync(join(repo, ".factory"), { recursive: true });
  commit(repo, {});
  rmSync(CHURN_CONFIG_DIR!, { recursive: true });
  mkdirSync(CHURN_CONFIG_DIR!);
  configure(`factories: [ { path: ${repo}, home: { path: ${home}, commit: "${approved}" } } ]\n`);

  const approval = churn(["home", "approve", repo, "--commit", proposed, "--yes"]);
  assert.equal(approval.status, 0, `${approval.stdout}${approval.stderr}`);
  assert.ok(approval.stdout.includes(AGENTS_WARNING), approval.stdout);

  const merged = await landed("homed", "homed.txt");
  assert.equal(merged.log, `${AGENTS_WARNING}The factory definition is valid.\n`);
  assert.equal(merged.ran, `home ${merged.worktree} yes unset\n`);

  const full = churn(["full-check", "main"]);
  assert.equal(full.status, 0, `${full.stdout}${full.stderr}`);
  assert.match(full.stdout, new RegExp(`project home at ${proposed}`));
  const logs = /^logs in (.*)$/m.exec(full.stdout)![1]!;
  assert.ok(readFileSync(join(logs, "definition.log"), "utf8").startsWith(AGENTS_WARNING));
  rmSync(dirname(logs), { recursive: true });
});
