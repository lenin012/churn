// `churn onboard` (ADR 0061): `inspect` says what is still to do and writes nothing; `onboard` does it.
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gatewayToken } from "@churn/agents";
import type { Side, UserConfig } from "@churn/contracts";
import { declareSide, homeSource, loadDefinition, loadUserConfig, registerHome } from "@churn/definition";
import { statePaths } from "@churn/journal";
import { refusalLine, refusedRepos } from "./admission.ts";
import { lock, migrations } from "./db.ts";
import { type OnboardInputs, onboardPreflight } from "./onboard-preflight.ts";
import { renderStarter, type StarterModels } from "./onboard-starter.ts";
import { order } from "./order.ts";
import { assertPi, piSignIn, workPiModels, workProblem } from "./pi.ts";
import { approveCommand, homeOf, sourceFor } from "./project-home.ts";
import { mainCheckout } from "./start.ts";

const SLUG = "adapt-the-factory";
const TITLE = "Adapt the factory to this repository";
const watch = (repo: string) =>
  `Watch it with \`churn roster --json\`
When the order is done, review and approve its patch with \`${approveCommand(repo)}\``;

export type Inspection =
  | ({
      ok: true;
      inputs: OnboardInputs;
      /** The starter's files by their path in the project home. */
      files: Record<string, string>;
      orderId: string;
    } & Record<"create" | "commit" | "declare" | "register" | "handIn", boolean>) // What is still to do.
  | { ok: false; problem: string; next: string };

class Refusal extends Error {
  /** What the owner does before running the command again. */
  action: string;
  constructor(message: string, action: string) {
    super(message);
    this.action = action;
  }
}

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** As in the preflight: a read leaves the index alone and runs no program of the repository's. */
const git = (repo: string, args: string[], input = "") =>
  execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", repo, ...args], {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 20_000,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024 * 1024,
  });

const records = (text: string) => text.split("\0").filter(Boolean);

/**
 * What an unregistered home has of the starter. It may be missing or empty, or hold exactly the starter, with no commit or
 * with the one commit of it; anything else is refused. No link is followed.
 */
function homeState(home: string, files: Record<string, string>): { present: boolean; committed: boolean } {
  const refuse = (wrong: string[]) =>
    new Refusal(
      `${home} is not the starter:\n${wrong.join("\n")}`,
      `Save what you want to keep and move ${quoted(home)} away, or give another with --home`,
    );
  const stat = lstatSync(home, { throwIfNoEntry: false });
  if (!stat) return { present: false, committed: false };
  if (!stat.isDirectory()) throw refuse([`${home} is not a folder`]);
  const names = readdirSync(home);
  if (!names.length) return { present: false, committed: false };

  const found = new Set<string>();
  const wrong: string[] = [];
  const walk = (path: string) => {
    const full = join(home, path);
    const entry = lstatSync(full);
    if (entry.isDirectory()) {
      const inside = readdirSync(full).sort();
      if (!inside.length) wrong.push(`${path} is an empty folder`);
      for (const name of inside) walk(`${path}/${name}`);
      return;
    }
    found.add(path);
    if (!entry.isFile()) wrong.push(`${path} is ${entry.isSymbolicLink() ? "a symbolic link" : "not a normal file"}`);
    else if (!Object.hasOwn(files, path)) wrong.push(`${path} is not a file of the starter`);
    else if (!readFileSync(full).equals(Buffer.from(files[path]!))) wrong.push(`${path} differs from the starter`);
  };
  const repository = lstatSync(join(home, ".git"), { throwIfNoEntry: false })?.isDirectory() ?? false;
  for (const name of names.sort()) if (name !== ".git" || !repository) walk(name);
  wrong.push(...Object.keys(files).filter((file) => !found.has(file)).map((file) => `${file} is missing`));
  if (wrong.length) throw refuse(wrong);

  const commits = repository ? git(home, ["rev-list", "--all", "--parents"]).split("\n").filter(Boolean) : [];
  if (!commits.length) return { present: true, committed: false };
  // One line of one word: a single commit, with no parent.
  if (commits.length > 1 || commits[0] !== git(home, ["rev-parse", "HEAD"]).trim())
    throw refuse(["it has more commits than the one of the starter"]);
  const tracked = records(git(home, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", "HEAD"]));
  const committed = [...new Set([...tracked, ...Object.keys(files)])].filter(
    (file) => !tracked.includes(file) || git(home, ["cat-file", "blob", `HEAD:${file}`]) !== files[file],
  );
  if (committed.length) throw refuse(committed.map((file) => `the commit does not hold ${file} as the starter has it`));
  return { present: true, committed: true };
}

type Row = { id: string; repo: string; slug: string };

/**
 * The orders with the exact id or the slug, and whether the database has records of the repository. It opens read-only,
 * and as immutable when there is no log to read, so that no file appears beside it.
 */
function lookUp(path: string, repo: string, orderId: string): { rows: Row[]; own: boolean } {
  const none = { rows: [], own: false };
  try {
    if (!statSync(path, { throwIfNoEntry: false })) return none;
    const url = pathToFileURL(path);
    if (!statSync(`${path}-wal`, { throwIfNoEntry: false })) url.search = "immutable=1";
    const db = new DatabaseSync(url, { readOnly: true, timeout: 5_000 });
    try {
      const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((t) => t.name));
      if (!tables.size) return none;
      if (!tables.has("schema_version")) throw new Error("it is not a factory database");
      const version = Number(db.prepare("SELECT version FROM schema_version").get()?.version ?? 0);
      if (version > migrations.length) throw new Error(`it has schema version ${version}, newer than this churn`);
      // An older store lacks the later tables until churn migrates it.
      const has = (table: string) =>
        tables.has(table) && db.prepare(`SELECT 1 FROM ${table} WHERE repo = ?`).get(repo) !== undefined;
      const rows = tables.has("orders")
        ? db.prepare("SELECT order_id AS id, repo, slug FROM orders WHERE order_id = ? OR slug = ?").all(orderId, SLUG)
        : [];
      return { rows: rows as unknown as Row[], own: has("orders") || has("requests") };
    } finally {
      db.close();
    }
  } catch (error) {
    const problem = `${path} cannot be read: ${(error as Error).message}`;
    throw new Refusal(problem, "Repair it, or update churn if the database is newer");
  }
}

/** Whether the first order is still to hand in. Intake picks the database as `pathsForNew` does. */
function toHandIn(repo: string, id: string, orderId: string): boolean {
  const topPath = statePaths(process.env).db;
  const projectPath = statePaths(process.env, id).db;
  const top = lookUp(topPath, repo, orderId);
  const project = lookUp(projectPath, repo, orderId);

  const exact = [...top.rows, ...project.rows].filter((row) => row.id === orderId);
  const stranger = exact.find((row) => row.repo !== repo);
  if (stranger)
    throw new Refusal(
      `A database has the order ${orderId} for another repository, ${stranger.repo}`,
      "Give this factory another id with --id",
    );
  if (exact.length) return false;

  const [path, intake] = top.own ? [topPath, top] : [projectPath, project];
  const other = intake.rows.find((row) => row.slug === SLUG);
  if (other)
    throw new Refusal(
      `${path} has the order ${other.id} of ${other.repo} with the slug ${SLUG}, so the new order would get another name`,
      `Give this factory the id of that order with --id if it is this factory's, else move that database's records away`,
    );
  return true;
}

interface Options {
  repo: string;
  id?: string;
  account?: string;
  side?: Side;
  home?: string;
  yes?: boolean;
}

/** The command to run again, with these options. */
const again = ({ repo, id, account, side, home }: Options) =>
  [
    "churn onboard",
    quoted(repo),
    ...(id === undefined ? [] : ["--id", quoted(id)]),
    ...(account === undefined ? [] : ["--account", quoted(account)]),
    ...(side === undefined ? [] : ["--side", quoted(side)]),
    ...(home === undefined ? [] : ["--home", quoted(resolve(home))]),
  ].join(" ");

/** The plan without the changes in the checkout, which onboarding leaves alone. */
const comparable = (plan: Plan) => JSON.stringify({ ...plan, inputs: { ...plan.inputs, staged: [], dirty: [] } });

type Plan = Extract<Inspection, { ok: true }>;

async function planOf(options: Options): Promise<Plan> {
  const found = await inspect(options);
  if (!found.ok) throw new Error(`${found.problem}\n${found.next}`);
  return found;
}

function summary({ inputs, create, commit, declare, register, handIn }: Plan) {
  const { repo, target, id, account, side, repository, home, advisories } = inputs;
  const effects = [
    create && "create the project home with the starter",
    commit && "commit the starter in the project home",
    declare && `declare this installation's side: ${side}`,
    register && "register the factory with its project home",
    handIn && `hand in the order "${TITLE}"`,
  ].filter(Boolean);
  return [
    `Checkout: ${repo}, which is not written to`,
    `Project home: ${home}`,
    `Branch: ${target}`,
    `Id: ${id}`,
    `Account: ${account}`,
    `Repository: ${repository.owner}/${repository.name}`,
    ...advisories.map((advisory) => `Advisory: ${advisory}`),
    "To do:",
    ...effects.map((effect) => `  - ${effect}`),
    "Nothing is pushed.",
  ].join("\n");
}

/** One reader for every question: closing one would lose the piped lines that it has already read. */
export function questions() {
  let reader: Interface | undefined;
  let lines: AsyncIterator<string> | undefined;
  return {
    /** The answer, or nothing at the end of the input. */
    async ask(question: string): Promise<string | undefined> {
      if (!lines) {
        reader = createInterface({ input: process.stdin });
        lines = reader[Symbol.asyncIterator]();
      }
      process.stdout.write(question);
      const { value, done } = await lines.next();
      return done ? undefined : value.trim();
    },
    close: () => reader?.close(),
  };
}

/**
 * Plans, and asks what `--yes` would answer: in a terminal the side of an installation that declares none, then whether
 * to go on. Gives no plan when there is nothing to do or the owner declines.
 */
async function agreed(options: Options): Promise<Plan | undefined> {
  const input = questions();
  try {
    let plan = await planOf(options);
    const { create, commit, declare, register, handIn } = plan;
    if (!create && !commit && !declare && !register && !handIn) {
      console.log(`No changes: ${plan.orderId}\n${watch(plan.inputs.repo)}`);
      return;
    }
    let chosen = options;
    // Piped input answers only whether to go on, and goes on without a side.
    if (!options.yes && process.stdin.isTTY && plan.inputs.side === undefined) {
      const answer = await input.ask("Side of this installation (work or personal, or empty to go on without one): ");
      if (answer === undefined) return void console.log("Nothing was changed");
      if (answer === "work" || answer === "personal") {
        chosen = { ...options, side: answer };
        plan = await planOf(chosen);
      } else if (answer) throw new Error(`"${answer}" is no side: answer work or personal. Nothing was changed`);
    }
    console.log(summary(plan));
    if (!options.yes) {
      const answer = await input.ask("Proceed? [y/N] ");
      if (!["y", "yes"].includes(answer?.toLowerCase() ?? "")) return void console.log("Nothing was changed");
      const { repo, id, account, side } = plan.inputs;
      if (comparable(await planOf({ repo, id, account, side, home: chosen.home })) !== comparable(plan))
        throw new Error("The repository or the factory's records changed since the summary. Nothing was changed; run it again");
    }
    return plan;
  } finally {
    input.close();
  }
}

/** A commit with the repository's signing and hooks, stopped with all that it started if it passes its limit. */
export function commitGit(repo: string, args: string[]): Promise<void> {
  const limitMs = Number(process.env.CHURN_COMMIT_LIMIT_MS) || 120_000;
  return new Promise((done, fail) => {
    const child = spawn("git", ["-C", repo, ...args], { stdio: ["ignore", "pipe", "pipe"], detached: true });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    const signalGroup = (signal: NodeJS.Signals) => {
      try {
        process.kill(-child.pid!, signal);
      } catch {
        // The group has ended.
      }
    };
    // A signal to this process's group no longer reaches the command.
    const abandon = () => {
      signalGroup("SIGTERM");
      process.exit(1);
    };
    const signals = ["SIGHUP", "SIGTERM", "SIGINT"] as const;
    for (const signal of signals) process.on(signal, abandon);
    let timedOut = false;
    let timer = setTimeout(() => {
      timedOut = true;
      // SIGTERM first, so that git can remove its lock files.
      signalGroup("SIGTERM");
      timer = setTimeout(() => {
        signalGroup("SIGKILL");
        child.stdout.destroy();
        child.stderr.destroy();
      }, 1_000);
    }, limitMs);
    const cleanup = () => {
      for (const signal of signals) process.off(signal, abandon);
      if (!timedOut) clearTimeout(timer);
    };
    child.on("error", (error) => {
      cleanup();
      fail(error);
    });
    child.on("close", (code) => {
      cleanup();
      if (timedOut) fail(new Error(`it passed its time limit of ${limitMs / 1000} seconds; a signing prompt may have waited`));
      else if (code === 0) done();
      else fail(new Error(output.trim() || `git exited with code ${code}`));
    });
  });
}

/** Made beside its place and renamed into it, so that a killed run leaves no part of a home. */
function createHome(home: string, files: Record<string, string>) {
  mkdirSync(dirname(home), { recursive: true });
  const made = mkdtempSync(join(dirname(home), ".new-home-"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(made, file)), { recursive: true });
    writeFileSync(join(made, file), text);
  }
  git(made, ["init", "-q", "-b", "main"]);
  renameSync(made, home);
}

/** Commits the starter in the home, and stops if a hook made the commit anything else than that. */
async function commitStarter(home: string, files: Record<string, string>, retry: string) {
  const paths = Object.keys(files).sort();
  // Nothing of the owner's Git setup leaves a file out or rewrites one.
  const exact = ["-c", "core.autocrlf=false"];
  try {
    // A copy of the starter made by hand may have no repository.
    if (!existsSync(join(home, ".git"))) await commitGit(home, ["init", "-q", "-b", "main"]);
    await commitGit(home, [...exact, "add", "-f", "--", ...paths]);
    await commitGit(home, [...exact, "commit", "-m", "chore: add the factory starter", "--", ...paths]);
  } catch (error) {
    throw new Error(`Git could not commit the starter:\n${(error as Error).message}\nFix that, then run \`${retry}\``);
  }
  let wrong: string;
  try {
    if (homeState(home, files).committed) return;
    wrong = "there is no commit";
  } catch (error) {
    wrong = (error as Error).message;
  }
  throw new Error(
    `The commit in ${home} did not leave exactly the starter: ${wrong}\n` +
      "Nothing was registered or handed in, and the commit was not reset: look at it and at your Git hooks",
  );
}

/** Registers the one commit of the home as the approved one, if it loads. */
async function register(repo: string, home: string) {
  const commit = git(home, ["rev-parse", "HEAD"]).trim();
  const loaded = await loadDefinition(homeSource(repo, home, commit));
  for (const problem of loaded.problems)
    console.error(`${problem.level}: .factory/${problem.file}${problem.path}: ${problem.message}`);
  if (!loaded.ok) throw new Error("The factory definition does not load");
  git(home, ["update-ref", `refs/churn/approved/${commit}`, commit]);
  const configDir = process.env.CHURN_CONFIG_DIR!;
  const entry = entryOf(await loadUserConfig(configDir), repo);
  await registerHome(configDir, entry?.path ?? repo, { path: home, commit });
}

/** The checkout's entry in the config, which may name it by another path. */
const entryOf = (config: UserConfig, repo: string) =>
  config.factories.find(({ path }) => existsSync(path) && realpathSync.native(path) === repo);

export async function onboard(options: Options): Promise<void> {
  const plan = await agreed(options);
  if (!plan) return;
  const { repo, id, account, side, home } = plan.inputs;
  const resolved = { repo, id, account, side, home: options.home };

  if (side === "work") {
    // Read once before anything is written, and dropped.
    try {
      gatewayToken(await loadUserConfig(process.env.CHURN_CONFIG_DIR!), account);
    } catch (error) {
      throw new Error(`${(error as Error).message}\nRepair that, then run \`${again(resolved)}\``);
    }
  }
  if (plan.create) createHome(home, plan.files);
  if (plan.commit) await commitStarter(home, plan.files, again(resolved));

  // One onboarding at a time declares the side, registers and hands in.
  const unlock = lock(join(statePaths(process.env).top, "onboard.lock"));
  try {
    const todo = await planOf(resolved);
    if (todo.declare) await declareSide(process.env.CHURN_CONFIG_DIR!, side!);
    if (todo.register) await register(repo, home);
    // Looked up again right before intake, which would give a taken slug a suffix.
    if ((await planOf(resolved)).handIn) {
      const goalFile = fileURLToPath(new URL("../assets/adapt-home.md", import.meta.url));
      await order({ title: TITLE, goalFile, repo, slug: SLUG, direct: false, homePatch: true });
      if ((await planOf(resolved)).handIn) throw new Error(`The order ${plan.orderId} is not in the factory's records`);
    }
  } finally {
    unlock();
  }
  console.log(`${plan.orderId}\n${watch(plan.inputs.repo)}`);
}

export async function inspect(options: Omit<Options, "yes">): Promise<Inspection> {
  const preflight = await onboardPreflight(options);
  if (!preflight.ok) return preflight;
  const { inputs } = preflight;
  const { repo, id, account, side, repository, target, home } = inputs;
  try {
    const config = await loadUserConfig(resolve(process.env.CHURN_CONFIG_DIR || join(homedir(), ".config/churn")));
    // As the config will be once the side is declared.
    const prospective = side === undefined ? config : { ...config, side };
    const work = prospective.side === "work";
    // A registered home is the owner's, and may have moved on from the starter.
    const registered = homeOf(config, repo) !== undefined;
    let models: StarterModels | undefined;
    if (work && !registered) {
      const problem = workProblem(prospective, account);
      if (problem) throw new Refusal(problem, "Repair that");
      models = workPiModels(prospective, account);
    }
    const files = await renderStarter({ id, account, ...repository, target }, models);
    const state = registered ? { present: true, committed: true } : homeState(home, files);
    const orderId = `${id}/${SLUG}`;
    const handIn = toHandIn(mainCheckout(repo), id, orderId);
    const declare = side !== config.side;
    if (work) {
      // The home's own models count, whatever the account names. Without a home, `workProblem` has looked.
      if (registered && (declare || handIn)) {
        const loaded = await loadDefinition(sourceFor(prospective, repo).source);
        if (!loaded.ok) {
          const problems = loaded.problems.map((p) => `.factory/${p.file}${p.path}: ${p.message}`).join("\n");
          throw new Refusal(problems, "Repair the project home");
        }
        try {
          assertPi(prospective, loaded.definition);
        } catch (error) {
          throw new Refusal((error as Error).message, "Repair that");
        }
      }
    } else if (handIn) {
      // The hand-in starts pi, so its sign-in is asked for before anything is written.
      try {
        piSignIn(prospective, account);
      } catch (error) {
        throw new Refusal((error as Error).message, "Set up that sign-in");
      }
    }
    const refused = declare ? (await refusedRepos(prospective, [])).filter((refusal) => refusal.repo !== repo) : [];
    const advisories = [...inputs.advisories, ...refused.map((refusal) => `The side refuses ${refusalLine(refusal)}`)];
    return {
      ok: true,
      inputs: { ...inputs, advisories },
      files,
      orderId,
      create: !state.present,
      commit: !state.committed,
      declare,
      register: !registered,
      handIn,
    };
  } catch (error) {
    const action = error instanceof Refusal ? error.action : "Fix what stopped the inspection";
    const command = again({ ...options, repo: resolve(options.repo) });
    return { ok: false, problem: (error as Error).message, next: `${action}, then run \`${command}\`` };
  }
}
