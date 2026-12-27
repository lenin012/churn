// Where the factory of a code checkout is read from: its project home at one commit, or else the checkout itself.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { ProjectHome, UserConfig } from "@churn/contracts";
import { directorySource, homeSource, type Source } from "@churn/definition";
import { statePaths } from "@churn/journal";

/** Why a registered project home cannot be used. Nothing takes its place. */
export class HomeError extends Error {
  readonly reason: string;
  readonly remedy: string;
  constructor(reason: string, remedy: string) {
    super(`${reason}. ${remedy}`);
    this.reason = reason;
    this.remedy = remedy;
  }
}

/** The real path, also of a path that does not exist yet. */
export const canonical = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(resolve(path));
    return parent === resolve(path) ? parent : join(canonical(parent), basename(path));
  }
};

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

const gitDir = (dir: string) => canonical(git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"));

const within = (path: string, directory: string) => path === directory || path.startsWith(join(directory, sep));

export const hasCommit = (home: string, commit: string) => {
  try {
    git(home, "cat-file", "-e", `${commit}^{commit}`);
    return true;
  } catch {
    return false;
  }
};

export const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * What the owner does after a move. `repo` is the code checkout as it is now, and `option` says what moved; a path that
 * is not known is a `<placeholder>`.
 */
export const relinkHint = (repo: string, option: string) =>
  `If it moved, run \`churn home relink ${repo} ${option}\`, then \`cd ${repo} && claude\` to accept Claude Code's ` +
  `trust dialog, and \`git -C ${repo} worktree repair\``;

/** A home at `at` lies apart from the code checkout at `target` and from the state. Both paths are canonical. */
export function assertApart(at: string, target: string, remedy: string): void {
  for (const [name, other] of [["code checkout", target], ["state directory", canonical(statePaths(process.env).top)]] as const) {
    if (within(at, other) || within(other, at)) {
      throw new HomeError(`The project home ${at} and the ${name} ${other} lie inside one another`, remedy);
    }
  }
}

/** Whether a Git repository holds the path `at` from above. */
export function insideRepository(at: string): boolean {
  let existing = dirname(at);
  while (!existsSync(existing)) existing = dirname(existing);
  return spawnSync("git", ["-C", existing, "rev-parse", "--git-dir"]).status === 0;
}

/** The home that the owner registered for the code checkout at `repo`, if any, checked for use. */
export function homeOf(config: UserConfig, repo: string): ProjectHome | undefined {
  const target = canonical(repo);
  const entries = config.factories.filter(({ path }) => canonical(path) === target);
  const home = entries.find((entry) => entry.home)?.home;
  if (!home) return undefined;

  const oneEntry = "Keep one entry for each code checkout and each home under factories: in config.yaml";
  if (entries.length > 1) throw new HomeError(`Two entries of factories: name the checkout ${target}`, oneEntry);
  if (!existsSync(target)) {
    const hint = relinkHint("<new path>", `--from ${quoted(target)}`);
    throw new HomeError(`The registered checkout ${target} is gone`, hint);
  }

  const at = canonical(home.path);
  const register = "Set home.path to the top of a separate checkout of the factory";
  let top: string | undefined;
  try {
    // Fails in a bare repository and in a Git directory.
    top = existsSync(at) ? canonical(git(at, "rev-parse", "--show-toplevel")) : undefined;
  } catch {
    top = undefined;
  }
  if (top !== at) {
    const hint = relinkHint(quoted(target), "--home <new path of the home>");
    throw new HomeError(`The project home ${home.path} is not the top of a Git checkout`, `${register}. ${hint}`);
  }
  if (gitDir(at) === gitDir(target)) {
    throw new HomeError(`The project home ${at} shares a Git directory with the code checkout ${target}`, register);
  }
  assertApart(at, target, register);
  if (config.factories.filter((entry) => entry.home && canonical(entry.home.path) === at).length > 1) {
    throw new HomeError(`Two entries of factories: name the home ${at}`, oneEntry);
  }
  if (!hasCommit(at, home.commit)) {
    throw new HomeError(`The project home ${at} has no commit ${home.commit}`, "Fetch it there, or set home.commit to one it has");
  }
  return { path: at, commit: home.commit };
}

/** A line for each registered home whose checkout still has a `.factory/` on its default branch. It is never read. */
export async function homeWarnings(config: UserConfig): Promise<string[]> {
  const lines = await Promise.all(
    config.factories.map(async ({ path, home }) => {
      if (!home) return undefined;
      try {
        const branch = (await directorySource(path).defaultBranch!()) ?? "main";
        if (!git(path, "ls-tree", "--name-only", `refs/heads/${branch}`, "--", ".factory")) return undefined;
        return `${path}: the .factory/ on ${branch} is ignored; the factory is read from the project home ${home.path}`;
      } catch {
        // A checkout that cannot be read is a problem of the home, or of no factory at all.
        return undefined;
      }
    }),
  );
  return lines.filter((line) => line !== undefined);
}

/** A line for each home that cannot be used, worded as the refusal of its checkout is. */
export function homeProblems(config: UserConfig): string[] {
  const lines = config.factories.flatMap(({ path, home }) => {
    if (!home) return [];
    try {
      homeOf(config, path);
      return [];
    } catch (error) {
      if (error instanceof HomeError) return [`${canonical(path)}: ${error.reason}. ${error.remedy}`];
      return [`${canonical(path)}: the project home ${home.path} cannot be checked`];
    }
  });
  return [...new Set(lines)];
}

/**
 * What the factory of `repo` is read from. Without `pin`, the approved commit of its home, or the checkout itself when
 * it has none. A commit is read from the home. `null` is work from before the home, which a registered home refuses.
 */
export function sourceFor(config: UserConfig, repo: string, pin?: string | null): { source: Source; homeCommit: string | null } {
  const home = homeOf(config, repo);
  if (!home) {
    if (typeof pin === "string") {
      throw new HomeError(
        `This work is pinned to the commit ${pin} of a project home, and ${repo} has no registered home`,
        "Register the home again under factories: in config.yaml",
      );
    }
    return { source: directorySource(repo), homeCommit: null };
  }
  if (pin === null) {
    throw new HomeError(
      `This work started before ${repo} had a project home`,
      "Remove the home from config.yaml to finish or cancel that work, then register the home again",
    );
  }
  const commit = pin ?? home.commit;
  if (pin !== undefined && !hasCommit(home.path, pin)) {
    throw new HomeError(`The project home ${home.path} has no commit ${pin}, which this work is pinned to`, "Fetch it there");
  }
  return { source: homeSource(repo, home.path, commit), homeCommit: commit };
}
