// Which files of a repository the curator may read. It works in the owner's checkout, where .env lives.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const WILDCARDS: Record<string, string> = { "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]" };

/** A pattern of a permission rule, with gitignore meaning, over absolute paths. */
export function glob(pattern: string, root: string): RegExp {
  // A rule that cannot be applied must not be skipped silently.
  if (!pattern || /[!\\[\]{}]/.test(pattern)) throw new Error(`cannot apply the pattern "${pattern}"`);
  let rest = pattern.replace(/^\.\//, "");
  let base = root;
  let anyDepth = false;
  if (rest.startsWith("//")) [base, rest] = ["", rest.slice(2)];
  else if (rest.startsWith("~/")) [base, rest] = [homedir(), rest.slice(2)];
  else if (rest.startsWith("/")) rest = rest.slice(1);
  else anyDepth = !rest.slice(0, -1).includes("/");

  const folderOnly = rest.endsWith("/");
  const body = rest
    .replace(/\/+$/, "")
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map((part) => WILDCARDS[part] ?? literal(part))
    .join("");
  const start = `${literal(base.replace(/\/$/, ""))}/${anyDepth ? "(?:.*/)?" : ""}`;
  return new RegExp(`^${start}${body}${folderOnly ? "/.*" : "(?:/.*)?"}$`, "is");
}

export function reader(repo: string, deny: string[]) {
  const root = realpathSync.native(repo);
  const rules = deny
    // The curator has no other tool, so a rule for one says nothing here.
    .filter((rule) => rule === "Read" || rule.startsWith("Read("))
    .map((rule) => {
      if (rule === "Read") return { rule, match: /^/ };
      if (!rule.endsWith(")")) throw new Error(`cannot apply the rule "${rule}"`);
      return { rule, match: glob(rule.slice("Read(".length, -1), root) };
    });
  const denying = (path: string) => rules.find(({ match }) => match.test(path))?.rule;
  const within = (folder: string, path: string) => path === folder || path.startsWith(folder + sep);

  const readable = (path: string) => {
    try {
      // A link, or a file under a folder that became a link, is not its own real path.
      return !denying(path) && lstatSync(path).isFile() && realpathSync(path) === path;
    } catch {
      // git still lists a tracked file that was deleted.
      return false;
    }
  };

  function files(): string[] {
    const listed = execFileSync("git", ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
    return [...new Set(listed.split("\0"))].filter((file) => file && readable(join(root, file))).sort();
  }

  return {
    files,

    /** `listed` saves a second listing for a caller that already has `files()`. */
    resolve(path: string, listed?: string[]): string {
      const refuse = (reason: string): never => {
        throw new Error(`${path} ${reason}`);
      };
      let written = resolve(root, path);
      // The repository may be named through a link, such as /tmp on macOS.
      if (!within(root, written) && within(resolve(repo), written)) written = join(root, relative(resolve(repo), written));
      if (!within(root, written)) refuse("is outside the repository");
      const rule = denying(written);
      if (rule) refuse(`is denied by the rule ${rule}`);

      let real: string;
      try {
        // Native, so that the case is the one on disk, as git lists it.
        real = realpathSync.native(written);
      } catch {
        return refuse("does not exist");
      }
      if (!within(root, real)) refuse("is a link to a path outside the repository");
      const folder = statSync(real).isDirectory();
      // With the slash, a rule such as dir/** also covers the folder itself.
      const realRule = denying(folder ? `${real}/` : real);
      if (realRule) refuse(`is denied by the rule ${realRule}`);

      const name = relative(root, real);
      const held = (listed ?? files()).some((file) => (folder ? !name || file.startsWith(`${name}/`) : file === name));
      if (!held) refuse(folder ? "holds no file that you may read" : "is ignored by git");
      return name;
    },

    /** Why a path, which need not exist, may not be named. The answer is the same whether or not it does. */
    hidden(path: string): string | undefined {
      const written = resolve(root, path);
      // A path outside is left to the caller, which refuses it without looking at it.
      if (written === root || !within(root, written)) return;
      const rule = denying(written) ?? denying(`${written}/`);
      if (rule) return `${path} is denied by the rule ${rule}`;
      try {
        // It also fails for a path beyond a link, whose target is then not looked at.
        execFileSync("git", ["-C", root, "check-ignore", "-q", "--", relative(root, written)], { stdio: "ignore" });
        return `${path} is ignored by git`;
      } catch (error) {
        if ((error as { status?: number }).status !== 1) return `${path} cannot be checked`;
      }
      try {
        if (lstatSync(written).isSymbolicLink()) return `${path} is a link`;
      } catch {
        // A new file.
      }
    },

    contents: (file: string): string => readFileSync(join(root, file), "utf8"),
  };
}
