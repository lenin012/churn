import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync, writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { CheckSpec, FactoryDefinition } from "@churn/contracts";
import { commitSource, declaredChecks, directorySource, loadDefinition } from "@churn/definition";
import { type StatePaths, writeFileAtomic } from "@churn/journal";
import { alive, type Db, fileProof, findPass, newestPassedRun, type Order, recordPass } from "./db.ts";
import { orderGit } from "./order-git.ts";
import { KILL_GRACE_MS, noteStop } from "./test-line.ts";
import { DEFINITION_COMMAND, type validateSource } from "./validate-definition.ts";

const STOP_POLL_MS = 50;

/**
 * `evidence` and `definition` are not fields of `.factory/`: only the factory sets them. `evidence` is for a lane's own
 * additions. `definition` validates the source that a gate proves, for a check that runs `DEFINITION_COMMAND`.
 */
export type Check = CheckSpec & {
  name: string;
  evidence?: { dir: string; plan?: string };
  definition?: () => ReturnType<typeof validateSource>;
};

/** The names of the checks that a lane's view of a definition adds to the factory-wide ones. */
export const ownChecks = (shared: string[], { checks }: { checks: Record<string, CheckSpec> }): string[] =>
  Object.keys(checks).filter((name) => !shared.includes(name));

export const evidenceDir = (paths: StatePaths, { slug }: Order) => join(paths.order(slug), "evidence");

/** Tells those of the checks that are `own` where their order's evidence and newest plan are (ADR 0083). */
export function withEvidence(
  checks: Check[],
  own: string[],
  { db, paths, order, definition }: { db: Db; paths: StatePaths; order: Order; definition: FactoryDefinition },
): Check[] {
  if (!checks.some((check) => own.includes(check.name))) return checks;
  const spec = Object.values(definition.roles).filter((role) => role.kind === "spec").map((role) => role.name);
  const run = newestPassedRun(db, order.orderId, spec);
  const evidence = { dir: evidenceDir(paths, order), ...(run && { plan: join(run.runDir, "attempt-result.json") }) };
  return checks.map((check) => (own.includes(check.name) ? { ...check, evidence } : check));
}

/** The git tree that a commit of the worktree would have now. The real index is not touched. */
export function filesTree(worktree: string, runDir: string): string {
  // An empty index, not a copy: a copy is newer than the files, so git could miss a same-size edit of the same second.
  const index = join(runDir, `index.${process.pid}`);
  const git = (...args: string[]) =>
    orderGit(["-C", worktree, ...args], { env: { ...process.env, GIT_INDEX_FILE: index }, encoding: "utf8" });
  try {
    git("read-tree", "HEAD");
    git("add", "-A");
    return git("write-tree").trim();
  } finally {
    rmSync(index, { force: true });
  }
}

/** Index entries and the content of those tracked paths, without changing the real index. */
function trackedSnapshot(worktree: string, runDir: string) {
  const parse = (entries: string) => {
    const paths = new Map<string, string[]>();
    for (const entry of entries.split("\0")) {
      if (!entry) continue;
      const tab = entry.indexOf("\t");
      const path = entry.slice(tab + 1);
      paths.set(path, [...(paths.get(path) ?? []), entry.slice(0, tab)]);
    }
    return paths;
  };
  const entries = parse(orderGit(["-C", worktree, "ls-files", "--stage", "-z"], { encoding: "latin1", maxBuffer: Infinity }));
  const content = new Map<string, string>();
  for (const path of entries.keys()) {
    const file = Buffer.concat([Buffer.from(`${worktree}/`), Buffer.from(path, "latin1")]);
    try {
      const stat = lstatSync(file);
      if (stat.isDirectory() && entries.get(path)!.some((entry) => entry.startsWith("160000 ")) &&
          existsSync(Buffer.concat([file, Buffer.from("/.git")]))) {
        const temporary = mkdtempSync(join(runDir, "gitlink-"));
        try {
          const link = join(temporary, "worktree");
          symlinkSync(file, link);
          const head = orderGit(["-C", link, "rev-parse", "--verify", "HEAD"], { encoding: "utf8" }).trim();
          content.set(path, `gitlink:${head}`);
        } finally {
          rmSync(temporary, { recursive: true, force: true });
        }
      } else if (stat.isSymbolicLink()) content.set(path, `link:${readlinkSync(file, { encoding: "buffer" }).toString("hex")}`);
      else if (stat.isFile()) content.set(path, `${stat.mode & 0o111}:${createHash("sha256").update(readFileSync(file)).digest("hex")}`);
      else content.set(path, `mode:${stat.mode}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && (error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
    }
  }
  return [entries, content];
}

/** Runs a check and refuses a pass if it changed the index or tracked working-tree content. */
export async function guardedRunCheck(
  check: Check, worktree: string, runDir: string, logPath: string, env: NodeJS.ProcessEnv,
  options: Parameters<typeof runCheck>[4] = {},
  snapshot = trackedSnapshot,
) {
  const before = snapshot(worktree, runDir);
  const result = await runCheck(check, worktree, logPath, env, options);
  const after = snapshot(worktree, runDir);
  const changed = new Set<string>();
  for (let i = 0; i < before.length; i++) {
    for (const path of new Set([...before[i]!.keys(), ...after[i]!.keys()])) {
      if (!isDeepStrictEqual(before[i]!.get(path), after[i]!.get(path))) changed.add(path);
    }
  }
  if (!changed.size) return result;
  const paths = [...changed].sort();
  const shown = paths.slice(0, 5).map((path) => {
    const bytes = Buffer.from(path, "latin1");
    try { return JSON.stringify(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)).replace(/\ufeff/g, "\\ufeff"); }
    catch { return `"${[...bytes].map((byte) => byte >= 32 && byte < 127 && byte !== 34 && byte !== 92 ? String.fromCharCode(byte) : `\\x${byte.toString(16).padStart(2, "0")}`).join("")}"`; }
  }).join(", ");
  const more = paths.length > 5 ? `, and ${paths.length - 5} more` : "";
  const mutationReason = `Check ${JSON.stringify(check.name)} changed tracked files (${shown}${more}). Checks must not edit tracked files.`;
  const output = readFileSync(logPath);
  appendFileSync(logPath, `${output.length && output.at(-1) !== 10 ? "\n" : ""}${mutationReason}\n`);
  return { ...result, passed: false, mutationReason, outputSha256: createHash("sha256").update(readFileSync(logPath)).digest("hex") };
}

const git = (worktree: string, ...args: string[]) =>
  orderGit(["-C", worktree, ...args], { encoding: "utf8", maxBuffer: Infinity });

/** The regular files that `to` has, that match the glob, and that are new or changed since `from`. */
function changedFiles(worktree: string, from: string, to: string, glob: string): string[] {
  const out = git(worktree, "diff-tree", "-r", "-z", "--no-renames", from, to, "--", `:(top,glob)${glob}`).split("\0");
  const files: string[] = [];
  // Pairs of ":<old mode> <new mode> <old hash> <new hash> <status>" and a path.
  for (let i = 0; i + 1 < out.length; i += 2) {
    if (out[i]!.split(" ")[1]!.startsWith("100")) files.push(out[i + 1]!);
  }
  return files;
}

export const eligibleFiles = (worktree: string, tree: string, glob: string) =>
  new Set(changedFiles(worktree, git(worktree, "hash-object", "-t", "tree", "/dev/null").trim(), tree, glob));

/** Whether the command would take this path for one file of the worktree, not for an option or a pattern. */
function literalFile(worktree: string, file: string): boolean {
  if (file.startsWith("-") || /[*?[\\]/.test(file)) return false;
  const path = join(worktree, file);
  try {
    // No link, at the end or on the way.
    return lstatSync(path).isFile() && realpathSync(path) === join(realpathSync(worktree), file);
  } catch {
    return false;
  }
}

function assertFiles(check: Check, files: string[], valid: (file: string) => boolean) {
  const refused = files.filter((file) => !valid(file));
  if (refused.length) {
    throw new Error(`${check.name} cannot run ${refused.map((file) => JSON.stringify(file)).join(", ")}: \
it takes paths from the repository root of regular files that match ${check.runFiles!.files}, with no leading "-" \
and none of * ? [ \\`);
  }
}

/** Refuses the files that a worker names, all at once, unless each one can be run on the files of `tree`. */
export function assertNamed(check: Check, worktree: string, tree: string, files: string[]) {
  const eligible = eligibleFiles(worktree, tree, check.runFiles!.files);
  assertFiles(check, files, (file) => eligible.has(file) && literalFile(worktree, file));
}

/** The files of a `runFiles` check that landing `to` on `from` adds or changes. One that it cannot take stops it. */
export function landingFiles(check: Check, worktree: string, from: string, to: string): string[] {
  const files = changedFiles(worktree, from, to, check.runFiles!.files).sort();
  assertFiles(check, files, (file) => literalFile(worktree, file));
  return files;
}

/**
 * The files that a worker names of a check that it may run only on what its order adds or changes since it left
 * `target`, all refused at once unless each one is such a file of `tree`.
 */
export function changedNamed(check: Check, worktree: string, target: string, tree: string, files: string[]): string[] {
  const base = git(worktree, "merge-base", "HEAD", `refs/heads/${target}`).trim();
  const changed = new Set(changedFiles(worktree, base, tree, check.runFiles!.files));
  const refused = files.filter((file) => !changed.has(file) || !literalFile(worktree, file));
  if (refused.length) {
    throw new Error(`${check.name} cannot run ${refused.map((file) => JSON.stringify(file)).join(", ")}: \
the order has to add or change the file, a regular one that matches ${check.runFiles!.files}, named by its path from \
the repository root`);
  }
  return [...new Set(files)].sort();
}

/** For an attempt whose record names no target. */
async function checkoutTarget(repo: string): Promise<string> {
  const loaded = await loadDefinition(directorySource(repo));
  if (!loaded.ok) throw new Error(`cannot read the merge target from ${join(repo, ".factory")}`);
  return loaded.definition.merge.target;
}

/**
 * The files of a `runFiles` check for an attempt: those that the branch or the worktree adds or changes since it left
 * the merge target, and those of `named` that `tree` still has.
 */
export async function pickFiles(
  check: Check,
  { repo, worktree, target }: { repo: string; worktree: string; target?: string },
  tree: string,
  named: string[],
): Promise<string[]> {
  // Not the attempt's base, which has the work of earlier steps.
  const base = git(worktree, "merge-base", "HEAD", `refs/heads/${target ?? (await checkoutTarget(repo))}`).trim();
  return filesSince(check, worktree, base, tree, named);
}

/** The files of a `runFiles` check that `tree` adds or changes since `from`, and those of `named` that it still has. */
export function filesSince(check: Check, worktree: string, from: string, tree: string, named: string[]): string[] {
  const glob = check.runFiles!.files;
  const eligible = eligibleFiles(worktree, tree, glob);
  const files = [...new Set([...changedFiles(worktree, from, tree, glob), ...named.filter((file) => eligible.has(file))])];
  assertFiles(check, files, (file) => literalFile(worktree, file));
  return files.sort();
}

/** A commit was read, and this release does not accept its factory definition. */
export class DefinitionRejected extends Error {}

/** The factory definition that `commit` holds. */
export async function definitionAt(repo: string, commit: string, { wt = true } = {}): Promise<FactoryDefinition> {
  const source = commitSource(repo, commit);
  const loaded = await loadDefinition(wt ? source : { ...source, defaultBranch: undefined });
  if (!loaded.ok) {
    const errors = loaded.problems
      .filter((p) => p.level === "error")
      .map((p) => `.factory/${p.file}${p.path}: ${p.message}`);
    throw new DefinitionRejected(`invalid factory definition at ${commit.slice(0, 7)}: ${errors.join("\n")}`);
  }
  return loaded.definition;
}

/** The checks that differ between two declarations: added, removed, different in a field, or moved among the others. */
export function changedChecks(before: Record<string, CheckSpec>, after: Record<string, CheckSpec>): string[] {
  const keptBefore = Object.keys(before).filter((name) => Object.hasOwn(after, name));
  const keptAfter = Object.keys(after).filter((name) => Object.hasOwn(before, name));
  return [...new Set([...Object.keys(after), ...Object.keys(before)])].filter(
    (name) => !isDeepStrictEqual(before[name], after[name]) || keptBefore.indexOf(name) !== keptAfter.indexOf(name),
  );
}

/**
 * The checks that differ between two definitions. Turning `layeredChecks` on or off changes what an ordinary merge
 * proves, so it changes every check of both.
 */
export function changedDeclarations(before: FactoryDefinition, after: FactoryDefinition): string[] {
  const [was, is] = [declaredChecks(before), declaredChecks(after)];
  if (Boolean(before.layeredChecks?.enabled) === Boolean(after.layeredChecks?.enabled)) return changedChecks(was, is);
  return ["x-churn.layeredChecks", ...new Set([...Object.keys(is), ...Object.keys(was)])];
}

/** The first file, by path, that `commit` has for a `runFiles` check. The worktree holds `commit`. */
export function firstFile(check: Check, worktree: string, commit: string): string | undefined {
  return [...eligibleFiles(worktree, commit, check.runFiles!.files)].sort().find((file) => literalFile(worktree, file));
}

/** The name of the log of a check, or of its run on `files`. */
export function logName(check: string, files?: string[]): string {
  const hash = files && createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 12);
  return `${check}${hash ? `.files.${hash}` : ""}.log`;
}

const selectionPath = (runDir: string) => join(runDir, "selected-files.json");

/** What the worker has asked of `runFiles` checks by name: each such check, with the files that it named. */
export function readSelections(runDir: string): Map<string, string[]> {
  const path = selectionPath(runDir);
  return new Map(existsSync(path) ? Object.entries(JSON.parse(readFileSync(path, "utf8"))) : []);
}

export async function saveSelection(runDir: string, name: string, files: string[]) {
  const selections = readSelections(runDir);
  selections.set(name, [...new Set([...(selections.get(name) ?? []), ...files])]);
  await writeFileAtomic(selectionPath(runDir), `${JSON.stringify(Object.fromEntries(selections))}\n`);
}

/**
 * The order's earlier pass of this check on the files of `tree`, or else a run of it (ADR 0033). A `runFiles` check
 * needs `files`, and any other takes none. Each file has a result and a pass of its own, and one run takes all that
 * have no pass.
 */
export async function passOrRun(
  db: Db,
  attemptId: string,
  check: Check,
  { worktree, runDir, tree, logDir, env, files, quiet, onStart, checkIn, onChunk }: {
    worktree: string;
    runDir: string;
    tree: string;
    logDir: string;
    env: NodeJS.ProcessEnv;
    files?: string[];
    quiet?: boolean;
    onChunk?: (chunk: Buffer) => void;
    onStart?: (pid: number) => void | Promise<void>;
    checkIn?: { minutes: number; notify: (elapsedMs: number, signal: AbortSignal) => Promise<void> };
  },
  { treeOf = filesTree, snapshot = trackedSnapshot, launch = spawn }: {
    treeOf?: typeof filesTree;
    snapshot?: typeof trackedSnapshot;
    launch?: typeof spawn;
  } = {},
) {
  // A worker never runs the whole command of a `runFiles` check.
  if (!files !== !check.runFiles) throw new Error(`${check.name} ${files ? "takes no" : "needs a selection of"} files`);
  // Without a file, the command of `runFiles` would run everything.
  if (files && !files.length) {
    console.log(`${check.name} passed: no files to run`);
    return [];
  }
  const command = files ? check.runFiles!.run : check.run;
  const found = [...new Set(files ?? [undefined])].map((file) => {
    const name = file === undefined ? check.name : fileProof(check.name, file);
    // Evidence lies outside the tree, so an earlier pass says nothing about it now.
    return { file, name, earlier: check.evidence ? undefined : findPass(db, attemptId, name, tree, command) };
  });
  const missing = found.filter(({ earlier }) => !earlier);
  let run: (Awaited<ReturnType<typeof guardedRunCheck>> & { logPath: string; ranAt: string }) | undefined;
  let held = false;
  if (missing.length) {
    const named = files && missing.map(({ file }) => file!);
    const logPath = join(logDir, logName(check.name, named));
    // An earlier check may have changed the files.
    const heldBefore = treeOf(worktree, runDir) === tree;
    const header = named && `tree ${tree}\nfiles ${JSON.stringify(named)}\n`;
    const ran = await guardedRunCheck(check, worktree, runDir, logPath, env, { files: named, header, quiet, onStart, checkIn, onChunk, launch }, snapshot);
    run = { ...ran, logPath, ranAt: new Date().toISOString() };
    held = ran.passed && heldBefore && treeOf(worktree, runDir) === tree;
    if (quiet && "mutationReason" in ran) console.log(ran.mutationReason);
  }
  const cached = found.length - missing.length;
  if (files && cached) console.log(`${check.name}: ${cached} of ${found.length} files already passed on this tree`);
  return found.map(({ name, earlier }) => {
    if (earlier) {
      if (!files) console.log(`${name} already passed on these files at ${earlier.ranAt}, log ${earlier.logPath}`);
      return { name, ...earlier, ran: false };
    }
    const result = { name, ...run!, ran: true };
    if (result.passed && held) recordPass(db, attemptId, tree, result);
    return result;
  });
}

/** What every check inherits, when it is there (ADR 0095). */
const BASELINE = [
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TMP", "TEMP", "TERM", "COLORTERM", "LANG", "LANGUAGE", "LC_ALL",
  "LC_ADDRESS", "LC_COLLATE", "LC_CTYPE", "LC_IDENTIFICATION", "LC_MEASUREMENT", "LC_MESSAGES", "LC_MONETARY",
  "LC_NAME", "LC_NUMERIC", "LC_PAPER", "LC_TELEPHONE", "LC_TIME",
];

/** The factory's own marks, which no declaration can inherit. */
const MARKS = ["CHURN_WORKER", "CHURN_ATTEMPT", "CHURN_CHECK", "CHURN_CHECK_ENV", "CHURN_EVIDENCE", "CHURN_PLAN"];

/** Ends the log of a failed check. Under 200 characters, so that an excerpt does not cut it. */
const SHORT_ENVIRONMENT_HINT = "churn: a check gets only a short environment. If this command needs another variable, " +
  "name it in the check's `inheritEnv` in factory.yaml. The failure may have another cause.";

/** Of `source`, the baseline and the variables in `names`. */
export function shortEnvironment(source: NodeJS.ProcessEnv, names: string[] = []): NodeJS.ProcessEnv {
  return Object.fromEntries(
    [...BASELINE, ...names]
      // A name such as `__proto__` passes the schema, so only the source's own properties count.
      .filter((name) => !MARKS.includes(name) && Object.hasOwn(source, name))
      .map((name) => [name, source[name]]),
  );
}

/**
 * `DEFINITION_COMMAND`, in this process: through `sh` it might not be found, or be of another runtime. Without a source
 * it fails.
 */
async function checkDefinition({ definition }: Check, logPath: string, quiet?: boolean) {
  let ok = false;
  let lines: string[];
  try {
    if (definition) {
      ({ ok, lines } = await definition());
      if (ok) lines = [...lines, "The factory definition is valid."];
    } else lines = ["churn: no definition source was given for this check"];
  } catch (error) {
    ok = false;
    lines = [`churn: the definition source could not be checked: ${(error as Error).message}`];
  }
  const output = lines.map((line) => `${line}\n`).join("");
  mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
  writeFileSync(logPath, output, { mode: 0o600 });
  if (!quiet) process.stdout.write(output);
  return {
    command: DEFINITION_COMMAND,
    exitCode: ok ? 0 : 1,
    passed: ok,
    timedOut: false,
    outputSha256: createHash("sha256").update(output).digest("hex"),
  };
}

/**
 * Runs one check in its own process group, keeping its output in `logPath` and, unless `quiet`, showing it here. With
 * `files`, it runs the command of `runFiles` on them. The command begins only after `onStart` has returned with the
 * ID of its process group. It inherits from `env` what `shortEnvironment` takes for its `inheritEnv` and for `set`, the
 * names that the runtime itself set; with `whole`, for a command that no factory declares, all of it.
 */
export async function runCheck(
  check: Check,
  worktree: string,
  logPath: string,
  env = process.env,
  { files, header, quiet, onStart, checkIn, onChunk, set = [], whole, launch = spawn }: {
    files?: string[];
    header?: string;
    quiet?: boolean;
    onChunk?: (chunk: Buffer) => void;
    onStart?: (pid: number) => void | Promise<void>;
    checkIn?: { minutes: number; notify: (elapsedMs: number, signal: AbortSignal) => Promise<void> };
    set?: string[];
    whole?: boolean;
    launch?: typeof spawn;
  } = {},
) {
  const command = files ? check.runFiles!.run : check.run;
  // No process, so nothing to tell `onStart`.
  if (!files && command === DEFINITION_COMMAND) return checkDefinition(check, logPath, quiet);
  // The shell waits for a line on fd 3. If this process dies first, it reads the end of the pipe and runs nothing. The
  // gate is on the first line of the command, so that the shell's messages keep their line numbers.
  const gate = onStart ? "read -r _ <&3 || exit 1; exec 3<&-; " : "";
  // The files are arguments of the shell and never part of its source. A trailing newline would end the command early.
  const args = files ? ["-c", `${gate}${command.trimEnd()} "$@"`, "sh", ...files] : ["-c", `${gate}${command}`];
  mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
  const log = openSync(logPath, "w", 0o600);
  if (header) writeSync(log, header);
  // `env` is the wrapper's environment, never the agent's.
  // No check sees the evidence that this process was told of, only its own.
  const { CHURN_WORKER: _, CHURN_EVIDENCE: __, CHURN_PLAN: ___, ...unmarked } = env;
  const inherited = whole ? unmarked : shortEnvironment(env, [...(check.inheritEnv ?? []), ...set]);
  const { dir, plan } = check.evidence ?? {};
  // A signal ends `churn check` and `churn merge` here, with the check. A process that already listens for one, as the wrapper
  // of an attempt does once its agent has exited, has its own answer to it and goes on. It listens before the spawn, as
  // a command without a gate begins at once.
  let abandoned = false;
  const delivery = new AbortController();
  let reminder: NodeJS.Timeout | undefined;
  const cancelReminder = () => { clearTimeout(reminder); delivery.abort(); };
  const abandon = () => {
    if (abandoned) return;
    abandoned = true;
    cancelReminder();
    void stop().finally(() => process.exit(1));
  };
  // For an abandoned call, which must not return and let its caller go on before the process exits.
  const never = () => new Promise<never>(() => {});
  const signals = ["SIGHUP", "SIGTERM", "SIGINT"] as const;
  for (const signal of signals.filter((signal) => process.listenerCount(signal) === 0)) process.on(signal, abandon);
  // Nobody watches the terminal, so a check that asks something gets no answer.
  const child = launch("sh", args, {
    cwd: worktree,
    // What the check runs is no act of the owner's.
    env: { ...inherited, CHURN_CHECK: "1", ...(dir && { CHURN_EVIDENCE: dir }), ...(plan && { CHURN_PLAN: plan }) },
    stdio: ["ignore", "pipe", "pipe", ...(onStart ? ["pipe" as const] : [])],
    detached: true,
  });
  // A shell that has ended breaks the pipe. Its exit status tells that.
  const release = child.stdio[3] as Writable | null | undefined;
  release?.on("error", () => {});
  for (const [from, to] of [[child.stdout!, process.stdout], [child.stderr!, process.stderr]] as const) {
    from.on("data", (chunk: Buffer) => {
      writeSync(log, chunk);
      if (onChunk) onChunk(chunk);
      else if (!quiet) to.write(chunk);
    });
  }

  // The shell's id names its group while the shell or a member of the group is there. Once the shell is reaped, a
  // process with that id shows that the group had ended and the id was given out again. A group that was once seen to be
  // gone is never signalled again.
  let gone = false;
  const running = () => {
    const { pid, exitCode, signalCode } = child;
    const reaped = exitCode !== null || signalCode !== null;
    gone ||= pid === undefined || !alive(-pid) || (reaped && alive(pid));
    return !gone;
  };
  /** Says whether the signal went out. */
  const signalGroup = (signal: NodeJS.Signals) => {
    if (!running()) return false;
    try {
      process.kill(-child.pid!, signal);
      return true;
    } catch (error) {
      if (!["ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code!)) throw error;
      return false;
    }
  };

  // One stop for every reason to stop, so that none cuts the grace short or begins it again.
  let stopped: Promise<void> | undefined;
  const stop = () =>
    (stopped ??= (async () => {
      if (!signalGroup("SIGTERM")) return;
      noteStop(child.pid!);
      for (const end = performance.now() + KILL_GRACE_MS; running(); await sleep(STOP_POLL_MS)) {
        if (performance.now() >= end) {
          signalGroup("SIGKILL");
          return;
        }
      }
    })());

  let timedOut = false;
  let drain: NodeJS.Timeout | undefined;
  const deadline = setTimeout(
    () => {
      timedOut = true;
      cancelReminder();
      void stop();
    },
    Math.min(check.timeoutMinutes * 60_000, 2 ** 31 - 1),
  );
  try {
    const closed = once(child, "close");
    child.once("exit", () => {
      cancelReminder();
      clearTimeout(deadline);
      void stop();
      // A process that left the group may still hold the pipes.
      drain = setTimeout(() => {
        child.stdout!.destroy();
        child.stderr!.destroy();
      }, KILL_GRACE_MS);
    });
    // Without a pid the spawn failed, and `closed` rejects with the reason.
    if (onStart && child.pid !== undefined) {
      try {
        await onStart(child.pid);
      } catch (error) {
        await stop();
        await closed;
        if (abandoned) await never();
        throw error;
      }
      if (!abandoned) release!.end("\n");
    }
    if (checkIn && child.pid !== undefined && !abandoned && !timedOut && child.exitCode === null && child.signalCode === null) {
      const started = performance.now();
      const interval = checkIn.minutes * 60_000;
      const arm = () => {
        const elapsed = performance.now() - started;
        if (elapsed >= interval) {
          void Promise.resolve().then(() => checkIn.notify(elapsed, delivery.signal)).catch(() => {});
        } else {
          reminder = setTimeout(arm, Math.min(interval - elapsed, 2 ** 31 - 1));
        }
      };
      arm();
    }
    const [exitCode] = (await closed) as [number | null];
    await stop();
    if (abandoned) await never();
    const passed = exitCode === 0 && !timedOut;
    if (!passed && !whole) {
      const output = readFileSync(logPath);
      const line = `${output.length && output.at(-1) !== 10 ? "\n" : ""}${SHORT_ENVIRONMENT_HINT}\n`;
      writeSync(log, line);
      if (!quiet) process.stdout.write(line);
    }
    return {
      command,
      exitCode,
      passed,
      timedOut,
      outputSha256: createHash("sha256").update(readFileSync(logPath)).digest("hex"),
    };
  } finally {
    cancelReminder();
    clearTimeout(deadline);
    clearTimeout(drain);
    closeSync(log);
    for (const signal of signals) process.off(signal, abandon);
  }
}
