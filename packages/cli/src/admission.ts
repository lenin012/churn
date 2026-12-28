import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { FactoryDefinition, Side, UserConfig } from "@churn/contracts";
import {
  type AccountProblem, checkAccount, commitSource, directorySource, factoryAccount, factoryId, loadUserConfig,
} from "@churn/definition";
import type { StatePaths } from "@churn/journal";
import { type Db, type KeyedCommand, openDbToResolve, savedResult } from "./db.ts";
import { canonical, HomeError, quoted, relinkHint, sourceFor } from "./project-home.ts";

/** Why an installation with a side does not admit a repository (ADR 0068). */
export interface Refusal {
  kind: AccountProblem["kind"] | "config" | "unregistered" | "no_account" | "home";
  repo: string;
  reason: string;
  remedy: string;
}

export class AdmissionError extends Error {
  readonly refusal: Refusal;
  constructor(refusal: Refusal) {
    super(`${refusal.reason}. ${refusal.remedy}`);
    this.refusal = refusal;
  }
}

export const configDir = () => resolve(process.env.CHURN_CONFIG_DIR || join(homedir(), ".config/churn"));

// The cause is never quoted: it may hold a line of the file, and so a secret.
const unreadableConfig = (repo: string): Refusal => ({
  kind: "config",
  repo,
  reason: `${join(configDir(), "config.yaml")} does not load`,
  remedy: "`churn factories --json` shows why",
});

/** The user config of an installation with a side, and nothing without one. A file that does not load is refused. */
export async function sidedConfig(): Promise<UserConfig | undefined> {
  const config = await loadUserConfig(configDir()).catch(() => {
    throw new AdmissionError(unreadableConfig(""));
  });
  return config.side === undefined ? undefined : config;
}

/** The registered checkouts with a home that are gone. */
const goneCheckouts = (config: UserConfig) => config.factories.filter(({ path, home }) => home && !existsSync(path));

/** The one of them whose factory `repo` holds a copy of: it has likely moved here. */
async function lostRegistration(config: UserConfig, repo: string): Promise<string | undefined> {
  const gone = goneCheckouts(config);
  if (!gone.length) return undefined;
  const id = await factoryId(repo).catch(() => undefined);
  if (id === undefined) return undefined;
  for (const { path, home } of gone) {
    if ((await factoryId(commitSource(home!.path, home!.commit)).catch(() => undefined)) === id) return path;
  }
  return undefined;
}

/**
 * `repo` is the main checkout, and `pin` is that of `sourceFor`. Never throws; without a side everything is admitted.
 */
export async function admission(repo: string, config?: UserConfig, pin?: string | null): Promise<Refusal | undefined> {
  const target = canonical(repo);
  const refusal = (kind: Refusal["kind"], reason: string, remedy: string): Refusal => ({ kind, repo: target, reason, remedy });
  const file = join(configDir(), "config.yaml");
  try {
    config ??= await loadUserConfig(configDir());
    const registered = config.factories.some(({ path }) => canonical(path) === target);
    // Also without a side: the checkout's own `.factory/` must not quietly take the place of its home.
    const lost = registered ? undefined : await lostRegistration(config, target);
    if (lost) {
      const reason = `${target} is not registered, and ${lost}, the registered checkout of its factory, is gone`;
      return refusal("home", reason, relinkHint(quoted(target), `--from ${quoted(lost)}`));
    }
    if (config.side === undefined) return undefined;
    if (registered && !existsSync(target)) {
      return refusal("home", `The registered checkout ${target} is gone`, relinkHint("<new path>", `--from ${quoted(target)}`));
    }
    if (!registered) {
      const own = existsSync(join(target, ".factory/factory.yaml"));
      // One with no factory of its own may be any repository, so the relink is only a possibility.
      const gone = own ? [] : goneCheckouts(config).map(({ path }) => path);
      const moved = gone.length
        ? `. Or it may be a registered checkout that is gone, ${gone.join(" or ")}. ` +
          relinkHint(quoted(target), "--from <old checkout>")
        : "";
      return refusal(
        "unregistered",
        `${target} is not registered on this ${config.side} installation`,
        own ? `Add "- path: ${target}" under factories: in ${file}` : `Run \`churn onboard\` for ${target}${moved}`,
      );
    }
    const { source } = sourceFor(config, target, pin);
    const account = await factoryAccount(source).catch(() => undefined);
    if (account === undefined) {
      return refusal("no_account", `${target} names no account that can be read`, "Set x-churn.account in .factory/factory.yaml");
    }
    const problem = checkAccount(config, account, target);
    return problem && refusal(problem.kind, problem.reason, problem.remedy);
  } catch (error) {
    if (error instanceof HomeError) return refusal("home", error.reason, error.remedy);
    return unreadableConfig(target);
  }
}

/** The refusals of the registered checkouts and of `recorded`, once for each real path. None without a side. */
export async function refusedRepos(config: UserConfig, recorded: string[]): Promise<Refusal[]> {
  if (config.side === undefined) return [];
  const repos = new Set([...config.factories.map(({ path }) => path), ...recorded].map(canonical));
  const refusals = await Promise.all([...repos].map((repo) => admission(repo, config)));
  return refusals.filter((refusal) => refusal !== undefined);
}

/**
 * A line for each registered home whose checkout still has a `.factory/` on its default branch. It is never read. A
 * refused checkout has none, because finding its branch runs `wt`, which may write to its git config.
 */
export async function homeWarnings(config: UserConfig): Promise<string[]> {
  const lines = await Promise.all(
    config.factories.map(async ({ path, home }) => {
      if (!home || (await admission(path, config))) return undefined;
      try {
        const branch = (await directorySource(path).defaultBranch!()) ?? "main";
        if (!(await commitSource(path, `refs/heads/${branch}`).list(".factory")).length) return undefined;
        return `${path}: the .factory/ on ${branch} is ignored; the factory is read from the project home ${home.path}`;
      } catch {
        // A checkout that cannot be read is a problem of the home, or of no factory at all.
        return undefined;
      }
    }),
  );
  return lines.filter((line) => line !== undefined);
}

export const refusalLine = ({ repo, reason, remedy }: Refusal) => `${repo}: ${reason}. ${remedy}`;

export const noSideWarning = (configPath: string) =>
  `No side is declared in ${configPath}, so every repository outside the trees is admitted: ` +
  "set `side: work` or `side: personal` (docs/ONBOARDING.md)";

/** What a grant is bound to (ADR 0078). */
export interface Authority {
  repo: string;
  side: Side;
  account: string;
  /** A hash of the account's route settings. */
  route: string;
}

/** Of a JSON value, whatever the order of its keys. */
export const digest = (value: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(value, (_, found) =>
      found && typeof found === "object" && !Array.isArray(found)
        ? Object.fromEntries(Object.entries(found).sort(([a], [b]) => (a < b ? -1 : 1)))
        : found))
    .digest("hex");

export function authorityFrom(repo: string, config: UserConfig, definition: Pick<FactoryDefinition, "account">): Authority {
  const target = canonical(repo);
  if (config.side === undefined) throw new Error(`no side is declared, so nothing of ${target} can be delegated`);
  const account = definition.account;
  if (!Object.hasOwn(config.accounts, account)) throw new Error(`account "${account}" is not in the user config`);
  // Secrets appear only as the names that the account gives them; their sources and values are never read.
  const { env, secretEnv, piSignInDir, piModels, dropEnv } = config.accounts[account]!;
  return { repo: target, side: config.side, account, route: digest({ env, secretEnv, piSignInDir, piModels, dropEnv }) };
}

/** The authority of an admitted repository, by the config as it is now. */
export async function authorityOf(repo: string): Promise<Authority> {
  const config = await sidedConfig();
  if (!config) throw new Error(`no side is declared, so nothing of ${canonical(repo)} can be delegated`);
  await assertAdmitted(repo, config);
  const account = await factoryAccount(sourceFor(config, canonical(repo)).source);
  return authorityFrom(repo, config, { account: account! });
}

/**
 * With a side, what a running attempt may still do: its repository is admitted, and its account may run in its
 * worktree, by the config as it is now.
 */
export async function assertAttemptAdmitted(
  { repo, worktree, account, homeCommit }: { repo: string; worktree: string; account: string; homeCommit?: string | null },
): Promise<void> {
  const config = await sidedConfig();
  if (!config) return;
  // A record without the field is from before the home.
  await assertAdmitted(repo, config, homeCommit ?? null);
  const problem = checkAccount(config, account, worktree);
  if (problem) throw new AdmissionError({ kind: problem.kind, repo, reason: problem.reason, remedy: problem.remedy });
}

/** The repository of a work order or request, or with a saved result of `keyed`, of that one instead. */
function recordedRepo(
  db: Db,
  record: { order: string } | { request: string },
  keyed?: { command: KeyedCommand; key?: string },
): Recorded | undefined {
  let result: { order?: string; request?: string } | undefined;
  try {
    if (keyed?.key !== undefined) result = savedResult(db, keyed.command, keyed.key) as typeof result;
  } catch (error) {
    // A database from before keys holds none.
    if (!/no such table/.test((error as Error).message)) throw error;
  }
  const target = result ?? record;
  const ofOrder = "order" in target && target.order !== undefined;
  // `*`, because a database from before the pin lacks the column, and its orders have none.
  const row = ofOrder
    ? db.prepare("SELECT * FROM orders WHERE order_id = ?").get(target.order!)
    : db.prepare("SELECT repo FROM requests WHERE request_id = ?").get((target as { request: string }).request);
  return row && {
    repo: row.repo as string,
    saved: result !== undefined,
    pin: ofOrder ? ((row.home_commit ?? null) as string | null) : undefined,
  };
}

interface Recorded {
  repo: string;
  saved: boolean;
  /** Of a work order; a request has none. */
  pin?: string | null;
}

/**
 * Throws when the repository of an order or request is not admitted, before anything of it is written. Gives nothing
 * without a side, or for one that the database does not hold, whose own error follows.
 */
export async function assertRecordAdmitted(
  paths: StatePaths,
  record: { order: string } | { request: string },
  keyed?: { command: KeyedCommand; key?: string },
): Promise<Recorded | undefined> {
  const config = await sidedConfig();
  if (!config || !existsSync(paths.db)) return undefined;
  const db = openDbToResolve(paths.db);
  let found: ReturnType<typeof recordedRepo>;
  try {
    found = recordedRepo(db, record, keyed);
  } finally {
    db.close();
  }
  if (found) await assertAdmitted(found.repo, config, found.pin);
  return found;
}

export async function assertAdmitted(repo: string, config?: UserConfig, pin?: string | null): Promise<void> {
  const refusal = await admission(repo, config, pin);
  if (refusal) throw new AdmissionError(refusal);
}
