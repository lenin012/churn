import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { findBacklogEntry, parseBacklog, readBacklogSnapshot, validateBacklogPath, type BacklogSnapshot } from "../../src/backlog.ts";
import { curateList, persistBacklogRequest, requestList } from "../../src/curate.ts";
import { createRequest, openDb, requestById, requestRows } from "../../src/db.ts";

const commit = "a".repeat(40);
const blob = "b".repeat(40);
const text = "# Backlog\r\nIntroduction.\r\n\r\n## Product\r\nIntro.\r\n### Small\r\n1. **First `item`.** Detail.\r\n   - reason\r\n\r\n     continuation\r\n\r\n2. **Second.** Next.\r\n\r\n### Large\r\n1. **Third.** More.\r\n\r\n## This repository\r\n### Small\r\n1. **Fourth.** Here.\r\n\r\n## Parked by the owner\r\n- Waiting.\r\n";
const snapshot: BacklogSnapshot = { path: "docs/backlog.md", commit, text };
const root = mkdtempSync(join(tmpdir(), "churn-backlog-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("import persists exact external text and source without changing listings", () => {
  const path = join(root, "churn.sqlite");
  const first = openDb(path);
  const id = persistBacklogRequest(first, "/repo", snapshot, "product:first-item");
  const plain = createRequest(first, { repo: "/repo", text: "ordinary" });
  first.close();
  const db = openDb(path);
  assert.deepEqual(requestById(db, id), {
    requestId: id, repo: "/repo", text: "1. **First `item`.** Detail.\r\n   - reason\r\n\r\n     continuation",
    state: "running", origin: "external", assumeDefaults: false,
    backlogSource: { path: "docs/backlog.md", ref: "product:first-item", commit },
  });
  assert.equal("backlogSource" in requestById(db, plain), false);
  const rows = requestRows(db);
  assert.deepEqual(rows.find((row) => row.requestId === id)?.backlogSource, { path: snapshot.path, ref: "product:first-item", commit });
  assert.equal("backlogSource" in rows.find((row) => row.requestId === plain)!, false);
  assert.ok(requestList(requestRows(db)).every((row) => !("backlogSource" in row)));
  db.close();
  const keys = ["CHURN_STATE_DIR", "CHURN_CONFIG_DIR", "HC_SESSION"] as const;
  const previous = keys.map((key) => process.env[key]);
  const log = console.log;
  try {
    process.env.CHURN_STATE_DIR = root;
    process.env.CHURN_CONFIG_DIR = join(root, "config");
    process.env.HC_SESSION = "backlog-test";
    let output = "";
    console.log = (message) => { output = String(message); };
    curateList({ request: id });
    assert.deepEqual(JSON.parse(output).backlogSource, { path: snapshot.path, ref: "product:first-item", commit });
    curateList({ request: plain });
    assert.equal("backlogSource" in JSON.parse(output), false);
  } finally {
    console.log = log;
    keys.forEach((key, index) => {
      const value = previous[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  }
});

test("invalid imports do not create requests", () => {
  const db = openDb(join(root, "invalid.sqlite"));
  createRequest(db, { repo: "/repo", text: "existing" });
  for (const [input, ref] of [
    [{ ...snapshot, path: "../backlog.md" }, "product:first-item"],
    [{ ...snapshot, text: "## Product\n1. missing title\n" }, "product:first-item"],
    [{ ...snapshot, text: "## Product\n1. **Same!**\n2. **Same?**\n" }, "product:same"],
    [snapshot, "missing"],
  ] as const) {
    assert.throws(() => persistBacklogRequest(db, "/repo", input, ref));
    assert.equal(requestRows(db).length, 1);
  }
  db.close();
});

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

test("numbered introductions and fenced examples do not create entries or sections", () => {
  const input = { ...snapshot, text: [
    "1. **Introduction** valid looking", "2) malformed introduction", "```md", "## Fake", "1. **Fake**", "```",
    "## Real Section", "1. **Before**", "   detail", "~~~example", "## False Section", "2) malformed",
    "~~", "```", "~~~ trailing text", "3. **Still fenced**", "~~~~  ",
    "2. **Colon title**: description", "   first", "", "   second", "", "### Group", "3. **Last**",
  ].join("\n") };
  const entries = parseBacklog(input);
  assert.deepEqual(entries.map((entry) => entry.ref), ["real-section:before", "real-section:colon-title", "real-section:last"]);
  assert.equal(entries[0]!.markdown, "1. **Before**\n   detail");
  const markdown = "2. **Colon title**: description\n   first\n\n   second";
  assert.equal(entries[1]!.markdown, markdown);
  const db = openDb(join(root, "colon.sqlite"));
  const id = persistBacklogRequest(db, "/repo", input, "real-section:colon-title");
  const stored = requestById(db, id);
  assert.equal(stored.text, markdown);
  assert.deepEqual(stored.backlogSource, { path: input.path, ref: "real-section:colon-title", commit });
  db.close();
  assert.throws(() => parseBacklog({ ...input, text: `${input.text}\n4) malformed` }), /docs\/backlog\.md:25: malformed backlog entry/);
});

test("a backtick inline span does not open a fence", () => {
  const entries = parseBacklog({ ...snapshot, text: "## Product\n```example```\n1. **Ship**" });
  assert.deepEqual(entries.map((entry) => entry.ref), ["product:ship"]);
});

test("malformed entries, empty slugs and collisions identify their locations", () => {
  assert.throws(() => parseBacklog({ ...snapshot, text: "## Product\n1. missing title\n" }), /docs\/backlog.md:2.*malformed/);
  assert.throws(() => parseBacklog({ ...snapshot, text: "## !!!\n1. **Title**\n" }), /:2.*empty/);
  assert.throws(() => parseBacklog({ ...snapshot, text: "## Product\n1. **Same!**\n2. **Same?**\n" }), /:2 and docs\/backlog.md:3.*duplicate/);
  assert.throws(() => parseBacklog({ ...snapshot, text: "## Product\n1. **First.**\n##\n2. **Second.**\n" }), /:4.*empty/);
});

test("standalone blocks end entries while indented continuations retain interior blanks", () => {
  const entries = parseBacklog({ ...snapshot, text: "## Product\n1. **First.**\n   detail\n\n   continuation\n\nThis paragraph introduces the next group.\n\n### Next\n2. **Second.**\n" });
  assert.equal(entries[0]!.markdown, "1. **First.**\n   detail\n\n   continuation");
  assert.equal(entries[1]!.ref, "product:second");
  const paragraph = parseBacklog({ ...snapshot, text: "## Product\n1. **First.**\n\nThis paragraph introduces the next group.\n\n### Next\n2. **Second.**\n" });
  assert.equal(paragraph[0]!.markdown, "1. **First.**");
  const quote = parseBacklog({ ...snapshot, text: "## Product\n1. **First.**\n> Context for the next group.\n### Next\n2. **Second.**\n" });
  assert.deepEqual(quote.map((entry) => entry.markdown), ["1. **First.**", "2. **Second.**"]);
  for (const rule of ["* * *", "---", "___", "*  *  *  "]) {
    const separated = parseBacklog({ ...snapshot, text: `## Product\n1. **First.**\n${rule}\n2. **Second.**\n` });
    assert.deepEqual(separated.map((entry) => entry.markdown), ["1. **First.**", "2. **Second.**"]);
  }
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
    assert.equal(options.env.GIT_NO_REPLACE_OBJECTS, "1");
    if (args.includes("rev-parse")) return Buffer.from(`${commit}\n`);
    if (args.includes("ls-tree")) return Buffer.from(`100644 blob ${blob}\tdocs/backlog.md\0`);
    return Buffer.from(text);
  };
  assert.deepEqual(readBacklogSnapshot("/linked", "docs/backlog.md", git, () => "/main"), snapshot);
  assert.equal(calls.filter((args) => args.includes("rev-parse")).length, 1);
  assert.deepEqual(calls[1], ["-C", "/main", "--literal-pathspecs", "ls-tree", "-z", commit, "--", "docs/backlog.md"]);
  assert.deepEqual(calls[2], ["-C", "/main", "cat-file", "blob", blob]);
});

test("snapshot reports missing and non-regular paths and unreadable blobs", () => {
  for (const [tree, error] of [["", /missing/], [`040000 tree ${blob}\tdocs/backlog.md\0`, /directory/], [`120000 blob ${blob}\tdocs/backlog.md\0`, /symlink/], [`160000 commit ${blob}\tdocs/backlog.md\0`, /submodule/], [`100644 blob ${blob}\tdocs/backlog.md\0`, /cannot read committed blob/]] as const) {
    const git = (args: string[]) => {
      if (args.includes("rev-parse")) return Buffer.from(commit);
      if (args.includes("ls-tree")) return Buffer.from(tree);
      throw new Error("missing blob");
    };
    assert.throws(() => readBacklogSnapshot("/repo", "docs/backlog.md", git, () => "/repo"), (err: Error) => error.test(err.message) && err.message.includes("docs/backlog.md"));
  }
});

test("snapshot rejects invalid UTF-8 in committed blobs", () => {
  const git = (args: string[]) => {
    if (args.includes("rev-parse")) return Buffer.from(commit);
    if (args.includes("ls-tree")) return Buffer.from(`100644 blob ${blob}\tdocs/backlog.md\0`);
    return Buffer.concat([Buffer.from("## Product\n1. **First.** "), Buffer.from([0xff])]);
  };
  assert.throws(() => readBacklogSnapshot("/repo", "docs/backlog.md", git, () => "/repo"), /cannot read committed blob.*docs\/backlog.md/);
});
