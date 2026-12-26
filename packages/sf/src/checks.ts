import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CheckSpec } from "@sf/contracts";
import { type Db, fileProof, findPass, recordPass } from "./db.ts";

const KILL_GRACE_MS = 5_000;

export type Check = CheckSpec & { name: string };

/** The git tree that a commit of the worktree would have now. The real index is not touched. */
export function filesTree(worktree: string, runDir: string): string {
  // An empty index, not a copy: a copy is newer than the files, so git could miss a same-size edit of the same second.
  const index = join(runDir, `index.${process.pid}`);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", worktree, ...args], { env: { ...process.env, GIT_INDEX_FILE: index }, encoding: "utf8" });
  try {
    git("read-tree", "HEAD");
    git("add", "-A");
    return git("write-tree").trim();
  } finally {
    rmSync(index, { force: true });
  }
}

/**
 * The order's earlier pass of this check on the files of `tree`, or else a run of it (ADR 0033). With `files`, each one
 * has a result and a pass of its own, and one run takes all that have no pass.
 */
export async function passOrRun(
  db: Db,
  attemptId: string,
  check: Check,
  { worktree, runDir, tree, logDir, env, files, quiet }: {
    worktree: string;
    runDir: string;
    tree: string;
    logDir: string;
    env: NodeJS.ProcessEnv;
    files?: string[];
    quiet?: boolean;
  },
) {
  // Without a file, the command of `runFiles` would run everything.
  if (files && (!check.runFiles || !files.length)) throw new Error(`${check.name} takes no run of these files`);
  const command = files ? check.runFiles!.run : check.run;
  const found = [...new Set(files ?? [undefined])].map((file) => {
    const name = file === undefined ? check.name : fileProof(check.name, file);
    return { file, name, earlier: findPass(db, attemptId, name, tree, command) };
  });
  const missing = found.filter(({ earlier }) => !earlier);
  let run: (Awaited<ReturnType<typeof runCheck>> & { logPath: string; ranAt: string }) | undefined;
  let held = false;
  if (missing.length) {
    const named = files && missing.map(({ file }) => file!);
    const suffix = named ? `.files.${createHash("sha256").update(JSON.stringify(named)).digest("hex").slice(0, 12)}` : "";
    const logPath = join(logDir, `${check.name}${suffix}.log`);
    // An earlier check may have changed the files.
    const heldBefore = filesTree(worktree, runDir) === tree;
    const ran = await runCheck(check, worktree, logPath, env, { files: named, quiet });
    run = { ...ran, logPath, ranAt: new Date().toISOString() };
    held = heldBefore && filesTree(worktree, runDir) === tree;
  }
  return found.map(({ name, earlier }) => {
    if (earlier) {
      console.log(`${name} already passed on these files at ${earlier.ranAt}, log ${earlier.logPath}`);
      return { name, ...earlier, ran: false };
    }
    const result = { name, ...run!, ran: true };
    if (result.passed && held) recordPass(db, attemptId, tree, result);
    return result;
  });
}

/**
 * Runs one check in its own process group, keeping its output in `logPath` and, unless `quiet`, showing it here. With
 * `files`, it runs the command of `runFiles` on them.
 */
export async function runCheck(
  check: Check,
  worktree: string,
  logPath: string,
  env = process.env,
  { files, quiet }: { files?: string[]; quiet?: boolean } = {},
) {
  const command = files ? check.runFiles!.run : check.run;
  // The files are arguments of the shell and never part of its source. A trailing newline would end the command early.
  const args = files ? ["-c", `${command.trimEnd()} "$@"`, "sh", ...files] : ["-c", command];
  mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
  const log = openSync(logPath, "w", 0o600);
  // `env` is the wrapper's environment, never the agent's.
  const { SF_WORKER: _, ...unmarked } = env;
  // Nobody watches the terminal, so a check that asks something gets no answer.
  const child = spawn("sh", args, { cwd: worktree, env: unmarked, stdio: ["ignore", "pipe", "pipe"], detached: true });
  for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]] as const) {
    from.on("data", (chunk: Buffer) => {
      writeSync(log, chunk);
      if (!quiet) to.write(chunk);
    });
  }

  const signalGroup = (signal: NodeJS.Signals) => {
    try {
      process.kill(-child.pid!, signal);
    } catch (error) {
      if (!["ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code!)) throw error;
    }
  };
  // A signal ends `sf check` and `sf merge` here, with the check. A process that already listens for one, as the wrapper
  // of an attempt does once its agent has exited, has its own answer to it and goes on.
  const abandon = () => {
    signalGroup("SIGKILL");
    process.exit(1);
  };
  const signals = ["SIGHUP", "SIGTERM", "SIGINT"] as const;
  for (const signal of signals.filter((signal) => process.listenerCount(signal) === 0)) process.on(signal, abandon);

  let timedOut = false;
  let kill: NodeJS.Timeout | undefined;
  let drain: NodeJS.Timeout | undefined;
  const deadline = setTimeout(
    () => {
      timedOut = true;
      signalGroup("SIGTERM");
      kill = setTimeout(() => signalGroup("SIGKILL"), KILL_GRACE_MS);
    },
    Math.min(check.timeoutMinutes * 60_000, 2 ** 31 - 1),
  );
  try {
    const closed = once(child, "close");
    child.once("exit", () => {
      signalGroup("SIGKILL");
      // A process that left the group may still hold the pipes.
      drain = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, KILL_GRACE_MS);
    });
    const [exitCode] = (await closed) as [number | null];
    return {
      command,
      exitCode,
      passed: exitCode === 0 && !timedOut,
      timedOut,
      outputSha256: createHash("sha256").update(readFileSync(logPath)).digest("hex"),
    };
  } finally {
    clearTimeout(deadline);
    clearTimeout(kill);
    clearTimeout(drain);
    closeSync(log);
    for (const signal of signals) process.off(signal, abandon);
  }
}
