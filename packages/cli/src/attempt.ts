import { spawn } from "node:child_process";
import { once } from "node:events";
import { accessSync, constants, lstatSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  checkEnvironment, codexCheckEnvFile, codexProblem, confirmCodexHook, executable, launchEnvironment,
} from "@churn/agents";
import { loadUserConfig } from "@churn/definition";
import type { AnnouncedSession, HcDriver, HcTerminal } from "@churn/contracts";
import { createHcDriver } from "@churn/hc";
import { readReport, statePaths, writeFileAtomic } from "@churn/journal";
import { wtDriver } from "@churn/wt";
import { assertAttemptAdmitted } from "./admission.ts";
import { definitionAt, filesTree, passOrRun, pickFiles, readSelections, runCheck, shortEnvironment } from "./checks.ts";
import { keepCodexMeter } from "./codex-meter.ts";
import {
  approveHomePatch, attemptOrder, clearSetupGroup, completeHomePatch, type Db, fileProof, findPass, finishAttempt, foremanOrder,
  isLastTask, isStopped, laneDefinitionOf, lock,
  openDb, orderOfAttempt, orderTitle, proposeHomePatch, recordProof, recordResult, setAttemptGroup, setHeadCommit,
  setLateSession, setPreTurn, settleNotStarted, workOf, recheckClaim, workerHarness,
} from "./db.ts";
import { boundOf, claimLaunch, currentAuthority, settleLaunch } from "./delegated-spend.ts";
import { DelegationError } from "./delegation.ts";
import { admittedOrders, superviseDelegated, wakeDetached, wakeQueued, wakeReleased } from "./detach.ts";
import { assertOnlyCopy, copyProblem, makePatch, registeredHome } from "./home-patch.ts";
import { askLeadAgain } from "./lead-run.ts";
import { orderGit } from "./order-git.ts";
import { confirmedRejection, settleRejection } from "./rejection.ts";
import { type Finding, readFindings } from "./review-findings.ts";
import { changedSinceRead, TOO_LARGE, verdicts } from "./review.ts";
import { loadFactory, type AdapterOf, type AttemptRecord } from "./start.ts";
import { pathsOfRun } from "./state.ts";
import { startAllowances } from "./worker-allowance.ts";
import { onChosenHarness } from "./worker-harness.ts";
import { takeTurn } from "./test-line.ts";
import { transcriptReader, workerAdapter } from "./worker-adapter.ts";

// For the agent to finish writing its transcript, or to show that it is not done after all.
// Only tests set the override.
const STOPPED_GRACE_MS = Number(process.env.CHURN_STOPPED_GRACE_MS) || 5_000;
const KILL_GRACE_MS = 5_000;
// For hc to answer a subscription, and to pass on the last status of an agent that has exited.
const WATCH_LIMIT_MS = 5_000;
const LAST_STATUS_MS = Number(process.env.CHURN_LAST_STATUS_MS) || 500;
// How long a reported agent without an hc status must write nothing before it is ended (ADR 0090). Only tests set the
// override.
const REPORT_QUIET_MS = Number(process.env.CHURN_REPORT_QUIET_MS) || 60_000;
const REPORT_POLL_MS = Math.min(1_000, REPORT_QUIET_MS / 10);

export type AgentEnd = {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  /** Whether hc saw the agent at work. */
  worked: boolean;
  /** Whether there is evidence that no turn had begun, which missing telemetry is not. */
  preTurn: boolean;
  /** Whether the wrapper was told to end, as when its terminal is closed. */
  closed: boolean;
  /** The kind of startup prompt that the agent still waited at when it ended. */
  prompt?: string;
  /** Why no agent ran, in words that name no command and no value. */
  failure?: string;
  /** Another wrapper has taken this attempt's launch, so this one records nothing. */
  duplicate?: true;
  /** The caller refused admission immediately before spawn. */
  admissionRefused?: true;
  /** A locked database stopped the start, so no agent ran. */
  locked?: true;
  /** Set if the agent was ended because it had reported, then stayed quiet while hc showed no status. */
  endReason?: "transcript_quiet";
  /** Set if a late-bound agent ran and no session of it is recorded. */
  unannounced?: true;
};

export function settlementReport(message: string | undefined, review: AttemptRecord["review"]) {
  const parsed = message === undefined ? undefined : readReport(message, review?.outcomes);
  const { feedback, ...cleaned } = parsed ?? { summary: "" };
  let report: (ReturnType<typeof readReport> & { findings?: Finding[] }) | undefined = parsed ? cleaned : undefined;
  const format = review?.findings;
  if (format && report?.outcome && [...verdicts, TOO_LARGE].includes(report.outcome)) {
    const read = readFindings(report.summary, format.earlier, report.outcome);
    report = "problems" in read
      ? { commit: report.commit, summary: ["The review does not count. Fix these fields of its findings:", ...read.problems, "", report.summary].join("\n") }
      : { ...report, ...read };
  }
  return { report, ...(report?.outcome && feedback && { feedback }) };
}

/** What the wrapper of a late-bound start does with the agent's stdout. */
export type LateBinding = {
  announced: (line: string, env: NodeJS.ProcessEnv) => AnnouncedSession | undefined;
  keepSession: (session: AnnouncedSession) => Promise<void>;
};

export function lateSessionBinding(
  adapter: ReturnType<AdapterOf>,
  keepSession: (session: AnnouncedSession) => Promise<void>,
): LateBinding {
  return {
    announced: (line, env) => {
      const session = "announcedSession" in adapter ? adapter.announcedSession(line, env) : undefined;
      return session?.sessionId && isAbsolute(session.transcriptPath) ? session : undefined;
    },
    keepSession,
  };
}

const atPrompt = (prompt: string | undefined) => (prompt ? `, while it waited at a startup prompt (${prompt})` : "");
const closedEarly = (prompt: string | undefined, did = "began a turn") =>
  `the terminal was closed before the agent ${did}${atPrompt(prompt)}`;

/** Why an agent that never began a turn, or never announced its session, ended. */
function unbegun({ failure, closed, timedOut, prompt, exitCode, signal, unannounced }: AgentEnd, minutes: number): string {
  if (failure) return failure;
  const [did, do_] = unannounced ? ["announced its session", "announce its session"] : ["began a turn", "begin a turn"];
  if (closed) return closedEarly(prompt, did);
  const how = timedOut
    ? `the agent did not ${do_} within ${minutes} minutes`
    : `the agent exited before it ${did} (${signal ? `signal ${signal}` : `exit code ${exitCode}`})`;
  return `${how}${atPrompt(prompt)}`;
}

/**
 * Echoes the agent's stdout, and offers each whole line to `bind` until one binds. A line is echoed only once `bind` has
 * settled. After a failed write the output is still read, so that the agent is not held up.
 */
async function relay(output: NodeJS.ReadableStream, bind: (line: string) => Promise<boolean>, destination: NodeJS.WriteStream = process.stdout) {
  let broken = false;
  destination.on("error", () => (broken = true));
  // No wait for "drain", which a closed terminal never sends.
  const echo = (bytes: Buffer) =>
    new Promise<void>((resolve) => {
      if (broken || bytes.length === 0) return resolve();
      destination.write(bytes, (error) => {
        if (error) broken = true;
        resolve();
      });
    });
  let bound = false;
  // Split as bytes, so that a character that is cut across two writes stays whole.
  let held = Buffer.alloc(0);
  try {
    for await (const chunk of output) {
      held = Buffer.concat([held, chunk as Buffer]);
      for (let end; !bound && (end = held.indexOf(10)) >= 0; held = held.subarray(end + 1)) {
        bound = await bind(held.toString("utf8", 0, end));
        await echo(held.subarray(0, end + 1));
      }
      if (!bound) continue;
      await echo(held);
      held = Buffer.alloc(0);
    }
  } finally {
    await echo(held);
  }
}

/** The error of a command or a system call quotes it, so only its code is passed on. */
export function startFailure(error: NodeJS.ErrnoException & { status?: number }): string {
  const safe = error.syscall === undefined && error.status === undefined;
  return `the agent could not be started: ${safe ? error.message : (error.code ?? "a command of its environment failed")}`;
}

/** A worker that runs in a checkout of its own. `launched` is told once its process exists. */
export interface IsolatedLaunch {
  cwd: string;
  launched: () => void;
}

export function placementFailure(path: string, why: string): Error {
  return new Error(`checkout placement failed: cannot use ${path}: ${why}`);
}

/** Synchronous, so that nothing can come between the check and the launch that follows it. */
function assertPlaced(path: string): void {
  try {
    if (!statSync(path).isDirectory()) throw new Error("not a directory");
    accessSync(path, constants.R_OK | constants.X_OK);
  } catch (error) {
    throw placementFailure(path, (error as Error).message);
  }
}

/** Follows the status that the agent on this terminal reports to hc. `ready` is called once hc has answered. */
async function watchStatus(
  hc: HcDriver,
  attempt: string,
  signal: AbortSignal,
  changed: (terminal: HcTerminal) => void,
  ready: () => void,
) {
  for await (const event of hc.events({ "churn.attempt": attempt }, signal)) {
    const terminals = event.type === "snapshot" ? event.terminals : event.type === "changed" ? [event.terminal] : [];
    const own = terminals.find((terminal) => terminal.address === process.env.HC_TERMINAL_ID);
    if (own) changed(own);
    ready();
  }
}

const groupSignal = (group: number) => (signal: NodeJS.Signals) => {
  try {
    process.kill(-group, signal);
  } catch (error) {
    // The group is gone, or holds only processes that have already ended.
    if (!["ESRCH", "EPERM"].includes((error as NodeJS.ErrnoException).code!)) throw error;
  }
};

/**
 * Runs the agent on this terminal until it exits, stops working, or runs out of time. `note` is told why no turn has
 * begun while that is so at a prompt or a closed terminal, and `null` when the prompt goes or a turn turns out to have
 * begun. `grouped` is told the agent's process group as soon as there is one.
 */
export async function runAgent(
  record: AttemptRecord,
  runDir: string,
  hc: HcDriver,
  note: (reason: string | null) => void,
  grouped: (group: number) => void,
  setupFinished: (group: number) => void | Promise<void>,
  claim: () => Promise<boolean>,
  admit: () => Promise<boolean>,
  late?: LateBinding,
  cancellation?: AbortSignal,
  isolated?: IsolatedLaunch,
): Promise<AgentEnd> {
  // Before any secret is read.
  await assertAttemptAdmitted(record);
  const config = await loadUserConfig(process.env.CHURN_CONFIG_DIR!);
  const inherited: NodeJS.ProcessEnv = { ...process.env, ...record.env };
  if (config.side !== undefined) {
    // The session is the terminal's, not what the attempt's record says.
    if (process.env.HC_SESSION === undefined) delete inherited.HC_SESSION;
    else inherited.HC_SESSION = process.env.HC_SESSION;
  }
  // The account of an isolated worker is judged by its checkout, not by where the caller stands.
  const env = isolated
    ? launchEnvironment(config, record, inherited, { dir: isolated.cwd })
    : launchEnvironment(config, record, inherited);
  if (record.harness === "codex") {
    // The home may have changed since the start.
    const problem = codexProblem(config.side, env);
    if (problem) throw new Error(problem);
  }
  // For the worker's `churn check`, which gets the wrapper's environment for its checks, not the agent's.
  env.PATH = [dirname(statePaths(process.env).churn), env.PATH].filter(Boolean).join(delimiter);
  const declared = record.checks.flatMap((check) => check.inheritEnv ?? []);
  const checkEnv = JSON.stringify(shortEnvironment(checkEnvironment(config, record), declared));
  if (record.harness === "codex") {
    // Its `churn` tools are not the agent's children in any way that passes variables on, so they read a file.
    delete env.CHURN_ATTEMPT;
    delete env.CHURN_CHECK_ENV;
  } else {
    env.CHURN_ATTEMPT = runDir;
    env.CHURN_CHECK_ENV = checkEnv;
  }
  return executeRoleProcess({ record, runId: record.id, runDir, hc, note, grouped, setupFinished, claim, admit, late, config, env, checkEnv, cancellation, isolated });
}

export async function executeRoleProcess({ record, runId, runDir, hc, note, grouped, setupFinished = () => {}, claim, admit, late, config, env, checkEnv, cancellation, isolated,
  spawnAgent = spawn, signalForGroup = groupSignal, runSetup = runCheck, confirmHook = confirmCodexHook }: {
  record: Pick<AttemptRecord, "argv" | "harness" | "limits" | "sessionId" | "transcriptPath" | "transcriptOffset" | "review" | "worktree" | "setup" | "account" | "secrets">;
  runId: string;
  runDir: string;
  hc: HcDriver;
  note: (reason: string | null) => void;
  grouped: (group: number) => void;
  setupFinished?: (group: number) => void | Promise<void>;
  claim: () => Promise<boolean>;
  admit: () => Promise<boolean>;
  late?: LateBinding;
  config: Awaited<ReturnType<typeof loadUserConfig>>;
  env: NodeJS.ProcessEnv;
  checkEnv: string;
  cancellation?: AbortSignal;
  isolated?: IsolatedLaunch;
  spawnAgent?: typeof spawn;
  signalForGroup?: typeof groupSignal;
  runSetup?: typeof runCheck;
  confirmHook?: typeof confirmCodexHook;
}): Promise<AgentEnd> {
  /** The file that this wrapper wrote for them. */
  let handedOver: string | undefined;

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
      timedOut = !stopped && !endReason;
      end();
    },
    Math.min(record.limits.minutes * 60_000, 2 ** 31 - 1),
  );
  let worked = false;
  let closed = false;
  let prompt: string | undefined;
  let spawned = false;
  let shown = false;
  let noted = false;
  const keep = (reason: string | null) => {
    noted = reason !== null;
    note(reason);
  };
  let begin = () => {};
  const began = new Promise<void>((resolve) => (begin = resolve));
  const close = () => {
    closed = true;
    // Kept now, because the wrapper may not outlive the agent. Once a session is known, its transcript says whether a
    // turn began.
    if (!worked && (shown || !spawned) && record.sessionId === undefined) keep(closedEarly(prompt));
    end();
  };
  // hc's turn counter goes up when a turn is done, and also at each prompt. A count above what the prompts explain
  // shows work whose "working" status was missed.
  let prompts = 0;
  let promptTurns = 0;
  let blocked = false;
  let alive = false;
  // Unknown until hc has shown the terminal. The count tells a reading of the transcript that a status came during it.
  let hasStatus: boolean | undefined;
  let statuses = 0;
  // The transcript's size at the last look, and since when a report has been the last thing in it at that size.
  let seen: number | undefined;
  let quietFrom: number | undefined;
  let endReason: AgentEnd["endReason"];
  const transcriptSize = () =>
    record.transcriptPath ? statSync(record.transcriptPath, { throwIfNoEntry: false })?.size : undefined;
  const observe = ({ status, turn }: HcTerminal) => {
    shown = true;
    hasStatus = Boolean(status);
    if (status) {
      statuses++;
      quietFrom = undefined;
      // Only what is written after a status can start another wait.
      seen = transcriptSize();
    }
    if (status?.state === "blocked") {
      if (!blocked) prompts++;
      promptTurns = Math.max(promptTurns, prompts, turn);
    }
    blocked = status?.state === "blocked";
    if (!worked && (status?.state === "working" || status?.state === "done" || (!blocked && turn > promptTurns))) {
      worked = true;
      prompt = undefined;
      begin();
      if (noted) keep(null);
    } else if (!worked && status?.state === "blocked") {
      prompt = /^[a-z_]{1,20}$/.test(status.kind ?? "") ? status.kind! : "unknown";
      keep(closed ? closedEarly(prompt) : `the agent stopped at a startup prompt (${prompt}) before its first turn`);
    } else if (!worked && status && prompt) {
      // The prompt was dismissed. A finished terminal shows no status, which says nothing about it.
      prompt = undefined;
      keep(closed ? closedEarly(prompt) : null);
    }
    if (status?.state === "working" || status?.state === "blocked") {
      clearTimeout(stopped);
      stopped = undefined;
    } else if (status && worked) {
      stopped ??= setTimeout(end, STOPPED_GRACE_MS);
    }
  };
  const watching = new AbortController();
  const wait = (ms: number) => sleep(ms, undefined, { signal: watching.signal }).catch(() => {});
  /** Ends an agent that has reported and gone quiet, of whose end hc will say nothing (ADR 0090). */
  const watchReport = async (path: string) => {
    while (true) {
      await wait(REPORT_POLL_MS);
      // `kill` is set once anything has begun to end the agent.
      if (!alive || kill) return;
      if (hasStatus !== false) continue;
      const size = transcriptSize();
      const unchanged = size === seen;
      const due = unchanged && quietFrom !== undefined && performance.now() - quietFrom >= REPORT_QUIET_MS;
      if (unchanged && !due) continue;
      quietFrom = undefined;
      seen = size;
      if (size === undefined) continue;
      const before = statuses;
      const read = await transcriptReader(record.harness)?.transcript(path, record.transcriptOffset);
      if (!alive || kill) return;
      if (statuses !== before || !read?.endsWithMessage) continue;
      const said = read.direction.lastMessage;
      if (said === undefined || !readReport(said, record.review?.outcomes).outcome) continue;
      if (due && read.size === size) {
        endReason = "transcript_quiet";
        end();
        return;
      }
      seen = read.size;
      quietFrom = performance.now();
    }
  };
  let failure: string | undefined;
  let boundSession = false;
  /** Says whether this line ends the search for the agent's session. */
  const bind = async (line: string) => {
    const session = late!.announced(line, env);
    if (!session) return false;
    try {
      await late!.keepSession(session);
      boundSession = true;
    } catch (error) {
      failure = `the announced session could not be recorded: ${(error as NodeJS.ErrnoException).code ?? "unknown error"}`;
      console.error(failure);
      end();
      return true;
    }
    if (noted) keep(null);
    if (alive) watchReport(session.transcriptPath).catch((error: Error) => console.error(error.message));
    return true;
  };
  if (cancellation) {
    cancellation.addEventListener("abort", close);
    if (cancellation.aborted) close();
  } else {
    process.on("SIGHUP", close);
    process.on("SIGTERM", close);
  }

  try {
    if (process.env.HC_TERMINAL_ID) {
      // Watched from before the agent starts, so that the start of its first turn is not missed.
      let ready = () => {};
      const watched = new Promise<void>((resolve) => (ready = resolve));
      watchStatus(hc, runId, watching.signal, observe, ready).catch((error: Error) => console.error(error.message));
      await Promise.race([watched, wait(WATCH_LIMIT_MS)]);
    }
    const unrun = () => ({ exitCode: null, signal: null, timedOut, worked, closed, preTurn: true });
    if (closed || timedOut) return unrun();
    // Before the hook is confirmed, which already runs the harness.
    if (isolated) assertPlaced(isolated.cwd);
    let [program, ...args] = record.argv;
    if (record.harness === "codex") {
      // Before the probe: the agent of this launch has run.
      if (record.sessionId !== undefined) return { ...unrun(), duplicate: true };
      // Found once, so that the binary that is asked is the one that runs.
      program = executable(program!, env.PATH);
      await confirmHook({
        codex: program,
        argv: record.argv,
        env,
        worktree: record.worktree,
        rulesPath: join(realpathSync(runDir), "codex-rules.json"),
        cachePath: join(pathsOfRun(runDir).top, "codex-hook-trust.json"),
      });
      if (closed || timedOut) return unrun();

      const setup = record.setup ?? [];
      // No login and no secret: a setup command can run code that a worker wrote.
      const prepared = shortEnvironment(checkEnvironment(config, record));
      // Without a listener of the wrapper's, the command's own would end the wrapper.
      const interrupt = () => signalGroup("SIGINT");
      if (!cancellation) process.on("SIGINT", interrupt);
      // A closed terminal fails the writes of the commands' output.
      for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
      for (const [i, run] of setup.entries()) {
        const log = join(runDir, "setup", `${i + 1}.log`);
        const command = { name: "setup", run, timeoutMinutes: record.limits.minutes, required: true };
        let setupGroup: number | undefined;
        const { passed } = await runSetup(command, record.worktree, log, prepared, {
          whole: true,
          ...(isolated && { onChunk: (chunk: Buffer) => void process.stderr.write(chunk) }),
          onStart: (group) => {
            setupGroup = group;
            grouped(group);
            signalGroup = signalForGroup(group);
            if (closed || timedOut) end();
          },
        });
        signalGroup = () => {};
        if (setupGroup !== undefined) await setupFinished(setupGroup);
        if (closed || timedOut) return unrun();
        if (!passed) throw new Error(`setup command ${i + 1} of ${setup.length} failed; its log is ${log}`);
      }
      if (!cancellation) process.off("SIGINT", interrupt);
    }
    if (!(await claim())) return { ...unrun(), duplicate: true };
    // The claim reads the config, during which the terminal may be closed.
    if (closed || timedOut) return unrun();

    if (record.harness === "codex") {
      handedOver = codexCheckEnvFile(runDir);
      writeFileSync(handedOver, checkEnv, { mode: 0o600 });
    }
    if (!(await admit())) return { ...unrun(), admissionRefused: true };
    if (closed || timedOut) return unrun();
    // A harness never falls back to the caller's directory.
    if (isolated) assertPlaced(isolated.cwd);
    // Its own process group, so that the agent and what it starts can be ended together.
    spawned = true;
    const agent = spawnAgent(program!, args, { env, stdio: late ? ["ignore", "pipe", "inherit"] : isolated ? ["ignore", process.stderr, process.stderr] : "inherit", detached: true,
      ...(isolated && { cwd: isolated.cwd }) });
    await once(agent, "spawn");
    isolated?.launched();
    grouped(agent.pid!);
    signalGroup = signalForGroup(agent.pid!);
    if (closed || timedOut) end();
    // The terminal signals only this process's group, so pass its signals on.
    if (!cancellation) {
      process.on("SIGWINCH", () => signalGroup("SIGWINCH"));
      process.on("SIGINT", () => signalGroup("SIGINT"));
    }
    alive = true;
    if (record.transcriptPath) {
      watchReport(record.transcriptPath).catch((error: Error) => console.error(error.message));
    }
    const relayed = late && relay(agent.stdout!, bind, isolated ? process.stderr : process.stdout).catch((error: Error) => console.error(error.message));

    const [exitCode, signal] = await once(agent, "exit");
    alive = false;
    signalGroup("SIGKILL");
    const ended = { exitCode, signal, timedOut, closed, endReason };
    // A turn that the agent reported just before it ended may still be on its way, or the watch may have missed it.
    let looked = false;
    const address = process.env.HC_TERMINAL_ID;
    if (address && !worked) await Promise.race([began, wait(LAST_STATUS_MS)]);
    if (address && !worked) {
      const limit = wait(WATCH_LIMIT_MS).then(() => undefined);
      const terminal = await Promise.race([hc.get(address).catch(() => undefined), limit]);
      if (terminal) {
        looked = true;
        observe(terminal);
      }
    }
    if (relayed) {
      // For an announcement made just before the exit. A stray process that holds the pipe does not hang the wrapper.
      await Promise.race([relayed, wait(WATCH_LIMIT_MS)]);
      agent.stdout!.destroy();
    }
    const unannounced = (late && !boundSession) || undefined;
    return { ...ended, worked, prompt, preTurn: looked || noted, failure, unannounced };
  } finally {
    alive = false;
    if (handedOver) rmSync(handedOver, { force: true });
    clearTimeout(deadline);
    clearTimeout(stopped);
    clearTimeout(kill);
    watching.abort();
    // The agent is gone, and its work is still to be recorded, so SIGHUP and SIGTERM no longer end anything. The new
    // listener goes on before the old one comes off, so that no signal finds none.
    if (cancellation) cancellation.removeEventListener("abort", close);
    else {
      for (const signal of ["SIGHUP", "SIGTERM"] as const) {
        process.on(signal, () => {});
        process.off(signal, close);
      }
      for (const signal of ["SIGWINCH", "SIGINT"]) process.removeAllListeners(signal);
    }
    // A closed terminal fails the writes of the checks' output, which must not end the wrapper either.
    for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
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

const git = (worktree: string, ...args: string[]) =>
  orderGit(["-C", worktree, ...args], { encoding: "utf8", maxBuffer: Infinity });

/** `changedSinceRead` for the review of a home patch, whose worktree is never clean. */
async function patchChangedSinceRead(record: AttemptRecord, runDir: string): Promise<string | undefined> {
  const { repo, worktree, base } = record;
  const [, commit, tree] = record.review!.change.split(":");
  const { path: home } = await registeredHome(repo);
  const problem = copyProblem({ home, commit: commit!, tree: tree!, worktree, base }, runDir);
  return problem && `the review does not count: ${problem}`;
}

function changedLines(worktree: string, base: string): number {
  let lines = 0;
  for (const row of git(worktree, "diff", "--numstat", "--no-ext-diff", "--no-textconv", base, "--").split("\n")) {
    const [added, removed] = row.split("\t");
    lines += (Number(added) || 0) + (Number(removed) || 0);
  }
  for (const file of git(worktree, "ls-files", "--others", "--exclude-standard", "-z").split("\0")) {
    if (file) lines += lineCount(join(worktree, file));
  }
  return lines;
}

/** Reads a completed role's observations without settling an order or running checks. */
export async function observeRoleSettlement(
  record: Pick<AttemptRecord, "harness" | "transcriptPath" | "transcriptOffset" | "review" | "worktree" | "base" | "limits">,
  ended: AgentEnd,
  startedAt: string,
  { read = transcriptReader, changed = changedLines, observeAllowance = async () => {} }: {
    read?: typeof transcriptReader;
    changed?: typeof changedLines;
    observeAllowance?: () => Promise<void>;
  } = {},
) {
  const direction = record.transcriptPath
    ? await read(record.harness)?.settlement(record.transcriptPath, record.transcriptOffset)
    : undefined;
  await observeAllowance();
  const { report, feedback } = settlementReport(direction?.lastMessage, record.review);
  const lines = changed(record.worktree, record.base);
  const worked = ended.worked || ended.endReason !== undefined || Boolean(direction?.apiError) ||
    direction?.lastMessage !== undefined || Boolean(direction?.recentTools.length);
  const notStarted = ended.unannounced || (!worked && ended.preTurn) ? unbegun(ended, record.limits.minutes) : undefined;
  let result = notStarted ? "not_started" : ended.timedOut ? "over_minutes" : report?.outcome ? "reported" : "no_report";
  if (result === "reported" && record.limits.diffLines !== undefined && lines > record.limits.diffLines) result = "over_diff";
  const { commit, ...said } = report ?? {};
  const summary = {
    result,
    ...said,
    ...(direction?.apiError && { summary: "The session ended on an API error." }),
    denied: direction?.denied ?? [],
    changedLines: lines,
    exitCode: ended.exitCode,
    signal: ended.signal,
    ...(ended.endReason && { endReason: ended.endReason }),
    startedAt,
    endedAt: new Date().toISOString(),
  };
  return { direction, feedback, commit, notStarted, result, summary };
}

/** Commits the work and records a proof of each check against that commit. */
async function prove(db: Db, record: AttemptRecord, runDir: string, subject?: string): Promise<boolean[]> {
  await assertAttemptAdmitted(record);
  const slug = record.id.split("/")[0];
  const trailer = `Work order ${slug}, attempt ${record.id}.`;
  const message = (conflict: boolean) => {
    if (conflict) return `${orderTitle(db, record.id)}\n\n${trailer}${subject === undefined ? "" : `\nConflict resolved: ${subject}`}`;
    if (!subject || subject.includes("\0") || !/^[\w-]+(?:\((?=[^()\r\n]*[^\s()])[^()\r\n]+\))?!?: [^\r\n]*\S[^\r\n]*$/.test(subject)) {
      throw new Error("Report a conventional `COMMIT:` subject, for example `COMMIT: fix(parser): preserve quoted fields`, before `OUTCOME: done`. Retry with the changes already in the worktree.");
    }
    return `${subject}\n\n${trailer}`;
  };
  // Tests set this, so that they need not wait the 2 minutes.
  const limitMs = Number(process.env.CHURN_COMMIT_LIMIT_MS) || undefined;
  const { head } = await wtDriver.commit(record.worktree, message, limitMs);
  setHeadCommit(db, record.id, head);

  const verificationError = `the check input could not be verified at ${head}: ${record.worktree}`;
  let tree: string;
  try {
    tree = git(record.worktree, "rev-parse", `${head}^{tree}`).trim();
  } catch {
    throw new Error(verificationError);
  }
  const verify = () => {
    try {
      if (git(record.worktree, "rev-parse", "HEAD").trim() === head &&
          git(record.worktree, "write-tree").trim() === tree && filesTree(record.worktree, runDir) === tree) return;
    } catch {
      // Report the same failure when Git cannot inspect the input.
    }
    throw new Error(verificationError);
  };
  const passed: boolean[] = [];
  // A `churn check` that the agent left running finishes first.
  const unlock = lock(join(runDir, "check.lock"));
  try {
    const env = checkEnvironment(await loadUserConfig(process.env.CHURN_CONFIG_DIR!), record);
    const selections = readSelections(runDir);
    // Kept before the command begins, so that a stop either finds the group or is found here.
    const onStart = (group: number) => {
      setAttemptGroup(db, record.id, group);
      if (isStopped(db, record.id)) throw new Error(`attempt ${record.id} was stopped by the owner`);
    };
    // What a verifier's `churn check` ran besides the typecheck is diagnostics, never a proof, and so is what an
    // implementer ran of `integration`.
    const proved = record.testLine
      ? record.checks.filter((check) => check.name === "typecheck")
      : record.checks.filter((check) => !(record.changedOnly && check.name === "integration"));
    for (const check of proved) {
      // One that the worker's bare `churn check` leaves out is proved only if the worker asked for it.
      if (check.workerDefault === false) {
        const asked = check.runFiles ? selections.has(check.name) : findPass(db, record.id, check.name, tree, check.run);
        if (!asked) continue;
      }
      const logDir = join(runDir, "checks");
      const files = check.runFiles && (await pickFiles(check, record, tree, selections.get(check.name) ?? []));
      const hasPass = (name: string, command: string) =>
        !check.evidence && findPass(db, record.id, name, tree, command) !== undefined;
      const runs = files
        ? files.some((file) => !hasPass(fileProof(check.name, file), check.runFiles!.run))
        : !hasPass(check.name, check.run);
      // A verifier's end has only the typecheck here, so it never waits.
      const turn = record.layered && check.level === "full" && runs
        ? await takeTurn(db, pathsOfRun(runDir), { orderId: orderOfAttempt(db, record.id).orderId, repo: record.repo })
        : undefined;
      try {
        verify();
        const of = {
          worktree: record.worktree, runDir, tree, logDir, env, files,
          onStart: turn
            ? async (group: number) => {
                await turn.onStart(group);
                onStart(group);
              }
            : onStart,
        };
        const results = await passOrRun(db, record.id, check, of);
        const mutation = results.find((result) => "mutationReason" in result);
        if (mutation && "mutationReason" in mutation && typeof mutation.mutationReason === "string") {
          throw new Error(mutation.mutationReason);
        }
        if (results.some((result) => result.ran)) verify();
        for (const result of results) {
          recordProof(db, record.id, { commit: head, ...result });
          passed.push(result.passed);
        }
      } finally {
        await turn?.release();
      }
    }
  } finally {
    unlock();
  }
  return passed;
}

/** SQLite's busy, by its primary code, so that the extended ones count too. */
const isLocked = (error: unknown) => (((error as { errcode?: number }).errcode ?? 0) & 0xff) === 5;

export class StartLocked extends Error {
  constructor(ms: number) {
    super("the factory database was locked: this start gave up after 4 tries, having spent " +
      `${Math.round(ms / 1000)} seconds waiting for SQLite and between tries, and no agent was started`);
  }
}

export type Clock = { now: () => number; sleep: (ms: number) => Promise<unknown> };
export const systemClock: Clock = { now: () => performance.now(), sleep: (ms) => sleep(ms) };
export type Locked = { locks: number; ms: number };
/** `run` must be safe to repeat, and hold nothing open once it throws. */
export type StartRetry = { <T>(run: () => T): Promise<T>; spent: () => Locked };
/** For a start that is not retried. */
export const noRetry: StartRetry = Object.assign(async <T>(run: () => T) => run(), { spent: () => ({ locks: 0, ms: 0 }) });

/** One budget of three retries for a whole start. `used` is what an earlier process of the start has spent of it. */
export function startRetries({ now, sleep }: Clock, used: Locked = { locks: 0, ms: 0 }): StartRetry {
  let { locks, ms: spent } = used;
  const retry = async <T>(run: () => T): Promise<T> => {
    while (true) {
      const tried = now();
      try {
        return run();
      } catch (error) {
        if (!isLocked(error)) throw error;
        spent += now() - tried;
        if (++locks > 3) throw new StartLocked(spent);
        const waited = now();
        await sleep(1_000 * 2 ** locks);
        spent += now() - waited;
      }
    }
  };
  return Object.assign(retry, { spent: () => ({ locks, ms: spent }) });
}

export async function attempt(
  runDir: string,
  { adapterOf = workerAdapter, open = openDb, clock = systemClock }:
    { adapterOf?: AdapterOf; open?: typeof openDb; clock?: Clock } = {},
): Promise<void> {
  const record: AttemptRecord = JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));
  const startedAt = new Date().toISOString();
  const paths = pathsOfRun(runDir);
  const withDb = <T>(use: (db: Db) => T): T => {
    const db = open(paths.db);
    try {
      return use(db);
    } finally {
      db.close();
    }
  };
  const retry = startRetries(clock, record.lockedBefore);
  /** One database operation before the spawn. The owner may stop the attempt while it waits. */
  const startup = <T>(use: (db: Db) => T) =>
    retry(() => withDb((db) => {
      if (isStopped(db, record.id)) throw new Error(`attempt ${record.id} was stopped by the owner`);
      return use(db);
    }));
  let ungranted = false;
  const failed = (error: Error): AgentEnd => {
    ungranted = error instanceof DelegationError;
    console.error(error.message);
    const locked = error instanceof StartLocked;
    const failure = locked ? error.message : startFailure(error);
    return { exitCode: null, signal: null, timedOut: false, worked: false, closed: false, preTurn: true, failure,
      ...(locked && { locked: true as const }) };
  };
  let unstarted: AgentEnd | undefined;
  try {
    // A stop may come before the wrapper does.
    if (await retry(() => withDb((db) => isStopped(db, record.id)))) {
      process.exitCode = 1;
      return;
    }
  } catch (error) {
    if (!(error instanceof StartLocked)) throw error;
    unstarted = failed(error);
  }
  const hc = createHcDriver();
  /** For what is kept while the agent runs, where a failure must not end the wrapper. */
  const keep = (write: (db: Db) => void) => {
    try {
      withDb(write);
    } catch (error) {
      console.error((error as Error).message);
    }
  };
  const note = (reason: string | null) => keep((db) => setPreTurn(db, record.id, reason));
  const grouped = (group: number) => keep((db) => setAttemptGroup(db, record.id, group));
  const setupFinished = (group: number) =>
    startup((db) => clearSetupGroup(db, record.id, process.env.HC_TERMINAL_ID ?? null, group));
  // Taken right before the agent is spawned. Work that is not delegated has nothing to take.
  const claim = async () => {
    // A bound session says that the agent of this launch has run.
    if (record.sessionId !== undefined) return false;
    const delegated = await startup((db) => {
      const orderId = attemptOrder(db, record.id);
      return orderId !== undefined && workOf(db, orderId) ? orderId : undefined;
    });
    if (delegated === undefined) return true;
    const authority = await currentAuthority(record.repo, record);
    return startup((db) => claimLaunch(db, { attemptId: record.id, orderId: delegated }, authority));
  };
  const admit = async () => {
    const lane = await startup((db) => orderOfAttempt(db, record.id).lane);
    const loaded = await loadFactory(record.repo, record.homeCommit, { wt: false, lane });
    const factory = onChosenHarness(loaded, await startup((db) => workerHarness(db, record.repo)?.harness));
    const allowance = (await startAllowances(factory, record.repo, paths.top, [record.role]))[record.role];
    const refusal = allowance &&
      await startup((db) => recheckClaim(db, record.id, allowance, process.env.HC_TERMINAL_ID ?? null));
    if (!refusal) return true;
    console.error(`did not start ${record.id}: ${refusal}`);
    const db = open(paths.db);
    try {
      await wakeQueued(db, paths, { except: [orderOfAttempt(db, record.id).orderId] });
    } finally {
      db.close();
    }
    return false;
  };
  const lateBinding = (): LateBinding =>
    lateSessionBinding(adapterOf(record.harness!),
      // The file first: it is what a reconcile completes the row from.
      async ({ sessionId, transcriptPath }) => {
        const bound = { ...record, sessionId, transcriptPath };
        await writeFileAtomic(join(runDir, "attempt.json"), `${JSON.stringify(bound, null, 2)}\n`);
        Object.assign(record, bound);
        keep((db) => setLateSession(db, record.id, { sessionId, transcriptPath }));
      });
  const late = record.lateSession ? lateBinding() : undefined;
  const ended = unstarted ??
    await runAgent(record, runDir, hc, note, grouped, setupFinished, claim, admit, late).catch(failed);
  if (ended.duplicate || ended.admissionRefused) {
    if (ended.duplicate) console.error(`the agent of ${record.id} has been launched already`);
    await hc.close();
    process.exitCode = 1;
    return;
  }

  const writeResult = (value: object) =>
    writeFileAtomic(join(runDir, "attempt-result.json"), `${JSON.stringify(value, null, 2)}\n`);
  const diagnosis = ended.locked && { result: "not_started", summary: ended.failure!, startCause: "database_locked" as const };
  // For a reconcile, if the database stays locked. Written before anything else opens it.
  if (diagnosis) {
    await writeResult({ ...diagnosis, startedAt, endedAt: new Date().toISOString() })
      .catch((error: Error) => console.error(error.message));
  }

  // Before the attempt is settled, so that the wake that follows sees the allowance reading.
  const { direction, feedback, commit, notStarted, result, summary } = await observeRoleSettlement(record, ended, startedAt,
    { observeAllowance: () => keepCodexMeter(paths.top, record) });
  let settled: { newlyBlocked?: string } | undefined;
  let opened: Db | undefined;
  if (diagnosis) {
    try {
      opened = open(paths.db);
      settled = settleNotStarted(opened, record.id, diagnosis.summary, "not_started", diagnosis.startCause);
    } catch (error) {
      opened?.close();
      if (!isLocked(error)) throw error;
      console.error(`the database is still locked, so ${record.id} is left for the next reconcile`);
      await hc.close();
      process.exitCode = 1;
      return;
    }
  }
  const db = opened ?? open(paths.db);
  // In case the write of the row failed while the agent ran.
  const { sessionId, transcriptPath } = record;
  if (sessionId !== undefined) setLateSession(db, record.id, { sessionId, transcriptPath: transcriptPath! });
  const rejection = confirmedRejection(record, direction, result);
  if (rejection) {
    // `confirmedRejection` has admitted only these results. A failure leaves the attempt running, to be settled again.
    const ending = { ...summary, endReason: undefined, result: result as "no_report" | "over_minutes" };
    settled = await settleRejection(db, paths.top, record, runDir, rejection, ending, direction).catch((error: Error) => {
      console.error(error.message);
      return undefined;
    });
  } else if (notStarted && !diagnosis) {
    settled = settleNotStarted(db, record.id, notStarted, ungranted ? "grant" : "not_started");
  }
  if (!(rejection || notStarted ? settled : recordResult(db, record.id, { ...summary, feedback, usage: direction }))) {
    // Stopped, or settled without this wrapper, which therefore adds nothing.
    db.close();
    await hc.close();
    process.exitCode = 1;
    return;
  }
  // Unknown usage, as of an agent that never began, stays held.
  const launch = { launchId: record.id, subjectId: attemptOrder(db, record.id)!, kind: "worker" as const };
  settleLaunch(db, record.id, direction?.tokens, { bound: boundOf(launch) });
  // `settleRejection` has written its own.
  if (!rejection) await writeResult({ ...summary, ...diagnosis });
  let checked: boolean[] | undefined;
  let failure: string | undefined;
  let reviewed: string | undefined;
  let patch: string | undefined;
  /** A patch of the home that waits for its review, and the approval of one. */
  let proposed: { path: string; tree: string } | undefined;
  let approved: string | undefined;
  if (record.review) {
    // A review is never committed or proved: its verdict is a passed reading of exactly what it was given.
    if (result === "reported" && [...verdicts, TOO_LARGE].includes(summary.outcome!)) {
      failure = record.homePatch?.reviewed
        ? await patchChangedSinceRead(record, runDir).catch((error: Error) => error.message)
        : changedSinceRead(record.worktree, record.base);
      if (failure) console.error(failure);
      else reviewed = record.review.change;
      if (reviewed !== undefined && record.homePatch?.reviewed && summary.outcome === "approve") approved = reviewed;
    }
  } else if (result === "reported" && summary.outcome === "done") {
    try {
      if (!record.homePatch) {
        const proofs = await prove(db, record, runDir, commit);
        // The last task of a lane edit must leave a definition that loads. A planner has not made the edit yet, so no
        // more is asked here.
        if (laneDefinitionOf(db, orderOfAttempt(db, record.id).orderId) && isLastTask(db, record.id)) {
          await definitionAt(record.worktree, git(record.worktree, "rev-parse", "HEAD").trim());
        }
        // Only now, so that a definition that does not load fails the attempt.
        checked = proofs;
      } else {
        await assertAttemptAdmitted(record);
        const { makes, reviewed: toReview, reviewRole, commit: base } = record.homePatch;
        if (makes && !isLastTask(db, record.id, reviewRole)) {
          // The next step goes on in the same copy.
          assertOnlyCopy(record.worktree, record.base);
        } else if (makes) {
          const made = await makePatch(record, record.homePatch, runDir);
          // A patch that waits for its review is not yet one for the owner to apply.
          const written = { ...summary, base, ...(!toReview && { command: made.command }) };
          await writeFileAtomic(join(runDir, "attempt-result.json"), `${JSON.stringify(written, null, 2)}\n`);
          if (toReview) proposed = made;
          else patch = made.path;
        }
        checked = [];
      }
    } catch (error) {
      // A commit that git refuses, for example because signing failed, leaves nothing to prove.
      failure = (error as Error).message;
      console.error(failure);
    }
  }
  // A rejected attempt's end is settled already, and its task waits.
  if (approved !== undefined) {
    try {
      await assertAttemptAdmitted(record);
      approveHomePatch(db, record.id, approved);
    } catch (error) {
      failure = (error as Error).message;
      console.error(failure);
      approved = undefined;
      finishAttempt(db, record.id, false, failure);
    }
  } else if (proposed) {
    proposeHomePatch(db, record.id, proposed.path, proposed.tree);
  } else if (patch !== undefined) {
    completeHomePatch(db, record.id, patch);
  } else if (!rejection) {
    finishAttempt(db, record.id, reviewed !== undefined || (checked?.every(Boolean) ?? false), failure, reviewed);
  }
  if (isStopped(db, record.id)) {
    // Stopped since its report. Whoever stops it settles it and wakes the queue.
    db.close();
    await hc.close();
    process.exitCode = 1;
    return;
  }
  // The order of an attempt that did not start waits for the owner, not for the foreman, and one that the allowance
  // ended starts no foreman.
  const order = notStarted || rejection ? undefined : foremanOrder(db, record.id);
  // A worker is free now, whosever order this attempt was.
  const filled = await wakeQueued(db, paths);
  // Its order is done, as a merge would leave it, so what waits for it can go on.
  if (patch !== undefined || approved !== undefined) await wakeReleased(db, paths);
  if (settled?.newlyBlocked) await askLeadAgain(db, paths, settled.newlyBlocked);
  const woken = order && !filled.some(({ orderId }) => orderId === order.orderId)
    ? await admittedOrders(db, [order])
    : [];
  superviseDelegated(db, paths);
  db.close();

  const proofs = !checked?.length ? "none" : checked.every(Boolean) ? "passed" : "failed";
  if (process.env.HC_TERMINAL_ID) {
    // The terminal may be closed by now, and the foreman is woken all the same.
    await hc.label(process.env.HC_TERMINAL_ID, { "churn.result": result, "churn.proofs": proofs })
      .catch((error: Error) => console.error(error.message));
  }
  await hc.close();
  process.exitCode = result === "reported" && !failure ? 0 : 1;
  for (const last of woken) wakeDetached(paths, last);
}
