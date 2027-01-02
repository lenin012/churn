import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync,readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { codexProblem, gatewayProblem } from "@churn/agents";
import {
  type AgentAdapter, type FactoryDefinition, type HcDriver, HcError, type HcRunRequest, type HcTerminal,
  type LateSessionAdapter, type LaunchRequest, type Limits, type Unresolved, type UserConfig,
} from "@churn/contracts";
import { checkAccount, factoryId, laneDefinition, loadDefinition, loadUserConfig, resolveLane } from "@churn/definition";
import { createHcDriver } from "@churn/hc";
import { type BriefSections, lastRunDir, type StatePaths, writeBrief, writeFileAtomic } from "@churn/journal";
import { wtDriver } from "@churn/wt";
import { adrNumbersSection } from "./adr-numbers.ts";
import { assertAdmitted } from "./admission.ts";
import { type ChangedFiles, changedFiles, codeChangeSections, gitChangeSource, splitReviewDiff } from "./brief-diff.ts";
import { type BriefFiles, briefFiles } from "./brief-files.ts";
import { type Check, ownChecks, withEvidence } from "./checks.ts";
import {
  adrNumbersOf, attemptByEvent, claimAttempt, type Db, earlierFindings, featureOf, homePatchOf, isStopped,
  landingOf, latestReview,
  newestPassedReport, newestPassedRun, oneOrderFeature, openDb, openDbToResolve, openRevision, orderOfAttempt, orderPin, ownerRevisions,
  putBack, reviewReport, runtimeWait, setBaseCommit, setFeatureBase, setNotStarted, setSession, setTerminal, workerHarness,
  workOf,
} from "./db.ts";
import { beginLaunch, boundOf, currentAuthority, type Launch } from "./delegated-spend.ts";
import { assertProposal, exportHome, homeSection, patchFixDiff } from "./home-patch.ts";
import { assertNotLineAssembly, definitionReference, isLineAssembly } from "./line-assembly.ts";
import { orderGit } from "./order-git.ts";
import { linkedPlan } from "./plan-outline.ts";
import { RuntimeUpdatePending, waitMessage } from "./pending-runtime-update.ts";
import { homeOf, sourceFor } from "./project-home.ts";
import { finishStop, reconcile } from "./reconcile.ts";
import { type Finding, findingsSection } from "./review-findings.ts";
import {
  changeId, featureSections, fixDiff, ownerRevisionSection, patchReviewOutcomes, patchSection,
  repeatReviewSection, reviewOutcomes, reviewRole, reviewSections, wholeReviewOutcomes, wholeReviewSection,
} from "./review.ts";
import { chooseSession, workSoFar } from "./session.ts";
import { pathsForNew, readDbs } from "./state.ts";
import { unfinishedRetrySection } from "./start-unfinished.ts";
import { workerAdapter } from "./worker-adapter.ts";
import { startAllowances } from "./worker-allowance.ts";
import { onChosenHarness } from "./worker-harness.ts";
import { type Locked, noRetry, StartLocked, type StartRetry } from "./attempt.ts";

/** `attempt.json`: what `churn attempt` needs to run the agent and judge it. */
export interface AttemptRecord {
  id: string;
  role: string;
  /** The role's harness type. Without it the attempt is charged, whatever ended it. */
  harness?: string;
  /** The role's model and effort as configured at this launch (ADR 0118), not what the provider resolved. */
  model?: string;
  effort?: string;
  /** Set when the agent reaches its model through the account's gateway. It holds no secret. */
  gateway?: true;
  /** The prompt cache lifetime requested at this launch (ADR 0108). Only of Claude Code, and only where the role has one. */
  promptCacheTtl?: "5m" | "1h";
  repo: string;
  worktree: string;
  branch: string;
  base: string;
  definition: string;
  limits: Limits;
  checks: Check[];
  commandCheckInMinutes?: number;
  account: string;
  secrets: string[];
  argv: string[];
  env: Record<string, string>;
  /** The runner's setup commands, which the wrapper of a Codex role runs before its agent. */
  setup?: string[];
  transcriptPath?: string;
  /** The transcript's length in bytes before this launch: what comes after it is this attempt's. */
  transcriptOffset?: number;
  /** Only of a late-bound start (ADR 0119). */
  lateSession?: true;
  /** Only of a late-bound start: the announced session, written together with `transcriptPath`. */
  sessionId?: string;
  /** The attempt whose session this launch resumed. */
  resumes?: string;
  startedAt: string;
  /**
   * Only of a review: the outcomes it may report, and the identity of the change it was given. With `findings`, its report
   * must hold typed findings (ADR 0114), after the `earlier` ones; a record of the earlier code has none.
   */
  review?: { outcomes: Record<string, string>; change: string; findings?: { version: 1; earlier: Finding[] } };
  /**
   * Of a verifier or an integration worker: `churn check` runs what is not the typecheck in the test line, and the end
   * of the attempt proves only that.
   */
  testLine?: true;
  /** Only of the integration worker (ADR 0085): its check `integration` takes a turn whatever its level. */
  integrating?: true;
  /**
   * Only of another implementer that has `integration` (ADR 0094): it runs only named files of it that the order adds or
   * changes, each time in the test line, and never proves them.
   */
  changedOnly?: true;
  /** Only with `layeredChecks` enabled: only a check of level `full` takes a turn in the test line. */
  layered?: true;
  /** The commit of the project home that the attempt's factory was read at; null without a home. */
  homeCommit?: string | null;
  /** The factory's merge target. A record of the earlier code has neither field. */
  target?: string;
  /** What the start spent on a locked database before hc ran the terminal, which the wrapper's budget goes on from. */
  lockedBefore?: Locked;
  /**
   * Only of an order that returns a patch of its home. Nothing is committed; the implementer `makes` the patch. With
   * `reviewed`, the patch is only proposed until the role `reviewRole` approves it.
   */
  homePatch?: { commit: string; factory: string; makes: boolean; reviewed?: boolean; reviewRole?: string };
}

export interface StartOptions {
  role: string;
  brief: string;
  order: string;
  repo?: string;
  event?: string;
  /** Of a new work order. An existing one keeps its own. */
  lane?: string;
}

/** The changed lines above which an implementer attempt of a one-order feature fails: its steps are not cut small. */
const FEATURE_DIFF_LINES = 1_200;

/** git lists the main checkout first, from anywhere in the repository. */
export const mainCheckout = (dir: string) =>
  execFileSync("git", ["-C", dir, "worktree", "list", "--porcelain"], { encoding: "utf8" }).split("\n")[0]!.slice("worktree ".length);

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** The real path, also of a path whose last parts do not exist yet. */
function realOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realOf(parent), basename(path));
  }
}

/**
 * The stand-in foreman of an isolated test. Undefined outside a test with its own hc session and temporary directories,
 * so that nothing in the environment can take the place of pi where the owner's records are.
 */
export function testForemanPi(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const { CHURN_TEST_FOREMAN_PI: command, CHURN_STATE_DIR, CHURN_CONFIG_DIR } = env;
  if (!command || !env.NODE_TEST_CONTEXT || !env.HC_SESSION) return undefined;
  const given = ["/tmp", tmpdir()];
  const real = given.map(realOf);
  const under = (path: string, dirs: string[]) => dirs.some((dir) => path.startsWith(resolve(dir) + sep));
  const temporary = (dir: string | undefined) =>
    dir !== undefined && under(resolve(dir), [...given, ...real]) && under(realOf(resolve(dir)), real);
  return temporary(CHURN_STATE_DIR) && temporary(CHURN_CONFIG_DIR) ? command : undefined;
}

/**
 * `<state>/bin/churn`: finds these directories and the hc session whatever environment it is called with (ADR 0022
 * and 0068).
 */
export function writeShim(path: string, main = fileURLToPath(new URL("./main.ts", import.meta.url))) {
  const script = [
    "#!/bin/sh",
    // A terminal need not inherit the caller's environment. Only tests set the commit limit, the stopped grace, the
    // last-status wait, and the stand-in foreman.
    ...[
      "CHURN_STATE_DIR", "CHURN_CONFIG_DIR", "CHURN_COMMIT_LIMIT_MS", "CHURN_STOPPED_GRACE_MS", "CHURN_LAST_STATUS_MS",
      ...(testForemanPi() ? ["CHURN_TEST_FOREMAN_PI", "NODE_TEST_CONTEXT"] : []),
    ]
      .filter((name) => process.env[name] !== undefined)
      .map((name) => `export ${name}=${quoted(process.env[name]!)}`),
    // A caller's session never takes the place of the factory's, and none is the default one.
    process.env.HC_SESSION === undefined ? "unset HC_SESSION" : `export HC_SESSION=${quoted(process.env.HC_SESSION)}`,
    `exec ${quoted(process.execPath)} ${quoted(main)} "$@"`,
    "",
  ].join("\n");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Made executable before it takes its place, because a worker may be about to run it.
  // Named by process, because two may write the shim at once.
  const temporary = `${path}.${process.pid}.new`;
  writeFileSync(temporary, script);
  chmodSync(temporary, 0o700);
  renameSync(temporary, path);
}

/** A terminal without the label is not taken for another project's. */
export const ofAnotherProject = ({ labels }: HcTerminal, state: string) => !!labels["churn.state"] && labels["churn.state"] !== state;

/**
 * hc takes at most 32 characters. The slug gives way, so that the roles of one order keep different names.
 * `state` is given when another project's terminal holds the plain name.
 */
export function terminalName(order: string, role: string, state?: string): string {
  const safe = (text: string) => text.toLowerCase().replace(/[^a-z0-9_-]/g, "_");
  const kept = safe(role);
  const whole = safe(order);
  const room = Math.max(0, 31 - kept.length);
  const hashed = state !== undefined || whole.length > room;
  // A cut slug ends in "-" and 6 characters of its hash, so that two orders keep different names. With `state` every
  // slug does, and the hash covers both, so that two projects with one slug keep different names.
  let slug = whole.slice(0, hashed ? Math.max(0, room - 7) : room).replace(/-+$/, "");
  const source = state === undefined ? order : `${state}\0${order}`;
  if (hashed && slug) slug += `-${createHash("sha256").update(source).digest("hex").slice(0, 6)}`;
  // A role too long to leave room for any slug stands alone.
  return (slug ? `${slug}-${kept}` : kept).slice(0, 32);
}

export interface Factory {
  definition: FactoryDefinition;
  hash: string;
  config: UserConfig;
  /** The commit of the project home that the definition was read at; null without a home. */
  homeCommit: string | null;
  /** The real path of the project home, if there is one. */
  home?: string;
  /** The names of the factory-wide checks, which a lane's view does not tell apart from its additions. */
  shared: string[];
  assertAccount: (dir: string) => void;
  /** The roles that `onChosenHarness` could not switch to Codex, each with why. */
  unswitched?: Record<string, string>;
}

/** The newest passed run of the order by a planner, whose report is the plan. */
export const newestPlan = (db: Db, orderId: string, { roles }: FactoryDefinition) =>
  newestPassedRun(db, orderId, Object.values(roles).filter((role) => role.kind === "spec").map((role) => role.name));

/** The review that a repeat review's brief shows, if the next review of the order is one. */
export function previousReview(db: Db, orderId: string) {
  const previous = oneOrderFeature(db, orderId) ? undefined : reviewReport(db, orderId);
  return previous && (previous.outcome === "changes_requested" || openRevision(db, orderId)) ? previous : undefined;
}

/**
 * The definition of the repository and the user config, after checking that the account may run there. `pin` is that of
 * `sourceFor`. Without `wt`, nothing is written: the merge target is not compared with the default branch. With `lane`,
 * the definition is as work in that lane sees it; the hash stays that of the whole one.
 */
export async function loadFactory(
  repo: string,
  pin?: string | null,
  { wt = true, lane = null }: { wt?: boolean; lane?: string | null } = {},
): Promise<Factory> {
  const config = await loadUserConfig(process.env.CHURN_CONFIG_DIR!);
  // Before the definition: loading it runs `wt`, which may write to the repository's git config.
  await assertAdmitted(repo, config, pin);
  // Also without a side, a home that cannot be used is refused here.
  const { source, homeCommit } = sourceFor(config, repo, pin);
  const loaded = await loadDefinition(wt ? source : { ...source, defaultBranch: undefined });
  if (!loaded.ok) {
    throw new Error(loaded.problems.map((p) => `.factory/${p.file}${p.path}: ${p.message}`).join("\n"));
  }
  const { hash } = loaded;
  const definition = laneDefinition(loaded.definition, lane);
  const assertAccount = (dir: string) => {
    const problem = checkAccount(config, definition.account, dir);
    if (problem) throw new Error(problem.message);
  };
  assertAccount(repo);
  const shared = Object.keys(loaded.definition.checks);
  return { definition, hash, config, homeCommit, home: homeOf(config, repo)?.path, shared, assertAccount };
}

export type AdapterOf = (harness: string) => AgentAdapter | LateSessionAdapter;

export function attemptBriefSections(sections: BriefSections, harness: string, checks: readonly unknown[]): BriefSections {
  if (harness !== "codex" || !checks.length) return sections;
  const guidance = "Checks can take many minutes. A progress reply without a verdict is expected and is no reason to cancel the check or report failure. Repeat the same tool arguments until a verdict arrives.";
  return { ...sections, note: [sections.note, guidance].filter(Boolean).join("\n\n") };
}

/** The adapter of the role, after checking that its agent may work in the repository. */
export async function trustedAdapter(
  { definition, config }: Factory, roleName: string, repo: string, adapterOf: AdapterOf = workerAdapter,
  effectiveRole?: FactoryDefinition["roles"][string],
) {
  const role = Object.hasOwn(definition.roles, roleName) ? effectiveRole ?? definition.roles[roleName]! : undefined;
  if (!role) throw new Error(`unknown role "${roleName}"; the roles are: ${Object.keys(definition.roles).join(", ")}`);
  if (role.name !== roleName) throw new Error(`effective role does not match "${roleName}"`);
  if (roleName === definition.foreman) {
    throw new Error(`"${roleName}" is the foreman: it is not started as a worker. Hand it work with \`churn order\` or \`churn say\`.`);
  }
  if (role.kind === "curator") throw new Error(`"${roleName}" is the curator: it is never started as a worker.`);
  if (role.kind === "lead") throw new Error(`"${roleName}" is the lead: it is never started as a worker.`);
  if (role.kind === "driver") throw new Error(`"${roleName}" is the driver: it is never started as a worker.`);
  const account = config.accounts[definition.account]!;
  const work = config.side === "work";
  if (work && role.harness.type === "claude-code") {
    const problem = gatewayProblem(config, definition.account);
    if (problem) throw new Error(problem);
  }
  if (role.harness.type === "codex") {
    const problem = codexProblem(config.side, { HOME: process.env.HOME, ...account.env });
    if (problem) throw new Error(problem);
  }
  const adapter = adapterOf(role.harness.type);
  if ((await adapter.isTrusted(repo, account)) === false) {
    // On a work installation the other values are not printed: one of them is the gateway's address.
    const env = Object.entries(account.env)
      .filter(([name]) => !work || name === "CLAUDE_CONFIG_DIR")
      .map(([name, value]) => `${name}=${quoted(value)} `)
      .join("");
    throw new Error(`${repo} is not trusted. Run \`cd ${quoted(repo)} && ${env}claude\`, accept the trust dialog, and start again.`);
  }
  return { role, account, adapter };
}

/** Render the trusted effective role for the checkout that will actually run it. */
export async function prepareRoleLaunch(
  factory: Factory,
  trusted: Awaited<ReturnType<typeof trustedAdapter>>,
  request: Omit<LaunchRequest, "role" | "account" | "sessionId">,
  sessionId?: string,
) {
  factory.assertAccount(request.worktree);
  const asked = { ...request, role: trusted.role, account: trusted.account };
  if ("announcedSession" in trusted.adapter) return trusted.adapter.prepare(asked);
  if (sessionId === undefined) throw new Error("a session is required for this adapter");
  return trusted.adapter.prepare({ ...asked, sessionId });
}

/** Prepare an isolated launch with a caller-owned run identity and a fresh session. */
export async function prepareFreshRoleLaunch(
  factory: Factory,
  trusted: Awaited<ReturnType<typeof trustedAdapter>>,
  request: Omit<LaunchRequest, "role" | "account" | "sessionId" | "runId">,
  identity: () => { runId: string; sessionId: string },
) {
  const { runId, sessionId } = identity();
  const launch = await prepareRoleLaunch(factory, trusted, { ...request, runId, isolated: true }, sessionId);
  return { runId, sessionId: "announcedSession" in trusted.adapter ? undefined : sessionId, launch };
}

export interface ClaimedAttempt {
  id: string;
  order: string; // the slug
  role: string;
  repo: string;
  title: string;
  /** The task's own words. */
  brief: string;
  /** What the wake adds to them in the brief. */
  sections?: BriefSections;
  checks: string[];
  runDir: string;
  startedAt: string;
  /** The run directories whose report bodies the brief already shows. */
  shown?: string[];
  /** The reference files that the wake's sections name, for a brief that has them. */
  files?: BriefFiles;
}

const conflictSection = ({ files, notes, subjects }: Unresolved, target: string) => `The branch \`${target}\` changed the same things as this work order. These files hold conflict markers:

${files.map((file) => `- ${file}`).join("\n")}
${notes.length ? `\nGit says:\n\n${notes.map((note) => `- ${note}`).join("\n")}\n` : ""}
In each marked block, the part above \`=======\` is \`${target}\` and the part below is this work order's change. Both must
keep working. Remove every marker. Run no git command that changes anything: the wrapper commits when you report.
The commit takes the work order's title, so your \`COMMIT:\` line must say only how you resolved the conflict.

If the right resolution is to delete a file, run \`churn rm <path>\` exactly as written, with no prefix such as \`cd ...\`.
Do not empty the file or leave it half done.
${subjects.length ? `\nThis work order's commits so far:\n\n${subjects.map((subject) => `- ${subject}`).join("\n")}\n` : ""}`;

/**
 * The branch that a slice of the feature starts from and is reviewed against, made if it is missing. One that is
 * missing after a slice landed held that work, so it is not made again.
 */
async function featureTarget(db: Db, repo: string, feature: NonNullable<ReturnType<typeof featureOf>>, main: string) {
  const { featureId, target, merged } = feature;
  const base = setFeatureBase(db, featureId, (await wtDriver.resolve(repo, `refs/heads/${main}`))!);
  const ref = `refs/heads/${target}`;
  if (!(await wtDriver.resolve(repo, ref))) {
    if (merged) throw new Error(`the feature branch ${target} is missing after a slice landed on it; restore it`);
    try {
      // The empty old value makes git refuse a ref that exists.
      orderGit(["-C", repo, "update-ref", ref, base, ""], { stdio: "pipe" });
    } catch (error) {
      // Another start may have made it first.
      if (!(await wtDriver.resolve(repo, ref))) throw error;
    }
  }
  if (!(await wtDriver.isAncestor(repo, base, ref))) {
    throw new Error(`the feature branch ${target} does not hold its base commit ${base}`);
  }
  return target;
}

/** The branch to make a landing order's branch from, once it holds everything that was recorded as landed on it. */
async function landingSource(repo: string, { target, base, slices }: NonNullable<ReturnType<typeof landingOf>>) {
  const ref = `refs/heads/${target}`;
  if (!(await wtDriver.resolve(repo, ref))) throw new Error(`the feature branch ${target} is missing; restore it`);
  const held = [
    { what: "its base", commit: base },
    ...slices.map((slice) => ({ what: `the slice ${slice.sliceId}`, commit: slice.landingCommit })),
  ];
  for (const { what, commit } of held) {
    if (!commit) throw new Error(`the feature branch ${target} has no recorded commit for ${what}`);
    if (!(await wtDriver.isAncestor(repo, commit, ref))) {
      throw new Error(`the feature branch ${target} does not hold ${what}, commit ${commit}`);
    }
  }
  return target;
}

/**
 * Of the declared checks, those that a role may run, and of `selected` those whose files it may name. An implementer
 * proves only the typecheck, known by its name: no other field says that a check runs no test. With layered checks it
 * also runs the files of the `selected` ones.
 */
export function workerChecks<C extends Check>(
  role: Pick<FactoryDefinition["roles"][string], "kind">,
  declared: C[],
  layered: boolean | undefined,
  selected: ("unit" | "integration")[],
): { checks: C[]; named: ("unit" | "integration")[] } {
  if (role.kind === "review") return { checks: [], named: [] };
  if (role.kind !== "implement") return { checks: declared, named: [] };
  const checks = declared.filter((check) =>
    check.name === "typecheck" || (layered && selected.some((name) => name === check.name) && check.runFiles));
  return { checks, named: selected.filter((name) => checks.some((check) => check.name === name)) };
}

/** Whether the brief bounds what it pastes and names files of the run folder (ADR 0151). */
export function compactBrief(kind: string, reviewing: boolean, patch: unknown): boolean {
  return !patch && (reviewing || kind === "verify");
}

/**
 * Writes down the terminal that hc has made, and gives its address. Its wrapper may be at work already, so a database
 * that stays locked does not make this a start that failed: a later wake or reconcile finds the terminal by its labels.
 */
export async function recordTerminal(db: Db, retry: StartRetry, id: string, address: string): Promise<string> {
  try {
    await retry(() => setTerminal(db, id, address));
  } catch (error) {
    if (!(error instanceof StartLocked)) throw error;
    console.error(`the database stayed locked, so the terminal ${address} of ${id} is not recorded`);
  }
  return address;
}

/**
 * Makes the worktree, the run directory, and the terminal of a claimed attempt. A failure marks the attempt
 * `not_started` and is thrown, but `StartLocked` is thrown with the attempt still running. Returns the terminal, or null
 * if the owner stopped the attempt meanwhile.
 */
export async function launchAttempt(
  { db, hc, paths, factory, bound = boundOf, adapterOf = workerAdapter, retry = noRetry }: {
    db: Db; hc: HcDriver; paths: StatePaths; factory: Factory; bound?: typeof boundOf; adapterOf?: AdapterOf;
    retry?: StartRetry;
  },
  attempt: ClaimedAttempt,
): Promise<string | null> {
  const { definition, hash, assertAccount } = factory;
  const { id, order, repo, runDir, title, startedAt } = attempt;
  /** Ends what the stopped attempt has, because nothing more is made for it. */
  const giveUp = async () => {
    console.error(`attempt ${id} was stopped by the owner`);
    await finishStop(db, hc, paths, id, { gaveUp: true });
    return null;
  };
  /** A project that has begun to wait for a release since the claim launches nothing. */
  const refuseWaiting = () => {
    const wait = runtimeWait(db, repo);
    if (wait) throw new RuntimeUpdatePending(waitMessage(wait));
  };
  try {
    const trusted = await trustedAdapter(factory, attempt.role, repo, adapterOf);
    const { role, adapter } = trusted;
    const reviewing = role.name === reviewRole(definition);
    const current = orderOfAttempt(db, id);
    const { orderId, goal } = current;
    const patch = homePatchOf(db, orderId);
    // A review runs no check, and an order that returns a patch has its validation for a proof.
    const declared = (role.kind === "review" || patch ? [] : attempt.checks).map((name): Check => {
      if (!Object.hasOwn(definition.checks, name)) throw new Error(`check "${name}" of this task is no longer declared`);
      return { name, ...definition.checks[name]! };
    });
    // With layered checks an implementer proves the files of "unit". The integration worker instead runs files of
    // "integration", as diagnostics (ADR 0085), and an implementer of a lane may too, of files that the order changes
    // (ADR 0094).
    const layered = definition.layeredChecks?.enabled || undefined;
    const integrating =
      (layered && role.kind === "implement" && role.name === "integration" && current.lane === "integration") ||
      undefined;
    const selected: ("unit" | "integration")[] =
      integrating ? ["integration"] : current.lane !== null ? ["unit", "integration"] : ["unit"];
    const { checks: run, named } = workerChecks(role, declared, layered, selected);
    const own = ownChecks(factory.shared, definition);
    const checks = withEvidence(run, own, { db, paths, order: current, definition });
    // With no check left, the attempt would pass with no proof.
    if (role.kind === "implement" && declared.length && !checks.some((check) => check.name === "typecheck")) {
      const names = declared.map((check) => check.name).join(", ");
      throw new Error(`an implementer runs only the check "typecheck", and this task has none of that name, only: ${names}`);
    }
    if (role.kind === "verify" && !patch && !checks.some((check) => check.name === "typecheck")) {
      throw new Error('a verifier needs the check "typecheck", and this task has none of that name');
    }
    if (isStopped(db, id)) return await giveUp();
    const branch = `churn/${order}`;
    const feature = featureOf(db, orderId);
    const target = feature ? await featureTarget(db, repo, feature, definition.merge.target) : definition.merge.target;
    const landing = landingOf(db, orderId);
    const whole = oneOrderFeature(db, orderId);
    // Only the new branch comes from the feature's. It is rebased and compared as any other.
    const source = landing && !(await wtDriver.resolve(repo, `refs/heads/${branch}`))
      ? await landingSource(repo, landing)
      : target;
    // With a home, no configuration of the code repository runs.
    const worktree = await wtDriver.ensure(repo, branch, source, { projectHooks: !factory.home });
    assertAccount(worktree.path);
    if (patch) exportHome(factory.home!, patch.base, worktree.path);
    // A reviewer of a patch of the home reads that patch and not a diff of the code. The copy of the home is untracked, so
    // the worktree of such an order is never clean.
    const reviewedPatch = reviewing && patch?.reviewed ? patch : undefined;

    // The attempt starts on the current target, unless that would take work out from under it.
    let conflict = await wtDriver.unresolved(worktree.path);
    if (reviewing && !reviewedPatch && (conflict || worktree.dirty)) {
      const why = conflict ? "an unresolved conflict" : "uncommitted changes";
      throw new Error(`cannot review ${branch}: its worktree has ${why}`);
    }
    if (checks.length && !conflict && !worktree.dirty) {
      // Tests set this, so that they need not wait the 2 minutes.
      const limitMs = Number(process.env.CHURN_COMMIT_LIMIT_MS) || undefined;
      const rebased = await wtDriver.rebase(worktree.path, target, limitMs);
      if (rebased.status === "conflict") conflict = await wtDriver.leaveConflict(worktree.path, target);
    }
    const base = (await wtDriver.resolve(worktree.path, "HEAD"))!;
    await retry(() => setBaseCommit(db, id, base));

    // It exists already when a wake was killed here.
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    const sections: BriefSections = {};
    if (conflict?.files.length) sections.conflict = conflictSection(conflict, target);
    if (patch && !reviewedPatch) sections.homeEdit = homeSection(patch.reviewed);
    if (["spec", "implement", "review"].includes(role.kind) && isLineAssembly(definition, current.lane)) {
      sections.reference = definitionReference();
    }
    const { body: unfinished, handover } = unfinishedRetrySection(db, id, worktree.dirty, role.harness.type);
    if (unfinished) sections.unfinished = unfinished;
    let review: AttemptRecord["review"];
    const implementers = Object.values(definition.roles).filter((r) => r.kind === "implement").map((r) => r.name);
    // Added by the code, so that no part of a long draft is lost on its way through the foreman.
    if (whole && role.kind === "spec") sections.goal = goal.trim();
    const revisions = ownerRevisions(db, orderId).map(({ text }) => text);
    /** What a repeat review of a patch compares, and the run directory's copy of the patch that this one reads. */
    let proposal: { home: string; commit: string; tree: string; patch: string } | undefined;
    const previous = reviewing ? previousReview(db, orderId) : undefined;
    const repeat = reviewing && !oneOrderFeature(db, orderId) && !!latestReview(db, orderId);
    // Without the commit there is no baseline, and none is guessed.
    const read = !reviewedPatch && previous?.commit ? await wtDriver.resolve(worktree.path, previous.commit) : undefined;
    let listed: ChangedFiles | undefined;
    /** The files whose patches a first review leaves out of its diff. */
    let omitted: ChangedFiles | undefined;
    const files = compactBrief(role.kind, reviewing, patch) ? attempt.files ?? briefFiles(runDir) : undefined;
    /** The diff since the commit that the previous review read, and what stands for it where it is not pasted. */
    let fix: string | undefined;
    let fixBody: string | undefined;
    if (reviewedPatch) {
      const { base: commit, proposed, tree } = reviewedPatch;
      if (!proposed || !tree) throw new Error(`cannot review ${orderId}: it has no proposed patch of the home`);
      const home = factory.home!;
      assertProposal({ home, commit, tree, worktree: worktree.path, base, patch: proposed }, runDir);
      proposal = { home, commit, tree, patch: join(runDir, "home.patch") };
      copyFileSync(proposed, proposal.patch);
      const plan = newestPlan(db, orderId, definition)?.summary;
      const diff = readFileSync(proposal.patch, "utf8");
      Object.assign(sections, reviewSections({ goal, plan, change: { homePatch: patchSection(commit, diff) } }));
    } else if (reviewing || role.kind === "verify") {
      const feature = role.kind === "verify" ? landing : undefined;
      const what = feature ? "feature" : "change of this work order";
      // A tester-fixer has its findings or failed checks, and a repeat review with a baseline has the earlier findings and
      // the fix: they open the files that they need. Every other review reads the whole diff.
      if (role.kind === "verify" || (previous?.findings && read)) listed = changedFiles(worktree.path, target, base);
      let diff: string | undefined;
      if (!listed) {
        diff = await wtDriver.diff(worktree.path, target);
        if (reviewing && !previous) {
          // The attempt's definition, so that the change under review cannot choose what is left out.
          ({ patch: diff, omitted } = splitReviewDiff(worktree.path, target, base, diff, definition.generatedPaths ?? []));
        }
      }
      fix = read ? fixDiff(worktree.path, read, base) : undefined;
      const shown = codeChangeSections(
        {
          what,
          target,
          listed,
          patch: diff,
          omitted,
          fix: fix === undefined ? undefined : { from: read!, to: base, patch: fix },
        },
        gitChangeSource(worktree.path, target, base, read),
        files,
      );
      const { change } = shown;
      fixBody = shown.fix;
      if (feature) {
        const slices = feature.slices.map((slice) => {
          let report = newestPassedReport(db, slice.orderId, implementers);
          if (files && report?.trim()) report = `In the file \`${files.add("report", `slice-${slice.sliceId}`, report)}\`.`;
          return { ...slice, report };
        });
        Object.assign(sections, featureSections({ brief: feature.brief, slices, change }));
      } else {
        let plan = newestPlan(db, orderId, definition)?.summary;
        if (files) plan = linkedPlan(plan, reviewing, files);
        Object.assign(sections, reviewSections({ goal, plan, change }));
      }
      const reviewed = whole && role.kind === "verify" ? reviewReport(db, orderId) : undefined;
      if (reviewed) sections.wholeReview = wholeReviewSection(reviewed, revisions, files);
    }
    if (reviewing) {
      if (previous && proposal) {
        // The commit of the code never moves here, so the trees of the two patches are compared.
        const tree = latestReview(db, orderId)!.change.split(":")[2]!;
        const earlier = join(previous.runDir, "home.patch");
        const diff = patchFixDiff({ ...proposal, earlier, read: tree }, runDir);
        Object.assign(sections, repeatReviewSection({ ...previous, commit: tree, head: proposal.tree, diff, patch: true }));
      } else if (previous) {
        const listed = Boolean(sections.changedFiles);
        Object.assign(sections, repeatReviewSection({ ...previous, head: base, diff: fix, listed, fixBody, files }));
      }
      // Also once a revision is done, so that a later review does not reject its work as outside the plan.
      if (revisions.length) sections.directions = ownerRevisionSection(revisions);
      const earlier = repeat ? earlierFindings(db, orderId) : [];
      sections.findingsFormat = findingsSection(earlier, repeat);
      review = {
        ...(proposal
          ? { outcomes: patchReviewOutcomes, change: `home:${proposal.commit}:${proposal.tree}` }
          : { outcomes: whole ? wholeReviewOutcomes : reviewOutcomes, change: changeId(worktree.path, target) }),
        findings: { version: 1, earlier },
      };
    }
    // A late-bound agent chooses its session once it runs, so there is none to resume.
    const session = "announcedSession" in adapter
      ? undefined
      : await chooseSession(db, { id, orderId, role, definition, hash, worktree: worktree.path });
    if (role.kind === "implement" && !session?.resumes) {
      const plan = newestPlan(db, orderId, definition);
      const unshown = plan && attempt.shown?.includes(plan.runDir) ? undefined : plan?.summary;
      if (!feature) Object.assign(sections, workSoFar({ worktree: worktree.path, target, plan: unshown }));
      // A handover has the plan also while the branch holds no commit.
      if (handover && unshown?.trim()) sections.plan = unshown.trim();
    }
    if (session?.why) console.error(`attempt ${id} ${session.why}`);
    // Every retry and step gets it again, from what Hand in stored.
    if (role.kind === "spec" || role.kind === "implement") sections.adrNumbers = adrNumbersSection(adrNumbersOf(db, orderId));
    const briefSections = attemptBriefSections({ assignment: attempt.brief, ...attempt.sections, ...sections }, role.harness.type, checks);
    const reminder = "Sub-agents are for search and reading only; they do not plan, review, or write code.";
    if (role.subagentModel && !briefSections.assignment?.includes(reminder)) {
      briefSections.assignment = [briefSections.assignment, reminder].filter(Boolean).join("\n\n");
    }
    await files?.write();
    const briefPath = await writeBrief(runDir, {
      attemptId: id,
      sections: briefSections,
      outcomes: review?.outcomes,
      ordinaryCommit: !conflict && !patch && !reviewing,
      moved: files?.moved(),
    });

    const fileDiffs = listed ?? omitted;
    const asked: Omit<LaunchRequest, "role" | "account" | "sessionId"> = {
      runId: id,
      worktree: worktree.path,
      repo,
      runDir,
      briefPath,
      message: session?.resumes ? "next" : "start",
      churnPath: paths.churn,
      actionsServer: fileURLToPath(new URL("./codex-worker-actions.ts", import.meta.url)),
      home: factory.home,
      namesFilesOf: named.length ? named : undefined,
      readFiles: files?.paths(),
      // A file with its own diff in the brief has no command.
      fileDiffs: fileDiffs && {
        from: fileDiffs.from,
        to: fileDiffs.to,
        paths: fileDiffs.files.filter((file) => file.diff === undefined).map((file) => file.path),
      },
    };
    const launch = await prepareRoleLaunch(factory, trusted, asked, session?.sessionId);
    const record: AttemptRecord = {
      id,
      role: role.name,
      harness: role.harness.type,
      model: role.harness.model,
      effort: role.harness.effort,
      gateway: (factory.config.side === "work" && role.harness.type === "claude-code") || undefined,
      promptCacheTtl: role.harness.type === "claude-code" ? role.promptCacheTtl : undefined,
      repo,
      worktree: worktree.path,
      branch,
      base,
      definition: hash,
      // The copy of the home is no diff of the code, so a patch order has no line limit.
      limits: patch
        ? { ...role.limits, diffLines: undefined }
        : whole && role.kind === "implement" ? { ...role.limits, diffLines: FEATURE_DIFF_LINES } : role.limits,
      homePatch: patch && {
        commit: patch.base,
        factory: definition.id,
        makes: role.kind === "implement",
        reviewed: patch.reviewed || undefined,
        reviewRole: patch.reviewed ? reviewRole(definition) : undefined,
      },
      checks,
      commandCheckInMinutes: definition.commandCheckInMinutes,
      account: definition.account,
      secrets: role.secrets,
      argv: launch.argv,
      env: launch.env,
      // Its session cannot reach the network, which a setup command usually needs.
      setup: role.harness.type === "codex" && role.setupCommands.length ? role.setupCommands : undefined,
      transcriptPath: launch.transcriptPath,
      // Nothing is launched yet, so this is where the session stood.
      transcriptOffset: launch.transcriptPath ? statSync(launch.transcriptPath, { throwIfNoEntry: false })?.size : undefined,
      lateSession: session ? undefined : true,
      resumes: session?.resumes,
      startedAt,
      review,
      testLine: role.kind === "verify" || integrating || undefined,
      integrating,
      changedOnly: (!integrating && named.includes("integration")) || undefined,
      layered,
      homeCommit: factory.homeCommit,
      target: definition.merge.target,
    };
    await writeFileAtomic(join(runDir, "attempt.json"), `${JSON.stringify(record, null, 2)}\n`);
    await retry(() => setSession(db, id, session?.sessionId,record.resumes !== undefined, role.harness.type, record.promptCacheTtl, {
      model: role.harness.model, effort: role.harness.effort, account: definition.account,
    }));
    writeShim(paths.churn);

    const request: HcRunRequest = {
      // hc refuses a second live terminal of this name, which also stops two starts at once.
      name: terminalName(order, role.name),
      cwd: worktree.path,
      command: { argv: [paths.churn, "attempt", runDir] },
      env: {},
      labels: {
        "churn.state": paths.root,
        "churn.factory": definition.id,
        "churn.repo": repo,
        "churn.order": order,
        "churn.role": role.name,
        "churn.attempt": id,
        "churn.branch": branch,
        "churn.title": title.slice(0, 80),
        "churn.started": startedAt,
        "churn.minutes": String(role.limits.minutes),
        "churn.result": "running",
      },
    };
    if (workOf(db, orderId)) {
      const authority = await currentAuthority(repo, definition);
      if (isStopped(db, id)) return await giveUp();
      const paid: Launch = { launchId: id, subjectId: orderId, kind: "worker" };
      // One that is held already is of a starter that ended before hc.run. The wrapper takes the one launch.
      refuseWaiting();
      await retry(() => beginLaunch(db, paid, authority, { bound: bound(paid) }));
    }
    if (isStopped(db, id)) return await giveUp();
    refuseWaiting();
    // The last write that the wrapper can still read. A lock after hc.run is not in its budget.
    const lockedBefore = retry.spent();
    if (lockedBefore.locks) {
      await writeFileAtomic(join(runDir, "attempt.json"), `${JSON.stringify({ ...record, lockedBefore }, null, 2)}\n`);
    }
    // Tried before looking, so that no gap is left between a look and the start. name_taken means hc started nothing.
    const terminal = await hc.run(request).catch(async (error) => {
      if (!(error instanceof HcError && error.kind === "name_taken")) throw error;
      const holder = (await hc.list({})).find((t) => t.name === request.name && t.state === "live");
      if (!holder || !ofAnotherProject(holder, paths.root)) throw error;
      return hc.run({ ...request, name: terminalName(order, role.name, paths.root) });
    });
    // Only this write is retried: hc.run has made the terminal.
    await recordTerminal(db, retry, id, terminal.address);
    if (isStopped(db, id)) return await giveUp();
    return terminal.address;
  } catch (error) {
    // The caller settles it, with the database's own instructions.
    if (error instanceof StartLocked) throw error;
    // A start that an event asked for goes back to the queue. Without one, it is not started like any other failure.
    if (error instanceof RuntimeUpdatePending && await retry(() => putBack(db, id, error.message, null))) {
      console.error(`did not start ${id}: ${error.message}`);
      return null;
    }
    if (setNotStarted(db, id, (error as Error).message)) throw error;
    console.error((error as Error).message);
    return await giveUp();
  }
}

/**
 * The pin and lane of the repository's work order of this slug, read before the factory is loaded; undefined for a new
 * order. What cannot be read is left for `loadFactory` to explain.
 */
async function pinBeforeLoad(repo: string, slug: string): Promise<ReturnType<typeof orderPin>> {
  // The factory's id tells where the records are, and needs no more of the factory.
  const id = await loadUserConfig(process.env.CHURN_CONFIG_DIR!)
    .then((config) => factoryId(sourceFor(config, repo).source))
    .catch(() => undefined);
  if (id === undefined) return undefined;
  const { db: path } = pathsForNew(repo, id);
  if (!existsSync(path)) return undefined;
  const db = openDbToResolve(path);
  try {
    return orderPin(db, repo, slug);
  } finally {
    db.close();
  }
}

export async function start(options: StartOptions): Promise<void> {
  const { order } = options;
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(order)) throw new Error("--order must be a slug: a-z, 0-9, - and _");
  const repo = mainCheckout(options.repo ?? process.cwd());
  // Before the factory is loaded: this release may be unable to read it.
  const wait = readDbs((db) => runtimeWait(db, repo)).found.find((found) => found !== undefined);
  if (wait) throw new Error(`${waitMessage(wait)}. No attempt was started.`);
  // An existing work order keeps the factory and the lane that it was made with.
  const existing = await pinBeforeLoad(repo, order);
  const whole = await loadFactory(repo, existing?.homeCommit);
  if (existing && options.lane !== undefined && options.lane !== existing.lane) {
    const stored = existing.lane === null ? "no lane" : `lane "${existing.lane}"`;
    throw new Error(`work order "${order}" is in ${stored}, not in lane "${options.lane}"`);
  }
  const lane = existing ? existing.lane : resolveLane(whole.definition, options.lane);
  assertNotLineAssembly(whole.definition, lane);
  const paths = pathsForNew(repo, whole.definition.id);
  const db = openDb(paths.db);
  const hc = createHcDriver();
  const print = (terminal: string | null, runDir: string) => console.log(JSON.stringify({ terminal, runDir }));
  try {
    // Read once: the adapter, the allowance, the claim and the launch of this start all follow the same choice.
    const factory = onChosenHarness(
      { ...whole, definition: laneDefinition(whole.definition, lane) }, workerHarness(db, repo)?.harness,
    );
    const { definition, hash, homeCommit } = factory;
    const { role } = await trustedAdapter(factory, options.role, repo);
    const brief = readFileSync(options.brief, "utf8");
    await reconcile(db, hc, paths);
    const earlier = options.event === undefined ? undefined : attemptByEvent(db, options.event);
    if (earlier) return print(earlier.terminal, earlier.runDir);
    const found = await hc.list({ "churn.state": paths.root, "churn.repo": repo, "churn.order": order, "churn.role": role.name });
    // The terminal of a stopped attempt may not have ended yet.
    const running = found.find((terminal) => !isStopped(db, terminal.labels["churn.attempt"]!));
    if (running) return print(running.address, paths.attempt(running.labels["churn.attempt"]!));

    const title = brief.split("\n").find((line) => line.trim())?.replace(/^\s*#*/, "").trim() ?? "";
    const stageChecks = Object.values(definition.stages).flatMap((stage) => (stage.role === role.name ? stage.checks : []));
    mkdirSync(paths.attempts(order), { recursive: true, mode: 0o700 });
    const allowance = (await startAllowances(factory, repo, paths.top, [role.name]))[role.name];
    const request = {
      factory: definition.id,
      repo,
      slug: order,
      title,
      goal: brief,
      definitionHash: hash,
      homeCommit,
      lane: lane ?? undefined,
      role: role.name,
      checks: [...new Set(stageChecks)],
      eventId: options.event,
      minutes: role.limits.minutes,
      lastRunDir: lastRunDir(paths.attempts(order), role.name),
      runDir: paths.attempt,
      allowance,
    };
    let claim: ReturnType<typeof claimAttempt>;
    try {
      claim = claimAttempt(db, request);
    } catch (error) {
      if ((error as Error).message !== allowance?.reason) throw error;
      throw new Error(`${allowance.reason}. No attempt was started; try again later.`);
    }
    if ("existing" in claim) return print(claim.existing.terminal, claim.existing.runDir);
    const { attemptId: id, runDir, startedAt, checks } = claim;
    const attempt = { id, order, role: role.name, repo, title, brief, checks, runDir, startedAt };
    print(await launchAttempt({ db, hc, paths, factory }, attempt), runDir);
  } finally {
    await hc.close();
    db.close();
  }
}
