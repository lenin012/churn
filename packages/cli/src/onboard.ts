// `churn onboard` (ADR 0061): `inspect` says what is still to do and writes nothing; `onboard` does it.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { directorySource, loadDefinition, loadUserConfig, registerFactory } from "@churn/definition";
import { statePaths } from "@churn/journal";
import { lock, migrations } from "./db.ts";
import { type OnboardInputs, onboardPreflight } from "./onboard-preflight.ts";
import { renderStarter } from "./onboard-starter.ts";
import { order } from "./order.ts";
import { mainCheckout } from "./start.ts";

const SLUG = "adapt-the-factory";
const TITLE = "Adapt the factory to this repository";
const WATCH = "Watch it with `churn roster --json`";

export type Inspection =
  | ({
      ok: true;
      inputs: OnboardInputs;
      /** The starter's files by their path from the repository root. */
      files: Record<string, string>;
      head: string;
      orderId: string;
    } & Record<"write" | "commit" | "register" | "handIn", boolean>) // What is still to do.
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

/** Whether `.factory` is on disk. If it is, it must be the starter and nothing else: no link is followed. */
function onDisk(repo: string, files: Record<string, string>): boolean {
  if (!lstatSync(join(repo, ".factory"), { throwIfNoEntry: false })) return false;
  const found = new Set<string>();
  const wrong: string[] = [];
  const walk = (path: string) => {
    const full = join(repo, path);
    const stat = lstatSync(full);
    if (stat.isDirectory()) {
      const names = readdirSync(full).sort();
      if (!names.length) wrong.push(`${path} is an empty folder`);
      for (const name of names) walk(`${path}/${name}`);
      return;
    }
    found.add(path);
    if (!stat.isFile()) wrong.push(`${path} is ${stat.isSymbolicLink() ? "a symbolic link" : "not a normal file"}`);
    else if (!Object.hasOwn(files, path)) wrong.push(`${path} is not a file of the starter`);
    else if (!readFileSync(full).equals(Buffer.from(files[path]!))) wrong.push(`${path} differs from the starter`);
  };
  walk(".factory");
  wrong.push(...Object.keys(files).filter((file) => !found.has(file)).map((file) => `${file} is missing`));
  if (wrong.length)
    throw new Refusal(
      `${join(repo, ".factory")} is not the starter:\n${wrong.join("\n")}`,
      `Save what you want to keep, move ${quoted(join(repo, ".factory"))} out of the repository`,
    );
  return true;
}

/**
 * Whether HEAD has the starter. Any change is refused, but for the starter's files that the bootstrap commit is still to
 * take, so what HEAD tracks is what `onDisk` compared.
 */
function committed(repo: string, files: Record<string, string>, present: boolean): boolean {
  const tracked = records(git(repo, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", "HEAD", "--", ".factory"]));
  const changed = records(
    git(repo, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=none"]),
  ).filter(
    (entry) => tracked.length || !(["??", "A "].includes(entry.slice(0, 2)) && Object.hasOwn(files, entry.slice(3))),
  );
  if (changed.length)
    throw new Refusal(
      `${repo} has changes:\n${changed.join("\n")}`,
      `Commit or remove them (see \`git -C ${quoted(repo)} status\`)`,
    );
  if (tracked.length && (!present || Object.keys(files).some((file) => !tracked.includes(file))))
    throw new Refusal(`HEAD of ${repo} has only part of the starter in .factory`, "Commit or remove all of .factory");
  return tracked.length > 0;
}

/** An ignored starter file could not be committed. */
function checkIgnored(repo: string, files: Record<string, string>) {
  let ignored: string[];
  try {
    // `-z` works only with `--stdin`.
    ignored = records(git(repo, ["check-ignore", "-z", "--stdin"], Object.keys(files).join("\0")));
  } catch (error) {
    if ((error as { status?: number }).status === 1) return;
    throw error;
  }
  throw new Refusal(
    `Git ignores files of the starter in ${repo}:\n${ignored.join("\n")}`,
    `Remove the rule that ignores them (\`git -C ${quoted(repo)} check-ignore -v ${quoted(ignored[0]!)}\` names it)`,
  );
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
  yes?: boolean;
}

type Plan = Extract<Inspection, { ok: true }>;

async function planOf(options: Options): Promise<Plan> {
  const found = await inspect(options);
  if (!found.ok) throw new Error(`${found.problem}\n${found.next}`);
  return found;
}

function summary({ inputs, write, commit, register, handIn }: Plan) {
  const { repo, target, id, account, repository, advisories } = inputs;
  const effects = [
    write && "write the starter in .factory/",
    commit && `commit .factory/ on ${target}`,
    register && "register the factory",
    handIn && `hand in the order "${TITLE}"`,
  ].filter(Boolean);
  return [
    `Checkout: ${repo}`,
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

/** Anything but y or yes, and the end of the input, declines. */
async function confirmed(): Promise<boolean> {
  const lines = createInterface({ input: process.stdin });
  process.stdout.write("Proceed? [y/N] ");
  let answer = "";
  for await (const line of lines) {
    answer = line;
    break;
  }
  lines.close();
  return ["y", "yes"].includes(answer.trim().toLowerCase());
}

/** A commit with the repository's signing and hooks, stopped with all that it started if it passes its limit. */
function commitGit(repo: string, args: string[]): Promise<void> {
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

/** Commits the starter, and stops if a hook made the commit anything else than that on the default branch. */
async function commitStarter({ inputs, files, head }: Plan, retry: string) {
  const { repo, target, id, account } = inputs;
  const paths = Object.keys(files).sort();
  try {
    await commitGit(repo, ["add", "--", ...paths]);
    await commitGit(repo, ["commit", "-m", "chore: add the factory starter", "--", ...paths]);
  } catch (error) {
    throw new Error(`Git could not commit the starter:\n${(error as Error).message}\nFix that, then run \`${retry}\``);
  }
  const read = (...args: string[]) => git(repo, args).trim();
  const commit = read("rev-parse", "HEAD");
  const changed = records(git(repo, ["diff-tree", "-r", "-z", "--name-only", "--no-renames", head, commit])).sort();
  const after = await inspect({ repo, id, account });
  if (
    read("rev-parse", "--abbrev-ref", "HEAD") !== target ||
    read("rev-list", "--parents", "-n", "1", commit) !== `${commit} ${head}` ||
    changed.join("\0") !== paths.join("\0") ||
    !after.ok ||
    after.write ||
    after.commit
  )
    throw new Error(
      `The commit ${commit} did not leave exactly the starter on ${target}. ` +
        "Nothing was registered or handed in, and the commit was not reset: look at it and at the hooks of the repository",
    );
}

export async function onboard(options: Options): Promise<void> {
  const plan = await planOf(options);
  const { repo, id, account } = plan.inputs;
  if (!plan.write && !plan.commit && !plan.register && !plan.handIn) {
    console.log(`No changes: ${plan.orderId}\n${WATCH}`);
    return;
  }
  console.log(summary(plan));
  const resolved = { repo, id, account };
  if (!options.yes) {
    if (!(await confirmed())) return console.log("Nothing was changed");
    if (JSON.stringify(await planOf(resolved)) !== JSON.stringify(plan))
      throw new Error("The repository or the factory's records changed since the summary. Nothing was changed; run it again");
  }

  if (plan.write) {
    for (const [file, text] of Object.entries(plan.files)) {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), text, { flag: "wx" });
    }
  }
  const loaded = await loadDefinition(directorySource(repo));
  for (const problem of loaded.problems)
    console.error(`${problem.level}: .factory/${problem.file}${problem.path}: ${problem.message}`);
  if (!loaded.ok) throw new Error("The factory definition does not load");

  const retry = ["churn onboard", quoted(repo), "--id", quoted(id), "--account", quoted(account)].join(" ");
  if (plan.commit) await commitStarter(plan, retry);

  // One onboarding at a time registers and hands in.
  const unlock = lock(join(statePaths(process.env).top, "onboard.lock"));
  try {
    if ((await planOf(resolved)).register) await registerFactory(process.env.CHURN_CONFIG_DIR!, repo);
    // Looked up again right before intake, which would give a taken slug a suffix.
    if ((await planOf(resolved)).handIn) {
      const goalFile = fileURLToPath(new URL("../assets/adapt-factory.md", import.meta.url));
      await order({ title: TITLE, goalFile, repo, slug: SLUG, direct: false });
      if ((await planOf(resolved)).handIn) throw new Error(`The order ${plan.orderId} is not in the factory's records`);
    }
  } finally {
    unlock();
  }
  console.log(`${plan.orderId}\n${WATCH}`);
}

export async function inspect(options: { repo: string; id?: string; account?: string }): Promise<Inspection> {
  const preflight = await onboardPreflight(options);
  if (!preflight.ok) return preflight;
  const { inputs } = preflight;
  const { repo, id, account, repository, target } = inputs;
  try {
    const files = await renderStarter({ id, account, ...repository, target });
    const present = onDisk(repo, files);
    const isCommitted = committed(repo, files, present);
    if (!isCommitted) checkIgnored(repo, files);
    const head = git(repo, ["rev-parse", "HEAD"]).trim();

    const config = await loadUserConfig(resolve(process.env.CHURN_CONFIG_DIR || join(homedir(), ".config/churn")));
    const register = !config.factories.some(({ path }) => existsSync(path) && realpathSync.native(path) === repo);
    const orderId = `${id}/${SLUG}`;
    const handIn = toHandIn(mainCheckout(repo), id, orderId);
    return { ok: true, inputs, files, head, orderId, write: !present, commit: !isCommitted, register, handIn };
  } catch (error) {
    const action = error instanceof Refusal ? error.action : "Fix what stopped the inspection";
    const command = ["churn onboard", quoted(resolve(options.repo))];
    if (options.id !== undefined) command.push("--id", quoted(options.id));
    if (options.account !== undefined) command.push("--account", quoted(options.account));
    return { ok: false, problem: (error as Error).message, next: `${action}, then run \`${command.join(" ")}\`` };
  }
}
