// For the rules landing-31 to landing-43: the repository in memory of `landing-16-30-fixtures.ts`, to which this adds a
// project home with its patches, the answers of the owner, how a check ends, and the periodic runs.
import { commands, newPid, printed } from "./no-process.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { TestContext } from "node:test";
import type { Changes } from "./landing-16-30-fixtures.ts";

const { wtDriver } = await import("@churn/wt");
/** The driver's own removal, before the landing fixture puts a stand-in in its place. */
export const driverRemove = wtDriver.remove;

const { factoryFile, factoryYaml, landing } = await import("./landing-16-30-fixtures.ts");
const { exitCode } = await import("./project.ts");
const {
  addPendingLanding, claimRun, createRequest, finishRequest, setLandingLanded, unspentLandings,
} = await import("../../src/db.ts");
const { fullCheck, fullCheckRun } = await import("../../src/full-check.ts");
const { finishRun } = await import("../../src/periodic-full-checks.ts");

type Landing = ReturnType<typeof landing>;
type Factory = NonNullable<Parameters<typeof landing>[1]>;
type Options = NonNullable<Parameters<typeof landing>[2]>;

/** The outcomes that the next calls of `wt remove` report. */
export const wtOutcomes: string[] = [];

/** What a test sets of the doubles below, for the newest landing. */
let now: {
  git: Landing["git"];
  home: string;
  /** How the shell of a check ends, by its command. `null` is a signal. */
  endings: Map<string, number | null>;
  /** The checks leave a change in the copy that they run in. */
  soils: boolean;
  /** The uncommitted paths of the home. */
  dirty: string[];
  /** What is staged in the home. */
  staged: Changes | undefined;
  /** What a commit hook of the home adds, or that it refuses. */
  hook: Changes | "refuses" | undefined;
  /** What `git apply --cached` made of the tree that was read last. */
  tree: string;
};

const base = { ...childProcess } as unknown as Record<string, (...args: any[]) => any>;
const missing = (what: string) => Object.assign(new Error(what), { status: 1, stderr: Buffer.from(what) });

/** One name for each tree: the first commit that has its files. */
function treeOf(commit: string): string {
  const files = (at: string) => JSON.stringify(Object.entries(now.git.files(at)).sort());
  return [...now.git.commits.keys()].find((other) => files(other) === files(commit))!;
}

/** A patch is a JSON file of changes. Any other file does not apply. */
const patchAt = (path: string): Changes => JSON.parse(readFileSync(path, "utf8"));

/** What Git prints for the calls that the landing fixture does not know, or nothing for another. */
function gitOf(args: string[]): string | undefined {
  const { git } = now;
  const last = args.at(-1)!;
  if (args.includes("--git-dir")) {
    if (args.includes("read-tree")) return (now.tree = git.at(last)), "";
    if (args.includes("write-tree")) return `${now.tree}\n`;
    if (args.includes("apply")) return (now.tree = treeOf(git.commit("patched", patchAt(last), now.tree))), "";
    return undefined;
  }
  const [dir, command, ...rest] = args.slice(args.indexOf("-C") + 1) as [string, string, ...string[]];
  switch (command) {
    case "init":
      if (!rest.includes("--bare")) return undefined;
      mkdirSync(join(dir, "objects/info"), { recursive: true });
      return "";
    case "worktree":
      if (rest[0] !== "add") return undefined;
      git.copies.set(rest.at(-2)!, git.at(last));
      return "";
    case "rev-parse":
      if (rest.includes("--git-path")) return `${join(dir, ".git/objects")}\n`;
      return last.endsWith("^{tree}") ? `${treeOf(last.replace("^{tree}", ""))}\n` : undefined;
    case "rev-list":
      return `${last} ${git.commits.get(last)!.parent}\n`;
    case "status":
      if (dir === now.home) return now.dirty.map((path) => `?? ${path}\0`).join("");
      return now.soils ? "?? stray\n" : "";
    case "apply":
      now.staged = rest.includes("-R") ? undefined : patchAt(last);
      return "";
    case "update-ref": {
      if (rest[0] !== "-d") return git.refs.set(rest[0]!, git.at(last)), "";
      const branch = rest[1]!.replace("refs/heads/", "");
      if (git.refs.get(branch) !== last) throw missing(`${branch} is not at ${last}`);
      git.refs.delete(branch);
      return "";
    }
  }
  return undefined;
}

/** A child that ends by itself, with this output. */
function ended(code: number, stdout = "") {
  const child = Object.assign(new EventEmitter(), {
    pid: newPid(), exitCode: null, stdout: new PassThrough(), stderr: new PassThrough(), kill() {},
  });
  child.stdout.end(stdout);
  child.stderr.end();
  setImmediate(() => child.emit("close", code, null));
  return child;
}

/** The commit of the home that takes its patch, with the hooks of the owner. */
function commitInHome() {
  if (now.hook === "refuses") return ended(1);
  const { git, home } = now;
  git.copies.set(home, git.commit("home", { ...now.staged, ...now.hook }, git.copies.get(home)));
  now.staged = undefined;
  return ended(0);
}

function wtAnswer(args: string[]) {
  if (args.includes("list")) {
    return ended(0, JSON.stringify({ schema: 2, items: [{ branch: "work", worktree: { path: "/work" } }] }));
  }
  assert.ok(args.includes("remove") && wtOutcomes.length, `a rules test would have run wt ${args.join(" ")}`);
  return ended(0, JSON.stringify([{ branch_outcome: wtOutcomes.shift() }]));
}

Object.assign(childProcess, {
  spawn(file: string, args: string[], options: any) {
    if (file === "wt") return wtAnswer(args);
    if (file === "git" && args[1] === now.home && args[2] === "commit") return commitInHome();
    const child = base.spawn!(file, args, options);
    const command = file === "sh" ? args[1]!.split("exec 3<&-; ").at(-1)! : "";
    if (now?.endings.has(command)) {
      const code = now.endings.get(command)!;
      const emit = child.emit.bind(child);
      child.emit = (event: string, ...values: unknown[]) => {
        if (event !== "exit" && event !== "close") return emit(event, ...values);
        Object.assign(child, { exitCode: code, signalCode: code === null ? "SIGKILL" : null });
        return emit(event, code, child.signalCode);
      };
    }
    return child;
  },
  execFileSync(file: string, args: string[], options?: { encoding?: string }) {
    const text = file === "git" && now ? gitOf(args) : undefined;
    if (text === undefined) return base.execFileSync!(file, args, options);
    return options?.encoding ? text : Buffer.from(text);
  },
  // Only to show a diff to the owner, and to remove the worktree of an approval.
  spawnSync(file: string, args: string[], options: unknown) {
    if (file === "git" && (args.includes("diff") || args.includes("worktree"))) return { status: 0 };
    return base.spawnSync!(file, args, options);
  },
});
syncBuiltinESMExports();

/** The landing of the order `t/a`, for which the doubles of this file now stand. */
export function made(t: TestContext, factory: Factory = {}, options: Options = {}) {
  const l = landing(t, factory, options);
  now = {
    git: l.git, home: join(l.dir, "home"), endings: new Map(), soils: false, dirty: [], staged: undefined,
    hook: undefined, tree: "",
  };
  return { ...l, doubles: now };
}

/** A project whose home is approved at `approved`, and what the owner does with it. */
export function homed(t: TestContext, options: Options = {}) {
  const l = made(t, {}, { home: { checks: { keep: {} } }, ...options });
  const { git, dir, doubles } = l;
  const approved = git.at("home");
  git.copies.set(doubles.home, approved);
  const config = join(dir, "config", "config.yaml");
  return {
    ...l,
    approved,
    /** Commits a factory with these checks in the home, whose `HEAD` it then is. */
    candidate(...checks: string[]) {
      const text = factoryYaml({ checks: Object.fromEntries(checks.map((name) => [name, {}])) });
      const commit = git.commit("home", { [factoryFile]: text });
      git.copies.set(doubles.home, commit);
      return commit;
    },
    /** Writes a patch that makes the home declare these checks, and gives its path. */
    patch(...checks: string[]) {
      const path = join(dir, "a.patch");
      const text = factoryYaml({ checks: Object.fromEntries(checks.map((name) => [name, {}])) });
      writeFileSync(path, JSON.stringify({ [factoryFile]: text }));
      return path;
    },
    head: () => git.copies.get(doubles.home)!,
    /** The commit that the config names as approved. */
    registered: () => /commit"?:\s*"?(\w+)/.exec(readFileSync(config, "utf8"))![1]!,
  };
}

/** Answers the questions of `run` with `reply`, after `meanwhile`, and gives the questions. */
export async function answering(t: TestContext, reply: string, run: () => Promise<void>, meanwhile = () => {}) {
  const asked: string[] = [];
  const stdin = Object.getOwnPropertyDescriptor(process, "stdin")!;
  const input = new PassThrough();
  Object.defineProperty(process, "stdin", { configurable: true, value: input });
  const write = process.stdout.write.bind(process.stdout) as (...args: unknown[]) => boolean;
  const stdout = t.mock.method(process.stdout, "write", ((...args: unknown[]) => {
    if (typeof args[0] !== "string" || !args[0].includes("[y/N]")) return write(...args);
    asked.push(args[0]);
    meanwhile();
    input.end(reply);
    return true;
  }) as typeof process.stdout.write);
  try {
    await run();
  } finally {
    stdout.mock.restore();
    Object.defineProperty(process, "stdin", stdin);
  }
  return asked;
}

/** The checks of a project with layered checks. The lane `docs` adds `links`. */
export const checks = { test: { level: "station" }, slow: { level: "full" } } as const;

/** `factory.yaml` with this switch, and the lane `docs` with a check of its own. */
export function switched(enabled: boolean, every = 1000, declared: Factory["checks"] = checks) {
  const factory = JSON.parse(factoryYaml({ checks: declared }));
  factory["x-churn"].layeredChecks = enabled ? { enabled, fullEveryMerges: every } : { enabled };
  factory["x-churn"].lanes.docs.checks = { links: { run: "links", required: false, level: "merge" } };
  return JSON.stringify(factory);
}

/** A project with layered checks, whose full runs come after `every` landings. */
export function layered(t: TestContext, every = 1000, options: Options = {}, factory: Factory = {}) {
  const l = made(t, { layered: true, checks, ...factory }, options);
  const { db, repo, git, all } = l;
  /** Commits another `factory.yaml` on main, and puts it in the checkout. */
  const declare = (text: string) => {
    writeFileSync(join(repo, factoryFile), text);
    return git.commit("main", { [factoryFile]: text });
  };
  if (every !== 1000) declare(switched(true, every));
  let others = 0;
  return {
    ...l,
    declare,
    /** `count` landings of other orders that no run has had, each with its commit on main. */
    counted(count: number) {
      for (let i = 0; i < count; i++) {
        const orderId = `t/other-${++others}`;
        const tip = git.at("main");
        const commit = git.commit("main", { [`other-${others}.txt`]: "x" });
        addPendingLanding(db, { repo, orderId, commit, tip, every });
        setLandingLanded(db, orderId, commit);
      }
    },
    unspent: () => unspentLandings(db, repo),
    landings: () => all("SELECT order_id, commit_sha, landed_at IS NOT NULL AS landed FROM full_check_landings ORDER BY rowid")
      .map((row) => [row.order_id, row.commit_sha, Boolean(row.landed)]),
    project: () =>
      all("SELECT opted_in_commit AS tip, status_commit AS status, last_pass_commit AS pass FROM full_check_projects")[0],
    periods: () => all("SELECT from_commit AS start, since_commit AS since, closed_at IS NULL AS open FROM full_check_periods ORDER BY rowid")
      .map((row) => [row.start, row.since, Boolean(row.open)]),
    runs: () => all("SELECT source, state, commit_sha AS at, restarted FROM full_check_runs ORDER BY rowid"),
    /** The periodic runs that were started since the last call, by id. */
    begun: () => commands.splice(0).filter((command) => command.startsWith("full-check-run "))
      .map((command) => command.split(" ")[1]!),
    /** Does what the process of a started periodic run does. */
    async periodic(runId: string) {
      db.prepare("UPDATE full_check_runs SET pid = ?, started = ? WHERE run_id = ?")
        .run(process.pid, `start of ${process.pid}`, runId);
      git.ran = [];
      await exitCode(() => fullCheckRun(runId));
    },
    /** `churn full-check`, run in the checkout. */
    async manual(rev = "main") {
      const cwd = t.mock.method(process, "cwd", () => repo);
      git.ran = [];
      await exitCode(() => fullCheck(rev)).finally(() => cwd.mock.restore());
    },
    /** Stores the result of a manual run of the commit. */
    result(commit: string, state: "passed" | "failed" | "interrupted", target = "refs/heads/main") {
      const runId = claimRun(db, { repo, source: "manual", commit, start: () => process.pid });
      const failures = state === "failed" ? [{ name: "slow", timedOut: false, excerpt: "It broke." }] : [];
      finishRun(db, runId, { state, reason: null, failures, target });
    },
  };
}

/** The order `t/a` was handed in for this edit of a lane. */
export function proposed({ db, repo, orderId }: Landing, operation: "add" | "change" | "remove", lane: string) {
  const lane_definition = { operation, lane, goal: "", stages: [], new_roles: [], checks: [], approvals: [] };
  const requestId = createRequest(db, { repo, text: "Edit a lane." });
  finishRequest(db, requestId, { kind: "order", order: { lane_definition } } as unknown as Parameters<typeof finishRequest>[2]);
  db.prepare("INSERT INTO request_orders (order_id, request_id) VALUES (?, ?)").run(orderId, requestId);
}

/** What was printed since the last call. */
export const output = () => printed.splice(0).join("\n");
export { factoryFile, factoryYaml };
