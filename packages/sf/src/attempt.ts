import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, lstatSync, readFileSync, watch } from "node:fs";
import { join } from "node:path";
import { launchEnvironment } from "@sf/agents";
import { loadUserConfig } from "@sf/definition";
import { createHcDriver } from "@sf/hc";
import { readResult, writeFileAtomic } from "@sf/journal";
import type { AttemptRecord } from "./start.ts";

const REPORTED_GRACE_MS = 5_000;
const KILL_GRACE_MS = 5_000;

type AgentEnd = { exitCode: number | null; signal: NodeJS.Signals | null; timedOut: boolean };

/** Runs the agent on this terminal until it exits, reports, or runs out of time. */
async function runAgent(record: AttemptRecord, runDir: string): Promise<AgentEnd> {
  const config = await loadUserConfig(process.env.SF_CONFIG_DIR!);
  const env = launchEnvironment(config, record, { ...process.env, ...record.env });
  const result = join(runDir, "result.json");

  let timedOut = false;
  let reported: NodeJS.Timeout | undefined;
  let kill: NodeJS.Timeout | undefined;
  let signalGroup = (_signal: NodeJS.Signals) => {};
  const end = () => {
    signalGroup("SIGTERM");
    kill ??= setTimeout(() => signalGroup("SIGKILL"), KILL_GRACE_MS);
  };
  const deadline = setTimeout(
    () => {
      timedOut = !existsSync(result);
      end();
    },
    Math.min(record.limits.minutes * 60_000, 2 ** 31 - 1),
  );
  const watcher = watch(runDir, () => {
    if (reported || timedOut || !existsSync(result)) return;
    clearTimeout(deadline);
    reported = setTimeout(end, REPORTED_GRACE_MS);
  });

  try {
    // Its own process group, so that the agent and what it starts can be ended together.
    const [program, ...args] = record.argv;
    const agent = spawn(program!, args, { env, stdio: "inherit", detached: true });
    await once(agent, "spawn");
    signalGroup = (signal) => {
      try {
        process.kill(-agent.pid!, signal);
      } catch (error) {
        // The group is gone, or holds only processes that have already ended.
        if (!["ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code!)) throw error;
      }
    };
    // The terminal signals only this process's group, so pass its signals on.
    process.on("SIGWINCH", () => signalGroup("SIGWINCH"));
    process.on("SIGINT", () => signalGroup("SIGINT"));
    process.on("SIGHUP", end);
    process.on("SIGTERM", end);

    const [exitCode, signal] = await once(agent, "exit");
    signalGroup("SIGKILL");
    return { exitCode, signal, timedOut };
  } finally {
    clearTimeout(deadline);
    clearTimeout(reported);
    clearTimeout(kill);
    watcher.close();
  }
}

/** Lines of an untracked file. Like `git diff --numstat`, a binary file has none. */
function lineCount(path: string): number {
  const stats = lstatSync(path);
  if (stats.isSymbolicLink()) return 1;
  if (!stats.isFile()) return 0;
  const bytes = readFileSync(path);
  if (bytes.length === 0 || bytes.includes(0)) return 0;
  return bytes.toString().replace(/\n$/, "").split("\n").length;
}

function changedLines(worktree: string, base: string): number {
  const git = (...args: string[]) => execFileSync("git", ["-C", worktree, ...args], { encoding: "utf8", maxBuffer: Infinity });
  let lines = 0;
  for (const row of git("diff", "--numstat", "--no-ext-diff", "--no-textconv", base, "--").split("\n")) {
    const [added, removed] = row.split("\t");
    lines += (Number(added) || 0) + (Number(removed) || 0);
  }
  for (const file of git("ls-files", "--others", "--exclude-standard", "-z").split("\0")) {
    if (file) lines += lineCount(join(worktree, file));
  }
  return lines;
}

export async function attempt(runDir: string): Promise<void> {
  const record: AttemptRecord = JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));
  const startedAt = new Date().toISOString();
  // An agent that could not start is one that ended without a report.
  const ended = await runAgent(record, runDir).catch((error: Error): AgentEnd => {
    console.error(error.message);
    return { exitCode: null, signal: null, timedOut: false };
  });

  const report = await readResult(runDir, record.id);
  const changed = changedLines(record.worktree, record.base);
  let result = ended.timedOut ? "over_minutes" : report ? "reported" : "no_report";
  if (result === "reported" && record.limits.diffLines !== undefined && changed > record.limits.diffLines) result = "over_diff";

  const summary = {
    result,
    ...(report && { outcome: report.outcome }),
    changedLines: changed,
    exitCode: ended.exitCode,
    signal: ended.signal,
    startedAt,
    endedAt: new Date().toISOString(),
  };
  await writeFileAtomic(join(runDir, "attempt-result.json"), `${JSON.stringify(summary, null, 2)}\n`);
  if (process.env.HC_TERMINAL_ID) {
    const hc = createHcDriver();
    await hc.label(process.env.HC_TERMINAL_ID, { "sf.result": result });
    await hc.close();
  }
  process.exitCode = result === "reported" ? 0 : 1;
}
