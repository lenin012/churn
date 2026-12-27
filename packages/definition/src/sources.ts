import { execFile } from "node:child_process";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** A checkout or a commit. Paths are relative to the repository root and use "/". Symlinks are not there. */
export interface Source {
  /** Every file under `directory`; none when it does not exist. */
  list(directory: string): Promise<string[]>;
  /** undefined when `path` is not a file. */
  read(path: string): Promise<string | undefined>;
  /** The repository's default branch; undefined when the source has no repository that tells. */
  defaultBranch?(): Promise<string | undefined>;
}

/** As wt decides it, because `wt remove` compares with this branch. A string code means wt did not run. */
const defaultBranch = (repo: string) => () =>
  run("wt", ["-C", repo, "config", "state", "default-branch", "get"]).then(
    ({ stdout }) => stdout.trim() || undefined,
    (error) => {
      if (typeof error.code !== "number") throw error;
      return undefined;
    },
  );

/** lstat of `path`, or undefined when it is absent or is reached through a symlink. */
async function entry(repo: string, path: string) {
  let at = repo;
  let stats;
  for (const segment of path.split("/")) {
    if (stats !== undefined && !stats.isDirectory()) return undefined;
    at = join(at, segment);
    stats = await lstat(at).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (stats === undefined || stats.isSymbolicLink()) return undefined;
  }
  return stats;
}

export function directorySource(repo: string): Source {
  const list = async (directory: string): Promise<string[]> => {
    const paths: string[] = [];
    for (const child of await readdir(join(repo, directory), { withFileTypes: true })) {
      const path = `${directory}/${child.name}`;
      if (child.isDirectory()) paths.push(...(await list(path)));
      else if (child.isFile() && child.name !== ".DS_Store") paths.push(path);
    }
    return paths;
  };
  return {
    defaultBranch: defaultBranch(repo),
    list: async (directory) => ((await entry(repo, directory))?.isDirectory() ? list(directory) : []),
    read: async (path) => ((await entry(repo, path))?.isFile() ? readFile(join(repo, path), "utf8") : undefined),
  };
}

/** A factory read from `home` at one commit, for the code checkout at `repo`, whose default branch it is. */
export function homeSource(repo: string, home: string, commit: string): Source {
  return { ...commitSource(home, commit), defaultBranch: defaultBranch(repo) };
}

export function commitSource(repo: string, rev: string): Source {
  const git = async (...args: string[]) =>
    (await run("git", ["--literal-pathspecs", "-C", repo, ...args], { maxBuffer: 64 * 1024 * 1024 })).stdout;

  // Each entry is "<mode> <type> <object>\t<path>"; mode 100xxx is a regular file, 120000 a symlink.
  const blobs = async (...args: string[]): Promise<Map<string, string>> => {
    const tree = await git("ls-tree", "-z", "--full-tree", ...args);
    const matches = tree.split("\0").map((line) => /^100\d+ blob (\w+)\t([\s\S]+)$/.exec(line));
    return new Map(matches.flatMap((m) => (m === null ? [] : [[m[2]!, m[1]!]])));
  };
  return {
    defaultBranch: defaultBranch(repo),
    list: async (directory) => [...(await blobs("-r", rev, "--", directory)).keys()].filter((p) => p.startsWith(`${directory}/`)),
    read: async (path) => {
      const object = (await blobs(rev, "--", path)).get(path);
      return object === undefined ? undefined : git("cat-file", "blob", object);
    },
  };
}
