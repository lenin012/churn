// `churn home approve`: the owner's approval of another commit of a project home, after its checks have passed.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { CheckSpec, FactoryDefinition, UserConfig } from "@churn/contracts";
import { approveHomeCommit, checkAccount, homeSource, loadDefinition, loadUserConfig } from "@churn/definition";
import { statePaths, type StatePaths } from "@churn/journal";
import { changedChecks, type Check, firstFile, logName, runCheck } from "./checks.ts";
import { lock } from "./db.ts";
import { questions } from "./onboard.ts";
import { canonical, homeOf } from "./project-home.ts";
import { mainCheckout } from "./start.ts";
import { pathsForNew } from "./state.ts";
import { waitForRepoLock } from "./test-line.ts";

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const resolveCommit = (dir: string, rev: string) => git(dir, "rev-parse", "--verify", "--end-of-options", `${rev}^{commit}`);

const short = (commit: string) => commit.slice(0, 7);

async function load(repo: string, home: string, commit: string): Promise<FactoryDefinition> {
  const loaded = await loadDefinition(homeSource(repo, home, commit));
  if (!loaded.ok) {
    const errors = loaded.problems.filter((p) => p.level === "error").map((p) => `.factory/${p.file}${p.path}: ${p.message}`);
    throw new Error(`invalid factory definition at ${short(commit)}: ${errors.join("\n")}`);
  }
  return loaded.definition;
}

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
