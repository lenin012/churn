// What `sf onboard` still has to do (ADR 0061). Nothing here writes.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync,readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { loadUserConfig } from "@sf/definition";
import { statePaths } from "@sf/journal";
import { migrations } from "./db.ts";
import { type OnboardInputs, onboardPreflight } from "./onboard-preflight.ts";
import { renderStarter } from "./onboard-starter.ts";
import { mainCheckout } from "./start.ts";

const SLUG = "adapt-the-factory";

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
const git = (repo: string, args: string[]) =>
  execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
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
    ignored = records(git(repo, ["check-ignore", "-z", "--", ...Object.keys(files)]));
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
      if (version > migrations.length) throw new Error(`it has schema version ${version}, newer than this sf`);
      // An older store lacks the later tables until sf migrates it.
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
    throw new Refusal(problem, "Repair it, or update sf if the database is newer");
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

    const config = await loadUserConfig(resolve(process.env.SF_CONFIG_DIR || join(homedir(), ".config/software-factories")));
    const register = !config.factories.some(({ path }) => existsSync(path) && realpathSync.native(path) === repo);
    const orderId = `${id}/${SLUG}`;
    const handIn = toHandIn(mainCheckout(repo), id, orderId);
    return { ok: true, inputs, files, head, orderId, write: !present, commit: !isCommitted, register, handIn };
  } catch (error) {
    const action = error instanceof Refusal ? error.action : "Fix what stopped the inspection";
    const command = ["sf onboard", quoted(resolve(options.repo))];
    if (options.id !== undefined) command.push("--id", quoted(options.id));
    if (options.account !== undefined) command.push("--account", quoted(options.account));
    return { ok: false, problem: (error as Error).message, next: `${action}, then run \`${command.join(" ")}\`` };
  }
}
