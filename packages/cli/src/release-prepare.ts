// Makes a candidate release from a commit of the source checkout, and proves it. Nothing here selects it.
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync,mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FactoryDefinition } from "@churn/contracts";
import { commitSource, declaredChecks, loadDefinition } from "@churn/definition";
import { type Check, DefinitionRejected, logName, runCheck } from "./checks.ts";
import { assertInCheckout, mainCheckoutOf } from "./driver-project.ts";
import { knownDefaultBranch } from "./onboard-preflight.ts";
import { canonical } from "./project-home.ts";
import { takeCheckTurn } from "./release-check-turn.ts";
import { mainOf, type RuntimeRelease, runtimeDir, type Selection } from "./release-state.ts";
import { validateSource } from "./validate-definition.ts";

/** For `npm ci`, `release-info` and `definition-info`, which no factory declares. */
export const INSTALL_MINUTES = 10;
const INFO_LIMIT_MS = 60_000;
/** A definition holds every role's guidance. */
const DEFINITION_BYTES = 64 * 1024 * 1024;

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** The checkout that releases are made from: the remembered one, or for the first update the one that runs. */
export function sourceOf(selection?: Selection): string {
  if (selection) {
    const { source } = selection;
    let main: string | undefined;
    try {
      main = mainCheckoutOf(source);
    } catch {
      main = undefined;
    }
    if (main !== canonical(source)) {
      throw new Error(`the source of Churn, ${source}, is not the top of a Git main checkout`);
    }
    return main;
  }
  const own = canonical(fileURLToPath(new URL("../../../", import.meta.url)));
  const main = mainCheckoutOf(own);
  if (main !== own) throw new Error(`${own} is not a main checkout: run this from the Churn in ${main}`);
  assertInCheckout(process.cwd(), own);
  return own;
}

/** The commit that `rev` names now, or without one the tip of the default branch. */
export async function resolveCommit(source: string, rev?: string): Promise<string> {
  let name = rev;
  if (name === undefined) {
    const branch = await knownDefaultBranch(source);
    if (branch === undefined) throw new Error(`the default branch of ${source} is not known: give --commit <rev>`);
    name = `refs/heads/${branch}`;
  }
  try {
    return git(source, "rev-parse", "--verify", "--end-of-options", `${name}^{commit}`);
  } catch {
    throw new Error(`${source} has no commit ${name}`);
  }
}

/**
 * The names that `candidateEnvironment` sets, which a check on a copy inherits. Without them, a check that runs `churn`
 * would use the owner's live state.
 */
export const SCRATCH_VARIABLES = ["CHURN_STATE_DIR", "CHURN_CONFIG_DIR", "HC_SESSION"];

/** The caller's, with no state, configuration or terminal of this installation. */
export function candidateEnvironment(scratch: string): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CHURN_|HC_)/.test(name))),
    CHURN_STATE_DIR: join(scratch, "state"),
    CHURN_CONFIG_DIR: join(scratch, "config"),
    // Short, because hc refuses a session whose socket path exceeds the system's limit of about 100 bytes.
    HC_SESSION: `cr-${randomBytes(4).toString("hex")}`,
    PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`,
  };
}

/** A clone of its own at `commit`, detached: no remote, and no object shared with the source. */
export function copyAt(source: string, commit: string, dir: string) {
  git(dirname(dir), "init", "-q", dir);
  const quiet = ["-c", "core.hooksPath=/dev/null"];
  git(dir, ...quiet, "fetch", "-q", "--no-tags", source, commit);
  git(dir, ...quiet, "checkout", "-q", "--detach", commit);
}

/** Runs one check of the candidate, or throws with its name and log. */
async function prove(
  check: Check, runtime: string, logPath: string, env: NodeJS.ProcessEnv, options: Parameters<typeof runCheck>[4],
) {
  console.log(`running ${check.name}`);
  const { passed, timedOut } = await runCheck(check, runtime, logPath, env, options);
  if (!passed) throw new Error(`check ${check.name} ${timedOut ? "timed out" : "failed"}, log ${logPath}`);
}

/** The schema that the candidate says it has. A release without this cannot be switched to. */
function releaseInfo(runtime: string, commit: string, logPath: string, env: NodeJS.ProcessEnv): string[] {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [mainOf(runtime), "release-info"], {
    cwd: runtime,
    env,
    encoding: "utf8",
    timeout: INFO_LIMIT_MS,
    killSignal: "SIGKILL",
  });
  writeFileSync(logPath, `${stdout}${stderr}${error?.message ?? ""}`, { mode: 0o600 });
  let info: { protocol?: unknown; schema?: unknown } | undefined;
  try {
    info = status === 0 ? JSON.parse(stdout) : undefined;
  } catch {
    info = undefined;
  }
  const schema = info?.schema;
  if (info?.protocol !== 1 || !Array.isArray(schema) || !schema.every((entry) => typeof entry === "string")) {
    throw new Error(`commit ${commit} cannot be a release: its \`release-info\` is not of protocol 1, log ${logPath}`);
  }
  return schema;
}

const errorsOf = (problems: Awaited<ReturnType<typeof loadDefinition>>["problems"]) =>
  problems.filter((p) => p.level === "error").map((p) => `.factory/${p.file}${p.path}: ${p.message}`);

/** What `churn definition-info` prints: `HEAD` of the checkout that holds this code, as this code reads it. */
export async function definitionInfo() {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const commit = git(root, "rev-parse", "HEAD");
  // Without the default branch, which `wt` tells, and that may write to Git's configuration.
  const loaded = await loadDefinition({ ...commitSource(root, commit), defaultBranch: undefined });
  if (loaded.ok) return { protocol: 1, commit, definition: loaded.definition };
  return { protocol: 1, commit, problems: errorsOf(loaded.problems) };
}

/**
 * The definition of the copy at `runtime`, as its own `definition-info` prints it. `shown` names the commit in the
 * message of a definition that it rejects. `rejection` is why this release rejects it, which is told if the copy cannot
 * say.
 */
export function ownDefinition(
  runtime: string, commit: string, logPath: string, env: NodeJS.ProcessEnv,
  { shown = commit.slice(0, 7), rejection }: { shown?: string; rejection?: string } = {},
): FactoryDefinition {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [mainOf(runtime), "definition-info"], {
    cwd: runtime,
    env,
    encoding: "utf8",
    timeout: INFO_LIMIT_MS,
    killSignal: "SIGKILL",
    maxBuffer: DEFINITION_BYTES,
  });
  writeFileSync(logPath, `${stdout}${stderr}${error?.message ?? ""}`, { mode: 0o600 });
  let info: { protocol?: unknown; commit?: unknown; definition?: unknown; problems?: unknown } | undefined;
  try {
    info = status === 0 ? JSON.parse(stdout) : undefined;
  } catch {
    info = undefined;
  }
  if (info?.protocol === 1 && info.commit === commit) {
    if (Array.isArray(info.problems)) {
      throw new DefinitionRejected(`invalid factory definition at ${shown}: ${info.problems.join("\n")}`);
    }
    if (typeof info.definition === "object" && info.definition) return info.definition as FactoryDefinition;
  }
  const why = rejection === undefined ? "" : `; this release rejects the commit too: ${rejection}`;
  throw new Error(`the \`definition-info\` of commit ${commit} is not of protocol 1, log ${logPath}${why}`);
}

/** Clones, installs and checks `commit`. On failure or a signal the clone goes and the logs stay. */
export async function prepareRelease(top: string, source: string, commit: string): Promise<Omit<RuntimeRelease, "takenAt">> {
  const id = `${commit}-${randomBytes(4).toString("hex")}`;
  const runtime = runtimeDir(top, id);
  const logs = join(dirname(runtime), "logs");
  const scratch = mkdtempSync(join(tmpdir(), "churn-release-"));
  let prepared = false;
  const clean = () => {
    rmSync(scratch, { recursive: true, force: true });
    if (!prepared) rmSync(runtime, { recursive: true, force: true });
  };
  // A signal during a check ends the process without the `finally` below.
  process.on("exit", clean);
  try {
    mkdirSync(logs, { recursive: true, mode: 0o700 });
    const env = candidateEnvironment(scratch);

    copyAt(source, commit, runtime);

    const install = { name: "npm ci", run: "npm ci", timeoutMinutes: INSTALL_MINUTES, required: true };
    await prove(install, runtime, join(logs, "npm-ci.install.log"), env, { whole: true });
    const schema = releaseInfo(runtime, commit, join(logs, "release-info.install.log"), env);

    // Not `definitionAt`, which runs `wt`, and that may write to Git's configuration.
    const loaded = await loadDefinition({ ...commitSource(runtime, commit), defaultBranch: undefined });
    let validate: Check["definition"] = () => validateSource(commitSource(runtime, commit));
    let definition: FactoryDefinition;
    if (loaded.ok) definition = loaded.definition;
    else {
      // The candidate may know what this release does not. Then its own loader reads it (ADR 0106).
      const rejection = errorsOf(loaded.problems).join("\n");
      const log = join(logs, "definition-info.install.log");
      definition = ownDefinition(runtime, commit, log, env, { shown: commit, rejection });
      const read = `the loader of commit ${commit.slice(0, 7)} itself read the definition (ADR 0106): ${rejection}`;
      validate = async () => ({ ok: true, lines: [read] });
    }
    const checks = Object.entries(declaredChecks(definition));
    if (!checks.length) throw new Error(`commit ${commit} declares no check, so nothing would prove it`);
    // Of the source, which names the project, and not of the copy.
    const turn = await takeCheckTurn(top, source, { suite: "update", commit });
    try {
      for (const [name, spec] of checks) {
        const options = { set: SCRATCH_VARIABLES, onStart: turn.onStart };
        await prove({ name, ...spec, definition: validate }, runtime, join(logs, logName(name)), env, options);
      }
    } finally {
      await turn.release();
    }

    if (git(runtime, "rev-parse", "HEAD") !== commit || git(runtime, "status", "--porcelain")) {
      throw new Error(`the checks changed the copy of ${commit}, so they did not prove that commit; logs in ${logs}`);
    }
    prepared = true;
    return { id, commit, schema };
  } finally {
    process.off("exit", clean);
    clean();
  }
}
