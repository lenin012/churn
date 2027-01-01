// Which repositories an installation with a side admits.
import { CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, configure, git, makeRepo, repo, root, terminals } from "../env.ts";
import assert from "node:assert/strict";
import { existsSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { admission } from "../../src/admission.ts";
import { foremanFactory } from "../foreman-factory.ts";

makeRepo(foremanFactory());

const copy = join(root, "copy");
git(root, "clone", "-q", repo, copy);

const sided = (accounts = "personal", factory = repo) =>
  configure(`side: personal\nfactories: [{ path: ${factory} }]\ntrees: [{ path: ${root}, accounts: [${accounts}] }]\n`);

/** `outbox --repo` loads the factory and, when admitted, changes nothing. */
const outbox = (of: string) => churn(["outbox", "--json", "--repo", of]);

test("an unregistered copy is refused before anything is made", async () => {
  sided();
  const file = join(root, "text.md");
  writeFileSync(file, "text\n");
  const commands = [
    ["order", "--title", "a title", "--goal-file", file, "--repo", copy],
    ["curate", "new", "--text-file", file, "--repo", copy],
    ["start", "implementer", "--brief", file, "--order", "x", "--repo", copy],
    ["move-state", "--repo", copy],
    ["outbox", "--json", "--repo", copy],
  ];
  for (const args of commands) {
    const result = churn(args);
    assert.equal(result.status, 1, args.join(" "));
    assert.ok(result.stderr.includes(`Add "- path: ${copy}" under factories:`), result.stderr);
  }
  assert.ok(!existsSync(CHURN_STATE_DIR!));
  assert.equal(git(copy, "worktree", "list").split("\n").length, 1);
  assert.deepEqual(await terminals(), []);
});

test("outside every tree and an excluded account each give their reason", () => {
  configure(`side: personal\nfactories: [{ path: ${repo} }]\n`);
  const outside = outbox(repo);
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /is outside every tree of this personal installation\. Add a trees: entry/);

  sided("work");
  const excluded = outbox(repo);
  assert.equal(excluded.status, 1);
  assert.match(excluded.stderr, /allows: work\. Name an allowed account/);
});

test("a symlink alias and a linked worktree of an admitted checkout work", async () => {
  const alias = join(root, "alias");
  symlinkSync(repo, alias);
  const linked = join(root, "linked");
  git(repo, "worktree", "add", "-q", "-b", "linked", linked);
  for (const registered of [repo, alias]) {
    sided("personal", registered);
    assert.equal(await admission(alias), undefined, registered);
    for (const repositoryPath of [repo, alias, linked]) {
      const result = outbox(repositoryPath);
      assert.equal(result.status, 0, result.stderr);
    }
  }
});

test("without a side, an unregistered repository works", () => {
  configure();
  const result = outbox(copy);
  assert.equal(result.status, 0, result.stderr);
});

test("a config that does not load is not quoted", async () => {
  writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), "secrets: { key: MARKER-1234 }\nside: [MARKER-1234\n");
  const refusal = await admission(repo);
  assert.equal(refusal?.kind, "config");
  assert.ok(!JSON.stringify(refusal).includes("MARKER-1234"), JSON.stringify(refusal));
});
