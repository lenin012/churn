import assert from "node:assert/strict";
import { test } from "node:test";
import { findBacklogEntry, parseBacklog, readBacklogSnapshot, validateBacklogPath, type BacklogSnapshot } from "../../src/backlog.ts";

const commit = "a".repeat(40);
const blob = "b".repeat(40);
const text = "# Backlog\r\nIntroduction.\r\n\r\n## Product\r\nIntro.\r\n### Small\r\n1. **First `item`.** Detail.\r\n   - reason\r\n\r\n     continuation\r\n\r\n2. **Second.** Next.\r\n\r\n### Large\r\n1. **Third.** More.\r\n\r\n## This repository\r\n### Small\r\n1. **Fourth.** Here.\r\n\r\n## Parked by the owner\r\n- Waiting.\r\n";
const snapshot: BacklogSnapshot = { path: "docs/backlog.md", commit, text };

test("entries retain their order, title and exact interior Markdown", () => {
  const entries = parseBacklog(snapshot);
  assert.deepEqual(entries.map((entry) => entry.ref), ["product:first-item", "product:second", "product:third", "this-repository:fourth"]);
  assert.equal(entries[0]!.title, "First `item`.");
  assert.equal(entries[0]!.markdown, "1. **First `item`.** Detail.\r\n   - reason\r\n\r\n     continuation");
  assert.equal(findBacklogEntry(snapshot, "product:third").markdown, "1. **Third.** More.");
  assert.deepEqual(parseBacklog({ ...snapshot, text: text.replace("1. **First", "97. **First") }).map((entry) => entry.ref), entries.map((entry) => entry.ref));
  assert.equal(parseBacklog({ ...snapshot, text: text.replace("First `item`", "Renamed") })[0]!.ref, "product:renamed");
  assert.throws(() => findBacklogEntry(snapshot, "missing"), /backlog list/);
});

test("malformed entries, empty slugs and collisions identify their locations", () => {
  assert.throws(() => parseBacklog({ ...snapshot, text: "## Product\n1. missing title\n" }), /docs\/backlog.md:2.*malformed/);
  assert.throws(() => parseBacklog({ ...snapshot, text: "## !!!\n1. **Title**\n" }), /:2.*empty/);
  assert.throws(() => parseBacklog({ ...snapshot, text: "## Product\n1. **Same!**\n2. **Same?**\n" }), /:2 and docs\/backlog.md:3.*duplicate/);
});

test("paths are literal repository-relative paths", () => {
  for (const path of ["", "/absolute", "C:drive", "a\\b", "a//b", "a/../b", "./a", "a\nb", ":(glob)x", "a~1", "a^b", "a*b", "a?b", "a[b]"]) {
    assert.throws(() => validateBacklogPath(path), /invalid backlog path/);
  }
  validateBacklogPath("docs/plan/BACKLOG.md");
});

test("snapshot reads one pinned commit with lazy fetch disabled", () => {
  const calls: string[][] = [];
  const git = (args: string[], options: { env: NodeJS.ProcessEnv }) => {
    calls.push(args);
    assert.equal(options.env.GIT_NO_LAZY_FETCH, "1");
    if (args.includes("rev-parse")) return `${commit}\n`;
    if (args.includes("ls-tree")) return `100644 blob ${blob}\tdocs/backlog.md\0`;
    return text;
  };
  assert.deepEqual(readBacklogSnapshot("/linked", "docs/backlog.md", git, () => "/main"), snapshot);
  assert.equal(calls.filter((args) => args.includes("rev-parse")).length, 1);
  assert.deepEqual(calls[1], ["-C", "/main", "--literal-pathspecs", "ls-tree", "-z", commit, "--", "docs/backlog.md"]);
  assert.deepEqual(calls[2], ["-C", "/main", "cat-file", "blob", blob]);
});

test("snapshot reports missing and non-regular paths and unreadable blobs", () => {
  for (const [tree, error] of [["", /missing/], [`040000 tree ${blob}\tdocs/backlog.md\0`, /directory/], [`120000 blob ${blob}\tdocs/backlog.md\0`, /symlink/], [`160000 commit ${blob}\tdocs/backlog.md\0`, /submodule/], [`100644 blob ${blob}\tdocs/backlog.md\0`, /cannot read committed blob/]] as const) {
    const git = (args: string[]) => {
      if (args.includes("rev-parse")) return commit;
      if (args.includes("ls-tree")) return tree;
      throw new Error("missing blob");
    };
    assert.throws(() => readBacklogSnapshot("/repo", "docs/backlog.md", git, () => "/repo"), (err: Error) => error.test(err.message) && err.message.includes("docs/backlog.md"));
  }
});
