import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { createClaudeCodeAdapter, stubAdapter } from "@sf/agents";
import {
  HcError,
  type AgentAdapter,
  type FactoryDefinition,
  type FactoryId,
  type HcDriver,
  type HcRunRequest,
  type HcTerminal,
  type Journal,
  type UserConfig,
  type WorkerNeed,
  type WtDriver,
} from "@sf/contracts";
import { factoryId, loadUserConfig } from "@sf/definition";
import { createHcDriver } from "@sf/hc";
import { createJournal, statePaths } from "@sf/journal";
import { wtDriver } from "@sf/wt";

export interface Timing {
  noReportMs: number;
  notStartedMs: number;
  compareMs: number;
  keysWaitMs: number;
  directionMs: number;
}

export interface RuntimeOptions {
  env: NodeJS.ProcessEnv;
  hc?: HcDriver;
  wt?: WtDriver;
  journal?: Journal;
  adapters?: AgentAdapter[];
  /** The tree of a commit, which the wt driver does not give. */
  treeOf?(repo: string, commit: string): Promise<string>;
  timing?: Partial<Timing>;
  log?(message: string): void;
}

const git = promisify(execFile);
const gitTree = async (repo: string, commit: string) =>
  (await git("git", ["-C", repo, "rev-parse", "--verify", "--end-of-options", `${commit}^{tree}`])).stdout.trim();

/**
 * Names the change `commit` makes to the target. It stays the same across a rebase and a squash.
 * `--full-index` puts a binary file's content into it, and `--verbatim` keeps whitespace.
 */
export async function changeId(repo: string, target: string, commit: string): Promise<string> {
  const flags = ["--full-index", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color"];
  const diff = await git("git", ["-C", repo, "diff", ...flags, `${target}...${commit}`, "--"], { maxBuffer: Infinity });
  const patchId = git("git", ["-C", repo, "patch-id", "--verbatim"]);
  patchId.child.stdin!.end(diff.stdout);
  return (await patchId).stdout.split(" ")[0]!;
}

/** The commits of `head` that are in neither `approved` nor the target, one per line. */
export const commitsSince = async (repo: string, target: string, approved: string, head: string) =>
  (await git("git", ["-C", repo, "log", "--format=%h %s", head, `^${approved}`, `^${target}`, "--"])).stdout.trim();

/** Keeps every terminal and lookup to this ledger: item ids restart with a new database. */
function scopedTo(hc: HcDriver, state: string): HcDriver {
  const mine = (labels: Record<string, string>) => ({ ...labels, "sf.state": state });
  return {
    run: (request) => hc.run({ ...request, labels: mine(request.labels) }),
    list: (labels, options) => hc.list(mine(labels), options),
    events: (labels, signal) => hc.events(mine(labels), signal),
    get: (terminal) => hc.get(terminal),
    read: (terminal, lines) => hc.read(terminal, lines),
    sendWhileWorking: (terminal, text) => hc.sendWhileWorking(terminal, text),
    keys: (terminal, keys) => hc.keys(terminal, keys),
    interrupt: (terminal) => hc.interrupt(terminal),
    kill: (terminal) => hc.kill(terminal),
    rm: (terminal) => hc.rm(terminal),
    close: () => hc.close(),
  };
}

/** Runs the calls of one key one after the other. */
function keyedLock() {
  const tails = new Map<string, Promise<unknown>>();
  return <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const turn = (tails.get(key) ?? Promise.resolve()).then(work);
    const tail: Promise<unknown> = turn
      .catch(() => {})
      .then(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
    tails.set(key, tail);
    return turn;
  };
}

export type Context = ReturnType<typeof createContext>;

/** What the effects, the supervisor, and the views share. */
export function createContext(options: RuntimeOptions) {
  const { env } = options;
  const paths = statePaths(env);
  const configDir = env.SF_CONFIG_DIR || join(env.HOME || homedir(), ".config/software-factories");
  // Read on every use, so that a factory registered while the daemon runs is found.
  const config = () => loadUserConfig(configDir);

  /** The registered checkout whose `.factory/factory.yaml` has this id. */
  async function findRepo(user: UserConfig, id: FactoryId): Promise<string | undefined> {
    for (const factory of user.factories) {
      // A checkout that cannot be read now must not hide the ones after it.
      if ((await factoryId(factory.path).catch(() => undefined)) === id) return factory.path;
    }
    return undefined;
  }

  return {
    env,
    paths,
    config,
    hc: scopedTo(options.hc ?? createHcDriver(), resolve(paths.root)),
    wt: options.wt ?? wtDriver,
    journal: options.journal ?? createJournal(paths),
    adapters: options.adapters ?? [createClaudeCodeAdapter(env), stubAdapter],
    treeOf: options.treeOf ?? gitTree,
    timing: {
      noReportMs: 5_000,
      notStartedMs: 30_000,
      compareMs: 60_000,
      keysWaitMs: 1_000,
      directionMs: 2_000,
      ...options.timing,
    } satisfies Timing,
    log: options.log ?? ((message: string) => console.error(`sf runtime: ${message}`)),
    findRepo,
    async repo(id: FactoryId): Promise<string> {
      const found = await findRepo(await config(), id);
      if (!found) throw new Error(`no registered checkout has the factory id ${id}`);
      return found;
    },
    lock: keyedLock(),
    /** Addresses of the workers the daemon ended itself. Their end is not a loss. */
    stopped: new Set<string>(),
    /** Items whose terminals are being removed. */
    cleaning: new Set<string>(),
  };
}

export function adapterFor(context: Context, definition: FactoryDefinition, role: string): AgentAdapter {
  const type = definition.roles[role]!.harness.type;
  const adapter = context.adapters.find((candidate) => candidate.harness === type);
  if (!adapter) throw new Error(`no adapter for harness ${type}`);
  return adapter;
}

/** hc takes 1-32 of a-z 0-9 - _. The front of the name must be what makes it unique. */
export const terminalName = (...parts: (string | number)[]) =>
  parts.join("-").toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 32);

/** After "disconnected" hc may have started the terminal, so it is looked up before a second try. */
export async function startTerminal(
  hc: HcDriver,
  labels: Record<string, string>,
  request: Omit<HcRunRequest, "labels">,
  extra: Record<string, string> = {},
): Promise<HcTerminal> {
  const run = () => hc.run({ ...request, labels: { ...labels, ...extra } });
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof HcError && error.kind === "disconnected")) throw error;
    const [started] = await hc.list(labels, { all: true });
    return started ?? run();
  }
}

/** What a live worker terminal asks of the owner, and the key that names that one prompt. */
export function promptOf(terminal: HcTerminal): { kind: WorkerNeed; key: string } | undefined {
  if (terminal.state !== "live") return undefined;
  const { status, turn, labels } = terminal;
  let kind: WorkerNeed;
  if (status?.state === "blocked") {
    kind = status.kind === "permission" || status.kind === "question" || status.kind === "auth" ? status.kind : "unknown";
  } else if (status?.state === "error") kind = "error";
  else if (turn === 0 && (!status || status.state === "idle")) kind = "not_started";
  else if (status?.state === "idle") kind = "interrupted";
  else return undefined;
  return { kind, key: `${labels["sf.run"]}#${labels["sf.launch"]}/${turn}/${kind}` };
}

export const SCREEN_LINES = 40;
