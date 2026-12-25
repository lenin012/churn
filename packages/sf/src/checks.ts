import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { closeSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { CheckSpec } from "@sf/contracts";

const KILL_GRACE_MS = 5_000;

export type Check = CheckSpec & { name: string };

/** Runs one check in its own process group, showing its output here and keeping it in `logPath`. */
export async function runCheck(check: Check, worktree: string, logPath: string) {
  mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
  const log = openSync(logPath, "w", 0o600);
  // The wrapper's own environment, never the agent's.
  const { SF_WORKER: _, ...env } = process.env;
  // Nobody watches the terminal, so a check that asks something gets no answer.
  const child = spawn("sh", ["-c", check.run], { cwd: worktree, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]] as const) {
    from.on("data", (chunk: Buffer) => {
      writeSync(log, chunk);
      to.write(chunk);
    });
  }

  const signalGroup = (signal: NodeJS.Signals) => {
    try {
      process.kill(-child.pid!, signal);
    } catch (error) {
      if (!["ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code!)) throw error;
    }
  };
  // A killed terminal ends the wrapper here; `sf reconcile` then ends the attempt.
  const abandon = () => {
    signalGroup("SIGKILL");
    process.exit(1);
  };
  const signals = ["SIGHUP", "SIGTERM", "SIGINT"] as const;
  for (const signal of signals) process.on(signal, abandon);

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
      command: check.run,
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
