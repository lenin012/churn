// For the rules landing-16 to landing-30: one work order whose real merges, wakes, launches and full checks run on a
// repository that is kept in memory. Git, `wt`, hc, pi and the checks are stand-ins.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, matchesGlob } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import type { CheckSpec } from "@churn/contracts";
import { createHcStandIn } from "@churn/hc/test-support";

const realGit = childProcess.execFileSync.bind(childProcess);
const { doubles, live, newPid } = await import("./no-process.ts");

type Files = Record<string, string>;
/** What a commit changes. `null` deletes a file. */
export type Changes = Record<string, string | null>;
type Moment = "checking" | "pushing" | "pushed";

const sha = (text: string) => createHash("sha1").update(text).digest("hex");

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** One repository, with a worktree of the order's branch at `worktree`, and what was done to it. */
class Repository {
  worktree = "";
  branch = "churn/a";
  commits = new Map<string, { parent: string | undefined; files: Files }>();
  refs = new Map<string, string>();
  /** The commit of each copy that a full check made. */
  copies = new Map<string, string>();
  rebases = 0;
  removed = 0;
  /** Each check that ran, with its files, and the commit that its folder held. */
  ran: { check: string; commit: string }[] = [];
  /** The commands that fail. */
  failing = new Set<string>();
  /** What happens at a moment of a merge or a check. */
  on: Partial<Record<Moment, () => void>> = {};
  staged: Files | undefined;
  temporary = new Map<string, Files>();
  real = false;

  useRealGit() {
    const git = (...args: string[]) => realGit("git", ["-C", this.worktree, ...args], { encoding: "utf8" });
    git("init", "-q");
    git("config", "commit.gpgsign", "false");
    git("add", "-A");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
    this.real = true;
    return git;
  }

  find(ref: string): string | undefined {
    const name = ref === "HEAD" ? this.branch : ref.replace("refs/heads/", "");
    return this.refs.get(name) ?? (this.commits.has(name) ? name : undefined);
  }

  at(ref: string): string {
    const commit = this.find(ref);
    if (!commit) throw Object.assign(new Error(`no commit ${ref}`), { status: 128 });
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

  /** What Git prints for the calls that the runtime makes itself. */
  git(args: string[], options?: { encoding?: string; env?: NodeJS.ProcessEnv; input?: string }): string {
    if (this.real && (["ls-files", "update-index", "add", "read-tree", "write-tree"].some((command) => args.includes(command)) ||
        args.includes("--verify"))) {
      return realGit("git", args, { ...options, encoding: options?.encoding === "latin1" || args.includes("--stage") ? "latin1" : "utf8" });
    }
    const [dir, ...given] = args.slice(args.indexOf("-C") + 1) as [string, ...string[]];
    const [command, ...rest] = given[0] === "-c" ? given.slice(2) : given;
    const last = rest.at(-1)!;
    const commitOf = (rev: string) => (rev === "HEAD" && this.copies.get(dir)) || this.at(rev);
    const lines = (path: string, files: Files, mark: string) =>
      path in files ? files[path]!.split("\n").map((line) => `${mark}${line}\n`).join("") : "";
    switch (command) {
      case "ls-tree": {
        const rev = rest.at(-3)!;
        return Object.entries(this.files(rev))
          .filter(([name]) => name === last || name.startsWith(`${last}/`))
          .map(([name, content]) => `100644 blob ${sha(content)}\t${name}\0`).join("");
      }
      case "cat-file": {
        if (rest[0] === "-e") return this.at(last.replace("^{commit}", ""));
        const all = [...this.commits.values()].flatMap(({ files }) => Object.values(files));
        return all.find((content) => sha(content) === last)!;
      }
      case "rev-parse":
        if (rest.includes("--show-toplevel")) return dir;
        if (rest.includes("--git-common-dir")) return join(dir, ".git");
        return `${commitOf(last.replace(/\^\{\w+\}$/, ""))}\n`;
      case "merge-base": {
        const [ancestor, descendant] = rest.slice(-2) as [string, string];
        if (rest[0] !== "--is-ancestor") return `${this.base(descendant, ancestor)}\n`;
        if (this.history(descendant).includes(this.at(ancestor))) return "";
        throw Object.assign(new Error("not an ancestor"), { status: 1 });
      }
      case "hash-object":
        return "empty";
      case "ls-files": {
        if (rest.includes("--stage")) {
          const index = options?.env?.GIT_INDEX_FILE;
          const files = (index && this.temporary.get(index)) || this.staged || this.files("HEAD");
          return Object.entries(files).map(([path, content]) => `100644 ${sha(content)} 0\t${path}\0`).join("");
        }
        const target = rest.find((arg) => arg.startsWith("--with-tree="))!.slice("--with-tree=".length);
        const patterns = rest.filter((_, i) => rest[i - 1] === "-x");
        return Object.keys({ ...this.files("HEAD"), ...this.files(target) })
          .filter((path) => patterns.some((pattern) => matchesGlob(path, pattern))).join("\0");
      }
      case "update-index": {
        const index = options!.env!.GIT_INDEX_FILE!;
        const files: Files = {};
        for (const entry of (options?.input ?? "").split("\0")) {
          if (!entry) continue;
          const tab = entry.indexOf("\t");
          const path = entry.slice(tab + 1);
          files[path] = (this.staged || this.files("HEAD"))[path]!;
        }
        this.temporary.set(index, files);
        return "";
      }
      case "diff": {
        const target = rest.find((arg) => arg.endsWith("...HEAD"))?.slice(0, -"...HEAD".length);
        if (target === undefined) return "";
        const [from, to] = [this.files(this.base(target, "HEAD")), this.files("HEAD")];
        return this.changed(from, to)
          .map((path) => `diff --git a/${path} b/${path}\n@@ -1 +1 @@\n${lines(path, from, "-")}${lines(path, to, "+")}`)
          .join("");
      }
      case "diff-tree": {
        const [from, to, , pathspec] = rest.slice(-4) as [string, string, string, string];
        const [was, is] = [from === "empty" ? {} : this.files(from), this.files(to)];
        return this.changed(was, is).filter((path) => matchesGlob(path, pathspec.replace(":(top,glob)", "")))
          .map((path) => `:100644 ${path in is ? "100644" : "000000"} a b M\0${path}\0`).join("");
      }
      // The tree of the worktree's files, which no test leaves uncommitted.
      case "write-tree":
        return this.at("HEAD");
      case "checkout":
        this.copies.set(dir, this.at(last));
        return "";
      case "init":
        mkdirSync(last, { recursive: true });
        return "";
      case "config":
        return "main\n";
      case "add": {
        const index = options?.env?.GIT_INDEX_FILE;
        if (rest.includes("-u") && index && this.temporary.has(index)) {
          const files = this.temporary.get(index)!;
          for (const path of Object.keys(files)) {
            const file = join(dir, path);
            if (existsSync(file)) files[path] = readFileSync(file, "utf8");
            else delete files[path];
          }
        }
        return "";
      }
      case "read-tree": case "fetch": case "status": case "remote": case "log":
        return "";
    }
    throw new Error(`a rules test would have run git ${args.join(" ")}`);
  }

  /** A shell that runs a check, once its gate opens if it has one. The command of a check is only a name. */
  shell(args: string[], cwd: string) {
    assert.ok(cwd === this.worktree || this.copies.has(cwd), `a check ran in ${cwd}`);
    const gate = "exec 3<&-; ";
    const command = args[1]!.split(gate).at(-1)!.replace(/ "\$@"$/, "");
    const [stdout, stderr, opened] = [new PassThrough(), new PassThrough(), new PassThrough()];
    const child = Object.assign(new EventEmitter(), {
      pid: newPid(), exitCode: null as number | null, signalCode: null, stdout, stderr, stdio: [null, stdout, stderr, opened],
    });
    const run = () => {
      this.ran.push({ check: [command, ...args.slice(3)].join(" "), commit: this.copies.get(cwd) ?? this.at("HEAD") });
      this.on.checking?.();
      child.exitCode = Number(this.failing.has(command));
      live.delete(child.pid);
      child.emit("exit", child.exitCode, null);
      child.emit("close", child.exitCode, null);
    };
    if (args[1]!.includes(gate)) opened.on("finish", run);
    else setImmediate(run);
    return child;
  }
}

let repository: Repository;

/** What the foreman does when it is asked: it gets its tools and the event. */
export const foreman: { acts: (tools: string[], event: string) => void } = { acts: () => {} };

/** An hc without terminals. */
function hcChild() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
  const calls = createInterface({ input: child.stdin });
  calls.on("line", (line) => {
    const { id, method } = JSON.parse(line);
    if (method !== "terminal.list") throw new Error(`a rules test would have asked hc for ${method}`);
    child.stdout.write(`${JSON.stringify({ id, result: { terminals: [] } })}\n`);
  });
  calls.on("close", () => child.stdout.end());
  return child;
}

function askForeman(args: string[], { env, stdio }: { env: Record<string, string>; stdio: [string, number, string] }) {
  foreman.acts(args[args.indexOf("--tools") + 1]!.split(","), JSON.parse(env.CHURN_FOREMAN!).event);
  const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done." }] };
  writeSync(stdio[1], `${JSON.stringify({ type: "message_end", message })}\n`);
  doubles.pi = () => 0;
}

// Before anything of `src` is loaded, which keeps `execFile`. All else goes to the stand-ins of `no-process.ts`.
const refusing = { ...childProcess } as Record<"spawn" | "execFile" | "execFileSync", (...args: any[]) => unknown>;
const execFile = (file: string, args: string[], ...rest: any[]) =>
  file === "git" ? rest.at(-1)(null, { stdout: repository.git(args) }) : refusing.execFile(file, args, ...rest);
Object.assign(execFile, {
  // As the real one, whose promise has the child.
  [promisify.custom]: (file: string, args: string[]) =>
    Object.assign(promisify((done: unknown) => execFile(file, args, done))(), { child: {} }),
});
Object.assign(childProcess, {
  execFile,
  spawn(file: string, args: string[], options: any) {
    if (file === "sh") return repository.shell(args, options.cwd);
    if (file === "hc") return hcChild();
    if (file === "pi") askForeman(args, options);
    return refusing.spawn(file, args, options);
  },
  execFileSync(file: string, args: string[], options?: { encoding?: string; env?: NodeJS.ProcessEnv; input?: string }) {
    if (file !== "git" || args.includes("worktree")) return refusing.execFileSync(file, args, options);
    const text = repository.git(args, options);
    return options?.encoding ? text : Buffer.from(text);
  },
});
syncBuiltinESMExports();

const { commands, exitCode, printed, project } = await import("./project.ts");
const {
  addInput, addMerge, addTask, createRequest, finishAttempt, joinLine, openOwnerGate, orderById, recordResult,
  restartMerge, setBaseCommit, setHeadCommit, setOneOrderFeature,
} = await import("../../src/db.ts");
const { check } = await import("../../src/check.ts");
const { mergeRun } = await import("../../src/merge.ts");
const { readEvidence } = await import("../../src/owner-gate.ts");
const { changeId } = await import("../../src/review.ts");
const { launchAttempt, loadFactory } = await import("../../src/start.ts");
const { wakeRun } = await import("../../src/wake.ts");
const { wtDriver } = await import("@churn/wt");

const worktreeOf = (branch: string) => ({ branch, path: repository.worktree, head: repository.at(branch), dirty: false });
Object.assign(wtDriver, {
  find: async (_: string, branch: string) => worktreeOf(branch),
  ensure: async (_: string, branch: string) => worktreeOf(branch),
  unresolved: async () => undefined,
  rebase: async (_: string, target: string) => repository.rebase(target),
  resolve: async (_: string, ref: string) => repository.find(ref),
  isAncestor: async (_: string, ancestor: string, descendant: string) =>
    repository.history(descendant).includes(repository.at(ancestor)),
  changedPaths: async (_: string, base: string) =>
    repository.changed(repository.files(repository.base(base, "HEAD")), repository.files("HEAD")),
  diff: async () => "",
  fastForward: async (_: string, target: string) => {
    repository.on.pushing?.();
    if (!repository.history("HEAD").includes(repository.at(target))) return { status: "target_moved" };
    repository.refs.set(target, repository.at("HEAD"));
    repository.on.pushed?.();
    return { status: "merged", targetHead: repository.at(target) };
  },
  remove: async () => {
    repository.removed++;
    return { removed: true, branchKept: false };
  },
} satisfies Partial<typeof wtDriver>);

type Checks = Record<string, Partial<CheckSpec>>;
interface Factory {
  checks?: Checks;
  review?: boolean;
  layered?: boolean;
  policy?: "auto" | "manual";
}

const stage = (worker: string, to: unknown) => ({ worker, prompt: "Do it.", to });
const edge = (to: string, ...outcomes: string[]) => ({ stage: to, when: "So.", "x-churn": { outcomes } });
const lane = (stages: Record<string, unknown>) =>
  ({ goal: "Change something.", blueprint: { worker: "foreman", start: { to: "work" }, stages } });
const reviewed = (worker: string) => ({
  work: stage(worker, "review"),
  review: stage("reviewer", [edge("work", "changes_requested"), edge("end", "approve")]),
});
const gate = {
  prompt: "Look.", outputs: "ship, or redo with directions.", "x-churn": { openOn: ["approve"], answers: ["ship", "redo"] },
};

/** A check runs the command of its own name, and that of `runFiles` is `<name>-files`. No stage has to run it. */
const specs = (checks: Checks) =>
  Object.fromEntries(Object.entries(checks).map(([name, spec]) => [name, { run: name, required: false, ...spec }]));
export const someFiles = (name: string) => ({ runFiles: { run: `${name}-files`, files: "cases/*.txt" } });

/** `factory.yaml`, as JSON, which is YAML too. The lane `ui` has an owner gate. */
export const factoryYaml = ({ checks = {}, review = false, layered = false, policy = "auto" }: Factory) =>
  JSON.stringify({
    schemaVersion: "0.2.0", name: "test", description: "A factory for tests.",
    codeForges: ["github"], repositories: [{ owner: "example", name: "test" }],
    workerDefaults: { harness: { type: "stub", model: "none" } },
    "x-churn": {
      id: "t", account: "personal", merge: { target: "main", policy }, limits: { attempts: 2 },
      layeredChecks: layered ? { enabled: true, fullEveryMerges: 1000 } : { enabled: false },
      checks: specs(checks),
      lanes: {
        integration: lane(reviewed("integration")),
        docs: lane(reviewed("builder")),
        ui: lane({
          work: stage("builder", "review"),
          review: { ...stage("reviewer", [edge("work", "changes_requested", "redo"), edge("land", "ship")]), gates: { look: gate } },
          land: { ...stage("foreman", "end"), "x-churn": { action: "merge" } },
        }),
      },
    },
    blueprint: {
      worker: "foreman",
      start: { to: "plan" },
      stages: { plan: stage("planner", "work"), ...(review ? reviewed("implementer") : { work: stage("implementer", "end") }) },
    },
  });

export const factoryFile = ".factory/factory.yaml";
const roles = { reviewer: "review", integration: "implement", builder: "implement", "tester-fixer": "verify", spiker: "custom" };

interface Options {
  change?: Changes;
  main?: Files;
  /** A slice lands on its feature's branch. `whole` is a one-order feature, and `landing` lands the slices of one. */
  kind?: "standalone" | "slice" | "whole" | "landing";
  lane?: string;
  /** The factory that the project home has at its approved commit. Without it there is no home. */
  home?: Factory;
  /** The order returns a patch of the home. */
  homePatch?: boolean;
}

/** The work order `t/a`, whose branch adds `a.txt` to main or makes `change`. */
export function landing(
  t: TestContext,
  factory: Factory = {},
  { change = { "a.txt": "a" }, main = {}, kind = "standalone", lane, home, homePatch }: Options = {},
) {
  const made = project(t);
  const { db, repo, dir, paths, all, direct } = made;
  const target = kind === "slice" ? "feature/f" : "main";
  const git = (repository = Object.assign(new Repository(), { worktree: join(dir, "repo.a") }));
  foreman.acts = () => {};

  const inFactory: Files = { [factoryFile]: factoryYaml(factory) };
  for (const [name, role] of Object.entries(roles)) {
    inFactory[`.factory/workers/${name}/worker.md`] =
      `---\ndescription: The ${name}.\nworkerRole: ${role}\n---\nDo what the brief says.\n`;
  }
  for (const [path, text] of Object.entries(inFactory)) write(join(repo, path), text);
  for (const name of ["foreman", "planner", "implementer"]) {
    const path = `.factory/workers/${name}/worker.md`;
    inFactory[path] = readFileSync(join(repo, path), "utf8");
  }
  const first = git.commit("main", { ...inFactory, "readme.txt": "r", ...main });
  if (kind === "slice") git.refs.set(target, first);
  git.commit("churn/a", change, first);

  const configure = (config: object) =>
    writeFileSync(join(dir, "config", "config.yaml"), JSON.stringify({ accounts: { personal: {} }, ...config }));
  /** Commits a factory in the project home, and approves the commit. */
  const approve = (approved: Factory) => {
    const commit = git.commit("home", { ...inFactory, [factoryFile]: factoryYaml(approved) });
    configure({ factories: [{ path: repo, home: { path: join(dir, "home"), commit } }] });
    return commit;
  };
  let homeCommit: string | undefined;
  if (home) {
    mkdirSync(join(dir, "home"));
    homeCommit = approve(home);
  }

  const { orderId } = made.order("a", { homeCommit, lane, homePatch });
  if (kind !== "standalone") {
    const requestId = createRequest(db, { repo, text: "A feature." });
    if (kind === "whole") setOneOrderFeature(db, orderId, requestId, { reviewer: "reviewer", verifier: "tester-fixer" });
    else {
      db.prepare(
        `INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
         VALUES (?, ?, 'F', 'feature/f', '{}', 'now', ?)`,
      ).run(requestId, repo, kind === "landing" ? orderId : null);
    }
    if (kind === "slice") {
      db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, ?, 's1')").run(orderId, requestId);
    }
  }

  const end = (id: string, outcome: string, change?: string) => {
    recordResult(db, id, { result: "reported", outcome, changedLines: 1, endedAt: new Date().toISOString() });
    finishAttempt(db, id, true, undefined, change);
    return id;
  };
  /** A task that names `checks` and passed. */
  const work = (checks: string[] = [], role = "implementer") => {
    addTask(db, orderId, { role, brief: "b", checks });
    const id = direct("a", role);
    setBaseCommit(db, id, first);
    setHeadCommit(db, id, git.at("HEAD"));
    return end(id, "done");
  };
  /** Gives the review, of the change as it is now. */
  const review = (outcome = "approve") => end(direct("a", "reviewer"), outcome, changeId(git.worktree, target));
  const ask = (by: "owner" | "foreman") =>
    addMerge(db, orderId, by, () => process.pid, {
      review: Boolean(factory.review) || lane !== undefined, gate: lane === "ui", layered: Boolean(factory.layered),
    });
  const clear = () => {
    git.ran = [];
    git.rebases = 0;
    commands.length = 0;
  };
  const run = async (by: "owner" | "foreman") => {
    await exitCode(() => mergeRun(orderId, by));
    assert.deepEqual(all("SELECT * FROM merges WHERE order_id = ?", orderId), []);
    return orderById(db, orderId);
  };
  /** Asks for the merge, and runs it as its process does. */
  const merge = async (by: "owner" | "foreman" = "owner") => {
    clear();
    assert.equal(ask(by), undefined);
    return run(by);
  };

  return {
    ...made, git, orderId, target, first, configure, approve, work, review, ask, run, merge,
    /** The owner's answer `ship` at the owner gate that the review opened on the change as it is now. */
    ship(attemptId: string) {
      const { digest } = readEvidence(join(paths.order("a"), "evidence"), git.worktree);
      openOwnerGate(db, {
        attemptId, orderId, change: changeId(git.worktree, target), digest, code: "c0de", reason: "Look.",
        answers: [{ answer: "ship", to: "land", affirmative: true }, { answer: "redo", to: "work", affirmative: false }],
        eventId: `ended:${attemptId}`,
      });
      made.settleAll(orderId);
      return addInput(db, orderId, "ship c0de");
    },
    /**
     * Leaves the records and branches as a merge does that is killed at the moment: `pushing` is just before the
     * fast-forward, and `pushed` just after it.
     */
    async killed(at: "pushing" | "pushed", by: "owner" | "foreman" = "owner") {
      const file = join(dir, "killed.sqlite");
      let refs: Map<string, string> | undefined;
      git.on[at] = () => {
        delete git.on[at];
        db.exec(`VACUUM INTO '${file}'`);
        refs = new Map(git.refs);
      };
      await merge(by);
      assert.ok(refs, "the merge never got there");
      git.refs = refs;
      db.exec(`PRAGMA foreign_keys = OFF; ATTACH '${file}' AS killed`);
      const tables = all("SELECT name FROM killed.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
      db.exec('DELETE FROM hold_coverage');
      for (const { name } of tables) {
        if (name === "hold_coverage") continue;
        db.exec(`DELETE FROM main."${name}"; INSERT INTO main."${name}" SELECT * FROM killed."${name}"`);
      }
      db.exec('DELETE FROM hold_coverage; INSERT INTO hold_coverage SELECT * FROM killed.hold_coverage');
      db.exec("DETACH killed; PRAGMA foreign_keys = ON");
      const pid = newPid();
      live.delete(pid);
      for (const table of ["merges", "test_line"]) {
        db.prepare(`UPDATE ${table} SET pid = ?, started = ?`).run(pid, `start of ${pid}`);
      }
      clear();
    },
    /** Runs a dead merge once more, as a reconcile starts it. */
    async restarted() {
      let by: "owner" | "foreman" | undefined;
      restartMerge(db, orderId, (asker) => {
        by = asker;
        return process.pid;
      }, { layered: Boolean(factory.layered) });
      assert.ok(by, "nothing was started again");
      return run(by);
    },
    /** Another order that holds a place in the project's test line until `leave`. */
    inLine() {
      const pid = newPid();
      const other = made.order("other").orderId;
      joinLine(db, { orderId: other, repo, pid });
      return { orderId: other, leave: () => void live.delete(pid) };
    },
    line: () => all("SELECT order_id FROM test_line ORDER BY seq").map((row) => row.order_id),
    async wake() {
      commands.length = 0;
      assert.equal(await exitCode(() => wakeRun(orderId)), 0, printed.join("\n"));
      return [...commands];
    },
    /** Launches a worker of the role with these checks, and gives its `churn check`. */
    async station(role: string, checks: string[], slug = "a") {
      const id = direct(slug, role);
      const runDir = paths.attempt(id);
      const hc = createHcStandIn({ firstAddress: "t1" }).driver;
      await launchAttempt({ db, hc, paths, factory: await loadFactory(repo, undefined, { lane }) }, {
        id, order: slug, role, repo, title: slug, brief: "b", checks, runDir, startedAt: new Date().toISOString(),
      });
      const turns: [check: string, turn: boolean][] = [];
      git.on.checking = () => {
        const held = all("SELECT 1 FROM test_line WHERE order_id = ? AND granted AND group_pid IS NOT NULL", orderId);
        turns.push([git.ran.at(-1)!.check, held.length === 1]);
      };
      return {
        /** Each command that has run, and whether it had the turn in the test line. */
        turns,
        async check(name?: string, files?: string[]) {
          Object.assign(process.env, { CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: "{}" });
          try {
            assert.equal(await exitCode(() => check(name, files)), 0, printed.join("\n"));
          } finally {
            for (const mark of ["CHURN_ATTEMPT", "CHURN_CHECK_ENV"]) delete process.env[mark];
          }
        },
      };
    },
    checks: () => git.ran.map(({ check }) => check),
    record: () => all("SELECT commit_sha FROM default_landings").map((row) => row.commit_sha),
    failures: () => all("SELECT payload FROM events WHERE kind = 'merge_failed'").map((row) => JSON.parse(row.payload as string)),
    /** The order has landed the commit. `tip` is where its target is, which may have gone on since. */
    landed(commit: string, tip = commit) {
      const [row] = all("SELECT state, reason, merged_commit FROM orders WHERE order_id = ?", orderId);
      assert.deepEqual(row, { state: "merged", reason: null, merged_commit: commit });
      assert.equal(git.at(target), tip);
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
