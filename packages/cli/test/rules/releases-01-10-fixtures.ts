// For the rules releases-01 to releases-10: checkouts of Churn whose real `main.ts` runs in this process, Git repositories
// that are kept in memory, and stand-ins for the checks and for the process that a release replaces.
import { doubles, live, newPid, printed, root } from "./no-process.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, relative } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { CheckSpec } from "@churn/contracts";

type Files = Record<string, string>;

const sha = (text: string) => createHash("sha1").update(text).digest("hex");

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

class Repository {
  /** Its main checkout. */
  dir: string;
  refs = new Map<string, string>();
  commits = new Map<string, { parent: string | undefined; files: Files }>();
  /** What happens right after a revision was resolved. */
  resolved: () => void = () => {};

  constructor(dir: string) {
    this.dir = dir;
  }

  /** Commits on a branch, or starts it at `parent`, and gives the commit. A checkout of the branch gets the factory. */
  commit(branch: string, changes: Files = {}, parent = this.refs.get(branch)): string {
    const files = { ...(parent && this.commits.get(parent)!.files), ...changes };
    const commit = sha(JSON.stringify([this.dir, this.commits.size, parent, files]));
    this.commits.set(commit, { parent, files });
    this.refs.set(branch, commit);
    for (const [dir, tree] of trees) {
      if (tree.repository !== this || tree.head !== branch) continue;
      // Not its program, which is the real one there.
      for (const [path, text] of Object.entries(files)) if (path.startsWith(".factory/")) write(join(dir, path), text);
    }
    return commit;
  }

  at(name: string): string | undefined {
    const ref = this.refs.get(name.replace("refs/heads/", ""));
    if (ref || !/^[0-9a-f]{7,40}$/.test(name)) return ref;
    return [...this.commits.keys()].find((commit) => commit.startsWith(name));
  }

  history(commit: string): string[] {
    const found: string[] = [];
    for (let at: string | undefined = commit; at; at = this.commits.get(at)!.parent) found.push(at);
    return found;
  }
}

/** The top folder of each checkout, with the branch or the commit that it is at. */
export const trees = new Map<string, { repository: Repository; head: string }>();

/** Each call of Git: its folder, and its arguments without the options of Git itself. */
export const gitCalls: { dir: string; args: string[] }[] = [];

const gitError = (message: string, code = 128) => Object.assign(new Error(message), { code, status: code });

const listed = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory()).map((entry) => relative(dir, join(entry.parentPath, entry.name)));

function git(given: string[]): string {
  const args = [...given];
  let dir = "";
  while (args[0]!.startsWith("-")) {
    const option = args.shift();
    if (option === "-C") dir = args.shift()!;
    if (option === "-c") args.shift();
  }
  gitCalls.push({ dir, args });
  const [command, ...rest] = args;
  if (command === "init") {
    const made = rest.at(-1)!;
    mkdirSync(made, { recursive: true });
    trees.set(made, { repository: new Repository(made), head: "main" });
    return "";
  }
  let top = dir;
  while (!trees.has(top) && top !== dirname(top)) top = dirname(top);
  const tree = trees.get(top);
  if (!tree) throw gitError(`not a git repository: ${dir}`);
  const { repository } = tree;
  const at = (name: string) => {
    const commit = repository.at(name === "HEAD" ? tree.head : name);
    if (!commit) throw gitError(`no commit ${name}`);
    return commit;
  };
  switch (command) {
    case "worktree":
      assert.deepEqual(rest, ["list", "--porcelain"]);
      return `worktree ${repository.dir}\n`;
    case "rev-parse": {
      if (rest[0] === "--show-toplevel") return `${top}\n`;
      const commit = at(rest.at(-1)!.replace(/\^\{(?:commit|tree)\}$/, ""));
      if (rest[0] === "--verify") repository.resolved();
      return `${commit}\n`;
    }
    case "fetch": {
      const [from, commit] = rest.slice(-2) as [string, string];
      const source = trees.get(from)!.repository;
      for (const each of source.history(commit)) repository.commits.set(each, source.commits.get(each)!);
      return "";
    }
    case "checkout":
      tree.head = at(rest.at(-1)!);
      for (const [path, text] of Object.entries(repository.commits.get(tree.head)!.files)) write(join(top, path), text);
      return "";
    case "status": {
      const { files } = repository.commits.get(at("HEAD"))!;
      return [...new Set([...listed(top), ...Object.keys(files)])]
        .filter((path) => !existsSync(join(top, path)) || readFileSync(join(top, path), "utf8") !== files[path])
        .map((path) => ` M ${path}\n`).join("");
    }
    case "ls-tree": {
      const [rev, , path] = rest.slice(-3) as [string, string, string];
      return Object.entries(repository.commits.get(at(rev))!.files)
        .filter(([name]) => name === path || name.startsWith(`${path}/`))
        .map(([name, text]) => `100644 blob ${sha(text)}\t${name}\0`).join("");
    }
    case "cat-file": {
      const texts = [...repository.commits.values()].flatMap(({ files }) => Object.values(files));
      return texts.find((text) => sha(text) === rest.at(-1))!;
    }
    // These check-input snapshots are clean in this fixture; the commit stands in for its tree.
    case "write-tree":
      return `${at("HEAD")}\n`;
    case "ls-files":
    case "read-tree":
    case "add":
      return "";
    // Only the list of the remotes, which is empty: `remote add` and the like are refused.
    case "remote":
      assert.deepEqual(rest, [], `a rules test would have run git ${args.join(" ")}`);
      return "";
    case "config":
      throw gitError("not set", 1);
    case "for-each-ref":
      return [...repository.refs.keys()].map((name) => `refs/heads/${name}\n`).join("");
    // Of the lines that a landing changed.
    case "diff":
      return "1\t0\ta.txt\n";
    default:
      throw new Error(`a rules test would have run git ${given.join(" ")}`);
  }
}

/** One command that a candidate was given, with the commit that its folder was at. */
export interface Run {
  command: string;
  /** What the shell got besides the command, such as files. */
  extra: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  commit: string | undefined;
}
export const runs: Run[] = [];

/** How a command ends: its exit code, or "hangs" for one that ends, with 0, only when it is told to. */
let outcome: (run: Run) => number | "hangs" = () => 0;
export function commandsEnd(as: typeof outcome) {
  outcome = as;
}

function record(command: string, extra: string[], { cwd, env }: { cwd: string; env: NodeJS.ProcessEnv }): Run {
  const run = { command, extra, cwd, env, commit: trees.get(cwd)?.head };
  runs.push(run);
  return run;
}

const told = new Map<number, () => void>();
doubles.signalled = (group) => told.get(group)?.();

/** The shell of `npm ci` or of a check. A command is only a name. With a gate, it begins when the gate opens. */
function shell(args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; stdio: unknown[] }) {
  const [stdout, stderr, gate] = [new PassThrough(), new PassThrough(), new PassThrough()];
  const pid = newPid();
  const child = Object.assign(new EventEmitter(), {
    pid, exitCode: null as number | null, signalCode: null, stdout, stderr, stdio: [null, stdout, stderr, gate],
  });
  const end = (code: number) => {
    child.exitCode = code;
    live.delete(pid);
    child.emit("exit", code, null);
    child.emit("close", code, null);
  };
  const begin = () => {
    const ended = outcome(record(args[1]!.replace(/^.*exec 3<&-; /, ""), args.slice(2), options));
    if (ended === "hangs") told.set(pid, () => end(0));
    else end(ended);
  };
  if (options.stdio.length > 3) gate.on("finish", begin);
  else setImmediate(begin);
  return child;
}

// Before anything of `src` is loaded, which keeps `execFile`. What is not of a release goes to the stand-ins of
// `no-process.ts`, which refuse it.
const others = { ...childProcess } as Record<"spawn" | "spawnSync" | "execFile" | "execFileSync", (...args: any[]) => any>;
const execFile = (file: string, args: string[], ...rest: any[]) => others.execFile(file, args, ...rest);
Object.assign(execFile, {
  [promisify.custom]: (file: string, args: string[]) => {
    const text = async () => {
      if (file === "git") return { stdout: git(args) };
      return promisify(others.execFile)(file, args);
    };
    return Object.assign(text(), { child: {} });
  },
});
Object.assign(childProcess, {
  spawn: (file: string, args: string[], options: any) =>
    file === "sh" ? shell(args, options) : others.spawn(file, args, options),
  execFile,
  execFileSync: (file: string, args: string[], options?: unknown) =>
    file === "git" ? git(args) : others.execFileSync(file, args, options),
  spawnSync(file: string, args: string[], options: any) {
    if (file !== process.execPath || args[1] !== "release-info") return others.spawnSync(file, args);
    record("release-info", [], options);
    return { status: 0, stdout: JSON.stringify({ protocol: 1, schema: schemaOf(migrations) }), stderr: "" };
  },
});
syncBuiltinESMExports();

/** What this process was to be replaced with, had it not been a test. */
interface Replacement {
  file: string;
  argv: string[];
  env: NodeJS.ProcessEnv;
}
let replacement: Replacement | undefined;
Object.assign(process, {
  execve(file: string, argv: string[], env: NodeJS.ProcessEnv) {
    replacement = { file, argv, env: { ...env } };
    // The real one does not return.
    throw new Error("this process was replaced");
  },
});

export const { mainOf, readSelection, releasesDir, runtimeDir, schemaOf, selectionFile, writeSelection } =
  await import("../../src/release-state.ts");
const { addMerge, addTask, finishAttempt, migrations, orderById, recordResult, setBaseCommit, setHeadCommit } =
  await import("../../src/db.ts");
const { wtDriver } = await import("@churn/wt");
export const { project } = await import("./project.ts");

const here = fileURLToPath(new URL("../../../../", import.meta.url));

/** A checkout of Churn with this repository's code, whose `--help` begins with its name. */
class Checkout {
  static started = 0;
  dir: string;
  main: string;

  constructor(name: string) {
    this.dir = join(root, name);
    this.main = mainOf(this.dir);
    for (const part of ["packages/cli/src", "packages/cli/assets", "packages/cli/package.json", "skills", ".nvmrc"]) {
      cpSync(join(here, part), join(this.dir, part), { recursive: true });
    }
    symlinkSync(join(here, "node_modules"), join(this.dir, "node_modules"));
    const text = readFileSync(this.main, "utf8");
    const marked = text.replace("const usage = `usage:", `const usage = \`usage: ${name}`);
    assert.notEqual(marked, text);
    writeFileSync(this.main, marked);
  }

  get repository() {
    return trees.get(this.dir)!.repository;
  }

  /** Runs `churn` from this checkout, as a process of its own would. */
  async churn(args: string[], cwd = root) {
    const before = { env: { ...process.env }, argv: process.argv, cwd: process.cwd(), code: process.exitCode };
    replacement = undefined;
    printed.length = 0;
    process.argv = [process.execPath, this.main, ...args];
    process.exitCode = 0;
    process.chdir(cwd);
    try {
      // A new `main.ts` each time, on the same other modules.
      await import(`${pathToFileURL(this.main)}?run=${++Checkout.started}`);
      return { code: Number(process.exitCode), replacement: replacement as Replacement | undefined, output: printed.join("\n") };
    } finally {
      // The end of a process drops its guard.
      (await import(pathToFileURL(join(this.dir, "packages/cli/src/release-guard.ts")).href)).leave();
      for (const name of Object.keys(process.env)) delete process.env[name];
      Object.assign(process.env, before.env);
      Object.assign(process, { argv: before.argv, exitCode: before.code });
      process.chdir(before.cwd);
    }
  }

  /** `churn update`, which must pass. Gives the selection. */
  async update(top: string, args: string[] = [], cwd = root) {
    const { code, replacement, output } = await this.churn(["update", ...(args.length ? args : ["--commit", "refs/heads/main"])], cwd);
    assert.equal(replacement, undefined);
    assert.equal(code, 0, output);
    return readSelection(top)!;
  }

  /** Makes this checkout's code that of the selected release, as if a process had been replaced with it. */
  becomesRelease(top: string) {
    const main = mainOf(runtimeDir(top, readSelection(top)!.current.id));
    rmSync(main);
    symlinkSync(this.main, main);
  }
}

export const one = new Checkout("one");
export const two = new Checkout("two");

type Checks = Record<string, Partial<CheckSpec>>;
export interface Factory {
  checks?: Checks;
  /** The checks that the lane `docs` adds. */
  docs?: Checks;
}

const stage = (worker: string, to: string) => ({ worker, prompt: "Do it.", to });
const lane = (worker: string, checks: object = {}) => ({
  goal: "Change something.",
  checks,
  blueprint: { worker: "foreman", start: { to: "work" }, stages: { work: stage(worker, "end") } },
});
/** A check runs the command of its own name, and that of `runFiles` is `<name>-files`. */
const specs = (checks: Checks) =>
  Object.fromEntries(Object.entries(checks).map(([name, spec]) => [name, { run: name, required: false, ...spec }]));
const worker = (name: string, role: string, more = "") =>
  `---\ndescription: The ${name}.\nworkerRole: ${role}\n${more}---\nDo what the brief says.\n`;

/** What a commit of Churn holds, as far as a release needs it. */
export const churnFiles = ({ checks = {}, docs }: Factory): Files => ({
  "packages/cli/src/main.ts": "// Never run.\n",
  // As JSON, which is YAML too.
  ".factory/factory.yaml": JSON.stringify({
    schemaVersion: "0.2.0",
    name: "test",
    description: "A factory for tests.",
    codeForges: ["github"],
    repositories: [{ owner: "example", name: "test" }],
    workerDefaults: { harness: { type: "stub", model: "none" } },
    "x-churn": {
      id: "t",
      account: "personal",
      merge: { target: "main" },
      limits: { attempts: 2 },
      layeredChecks: { enabled: true, fullEveryMerges: 1000 },
      checks: specs(checks),
      lanes: { integration: lane("integration"), ...(docs && { docs: lane("implementer", specs(docs)) }) },
    },
    blueprint: {
      worker: "foreman",
      start: { to: "plan" },
      stages: { plan: stage("planner", "work"), work: stage("implementer", "end") },
    },
  }),
  ".factory/workers/foreman/worker.md": worker("foreman", "foreman", "harness:\n  type: pi\n  model: fake/fake\n"),
  ".factory/workers/planner/worker.md": worker("planner", "spec"),
  ".factory/workers/implementer/worker.md": worker("implementer", "custom"),
  ".factory/workers/integration/worker.md": worker("integration", "implement"),
});

export const oneCheck: Factory = { checks: { fixed: { level: "merge" } } };

/**
 * A new installation without a release, whose state folder it gives, and both checkouts as new repositories on `main`.
 * With `top`, that installation, which the environment names already.
 */
export function installation(factory: Factory = oneCheck, top?: string): string {
  if (top === undefined) {
    const dir = mkdtempSync(join(root, "installation-"));
    top = join(dir, "state");
    Object.assign(process.env, { CHURN_STATE_DIR: top, CHURN_CONFIG_DIR: join(dir, "config") });
  }
  trees.clear();
  gitCalls.length = 0;
  runs.length = 0;
  outcome = () => 0;
  for (const { dir } of [one, two]) {
    trees.set(dir, { repository: new Repository(dir), head: "main" });
    trees.get(dir)!.repository.commit("main", churnFiles(factory));
  }
  return top;
}

/** Selects the release `id`, with or without its folder. */
export async function select(top: string, id: string, { present = true } = {}) {
  if (present) write(mainOf(runtimeDir(top, id)), "// Never run.\n");
  const release = { id, commit: `commit-of-${id}`, takenAt: "now", schema: schemaOf(migrations) };
  const selection = { version: 1 as const, source: one.dir, current: release, previous: null, backup: null };
  mkdirSync(releasesDir(top), { recursive: true });
  await writeSelection(top, selection);
  return selection;
}

export const selectionText = (top: string) =>
  existsSync(selectionFile(top)) ? readFileSync(selectionFile(top), "utf8") : undefined;

Object.assign(wtDriver, {
  find: async (repo, branch) => {
    const [path, tree] = [...trees].find(([, { repository, head }]) => repository.dir === repo && head === branch)!;
    return { branch, path, head: tree.repository.at(branch)!, dirty: false };
  },
  unresolved: async () => undefined,
  // Each branch here begins at the tip of its target.
  rebase: async (path) => ({ status: "unchanged", head: trees.get(path)!.repository.at(trees.get(path)!.head)! }),
  resolve: async (repo, ref) => trees.get(repo)!.repository.at(ref),
  isAncestor: async (repo, ancestor, descendant) => {
    const { repository } = trees.get(repo)!;
    return repository.history(repository.at(descendant)!).includes(repository.at(ancestor)!);
  },
  fastForward: async (path, target) => {
    const { repository, head } = trees.get(path)!;
    repository.refs.set(target, repository.at(head)!);
    return { status: "merged", targetHead: repository.at(target)! };
  },
  remove: async () => ({ removed: true, branchKept: false }),
} satisfies Partial<typeof wtDriver>);

/** Lands a work order on the `main` of the checkout, with the merge process of `churn`. Gives the commit. */
export async function land(made: ReturnType<typeof project>, { dir, repository, churn }: Checkout, by: Checkout) {
  const { db, order, started } = made;
  const base = repository.at("main")!;
  trees.set(`${dir}.a`, { repository, head: "churn/a" });
  const head = repository.commit("churn/a", { "a.txt": "a\n" }, base);
  const { orderId, eventId } = order("a", { repo: dir });
  addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
  const id = started(orderId, eventId);
  setBaseCommit(db, id, base);
  setHeadCommit(db, id, head);
  recordResult(db, id, { result: "reported", outcome: "done", changedLines: 1, endedAt: new Date().toISOString() });
  finishAttempt(db, id, true);
  assert.equal(addMerge(db, orderId, "owner", () => process.pid, { layered: true }), undefined);
  const { code, output } = await churn.call(by, ["merge-run", orderId]);
  assert.equal(code, 0, output);
  assert.equal(orderById(db, orderId).state, "merged", output);
  assert.equal(repository.at("main"), head);
  return head;
}
