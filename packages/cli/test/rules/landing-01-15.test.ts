// The rules landing-01 to landing-15 of docs/rules-catalogue.md: which order may land, and which checks prove it. The
// real merge runs on a repository that is kept in memory, and its checks are stand-ins.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, matchesGlob } from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import type { CheckSpec } from "@churn/contracts";

type Files = Record<string, string>;
/** What a commit changes. `null` deletes a file. */
type Changes = Record<string, string | null>;

const sha = (text: string) => createHash("sha1").update(text).digest("hex");
const realGit = childProcess.execFileSync.bind(childProcess);
const { live, newPid } = await import("./no-process.ts");

/** One repository, with a worktree of the order's branch at `worktree`, and what the merge did to it. */
class Repository {
  worktree: string;
  branch: string;
  commits = new Map<string, { parent: string | undefined; files: Files }>();
  refs = new Map<string, string>();
  dirty = false;
  unresolved = false;
  rebases = 0;
  /** Each check that ran, with its files, and the commit that the worktree held. */
  ran: { check: string; commit: string }[] = [];
  /** The commands that fail. */
  failing = new Set<string>();
  real = false;
  temporary = new Map<string, Files>();
  useRealGit() {
    const git = (...args: string[]) => realGit("git", ["-C", this.worktree, ...args], { encoding: "utf8" });
    git("init", "-q");
    git("config", "commit.gpgsign", "false");
    git("add", "-A");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
    this.real = true;
    return git;
  }
  /** What happens at a moment of the merge. */
  on: { rebased?: () => void; checking?: () => void; pushing?: () => void; pushed?: () => void } = {};

  constructor(worktree: string, branch: string) {
    this.worktree = worktree;
    this.branch = branch;
  }

  at(ref: string): string {
    const name = ref === "HEAD" ? this.branch : ref.replace("refs/heads/", "");
    const commit = this.refs.get(name) ?? (this.commits.has(name) ? name : undefined);
    if (!commit) throw new Error(`no commit ${ref}`);
    return commit;
  }

  files(ref: string): Files {
    return this.commits.get(this.at(ref))!.files;
  }

  /** Commits on a branch, or without `parent` as its first commit, and gives the commit. */
  commit(branch: string, changes: Changes, parent = this.refs.get(branch)): string {
    const files = { ...(parent && this.files(parent)), ...changes };
    const kept = Object.fromEntries(Object.entries(files).filter(([, text]) => text !== null)) as Files;
    const commit = sha(JSON.stringify([this.commits.size, parent, kept]));
    this.commits.set(commit, { parent, files: kept });
    this.refs.set(branch, commit);
    if (branch === this.branch) {
      rmSync(this.worktree, { recursive: true, force: true });
      for (const [path, text] of Object.entries(kept)) write(join(this.worktree, path), text);
    }
    return commit;
  }

  history(ref: string): string[] {
    const found: string[] = [];
    for (let at: string | undefined = this.at(ref); at; at = this.commits.get(at)!.parent) found.push(at);
    return found;
  }

  changed(from: Files, to: Files): string[] {
    return [...new Set([...Object.keys(from), ...Object.keys(to)])].filter((path) => from[path] !== to[path]).sort();
  }

  base(target: string, head: string): string {
    const known = new Set(this.history(target));
    return this.history(head).find((commit) => known.has(commit))!;
  }

  rebase(target: string) {
    this.rebases++;
    const [onto, head] = [this.at(target), this.at("HEAD")];
    if (this.history(head).includes(onto)) return { status: "unchanged" as const, head };
    const base = this.files(this.base(onto, head));
    const [ours, theirs] = [this.files(head), this.files(onto)];
    const mine = this.changed(base, ours);
    const files = this.changed(base, theirs).filter((path) => mine.includes(path));
    if (files.length) return { status: "conflict" as const, files };
    const changes = Object.fromEntries(mine.map((path) => [path, ours[path] ?? null]));
    return { status: "rebased" as const, head: this.commit(this.branch, changes, onto) };
  }

  /** What Git prints for the calls that the merge makes itself. */
  git(args: string[], options?: { encoding?: string; env?: NodeJS.ProcessEnv; input?: string }): string {
    const [dir, command, ...rest] = args.slice(args.indexOf("-C") + 1) as [string, string, ...string[]];
    if (this.real && (["update-index", "add", "read-tree", "write-tree"].includes(command) ||
      (command === "ls-files" && rest.includes("--stage")))) {
      return realGit("git", args, { ...options, encoding: options?.encoding === "latin1" ? "latin1" : "utf8" });
    }
    const text = (path: string, files: Files, mark: string) =>
      path in files ? files[path]!.split("\n").map((line) => `${mark}${line}\n`).join("") : "";
    if (command === "ls-tree") {
      const [rev, path] = [rest.at(-3)!, rest.at(-1)!];
      return Object.entries(this.files(rev))
        .filter(([name]) => name === path || name.startsWith(`${path}/`))
        .map(([name, content]) => `100644 blob ${sha(content)}\t${name}\0`).join("");
    }
    if (command === "cat-file" && rest[0] === "blob") {
      const all = [...this.commits.values()].flatMap(({ files }) => Object.values(files));
      return all.find((content) => sha(content) === rest[1])!;
    }
    if (command === "cat-file" && rest[0] === "-e") return this.at(rest[1]!.replace("^{commit}", ""));
    if (command === "rev-parse") {
      if (rest.includes("--show-toplevel")) return dir;
      if (rest.includes("--git-common-dir")) return join(dir, ".git");
      if (rest.at(-1)!.endsWith("^{tree}")) return this.real
        ? realGit("git", ["-C", dir, "rev-parse", "HEAD^{tree}"], { encoding: "utf8" }) : this.at("HEAD");
      return this.at(rest.at(-1)!);
    }
    if (command === "hash-object") return "empty";
    if (command === "ls-files") {
      if (rest.includes("--stage")) {
        const files = this.temporary.get(options?.env?.GIT_INDEX_FILE ?? "") ?? this.files("HEAD");
        return Object.entries(files).map(([path, content]) => `100644 ${sha(content)} 0\t${path}\0`).join("");
      }
      const target = rest.find((arg) => arg.startsWith("--with-tree="))!.slice("--with-tree=".length);
      const patterns = rest.filter((_, i) => rest[i - 1] === "-x");
      return Object.keys({ ...this.files("HEAD"), ...this.files(target) })
        .filter((path) => patterns.some((pattern) => matchesGlob(path, pattern))).join("\0");
    }
    if (command === "update-index") {
      this.temporary.set(options!.env!.GIT_INDEX_FILE!, { ...this.files("HEAD") });
      return "";
    }
    if (command === "add") {
      const files = this.temporary.get(options?.env?.GIT_INDEX_FILE ?? "");
      if (files && rest.includes("-u")) for (const path of Object.keys(files)) {
        const file = join(dir, path);
        if (existsSync(file)) files[path] = readFileSync(file, "utf8");
        else delete files[path];
      }
      return "";
    }
    if (command === "read-tree") return "";
    if (command === "write-tree") return this.at("HEAD");
    if (command === "diff") {
      const target = rest.find((arg) => arg.endsWith("...HEAD"))!.slice(0, -"...HEAD".length);
      const [from, to] = [this.files(this.base(target, "HEAD")), this.files("HEAD")];
      return this.changed(from, to)
        .map((path) => `diff --git a/${path} b/${path}\n@@ -1 +1 @@\n${text(path, from, "-")}${text(path, to, "+")}`).join("");
    }
    if (command === "diff-tree") {
      const [from, to, , pathspec] = rest.slice(-4) as [string, string, string, string];
      const [was, is] = [from === "empty" ? {} : this.files(from), this.files(to)];
      return this.changed(was, is).filter((path) => matchesGlob(path, pathspec.replace(":(top,glob)", "")))
        .map((path) => `:100644 ${path in is ? "100644" : "000000"} a b M\0${path}\0`).join("");
    }
    throw new Error(`a rules test would have run git ${args.join(" ")}`);
  }

  /** A shell that runs a check once its gate opens. The command of a check is only a name. */
  shell(args: string[], cwd: string) {
    assert.equal(cwd, this.worktree);
    const gate = "exec 3<&-; ";
    assert.ok(args[1]!.includes(gate), "a merge's check starts behind a gate");
    const command = args[1]!.split(gate)[1]!.replace(/ "\$@"$/, "");
    const [stdout, stderr, opened] = [new PassThrough(), new PassThrough(), new PassThrough()];
    const child = Object.assign(new EventEmitter(), {
      pid: newPid(), exitCode: null as number | null, signalCode: null, stdout, stderr, stdio: [null, stdout, stderr, opened],
    });
    opened.on("finish", () => {
      this.ran.push({ check: [command, ...args.slice(3)].join(" "), commit: this.at("HEAD") });
      this.on.checking?.();
      child.exitCode = Number(this.failing.has(command));
      live.delete(child.pid);
      child.emit("exit", child.exitCode, null);
      child.emit("close", child.exitCode, null);
    });
    return child;
  }
}

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

let repository: Repository;

// Before anything of `src` is loaded, which keeps `execFile`. All but Git and a check goes to the stand-ins of `no-process.ts`.
const refusing = { ...childProcess } as Record<"spawn" | "execFile" | "execFileSync", (...args: any[]) => unknown>;
Object.assign(childProcess, {
  spawn: (file: string, args: string[], options: { cwd: string }) =>
    file === "sh" ? repository.shell(args, options.cwd) : refusing.spawn(file, args, options),
  execFile: (file: string, args: string[], ...rest: any[]) =>
    file === "git" ? rest.at(-1)(null, { stdout: repository.git(args) }) : refusing.execFile(file, args, ...rest),
  execFileSync(file: string, args: string[], options?: { encoding?: string; env?: NodeJS.ProcessEnv; input?: string }) {
    if (file !== "git" || args.includes("worktree")) return refusing.execFileSync(file, args, options);
    const text = repository.git(args, options);
    return options?.encoding ? text : Buffer.from(text);
  },
});
syncBuiltinESMExports();

const { commands, exitCode, forSeeds, project } = await import("./project.ts");
const {
  addMerge, addTask, blockOrder, createRequest, fileProof, finishAttempt, mergeRefusal, newestAttempt, orderById,
  recordProof, recordResult, setBaseCommit, setHeadCommit,
} = await import("../../src/db.ts");
const { mergeRun } = await import("../../src/merge.ts");
const { changeId } = await import("../../src/review.ts");
const { wtDriver } = await import("@churn/wt");

Object.assign(wtDriver, {
  find: async (_: string, branch: string) =>
    ({ branch, path: repository.worktree, head: repository.at(branch), dirty: repository.dirty }),
  unresolved: async () => (repository.unresolved ? { files: [], notes: [], subjects: [] } : undefined),
  rebase: async (_: string, target: string) => {
    const result = repository.rebase(target);
    repository.on.rebased?.();
    return result;
  },
  resolve: async (_: string, ref: string) => repository.at(ref),
  isAncestor: async (_: string, ancestor: string, descendant: string) =>
    repository.history(descendant).includes(repository.at(ancestor)),
  changedPaths: async (_: string, base: string) =>
    repository.changed(repository.files(repository.base(base, "HEAD")), repository.files("HEAD")),
  fastForward: async (_: string, target: string) => {
    repository.on.pushing?.();
    if (!repository.history("HEAD").includes(repository.at(target))) return { status: "target_moved" };
    repository.refs.set(target, repository.at("HEAD"));
    repository.on.pushed?.();
    return { status: "merged", targetHead: repository.at(target) };
  },
  remove: async () => ({ removed: true, branchKept: false }),
} satisfies Partial<typeof wtDriver>);

type Checks = Record<string, Partial<CheckSpec>>;
interface Factory {
  checks?: Checks;
  protectedPaths?: string[];
  review?: boolean;
  layered?: boolean;
  /** The checks that the lane `docs` adds. */
  docs?: Checks;
}

const stage = (worker: string, to: unknown) => ({ worker, prompt: "Do it.", to });
const reviewStage = (back: string) =>
  stage("reviewer", [
    { stage: back, when: "Changes.", "x-churn": { outcomes: ["changes_requested"] } },
    { stage: "end", when: "Approved.", "x-churn": { outcomes: ["approve"] } },
  ]);
const lane = (worker: string, checks: object = {}) => ({
  goal: "Change something.",
  checks,
  blueprint: { worker: "foreman", start: { to: "work" }, stages: { work: stage(worker, "review"), review: reviewStage("work") } },
});

/** A check runs the command of its own name, and that of `runFiles` is `<name>-files`. No stage has to run it. */
const specs = (checks: Checks) =>
  Object.fromEntries(Object.entries(checks).map(([name, spec]) => [name, { run: name, required: false, ...spec }]));
const someFiles = (name: string, files: string) => ({ runFiles: { run: `${name}-files`, files } });

/** `factory.yaml`, as JSON, which is YAML too. */
const factoryYaml = ({ checks = {}, protectedPaths = [], review = false, layered = false, docs }: Factory) =>
  JSON.stringify({
    schemaVersion: "0.2.0",
    name: "test",
    description: "A factory for tests.",
    codeForges: ["github"],
    repositories: [{ owner: "example", name: "test" }],
    workerDefaults: { harness: { type: "stub", model: "none" } },
    "x-churn": {
      id: "t",
      account: "personal",
      merge: { target: "main", policy: "auto" },
      limits: { attempts: 2 },
      protectedPaths,
      layeredChecks: layered ? { enabled: true, fullEveryMerges: 1000 } : { enabled: false },
      checks: specs(checks),
      lanes: { integration: lane("integration"), ...(docs && { docs: lane("implementer", specs(docs)) }) },
    },
    blueprint: {
      worker: "foreman",
      start: { to: "plan" },
      stages: {
        plan: stage("planner", "work"),
        work: stage("implementer", review ? "review" : "end"),
        ...(review && { review: reviewStage("work") }),
      },
    },
  });

const factoryFile = ".factory/factory.yaml";
const worker = (role: string) => `---\ndescription: A ${role} worker.\nworkerRole: ${role}\n---\nDo what the brief says.\n`;

/**
 * The work order `t/a`, whose branch adds `a.txt` to main or makes `change`. With `foreman: false` it is worked by hand,
 * and with `slice` it is a slice of a feature, which lands on the feature's branch.
 */
function landing(
  t: TestContext,
  factory: Factory = {},
  { change = { "a.txt": "a" }, main = {}, foreman = true, slice = false, homeCommit }:
    { change?: Changes; main?: Files; foreman?: boolean; slice?: boolean; homeCommit?: string } = {},
) {
  const made = project(t);
  const { db, repo, dir, all, direct } = made;
  const target = slice ? "feature/f" : "main";
  const git = (repository = new Repository(join(dir, "repo.a"), "churn/a"));
  const inFactory: Files = {
    [factoryFile]: factoryYaml(factory),
    ".factory/workers/reviewer/worker.md": worker("review"),
    ".factory/workers/integration/worker.md": worker("implement"),
  };
  for (const [path, text] of Object.entries(inFactory)) write(join(repo, path), text);
  for (const name of ["foreman", "planner", "implementer"]) {
    const path = `.factory/workers/${name}/worker.md`;
    inFactory[path] = readFileSync(join(repo, path), "utf8");
  }
  const first = git.commit("main", { ...inFactory, "readme.txt": "r", ...main });
  if (slice) git.refs.set(target, first);
  git.commit("churn/a", change, first);

  const { orderId } = made.order("a", { homeCommit });
  // Without its input the order was never handed to a foreman.
  if (!foreman) db.prepare("DELETE FROM events WHERE order_id = ?").run(orderId);
  if (slice) {
    const requestId = createRequest(db, { repo, text: "A feature." });
    db.prepare("INSERT INTO features (request_id, repo, title, target, brief, created_at) VALUES (?, ?, 'F', ?, '{}', 'now')")
      .run(requestId, repo, target);
    db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, ?, 's1')").run(orderId, requestId);
  }

  const end = (id: string, outcome: string, change?: string) => {
    recordResult(db, id, { result: "reported", outcome, changedLines: 1, endedAt: new Date().toISOString() });
    finishAttempt(db, id, true, undefined, change);
    return id;
  };
  /** A task that names `checks` and passed. Without `committed` its attempt left the branch where it was. */
  const work = (checks: string[] = [], { committed = true } = {}) => {
    addTask(db, orderId, { role: "implementer", brief: "b", checks });
    const id = direct("a");
    setBaseCommit(db, id, committed ? first : git.at("HEAD"));
    setHeadCommit(db, id, git.at("HEAD"));
    return end(id, "done");
  };
  /** A proof of the newest attempt, whose log lies in the run directory of the attempt that ran it. */
  const workerProof = (name: string, commit: string, passed: boolean) => {
    const id = newestAttempt(db, orderId);
    recordProof(db, id, {
      name, commit, command: name, exitCode: Number(!passed), passed, timedOut: false, outputSha256: "h",
      logPath: join(dir, id, `${name}.log`),
    });
  };
  return {
    ...made, git, orderId, target, work, workerProof,
    review: (outcome: string) => end(direct("a", "reviewer"), outcome, changeId(git.worktree, target)),
    /** Asks for the merge, and runs it as its process does. */
    async merge(by: "owner" | "foreman" = "owner") {
      git.ran = [];
      git.rebases = 0;
      commands.length = 0;
      assert.equal(addMerge(db, orderId, by, () => process.pid, factory), undefined);
      await exitCode(() => mergeRun(orderId, by));
      assert.deepEqual(all("SELECT * FROM merges"), []);
      return orderById(db, orderId);
    },
    checks: () => git.ran.map(({ check }) => check),
    action: () => JSON.parse(all("SELECT owner_action FROM orders WHERE order_id = ?", orderId)[0]!.owner_action as string).action,
    failures: () =>
      all("SELECT payload FROM events WHERE kind = 'merge_failed' ORDER BY rowid").map((row) => JSON.parse(row.payload as string)),
    /** The order has landed the commit, as the tip of its target. */
    landed(commit: string) {
      const { state, reason } = orderById(db, orderId);
      assert.equal(state, "merged", reason ?? "");
      assert.equal(git.at(target), commit);
      assert.equal(all("SELECT merged_commit FROM orders WHERE order_id = ?", orderId)[0]!.merged_commit, commit);
    },
    /** The order is blocked for this reason, and its target is still at `tip`. */
    stopped(reason: RegExp, tip: string) {
      const order = orderById(db, orderId);
      assert.equal(order.state, "blocked");
      assert.match(order.reason!, reason);
      assert.equal(git.at(target), tip);
    },
  };
}

test("landing-01: an order merges exactly when it is open, or blocked for the owner, and all its tasks are settled", (t) => {
  const { db, order } = project(t);
  let allowed = 0;
  let refused = 0;
  forSeeds(120, (random, seed) => {
    const { orderId } = order(`s${seed}`);
    const tasks = Array.from({ length: random(4) }, () => ["passed", "passed", "passed", "retired", "waiting", "running", "failed"][random(7)]!);
    for (const state of tasks) {
      const n = addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
      db.prepare("UPDATE tasks SET state = ?, retired_at = ? WHERE order_id = ? AND n = ?")
        .run(state === "retired" ? "failed" : state, state === "retired" ? "now" : null, orderId, n);
    }
    const state = ["open", "open", "blocked", "merged", "cancelled"][random(5)]!;
    db.prepare("UPDATE orders SET state = ? WHERE order_id = ?").run(state, orderId);

    const settled = tasks.length > 0 && tasks.every((task) => task === "passed" || task === "retired");
    for (const by of ["owner", "foreman"] as const) {
      const may = settled && (state === "open" || (state === "blocked" && by === "owner"));
      const refusal = mergeRefusal(db, orderId, by);
      assert.equal(refusal === undefined, may, `${by}, ${state}, [${tasks}]: ${refusal}`);
      if (may) allowed++;
      else refused++;
    }
  });
  assert.ok(allowed > 20 && refused > 20, `${allowed} allowed, ${refused} refused`);
});

test("landing-01: the owner's merge lands a blocked order, which the foreman's may not", async (t) => {
  const { db, git, orderId, work, merge, landed } = landing(t);
  work();
  blockOrder(db, orderId, "stuck");
  const refusal = addMerge(db, orderId, "foreman", () => assert.fail("the merge started"));
  assert.equal(refusal, "the work order is blocked");

  await merge("owner");
  landed(git.at("HEAD"));
});

for (const slice of [false, true]) {
  const what = slice ? "slice" : "standalone order";

  // D-07: ADR 0049 says that the runtime does not enforce this gate yet. It does, and this is what it does.
  test(`landing-02: a ${what} needs a latest review that approves, and no commit after it`, async (t) => {
    const { db, git, orderId, work, review, merge, landed } = landing(t, { review: true, checks: { unit: {} } }, { slice });
    const refusal = () => mergeRefusal(db, orderId, "foreman", true);
    work();
    assert.equal(refusal(), "the change has no review");
    review("approve");
    assert.equal(refusal(), undefined);
    review("changes_requested");
    assert.equal(refusal(), "the latest review asked for changes");
    work();
    assert.equal(refusal(), "the latest review asked for changes");
    review("approve");
    assert.equal(refusal(), undefined);
    work();
    assert.equal(refusal(), "a task ran after the latest review");
    review("approve");
    work([], { committed: false });
    assert.equal(refusal(), undefined);

    await merge("foreman");
    landed(git.at("HEAD"));
  });

  test(`landing-02: a ${what} whose change is no longer the approved one does not land`, async (t) => {
    const { git, target, work, review, merge, failures, landed } = landing(t, { review: true, checks: { unit: {} } }, { slice });
    const tip = git.at(target);
    work(["unit"]);
    review("approve");
    // A commit that no attempt recorded, so that only the comparison of the changes can see it.
    git.commit("churn/a", { "a.txt": "other" });

    assert.equal((await merge("foreman")).state, "open");
    assert.deepEqual([failures(), git.ran, git.at(target)], [[{ cause: "review" }], [], tip]);

    review("approve");
    // A clean rebase keeps the approval.
    git.commit(target, { "main.txt": "m" });
    await merge("foreman");
    landed(git.at("HEAD"));
  });
}

test("landing-03: an order has one merge at a time, and a dead one gives way to the next", (t) => {
  const { db, withTask, started, pass, all } = project(t);
  const { orderId, eventId } = withTask("a");
  pass(started(orderId, eventId));
  const merges = () => all("SELECT pid FROM merges").map(({ pid }) => pid);
  const pid = newPid();
  assert.equal(addMerge(db, orderId, "owner", () => pid), undefined);

  for (const by of ["owner", "foreman"] as const) {
    const refusal = addMerge(db, orderId, by, () => assert.fail("a second merge started"));
    assert.match(refusal!, /^a merge is already under way/);
  }
  // Not even the clean-up of a merged order goes beside it.
  const again = addMerge(db, orderId, "owner", () => assert.fail("a second merge started"), { leftover: true });
  assert.match(again!, /^a merge is already under way/);
  assert.deepEqual(merges(), [pid]);

  live.delete(pid);
  const next = newPid();
  assert.equal(addMerge(db, orderId, "owner", () => next), undefined);
  assert.deepEqual(merges(), [next]);
});

const unit = { checks: { unit: {} } };

test("landing-04: the commit that lands is the rebased one that the checks ran on", async (t) => {
  const { git, work, merge, landed } = landing(t, unit);
  work(["unit"]);
  const before = git.at("HEAD");
  const tip = git.commit("main", { "main.txt": "m" });

  await merge();
  const head = git.at("HEAD");
  assert.notEqual(head, before);
  assert.deepEqual(git.ran, [{ check: "unit", commit: head }]);
  landed(head);
  // A fast-forward: the old tip is its parent, and no merge commit was made.
  assert.equal(git.commits.get(head)!.parent, tip);
  assert.deepEqual([git.files("main")["a.txt"], git.files("main")["main.txt"]], ["a", "m"]);
});

const disturbances: [what: string, disturb: (git: Repository) => void][] = [
  ["gets uncommitted changes", (git) => (git.dirty = true)],
];
for (const [what, disturb] of disturbances) {
  test(`landing-04: a worktree that ${what} while the checks run does not land`, async (t) => {
    const { git, work, merge, failures, stopped } = landing(t, unit);
    work(["unit"]);
    const tip = git.at("main");
    git.on.checking = () => disturb(git);

    await merge();
    stopped(/^merge: the worktree changed while the checks ran: /, tip);
    // Not taken for a target that moved, which would be tried again.
    assert.deepEqual([git.rebases, git.ran.length, failures()], [1, 1, []]);
  });
}

test("landing-04: a commit made during a check cannot receive its proof", async (t) => {
  const { git, all, work, merge, stopped } = landing(t, unit);
  work(["unit"]);
  const [tip, head] = [git.at("main"), git.at("HEAD")];
  git.on.checking = () => git.commit("churn/a", {});
  await merge();
  stopped(/^merge: the check input could not be verified/, tip);
  assert.deepEqual(all("SELECT name FROM proofs WHERE commit_sha = ?", head), []);
  assert.deepEqual(all("SELECT name FROM gate_runs WHERE commit_sha = ?", head), []);
});

test("landing-04: a mutating check stops the gate before recording its result", async (t) => {
  const { git, all, work, merge, stopped } = landing(t, { checks: { first: {}, rewrite: {}, last: {} } }, {
    change: { "z.txt": "z", "b.txt": "b", "a.txt": "a", "f.txt": "f", "e.txt": "e", "d.txt": "d", "c.txt": "c" },
  });
  work(["first", "rewrite", "last"]);
  git.useRealGit();
  const [tip, head] = [git.at("main"), git.at("HEAD")];
  git.failing.add("rewrite");
  git.on.checking = () => {
    if (git.ran.at(-1)!.check === "rewrite") for (const path of ["z.txt", "f.txt", "e.txt", "d.txt", "c.txt", "b.txt", "a.txt"]) {
      write(join(git.worktree, path), "changed");
    }
  };
  await merge();
  stopped(/^merge: Check "rewrite" changed tracked files \("a.txt", "b.txt", "c.txt", "d.txt", "e.txt", and 2 more\)\./, tip);
  assert.deepEqual(git.ran.map(({ check }) => check), ["first", "rewrite"]);
  assert.deepEqual(all("SELECT name FROM proofs WHERE commit_sha = ?", head).map(({ name }) => name), ["first"]);
  assert.deepEqual(all("SELECT name FROM gate_runs WHERE commit_sha = ?", head).map(({ name }) => name), ["first"]);
});

test("landing-10: the owner's changed-check gate refuses a mutating named-file invocation", async (t) => {
  const before = { checks: { suite: {} } };
  const after = { checks: { suite: someFiles("suite", "cases/*.txt"), last: someFiles("last", "cases/*.txt") } };
  const { git, all, work, merge, stopped } = landing(t, before, {
    change: { [factoryFile]: factoryYaml(after), "cases/a.txt": "a" },
  });
  work();
  git.useRealGit();
  const [tip, head] = [git.at("main"), git.at("HEAD")];
  git.on.checking = () => {
    if (git.ran.at(-1)!.check.startsWith("suite-files")) write(join(git.worktree, "cases/a.txt"), "changed");
  };
  await merge("owner");
  stopped(/^merge: Check "suite" changed tracked files \("cases\/a.txt"\)/, tip);
  const proofs = all("SELECT name FROM proofs WHERE commit_sha = ?", head).map(({ name }) => name);
  assert.ok(proofs.includes("suite"));
  assert.ok(!proofs.includes(fileProof("suite", "cases/a.txt")));
  assert.ok(!all("SELECT name FROM gate_runs WHERE commit_sha = ?", head)
    .some(({ name }) => name === fileProof("suite", "cases/a.txt")));
  assert.ok(!git.ran.some(({ check }) => check.startsWith("last-files")));
});

test("landing-04: a target that ends at another commit than the proved one is no landing", async (t) => {
  const { git, work, merge, stopped } = landing(t, unit);
  work(["unit"]);
  let other = "";
  git.on.pushed = () => (other = git.commit("main", { "other.txt": "o" }));

  await merge();
  stopped(/^merge: main is at \w{7}, not at the proved commit \w{7}/, other);
});

const moments = [["rebased", "after the rebase"], ["checking", "during the checks"], ["pushing", "before the fast-forward"]] as const;

/** Moves main at each of the first `times` tries. */
function moving(git: Repository, moment: (typeof moments)[number][0], times: number) {
  let moved = 0;
  git.on[moment] = () => {
    if (moved < times) git.commit("main", { [`moved-${++moved}.txt`]: "m" });
  };
  return () => moved;
}

for (const [moment, when] of moments) {
  test(`landing-05: a target that moves ${when} is rebased onto and proved again`, async (t) => {
    const { git, work, merge, landed } = landing(t, unit);
    work(["unit"]);
    const first = git.at("HEAD");
    moving(git, moment, 1);

    await merge();
    const head = git.at("HEAD");
    assert.notEqual(head, first);
    assert.equal(git.rebases, 2);
    // A move before the checks leaves nothing to prove on the first commit.
    assert.deepEqual(git.ran.map(({ commit }) => commit), moment === "rebased" ? [head] : [first, head]);
    landed(head);
    assert.equal(git.files("main")["moved-1.txt"], "m");
  });

  test(`landing-06: a merge gives up once the target moved ${when} in four tries, and three still land`, async (t) => {
    const { git, work, merge, failures, stopped, landed } = landing(t, unit);
    work(["unit"]);
    const moved = moving(git, moment, Infinity);
    await merge();
    assert.deepEqual([git.rebases, moved()], [4, 4]);
    stopped(/^merge: main moved during each of 4 tries$/, git.at("main"));
    assert.equal(git.files("main")["a.txt"], undefined);
    assert.deepEqual(failures(), []);

    moving(git, moment, 3);
    await merge();
    assert.equal(git.rebases, 4);
    landed(git.at("HEAD"));
  });
}

for (const [state, reason] of [["dirty", /^merge: uncommitted changes in /], ["unresolved", /holds an unresolved conflict$/]] as const) {
  test(`landing-07: a worktree that is ${state} does not land, and nothing is done to it`, async (t) => {
    const { git, work, merge, stopped, landed } = landing(t, unit);
    work(["unit"]);
    const [tip, head] = [git.at("main"), git.at("HEAD")];
    git[state] = true;
    await merge();
    stopped(reason, tip);
    assert.deepEqual([git.rebases, git.ran, git.at("HEAD")], [0, [], head]);

    git[state] = false;
    await merge();
    landed(head);
  });
}

/** What stops a merge in a way that a worker can fix. */
const fixable: Record<string, (made: ReturnType<typeof landing>) => object> = {
  conflict({ git }) {
    git.commit("main", { "a.txt": "theirs" });
    return { cause: "conflict", files: ["a.txt"] };
  },
  check({ git, paths }) {
    git.failing.add("unit");
    const commit = git.at("HEAD");
    const logPath = join(paths.order("a"), "merge", commit.slice(0, 7), "unit.log");
    return { cause: "check", commit, checks: [{ name: "unit", logPath }] };
  },
  review({ git }) {
    git.commit("churn/a", { "a.txt": "other" });
    return { cause: "review" };
  },
};

for (const [cause, stop] of Object.entries(fixable)) {
  test(`landing-08: a merge that a ${cause} stops is an event for the foreman, until the failures are used up`, async (t) => {
    const made = landing(t, { ...unit, review: true });
    const { git, orderId, work, review, merge, failures, action, stopped } = made;
    work(["unit"]);
    review("approve");
    const expected = stop(made);
    const tip = git.at("main");

    // The factory allows two.
    for (const count of [1, 2]) {
      assert.equal((await merge()).state, "open");
      assert.deepEqual(failures(), Array(count).fill(expected));
      assert.deepEqual(commands, [`wake-run ${orderId}`]);
      assert.equal(git.at("main"), tip);
    }
    await merge();
    stopped(/^merge: /, tip);
    assert.deepEqual([failures().length, commands, action()], [2, [], { kind: "fix" }]);
  });

  test(`landing-08: a ${cause} blocks an order that has no foreman`, async (t) => {
    const made = landing(t, { ...unit, review: true }, { foreman: false });
    made.work(["unit"]);
    made.review("approve");
    stop(made);
    const tip = made.git.at("main");
    await made.merge();
    made.stopped(/^merge: /, tip);
    assert.deepEqual([made.failures(), commands], [[], []]);
  });
}

test("landing-08: any other failure blocks an order that has a foreman too", async (t) => {
  const { git, work, merge, failures, stopped } = landing(t, unit);
  work(["unit"]);
  git.dirty = true;
  await merge("foreman");
  stopped(/^merge: uncommitted changes/, git.at("main"));
  assert.deepEqual([failures(), commands], [[], []]);
});

const guarded = { ...unit, protectedPaths: ["guard/**"] };
const guardChanges: [what: string, change: Changes, paths: string[]][] = [
  ["edits a protected path", { "guard/old.txt": "new", "a.txt": "a" }, ["guard/old.txt"]],
  ["deletes a protected path", { "guard/old.txt": null }, ["guard/old.txt"]],
  ["loosens the patterns itself", { "guard/new.txt": "n", [factoryFile]: factoryYaml(unit) }, ["guard/new.txt"]],
];
for (const [what, change, paths] of guardChanges) {
  test(`landing-09: only the owner's merge lands a change that ${what}`, async (t) => {
    const { git, work, merge, action, stopped, landed } = landing(t, guarded, { change, main: { "guard/old.txt": "old" } });
    work(["unit"]);
    await merge("foreman");
    stopped(/^merge: changes protected paths guard\/\w+\.txt; only the owner merges it$/, git.at("main"));
    assert.deepEqual([git.ran, action()], [[], { kind: "merge", protectedPaths: paths }]);

    await merge("owner");
    landed(git.at("HEAD"));
  });
}

test("landing-09: the patterns are those of the main checkout, not of the commit that is landed onto", async (t) => {
  const { git, repo, work, merge, stopped } = landing(t, unit, { change: { "guard/new.txt": "n" } });
  work(["unit"]);
  writeFileSync(join(repo, factoryFile), factoryYaml(guarded));
  await merge("foreman");
  stopped(/^merge: changes protected paths guard\/new\.txt;/, git.at("main"));
});

for (const [path, isProtected] of [["guard/new.txt", true], ["checkout/new.txt", false], ["later/new.txt", false]] as const) {
  test(`landing-09: with a project home, its approved commit ${isProtected ? "protects" : "leaves open"} ${path}`, async (t) => {
    const { db, dir, repo, git, orderId, work, merge, stopped, landed } =
      landing(t, { ...unit, protectedPaths: ["checkout/**"] }, { change: { [path]: "n" } });
    work(["unit"]);
    const approved = git.commit("home", { ...git.files("main"), [factoryFile]: factoryYaml(guarded) });
    git.commit("home", { [factoryFile]: factoryYaml({ ...unit, protectedPaths: ["later/**"] }) });
    const home = join(dir, "home");
    mkdirSync(home);
    writeFileSync(join(dir, "config", "config.yaml"),
      JSON.stringify({ accounts: { personal: {} }, factories: [{ path: repo, home: { path: home, commit: approved } }] }));
    db.prepare("UPDATE orders SET home_commit = ? WHERE order_id = ?").run(approved, orderId);

    const tip = git.at("main");
    await merge("foreman");
    if (isProtected) {
      stopped(/^merge: changes protected paths guard\/new\.txt;/, tip);
      await merge("owner");
    }
    landed(git.at("HEAD"));
  });
}

test("landing-10: only the owner's merge lands other checks, and each one runs afresh as the commit declares it", async (t) => {
  const before = { checks: { unit: {}, lint: {}, kept: {} } };
  const after = { checks: { unit: { run: "unit-new" }, kept: {}, types: {} } };
  const { git, work, workerProof, merge, action, stopped, landed } =
    landing(t, before, { change: { [factoryFile]: factoryYaml(after) } });
  work(["unit"]);
  const [tip, head] = [git.at("main"), git.at("HEAD")];
  for (const name of ["unit", "kept"]) workerProof(name, head, true);

  await merge("foreman");
  stopped(/^merge: changes the declared checks unit, types, lint; only the owner merges it$/, tip);
  assert.deepEqual([git.ran, action()], [[], { kind: "merge", protectedPaths: [] }]);

  // The removed check runs as the target declares it. One that fails stops the merge, and the others still run.
  const every = ["unit-new", "kept", "types", "lint"].map((check) => ({ check, commit: head }));
  git.failing.add("lint");
  assert.equal((await merge("owner")).state, "open");
  assert.deepEqual([git.ran, git.at("main")], [every, tip]);

  // The passes of that merge do not count either.
  git.failing.clear();
  await merge("owner");
  assert.deepEqual(git.ran, every);
  landed(head);
});

const layers: Checks = {
  install: { level: "merge", workerDefault: false },
  unit: { level: "station", ...someFiles("unit", "cases/*.txt") },
  slow: { level: "full", ...someFiles("slow", "cases/*.txt") },
  whole: { level: "full" },
};

for (const by of ["owner", "foreman"] as const) {
  test(`landing-11: with layered checks the ${by}'s merge runs all but the full checks, and their changed files`, async (t) => {
    const { git, all, work, workerProof, merge, landed } = landing(t, { layered: true, checks: layers }, {
      main: { "cases/kept.txt": "k", "cases/old.txt": "o", "cases/gone.txt": "g" },
      change: { "cases/old.txt": "edited", "cases/new.txt": "n", "cases/gone.txt": null, "other/new.txt": "n" },
    });
    work(["slow", "whole"]);
    const before = git.at("HEAD");
    workerProof("unit", before, true);
    git.commit("main", { "cases/theirs.txt": "t" });

    await merge(by);
    const commit = git.at("HEAD");
    assert.notEqual(commit, before);
    const ran = ["install", "unit", "slow-files cases/new.txt cases/old.txt"];
    assert.deepEqual(git.ran, ran.map((check) => ({ check, commit })));
    landed(commit);
    // Neither full check has a proof of the whole.
    assert.deepEqual(
      all("SELECT name FROM proofs WHERE commit_sha = ? AND passed ORDER BY rowid", commit).map(({ name }) => name),
      ["install", "unit", fileProof("slow", "cases/new.txt"), fileProof("slow", "cases/old.txt")],
    );
  });
}

test("landing-11: a changed file of a full check that fails stops the merge, and only what lacks a proof runs again", async (t) => {
  const { git, work, merge, checks, failures, landed } =
    landing(t, { layered: true, checks: layers }, { change: { "cases/new.txt": "n" } });
  work();
  const tip = git.at("main");
  git.failing.add("slow-files");
  assert.equal((await merge()).state, "open");
  assert.equal(git.at("main"), tip);
  assert.deepEqual(failures()[0].checks.map(({ name }: { name: string }) => name), ["slow"]);

  git.failing.clear();
  await merge();
  assert.deepEqual(checks(), ["slow-files cases/new.txt"]);
  landed(git.at("HEAD"));
});

const declarations: [what: string, before: Factory, after: Factory, reason: RegExp][] = [
  ["turns the switch on", { checks: layers }, { checks: layers, layered: true }, /declared checks x-churn\.layeredChecks, /],
  ["turns the switch off", { checks: layers, layered: true }, { checks: layers }, /declared checks x-churn\.layeredChecks, /],
  ["moves a check to another level", { checks: layers, layered: true },
    { checks: { ...layers, unit: { ...layers.unit, level: "merge" } }, layered: true }, /declared checks unit; /],
];
for (const [what, before, after, reason] of declarations) {
  test(`landing-12: a change that ${what} lands only by the owner's merge, with the full checks too`, async (t) => {
    const { git, work, merge, checks, stopped, landed } =
      landing(t, before, { change: { [factoryFile]: factoryYaml(after) } });
    work();
    const [tip, head] = [git.at("main"), git.at("HEAD")];
    await merge("foreman");
    stopped(reason, tip);
    assert.deepEqual(git.ran, []);

    git.failing.add("whole");
    await merge("owner");
    assert.deepEqual([checks(), git.at("main")], [Object.keys(layers), tip]);
    git.failing.clear();
    await merge("owner");
    assert.deepEqual(checks(), Object.keys(layers));
    landed(head);
  });
}

for (const [what, limited] of [["workerDefault: false", { workerDefault: false }], ["runFiles", someFiles("suite", "cases/*.txt")]] as const) {
  test(`landing-13: a check with ${what} makes a merge prove every check itself, whatever a worker passed`, async (t) => {
    const { git, work, workerProof, merge, checks, landed } = landing(t, { checks: { suite: limited, unit: {}, types: {} } });
    work(["unit"]);
    const head = git.at("HEAD");
    for (const name of ["suite", "unit", "types"]) workerProof(name, head, true);

    git.failing.add("types");
    await merge();
    assert.deepEqual(git.ran, ["suite", "unit", "types"].map((check) => ({ check, commit: head })));

    // The passes of that merge do count.
    git.failing.clear();
    await merge();
    assert.deepEqual(checks(), ["types"]);
    landed(head);
  });
}

test("landing-13: without a worker-limited check, a worker's pass on the landing commit counts", async (t) => {
  const { git, work, workerProof, merge, landed } = landing(t, { checks: { unit: {}, types: {} } });
  work(["unit"]);
  workerProof("unit", git.at("HEAD"), true);
  await merge();
  assert.deepEqual(git.ran, []);
  landed(git.at("HEAD"));
});

const unprovable: [what: string, factory: Factory][] = [
  ["a factory without checks", {}],
  ["layered checks that are all full, with no changed file", { layered: true, checks: { slow: layers.slow!, whole: layers.whole! } }],
];
for (const [what, factory] of unprovable) {
  test(`landing-14: only the owner lands an order that no check can prove: ${what}`, async (t) => {
    const { git, work, merge, action, stopped, landed } = landing(t, factory);
    work();
    await merge("foreman");
    stopped(/^merge: no check proved it: .*; only the owner merges it$/, git.at("main"));
    assert.deepEqual(action(), { kind: "merge", protectedPaths: [] });

    await merge("owner");
    assert.deepEqual(git.ran, []);
    landed(git.at("HEAD"));
  });
}

test("landing-14: a changed file of a full check is proof enough for the foreman", async (t) => {
  const { git, work, merge, checks, landed } =
    landing(t, { layered: true, checks: { slow: layers.slow! } },{ change: { "cases/new.txt": "n" } });
  work();
  await merge("foreman");
  assert.deepEqual(checks(), ["slow-files cases/new.txt"]);
  landed(git.at("HEAD"));
});

const earlier = sha("an earlier commit");
const three = { unit: {}, types: {}, lint: {} };
const foremanGates: [what: string, factory: Factory, named: string[], failed: string[], by: "owner" | "foreman", ran: string[]][] = [
  ["proves an order that names no check by every check", { checks: three }, [], [], "foreman", ["unit", "types", "lint"]],
  ["leaves an order that names no check to the owner's word", { checks: three }, [], [], "owner", []],
  ["runs only the named checks", { checks: three }, ["types"], [], "foreman", ["types"]],
  ["runs a check that failed once too", { checks: three }, ["types"], ["unit"], "foreman", ["unit", "types"]],
  ["does not hold the owner to a check that failed once", { checks: three }, ["types"], ["unit"], "owner", ["types"]],
  ["leaves out a check of another lane that failed", { checks: three, docs: { links: {} } }, ["types"], ["docs:links"],
    "foreman", ["types"]],
  ["leaves out a full check that failed", { checks: layers, layered: true }, ["unit"], ["whole"], "foreman", ["install", "unit"]],
];
for (const [what, factory, named, failed, by, ran] of foremanGates) {
  test(`landing-15: the ${by}'s merge ${what}`, async (t) => {
    const { git, work, workerProof, merge, landed } = landing(t, factory);
    work(named);
    for (const name of failed) workerProof(name, earlier, false);
    await merge(by);
    const commit = git.at("HEAD");
    assert.deepEqual(git.ran, ran.map((check) => ({ check, commit })));
    landed(commit);
  });
}
