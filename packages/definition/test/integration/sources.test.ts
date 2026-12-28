import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { commitSource, directorySource, loadDefinition } from "../../src/index.ts";
import { exampleRepo } from "../helpers.ts";

async function repository(t: test.TestContext): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "churn-definition-"));
  t.after(() => rm(repo, { recursive: true, force: true }));
  await cp(exampleRepo, repo, { recursive: true });
  await writeFile(join(repo, "outside.md"), "secret\n");
  await symlink("../../outside.md", join(repo, ".factory/stages/link.md"));
  await symlink("../skills", join(repo, ".factory/workers/linked"));
  await symlink("outside.md", join(repo, "AGENTS.md"));
  await mkdir(join(repo, "docs"));
  await symlink("..", join(repo, "docs/up"));
  return repo;
}

function commit(repo: string): void {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { env });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "example");
}

test("neither source follows a symlink", async (t) => {
  const repo = await repository(t);
  commit(repo);
  for (const source of [directorySource(repo), commitSource(repo, "HEAD")]) {
    const paths = await source.list(".factory");
    assert.ok(paths.includes(".factory/factory.yaml"));
    assert.ok(!paths.some((p) => p.includes("link")), paths.join(" "));
    for (const path of [".factory/stages/link.md", "AGENTS.md", "docs/up/outside.md", "docs", "none"]) {
      assert.equal(await source.read(path), undefined, path);
    }
    assert.equal(await source.read("outside.md"), "secret\n");
    assert.deepEqual(await source.list("none"), []);
  }
});

test("a symlinked .factory is not read", async (t) => {
  const repo = await repository(t);
  const other = await mkdtemp(join(tmpdir(), "churn-definition-"));
  t.after(() => rm(other, { recursive: true, force: true }));
  await symlink(join(repo, ".factory"), join(other, ".factory"));
  assert.deepEqual(await directorySource(other).list(".factory"), []);
});

test("a commit loads as it was committed, whatever the working copy says", async (t) => {
  const repo = await repository(t);
  commit(repo);
  const committed = await loadDefinition(commitSource(repo, "HEAD"));
  const working = await loadDefinition(directorySource(repo));
  assert.ok(committed.ok && working.ok);
  assert.equal(committed.hash, working.hash);

  await writeFile(join(repo, ".factory/stages/plan.md"), "Changed.\n");
  const after = await loadDefinition(commitSource(repo, "HEAD"));
  assert.ok(after.ok);
  assert.equal(after.hash, committed.hash);
});

test("a merge target that is not the default branch is rejected", async (t) => {
  const repo = await repository(t);
  commit(repo);
  execFileSync("git", ["-C", repo, "branch", "-m", "trunk"]);
  for (const source of [directorySource(repo), commitSource(repo, "HEAD")]) {
    const result = await loadDefinition(source);
    assert.equal(result.ok, false);
    assert.match(result.problems.map((p) => p.message).join(), /only the default branch[^]*"trunk", not "main"/);
  }
});
