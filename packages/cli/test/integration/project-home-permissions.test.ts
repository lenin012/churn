// What a worker of a factory with a project home gets, and what of the code checkout stays out. The real hc and wt,
// stub workers, and a fake ai-memory: the real one is never run.
import { churn, configure, finished, git, hc, makeRepo, repo, root, started, TEST_LIMIT_MS, until, worker } from "../env.ts";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { createClaudeCodeAdapter } from "@churn/agents";
import { loadFactory } from "../../src/start.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { landed, waking } from "../wait-state.ts";

// Before anything starts hc, so that every process of this file finds the fake first.
const bin = join(root, "bin");
const calls = join(root, "memory-calls");
mkdirSync(bin);
writeFileSync(join(bin, "ai-memory"), `#!/bin/sh\necho call >> ${calls}\ncat > /dev/null\n`);
chmodSync(join(bin, "ai-memory"), 0o700);
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
// The owner of these tests has no hooks.
process.env.WORKTRUNK_CONFIG_PATH = join(root, "wt-user.toml");

const hook = (command: string) => JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command }] }] } });
const guided = (from: string) => ({ "AGENTS.md": `From the ${from}.\n`, "hooks/hooks.json": hook(`echo ${from}`) });
const factory = {
  ...foremanFactory("  x-churn: { guidance: [AGENTS.md] }\n"),
  // Only a Claude Code role can have hooks; the stub does the work of these tests.
  ".factory/workers/hooked/worker.md": worker(
    "custom",
    "harness: { type: claude-code, model: opus }\nhooks: [{ format: claude-code, path: hooks }]\n",
  ),
};

const projectHook = join(root, "project-hook");
makeRepo({ ...guided("code"), ".config/wt.toml": `pre-start = "touch '${projectHook}'"\npost-start = "touch '${projectHook}'"\n` });

/** Writes the files into `dir` and commits them; returns the commit. */
function commitFiles(dir: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  git(dir, "add", ".");
  git(dir, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "-m", "files");
  return git(dir, "rev-parse", "HEAD");
}

const home = join(root, "home");
mkdirSync(home);
git(home, "init", "-q", "-b", "main");
const approved = commitFiles(home, { ...factory, ...guided("home") });
const register = () => configure(`factories: [{ path: ${repo}, home: { path: ${home}, commit: "${approved}" } }]\n`);
register();

const options = { timeout: TEST_LIMIT_MS };
const marker = join(repo, ".ai-memory.toml");

/** An order whose one stub worker passes, and its merge. */
async function land(slug: string) {
  const { terminal } = started("implementer", slug, `write fixed ${slug}\nsay Did it.\\nCOMMIT: feat: add ${slug} marker\\nOUTCOME: done`);
  await finished(terminal);
  await hc.rm(terminal);
  rmSync(calls, { force: true });
  const merged = churn(["merge", `t/${slug}`]);
  assert.equal(merged.status, 0, merged.stderr);
  await until(() => landed(`t/${slug}`) && !waking(`t/${slug}`), `the merge of ${slug}`);
  assert.equal(git(repo, "log", "-1", "--format=%s", "main"), `feat: add ${slug} marker`);
}

test("a worker gets the home's guidance and hooks, and may not edit the home", async () => {
  const { definition, home: found } = await loadFactory(repo);
  assert.equal(found, home);
  const runDir = join(root, "run");
  mkdirSync(runDir);
  writeFileSync(join(runDir, "brief.md"), "brief\n");
  await createClaudeCodeAdapter().prepare({
    runId: "o/hooked/1",
    role: definition.roles.hooked!,
    worktree: repo,
    repo,
    runDir,
    briefPath: join(runDir, "brief.md"),
    sessionId: "11111111-1111-4111-8111-111111111111",
    message: "start",
    churnPath: join(root, "state/bin/churn"),
    account: { env: {}, secretEnv: {} },
    home: found,
  });
  const settings = JSON.parse(readFileSync(join(runDir, "settings.json"), "utf8"));
  assert.ok(settings.permissions.deny.includes(`Edit(/${home}/**)`));
  assert.deepEqual(settings.hooks, JSON.parse(hook("echo home")).hooks);
  const instructions = readFileSync(join(runDir, "instructions.md"), "utf8");
  assert.match(instructions, /From the home\./);
  assert.doesNotMatch(instructions, /From the code\./);
});

test("no hook of the code runs, and only a committed marker writes a memory page", options, async () => {
  // Untracked, so no commit that lands has it.
  writeFileSync(marker, "");
  await land("unmarked");
  assert.ok(!existsSync(projectHook));
  assert.ok(!existsSync(calls));

  commitFiles(repo, { ".ai-memory.toml": "" });
  await land("marked");
  assert.ok(existsSync(calls));
});

test("a factory in the code checkout behaves as before", options, async () => {
  git(repo, "rm", "-q", ".ai-memory.toml");
  commitFiles(repo, factory);
  configure();
  writeFileSync(marker, "");
  await land("legacy");
  assert.ok(existsSync(projectHook));
  assert.ok(existsSync(calls));
});
