// The rules orders-16 to orders-30 of docs/rules-catalogue.md: what a worker's checks prove and what it may run, how the
// owner retires a task and cancels an order, and a request from its origin to its Hand in.
import { foreman, someFiles } from "./landing-16-30-fixtures.ts";
import {
  agents, churn, curating, featureOf, orderOf, refusal, sliceOf, terminals, working,
} from "./orders-16-30-fixtures.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { LaneDefinitionDraft, OrderDraft, Rules } from "../../src/draft.ts";

const { commands, forSeeds, live, newPid, printed } = await import("./project.ts");
const {
  addAnswer, addInput, addTask, claimTask, createRequest, discardRequest, failRequest, finishAttempt, finishRequest,
  locked, mergeRefusal, orderById, recordResult, requestById, requestEntries, setMerged, setRunner,
} = await import("../../src/db.ts");
const { passOrRun } = await import("../../src/checks.ts");
const { curateAnswer, curateHandIn, curateList, curateNew, handInDraft, startRun } = await import("../../src/curate.ts");
const { groundFeature, groundOrder } = await import("../../src/draft.ts");
const { cancel, retire } = await import("../../src/order.ts");
const { rm } = await import("../../src/rm.ts");

type Working = ReturnType<typeof working>;
type Curating = ReturnType<typeof curating>;

const checks = { typecheck: { level: "station" }, test: { level: "station" }, slow: { level: "full" } } as const;
const names = Object.keys(checks);

for (const layered of [false, true]) {
  const how = layered ? "with" : "without";

  test(`orders-16 a reviewer whose task names checks can run none of them, ${how} layered checks`, async (t) => {
    const l = working(t, { checks, layered, review: true });
    l.work();
    const id = await l.launch("reviewer", names);
    for (const name of [undefined, ...names]) {
      await assert.rejects(l.check(id, name), /the task of this attempt has no checks/);
    }
    assert.deepEqual(l.checks(), []);
  });

  test(`orders-17 a tester-fixer does not start without a typecheck, ${how} layered checks`, async (t) => {
    const l = working(t, { checks, layered });
    for (const given of [[], ["test", "slow"]]) {
      await assert.rejects(l.launch("tester-fixer", given), /a verifier needs the check "typecheck"/);
      const [last] = l.all("SELECT result, terminal FROM attempts ORDER BY rowid DESC LIMIT 1");
      assert.deepEqual(last, { result: "not_started", terminal: null });
    }
  });

  test(`orders-17 the end of a tester-fixer proves only the typecheck, whatever its checks showed, ${how} layered checks`, async (t) => {
    const l = working(t, { checks, layered });
    const id = await l.launch("tester-fixer", names);
    l.git.failing.add("slow");
    const checked = await l.check(id);
    assert.deepEqual([checked.code, checked.ran], [1, names]);
    assert.deepEqual(await l.finish(id), { ran: [], task: "passed", proofs: [["typecheck", true]] });
  });
}

test("orders-17 a tester-fixer whose typecheck fails at its end does not pass", async (t) => {
  const l = working(t, { checks });
  const id = await l.launch("tester-fixer", names);
  l.git.failing.add("typecheck");
  assert.deepEqual(await l.finish(id), { ran: ["typecheck"], task: "failed", proofs: [["typecheck", false]] });
});

test("orders-17 in an order for a patch of the project home, a tester-fixer starts without a typecheck", async (t) => {
  const l = working(t, {}, { home: { checks }, homePatch: true });
  const id = await l.launch("tester-fixer", ["test"]);
  assert.equal(l.all("SELECT terminal FROM attempts WHERE attempt_id = ?", id)[0]!.terminal, "t1");
  await assert.rejects(l.check(id), /the task of this attempt has no checks/);
});

test("orders-18 a pass is used again only on the tree that it was on", async (t) => {
  const l = working(t, { checks: { lint: {} } });
  const id = await l.launch("spiker", ["lint"]);
  const first = l.git.at("HEAD");
  assert.deepEqual((await l.check(id)).ran, ["lint"]);
  assert.deepEqual((await l.check(id)).ran, []);
  l.git.commit("churn/a", { "a.txt": "b" });
  assert.deepEqual((await l.check(id)).ran, ["lint"]);
  l.git.refs.set("churn/a", first);
  assert.deepEqual((await l.check(id)).ran, []);
});

test("orders-18 the end of an attempt takes the worker's pass for its proof, and runs a changed tree again", async (t) => {
  for (const changed of [false, true]) {
    const l = working(t, { checks: { lint: {} } });
    const id = await l.launch("spiker", ["lint"]);
    await l.check(id);
    if (changed) l.git.commit("churn/a", { "a.txt": "b" });
    assert.deepEqual(await l.finish(id), { ran: changed ? ["lint"] : [], task: "passed", proofs: [["lint", true]] });
  }
});

test("orders-18 attempt completion stops at a check that edits tracked files", async (t) => {
  const l = working(t, { checks: { first: {}, rewrite: {}, later: {} } });
  const id = await l.launch("spiker", ["first", "rewrite", "later"]);
  const real = l.git.useRealGit();
  const tree = real("rev-parse", "HEAD^{tree}");
  const dispatch = l.git.git.bind(l.git);
  l.git.git = (args, options) => args.includes("rev-parse") && args.at(-1)?.endsWith("^{tree}")
    ? tree : dispatch(args, options);
  l.git.on.checking = () => {
    if (l.git.ran.at(-1)?.check === "rewrite") writeFileSync(join(l.git.worktree, "a.txt"), "edited");
  };
  assert.deepEqual(await l.finish(id), { ran: ["first", "rewrite"], task: "failed", proofs: [["first", true]] });
  assert.equal(l.failure(id), 'Check "rewrite" changed tracked files ("a.txt"). Checks must not edit tracked files.');
  assert.equal(readFileSync(join(l.git.worktree, "a.txt"), "utf8"), "edited");
  assert.deepEqual(l.passes(), ["first"]);
});

test("orders-18 attempt completion refuses a returned commit that is not the worktree head", async (t) => {
  for (const cached of [false, true]) {
    const l = working(t, { checks: { lint: {} } });
    const id = await l.launch("spiker", ["lint"]);
    if (cached) await l.check(id);
    const dispatch = l.git.git.bind(l.git);
    l.git.git = (args, options) => args.includes("rev-parse") && args.at(-1) === "HEAD"
      ? `${l.git.at("main")}\n` : dispatch(args, options);
    assert.deepEqual(await l.finish(id), { ran: [], task: "failed", proofs: [] });
    assert.match(l.failure(id)!, /the check input could not be verified at/);
  }
});

test("orders-18 attempt completion refuses proof when a check leaves an untracked input", async (t) => {
  const l = working(t, { checks: { lint: {}, later: {} } });
  const id = await l.launch("spiker", ["lint", "later"]);
  const real = l.git.useRealGit();
  const tree = real("rev-parse", "HEAD^{tree}");
  const dispatch = l.git.git.bind(l.git);
  l.git.git = (args, options) => args.includes("rev-parse") && args.at(-1)?.endsWith("^{tree}")
    ? tree : dispatch(args, options);
  l.git.on.checking = () => writeFileSync(join(l.git.worktree, "loose.txt"), "new");
  assert.deepEqual(await l.finish(id), { ran: ["lint"], task: "failed", proofs: [] });
  assert.match(l.failure(id)!, /the check input could not be verified at/);
});

/** Asks for a pass of the check on the worktree as it is, or on `tree`, and gives the commands that ran. */
async function asked(l: Working, id: string, check: { run: string; runFiles?: { run: string; files: string } },
  { files, tree = l.git.at("HEAD") }: { files?: string[]; tree?: string } = {}) {
  const before = l.git.ran.length;
  const runDir = l.paths.attempt(id);
  await passOrRun(l.db, id, { name: "test", required: false, timeoutMinutes: 1, level: "station", ...check } as Parameters<typeof passOrRun>[2],
    { worktree: l.git.worktree, runDir, tree, logDir: join(runDir, "checks"), env: {}, files, quiet: true });
  return l.git.ran.slice(before).map((ran) => ran.check);
}

test("orders-18 a pass is no proof for another command, of a whole check or of a file", async (t) => {
  const l = working(t);
  const id = await l.launch("spiker", []);
  assert.deepEqual(await asked(l, id, { run: "test" }), ["test"]);
  assert.deepEqual(await asked(l, id, { run: "test --all" }), ["test --all"]);
  assert.deepEqual(await asked(l, id, { run: "test" }), []);

  const files = ["a.txt"];
  const on = (run: string) => asked(l, id, { run: "test", runFiles: { run, files: "*.txt" } }, { files });
  assert.deepEqual(await on("one"), ["one a.txt"]);
  assert.deepEqual(await on("two"), ["two a.txt"]);
  assert.deepEqual(await on("one"), []);
});

test("orders-18 a failure is run again on the same tree until it passes", async (t) => {
  const l = working(t, { checks: { lint: {} } });
  const id = await l.launch("spiker", ["lint"]);
  l.git.failing.add("lint");
  for (let i = 0; i < 2; i++) {
    const { code, ran } = await l.check(id);
    assert.deepEqual([code, ran, l.passes()], [1, ["lint"], []]);
  }
  l.git.failing.clear();
  assert.deepEqual((await l.check(id)).ran, ["lint"]);
  assert.deepEqual((await l.check(id)).ran, []);
});

test("orders-18 tracked edits fail the check before the next invocation", async (t) => {
  for (const failing of [false, true]) {
    const l = working(t, { checks: { lint: {}, next: {} } }, { change: { "b.txt": "original" } });
    const id = await l.launch("spiker", ["lint", "next"]);
    const git = l.git.useRealGit();
    const file = (path: string, text: string) => writeFileSync(join(l.git.worktree, path), text);
    file("a.txt", "already dirty");
    if (failing) l.git.failing.add("lint");
    l.git.on.checking = () => {
      file("a.txt", "changed again");
      file("b.txt", "staged only");
      git("add", "a.txt", "b.txt");
      file("a.txt", "unstaged too");
    };
    const result = await l.check(id);
    assert.deepEqual([result.code, result.ran, l.passes()], [1, ["lint"], []]);
    assert.match(result.output, /Check "lint" changed tracked files \("a\.txt", "b\.txt"\)\. Checks must not edit tracked files\./);
    assert.match(result.output, /not run: next/);
  }
});

test("orders-18 detects raw edits and preserves unusual tracked paths in the diagnostic", async (t) => {
  for (const kind of ["conversion", "long", "nested", "bom"] as const) {
    const l = working(t, { checks: { lint: {}, next: {} } });
    const id = await l.launch("spiker", ["lint", "next"]);
    const git = l.git.useRealGit();
    const name = kind === "long" ? `${"x".repeat(220)}.txt` : kind === "bom" ? "\ufeffa.txt" : "a.txt";
    const path = join(l.git.worktree, name);
    if (kind === "conversion") writeFileSync(join(l.git.worktree, ".gitattributes"), "*.txt text eol=lf\n");
    writeFileSync(path, "before\n");
    git("add", "-A");
    l.git.on.checking = () => {
      writeFileSync(path, kind === "conversion" ? "before\r\n" : "after\n");
      if (kind === "nested") git("init", "-q", "nested");
    };
    const result = await l.check(id);
    assert.deepEqual([result.code, result.ran, l.passes()], [1, ["lint"], []], kind);
    const shown = kind === "bom" ? '"\\ufeffa.txt"' : JSON.stringify(name);
    assert.ok(result.output.includes(`Check "lint" changed tracked files (${shown}). Checks must not edit tracked files.`));
  }
});

test("orders-18 reports tracked paths with non-UTF-8 bytes", async (t) => {
  const l = working(t, { checks: { lint: {}, next: {} } });
  const id = await l.launch("spiker", ["lint", "next"]);
  const git = l.git.useRealGit();
  const path = Buffer.concat([Buffer.from(`${l.git.worktree}/bad-`), Buffer.from([255])]);
  try {
    writeFileSync(path, "before\n");
  } catch (error) {
    if (["EINVAL", "EILSEQ"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      t.skip("filesystem rejects non-UTF-8 filenames");
      return;
    }
    throw error;
  }
  git("add", "-A");
  l.git.on.checking = () => writeFileSync(path, "after\n");
  const result = await l.check(id);
  assert.deepEqual([result.code, result.ran, l.passes()], [1, ["lint"], []]);
  assert.ok(result.output.includes('Check "lint" changed tracked files ("bad-\\xff"). Checks must not edit tracked files.'));
});

test("orders-18 detects an unstaged submodule checkout change", async (t) => {
  const l = working(t, { checks: { lint: {}, next: {} } });
  const id = await l.launch("spiker", ["lint", "next"]);
  const git = l.git.useRealGit();
  git("init", "-q", "sub");
  git("-C", "sub", "config", "commit.gpgsign", "false");
  writeFileSync(join(l.git.worktree, "sub", "file"), "first");
  git("-C", "sub", "add", "file");
  git("-C", "sub", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "first");
  const first = git("-C", "sub", "rev-parse", "HEAD").trim();
  writeFileSync(join(l.git.worktree, "sub", "file"), "second");
  git("-C", "sub", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qam", "second");
  git("add", "sub");
  l.git.on.checking = () => { git("-C", "sub", "checkout", "-q", first); };
  const result = await l.check(id);
  assert.deepEqual([result.code, result.ran, l.passes()], [1, ["lint"], []]);
  assert.ok(result.output.includes('Check "lint" changed tracked files ("sub"). Checks must not edit tracked files.'));
});

test("orders-18 detects a submodule checkout change at a non-UTF-8 path", async (t) => {
  const l = working(t, { checks: { lint: {}, next: {} } });
  const id = await l.launch("spiker", ["lint", "next"]);
  const git = l.git.useRealGit();
  const sub = join(l.git.worktree, "sub");
  const raw = Buffer.concat([Buffer.from(`${l.git.worktree}/sub-`), Buffer.from([255])]);
  git("init", "-q", "sub");
  git("-C", "sub", "config", "commit.gpgsign", "false");
  writeFileSync(join(sub, "file"), "first");
  git("-C", "sub", "add", "file");
  git("-C", "sub", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "first");
  const first = git("-C", "sub", "rev-parse", "HEAD").trim();
  writeFileSync(join(sub, "file"), "second");
  git("-C", "sub", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qam", "second");
  try {
    renameSync(sub, raw);
  } catch (error) {
    if (["EINVAL", "EILSEQ"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      t.skip("filesystem rejects non-UTF-8 filenames");
      return;
    }
    throw error;
  }
  git("add", "-A");
  l.git.on.checking = () => {
    renameSync(raw, sub);
    try { git("-C", "sub", "checkout", "-q", first); }
    finally { renameSync(sub, raw); }
  };
  const result = await l.check(id);
  assert.deepEqual([result.code, result.ran, l.passes()], [1, ["lint"], []]);
  assert.ok(result.output.includes('Check "lint" changed tracked files ("sub-\\xff"). Checks must not edit tracked files.'));
});

test("orders-18 loose and ignored files do not trigger tracked-edit failures", async (t) => {
  for (const ignored of [false, true]) {
    const l = working(t, { checks: { lint: {} } });
    const id = await l.launch("spiker", ["lint"]);
    const git = l.git.useRealGit();
    if (ignored) {
      writeFileSync(join(l.git.worktree, ".gitignore"), "loose.txt\n");
      git("add", ".gitignore");
    }
    l.git.on.checking = () => writeFileSync(join(l.git.worktree, "loose.txt"), "new");
    const result = await l.check(id);
    assert.equal(result.code, 0);
    assert.doesNotMatch(result.output, /changed tracked files/);
    assert.deepEqual(l.passes(), ignored ? ["lint"] : []);
  }
});

test("orders-18 a check run on other files than it was asked for leaves no pass", async (t) => {
  const l = working(t, { checks: { lint: {} } });
  const id = await l.launch("spiker", ["lint"]);
  const before = l.git.at("HEAD");
  l.git.commit("churn/a", { "made.txt": "by the check" });
  // The worktree has moved on from the tree that is asked for.
  await asked(l, id, { run: "test" }, { tree: before });
  assert.deepEqual(l.passes(), []);

  l.git.refs.set("churn/a", before);
  assert.deepEqual((await l.check(id)).ran, ["lint"]);
  assert.deepEqual(l.passes(), ["lint"]);
});

test("orders-19 passes of every file of a check prove those files, and the merge still runs the whole check", async (t) => {
  const l = working(t, { checks: { test: someFiles("test") } },
    { change: { "cases/new.txt": "n" }, main: { "cases/old.txt": "o" } });
  const id = await l.launch("spiker", ["test"]);
  assert.deepEqual((await l.check(id, "test", ["cases/old.txt"])).ran, ["test-files cases/new.txt cases/old.txt"]);
  const files = ["test -- cases/new.txt", "test -- cases/old.txt"];
  assert.deepEqual(l.passes(), files);
  assert.deepEqual(await l.finish(id), { ran: [], task: "passed", proofs: files.map((name) => [name, true]) });
  assert.equal(l.all("SELECT 1 FROM proofs WHERE name = 'test'").length, 0);

  await l.merge("owner");
  assert.deepEqual(l.checks(), ["test"], printed.join("\n"));
  l.landed(l.git.at("churn/a"));
});

test("orders-19 a pass of a file is not found for the whole check, nor the other way round", async (t) => {
  const l = working(t);
  const id = await l.launch("spiker", []);
  // The same command, so that only the name tells them apart.
  const byFile = { run: "test", runFiles: { run: "test", files: "*.txt" } };
  assert.deepEqual(await asked(l, id, byFile, { files: ["a.txt"] }), ["test a.txt"]);
  assert.deepEqual(await asked(l, id, { run: "test" }), ["test"]);
  l.git.commit("churn/a", { "a.txt": "b" });
  assert.deepEqual(await asked(l, id, { run: "test" }), ["test"]);
  assert.deepEqual(await asked(l, id, byFile, { files: ["a.txt"] }), ["test a.txt"]);
  await assert.rejects(asked(l, id, byFile), /needs a selection of files/);
});

test("orders-20 a worker cannot name a file that its check does not take or its worktree does not have", async (t) => {
  const l = working(t, { checks: { test: someFiles("test"), lint: {} } }, {
    main: { "cases/old.txt": "o", "cases/[x].txt": "x", "cases/link.txt": "l", "cases/deep/a.txt": "d", "cases/gone.txt": "g" },
  });
  const id = await l.launch("spiker", ["test", "lint"]);
  l.git.commit("churn/a", { "cases/gone.txt": null });
  const link = join(l.git.worktree, "cases/link.txt");
  rmSync(link);
  symlinkSync("old.txt", link);

  const wrong = [
    "a.txt", "cases/deep/a.txt", "cases/none.txt", "cases/gone.txt", "cases", "cases/*.txt", "cases/[x].txt",
    "cases/link.txt", "./cases/old.txt", "../cases/old.txt", join(l.git.worktree, "cases/old.txt"), "--all",
  ];
  for (const file of wrong) {
    await assert.rejects(l.check(id, "test", ["cases/old.txt", file]), (error: Error) => {
      assert.ok(error.message.startsWith(`test cannot run ${JSON.stringify(file)}: `), error.message);
      return true;
    });
  }
  await assert.rejects(l.check(id, "lint", ["cases/old.txt"]), /lint takes no files/);
  // A refusal keeps none of the names.
  assert.ok(!existsSync(join(l.paths.attempt(id), "selected-files.json")));
  assert.deepEqual(l.checks(), []);
  assert.deepEqual((await l.check(id, "test", ["cases/old.txt"])).ran, ["test-files cases/old.txt"]);
});

test("orders-20 a file whose name begins as an option is never run", async (t) => {
  const checks = { test: { runFiles: { run: "test-files", files: "*.txt" } } };
  const l = working(t, { checks }, { main: { "-all.txt": "o", "all.txt": "o" } });
  const id = await l.launch("spiker", ["test"]);
  await assert.rejects(l.check(id, "test", ["-all.txt"]), /test cannot run "-all.txt"/);
  assert.deepEqual(l.checks(), []);
  assert.deepEqual((await l.check(id, "test", ["all.txt"])).ran, ["test-files a.txt all.txt"]);
});

test("orders-20 the picked files are those that the branch or the worktree adds or changes", async (t) => {
  const l = working(t, { checks: { test: someFiles("test") } }, {
    main: { "cases/changed.txt": "1", "cases/deleted.txt": "1", "cases/same.txt": "1", "cases/edited.txt": "1" },
    change: { "cases/added.txt": "2", "cases/changed.txt": "2", "cases/deleted.txt": null, "other.txt": "2" },
  });
  const id = await l.launch("spiker", ["test"]);
  // What main gets after the branch left it is not of the branch.
  l.git.commit("main", { "cases/later.txt": "3", "cases/same.txt": "3" });
  assert.deepEqual((await l.check(id)).ran, ["test-files cases/added.txt cases/changed.txt"]);
  l.uncommitted({ "cases/edited.txt": "4", "cases/untracked.txt": "4" });
  assert.deepEqual((await l.check(id)).ran,
    ["test-files cases/added.txt cases/changed.txt cases/edited.txt cases/untracked.txt"]);
});

const workerOnly = "a worker may run no churn command but `churn check` and `churn rm`";
/** What Churn itself runs in the background, which the usage does not show. */
const hidden = [
  "wake-run", "merge-run", "curate-run", "supervise-run", "grant-run", "delegate-run", "lead-run", "full-check-run",
  "release-info", "definition-info",
];

test("orders-21 the agent of a worker is marked, and a marked process may run only `churn check` and `churn rm`", async (t) => {
  const l = working(t, { checks: { lint: {} } });
  await l.finish(await l.launch("spiker", ["lint"]));
  assert.deepEqual(agents.map((env) => env.CHURN_WORKER), ["1"]);

  const { output } = await churn(["--help"]);
  const shown = [...output.matchAll(/^ {2}churn ([a-z-]+)/gm)].map((match) => match[1]!);
  assert.ok(shown.length > 20, output);
  const refused = [...new Set([...shown, ...hidden])].filter((command) => command !== "check" && command !== "rm");
  commands.length = 0;
  for (const args of [...refused.map((command) => [command]), [], ["unknown"], ["cancel", l.orderId, "--yes"], ["merge", l.orderId]]) {
    assert.deepEqual(await churn(args, { worker: true }), { code: 1, output: workerOnly }, args.join(" "));
  }
  assert.deepEqual([commands, orderById(l.db, l.orderId).state], [[], "open"]);

  // These get past the mark, to their own refusal.
  for (const args of [["check"], ["rm", "a.txt"]]) {
    const { output } = await churn(args, { worker: true });
    assert.equal(output, `\`churn ${args[0]}\` works only inside an attempt`);
  }
});

/** A worktree with files, folders and links, and one file beside it. */
async function removable(t: TestContext) {
  const l = working(t, {}, { change: { "a.txt": "a", "b.txt": "b", "dir/c.txt": "c" } });
  const id = await l.launch("spiker", []);
  const tree = l.git.worktree;
  const outside = join(l.dir, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "kept.txt"), "kept");
  for (const name of [".git", ".GIT"]) mkdirSync(join(tree, name), { recursive: true });
  writeFileSync(join(tree, ".git/config"), "kept");
  t.mock.method(process, "cwd", () => tree);
  return { ...l, id, tree, outside, rm: (path: string) => l.inAttempt(id, () => rm(path)) };
}

test("orders-22 `churn rm` deletes the one file that it names, tracked or not, and a link without its target", async (t) => {
  const l = await removable(t);
  writeFileSync(join(l.tree, "untracked.txt"), "u");
  symlinkSync("a.txt", join(l.tree, "link"));
  symlinkSync("nothing", join(l.tree, "dangling"));
  for (const path of ["dir/c.txt", "untracked.txt", "link", "dangling", join(l.tree, "b.txt")]) await l.rm(path);
  assert.deepEqual(["dir/c.txt", "untracked.txt", "b.txt"].filter((path) => existsSync(join(l.tree, path))), []);
  assert.equal(readFileSync(join(l.tree, "a.txt"), "utf8"), "a");
  assert.ok(existsSync(join(l.tree, "dir")));
  await assert.rejects(l.rm("link"), /it does not exist/);
  await assert.rejects(l.rm("dangling"), /it does not exist/);
});

test("orders-22 `churn rm` refuses a folder, Git's own files and all that is outside the worktree, and deletes nothing", async (t) => {
  const l = await removable(t);
  const { tree, outside } = l;
  symlinkSync(outside, join(tree, "way-out"));
  symlinkSync(join(outside, "kept.txt"), join(tree, "to-outside"));
  symlinkSync("loop", join(tree, "loop"));
  const refused: [path: string, why: RegExp][] = [
    ["dir", /it is a folder/],
    ["none.txt", /it does not exist/],
    ["none/a.txt", /it does not exist/],
    [".git/config", /it belongs to git/],
    [".GIT/config", /it belongs to git/],
    ["../outside/kept.txt", /it is outside the worktree/],
    [join(outside, "kept.txt"), /it is outside the worktree/],
    ["way-out/kept.txt", /it is outside the worktree/],
    ["to-outside", /it is a link that leads outside the worktree/],
    ["loop", /its links do not end/],
  ];
  for (const [path, why] of refused) await assert.rejects(l.rm(path), why, path);
  // Two paths are no `churn rm`.
  await l.inAttempt(l.id, () => churn(["rm", "a.txt", "b.txt"], { worker: true }));
  for (const path of ["a.txt", "b.txt", "dir/c.txt", ".git/config", "to-outside"]) assert.ok(existsSync(join(tree, path)), path);
  assert.equal(readFileSync(join(outside, "kept.txt"), "utf8"), "kept");
});

/** Ends an attempt of a new task of the role, which fails. */
function fails(l: Working, role: string) {
  const id = l.direct("a", role);
  recordResult(l.db, id, { result: "reported", outcome: "done", changedLines: 1, endedAt: new Date().toISOString() });
  finishAttempt(l.db, id, false);
}
const taskOf = (l: Working, n: number) =>
  l.all("SELECT state, retired_by FROM tasks WHERE order_id = ? AND n = CAST(? AS INTEGER)", l.orderId, String(n))[0];

for (const state of ["waiting", "failed"] as const) test(`orders-23 the owner retires a ${state} task without a later pass`, async (t) => {
  const l = working(t);
  if (state === "failed") fails(l, "implementer");
  else addTask(l.db, l.orderId, { role: "implementer", brief: "b", checks: [] });
  const event = addInput(l.db, l.orderId, "Go on.");
  l.db.prepare("INSERT INTO queued_starts (order_id, n, event_id, queued_at) VALUES (?, 1, ?, 'then')").run(l.orderId, event);
  l.db.prepare("INSERT INTO holds (order_id, held_by, at, released_at, resume) VALUES (?, 'owner', 'then', 'then', ?)")
    .run(l.orderId, JSON.stringify([{ attemptId: "a", n: 1, note: null, eventId: event }]));
  assert.equal(mergeRefusal(l.db, l.orderId, "owner"), `task 1 is ${state}`);
  await retire(l.orderId, 1, "No longer needed.");
  assert.deepEqual(taskOf(l, 1), { state, retired_by: "owner" });
  assert.equal(mergeRefusal(l.db, l.orderId, "owner"), undefined);
  assert.deepEqual(l.all("SELECT * FROM queued_starts"), []);
  assert.deepEqual(l.all("SELECT resume FROM holds"), [{ resume: "[]" }]);
  const inputs = l.all("SELECT payload FROM events WHERE kind = 'input' ORDER BY rowid");
  assert.match(inputs.at(-1)!.payload as string, new RegExp(`Task 1 is retired: No longer needed.*remains ${state}, counts as settled`));
  assert.deepEqual(l.start(l.orderId, addInput(l.db, l.orderId, "Again.")), { refused: "task 1 is retired" });
  await assert.rejects(retire(l.orderId, 1, "Again."), /task 1 is already retired/);
  if (state === "waiting") {
    const id = l.direct("a", "implementer");
    assert.deepEqual(taskOf(l, 1), { state: "waiting", retired_by: "owner" });
    assert.deepEqual(l.all("SELECT n FROM attempts JOIN tasks USING (task_id, order_id) WHERE attempt_id = ?", id), [{ n: 2 }]);
  }
});

test("orders-23 running and passed tasks and reviews cannot be retired", async (t) => {
  const l = working(t);
  fails(l, "reviewer");
  l.work();
  l.direct("a", "implementer");
  await assert.rejects(retire(l.orderId, 1, "Why."), /task 1 is a review/);
  await assert.rejects(retire(l.orderId, 2, "Why."), /task 2 is passed/);
  await assert.rejects(retire(l.orderId, 3, "Why."), /task 3 is running/);
  assert.equal(l.all("SELECT 1 FROM tasks WHERE retired_at IS NOT NULL").length, 0);
});

test("orders-23 the tester-fixer of a feature landing order cannot be retired", async (t) => {
  const l = working(t);
  addTask(l.db, l.orderId, { role: "tester-fixer", brief: "b", checks: [] });
  const request = createRequest(l.db, { repo: l.repo, text: "a feature" });
  l.db.prepare(`INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
    VALUES (?, ?, 'feature', 'feature', '{}', 'then', ?)`).run(request, l.repo, l.orderId);
  await assert.rejects(retire(l.orderId, 1, "Why."), /lands a feature/);
  assert.deepEqual(taskOf(l, 1), { state: "waiting", retired_by: null });
});

test("orders-23 neither a worker nor the foreman can retire a task", async (t) => {
  const l = working(t);
  fails(l, "implementer");
  l.work();
  const args = ["retire-task", l.orderId, "1", "--reason", "Superseded."];
  assert.deepEqual(await churn(args, { worker: true }), { code: 1, output: workerOnly });
  assert.deepEqual(taskOf(l, 1), { state: "failed", retired_by: null });

  let tools: string[] = [];
  foreman.acts = (given) => void (tools = given);
  addInput(l.db, l.orderId, "Go on.");
  await l.wake();
  assert.ok(tools.length > 0);
  assert.deepEqual(tools.filter((tool) => /retire/.test(tool)), []);

  // The owner's same command does.
  assert.equal((await churn(args)).code, 0);
  assert.deepEqual(taskOf(l, 1), { state: "failed", retired_by: "owner" });
});

test("orders-24 a cancel stops the running attempt and ends its terminal", async (t) => {
  const l = working(t);
  const id = await l.launch("spiker", []);
  const terminal = (address: string, attempt: string) =>
    ({ address, state: "live" as const, labels: { "churn.state": l.paths.root, "churn.attempt": attempt } });
  terminals.push(terminal("t1", id), terminal("t2", "other/spiker/1"));
  await cancel(l.orderId);
  assert.deepEqual(terminals.map(({ state }) => state), ["finished", "live"]);
  const [attempt] = l.all("SELECT result, stopped_by, ended_at IS NOT NULL AS ended FROM attempts WHERE attempt_id = ?", id);
  assert.deepEqual(attempt, { result: "stopped", stopped_by: "cancel", ended: 1 });
  assert.equal(orderById(l.db, l.orderId).state, "cancelled");
});

test("orders-24 a cancel removes the queued start, which then never starts", async (t) => {
  const l = working(t);
  const running = await l.launch("spiker", []);
  const { orderId, eventId } = l.withTask("queued");
  const claimed = claimTask(l.db, {
    orderId, n: 1, eventId: eventId!, starterPid: process.pid, attempts: 2, workers: 1, minutes: { implementer: 1 },
    lastRunDir: () => 0, runDir: l.paths.attempt,
  });
  assert.deepEqual([claimed, l.queued()], [{ queued: true }, [`${orderId}#1`]]);
  await cancel(orderId);
  assert.deepEqual([l.queued(), orderById(l.db, orderId).state], [[], "cancelled"]);
  // A worker is free now.
  commands.length = 0;
  await l.finish(running);
  assert.deepEqual(commands.filter((command) => command.includes(orderId)), []);
  assert.equal(l.attempts(orderId), 0);
});

test("orders-24 a merged order is not cancelled", async (t) => {
  const l = working(t);
  l.work();
  setMerged(l.db, l.orderId, "commit");
  for (const yes of [false, true]) await assert.rejects(cancel(l.orderId, { yes }), /work order t\/a is merged/);
  assert.deepEqual(l.all("SELECT state, merged_commit FROM orders WHERE order_id = ?", l.orderId),
    [{ state: "merged", merged_commit: "commit" }]);
});

const question = (fields: object = {}) => ({
  field: "scope.add", question: "Where does the test go?", kind: "placement", options: ["b.txt", "c.txt"], blocks: false, ...fields,
});
const stored = (order: OrderDraft) => ({ kind: "order" as const, order });
const requestOf = () => JSON.parse(printed.at(-1)!).request as string;

test("orders-25 a request keeps the origin that it was created with, from its first run to its Hand in", async (t) => {
  for (const origin of ["owner", "external"] as const) {
    const l = curating(t, { lanes: true });
    const external = origin === "external";
    const textFile = l.text("Change the answer.");
    const seen = (requestId: string) => assert.equal(requestById(l.db, requestId).origin, origin);
    await curateNew({ textFile, repo: l.repo, external, key: "k" });
    const requestId = requestOf();
    seen(requestId);
    // A repeat with the other origin changes nothing.
    await curateNew({ textFile, repo: l.repo, external: !external, key: "k" });
    assert.equal(requestOf(), requestId);
    seen(requestId);

    await l.curated(requestId, (call) => call("ask_owner", { questions: [question()] }));
    await curateAnswer(requestId, l.text("In b.txt."));
    seen(requestId);
    const drafted = await l.curated(requestId, (call) => call("propose_order", orderOf({ lane: "docs", lane_reason: "So." })));
    assert.equal(drafted.state, "drafted");
    seen(requestId);
    await curateHandIn(requestId);
    assert.equal(requestById(l.db, requestId).state, "handed_in");
    seen(requestId);
  }
});

test("orders-25 a request without a waiting draft is not handed in", async (t) => {
  const l = curating(t);
  const before = l.orders();
  const reach: [state: string, reach: (requestId: string) => void][] = [
    ["running", () => {}],
    ["asked", (id) => finishRequest(l.db, id, { kind: "questions", questions: [question()] } as Parameters<typeof finishRequest>[2])],
    ["failed", (id) => failRequest(l.db, id, "why")],
    ["discarded", (id) => {
      finishRequest(l.db, id, stored(orderOf()));
      discardRequest(l.db, id);
    }],
  ];
  for (const [state, to] of reach) {
    const requestId = l.request("Change the answer.");
    to(requestId);
    await assert.rejects(curateHandIn(requestId), new RegExp(`request ${requestId} is ${state}`));
    assert.equal(requestById(l.db, requestId).state, state);
  }
  assert.equal(l.orders(), before);
});

test("orders-25 a second Hand in makes no order and wakes nothing", async (t) => {
  const l = curating(t);
  const requestId = l.drafted(stored(orderOf()));
  await curateHandIn(requestId);
  const made = l.made(requestId);
  assert.equal(made.length, 1);
  commands.length = 0;
  await curateHandIn(requestId);
  assert.deepEqual(JSON.parse(printed.at(-1)!), { request: requestId, orders: [] });
  assert.deepEqual([l.made(requestId), commands], [made, []]);
});

test("orders-26 a clean draft of the owner's own request is handed in by its run, also after the owner's answer", async (t) => {
  for (const answered of [false, true]) {
    const l = curating(t);
    const requestId = l.request("Change the answer.");
    if (answered) {
      await l.curated(requestId, (call) => call("ask_owner", { questions: [question()] }));
      addAnswer(l.db, requestId, "In b.txt.");
    }
    commands.length = 0;
    const { state } = await l.curated(requestId, (call) => call("propose_order", orderOf()));
    const [made, ...more] = l.made(requestId);
    assert.deepEqual([state, more, commands], ["handed_in", [], [`wake-run ${made}`]]);
  }
});

const release: LaneDefinitionDraft = {
  operation: "add", lane: "release", goal: "Release it.",
  stages: [{ id: "ship", role: "builder", purpose: "Release.", checks: [] }], new_roles: [], checks: [], approvals: [],
};
const editsLane = orderOf({
  lane_definition: release, scope: { change: [".factory/factory.yaml"], add: [], leave: [] },
});
type Model = Parameters<Curating["curated"]>[1];
const proposes = (order: OrderDraft): Model => (call) => call("propose_order", order);
/** A request that was answered, but not by the owner's own words. */
function delegated(l: Curating, ids: { grantId: string } | { confirmationId: string }) {
  const requestId = l.request("Change the answer.");
  finishRequest(l.db, requestId, { kind: "questions", questions: [question()] } as Parameters<typeof finishRequest>[2]);
  addAnswer(l.db, requestId, "In b.txt.", { ...ids, operationId: "operation" });
  return requestId;
}
const ownersOwn = (l: Curating) => l.request("Change the answer. Add a release lane.");

const waiting: [what: string, request: (l: Curating) => string, model: Model, lanes?: boolean][] = [
  ["a draft of an external request", (l) => l.request("Change the answer.", "external"), proposes(orderOf())],
  ["a feature", ownersOwn, (call) => call("propose_feature", featureOf())],
  ["a draft with an assumption", ownersOwn,
    proposes(orderOf({ assumptions: [{ field: "scope.add", text: "No test.", kind: "placement" }] }))],
  ["a draft with a taken default", (l) => createRequest(l.db, { repo: l.repo, text: "Change it.", assumeDefaults: true }),
    async (call) => {
      await call("ask_owner", { questions: [question({ default: "b.txt" })] });
      await call("propose_order", orderOf());
    }],
  ["a draft that rests on an answer under a grant", (l) => delegated(l, { grantId: "grant" }), proposes(orderOf())],
  ["a draft that rests on a confirmed answer", (l) => delegated(l, { confirmationId: "confirmation" }), proposes(orderOf())],
  ["a draft with a lane", ownersOwn, proposes(orderOf({ lane: "docs", lane_reason: "So." })), true],
  ["a draft with a lane definition", ownersOwn, proposes(editsLane)],
];

for (const [what, request, model, lanes] of waiting) {
  test(`orders-26 ${what} waits for the owner's Hand in, which makes its orders`, async (t) => {
    const l = curating(t, { lanes });
    const requestId = request(l);
    commands.length = 0;
    const { state } = await l.curated(requestId, model);
    assert.deepEqual([state, l.made(requestId), commands], ["drafted", [], []], printed.join("\n"));
    await curateHandIn(requestId);
    assert.equal(requestById(l.db, requestId).state, "handed_in");
    assert.ok(l.made(requestId).length > 0);
  });
}

test("orders-26 nothing is handed in by itself once the factory has lanes, or for a lane definition", async (t) => {
  const l = curating(t);
  const automatic = (requestId: string) => handInDraft(l.paths, l.db, requestId, { automatic: true });
  const edit = l.drafted(stored(editsLane));
  assert.deepEqual(await automatic(edit), []);
  const clean = l.drafted(stored(orderOf()));
  l.declareLanes(true);
  assert.deepEqual(await automatic(clean), []);
  for (const requestId of [edit, clean]) assert.equal(requestById(l.db, requestId).state, "drafted");
  l.declareLanes(false);
  assert.equal((await automatic(clean)).length, 1);
});

test("orders-27 a run holds its request alone, and a run of a request that has its result asks no model", async (t) => {
  const l = curating(t, { lanes: true });
  const requestId = l.request("Change the answer.");
  const lockFile = join(l.paths.request(requestId), "curate.lock");
  let held = false;
  let asks = 0;
  const model: Model = async (call) => {
    asks++;
    held = locked(lockFile);
    await call("propose_order", orderOf({ lane: "docs", lane_reason: "So." }));
  };
  await l.curated(requestId, model);
  assert.deepEqual([held, locked(lockFile)], [true, false]);
  const entries = requestEntries(l.db, requestId);
  await l.curated(requestId, model);
  assert.deepEqual([asks, requestEntries(l.db, requestId)], [1, entries]);

  commands.length = 0;
  startRun(l.paths, l.db, requestId);
  assert.deepEqual(commands, []);
  const running = l.request("Change it.");
  assert.throws(() => addAnswer(l.db, running, "Go on."), new RegExp(`request ${running} is running`));
});

test("orders-27 a request whose run was killed fails, and can be answered; one whose run lives goes on", async (t) => {
  const l = curating(t);
  const [killed, answered, alive] = [l.request("1"), l.request("2"), l.request("3")];
  const pids = [killed, answered, alive].map((requestId) => {
    const pid = newPid();
    setRunner(l.db, requestId, pid, `start of ${pid}`);
    return pid;
  });
  for (const pid of pids.slice(0, 2)) live.delete(pid);
  commands.length = 0;
  await curateAnswer(answered, l.text("Go on."));
  assert.deepEqual(commands, [`curate-run ${answered}`]);
  curateList();
  const state = (requestId: string) =>
    l.all("SELECT state, reason FROM requests WHERE request_id = ?", requestId)[0];
  assert.deepEqual(state(killed), { state: "failed", reason: "the curator's run ended without a result" });
  assert.deepEqual([state(answered), state(alive)], Array(2).fill({ state: "running", reason: null }));

  // The runner that was found dead has handed the request on.
  failRequest(l.db, answered, "late", pids[1]);
  assert.deepEqual(state(answered), { state: "running", reason: null });
});

test("orders-27 a result that comes after its request has ended is ignored", async (t) => {
  const ends: [state: string, end: (l: Curating, requestId: string) => void][] = [
    ["failed", (l, requestId) => failRequest(l.db, requestId, "killed")],
    ["discarded", (l, requestId) => void discardRequest(l.db, requestId)],
  ];
  for (const lanes of [true, false]) {
    for (const [state, end] of ends) {
      const l = curating(t, { lanes });
      const requestId = l.request("Change the answer.");
      const before = l.orders();
      // Without lanes the run goes on to its own Hand in, which refuses.
      await l.curated(requestId, async (call) => {
        end(l, requestId);
        await call("propose_order", orderOf(lanes ? { lane: "docs", lane_reason: "So." } : {}));
      }).catch((error: Error) => assert.match(error.message, new RegExp(`is ${state}`)));
      assert.deepEqual([requestById(l.db, requestId).state, requestEntries(l.db, requestId), l.orders()], [state, [], before]);
    }
  }
});

test("orders-28 a new public name or a decision of the owner gives no draft to hand in until the owner is asked", async (t) => {
  const named = orderOf({ outcome: [{ id: "o1", text: "It fails with ERR_NEW." }] });
  const guessed = (kind: "public_name" | "breaking") =>
    orderOf({ assumptions: [{ field: "outcome.o1", text: "The old answer goes.", kind }] });
  const l = curating(t);
  for (const order of [named, guessed("public_name"), guessed("breaking")]) {
    const requestId = l.request("Change the answer.");
    let why = "";
    const { state } = await l.curated(requestId, async (call) => void (why = await refusal(call("propose_order", order))));
    assert.match(why, /ask the owner/);
    assert.deepEqual([state, requestEntries(l.db, requestId)], ["failed", []]);
    await assert.rejects(curateHandIn(requestId), /is failed/);
  }

  const requestId = l.request("Change the answer.");
  const asked = await l.curated(requestId, (call) =>
    call("ask_owner", { questions: [question({ kind: "public_name", options: ["ERR_NEW", "ERR_OTHER"], blocks: true })] }));
  assert.equal(asked.state, "asked");
  await assert.rejects(curateHandIn(requestId), /is asked/);
  await curateAnswer(requestId, l.text("Call it ERR_NEW."));
  assert.equal((await l.curated(requestId, proposes(named))).state, "handed_in");
});

const superseded = { claim: "c", file: "docs/adr/0001-old.md", quote: "# Old" };
const cited: [what: string, fields: Pick<Partial<OrderDraft>, "evidence" | "decisions">, why: RegExp][] = [
  ["a file that is missing", { evidence: [{ claim: "c", file: "none.txt", quote: "x" }] }, /none\.txt/],
  ["a file outside the repository", { evidence: [{ claim: "c", file: "../a.txt", quote: "x" }] }, /\.\.\/a\.txt/],
  ["a quote that is not there", { evidence: [{ claim: "c", file: "a.txt", quote: "43" }] }, /The quote "43" does not occur/],
  ["a superseded ADR as evidence", { evidence: [superseded] }, /ADR 0001 is superseded by 0002/],
  ["a superseded ADR to follow", { decisions: { follows: ["0001"], needs_adr: null } }, /ADR 0001 is superseded by 0002/],
  ["an ADR that is missing", { decisions: { follows: ["0009"], needs_adr: null } }, /"0009" has no file/],
];

test("orders-29 neither an order nor a feature that cites what is not there, or is superseded, becomes a draft", async (t) => {
  const l = curating(t);
  for (const [what, fields, why] of cited) {
    const requestId = l.request("Change the answer.");
    const whys: string[] = [];
    const { state } = await l.curated(requestId, async (call) => {
      whys.push(await refusal(call("propose_order", orderOf(fields))));
      whys.push(await refusal(call("propose_feature", featureOf(fields))));
    });
    for (const given of whys) assert.match(given, why, what);
    assert.deepEqual([state, requestEntries(l.db, requestId)], ["failed", []], what);
  }
  const good = { decisions: { follows: ["0002"], needs_adr: null } };
  assert.equal((await l.curated(l.request("Change it."), (call) => call("propose_feature", featureOf(good)))).state, "drafted");
});

const none: Rules = { mustAsk: [], publicNames: [], answers: "", exists: () => false };

test("orders-30 a draft with an unproved outcome, 11 files or a wait for a later slice is not stored", async (t) => {
  const l = curating(t);
  const many = (count: number) => Array.from({ length: count }, (_, i) => `new-${i}.txt`);
  const scope = (count: number) => ({ change: ["a.txt"], add: many(count), leave: [] });
  const bad: [tool: string, draft: object, why: RegExp][] = [
    ["propose_order", orderOf({ outcome: [{ id: "o1", text: "One." }, { id: "o2", text: "Two." }] }), /Outcome "o2" has no acceptance/],
    ["propose_order", orderOf({ scope: scope(10) }), /names 11 files, over the limit of 10/],
    ["propose_feature", featureOf({ slices: [sliceOf("s1", { adds: many(11) }), sliceOf("s2")] }), /Slice s1 names 11 files/],
    ["propose_feature", featureOf({ slices: [sliceOf("s1", { after: ["s2"] }), sliceOf("s2")] }), /not an earlier slice/],
  ];
  for (const [tool, draft, why] of bad) {
    const requestId = l.request("Change the answer.");
    let given = "";
    const { state } = await l.curated(requestId, async (call) => void (given = await refusal(call(tool, draft))));
    assert.match(given, why);
    assert.deepEqual([state, requestEntries(l.db, requestId)], ["failed", []]);
  }
  assert.equal((await l.curated(l.request("Change it."), proposes(orderOf({ scope: scope(9) })))).state, "handed_in");
  // One file under two names is one file.
  assert.deepEqual(groundOrder(orderOf({ scope: { ...scope(9), leave: [], change: ["a.txt", "./a.txt"] } }), l.repo, none), []);
});

test("orders-30 a slice may wait for exactly the slices before it", (t) => {
  const { repo } = curating(t);
  forSeeds(200, (random) => {
    const ids = Array.from({ length: 2 + random(5) }, (_, i) => `s${i + 1}`);
    const wrong: string[] = [];
    const slices = ids.map((id, index) => {
      const after = [...ids, "s99"].filter(() => random(4) === 0);
      for (const other of after) {
        const at = ids.indexOf(other);
        if (at < 0 || at >= index) wrong.push(`Slice ${id} is after ${other}, which is not an earlier slice.`);
      }
      return sliceOf(id, { after });
    });
    assert.deepEqual(groundFeature(featureOf({ slices }), repo, none), wrong);
  });
});
