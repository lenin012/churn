// What `sf onboard` reads before its first write (ADR 0061). Nothing here writes, and no model or network is used.
import { execFile } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { promisify } from "node:util";

export interface OnboardInputs {
  /** The main checkout, whichever folder of the repository was given. */
  repo: string;
  folder: string;
  staged: string[];
  dirty: string[];
}

export type Preflight = { ok: true; inputs: OnboardInputs } | { ok: false; problem: string; next: string };

interface Options {
  repo: string;
  id?: string;
  account?: string;
  /** For each command. */
  limitMs?: number;
}

/** One word for the shell, whatever it holds: the owner pastes the command. */
const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** The command to run again, with the options given. */
function retry(options: Options, overrides: Partial<Options> = {}) {
  const { repo, id, account } = { ...options, repo: resolve(options.repo), ...overrides };
  return [
    "sf onboard",
    quoted(repo),
    ...(id === undefined ? [] : ["--id", quoted(id)]),
    ...(account === undefined ? [] : ["--account", quoted(account)]),
  ].join(" ");
}

class Refusal extends Error {
  next: string;
  constructor(message: string, next: string) {
    super(message);
    this.next = next;
  }
}

class CommandFailure extends Error {
  kind: "missing" | "timeout" | "exit";
  constructor(kind: CommandFailure["kind"], message: string) {
    super(message);
    this.kind = kind;
  }
}

async function run(command: string, args: string[], limitMs: number): Promise<string> {
  const running = promisify(execFile)(command, args, { timeout: limitMs, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 });
  running.child.stdin?.end();
  try {
    return (await running).stdout;
  } catch (error) {
    const { code, killed, signal, stderr, message } = error as Error & {
      code?: string | number;
      killed?: boolean;
      signal?: string;
      stderr?: string;
    };
    const shown = `\`${[command, ...args].join(" ")}\``;
    if (code === "ENOENT") throw new CommandFailure("missing", `${command} is not on your PATH`);
    // A child past its output limit is killed too, and has a code of its own.
    if (killed && typeof code !== "string") throw new CommandFailure("timeout", `${shown} did not finish in ${limitMs / 1000} s`);
    const how = typeof code === "number" ? `exited with code ${code}` : signal ? `was ended by ${signal}` : "failed";
    throw new CommandFailure("exit", `${shown} ${how}: ${stderr?.trim() || message}`);
  }
}

/** Without optional locks and fsmonitor, a read leaves the index alone and runs no program of the repository's. */
const git = (args: string[], limitMs: number) => run("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], limitMs);

const TOOLS = [
  { tool: "git", install: "Run `xcode-select --install`" },
  { tool: "claude", install: "Run `npm install -g @anthropic-ai/claude-code`" },
  { tool: "pi", install: "Run `npm install -g @earendil-works/pi-coding-agent`" },
  { tool: "hc", install: "Install hc and put it on your PATH" },
  { tool: "wt", install: "Run `brew install worktrunk`" },
];

/** Node and every tool at once, so that the owner repairs the machine in one pass. */
async function checkMachine(options: Options, limitMs: number) {
  const wanted = readFileSync(new URL("../../../.nvmrc", import.meta.url), "utf8").trim().replace(/^v/, "");
  const major = (version: string) => version.replace(/^v/, "").split(".")[0];
  const found = await Promise.all(
    TOOLS.map(async ({ tool, install }) => {
      try {
        await (tool === "git" ? git(["--version"], limitMs) : run(tool, ["--version"], limitMs));
      } catch (error) {
        if (!(error instanceof CommandFailure)) throw error;
        return { problem: error.message, next: error.kind === "missing" ? install : `Run \`${tool} --version\` and fix what stops it` };
      }
    }),
  );
  if (major(process.version) !== major(wanted))
    found.unshift({
      problem: `Node ${process.version} runs this command, and sf needs Node ${major(wanted)}`,
      next: `Run \`nvm install ${wanted} && nvm use ${wanted}\``,
    });
  const failures = found.filter((failure) => failure !== undefined);
  if (failures.length)
    throw new Refusal(
      failures.map(({ problem }) => problem).join("\n"),
      [...failures.map(({ next }) => next), `Then run \`${retry(options)}\``].join("\n"),
    );
}

/** A Git read that has no reason to fail. */
async function read(options: Options, repo: string, args: string[], limitMs: number) {
  try {
    return await git(["-C", repo, ...args], limitMs);
  } catch (error) {
    if (!(error instanceof CommandFailure)) throw error;
    throw new Refusal(error.message, `Run \`git -C ${quoted(repo)} ${args.join(" ")}\`, fix what it reports, then run \`${retry(options)}\``);
  }
}

/** The main checkout: Git lists it first, from a subfolder and a linked worktree too. */
async function mainCheckout(options: Options, limitMs: number) {
  let listed: string;
  try {
    listed = await git(["-C", options.repo, "worktree", "list", "--porcelain"], limitMs);
  } catch (error) {
    if (!(error instanceof CommandFailure)) throw error;
    throw new Refusal(
      error.message,
      error.kind === "exit"
        ? `Give the folder of a Git repository, or run \`git init ${quoted(resolve(options.repo))}\`, then run \`${retry(options)}\``
        : `Run \`git -C ${quoted(resolve(options.repo))} worktree list\`, fix what it reports, then run \`${retry(options)}\``,
    );
  }
  const record = listed.split("\n\n")[0]!.split("\n");
  const field = (name: string) => record.find((line) => line.startsWith(`${name} `))?.slice(name.length + 1);
  const path = field("worktree")!;
  if (record.includes("bare")) {
    const clone = `${path.replace(/\/?\.git$/, "")}-checkout`;
    throw new Refusal(
      `${path} is a bare repository, and a factory needs a checkout`,
      `Run \`git clone ${quoted(path)} ${quoted(clone)}\`, then run \`${retry(options, { repo: clone })}\``,
    );
  }
  if (/^0+$/.test(field("HEAD") ?? ""))
    throw new Refusal(
      `${path} has no commit yet`,
      `Run \`git -C ${quoted(path)} commit --allow-empty -m 'chore: first commit'\`, then run \`${retry(options)}\``,
    );
  return { repo: realpathSync.native(path), branch: field("branch")?.slice("refs/heads/".length) ?? "detached" };
}

/** Changes are reported, not refused: a later step compares them with the starter. */
async function changes(options: Options, repo: string, limitMs: number) {
  const status = await read(options, repo, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"], limitMs);
  const entries = status.split("\0").filter(Boolean);
  const paths = (changed: (entry: string) => boolean) => entries.filter(changed).map((entry) => entry.slice(3)).sort();
  return {
    staged: paths((entry) => entry[0] !== " " && entry[0] !== "?"),
    dirty: paths((entry) => entry[1] !== " "),
  };
}

export async function onboardPreflight(options: Options): Promise<Preflight> {
  const limitMs = options.limitMs ?? 20_000;
  try {
    await checkMachine(options, limitMs);
    const { repo } = await mainCheckout(options, limitMs);
    return { ok: true, inputs: { repo, folder: basename(repo), ...(await changes(options, repo, limitMs)) } };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { ok: false, problem: error.message, next: error.next };
  }
}
