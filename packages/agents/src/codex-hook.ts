import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { HOOK_DENIAL } from "./codex-direction.ts";

export interface HookRules {
  access: "read" | "write";
  worktree: string; // real path
  protected: string[]; // absolute paths
  allow: string[];
  deny: string[];
}

/** The rules that Codex cannot enforce. */
export function unknownRules(allow: string[], deny: string[]): string[] {
  return [
    ...allow.filter((rule) => !/^Bash\(.*\)$/s.test(rule)),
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

function isProtected(rules: HookRules, path: string): boolean {
  const lower = path.toLowerCase();
  return rules.protected.some((entry) => {
    const root = entry.toLowerCase();
    return lower === root || lower.startsWith(`${root}/`);
  });
}

/** Why a command may not name this word as a path. */
function pathProblem(rules: HookRules, cwd: string, word: string): string | undefined {
  for (const value of [word, ...word.split("=").slice(1)]) {
    if (value.split("/").some((part) => envName.test(part) || /^\..*[*?[]/.test(part))) return "it names an env file";
    const path = value === "~" || value.startsWith("~/") ? join(homedir(), value.slice(1)) : resolve(cwd, value);
    if (isProtected(rules, path)) return "it names a protected path";
  }
  return undefined;
}

interface Simple {
  words: { value: string; at: number }[];
  targets: string[]; // the files that input redirects read
  start: number;
  end: number;
}

const uncertain = "the command cannot be read with certainty";
const redirected = "output may not be redirected to a file";

/** The simple commands of a shell command, or why it cannot be judged. */
function split(command: string): Simple[] | string {
  const commands: Simple[] = [];
  let words: Simple["words"] = [];
  let targets: string[] = [];
  let start = 0;
  let word: string | undefined;
  let at = 0;
  let quoted = false;
  let redirect: "in" | "out" | "dup-in" | "dup-out" | undefined;
  let redirects = false;

  const add = (char: string, index: number) => {
    if (word === undefined) [word, at, quoted] = ["", index, false];
    word += char;
  };
  const endWord = (): string | undefined => {
    if (word === undefined) return undefined;
    if (redirect === undefined) words.push({ value: word, at });
    else if (redirect === "in") targets.push(word);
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
): string | undefined {
  const { words, targets, end } = simple;
  const values = words.map((word) => word.value);
  for (const target of targets) {
    const problem = pathProblem(rules, cwd, target);
    if (problem) return problem;
  }
  const [first, ...args] = values;
  if (first === undefined) return "the command is not listed";
  if (/^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/.test(first)) return "a variable may not be assigned";
  // The file system may ignore case, so `GIT` runs `git`.
  const name = basename(first).toLowerCase();
  if (wrappers.has(name)) {
    if (args[0] === undefined) return "the command is not listed";
    if (args[0].startsWith("-") || args[0].includes("=")) {
      return "a wrapper may not take options or assignments";
    }
    return judgeSimple(rules, cwd, command, { words: words.slice(1), targets, start: words[1].at, end }, last);
  }
  if (shells.has(name)) {
    if (args.length !== 2 || (args[0] !== "-c" && args[0] !== "-lc")) return "a shell may only run one command string";
    return judgeCommand(rules, cwd, args[1]);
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
  if (patterns(rules.deny, "Bash").some((rule) => rule.test(typed) || rule.test(plain.join(" ")))) {
    return "a deny rule of the role matches";
  }
  for (const value of values) {
    const problem = pathProblem(rules, cwd, value);
    if (problem) return problem;
  }
  if (patterns(rules.allow, "Bash").some((rule) => rule.test(typed))) return undefined;
  return reads(first, args) ? undefined : "the command is not listed";
}

function judgeCommand(rules: HookRules, cwd: string, command: string): string | undefined {
  const commands = split(command);
  if (typeof commands === "string") return commands;
  for (const [i, simple] of commands.entries()) {
    const problem = judgeSimple(rules, cwd, command, simple, i === commands.length - 1);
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
    if (isProtected(rules, path)) return "it names a protected path";
    if (denied.some((rule) => rule.test(inside) || rule.test(path))) return "a deny rule of the role matches";
  }
  return undefined;
}

/** Why the tool call that Codex describes to its hook is refused, or nothing if it may run. */
export function judge(rules: HookRules, input: any): string | undefined {
  const { tool_name: tool, tool_input: given } = input;
  // Code mode's outer call: each call that it makes is judged on its own.
  if (tool === "exec") return undefined;
  if (tool !== "Bash" && tool !== "apply_patch") return "the tool is not allowed";
  const cwd = typeof input.cwd === "string" ? input.cwd : rules.worktree;
  if (tool === "apply_patch") return judgePatch(rules, cwd, given ?? {});
  if (typeof given?.command !== "string") return "the command is not text";
  return judgeCommand(rules, cwd, given.command);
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

/** The `-c` assignments of the hook and of the trust in it, without which Codex skips the hook. */
export function hookSettings(rulesPath: string): string[] {
  const command = [process.execPath, fileURLToPath(import.meta.url), "pre-tool-use", rulesPath].map(shellQuote).join(" ");
  // What Codex hashes: compact JSON with sorted keys and its default timeout.
  const identity = JSON.stringify({
    event_name: "pre_tool_use",
    hooks: [{ async: false, command, onFailure: "block", timeout: 600, type: "command" }],
    matcher: "*",
  });
  const hash = `sha256:${createHash("sha256").update(identity).digest("hex")}`;
  return [
    `hooks.PreToolUse=[{matcher="*",hooks=[{type="command",command=${JSON.stringify(command)},onFailure="block"}]}]`,
    `hooks.state={"/<session-flags>/config.toml:pre_tool_use:0:0"={trusted_hash="${hash}"}}`,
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
