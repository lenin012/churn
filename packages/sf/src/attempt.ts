import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { launchEnvironment, readDirection } from "@sf/agents";
import { loadUserConfig } from "@sf/definition";
import type { HcDriver, HcTerminal } from "@sf/contracts";
import { createHcDriver } from "@sf/hc";
import { readReport, writeFileAtomic } from "@sf/journal";
import type { AttemptRecord } from "./start.ts";

// For the agent to finish writing its transcript, or to show that it is not done after all.
const STOPPED_GRACE_MS = 5_000;
const KILL_GRACE_MS = 5_000;

type AgentEnd = { exitCode: number | null; signal: NodeJS.Signals | null; timedOut: boolean };

/** Follows the status that the agent on this terminal reports to hc. */
async function watchStatus(hc: HcDriver, attempt: string, signal: AbortSignal, changed: (terminal: HcTerminal) => void) {
  for await (const event of hc.events({ "sf.attempt": attempt }, signal)) {
    const terminals = event.type === "snapshot" ? event.terminals : event.type === "changed" ? [event.terminal] : [];
    const own = terminals.find((terminal) => terminal.address === process.env.HC_TERMINAL_ID);
    if (own) changed(own);
  }
}

/** Runs the agent on this terminal until it exits, stops working, or runs out of time. */
async function runAgent(record: AttemptRecord, hc: HcDriver): Promise<AgentEnd> {
  const config = await loadUserConfig(process.env.SF_CONFIG_DIR!);
  const env = launchEnvironment(config, record, { ...process.env, ...record.env });

  let timedOut = false;
  let stopped: NodeJS.Timeout | undefined;
  let kill: NodeJS.Timeout | undefined;
  let signalGroup = (_signal: NodeJS.Signals) => {};
  const end = () => {
    signalGroup("SIGTERM");
    kill ??= setTimeout(() => signalGroup("SIGKILL"), KILL_GRACE_MS);
  };
  const deadline = setTimeout(
    () => {
      // An agent that has already stopped was not cut off.
      timedOut = !stopped;
      end();
    },
    Math.min(record.limits.minutes * 60_000, 2 ** 31 - 1),
  );
  const watching = new AbortController();
  if (process.env.HC_TERMINAL_ID) {
    watchStatus(hc, record.id, watching.signal, ({ status, turn }) => {
      if (status?.state === "working" || status?.state === "blocked") {
        clearTimeout(stopped);
        stopped = undefined;
      } else if (status && turn > 0) {
        // hc counts a turn each time the status leaves "working", so this agent has worked.
        stopped ??= setTimeout(end, STOPPED_GRACE_MS);
      }
    }).catch((error: Error) => console.error(error.message));
  }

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
    clearTimeout(stopped);
    clearTimeout(kill);
    watching.abort();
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
  const hc = createHcDriver();
  // An agent that could not start is one that ended without a report.
  const ended = await runAgent(record, hc).catch((error: Error): AgentEnd => {
    console.error(error.message);
    return { exitCode: null, signal: null, timedOut: false };
  });

  const direction = record.transcriptPath ? await readDirection(record.transcriptPath) : undefined;
  const report = direction?.lastMessage === undefined ? undefined : readReport(direction.lastMessage);
  const changed = changedLines(record.worktree, record.base);
  let result = ended.timedOut ? "over_minutes" : report?.outcome ? "reported" : "no_report";
  if (result === "reported" && record.limits.diffLines !== undefined && changed > record.limits.diffLines) result = "over_diff";

  const summary = {
    result,
    ...report,
    denied: direction?.denied ?? [],
    changedLines: changed,
    exitCode: ended.exitCode,
    signal: ended.signal,
    startedAt,
    endedAt: new Date().toISOString(),
  };
  await writeFileAtomic(join(runDir, "attempt-result.json"), `${JSON.stringify(summary, null, 2)}\n`);
  if (process.env.HC_TERMINAL_ID) await hc.label(process.env.HC_TERMINAL_ID, { "sf.result": result });
  await hc.close();
  process.exitCode = result === "reported" ? 0 : 1;
}
