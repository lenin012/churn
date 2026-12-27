// What `churn onboard` reads before its first write (ADR 0061). Nothing here writes, and no model or network is used.
import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { createClaudeCodeAdapter } from "@churn/agents";
import type { FactoryDefinition, FactoryId, ProjectHome, Side, UserConfig } from "@churn/contracts";
import { checkAccount, commitSource, factoryId, factoryIdProblem, loadUserConfig } from "@churn/definition";
import { assertApart, canonical, HomeError, homeOf, insideRepository } from "./project-home.ts";

export interface OnboardInputs {
  /** The main checkout, whichever folder of the repository was given. */
  repo: string;
  folder: string;
  repository: FactoryDefinition["repository"];
  /** The default branch, which the main checkout is on. */
  target: string;
  id: FactoryId;
  /** A name in the user config. */
  account: string;
  /** The configured side, else the one given. */
  side?: Side;
  /** Where the project home is, or is to be. */
  home: string;
  /** What may stall the commit; none of it refuses. */
  advisories: string[];
  staged: string[];
  dirty: string[];
}

export type Preflight = { ok: true; inputs: OnboardInputs } | { ok: false; problem: string; next: string };

interface Options {
  repo: string;
  id?: string;
  account?: string;
  side?: Side;
  home?: string;
  /** For each command. */
  limitMs?: number;
}

/** One word for the shell, whatever it holds: the owner pastes the command. */
const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** The command to run again, with the options given. */
function retry(options: Options, overrides: Partial<Options> = {}) {
  const { repo, id, account, side, home } = { ...options, repo: resolve(options.repo), ...overrides };
  return [
    "churn onboard",
    quoted(repo),
    ...(id === undefined ? [] : ["--id", quoted(id)]),
    ...(account === undefined ? [] : ["--account", quoted(account)]),
    ...(side === undefined ? [] : ["--side", quoted(side)]),
    ...(home === undefined ? [] : ["--home", quoted(resolve(home))]),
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
  /** The exit code, when the command exited with one. */
  code: number | undefined;
  constructor(kind: CommandFailure["kind"], message: string, code?: number) {
    super(message);
    this.kind = kind;
    this.code = code;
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
    throw new CommandFailure("exit", `${shown} ${how}: ${stderr?.trim() || message}`, typeof code === "number" ? code : undefined);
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
      problem: `Node ${process.version} runs this command, and churn needs Node ${major(wanted)}`,
      next: `Run \`nvm install ${wanted} && nvm use ${wanted}\``,
    });
  const failures = found.filter((failure) => failure !== undefined);
  if (failures.length)
    throw new Refusal(
      failures.map(({ problem }) => problem).join("\n"),
      [...failures.map(({ next }) => next), `Then run \`${retry(options)}\``].join("\n"),
    );
}

/** A word as it is where the shell allows, else quoted. */
const word = (text: string) => (/^[\w./=-]+$/.test(text) ? text : quoted(text));

/** A Git read that has no reason to fail, but for the exit code that says there is nothing to find. */
async function read(options: Options, repo: string, args: string[], limitMs: number, absent?: number) {
  try {
    return await git(["-C", repo, ...args], limitMs);
  } catch (error) {
    if (!(error instanceof CommandFailure)) throw error;
    if (absent !== undefined && error.code === absent) return "";
    throw new Refusal(
      error.message,
      `Run \`git -C ${quoted(repo)} ${args.map(word).join(" ")}\`, fix what it reports, then run \`${retry(options)}\``,
    );
  }
}

const lines = (text: string) => text.split("\n").filter(Boolean);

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
  // No branch when detached.
  return { repo: realpathSync.native(path), branch: field("branch")?.slice("refs/heads/".length) };
}

/** The owner and name in a remote's URL, if it is one of a server. A URL may hold credentials: never show it. */
function identity(url: string): OnboardInputs["repository"] | undefined {
  let path: string | undefined;
  if (url.includes("://")) {
    if (/^(https?|ssh|git):\/\//i.test(url) && URL.canParse(url)) path = new URL(url).pathname;
  } else path = /^(?:[^@/]+@)?[^/:]+:(?!:)(.*)$/.exec(url)?.[1];
  const bare = path?.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  const [, owner, name] = /^(.*[^/])\/+([^/]+)$/.exec(bare ?? "") ?? [];
  return owner && name ? { owner, name } : undefined;
}

/** `origin`, else the only remote with a usable URL, else a local name. */
async function remotes(options: Options, repo: string, limitMs: number) {
  const names = lines(await read(options, repo, ["remote"], limitMs));
  const usable = [];
  for (const remote of names) {
    const repository = identity((await read(options, repo, ["remote", "get-url", remote], limitMs)).trim());
    if (repository) usable.push({ remote, repository });
  }
  const chosen = usable.find(({ remote }) => remote === "origin") ?? (usable.length === 1 ? usable[0] : undefined);
  return {
    names,
    /** The remote whose HEAD names the default branch. */
    head: names.includes("origin") ? "origin" : chosen?.remote,
    repository: chosen?.repository ?? { owner: "local", name: basename(repo) },
  };
}

/** Read with Git alone: `wt config state default-branch get` may write what it finds. */
async function defaultBranch(
  options: Options,
  repo: string,
  { names, head }: { names: string[]; head: string | undefined },
  current: string | undefined,
  limitMs: number,
) {
  const config = async (key: string) => (await read(options, repo, ["config", "--get", key], limitMs, 1)).trim();
  const set = await config("worktrunk.default-branch");
  if (set) return set;
  if (head !== undefined) {
    const ref = await read(options, repo, ["symbolic-ref", "--quiet", `refs/remotes/${head}/HEAD`], limitMs, 1);
    if (ref) return ref.trim().slice(`refs/remotes/${head}/`.length);
  }
  if (!names.length) {
    const branches = lines(await read(options, repo, ["for-each-ref", "--format=%(refname)", "refs/heads"], limitMs)).map((ref) =>
      ref.slice("refs/heads/".length),
    );
    if (branches.length === 1) return branches[0]!;
    const found = [await config("init.defaultBranch"), "main", "master"].find((branch) => branches.includes(branch));
    if (found) return found;
  }
  const at = `git -C ${quoted(repo)}`;
  const ask = head === undefined ? [] : [`Run \`${at} remote set-head ${word(head)} --auto\`, or`];
  throw new Refusal(
    `The default branch of ${repo} is not known`,
    [
      ...ask,
      `Run \`${at} config worktrunk.default-branch ${current === undefined ? "<branch>" : word(current)}\``,
      `Then run \`${retry(options)}\``,
    ].join("\n"),
  );
}

/** The default branch as `onboard` finds it, or nothing where Git does not say. */
export async function knownDefaultBranch(repo: string, limitMs = 20_000): Promise<string | undefined> {
  const options = { repo };
  try {
    return await defaultBranch(options, repo, await remotes(options, repo, limitMs), undefined, limitMs);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return undefined;
  }
}

async function userConfig(options: Options) {
  const dir = resolve(process.env.CHURN_CONFIG_DIR || join(homedir(), ".config/churn"));
  const path = join(dir, "config.yaml");
  try {
    return { path, config: await loadUserConfig(dir) };
  } catch (error) {
    const { message } = error as Error;
    throw new Refusal(message.startsWith(path) ? message : `${path}: ${message}`, `Fix ${quoted(path)}, then run \`${retry(options)}\``);
  }
}

const ID = /^[a-z][a-z0-9]{0,7}$/;

/** The home the owner has registered for the checkout, if any. */
function registeredHome(options: Options, config: UserConfig, repo: string) {
  try {
    return homeOf(config, repo);
  } catch (error) {
    if (!(error instanceof HomeError)) throw error;
    throw new Refusal(error.reason, `${error.remedy}. Then run \`${retry(options)}\``);
  }
}

/** A factory in the checkout, committed or not, is moved into a home, not replaced by a starter. */
async function refuseCheckoutFactory(options: Options, repo: string, limitMs: number) {
  const committed = await read(options, repo, ["ls-tree", "--name-only", "HEAD", "--", ".factory"], limitMs);
  if (!committed && !lstatSync(join(repo, ".factory"), { throwIfNoEntry: false })) return;
  const home = options.home === undefined ? "" : ` --home ${quoted(resolve(options.home))}`;
  throw new Refusal(
    `${repo} has a .factory/, and no project home`,
    `Run \`churn home migrate ${quoted(repo)}${home}\``,
  );
}

/** The id given, else the one the registered home declares, else one made from the name; no other factory may have it. */
async function chooseId(
  options: Options,
  config: UserConfig,
  repo: string,
  name: string,
  home: ProjectHome | undefined,
): Promise<FactoryId> {
  const id =
    options.id ??
    // A factory.yaml that cannot be read declares no id.
    (home && (await factoryId(commitSource(home.path, home.commit)).catch(() => undefined))) ??
    name.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^[0-9]+/, "").slice(0, 8);
  const another = (value: string) => `Run \`${retry(options, { id: undefined })} --id ${value}\``;
  if (!ID.test(id))
    throw new Refusal(
      `"${id}" is no factory id: it is a lower-case letter, then at most 7 lower-case letters or digits`,
      another("<id>"),
    );
  // This checkout may be registered under another path to it.
  const others = config.factories.filter(({ path }) => {
    try {
      return realpathSync.native(path) !== repo;
    } catch {
      return true;
    }
  });
  const problem = await factoryIdProblem({ ...config, factories: others }, repo, id);
  if (problem) throw new Refusal(problem.message, another("<another id>"));
  return id;
}

/** The account given, else the only one that may run in the checkout. No secret is read. */
function chooseAccount(options: Options, { path, config }: { path: string; config: UserConfig }, repo: string) {
  const eligible = Object.keys(config.accounts)
    .filter((name) => !checkAccount(config, name, repo))
    .sort();
  const problem = options.account === undefined ? undefined : checkAccount(config, options.account, repo);
  if (options.account !== undefined && !problem) return options.account;
  if (options.account === undefined && eligible.length === 1) return eligible[0]!;

  // With a side, a repository outside every tree is outside for every account.
  const names = Object.keys(config.accounts);
  const outside = options.account === undefined
    ? names.map((name) => checkAccount(config, name, repo)).find((found) => found?.kind === "outside_trees")
    : problem?.kind === "outside_trees" ? problem : undefined;
  if (outside) {
    const account = options.account ?? (names.length === 1 ? names[0]! : "<account>");
    // The parent, because worktrees are made beside the checkout.
    throw new Refusal(
      outside.reason,
      [
        `Add this under \`trees:\` in ${quoted(path)}:`,
        `  - path: ${JSON.stringify(dirname(repo))}`,
        `    accounts: [${account}]`,
        `Then run \`${retry(options)}\``,
      ].join("\n"),
    );
  }

  const next = eligible.length
    ? eligible.map((account) => `Run \`${retry(options, { account })}\``).join("\n")
    : `Add an account under \`accounts:\` (for example \`personal: {}\`) in ${quoted(path)}, or allow one in a matching \`trees:\` entry, then run \`${retry(options)}\``;
  const message =
    problem?.message ??
    (eligible.length
      ? `More than one account may run in ${repo}: ${eligible.join(", ")}`
      : `No account in ${path} may run in ${repo}`);
  throw new Refusal(message, next);
}

/** A worker cannot answer the trust dialog, so the owner does it first, on the account's own config folder. */
async function checkTrust(options: Options, config: UserConfig, name: string, repo: string) {
  const account = config.accounts[name]!;
  if ((await createClaudeCodeAdapter().isTrusted(repo, account)) === true) return;
  // Of the account's variables only this one moves the trust file; the others may hold credentials.
  const dir = account.env.CLAUDE_CONFIG_DIR;
  const env = dir ? `CLAUDE_CONFIG_DIR=${quoted(dir)} ` : process.env.CLAUDE_CONFIG_DIR === undefined ? "" : "env -u CLAUDE_CONFIG_DIR ";
  throw new Refusal(
    `${repo} is not trusted by Claude Code for the account ${name}, or its trust file is missing or unreadable`,
    `Run \`cd ${quoted(repo)} && ${env}claude\`, accept the trust dialog, exit, then run \`${retry(options)}\``,
  );
}

/** The registered home, else the one given, else the default one; a new one must lie apart from everything else. */
function chooseHome(
  options: Options,
  { path, config }: { path: string; config: UserConfig },
  repo: string,
  id: FactoryId,
  registered: ProjectHome | undefined,
): string {
  const given = options.home === undefined ? undefined : canonical(resolve(options.home));
  if (registered) {
    if (given === undefined || given === registered.path) return registered.path;
    throw new Refusal(
      `${repo} has the project home ${registered.path} already`,
      `Run \`${retry(options, { home: undefined })}\``,
    );
  }
  const at = given ?? canonical(join(dirname(path), "homes", id));
  const another = `Give another folder: \`${retry(options, { home: undefined })} --home <path>\``;
  try {
    assertApart(at, repo, another);
  } catch (error) {
    if (!(error instanceof HomeError)) throw error;
    throw new Refusal(error.reason, another);
  }
  if (config.factories.some((entry) => entry.home && canonical(entry.home.path) === at))
    throw new Refusal(`${at} is the home of another checkout`, another);
  if (insideRepository(at)) throw new Refusal(`${at} is inside another Git repository`, another);
  return at;
}

/**
 * What may stall the commit of the home, which need not exist yet: Git then reads the global config. Neither signing nor
 * a hook is run or turned off, and a failed look says nothing.
 */
async function commitAdvisories(home: string, limitMs: number) {
  let existing = home;
  while (!existsSync(existing)) existing = dirname(existing);
  const look = async (args: string[]) => {
    try {
      return (await git(["-C", existing, ...args], limitMs)).replace(/\n$/, "");
    } catch (error) {
      if (!(error instanceof CommandFailure)) throw error;
      return "";
    }
  };
  const advisories = [];
  if ((await look(["config", "--type=bool", "--get", "commit.gpgsign"])) === "true")
    advisories.push("commit.gpgsign is true: signing can prompt or stall within the commit's 2-minute limit");

  let dir = await look(["rev-parse", "--path-format=absolute", "--git-path", "hooks"]);
  if (!dir) {
    // No repository yet, where a relative path would be in the home.
    const set = await look(["config", "--type=path", "--get", "core.hooksPath"]);
    if (set) dir = resolve(home, set);
  }
  const executable = (name: string) => {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return statSync(join(dir, name)).isFile();
    } catch {
      return false;
    }
  };
  let names: string[] = [];
  try {
    if (dir) names = readdirSync(dir);
  } catch {
    // No hooks folder.
  }
  const hooks = names.filter((name) => !name.endsWith(".sample") && executable(name)).sort();
  if (hooks.length) advisories.push(`Slow or interactive hooks may stall commits; ${dir} holds: ${hooks.join(", ")}`);
  return advisories;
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
    const { repo, branch } = await mainCheckout(options, limitMs);
    const found = await remotes(options, repo, limitMs);
    const target = await defaultBranch(options, repo, found, branch, limitMs);
    if (branch !== target)
      throw new Refusal(
        branch === undefined ? `${repo} has a detached HEAD, not ${target}` : `${repo} is on ${branch}, not ${target}`,
        `Run \`git -C ${quoted(repo)} switch ${quoted(target)} && ${retry(options)}\``,
      );
    const { repository } = found;
    const user = await userConfig(options);
    const declared = user.config.side;
    if (options.side !== undefined && declared !== undefined && declared !== options.side)
      throw new Refusal(
        `${user.path} declares the side ${declared}, not ${options.side}`,
        `Run \`${retry(options, { side: undefined })}\``,
      );
    const side = declared ?? options.side;
    const config = side === undefined ? user.config : { ...user.config, side };
    const registered = registeredHome(options, config, repo);
    if (!registered) await refuseCheckoutFactory(options, repo, limitMs);
    const id = await chooseId(options, config, repo, repository.name, registered);
    const account = chooseAccount(options, { path: user.path, config }, repo);
    await checkTrust(options, config, account, repo);
    const home = chooseHome(options, { path: user.path, config }, repo, id, registered);
    const advisories = await commitAdvisories(home, limitMs);
    return {
      ok: true,
      inputs: {
        repo,
        folder: basename(repo),
        repository,
        target,
        id,
        account,
        ...(side === undefined ? {} : { side }),
        home,
        advisories,
        ...(await changes(options, repo, limitMs)),
      },
    };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { ok: false, problem: error.message, next: error.next };
  }
}
