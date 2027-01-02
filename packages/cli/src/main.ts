import { existsSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadUserConfig } from "@churn/definition";
import { createHcDriver } from "@churn/hc";
import { statePaths } from "@churn/journal";
import { AdmissionError, homeWarnings, noSideWarning, refusalLine, refusedRepos, sidedConfig } from "./admission.ts";
import { attempt } from "./attempt.ts";
import { check } from "./check.ts";
import { curateAnswer, curateBacklogImport, curateBacklogList, curateDiscard, curateHandIn, curateList, curateNew, curateRun } from "./curate.ts";
import { findProjects } from "./dashboard-data.ts";
import { serveDashboard } from "./dashboard-server.ts";
import { fullCheckRecords, migrations, openDb, openRepos, outboxAfter, rosterRows, runtimeWaits } from "./db.ts";
import { delegateRun } from "./delegated-intake.ts";
import { driver, printDriverSkill } from "./driver.ts";
import { dispatchDriver } from "./driver-codex.ts";
import { submitFeedback } from "./driver-feedback.ts";
import { driverFloor } from "./driver-floor.ts";
import { driverProject } from "./driver-project.ts";
import { cliOptions, driverMcp, enterDriverMcp } from "./driver-mcp.ts";
import { driverGrantCommand } from "./driver-grant.ts";
import { fullCheck, fullCheckRun } from "./full-check.ts";
import { grantRun } from "./grant-run.ts";
import { guideCommand } from "./driver-guide.ts";
import { leadRun } from "./lead-run.ts";
import { approve, migrate, relink } from "./home.ts";
import { merge, mergeRun } from "./merge.ts";
import { moveState } from "./move.ts";
import { onboard } from "./onboard.ts";
import { ownerConsole } from "./owner-console-launch.ts";
import { fullCheckStatus } from "./periodic-full-checks.ts";
import { gatewayWarnings } from "./pi.ts";
import { homeProblems } from "./project-home.ts";
import { assertCutOwner, cutRelease } from "./release-cut.ts";
import { parseReleaseIntake, readReleaseArgs } from "./release-args.ts";
import { leave } from "./release-guard.ts";
import { definitionInfo } from "./release-prepare.ts";
import { installedReleases, schemaOf } from "./release-state.ts";
import { update } from "./release-update.ts";
import { validateDefinition } from "./validate-definition.ts";
import { cancel, factories, hold, order, release, retire, say } from "./order.ts";
import { recapCommand, windowFlagsMisused } from "./recap-command.ts";
import { reconcile } from "./reconcile.ts";
import { report } from "./report.ts";
import { restoreLandings } from "./restore-landings.ts";
import { restoreUsage } from "./restore-usage.ts";
import { superviseRun } from "./supervision-wake.ts";
import { rm } from "./rm.ts";
import { rosterOf, rosterView } from "./roster.ts";
import { loadFactory, mainCheckout, start } from "./start.ts";
import { dbDirs, readDbs } from "./state.ts";
import { timing } from "./timing.ts";
import { wake, wakeRun } from "./wake.ts";
import { assertOwnerSwitches, chooseWorkerHarness } from "./worker-harness.ts";
import { dispatchSkillEval } from "./skill-eval.ts";

const usage = `usage:
  churn start <role> --brief <file> --order <slug> [--repo <path>] [--event <id>] [--lane <id>]
  churn order --title <text> --goal-file <file> [--repo <path>] [--slug <slug>] [--direct] [--lane <id>]
  churn say <order id> --text-file <file> [--key <key>]
  churn hold <order id> [--until <order id>]
  churn release <order id>
  churn release cut <version>
  churn releases
  churn cancel <order id> [--yes]
  churn retire-task <order id> <task number> --reason <text>
  churn wake <order id>
  churn merge <order id>
  churn factories --json
  churn worker-harness [claude-code|codex]
  churn skill-eval <skill folder> --repo <path> [--role <role>] [--scenarios <n>] [--repeats <n>] [--write-scenarios | --yes] [--json]
  churn onboard <repo> [--id <id>] [--account <name>] [--side <work|personal>] [--home <path>] [--yes]
  churn home approve [<repo>] [--commit <rev>] [--yes]
  churn home migrate <repo> [--home <path>] [--yes]
  churn home relink <repo> [--from <old checkout>] [--home <new home>] [--yes]
  churn curate new --text-file <file> [--repo <path>] [--external] [--assume-defaults] [--key <key>]
  churn curate backlog list [--file <path>]
  churn curate backlog import <ref> [--file <path>]
  churn curate answer <request id> --text-file <file> [--repo <path>] [--if-current <revision>] [--key <key>]
  churn curate hand-in <request id> [--repo <path>] [--if-current <revision>] [--key <key>] [--lane <id>]
  churn curate discard <request id> [--key <key>]
  churn curate list --json
  churn curate list --json --short
  churn curate list --json --request <request id>
  churn attempt <run directory>
  churn check [name [file...]]
  churn full-check <commit>
  churn validate-definition
  churn rm <path>
  churn reconcile
  churn update [--commit <rev>] [--preview]
  churn update --rollback [--restore-backup]
  churn move-state [--repo <path>]
  churn roster --json
  churn roster --json --short
  churn roster --json --order <order id>
  churn driver [<repo>] [--harness <claude-code|codex>] [-- <claude args...>]
  churn console [<repo>] [--continue]
  churn driver-floor --repo <repo> --json [--details [--after <seq>]]
  churn driver-mcp --repo <repo>
  churn driver-grant issue --repo <repo> --until <future time>
  churn driver-grant revoke --repo <repo>
  churn feedback --text-file <file> [--order <order id> | --request <request id>]
  churn guide [topic] [--repo <path>]
  churn dashboard [--port <n>]
  churn outbox --json [--after <seq>] [--repo <path>]
  churn timing [<feature or order>] [--json]
  churn report [--repo <path>] [--days <n>] [--previous] [--json]
  churn recap [--repo <path>] [--since <timestamp> | --hours <n>] [--json]
  churn restore-usage
  churn restore-landings
Agent? Run: churn --skill`;

/**
 * A line for each repository, registered or with work going on, that this installation refuses. Returns those lines.
 * Only reads.
 */
async function warnRefused(): Promise<string[]> {
  try {
    const config = await sidedConfig();
    if (!config) return [];
    const lines = (await refusedRepos(config, readDbs(openRepos).found.flat())).map(refusalLine);
    for (const line of lines) console.error(line);
    return lines;
  } catch (error) {
    if (!(error instanceof AdmissionError)) throw error;
    console.error(error.message);
    return [];
  }
}

/** The project homes that cannot be used, but for the lines of `named`, and the factories that a home shadows. */
async function warnHomes(named: string[]) {
  const config = await loadUserConfig(process.env.CHURN_CONFIG_DIR!).catch(() => undefined);
  if (!config) return;
  const problems = homeProblems(config).filter((line) => !named.includes(line));
  for (const line of [...problems, ...(await homeWarnings(config))]) console.error(line);
}

/** The accounts of a work installation that cannot run its work. A config that does not load is reported already. */
async function warnGateway() {
  const config = await loadUserConfig(process.env.CHURN_CONFIG_DIR!).catch(() => undefined);
  if (config) for (const line of gatewayWarnings(config)) console.error(line);
}

/** After an owner's command, on an installation that declares no side. A config that does not load says nothing here. */
async function warnNoSide() {
  const dir = process.env.CHURN_CONFIG_DIR!;
  const config = await loadUserConfig(dir).catch(() => undefined);
  if (config && config.side === undefined) console.error(noSideWarning(join(dir, "config.yaml")));
}

/** `churn reconcile` and `churn roster`, which first reconciles. With `view`, it prints the roster. */
async function reconciled(view?: Parameters<typeof rosterView>[1]) {
  const hc = createHcDriver();
  try {
    const rows: ReturnType<typeof rosterRows> = [];
    const checked: ReturnType<typeof fullCheckRecords> = [];
    const waits: ReturnType<typeof runtimeWaits> = [];
    for (const paths of dbDirs()) {
      const db = openDb(paths.db);
      try {
        await reconcile(db, hc, paths, { unhandled: true });
        if (view) {
          rows.push(...rosterRows(db));
          checked.push(...fullCheckRecords(db));
          waits.push(...runtimeWaits(db));
        }
      } finally {
        db.close();
      }
    }
    if (view) {
      const fullChecks = await fullCheckStatus((await findProjects()).projects, checked);
      console.log(JSON.stringify(rosterView(await rosterOf(rows, statePaths(process.env).top, fullChecks, waits), view)));
    }
  } finally {
    await hc.close();
  }
}

function cursorOf(after: string): number {
  const seq = Number(after);
  if (!/^\d+$/.test(after) || !Number.isSafeInteger(seq)) throw new Error(`--after must be a whole number, not "${after}"`);
  return seq;
}

/** With `repoDir`, only the events in its project's database. Each database numbers its own, so a cursor is of one. */
async function outbox(after = "0", repoDir?: string) {
  const seq = cursorOf(after);
  let repo: string | undefined;
  let path = statePaths(process.env).db;
  if (repoDir !== undefined) {
    repo = mainCheckout(repoDir);
    path = statePaths(process.env, (await loadFactory(repo)).definition.id).db;
    // `openDb` would create it.
    if (!existsSync(path)) return console.log(JSON.stringify({ events: [], cursor: seq }));
  }
  const db = openDb(path);
  try {
    console.log(JSON.stringify(outboxAfter(db, seq, repo)));
  } finally {
    db.close();
  }
}

/** Serves until the process is stopped. */
async function dashboard(option = "4173") {
  const port = Number(option);
  if (!/^\d+$/.test(option) || port > 65_535) throw new Error(`--port must be a number up to 65535, not "${option}"`);
  const server = await serveDashboard(port).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EADDRINUSE") throw error;
    throw new Error(`port ${port} is in use; give another with --port <n>`);
  });
  console.log(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
}

async function main() {
  // Before the arguments are read, because the selected release may know other options.
  const top = resolve(statePaths(process.env).top);
  enterDriverMcp(top, process.argv.slice(2));
  // Only alone, and not as a parser option: `churn reconcile --help` must fail rather than reconcile.
  const [only, ...rest] = process.argv.slice(2);
  if (!process.env.CHURN_WORKER && !rest.length && (only === "--help" || only === "-h")) {
    console.log(usage);
    return;
  }
  // What follows the `--` of `churn driver` is claude's, and the parser would mix it with the positionals.
  const argv = process.argv.slice(2);
  if (only === "skill-eval") {
    if (process.env.CHURN_WORKER) throw new Error("a worker may run no churn command but `churn check` and `churn rm`");
    process.env.CHURN_STATE_DIR = resolve(statePaths(process.env).root);
    process.env.CHURN_CONFIG_DIR = resolve(process.env.CHURN_CONFIG_DIR || join(homedir(), ".config/churn"));
    await dispatchSkillEval(argv.slice(1));
    return;
  }
  if (only === "--skill" && !rest.length) {
    if (process.env.CHURN_WORKER) throw new Error("a worker may run no churn command but `churn check` and `churn rm`");
    process.env.CHURN_STATE_DIR = resolve(statePaths(process.env).root);
    process.env.CHURN_CONFIG_DIR = resolve(process.env.CHURN_CONFIG_DIR || join(homedir(), ".config/churn"));
    // A read must not make Git fetch what a partial clone lacks.
    process.env.GIT_NO_LAZY_FETCH = "1";
    await printDriverSkill();
    return;
  }
  if (only === "driver") {
    if (process.env.CHURN_WORKER) throw new Error("a worker may run no churn command but `churn check` and `churn rm`");
    await dispatchDriver(argv.slice(1), driver);
    if (!process.exitCode) await warnNoSide();
    return;
  }
  const cut = only === "driver" ? argv.indexOf("--") : -1;
  const { values, positionals } = parseReleaseIntake((strict) => parseArgs({
    strict: strict as true,
    args: cut < 0 ? argv : argv.slice(0, cut),
    allowPositionals: true,
    options: {
      ...cliOptions,
      ...(only === "driver" ? { harness: { type: "string" as const } } : {}),
    },
  }));
  const [command, first, second] = positionals;
  // A worker reports in its last message, so it needs only its checks and a way to delete a file (ADRs 0033, 0045).
  if (process.env.CHURN_WORKER && command !== "check" && command !== "rm") {
    throw new Error("a worker may run no churn command but `churn check` and `churn rm`");
  }
  const releaseRoute = readReleaseArgs(positionals, values);
  const backlog = command === "curate" && first === "backlog";
  if (values.file !== undefined && (!backlog || !values.file.trim())) throw new Error(usage);
  if (backlog && (Object.keys(values).some((name) => name !== "file") ||
    !((second === "list" && positionals.length === 3) ||
      (second === "import" && positionals.length === 4 && positionals[3]))) ) throw new Error(usage);
  if (only === "driver-mcp" && !(
    (argv.length === 3 && argv[1] === "--repo" && argv[2]?.trim()) ||
    (argv.length === 2 && argv[1]?.startsWith("--repo=") && argv[1].slice(7).trim())
  )) throw new Error(usage);
  if (values.key === "") throw new Error(usage);
  if ((values.external || values["assume-defaults"]) && !(command === "curate" && first === "new")) {
    throw new Error(usage);
  }
  const guardable = command === "curate" && (first === "answer" || first === "hand-in");
  if (values["if-current"] !== undefined && (!guardable || values["if-current"] === "")) throw new Error(usage);
  // An empty path would be read as the current folder, and pass for the repository that the caller is in.
  if (guardable && values.repo === "") throw new Error(usage);
  const laned = command === "start" || command === "order" || (command === "curate" && first === "hand-in");
  if (values.lane !== undefined && (!laned || values.lane === "")) throw new Error(usage);
  const ofOnboard = ["id", "account", "side", "home", "yes"];
  const ofHome = first === "migrate" ? ["home", "yes"] : first === "relink" ? ["from", "home", "yes"] : ["commit", "yes"];
  const ofUpdate = ["commit", "rollback", "restore-backup", "preview"];
  const allowed = command === "onboard" ? ofOnboard : command === "home" ? ofHome : command === "update" ? ofUpdate
    : command === "cancel" ? ["yes"] : [];
  const limited = [...ofOnboard, ...ofUpdate, "home", "from"];
  if (Object.keys(values).some((name) => limited.includes(name) && !allowed.includes(name))) throw new Error(usage);
  const { side } = values;
  if (side !== undefined && side !== "work" && side !== "personal") {
    throw new Error(`--side is work or personal, not "${side}"`);
  }
  if (command !== "dashboard" && values.port !== undefined) throw new Error(usage);
  if (command !== "report" && (values.days !== undefined || values.previous !== undefined)) throw new Error(usage);
  if (windowFlagsMisused(command, values)) throw new Error(usage);
  if (command !== "console" && values.continue !== undefined) throw new Error(usage);
  if (command !== "driver-floor" && values.details !== undefined) throw new Error(usage);
  const curateListing = command === "curate" && first === "list";
  if (command !== "roster" && !curateListing && values.short !== undefined) throw new Error(usage);
  if (command !== "feedback" && values.request !== undefined &&
    (!curateListing || values.request === "" || values.short)) throw new Error(usage);
  if (command === "roster" && (values.order === "" || (values.short && values.order !== undefined))) {
    throw new Error(usage);
  }

  // Absolute, so that the shim, the adapter, and the labels name the same directories from anywhere.
  process.env.CHURN_STATE_DIR = resolve(statePaths(process.env).root);
  process.env.CHURN_CONFIG_DIR = resolve(process.env.CHURN_CONFIG_DIR || join(homedir(), ".config/churn"));

  // Before the mark is deleted below: a check must not start a run of every check.
  if ((command === "full-check" || command === "full-check-run") && process.env.CHURN_CHECK) {
    throw new Error("a check may not run `churn full-check`");
  }
  // Also before the marks are deleted below. Reading the choice is no switch.
  if (command === "worker-harness" && first) assertOwnerSwitches();
  const grantAction = command === "driver-grant" && positionals.length === 2 && values.repo?.trim() &&
    ((first === "issue" && values.until?.trim() && Object.keys(values).every((name) => ["repo", "until"].includes(name))) ||
     (first === "revoke" && Object.keys(values).length === 1))
    ? first as "issue" | "revoke"
    : undefined;
  if (grantAction) assertOwnerSwitches(`churn driver-grant ${grantAction}`);
  const carriedBy = process.env.CHURN_DRIVER === undefined ? undefined : "driver";
  if (releaseRoute?.kind === "cut") assertCutOwner();
  // The dashboard serves until it is stopped, and a full check is long and takes the guard again only for each of its
  // writes: neither may keep a switch waiting. An update is the switch.
  if (command === "dashboard" || command === "update" || command === "full-check") leave();
  // Else an hc server that this command starts would pass them on to the owner's terminals.
  if (command !== "update") {
    delete process.env.CHURN_DRIVER;
    delete process.env.CHURN_CHECK;
  }
  // The launch identity of a driver session, which no terminal or detached run of this command may take along.
  const launch = process.env.CHURN_LAUNCH;
  delete process.env.CHURN_LAUNCH;

  if (command === "start" && first && values.brief && values.order) {
    const { brief, order, repo, event, lane } = values;
    await start({ role: first, brief, order, repo, event, lane });
  } else if (command === "order" && values.title && values["goal-file"]) {
    const { title, repo, slug, direct = false, lane } = values;
    await order({ title, goalFile: values["goal-file"], repo, slug, direct, lane });
  } else if (command === "say" && first && values["text-file"]) {
    await say(first, values["text-file"], values.key, carriedBy);
  } else if (command === "hold" && first && !second && values.until !== "") {
    await hold(first, values.until);
  } else if (releaseRoute?.kind === "releases") {
    for (const release of installedReleases(resolve(statePaths(process.env).top))) {
      console.log(`${release.current ? "*" : " "} ${release.version ?? "unversioned"} ${release.commit} ${release.id} ${release.takenAt}`);
    }
  } else if (releaseRoute?.kind === "cut") {
    await cutRelease(releaseRoute.version);
  } else if (releaseRoute?.kind === "release") {
    await release(releaseRoute.order);
  } else if (command === "cancel" && first && !second && Object.keys(values).every((name) => name === "yes")) {
    await cancel(first, { yes: values.yes });
  } else if (
    command === "retire-task" && positionals.length === 3 && /^[1-9]\d*$/.test(second!) &&
    Number.isSafeInteger(Number(second)) && values.reason?.trim() && Object.keys(values).length === 1
  ) {
    await retire(first!, Number(second), values.reason);
  } else if (command === "wake" && first) {
    await wake(first);
  } else if (command === "wake-run" && first) {
    // What `churn wake`, and `churn` itself, start in the background.
    await wakeRun(first);
  } else if (command === "merge" && first) {
    await merge(first);
  } else if (command === "merge-run" && first) {
    // What `churn merge`, and a wake for the foreman, start in the background.
    await mergeRun(first, values.foreman ? "foreman" : "owner");
  } else if (command === "factories" && values.json) {
    await factories();
  } else if (
    command === "worker-harness" && positionals.length <= 2 && !Object.keys(values).length &&
    (first === undefined || first === "claude-code" || first === "codex")
  ) {
    await chooseWorkerHarness(first);
  } else if (command === "onboard" && first && !second && Object.keys(values).every((name) => ofOnboard.includes(name))) {
    await onboard({ repo: first, id: values.id, account: values.account, side, home: values.home, yes: values.yes });
  } else if (
    command === "home" && first === "approve" && positionals.length <= 3 &&
    Object.keys(values).every((name) => ofHome.includes(name))
  ) {
    await approve({ repo: second, commit: values.commit, yes: values.yes });
  } else if (
    command === "home" && first === "migrate" && second && positionals.length === 3 &&
    Object.keys(values).every((name) => ofHome.includes(name))
  ) {
    await migrate({ repo: second, home: values.home, yes: values.yes });
  } else if (
    command === "home" && first === "relink" && second && positionals.length === 3 &&
    Object.keys(values).every((name) => ofHome.includes(name))
  ) {
    await relink({ repo: second, from: values.from, home: values.home, yes: values.yes });
  } else if (backlog && second === "list") {
    curateBacklogList(values.file);
  } else if (backlog && second === "import") {
    await curateBacklogImport(positionals[3]!, values.file);
  } else if (command === "curate" && first === "new" && values["text-file"]) {
    const { repo, external, key } = values;
    const assumeDefaults = values["assume-defaults"];
    await curateNew({ textFile: values["text-file"], repo, external, assumeDefaults, key, carriedBy });
  } else if (command === "curate" && first === "answer" && second && values["text-file"]) {
    const { repo, key } = values;
    await curateAnswer(second, values["text-file"], { repo, ifCurrent: values["if-current"], key, carriedBy });
  } else if (command === "curate" && first === "hand-in" && second) {
    const { repo, key, lane } = values;
    await curateHandIn(second, { repo, ifCurrent: values["if-current"], key, lane });
  } else if (
    command === "curate" && first === "discard" && second && positionals.length === 3 &&
    Object.keys(values).every((name) => name === "key")
  ) {
    await curateDiscard(second, { key: values.key });
  } else if (command === "curate" && first === "list" && values.json) {
    curateList({ short: values.short, request: values.request });
  } else if (command === "curate-run" && first) {
    // What `churn curate new` and `churn curate answer` start in the background.
    await curateRun(first);
  } else if (command === "supervise-run" && first) {
    // What the ends of the other runs start in the background, for delegated work.
    await superviseRun(first);
  } else if (
    // What the owner console's `/churn` runs, and nothing else.
    command === "grant-run" && !first && values["text-file"] && values.repo && values.key &&
    Object.keys(values).every((name) => ["text-file", "repo", "key"].includes(name))
  ) {
    await grantRun({ textFile: values["text-file"], repo: values.repo, key: values.key });
  } else if (
    // What the owner console's `delegate` tool runs, and no owner operation.
    command === "delegate-run" && !first && values["text-file"] && values.repo && values.key &&
    Object.keys(values).every((name) => ["text-file", "repo", "key"].includes(name))
  ) {
    await delegateRun({ textFile: values["text-file"], repo: values.repo, key: values.key });
  } else if (command === "lead-run" && first) {
    // What `churn order` and a hand-in start in the background, if the factory has a lead. `--again` is for a queue that
    // has changed since: it takes the orders that the lead made wait, too.
    await leadRun(first, { again: values.again });
  } else if (command === "attempt" && first) {
    await attempt(resolve(first));
  } else if (command === "check" && !Object.keys(values).length) {
    await check(first, positionals.slice(2));
  } else if (command === "full-check" && first && !second && !Object.keys(values).length) {
    await fullCheck(first);
  } else if (command === "full-check-run" && first) {
    // What a landing, a run and a reconcile start in the background.
    await fullCheckRun(first);
  } else if (command === "release-info" && !first && !Object.keys(values).length) {
    // What an update asks a candidate release.
    console.log(JSON.stringify({ protocol: 1, schema: schemaOf(migrations) }));
  } else if (command === "definition-info" && !first && !Object.keys(values).length) {
    // What a release that cannot read a commit asks that commit's own code.
    console.log(JSON.stringify(await definitionInfo()));
  } else if (command === "validate-definition" && !first && !Object.keys(values).length) {
    await validateDefinition();
  } else if (releaseRoute?.kind === "update") {
    await update(releaseRoute.options);
  } else if (command === "rm" && first && !second) {
    await rm(first);
  } else if (command === "reconcile") {
    await reconciled();
    await warnRefused();
    await warnGateway();
  } else if (command === "move-state" && !first) {
    await moveState(values.repo);
  } else if (command === "roster" && values.json) {
    await reconciled({ short: values.short, order: values.order });
    await warnHomes(await warnRefused());
  } else if (command === "driver-mcp" && !first && values.repo?.trim() && Object.keys(values).length === 1) {
    await driverMcp(values.repo, top, launch);
  } else if (
    command === "feedback" && !first && values["text-file"] &&
    Object.entries(values).every(([name, value]) => ["text-file", "order", "request"].includes(name) && String(value).trim())
  ) {
    const { order, request } = values;
    const project = await driverProject(process.cwd());
    const text = readFileSync(values["text-file"], "utf8");
    console.log(JSON.stringify(submitFeedback(project, { text, order, request }, launch)));
  } else if (grantAction) {
    await driverGrantCommand(grantAction, values.repo!, values.until);
  } else if (command === "guide" && positionals.length <= 2 && Object.keys(values).every((name) => name === "repo") &&
    (values.repo === undefined || values.repo.trim())) {
    await guideCommand(first, values.repo);
  } else if (command === "console" && !second && Object.keys(values).every((name) => name === "continue")) {
    await ownerConsole(first, { continue: values.continue });
  } else if (
    command === "driver-floor" && !first && values.repo && values.json &&
    Object.keys(values).every((name) => ["repo", "json", "details", "after"].includes(name)) &&
    (values.after === undefined || values.details)
  ) {
    const after = values.after === undefined ? undefined : cursorOf(values.after);
    await driverFloor(values.repo, { details: values.details, after });
  } else if (command === "dashboard" && !first && Object.keys(values).every((name) => name === "port")) {
    await dashboard(values.port);
  } else if (command === "outbox" && values.json) {
    await outbox(values.after, values.repo);
  } else if (command === "timing" && !second) {
    await timing(first, values.json);
    await warnRefused();
  } else if (
    command === "report" && positionals.length === 1 && values.repo !== "" &&
    Object.keys(values).every((name) => ["repo", "days", "json", "previous"].includes(name))
  ) {
    await report({ repo: values.repo, days: values.days, json: values.json, previous: values.previous });
  } else if (
    command === "recap" && positionals.length === 1 && values.repo !== "" &&
    Object.keys(values).every((name) => ["repo", "since", "hours", "json"].includes(name))
  ) {
    await recapCommand({ repo: values.repo, since: values.since, hours: values.hours, json: values.json });
  } else if (command === "restore-usage" && positionals.length === 1 && !Object.keys(values).length) {
    await restoreUsage();
  } else if (command === "restore-landings" && positionals.length === 1 && !Object.keys(values).length) {
    await restoreLandings();
  } else {
    throw new Error(usage);
  }
  // Not for what a worker or the factory runs by itself, nor for the dashboard, which shows its own.
  const quiet = ["attempt", "check", "rm", "dashboard", "driver-floor", "driver-mcp", "release-info", "definition-info", "validate-definition", "guide"];
  const own = !quiet.includes(command!) && !command!.endsWith("-run");
  if (own && !process.exitCode) await warnNoSide();
}

await main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
