import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { HOOK_DENIAL } from "./codex-direction.ts";

export interface HookRules {
  access: "read" | "write";
  worktree: string; // real path
  protected: string[]; // absolute paths
  allow: string[];
  deny: string[];
  /** What the runtime's own `churn` tools may do (ADR 0120). `check`: none, any form, or the bare one and these names. */
  actions: { check: false | "any" | string[]; rm: boolean };
  /** Without `checks` an isolated run has no `churn_check`, whatever `actions` says. */
  isolatedRun?: { id: string; worktree: string; checks?: true };
}

/** The `churn` tools that these actions allow. */
export function actionTools({ check, rm }: HookRules["actions"]): string[] {
  return [...(check === false ? [] : ["churn_check"]), ...(rm ? ["churn_rm"] : [])];
}

/** Codex has no such tools and its hook already allows shell readers, so these names grant nothing (ADR 0122). */
const claudeReadTools = new Set(["Read", "Grep", "Glob"]);

export const isShellRule = (rule: string) => /^Bash\(.*\)$/s.test(rule);

export const canGitMove = (rules: Pick<HookRules, "access" | "allow">) =>
  rules.access === "write" && rules.allow.includes("Bash(git mv *)");

/** The rules that Codex cannot enforce. */
export function unknownRules(allow: string[], deny: string[]): string[] {
  return [
    ...allow.filter((rule) => !isShellRule(rule) && !claudeReadTools.has(rule)),
    ...deny.filter((rule) => !/^(Bash|apply_patch)\(.*\)$/s.test(rule)),
  ];
}

/** The patterns of one tool's rules: `*` is any text, and a final ` *` is optional. */
function patterns(rules: string[], tool: "Bash" | "apply_patch"): RegExp[] {
  return rules
    .filter((rule) => rule.startsWith(`${tool}(`) && rule.endsWith(")"))
    .map((rule) => {
      const pattern = rule.slice(tool.length + 1, -1);
      const optional = pattern.endsWith(" *");
      const body = (optional ? pattern.slice(0, -2) : pattern)
        .split("*")
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("[\\s\\S]*");
      return new RegExp(`^${body}${optional ? "( [\\s\\S]*)?" : ""}$`);
    });
}

// ADR 0019's names, as in the Claude adapter, where they are part of its deny rules.
const envNames = [".env", ".env.local", ".env.*.local", ".env.development", ".env.production", ".env.staging", ".env.test"];
// The file system may ignore case.
const envName = /^\.env(\.(local|development|production|staging|test)|\..*\.local)?$/i;

/** The real path, or the path itself of something that does not exist. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Whether `child` is `parent` or inside it, by its text or by the files that both paths reach. */
function holds(parent: string, child: string): boolean {
  // The file system may ignore case.
  const [root, lower] = [parent.toLowerCase(), child.toLowerCase()];
  if (lower === root || lower.startsWith(root.endsWith("/") ? root : `${root}/`)) return true;
  try {
    const { dev, ino } = statSync(parent, { bigint: true });
    let path = child;
    while (path !== dirname(path) && !existsSync(path)) path = dirname(path);
    for (path = realpathSync(path); ; path = dirname(path)) {
      const found = statSync(path, { bigint: true });
      if (found.dev === dev && found.ino === ino) return true;
      if (path === dirname(path)) return false;
    }
  } catch {
    return false;
  }
}

function isProtected(rules: HookRules, path: string): boolean {
  return rules.protected.some((entry) => holds(entry, path));
}

/** The paths that a word may name: `..` read as text, and as the system does, leaving the folder that a link leads to. */
function named(cwd: string, word: string): string[] {
  const path = word === "~" || word.startsWith("~/") ? homedir() + word.slice(1) : word;
  return [resolve(cwd, path), reached(cwd, path)];
}

/** The path that the system opens, resolved one segment at a time. */
function reached(cwd: string, path: string): string {
  const parts = (isAbsolute(path) ? path : `${cwd}/${path}`).split("/");
  return parts.reduce((folder, part) => real(join(folder, part)), "/");
}

/** A word and what follows each `=` in it, any of which may be a path. */
const values = (word: string) => [word, ...word.split("=").slice(1)];

const wildcard = /[*?[]/;
const patternLimit = 20_000;

/** One segment of a pattern, matching at least what any shell would, or nothing for an unclosed `[`. */
function segment(part: string): RegExp | undefined {
  let unclosed = false;
  const source = part.replace(/\*|\?|\[[!^]?\]?(?:\[:\w+:\]|[^\]])*\]|[.+^${}()|[\]\\]/g, (found) => {
    if (found === "*") return ".*";
    if (found === "?") return ".";
    if (found === "[") unclosed = true;
    // A quoted bracket expression names itself.
    if (found.length > 1) return `(?:.|${found.replace(/[*?.+^${}()|[\]\\]/g, "\\$&")})`;
    return `\\${found}`;
  });
  return unclosed ? undefined : new RegExp(`^${source}$`, "isu");
}

/** Whether all that the pattern can reach is in the worktree and not protected. */
function staysInside(rules: HookRules, cwd: string, pattern: string): boolean {
  const parts = (pattern === "~" || pattern.startsWith("~/") ? homedir() + pattern.slice(1) : pattern)
    .split("/")
    .filter((part) => part !== "" && part !== ".");
  const first = parts.findIndex((part) => wildcard.test(part));
  if (first < 0) return true;
  if (pattern.includes("***") || parts.slice(first).includes("..")) return false;
  const start = reached(cwd, (/^[/~]/.test(pattern) ? "/" : "") + parts.slice(0, first).join("/"));
  if (!holds(rules.worktree, start)) return false;

  let count = 0;
  const entries = (folder: string) => {
    let list;
    try {
      list = readdirSync(folder, { withFileTypes: true });
    } catch {
      return []; // the shell cannot list it either
    }
    count += list.length;
    if (count > patternLimit) throw new RangeError("too many entries");
    return list;
  };
  const below = (folder: string): string[] =>
    entries(folder).flatMap((entry) => {
      const path = join(folder, entry.name);
      return entry.isDirectory() ? [path, ...below(path)] : [path];
    });

  let found = [start];
  try {
    for (const part of parts.slice(first)) {
      let step: (folder: string) => string[];
      if (part === "**") step = (folder) => [folder, ...below(folder)];
      else if (!wildcard.test(part)) step = (folder) => [join(folder, part)];
      else {
        const name = segment(part);
        if (!name) return false;
        step = (folder) => entries(folder).filter((entry) => name.test(entry.name)).map((entry) => join(folder, entry.name));
      }
      found = found.flatMap(step).map(real);
    }
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
  return found.every((path) => holds(rules.worktree, path) && !isProtected(rules, path));
}

interface Word {
  value: string;
  at: number;
  glob: boolean; // it has a wildcard that the shell expands
  unclear: boolean; // it has a `[` that the shell expands, and quotes, which may change what the brackets match
}

/** Why a command may not name this word as a path. */
function pathProblem(rules: HookRules, cwd: string, word: Word): string | undefined {
  for (const value of values(word.value)) {
    if (value.split("/").some((part) => envName.test(part) || /^\..*[*?[]/.test(part))) return "it names an env file";
    if (word.unclear || (word.glob && !staysInside(rules, cwd, value))) return "the pattern may lead out of the worktree";
    if (named(cwd, value).some((path) => isProtected(rules, path))) return "it names a protected path";
  }
  return undefined;
}

interface Simple {
  words: Word[];
  targets: Word[]; // the files that input redirects read
  start: number;
  end: number;
}

const uncertain = "the command cannot be read with certainty";
const redirected = "output may not be redirected to a file";

/** The simple commands of a shell command, or why it cannot be judged. */
function split(command: string): Simple[] | string {
  const commands: Simple[] = [];
  let words: Simple["words"] = [];
  let targets: Simple["targets"] = [];
  let start = 0;
  let word: string | undefined;
  let at = 0;
  let quoted = false;
  let glob = false;
  let bracket = false;
  let redirect: "in" | "out" | "dup-in" | "dup-out" | undefined;
  let redirects = false;

  const add = (char: string, index: number) => {
    if (word === undefined) [word, at, quoted, glob, bracket] = ["", index, false, false, false];
    word += char;
  };
  const endWord = (): string | undefined => {
    if (word === undefined) return undefined;
    // A lone `[` is the test command.
    const read = { value: word, at, glob: glob && word !== "[", unclear: bracket && quoted };
    if (redirect === undefined) words.push(read);
    else if (redirect === "in") targets.push(read);
    else if (redirect === "out" && word !== "/dev/null") return redirected;
    else if (redirect !== "out" && !/^(\d+|-)$/.test(word) && word !== "/dev/null") return redirected;
    word = redirect = undefined;
    return undefined;
  };
  const endCommand = (end: number): string | undefined => {
    const problem = endWord();
    if (problem) return problem;
    if (redirect) return uncertain;
    if (words.length || redirects) commands.push({ words, targets, start, end });
    words = [];
    targets = [];
    redirects = false;
    return undefined;
  };
  // What `$` expands, so that it is not the character itself: also zsh's flags, and a name after a line continuation.
  const expands = (next: string | undefined) => next !== undefined && /[A-Za-z0-9_({[@*#?$!=~^+\\-]/.test(next);

  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    const next = command[i + 1];
    if (char === "'") {
      const close = command.indexOf("'", i + 1);
      if (close < 0) return uncertain;
      add(command.slice(i + 1, close), i);
      quoted = true;
      i = close;
    } else if (char === '"') {
      add("", i);
      quoted = true;
      for (i++; command[i] !== '"'; i++) {
        if (i >= command.length || command[i] === "`" || (command[i] === "$" && expands(command[i + 1]))) return uncertain;
        if (command[i] === "\\" && /[$`"\\\n]/.test(command[i + 1] ?? "")) {
          if (command[++i] !== "\n") add(command[i], i);
        } else add(command[i], i);
      }
    } else if (char === "\\") {
      if (next === undefined) return uncertain;
      if (next !== "\n") {
        add(next, i);
        quoted = true;
      }
      i++;
    } else if (char === " " || char === "\t") {
      const problem = endWord();
      if (problem) return problem;
    } else if (char === "<" || char === ">" || (char === "&" && next === ">")) {
      if (char === "<" && (next === "<" || next === ">")) return uncertain;
      // A number right before the operator is the descriptor that it redirects.
      if (word !== undefined && !quoted && /^\d+$/.test(word)) word = undefined;
      const problem = endWord();
      if (problem) return problem;
      if (redirect) return uncertain;
      redirects = true;
      if (char === "&") i++;
      redirect = char === "<" ? "in" : "out";
      if (redirect === "out" && command[i + 1] === ">") i++;
      if (command[i + 1] === "&") {
        redirect = redirect === "in" ? "dup-in" : "dup-out";
        i++;
      }
      // `>|` and zsh's `>!` overwrite a file.
      if (char !== "<" && (command[i + 1] === "|" || command[i + 1] === "!")) i++;
    } else if (char === ";" || char === "&" || char === "|" || char === "\n") {
      const problem = endCommand(i);
      if (problem) return problem;
      start = i + 1;
    } else {
      // A comment would hide what follows from this reading, or from the shell's.
      if ("`(){}".includes(char) || (word === undefined && (char === "=" || char === "#"))) return uncertain;
      if (char === "$" && (expands(next) || next === "'" || next === '"')) return uncertain;
      // `~name`, `~+` and the like are folders that this reading does not know.
      if (char === "~" && (word === undefined || word.endsWith("=")) && !/[\s/;&|<>]/.test(next ?? " ")) return uncertain;
      add(char, i);
      if (wildcard.test(char)) glob = true;
      if (char === "[") bracket = true;
    }
  }
  return endCommand(command.length) ?? commands;
}

const wrappers = new Set(["env", "command", "exec", "nohup", "time", "nice", "builtin", "noglob"]);
const shells = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
const refused = new Set([
  "eval", "source", ".", "xargs", "parallel", "ssh", "script", "expect", "tmux", "screen", "osascript", "sudo", "su",
]);
/** The options of each interpreter that take code, or read it from the terminal. */
const interpreters: Record<string, RegExp> = {
  node: /^(-[pei]+$|--eval|--print|--interactive|inspect$)/,
  bun: /^(-[pei]+$|--eval|--print|--interactive|repl$)/,
  deno: /^(-[pei]+$|--eval|--print|eval$|repl$)/,
  python: /^-[A-Za-z]*[ci]/,
  python3: /^-[A-Za-z]*[ci]/,
  ruby: /^-[A-Za-z]*[ei]/,
  perl: /^-[A-Za-z]*[eEi]/,
  php: /^-[A-Za-z]*[rBREia]/,
  lua: /^-[ei]/,
};
const readers = new Set([
  "cat", "head", "tail", "wc", "ls", "grep", "egrep", "fgrep", "rg", "nl", "pwd", "echo", "printf", "true", "false",
  "test", "[", "stat", "basename", "dirname", "realpath", "diff", "cmp", "cut", "tr", "cd",
]);
const gitValueOptions = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix"]);
const gitEnvExclusions = [".env", ".env.local", ".env.*.local", ".env.development", ".env.production", ".env.staging", ".env.test"]
  .flatMap((name) => [`:(top,exclude,icase,glob)**/${name}`, `:(top,exclude,icase,glob)**/${name}/**`]);

const gitExact = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const gitRef = (s: string | undefined) => s !== undefined && /^(?!-)[A-Za-z0-9_./@+^~-]+$/.test(s) && !s.includes("..");
const gitRevision = (s: string | undefined) => s !== undefined && s.split("..").length <= 2 && s.split("..").every(gitRef);

type GitReadForm = {
  head: string[];
  tail: string[];
  separator: number;
  allowed: boolean;
  sub: string | undefined;
  rest: string[];
  noLocks: boolean;
  excluded: boolean;
};

const gitReadForms: { matches: (form: GitReadForm) => boolean; sub?: string; suggestion?: string; permission?: "exact"; policy?: "file-show" | "file-diff" }[] = [
  { matches: ({ allowed, head }) => allowed && head.length === 11 && gitExact(head.slice(0, -1), ["--no-pager", "-c", "core.fsmonitor=false", "diff", "--cached", "--no-ext-diff", "--no-textconv", "--submodule=short", "--merge-base", "--end-of-options"]) && gitRef(head.at(-1)) },
  { matches: ({ head, separator }) => separator < 0 && head.length === 8 && gitExact(head.slice(0, -1), ["--no-pager", "-c", "core.fsmonitor=false", "log", "--no-show-signature", "--oneline", "--end-of-options"]) && /^HEAD\.\./.test(head[7]) && gitRef(head[7].slice(6)) },
  { matches: ({ allowed, head, separator }) => allowed && separator < 0 && head.length === 11 && gitExact(head.slice(0, -1), ["--no-pager", "-c", "core.fsmonitor=false", "show", "--no-show-signature", "--pretty=medium", "--no-ext-diff", "--no-textconv", "--submodule=short", "--end-of-options"]) && gitRef(head.at(-1)) },
  { permission: "exact", policy: "file-show", matches: ({ head, separator }) => separator < 0 && head.length === 4 && gitExact(head.slice(0, 3), ["--no-pager", "show", "--no-textconv"]) && /^(?!-)[A-Za-z0-9_./@+^~-]+:.+$/.test(head[3]) && gitRef(head[3].split(":")[0]) },
  { matches: ({ allowed, head, separator }) => allowed && gitExact(head, ["--no-pager", "log", "--no-show-signature", "--pretty=medium", "--no-ext-diff", "--no-textconv", "--max-count=50", "--stat"]) && separator >= 0 },
  { policy: "file-diff", matches: ({ head, tail, separator }) => head.length === 11 && gitExact(head.slice(0, 9), ["--no-pager", "--literal-pathspecs", "-c", "core.fsmonitor=false", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames"]) && [head[9], head[10]].every((id) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id)) && separator >= 0 && tail.length === 1 },
  { sub: "diff", suggestion: `git --no-pager --no-optional-locks -c core.fsmonitor=false diff --no-ext-diff --no-textconv --ignore-submodules=all -- ${gitEnvExclusions.map((path) => `'${path}'`).join(" ")}`, matches: ({ sub, rest, noLocks, excluded }) => {
    if (sub !== "diff" || !noLocks || rest[0] !== "--no-ext-diff" || rest[1] !== "--no-textconv" || rest[2] !== "--ignore-submodules=all" || !excluded) return false;
    const options = rest.slice(3).filter((s) => s.startsWith("--"));
    const refs = rest.slice(3).filter((s) => !s.startsWith("--"));
    return options.every((s, n) => ["--cached", "--stat", "--name-only"].includes(s) && options.indexOf(s) === n) && refs.length <= 1 && refs.every(gitRevision);
  } },
  { sub: "status", suggestion: `git --no-pager --no-optional-locks -c core.fsmonitor=false status --short --ignore-submodules=all -- ${gitEnvExclusions.map((path) => `'${path}'`).join(" ")}`, matches: ({ sub, noLocks, excluded, tail, rest }) => sub === "status" && noLocks && excluded && tail.length === gitEnvExclusions.length && gitExact(rest, ["--short", "--ignore-submodules=all"]) },
  { sub: "log", suggestion: "git --no-pager -c core.fsmonitor=false log --no-show-signature --oneline", matches: ({ sub, rest, separator }) => sub === "log" && gitExact(rest, ["--no-show-signature", "--oneline"]) && separator < 0 },
  { sub: "show", suggestion: `git --no-pager -c core.fsmonitor=false show --no-show-signature --no-ext-diff --no-textconv HEAD -- ${gitEnvExclusions.map((path) => `'${path}'`).join(" ")}`, matches: ({ sub, excluded, tail, rest }) => sub === "show" && excluded && tail.length === gitEnvExclusions.length && rest.length === 4 && gitExact(rest.slice(0, 3), ["--no-show-signature", "--no-ext-diff", "--no-textconv"]) && rest[3] === "HEAD" },
  { sub: "rev-parse", suggestion: "git --no-pager -c core.fsmonitor=false rev-parse --verify HEAD", matches: ({ sub, separator, rest }) => sub === "rev-parse" && separator < 0 && rest.length === 2 && rest[0] === "--verify" && gitRef(rest[1]) },
  { sub: "merge-base", suggestion: "git --no-pager -c core.fsmonitor=false merge-base HEAD HEAD^", matches: ({ sub, separator, rest }) => sub === "merge-base" && separator < 0 && rest.length === 2 && rest.every(gitRef) },
  { sub: "ls-files", suggestion: `git --no-pager --no-optional-locks -c core.fsmonitor=false ls-files -- ${gitEnvExclusions.map((path) => `'${path}'`).join(" ")}`, matches: ({ sub, rest, separator, tail }) => sub === "ls-files" && rest.length === 0 && separator >= 0 && tail.length >= gitEnvExclusions.length && gitExact(tail.slice(-gitEnvExclusions.length), gitEnvExclusions) },
  { sub: "branch", suggestion: "git --no-pager -c core.fsmonitor=false branch --list", matches: ({ sub, separator, rest }) => sub === "branch" && separator < 0 && (gitExact(rest, ["--list"]) || gitExact(rest, ["--show-current"])) },
];

/** Recognized Git reads and the existing explicit role forms. */
function gitRead(args: string[], allowed: boolean) {
  const separator = args.indexOf("--");
  const head = separator < 0 ? args : args.slice(0, separator);
  const tail = separator < 0 ? [] : args.slice(separator + 1);
  if (!tail.every((s) => s.length > 0) || tail.includes("--")) return undefined;
  let i = 0;
  const pager = head[i++] === "--no-pager";
  const noLocks = head[i] === "--no-optional-locks";
  if (noLocks) i++;
  const config = head[i++] === "-c" && head[i++] === "core.fsmonitor=false";
  const sub = pager && config ? head[i++] : undefined;
  const rest = head.slice(i);
  const excluded = separator >= 0 && tail.length >= gitEnvExclusions.length && gitExact(tail.slice(-gitEnvExclusions.length), gitEnvExclusions);
  return gitReadForms.find((form) => form.matches({ head, tail, separator, allowed, sub, rest, noLocks, excluded }));
}

function gitInside(root: string, path: string): boolean {
  const part = relative(root, path);
  return part === "" || (!isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`));
}

function gitPaths(cwd: string, word: string): string[] {
  return [resolve(cwd, word), reached(cwd, word)];
}

type IndexMetadata = (folder: string, source: string) => Buffer | undefined;

const indexMetadata: IndexMetadata = (folder, source) => {
  const result = spawnSync("git", ["--no-pager", "--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", "ls-files", "--stage", "-z", "--full-name", "--", source],
    { cwd: folder, timeout: 5000, maxBuffer: 1024 * 1024 });
  return result.error || result.status !== 0 ? undefined : result.stdout;
};

function gitMove(rules: HookRules, cwd: string, words: Word[], index: IndexMetadata): string | undefined {
  const operands = words[1]?.value === "--" ? words.slice(2) : words.slice(1);
  if (operands.length !== 2 || operands.some((word) => !word.value || word.value.startsWith("-") || word.value.startsWith("~") || word.value.split("/").includes("..") || word.glob || word.unclear || wildcard.test(word.value))) return "the git move paths are uncertain";
  const folder = gitDirectory(rules, cwd);
  if (!folder) return "the git folder is outside the worktree or is not a directory";
  const safe = (path: string): boolean => {
    const paths = gitPaths(folder, path);
    return paths.every((p) => gitInside(rules.worktree, p) && !isProtected(rules, p) &&
      !p.split(sep).some((part) => envName.test(part) || /^\.(git|codex)$/i.test(part)));
  };
  try {
    const [source, destination] = operands.map((word) => word.value);
    if (!safe(source) || !safe(destination)) return "the git move path is protected or outside the worktree";
    const sourcePath = resolve(folder, source);
    const destinationPath = resolve(folder, destination);
    const sourceStat = lstatSync(sourcePath);
    let destStat;
    try { destStat = statSync(destinationPath); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      realpathSync(dirname(destinationPath));
    }
    const effective = destStat?.isDirectory() ? join(destinationPath, basename(sourcePath)) : destinationPath;
    const data = index(rules.worktree, relative(rules.worktree, sourcePath) || ".");
    if (!data) return "the git index metadata is unavailable";
    const decoded = data.toString("utf8");
    if (!Buffer.from(decoded).equals(data) || (decoded && !decoded.endsWith("\0"))) return "the git index metadata is unavailable";
    let matched = false;
    const seen = new Set<string>();
    for (const record of decoded ? decoded.slice(0, -1).split("\0") : []) {
      const entry = /^(100644|100755|120000|160000) (?:[0-9a-f]{40}|[0-9a-f]{64}) 0\t([^\0]+)$/.exec(record);
      if (!entry || isAbsolute(entry[2]) || entry[2].split("/").some((part) => !part || part === "." || part === "..") || seen.has(entry[2])) return "the git index metadata is unavailable";
      seen.add(entry[2]);
      const path = resolve(rules.worktree, entry[2]);
      if (path !== sourcePath && !gitInside(sourcePath, path)) continue;
      matched = true;
      if (!safe(path) || !safe(resolve(effective, relative(sourcePath, path)))) return "the git move path is protected or uncertain";
      if (entry[1] === "160000" && isProtected(rules, join(rules.worktree, ".gitmodules"))) return "the git move may modify protected .gitmodules";
    }
    if (!matched) return "the git index metadata is unavailable";
    let count = 0;
    const inspect = (from: string, to: string): boolean => {
      if (++count > patternLimit || !safe(from) || !safe(to)) return false;
      const stat = lstatSync(from);
      if (stat.isSymbolicLink()) return false;
      if (rules.protected.some((entry) => holds(from, entry) || holds(to, entry))) return false;
      return !stat.isDirectory() || readdirSync(from).every((entry) => inspect(join(from, entry), join(to, entry)));
    };
    if (!sourceStat.isFile() && !sourceStat.isDirectory()) return "the git move source is uncertain";
    if (!inspect(sourcePath, effective)) return "the git move path is protected or uncertain";
    return undefined;
  } catch {
    return "the git move filesystem facts are unavailable";
  }
}

type TreeMetadata = (folder: string, commit: string, path: string, expected: string) => "file" | "absent" | "unavailable";

const treeMetadata: TreeMetadata = (folder, commit, path, expected) => {
  const result = spawnSync("git", ["--no-pager", "--literal-pathspecs", "-c", "core.fsmonitor=false", "ls-tree", "-z", "--full-name", commit, "--", path],
    { cwd: folder, timeout: 5000, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) return "unavailable";
  return classifyTreeMetadata(result.stdout, expected);
};

export function classifyTreeMetadata(output: Buffer, expected: string): "file" | "absent" | "unavailable" {
  if (output.length === 0) return "absent";
  const decoded = output.toString("utf8");
  if (!Buffer.from(decoded).equals(output)) return "unavailable";
  const match = /^(100644|100755|120000) blob (?:[0-9a-f]{40}|[0-9a-f]{64})\t([^\0]+)\0$/.exec(decoded);
  return match && match[2] === expected ? "file" : "unavailable";
}

function gitDirectory(rules: HookRules, cwd: string, word?: Word): string | undefined {
  try {
    const base = realpathSync(cwd);
    if (!statSync(base).isDirectory() || !gitInside(rules.worktree, base)) return undefined;
    let folder = base;
    if (word) {
      if (word.glob || word.unclear || word.value.startsWith("~")) return undefined;
      const paths = gitPaths(base, word.value);
      if (paths.some((path) => !gitInside(rules.worktree, path) || isProtected(rules, path))) return undefined;
      folder = realpathSync(paths[1]);
      if (!statSync(folder).isDirectory() || !gitInside(rules.worktree, folder)) return undefined;
    }
    if (isProtected(rules, folder)) return undefined;
    for (let path = folder; path !== rules.worktree; path = dirname(path)) {
      const present = (name: string) => {
        try {
          lstatSync(join(path, name));
          return true;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          return false;
        }
      };
      if (present(".git") || (present("HEAD") && present("objects") && present("refs"))) return undefined;
    }
    return folder;
  } catch {
    return undefined;
  }
}

function reads(name: string, args: string[]): boolean {
  if (name === "find") return !args.some((arg) => /^-(exec|ok|delete|fprint|fls)/.test(arg));
  if (name === "sed") {
    const [flag, range, ...files] = args;
    return flag === "-n" && /^(\d+|\$)(,(\d+|\$))?p$/.test(range ?? "") && !files.some((file) => file.startsWith("-"));
  }
  if (name === "rg") return !args.some((arg) => /^--(pre|hostname-bin)/.test(arg));
  return readers.has(name);
}

/** The arguments of an interpreter up to its script: those after it are the script's own. */
function interpreterArgs(name: string, args: string[]): string[] {
  // Their first word may be a subcommand, with options after it.
  if (name === "bun" || name === "deno") return args;
  // A word right after an option may be that option's value.
  const script = args.findIndex((arg, i) => !arg.startsWith("-") && !args[i - 1]?.startsWith("-"));
  return script < 0 ? args : args.slice(0, script + 1);
}

function judgeSimple(
  rules: HookRules,
  cwd: string,
  command: string,
  simple: Simple,
  last: boolean,
  metadata: TreeMetadata,
  index: IndexMetadata,
): string | undefined {
  const { words, targets, end } = simple;
  for (const target of targets) {
    const problem = pathProblem(rules, cwd, target);
    if (problem) return problem;
  }
  const [first, ...args] = words.map((word) => word.value);
  if (first === undefined) return "the command is not listed";
  if (/^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/.test(first)) return "a variable may not be assigned";
  // The file system may ignore case, so `GIT` runs `git`.
  const name = basename(first).toLowerCase();
  if (wrappers.has(name)) {
    if (args[0] === undefined) return "the command is not listed";
    if (args[0].startsWith("-") || args[0].includes("=")) {
      return "a wrapper may not take options or assignments";
    }
    return judgeSimple(rules, cwd, command, { words: words.slice(1), targets, start: words[1].at, end }, last, metadata, index);
  }
  if (shells.has(name)) {
    if (args.length !== 2 || (args[0] !== "-c" && args[0] !== "-lc")) return "a shell may only run one command string";
    return judgeCommand(rules, cwd, args[1], metadata, index);
  }
  if (refused.has(name)) return "the program is never allowed";
  // The paths of a later command would be read from another folder than the one they are judged in.
  if (!last && ["cd", "chdir", "pushd", "popd"].includes(name)) return "no command may follow a change of folder";
  // The shell may evaluate a number in these as arithmetic, which runs a substitution in it even when quoted.
  if (["printf", "test", "["].includes(name) && args.some((arg) => /\$\(|`/.test(arg))) return uncertain;
  const inline = interpreters[name];
  if (
    inline &&
    (args.every((arg) => arg.startsWith("-")) ||
      interpreterArgs(name, args).some((arg) => arg === "-" || inline.test(arg)))
  ) {
    return "an interpreter may only run a script file";
  }
  if (name === "wt" || name === "hc" || name === "churn") return "the program belongs to the factory";
  let plain = [name, ...args];
  if (name === "git") {
    let i = 0;
    while (args[i]?.startsWith("-")) {
      const option = args[i];
      const value = gitValueOptions.has(option) ? args[i + 1] : option.split("=").slice(1).join("=");
      if ((option === "-c" || option.startsWith("--config-env")) && /^alias\./i.test(value ?? "")) {
        return "a git alias may not be set";
      }
      i += gitValueOptions.has(option) ? 2 : 1;
    }
    if (["commit", "push", "merge"].includes(args[i])) return "the factory commits, pushes and merges";
    plain = [name, ...args.slice(i)];
  }
  const typed = command.slice(simple.start, end).trim();
  if (patterns(rules.deny, "Bash").some((rule) => rule.test(typed) || rule.test(plain.join(" ")) || rule.test([first, ...args].join(" ")))) {
    return "a deny rule of the role matches";
  }
  if (first === "git" && args[0] === "mv" && canGitMove(rules)) return gitMove(rules, cwd, words.slice(1), index);
  if (name === "git" && first === "git") {
    const c = args.indexOf("-C");
    if (c >= 0 && (args.indexOf("-C", c + 1) >= 0 || c >= args.indexOf(plain[1]))) return "the command is not listed";
    const gitWords = c < 0 ? words.slice(1) : [...words.slice(1, c + 1), ...words.slice(c + 3)];
    const gitArgs = gitWords.map((word) => word.value);
    const form = gitRead(gitArgs, patterns(rules.allow, "Bash").some((rule) => rule.test(typed)));
    const fileShow = form?.policy === "file-show" ? /^(.*?):(.+)$/.exec(gitArgs[3]) : null;
    const exactAllowed = c < 0 && rules.allow.includes(`Bash(git ${gitArgs.join(" ")})`);
    if (form && (form.permission !== "exact" || exactAllowed)) {
      const hasExclusions = gitEnvExclusions.every((path, index) => gitArgs[gitArgs.length - gitEnvExclusions.length + index] === path);
      if (hasExclusions && gitWords.slice(-gitEnvExclusions.length).some((word) => word.glob || word.unclear)) return "the git path is uncertain";
      const folder = gitDirectory(rules, cwd, c < 0 ? undefined : words[c + 2]);
      if (!folder) return "the git folder is outside the worktree or is not a directory";
      const separator = gitArgs.indexOf("--");
      const operands = separator < 0 ? [] : gitWords.slice(separator + 1, hasExclusions ? -gitEnvExclusions.length : undefined);
      if (fileShow) {
        const path = fileShow[2];
        if (isAbsolute(path) || path.split("/").some((part) => !part || part === "." || part === "..")) return "the git path is uncertain";
        operands.push({ ...gitWords[3], value: join(rules.worktree, path) });
      }
      for (const word of operands) {
        if (word.glob || word.unclear || (gitArgs[1] === "--literal-pathspecs" ? /[*?]/ : wildcard).test(word.value) || word.value.startsWith(":") || word.value.startsWith("~")) return "the git path is uncertain";
        if (gitPaths(folder, word.value).some((path) => !gitInside(rules.worktree, path))) return "the git path is outside the worktree";
        const problem = pathProblem(rules, folder, word);
        if (problem) return problem;
      }
      const folders = [...((plain[1] === "diff" && !operands.length) || plain[1] === "status" || (plain[1] === "show" && !fileShow) ? [rules.worktree] : []),
        ...(plain[1] === "ls-files" && !operands.length ? [folder] : []), ...operands.flatMap((word) => gitPaths(folder, word.value))];
      if (folders.some(
        (path) => rules.protected.some((entry) => holds(path, entry)),
      )) return "it reads a folder that holds a protected path";
      if (form.policy === "file-diff") {
        const path = operands[0].value;
        const expected = relative(rules.worktree, resolve(folder, path));
        const entries = [gitArgs[9], gitArgs[10]].map((commit) => metadata(folder, commit, path, expected));
        if (entries.includes("unavailable") || entries.every((entry) => entry === "absent")) return "the git file metadata is unavailable";
      }
      if (fileShow && metadata(rules.worktree, fileShow[1], fileShow[2], fileShow[2]) !== "file") return "the git file metadata is unavailable";
      return undefined;
    }
  }
  for (const word of words) {
    const problem = pathProblem(rules, cwd, word);
    if (problem) return problem;
  }
  const recursive =
    /^(find|rg|[ef]?grep|diff)$/.test(name) ||
    (name === "ls" && args.some((arg) => /^(-[^-]*R|--rec)/.test(arg))) ||
    // `git diff` implies `--no-index` for a path outside the working tree.
    (name === "git" && (plain[1] === "diff" || args.some((arg) => arg.startsWith("--no-i"))));
  if (recursive) {
    const folders = [cwd, ...words.flatMap((word) => values(word.value)).flatMap((value) => named(cwd, value))];
    if (folders.some((folder) => rules.protected.some((entry) => holds(folder, entry)))) {
      return "it reads a folder that holds a protected path";
    }
  }
  if (name === "git") {
    const suggestion = first === "git" && args[0] && gitReadForms.find((form) => form.sub === args[0])?.suggestion;
    return suggestion ? `the command is not listed; Codex workers take only the listed Git commands; try ${suggestion}` : "the command is not listed; Codex workers take only the listed Git commands";
  }
  if (patterns(rules.allow, "Bash").some((rule) => rule.test(typed))) return undefined;
  return reads(first, args) ? undefined : "the command is not listed";
}

function judgeCommand(rules: HookRules, cwd: string, command: string, metadata: TreeMetadata, index: IndexMetadata): string | undefined {
  const commands = split(command);
  if (typeof commands === "string") return commands;
  for (const [i, simple] of commands.entries()) {
    const problem = judgeSimple(rules, cwd, command, simple, i === commands.length - 1, metadata, index);
    if (problem) return problem;
  }
  return undefined;
}

function judgePatch(rules: HookRules, cwd: string, input: Record<string, unknown>): string | undefined {
  if (rules.access === "read") return "the role may not change files";
  const patches = Object.values(input).filter((value) => typeof value === "string" && value.includes("*** Begin Patch"));
  const patch = typeof input.command === "string" ? input.command : patches.length === 1 ? String(patches[0]) : "";
  const headers = [...patch.matchAll(/^[ \t]*\*\*\* (?:Add File|Update File|Delete File|Move to):(.*)$/gm)];
  if (!headers.length) return "the patch names no file";
  const denied = patterns(rules.deny, "apply_patch");
  for (const [, named] of headers) {
    const path = resolve(cwd, named.trim());
    const inside = relative(rules.worktree, path);
    const parts = inside.split(sep);
    if (!inside || isAbsolute(inside) || parts[0] === "..") return "the file is outside the worktree";
    if (parts.some((part) => /^\.(git|codex)$/i.test(part))) return "the file belongs to git or Codex";
    if (parts.some((part) => envName.test(part))) return "it names an env file";
    if (isProtected(rules, path) || isProtected(rules, reached(cwd, named.trim()))) return "it names a protected path";
    if (denied.some((rule) => rule.test(inside) || rule.test(path))) return "a deny rule of the role matches";
  }
  return undefined;
}

/** Why the tool call that Codex describes to its hook is refused, or nothing if it may run. */
export function judge(rules: HookRules, input: any, metadata: TreeMetadata = treeMetadata, index: IndexMetadata = indexMetadata): string | undefined {
  const { tool_name: tool, tool_input: given } = input;
  // Code mode's outer call: each call that it makes is judged on its own.
  if (tool === "exec") return undefined;
  if (actionTools(rules.actions).some((name) => tool === `mcp__churn__${name}`)) return undefined;
  if (tool !== "Bash" && tool !== "apply_patch") return "the tool is not allowed";
  const cwd = typeof input.cwd === "string" ? input.cwd : rules.worktree;
  if (tool === "apply_patch") return judgePatch(rules, cwd, given ?? {});
  if (typeof given?.command !== "string") return "the command is not text";
  return judgeCommand(rules, cwd, given.command, metadata, index);
}

/** The `-c` assignments of the permission profile. */
export function sandboxSettings(rules: HookRules): string[] {
  const env = [...envNames, ...envNames.map((name) => `**/${name}`)];
  const filesystem = [
    ...rules.protected.map((path) => `${JSON.stringify(path)}="deny"`),
    `":workspace_roots"={${env.map((name) => `${JSON.stringify(name)}="deny"`).join(",")}}`,
    '"glob_scan_max_depth"=3',
  ];
  return [
    'default_permissions="factory"',
    `permissions.factory.extends="${rules.access === "write" ? ":workspace" : ":read-only"}"`,
    `permissions.factory.filesystem={${filesystem.join(",")}}`,
  ];
}

const shellQuote = (part: string) => `'${part.replaceAll("'", "'\\''")}'`;

/** The launch's hook: the key under which Codex keeps trust in it, its command, and the hash that trusts it. */
export function hookIdentity(rulesPath: string, script = fileURLToPath(import.meta.url)) {
  const command = [process.execPath, script, "pre-tool-use", rulesPath].map(shellQuote).join(" ");
  // What Codex hashes: compact JSON with sorted keys and its default timeout.
  const identity = JSON.stringify({
    event_name: "pre_tool_use",
    hooks: [{ async: false, command, onFailure: "block", timeout: 600, type: "command" }],
    matcher: "*",
  });
  const hash = `sha256:${createHash("sha256").update(identity).digest("hex")}`;
  return { key: "/<session-flags>/config.toml:pre_tool_use:0:0", command, hash };
}

/** The `-c` assignments of the hook and of the trust in it, without which Codex skips the hook. */
export function hookSettings(rulesPath: string, script?: string): string[] {
  const { key, command, hash } = hookIdentity(rulesPath, script);
  return [
    `hooks.PreToolUse=[{matcher="*",hooks=[{type="command",command=${JSON.stringify(command)},onFailure="block"}]}]`,
    `hooks.state={"${key}"={trusted_hash="${hash}"}}`,
  ];
}

// Not decided by comparing paths: a wrong comparison would exit 0, which allows the call. Nothing is caught, because a
// crash blocks it.
if (process.argv[2] === "pre-tool-use") {
  const rules: HookRules = JSON.parse(readFileSync(process.argv[3], "utf8"));
  const input = JSON.parse(await text(process.stdin));
  const reason = judge(rules, input);
  if (reason !== undefined) {
    process.stderr.write(`${HOOK_DENIAL} ${input.tool_name}: ${reason}\n`);
    process.exitCode = 2;
  }
}
