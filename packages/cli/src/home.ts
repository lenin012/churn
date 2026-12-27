// `churn home approve`: the owner's approval of another commit of a project home, after its checks have passed.
// `churn home migrate`: moves the factory of a code checkout into a project home of its own.
// `churn home relink`: tells the registry where a moved checkout or home is now.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { CheckSpec, FactoryDefinition, UserConfig } from "@churn/contracts";
import {
  approveHomeCommit, checkAccount, commitSource, directorySource, factoryAccount, factoryId, factoryIdProblem,
  homeSource, loadDefinition, loadUserConfig, registerHome, relinkFactory, type Source,
} from "@churn/definition";
import { statePaths, type StatePaths } from "@churn/journal";
import { changedChecks, type Check, firstFile, logName, runCheck } from "./checks.ts";
import { lock, openDb, quietRefusal, recordsOf, runningRefusal, unfinishedOrders } from "./db.ts";
import { questions } from "./onboard.ts";
import { assertApart, canonical, hasCommit, homeOf, quoted, sourceFor } from "./project-home.ts";
import { mainCheckout } from "./start.ts";
import { dbDirs, heldLock, pathsForNew } from "./state.ts";
import { waitForRepoLock } from "./test-line.ts";

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const resolveCommit = (dir: string, rev: string) => git(dir, "rev-parse", "--verify", "--end-of-options", `${rev}^{commit}`);

const short = (commit: string) => commit.slice(0, 7);

async function loadAt(source: Source, commit: string): Promise<{ definition: FactoryDefinition; hash: string }> {
  const loaded = await loadDefinition(source);
  if (!loaded.ok) {
    const errors = loaded.problems.filter((p) => p.level === "error").map((p) => `.factory/${p.file}${p.path}: ${p.message}`);
    throw new Error(`invalid factory definition at ${short(commit)}: ${errors.join("\n")}`);
  }
  return loaded;
}

const load = async (repo: string, home: string, commit: string) =>
  (await loadAt(homeSource(repo, home, commit), commit)).definition;

function assertAccount(config: UserConfig, account: string, dir: string) {
  const problem = checkAccount(config, account, dir);
  if (problem) throw new Error(problem.message);
}

/**
 * Runs every check of `after` on `head`, then those that it removes as `before` declares them, then one file for each
 * new or changed `runFiles`. It runs them in a detached worktree of its own, and returns the logs of those that failed.
 */
async function prove(
  { config, repo, paths, head, account }: {
    config: UserConfig;
    repo: string;
    paths: StatePaths;
    head: string;
    account: string;
  },
  before: Record<string, CheckSpec>,
  after: Record<string, CheckSpec>,
): Promise<string[]> {
  const worktree = mkdtempSync(join(dirname(repo), `${basename(repo)}.approve-`));
  const remove = () => {
    spawnSync("git", ["-C", repo, "worktree", "remove", "--force", worktree]);
    rmSync(worktree, { recursive: true, force: true });
  };
  // A signal during a check ends the process without the `finally` below.
  process.on("exit", remove);
  try {
    assertAccount(config, account, worktree);
    git(repo, "worktree", "add", "--detach", worktree, head);
    const removed = Object.keys(before).filter((name) => !Object.hasOwn(after, name));
    const checks: Check[] = [
      ...Object.entries(after).map(([name, spec]) => ({ name, ...spec })),
      ...removed.map((name) => ({ name, ...before[name]! })),
    ];
    // Before any command runs.
    const picked = checks
      .filter(({ name, runFiles }) =>
        Object.hasOwn(after, name) && runFiles && !isDeepStrictEqual(before[name]?.runFiles, runFiles))
      .map((check) => {
        const file = firstFile(check, worktree, head);
        if (file === undefined) {
          throw new Error(`${check.name} has no file to run at ${short(head)} that matches \
${JSON.stringify(check.runFiles!.files)}: add a matching tracked file or correct runFiles.files. Nothing was changed`);
        }
        return { check, file };
      });

    const failed = new Map<string, string>();
    const run = async (check: Check, file?: string) => {
      const files = file === undefined ? undefined : [file];
      const logPath = join(paths.root, "approve", short(head), logName(check.name, files));
      console.log(`running ${check.name}${files ? ` with ${JSON.stringify(file)}` : ""}`);
      const header = files && `files ${JSON.stringify(files)}\n`;
      const { passed } = await runCheck(check, worktree, logPath, process.env, { files, header });
      if (!passed) failed.set(check.name, logPath);
    };
    for (const check of checks) await run(check);
    for (const { check, file } of picked) {
      if (!failed.has(check.name)) await run(check, file);
    }
    return [...failed].map(([name, logPath]) => `${name}, log ${logPath}`);
  } finally {
    process.off("exit", remove);
    remove();
  }
}

/** Refuses unless the repository has no work going on, in the shared records and in the factory's. */
function assertQuiet(repo: string, id: string) {
  for (const paths of [statePaths(process.env), statePaths(process.env, id)]) {
    // `openDb` would create a missing one.
    if (!existsSync(paths.db)) continue;
    const db = openDb(paths.db);
    try {
      const reason = quietRefusal(db, repo) ?? heldLock(db, repo, paths);
      if (reason) throw new Error(`cannot migrate ${repo}: ${reason}. Nothing was changed`);
    } finally {
      db.close();
    }
  }
}

/** The config's path of the checkout, after checking that it can take a home and that no other factory has its id. */
async function entryFor(config: UserConfig, repo: string, id: string): Promise<string> {
  const entries = config.factories.filter((entry) => canonical(entry.path) === canonical(repo));
  if (entries.some((entry) => entry.home)) throw new Error(`${repo} has a project home already. Nothing was changed`);
  if (entries.length > 1) {
    throw new Error(`Two entries of factories: name the checkout ${repo}. Keep one in config.yaml. Nothing was changed`);
  }
  const path = entries[0]?.path ?? repo;
  const duplicate = await factoryIdProblem(config, path, id);
  if (duplicate) throw new Error(`${duplicate.message}. Nothing was changed`);
  return path;
}

/** Refuses a path for a new home that is taken, lies within the wrong thing, or is inside another Git work tree. */
function assertFree(config: UserConfig, at: string, repo: string) {
  const remedy = "Give another with --home <path>";
  assertApart(at, canonical(repo), remedy);
  const stats = statSync(at, { throwIfNoEntry: false });
  if (stats && (!stats.isDirectory() || readdirSync(at).length)) {
    throw new Error(`${at} exists and is not an empty directory. ${remedy}`);
  }
  if (config.factories.some((entry) => entry.home && canonical(entry.home.path) === at)) {
    throw new Error(`${at} is the home of another checkout. ${remedy}`);
  }
  let existing = at;
  while (!existsSync(existing)) existing = dirname(existing);
  if (spawnSync("git", ["-C", existing, "rev-parse", "--git-dir"]).status === 0) {
    throw new Error(`${at} is inside another Git repository. ${remedy}`);
  }
}

/** The files of `commit` under these paths, as they are in it. Links are left out, as a factory's source has none. */
function filesAt(repo: string, commit: string, paths: string[]) {
  const listed = git(repo, "--literal-pathspecs", "ls-tree", "-r", "-z", "--full-tree", commit, "--", ...paths);
  return listed.split("\0").flatMap((line) => {
    const [, mode, object, path] = /^(100\d+) blob (\w+)\t([\s\S]+)$/.exec(line) ?? [];
    return path === undefined ? [] : [{ mode: mode!, object: object!, path }];
  });
}

/** Creates the home's repository with one commit of these files, and returns that commit. */
function createHome(repo: string, at: string, files: ReturnType<typeof filesAt>, from: string): string {
  mkdirSync(at, { recursive: true });
  git(at, "init", "-q", "-b", "main");
  for (const { mode, object, path } of files) {
    const blob = execFileSync("git", ["-C", repo, "cat-file", "blob", object], { maxBuffer: Infinity });
    mkdirSync(dirname(join(at, path)), { recursive: true });
    writeFileSync(join(at, path), blob, { mode: mode === "100755" ? 0o755 : 0o644 });
  }
  // Nothing of the owner's Git setup leaves a file out, rewrites one, or runs.
  git(at, "-c", "core.autocrlf=false", "add", "-f", "-A");
  git(at, "-c", "user.name=churn", "-c", "user.email=churn@localhost", "-c", "commit.gpgsign=false",
    "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", `The factory of ${basename(repo)} at ${short(from)}`);
  return git(at, "rev-parse", "HEAD");
}

export async function migrate({ repo: dir, home: given, yes }: { repo: string; home?: string; yes?: boolean }) {
  const repo = mainCheckout(dir);
  const configDir = process.env.CHURN_CONFIG_DIR!;
  const config = await loadUserConfig(configDir);

  // What is committed, so that no edit in the checkout enters the home.
  const branch = (await directorySource(repo).defaultBranch!()) ?? "main";
  const head = resolveCommit(repo, `refs/heads/${branch}`);
  const { definition, hash } = await loadAt(commitSource(repo, head), head);
  if (definition.merge.target !== branch) {
    throw new Error(`the merge target ${definition.merge.target} is not the default branch ${branch}. Nothing was changed`);
  }
  assertQuiet(repo, definition.id);
  assertAccount(config, definition.account, repo);
  await entryFor(config, repo, definition.id);
  const at = canonical(resolve(given ?? join(configDir, "homes", definition.id)));
  assertFree(config, at, repo);

  const roles = Object.values(definition.roles);
  const named = roles.flatMap((role) => [...role.guidance, ...role.hooks].map(({ path }) => path));
  const files = filesAt(repo, head, [...new Set([".factory", ...named])]);
  console.log(`A new project home at ${at}, with ${files.length} files of ${branch} at ${head}:
${files.map(({ path }) => `  ${path}`).join("\n")}`);
  if (!yes) {
    const input = questions();
    const answer = await input.ask("Proceed? [y/N] ").finally(input.close);
    if (!["y", "yes"].includes(answer?.toLowerCase() ?? "")) return console.log("Nothing was changed");
    assertFree(config, at, repo);
  }

  try {
    const commit = createHome(repo, at, files, head);
    if ((await loadAt(homeSource(repo, at, commit), commit)).hash !== hash) {
      throw new Error("the factory in the new home is not the one in the checkout");
    }
    const unlock = lock(join(statePaths(process.env).top, "onboard.lock"));
    try {
      // Asked again, right before the save.
      assertQuiet(repo, definition.id);
      const path = await entryFor(await loadUserConfig(configDir), repo, definition.id);
      git(at, "update-ref", `refs/churn/approved/${commit}`, commit);
      await registerHome(configDir, path, { path: at, commit });
    } finally {
      unlock();
    }
  } catch (error) {
    throw new Error(`${(error as Error).message}\nThe home was not registered. Remove ${at} before trying again`);
  }
  console.log(`The factory of ${repo} is now read from ${at}.
Its old .factory/ stays in the checkout and is ignored from now on. Removing it is up to you.`);
}

/**
 * Refuses a relink that the records of the checkout at `old` do not allow, and returns the pins of its unfinished
 * orders. A moved checkout may have none; a moved home may, with nothing running.
 */
function relinkPins(old: string, id: string, moved: "checkout" | "home"): string[] {
  const pins = new Set<string>();
  for (const paths of dbDirs()) {
    const db = openDb(paths.db);
    try {
      const other = recordsOf(db, old).orders.find((order) => order.factory !== id);
      if (other) throw new Error(`work order ${other.orderId} of ${old} is not of the factory ${id}. Nothing was changed`);
      const unfinished = unfinishedOrders(db, old);
      if (moved === "checkout" && unfinished.length) {
        throw new Error(`work order ${unfinished[0]!.orderId} is unfinished. Move the checkout back to ${old}, run \
\`git -C ${quoted(old)} worktree repair\`, finish or cancel the work, and then relink. Nothing was changed`);
      }
      const reason = runningRefusal(db, old) ?? heldLock(db, old, paths);
      if (reason) throw new Error(`cannot relink ${old}: ${reason}. Nothing was changed`);
      for (const { pin } of unfinished) if (pin !== null) pins.add(pin);
    } finally {
      db.close();
    }
  }
  return [...pins];
}

export async function relink({ repo: dir, from, home: given, yes }: {
  repo: string;
  from?: string;
  home?: string;
  yes?: boolean;
}) {
  if ((from === undefined) === (given === undefined)) {
    throw new Error("give either --from <old checkout> or --home <new home>");
  }
  const repo = mainCheckout(dir);
  const configDir = process.env.CHURN_CONFIG_DIR!;
  const config = await loadUserConfig(configDir);
  const moved = from === undefined ? "home" : "checkout";
  const old = from === undefined ? repo : canonical(resolve(from));
  const entries = config.factories.filter((entry) => canonical(entry.path) === canonical(old));
  if (entries.length !== 1) throw new Error(`there must be one entry of factories: for ${old}, found ${entries.length}`);
  const entry = entries[0]!;
  if (given !== undefined && !entry.home) throw new Error(`${old} has no project home under factories: in config.yaml`);
  if (moved === "checkout") {
    // Else this is a second clone, which needs a registration of its own.
    if (existsSync(old)) throw new Error(`${old} is still there, so ${repo} has not taken its place. Nothing was changed`);
    if (config.factories.some((other) => canonical(other.path) === canonical(repo))) {
      throw new Error(`${repo} is registered already. Nothing was changed`);
    }
  }

  const at = given === undefined ? undefined : canonical(resolve(given));
  const relinked = {
    path: moved === "checkout" ? repo : entry.path,
    ...(entry.home && { home: { path: at ?? entry.home.path, commit: entry.home.commit } }),
  };
  // The config as it will be, so that the home passes the same rules as at any use.
  const prospective = { ...config, factories: config.factories.map((other) => (other === entry ? relinked : other)) };
  const { source } = sourceFor(prospective, repo);
  const [id, account] = [await factoryId(source), await factoryAccount(source)];
  if (id === undefined || account === undefined) throw new Error(`${repo} has no factory id and account. Nothing was changed`);
  if (moved === "checkout") {
    const own = await factoryId(repo);
    if (own !== undefined && own !== id) {
      throw new Error(`${repo} holds the factory ${own}, not ${id}. Nothing was changed`);
    }
  }
  assertAccount(prospective, account, repo);

  const commits = () => {
    const pins = relinkPins(old, id, moved);
    if (at === undefined) return [];
    const missing = pins.find((pin) => !hasCommit(at, pin));
    if (missing) throw new Error(`${at} has no commit ${missing}, which unfinished work is pinned to. Nothing was changed`);
    return [entry.home!.commit, ...pins];
  };
  commits();
  console.log(moved === "home" ? `The home of ${repo} moves to ${at}` : `The checkout ${old} moves to ${repo}`);
  if (!yes) {
    const input = questions();
    const answer = await input.ask("Proceed? [y/N] ").finally(input.close);
    if (!["y", "yes"].includes(answer?.toLowerCase() ?? "")) return console.log("Nothing was changed");
  }

  const unlock = lock(join(statePaths(process.env).top, "onboard.lock"));
  try {
    // Asked again, right before the save.
    for (const commit of commits()) git(at!, "update-ref", `refs/churn/approved/${commit}`, commit);
    await relinkFactory(configDir, entry.path, moved === "home" ? { home: at } : { path: repo });
  } finally {
    unlock();
  }
  console.log(`Relinked. Accept Claude Code's trust dialog with \`cd ${quoted(repo)} && claude\`, and run \
\`git -C ${quoted(repo)} worktree repair\`.`);
}

export async function approve({ repo: dir, commit: rev, yes }: { repo?: string; commit?: string; yes?: boolean }) {
  if (yes && !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(rev ?? "")) {
    throw new Error("--yes needs --commit with the full SHA that was reviewed");
  }
  const repo = mainCheckout(dir ?? process.cwd());
  const configDir = process.env.CHURN_CONFIG_DIR!;
  const config = await loadUserConfig(configDir);
  const home = homeOf(config, repo);
  if (!home) throw new Error(`${repo} has no project home under factories: in config.yaml`);
  const entry = config.factories.find((entry) => entry.home && canonical(entry.path) === canonical(repo))!;
  const candidate = () => {
    try {
      return resolveCommit(home.path, rev ?? "HEAD");
    } catch {
      throw new Error(`the project home ${home.path} has no commit ${rev ?? "HEAD"}`);
    }
  };
  const approved = resolveCommit(home.path, home.commit);
  const target = candidate();
  if (target === approved) return console.log(`${target} is already approved`);

  spawnSync("git", ["-C", home.path, "--no-pager", "diff", "--no-ext-diff", "--no-textconv", approved, target], {
    stdio: "inherit",
  });
  const before = await load(repo, home.path, approved);
  const after = await load(repo, home.path, target);
  if (after.id !== before.id) {
    throw new Error(`${short(target)} changes the factory id from "${before.id}" to "${after.id}". Nothing was changed`);
  }
  assertAccount(config, after.account, repo);
  const changed = changedChecks(before.checks, after.checks);
  console.log(changed.length
    ? `\nchanged checks: ${changed.join(", ")}. Every check runs before the approval, with your rights`
    : "\nno check changed: no command runs");
  if (!yes) {
    const input = questions();
    const answer = await input.ask(`Approve ${target}? [y/N] `).finally(input.close);
    if (!["y", "yes"].includes(answer?.toLowerCase() ?? "")) return console.log("Nothing was changed");
  }

  // Held for every approval, so that none lands during a merge.
  const paths = pathsForNew(repo, before.id);
  const unlock = await waitForRepoLock(paths, repo);
  try {
    const branch = `refs/heads/${after.merge.target}`;
    const head = resolveCommit(repo, branch);
    if (changed.length) {
      const failed = await prove({ config, repo, paths, head, account: after.account }, before.checks, after.checks);
      if (failed.length) throw new Error(`failed: ${failed.join("; ")}. Nothing was changed`);
    }
    const moved = [
      resolveCommit(repo, branch) !== head && `the branch ${after.merge.target}`,
      candidate() !== target && `the revision ${rev ?? "HEAD"} of the home`,
      homeOf(await loadUserConfig(configDir), repo)?.commit !== home.commit && "the approved commit",
    ].filter(Boolean);
    if (moved.length) throw new Error(`${moved.join(" and ")} moved meanwhile. Nothing was changed; run it again`);

    // No branch of the home need hold it.
    git(home.path, "update-ref", `refs/churn/approved/${target}`, target);
    const unlockConfig = lock(join(statePaths(process.env).top, "onboard.lock"));
    try {
      await approveHomeCommit(configDir, entry.path, home.commit, target);
    } finally {
      unlockConfig();
    }
  } finally {
    unlock();
  }
  console.log(`approved ${target}`);
}
