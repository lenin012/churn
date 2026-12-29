// A work order that adapts a project home: its workers edit a copy of the home in their worktree, and its result is a
// patch of the home for the owner to apply. Nothing of it is committed.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ProjectHome } from "@churn/contracts";
import { homeSource, loadDefinition, loadUserConfig } from "@churn/definition";
import { wtDriver } from "@churn/wt";
import { orderGit } from "./order-git.ts";
import { homeOf, quoted } from "./project-home.ts";

/** Where the copy of the home is, in the order's worktree. */
export const HOME_COPY = ".churn-home";

// Piped, so that a failed read prints nothing.
const git = (dir: string, ...args: string[]) =>
  orderGit(["-C", dir, ...args], { maxBuffer: Infinity, stdio: ["ignore", "pipe", "pipe"] });

/** A repository of its own that borrows the home's objects, so that nothing is written to the home. */
export function scratchOf(home: string, parent: string): string {
  const scratch = mkdtempSync(join(parent, "patch-"));
  try {
    git(scratch, "init", "-q", "--bare");
    const objects = git(home, "rev-parse", "--path-format=absolute", "--git-path", "objects").toString();
    writeFileSync(join(scratch, "objects/info/alternates"), objects);
    return scratch;
  } catch (error) {
    rmSync(scratch, { recursive: true, force: true });
    throw error;
  }
}

const inScratch = (scratch: string, workTree: string, index: string, ...args: string[]) =>
  orderGit(
    ["--git-dir", scratch, "--work-tree", workTree, "-c", "core.autocrlf=false", ...args],
    { env: { ...process.env, GIT_INDEX_FILE: join(scratch, index) }, maxBuffer: Infinity, stdio: ["ignore", "pipe", "pipe"] },
  );

/** The tree that the patch file makes of `base`. Throws if it does not apply. */
export function patchedTree(scratch: string, base: string, patch: string): string {
  const run = (...args: string[]) => inScratch(scratch, scratch, "patched", ...args);
  run("read-tree", base);
  run("apply", "--cached", "--whitespace=nowarn", patch);
  return run("write-tree").toString().trim();
}

/**
 * Whether a commit of the home since `base` holds the order's patch: one names the order, or makes exactly the patch's
 * changes. Anything that cannot be read is taken as not applied.
 */
export function isApplied(home: ProjectHome, { orderId, base, patch }: { orderId: string; base: string; patch: string }): boolean {
  let scratch: string | undefined;
  try {
    const commits = git(
      home.path, "log", "-z", "--no-show-signature", "--format=%H%n%(trailers:key=Churn-Order,valueonly)",
      "HEAD", home.commit, `^${base}`, "--",
    ).toString().split("\0").filter(Boolean).map((record) => record.split("\n"));
    // Before the patch file is touched.
    if (!commits.length) return false;
    if (commits.some(([, ...orders]) => orders.includes(orderId))) return true;

    const dir = (scratch = scratchOf(home.path, tmpdir()));
    const changes = (...args: string[]) =>
      inScratch(dir, dir, "compared", "diff-tree", "-r", "-z", "--no-abbrev", "--no-renames", ...args);
    const wanted = changes(base, patchedTree(dir, base, patch));
    return commits.some(([commit]) => changes("--root", "--no-commit-id", commit!).equals(wanted));
  } catch {
    return false;
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

/** What the brief of a worker that edits the copy says. A `reviewed` patch stops for a review and the owner. */
export const homeSection = (reviewed: boolean) => `

## Where to edit

\`${HOME_COPY}/\` is a copy of the factory's project home. It holds the edits of earlier steps. Change files
there and nowhere else. ${
  reviewed
    ? `Only \`${HOME_COPY}/.factory/\` may change. Run no git command: after the last step, the factory makes a patch of
the copy. A reviewer reads the patch, and the owner then approves it.`
    : "Run no git command: after the last step, the factory makes a patch of the copy for the owner."
}
Nothing of this work order is committed or lands.`;

/** The home that the owner registered for `repo`. */
export async function registeredHome(repo: string): Promise<ProjectHome> {
  const home = homeOf(await loadUserConfig(process.env.CHURN_CONFIG_DIR!), repo);
  if (!home) throw new Error(`${repo} has no project home under factories: in config.yaml`);
  return home;
}

/** Runs `use` with a scratch repository of the home in `parent`, which is removed afterwards. */
function withScratch<T>(home: string, parent: string, use: (scratch: string) => T): T {
  const scratch = scratchOf(home, parent);
  try {
    return use(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Puts the copy of the home in `worktree` over `commit` into an index of the scratch repository. */
function indexCopy(scratch: string, worktree: string, commit: string) {
  const run = (...args: string[]) => inScratch(scratch, join(worktree, HOME_COPY), "made", ...args);
  run("read-tree", commit);
  run("add", "-A", "-f");
  return run;
}

/** The home that a review reads: the pinned `commit`, and the `tree` that the proposed patch gave. */
export interface Proposal {
  home: string;
  commit: string;
  tree: string;
  worktree: string;
  /** The commit of the worktree. */
  base: string;
}

/** Why the worktree no longer holds the proposed patch and nothing else, or nothing if it does. */
export function copyProblem({ home, commit, tree, worktree, base }: Proposal, parent: string): string | undefined {
  try {
    assertOnlyCopy(worktree, base);
    return withScratch(home, parent, (scratch) =>
      indexCopy(scratch, worktree, commit)("write-tree").toString().trim() === tree
        ? undefined
        : `${HOME_COPY}/ no longer holds the proposed patch of the home`);
  } catch (error) {
    return (error as Error).message;
  }
}

/** Refuses a review unless the worktree and the file `patch` both give the proposed tree. */
export function assertProposal(proposal: Proposal & { patch: string }, parent: string): void {
  const problem = copyProblem(proposal, parent);
  if (problem) throw new Error(problem);
  const { home, commit, tree, patch } = proposal;
  if (withScratch(home, parent, (scratch) => patchedTree(scratch, commit, patch)) !== tree) {
    throw new Error(`the patch ${patch} is not the one that was proposed`);
  }
}

/**
 * What changed between the home of an earlier patch, which gave `read`, and that of `tree`. Nothing if the earlier
 * patch cannot be read as it was.
 */
export function patchFixDiff(
  { home, commit, tree, earlier, read, patch }: {
    home: string;
    commit: string;
    tree: string;
    earlier: string;
    read: string;
    patch: string;
  },
  parent: string,
): string | undefined {
  return withScratch(home, parent, (scratch) => {
    try {
      if (patchedTree(scratch, commit, earlier) !== read) return undefined;
    } catch {
      return undefined;
    }
    // Writes the objects of the new tree.
    patchedTree(scratch, commit, patch);
    return inScratch(scratch, scratch, "compared", "diff-tree", "-r", "-p", "--no-ext-diff", "--no-textconv", read, tree)
      .toString();
  });
}

/** Puts the tree of the home's `commit` into the worktree, unless an earlier attempt has. */
export function exportHome(home: string, commit: string, worktree: string): void {
  if (git(worktree, "ls-files", "--", HOME_COPY).length) {
    throw new Error(`the code tracks ${HOME_COPY}, where the copy of the project home goes`);
  }
  const copy = join(worktree, HOME_COPY);
  if (existsSync(copy)) return;
  // Renamed into place, so that a killed export is not taken for a whole one.
  const partial = `${copy}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial);
  for (const line of git(home, "ls-tree", "-r", "-z", "--full-tree", commit).toString().split("\0").filter(Boolean)) {
    const [, mode, object, path] = /^(\d+) \w+ (\w+)\t([\s\S]+)$/.exec(line)!;
    if (!mode!.startsWith("100")) throw new Error(`the project home holds ${path}, which is not a regular file`);
    mkdirSync(dirname(join(partial, path!)), { recursive: true });
    writeFileSync(join(partial, path!), git(home, "cat-file", "blob", object!), { mode: mode === "100755" ? 0o755 : 0o644 });
  }
  renameSync(partial, copy);
}

/** The paths that `git status` names in the checkout at `dir`, the untracked ones too. */
export const changedPaths = (dir: string): string[] =>
  git(dir, "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all")
    .toString()
    .split("\0")
    .filter(Boolean)
    .map((entry) => entry.slice(3));

/** Refuses work outside the copy, and a link or a repository in it. */
export function assertOnlyCopy(worktree: string, base: string) {
  if (git(worktree, "rev-parse", "HEAD").toString().trim() !== base) throw new Error("the worker made a commit");
  const outside = changedPaths(worktree).filter((path) => !path.startsWith(`${HOME_COPY}/`));
  if (outside.length) throw new Error(`only ${HOME_COPY}/ may change, and these did too: ${outside.join(", ")}`);
  const copy = join(worktree, HOME_COPY);
  if (!lstatSync(copy, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${HOME_COPY} is not a directory`);
  for (const entry of readdirSync(copy, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory() ? entry.name === ".git" : !entry.isFile() || entry.name === ".git") {
      throw new Error(`${join(entry.parentPath, entry.name)} is a link or a repository, which a patch cannot hold`);
    }
  }
}

/**
 * Writes the patch that turns the pinned home into the copy, after checking that it applies there and that the result
 * is a factory of the same id. A `reviewed` patch changes `.factory/` alone. Returns its path, the tree that it gives,
 * and the command that applies it.
 */
export async function makePatch(
  { repo, worktree, base }: { repo: string; worktree: string; base: string },
  { commit, factory, reviewed }: { commit: string; factory: string; reviewed?: boolean },
  runDir: string,
): Promise<{ path: string; tree: string; command: string }> {
  assertOnlyCopy(worktree, base);
  const home = await registeredHome(repo);

  const scratch = scratchOf(home.path, runDir);
  try {
    const run = indexCopy(scratch, worktree, commit);
    const patch = run(
      "diff", "--cached", "--binary", "--full-index", "--no-renames", "--no-ext-diff", "--no-textconv",
      "--src-prefix=a/", "--dst-prefix=b/", commit,
    );
    if (reviewed) {
      const outside = run("diff", "--cached", "--name-only", "-z", "--no-renames", commit)
        .toString().split("\0").filter((path) => path && !path.startsWith(".factory/"));
      if (outside.length) {
        throw new Error(`a reviewed patch may change only .factory/, and these changed too: ${outside.join(", ")}`);
      }
    }
    if (!patch.length) throw new Error(`nothing changed in ${HOME_COPY}/, so there is no patch`);
    const path = join(runDir, "home.patch");
    writeFileSync(path, patch);

    const tree = patchedTree(scratch, commit, path);
    const loaded = await loadDefinition(homeSource(repo, scratch, tree));
    if (!loaded.ok) {
      const errors = loaded.problems.filter((p) => p.level === "error").map((p) => `.factory/${p.file}${p.path}: ${p.message}`);
      throw new Error(`the changed home is no valid factory: ${errors.join("\n")}`);
    }
    if (loaded.definition.id !== factory) {
      throw new Error(`the changed home has the factory id "${loaded.definition.id}", not "${factory}"`);
    }
    return { path, tree, command: patchCommand(home.path, path) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export const patchCommand = (home: string, patch: string) => `git -C ${quoted(home)} apply --index ${quoted(patch)}`;

/** Removes the worktree and branch of an order whose patch is ready. Says whether there were any. */
export async function dropPatchWorktree(repo: string, branch: string): Promise<boolean> {
  const worktree = await wtDriver.find(repo, branch);
  if (!worktree) return false;
  rmSync(join(worktree.path, HOME_COPY), { recursive: true, force: true });
  await wtDriver.remove(repo, branch);
  return true;
}
