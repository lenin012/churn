// The rules releases-11 to releases-19 of docs/rules-catalogue.md: what may be selected as the runtime release, and what
// a switch keeps. The real update, switch, guard and full run work on databases of the test's own. Git, `npm ci`, the
// checks and the code of a candidate are stand-ins.
//
// D-05: no ADR says that `churn full-check` leaves the guard, and with layered checks off it writes nothing that would
// take it again. No test here covers that command. A periodic run, which leaves the guard and takes it again, is covered.
import { live, newPid, printed, root } from "./no-process.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, writeFileSync, writeSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import type { Selection } from "../../src/release-state.ts";

const commit = "c".repeat(40);

const fresh = () => ({
  /** The folder whose `.factory/` the commit holds. */
  tree: "",
  candidate: "",
  /** The commands that fail: `fetch`, `npm ci` or the name of a check. */
  failing: new Set<string>(),
  /** The shell commands that ran. */
  ran: [] as string[],
  /** What happens while a shell command runs. */
  during: {} as Record<string, () => unknown>,
  /** What happens when Git is asked whether one commit holds another. */
  ancestry: () => {},
  /** Whether the checks have changed the copy. */
  changed: false,
  /** How the candidate answers `release-info`. */
  info: { status: 0, stdout: "" },
  /** Whether an update is resolving its explicit revision. */
  updating: false,
  revisionLookups: 0,
});
let world = fresh();

const sha = (text: string) => createHash("sha1").update(text).digest("hex");

/** The files of the commit, by path. */
function files(): Map<string, string> {
  const entries = readdirSync(join(world.tree, ".factory"), { recursive: true, withFileTypes: true });
  return new Map(entries.filter((entry) => entry.isFile()).map((entry) => {
    const path = join(entry.parentPath, entry.name);
    return [relative(world.tree, path), readFileSync(path, "utf8")];
  }));
}

function git(args: string[]): string {
  const [checkout, ...given] = args.slice(args.indexOf("-C") + 1);
  const [command, ...rest] = given[0] === "-c" ? given.slice(2) : given;
  const last = rest.at(-1)!;
  if (command === "init") {
    world.candidate = last;
    mkdirSync(dirname(mainOf(last)), { recursive: true });
    writeFileSync(mainOf(last), "");
    return "";
  }
  if (command === "fetch" && world.failing.has("fetch")) throw new Error("the source has no such commit");
  if (command === "fetch" || command === "checkout") return "";
  if (command === "rev-parse") {
    if (world.updating) {
      if (checkout === world.tree) {
        assert.deepEqual(rest, ["--verify", "--end-of-options", `${commit}^{commit}`]);
        world.revisionLookups++;
      } else {
        assert.equal(checkout, world.candidate);
        assert.deepEqual(rest, ["HEAD"]);
      }
    }
    return `${commit}\n`;
  }
  if (command === "for-each-ref") return "";
  if (command === "status") return world.changed ? "?? left-over\n" : "";
  if (command === "merge-base") {
    world.ancestry();
    return "";
  }
  if (command === "ls-tree") {
    return [...files()].filter(([path]) => path === last || path.startsWith(`${last}/`))
      .map(([path, text]) => `100644 blob ${sha(text)}\t${path}\0`).join("");
  }
  if (command === "cat-file") return [...files().values()].find((text) => sha(text) === last)!;
  throw new Error(`a rules test would have run git ${args.join(" ")}`);
}

/** A shell that runs its command at once, or once its gate opens. A command is only a name. */
function shell(args: string[]) {
  const gate = "exec 3<&-; ";
  const command = args[1]!.split(gate).at(-1)!;
  const [stdout, stderr, opened] = [new PassThrough(), new PassThrough(), new PassThrough()];
  const child = Object.assign(new EventEmitter(), {
    pid: newPid(), exitCode: null as number | null, signalCode: null, stdout, stderr, stdio: [null, stdout, stderr, opened],
  });
  const run = async () => {
    world.ran.push(command);
    await world.during[command]?.();
    stdout.write(`output of ${command}\n`);
    setImmediate(() => {
      child.exitCode = Number(world.failing.has(command));
      live.delete(child.pid);
      child.emit("exit", child.exitCode, null);
      child.emit("close", child.exitCode, null);
    });
  };
  const start = () => void run().catch((error) => child.emit("error", error));
  if (args[1]!.includes(gate)) opened.on("finish", start);
  else setImmediate(start);
  return child;
}

// Before anything of `src` is loaded, which keeps `execFile`. All else goes to the stand-ins of `no-process.ts`.
const refusing = { ...childProcess } as Record<
  "spawn" | "spawnSync" | "execFile" | "execFileSync", (...args: any[]) => unknown
>;
Object.assign(childProcess, {
  spawn: (file: string, args: string[], options: unknown) =>
    file === "sh" ? shell(args) : refusing.spawn(file, args, options),
  spawnSync: (file: string, args: string[]) =>
    file === process.execPath && args[1] === "release-info" ? { ...world.info, stderr: "" } : refusing.spawnSync(file, args),
  execFile: (file: string, args: string[], ...rest: any[]) =>
    file === "git" ? rest.at(-1)(null, { stdout: git(args) }) : refusing.execFile(file, args, ...rest),
  execFileSync: (file: string, args: string[]) =>
    file === "git" && !args.includes("worktree") ? git(args) : refusing.execFileSync(file, args),
});
syncBuiltinESMExports();

/** The programs that took the place of this process, as far as the runtime can tell. */
const replacedBy: string[][] = [];
Object.assign(process, { execve: (_: string, argv: string[]) => void replacedBy.push(argv) });

const { exitCode, forSeeds, project } = await import("./project.ts");
const { statePaths } = await import("@churn/journal");
const { claimRun, createRequest, lock, migrations, openDb, optInFullChecks } = await import("../../src/db.ts");
const { fullCheckRun } = await import("../../src/full-check.ts");
const { withRecords } = await import("../../src/periodic-full-checks.ts");
const { enter, leave, noteStart, share, withSwitch } = await import("../../src/release-guard.ts");
const { prepareRelease } = await import("../../src/release-prepare.ts");
const { mainOf, readSelection, releasesDir, runtimeDir, schemaOf, selectionFile, writeSelection } =
  await import("../../src/release-state.ts");
const { backupDir, opens, restoreDatabase, rollBack, take } = await import("../../src/release-switch.ts");
const { update: updateRuntime } = await import("../../src/release-update.ts");
const { dbDirs } = await import("../../src/state.ts");

const update = async (options: Parameters<typeof updateRuntime>[0], resolvesRevision = true) => {
  world.updating = true;
  const before = world.revisionLookups;
  try {
    return await updateRuntime(options);
  } finally {
    world.updating = false;
    assert.equal(world.revisionLookups - before, resolvesRevision ? 1 : 0);
  }
};

const release = (id: string, schema: string[]) => ({ id, commit: `commit-of-${id}`, schema });
const taken = (id: string, schema: string[]) => ({ ...release(id, schema), takenAt: "2026-01-01T00:00:00.000Z" });

/** Puts the code of a release in its place. */
function install(top: string, id: string) {
  const main = mainOf(runtimeDir(top, id));
  mkdirSync(dirname(main), { recursive: true });
  writeFileSync(main, "");
  return main;
}

async function select(top: string, selection: Partial<Selection> & Pick<Selection, "current">): Promise<Selection> {
  mkdirSync(releasesDir(top), { recursive: true });
  await writeSelection(top, { version: 1, source: "/source", previous: null, backup: null, ...selection });
  return readSelection(top)!;
}

let runs = 0;
/** Runs one `churn` command in this process, to its end, and gives its exit code and what it printed. */
async function churn(...args: string[]): Promise<{ code: number; output: string }> {
  const { argv } = process;
  process.argv = [process.execPath, "churn", ...args];
  printed.length = 0;
  try {
    const code = await exitCode(() => import(`../../src/main.ts?run=${++runs}`));
    return { code, output: printed.join("\n") };
  } finally {
    process.argv = argv;
  }
}

/** Whether nothing holds the guard. */
function isFree(top: string): boolean {
  const db = new DatabaseSync(join(releasesDir(top), "guard.lock"), { timeout: 0 });
  try {
    db.exec("BEGIN EXCLUSIVE");
    return true;
  } catch (error) {
    assert.equal((error as { errcode?: number }).errcode, 5);
    return false;
  } finally {
    db.close();
  }
}

// An installation with a project whose commit can become a release.

/** `project`, whose factory declares the check `unit`, with the release `r0` selected and the project as its source. */
async function installation(t: TestContext) {
  world = fresh();
  t.after(leave);
  const made = project(t);
  const factory = join(made.repo, ".factory/factory.yaml");
  const text = readFileSync(factory, "utf8");
  const checked = text.replace("    attempts: 2\n", "$&  checks:\n    unit: { run: unit, required: false }\n");
  assert.notEqual(checked, text);
  writeFileSync(factory, checked);
  world.tree = made.repo;
  world.info.stdout = JSON.stringify({ protocol: 1, schema: schemaOf(migrations) });
  const { top } = made.paths;
  await select(top, { source: made.repo, current: taken("r0", schemaOf(migrations)) });
  return { ...made, top };
}

/** The candidate of the only update so far. */
function candidate(top: string) {
  const [id, ...others] = readdirSync(releasesDir(top)).filter((name) => name.startsWith(commit));
  assert.ok(id);
  assert.deepEqual(others, []);
  return { runtime: runtimeDir(top, id), logs: join(releasesDir(top), id, "logs") };
}

test("releases-11: a candidate that answers `release-info` with protocol 1 and its schema becomes a release", async (t) => {
  const { top, repo } = await installation(t);
  for (const schema of [["a", "b"], []]) {
    world.info.stdout = JSON.stringify({ protocol: 1, schema });
    const prepared = await prepareRelease(top, repo, commit);
    assert.deepEqual([prepared.commit, prepared.schema], [commit, schema]);
    assert.ok(existsSync(runtimeDir(top, prepared.id)));
  }
});

test("releases-11: any other answer refuses the candidate before its checks", async (t) => {
  const { top, repo } = await installation(t);
  const good = { protocol: 1, schema: ["a"] };
  const answers: [name: string, stdout: string, status?: number][] = [
    ["another protocol", JSON.stringify({ ...good, protocol: 2 })],
    ["a protocol that is no number", JSON.stringify({ ...good, protocol: "1" })],
    ["no protocol", JSON.stringify({ schema: ["a"] })],
    ["no schema", JSON.stringify({ protocol: 1 })],
    ["a schema that is no list", JSON.stringify({ ...good, schema: "a" })],
    ["a schema with an entry that is no text", JSON.stringify({ ...good, schema: ["a", 1] })],
    ["null", "null"],
    ["what is not JSON", "usage:"],
    ["nothing", ""],
    ["a failed command", JSON.stringify(good), 1],
  ];
  for (const [name, stdout, status = 0] of answers) {
    world.info = { status, stdout };
    world.ran = [];
    await assert.rejects(prepareRelease(top, repo, commit), /`release-info` is not of protocol 1/, name);
    assert.deepEqual(world.ran, ["npm ci"], name);
  }
});

test("releases-11: this Churn answers with protocol 1 and a digest of each of its migrations", async (t) => {
  stateFolder(t);
  const { code, output } = await churn("release-info");
  assert.equal(code, 0, output);
  assert.deepEqual(JSON.parse(output), { protocol: 1, schema: schemaOf(migrations) });

  const { top, repo } = await installation(t);
  world.info.stdout = output;
  assert.equal((await prepareRelease(top, repo, commit)).schema.length, migrations.length);
});

type Installation = Awaited<ReturnType<typeof installation>>;
const failures: [what: string, arrange: (made: Installation) => void, message: RegExp, logs: string[]][] = [
  ["its copy", () => world.failing.add("fetch"), /no such commit/, []],
  ["its install", () => world.failing.add("npm ci"), /check npm ci failed/, ["npm-ci.install.log"]],
  ["its `release-info`", () => void (world.info.status = 1), /release-info/, ["npm-ci.install.log", "release-info.install.log"]],
  ["a check", () => world.failing.add("unit"), /check unit failed/,
    ["npm-ci.install.log", "release-info.install.log", "unit.log"]],
  ["a check that changes the copy", () => void (world.changed = true), /the checks changed the copy/,
    ["npm-ci.install.log", "release-info.install.log", "unit.log"]],
  ["work that began during the checks",
    ({ top }) => void (world.during.unit = () => noteStart(top, newPid(), "wake-run", "t")), /wake-run process \d+ of project t is active/,
    ["npm-ci.install.log", "release-info.install.log", "unit.log"]],
  ["a database that it cannot open", () => void (world.info.stdout = '{"protocol":1,"schema":["other"]}'), /cannot open/,
    ["npm-ci.install.log", "release-info.install.log", "unit.log"]],
];
for (const [what, arrange, message, logs] of failures) {
  test(`releases-12: an update that fails at ${what} keeps the selection and the logs, and removes the candidate`, async (t) => {
    const made = await installation(t);
    const { top } = made;
    const before = readFileSync(selectionFile(top), "utf8");
    arrange(made);
    await assert.rejects(update({ commit }), (error: Error) => {
      assert.match(error.message, message);
      assert.match(error.message, /\nThe runtime release is unchanged$/);
      return true;
    });
    assert.equal(readFileSync(selectionFile(top), "utf8"), before);
    const left = candidate(top);
    assert.ok(!existsSync(left.runtime));
    assert.deepEqual(readdirSync(left.logs).sort(), logs);
    if (logs.includes("unit.log")) assert.match(readFileSync(join(left.logs, "unit.log"), "utf8"), /^output of unit$/m);
  });
}

test("releases-12: an update that does not fail selects its candidate and keeps it", async (t) => {
  const { top } = await installation(t);
  await update({ commit });
  const { current, previous } = readSelection(top)!;
  assert.deepEqual([current.commit, previous?.id], [commit, "r0"]);
  assert.ok(existsSync(candidate(top).runtime));
});

test("releases-13: commands share the guard, and a switch holds it alone", async (t) => {
  const { top } = await installation(t);
  const other = new DatabaseSync(join(releasesDir(top), "guard.lock"));
  t.after(() => other.close());
  other.exec("BEGIN");
  other.prepare("SELECT 1 FROM sqlite_schema").all();
  share(top, 0);
  other.exec("ROLLBACK");

  let switched = 0;
  await assert.rejects(withSwitch(top, () => switched++), /another churn command is running/);
  assert.equal(switched, 0);
  leave();
  await withSwitch(top, () => {
    switched++;
    assert.throws(() => share(top, 0), /an update is switching the runtime release/);
  });
  assert.equal(switched, 1);
  share(top, 0);
});

test("releases-13: a command holds the guard to its end, but not the dashboard, nor an update, which is the switch", async (t) => {
  // With nothing selected, or each command would go on as that release.
  const top = stateFolder(t);
  mkdirSync(releasesDir(top));
  // Each with an argument too many or one missing, so that it ends before it does anything.
  for (const [args, free] of [
    [["outbox"], false], [["order"], false], [["merge"], false], [["wake"], false], [["roster"], false],
    [["dashboard", "extra"], true], [["update", "extra"], true],
  ] as const) {
    const { code, output } = await churn(...args);
    assert.equal(code, 1);
    assert.match(output, /^usage:/);
    assert.equal(isFree(top), free, args.join(" "));
    leave();
  }
});

/** A periodic full run of the project, claimed for this process, which holds the guard as each command does. */
async function periodicRun(t: TestContext) {
  const made = await installation(t);
  const { db, repo, top, all } = made;
  optInFullChecks(db, repo, commit, 10);
  const runId = claimRun(db, { repo, source: "periodic", commit: null, start: () => process.pid });
  share(top, 0);
  return {
    ...made, runId,
    state: () => all("SELECT state FROM full_check_runs WHERE run_id = ?", runId)[0]!.state,
  };
}

test("releases-13: a full run holds no guard while its checks run, and takes it again to write its result", async (t) => {
  const { top, runId, all, state } = await periodicRun(t);
  assert.equal(isFree(top), false);
  const seen: string[] = [];
  world.during.unit = () => {
    seen.push(`checks, free: ${isFree(top)}`);
    // The turn that it shares with the checks of an update is another lock, which it does hold.
    const [turn] = readdirSync(join(top, "check-turns"));
    seen.push(JSON.parse(readFileSync(join(top, "check-turns", turn!, "holder.json"), "utf8")).suite);
  };
  // Asked while the result is written, to judge the default branch by it.
  world.ancestry = () => void seen.push(`result, free: ${isFree(top)}`);
  await fullCheckRun(runId);

  assert.deepEqual(seen, ["checks, free: true", "periodic", "result, free: false"]);
  assert.equal(state(), "passed");
  assert.equal(all("SELECT last_pass_commit FROM full_check_projects")[0]!.last_pass_commit, commit);
  assert.equal(isFree(top), true);
});

test("releases-13: a forward update takes the check turn for its checks, and holds no guard then", async (t) => {
  const { top } = await installation(t);
  const seen: unknown[] = [];
  world.during.unit = () => {
    const [turn] = readdirSync(join(top, "check-turns"));
    seen.push(isFree(top), JSON.parse(readFileSync(join(top, "check-turns", turn!, "holder.json"), "utf8")).suite);
  };
  await update({ commit });
  assert.deepEqual(seen, [true, "update"]);
});

for (const [what, by] of [["a newer", 1], ["an older", -1]] as const) {
  test(`releases-13: a full run does not write to a database that has ${what} schema by then`, async (t) => {
    const { db, paths, top, runId, all, state } = await periodicRun(t);
    const version = () => all("SELECT version FROM schema_version")[0]!.version;
    world.during.unit = () => withSwitch(top, () => db.exec(`UPDATE schema_version SET version = version + ${by}`));
    await assert.rejects(fullCheckRun(runId), new RegExp(`has schema version ${migrations.length + by}, not ${migrations.length}`));
    assert.equal(state(), "running");
    assert.equal(all("SELECT last_pass_commit FROM full_check_projects")[0]!.last_pass_commit, null);
    // Nor does it migrate it.
    assert.equal(version(), migrations.length + by);
    assert.equal(isFree(top), true);

    assert.throws(() => withRecords(paths, () => assert.fail("it wrote")), /has schema version/);
    db.exec(`UPDATE schema_version SET version = ${migrations.length}`);
    assert.equal(withRecords(paths, () => isFree(top)), false);
    assert.equal(isFree(top), true);
  });
}

type Work = (made: Installation) => string | [shown: string, end: () => void];
const merging = ({ db, order }: Installation, doing: string) => {
  const { orderId } = order("m");
  db.prepare("INSERT INTO merges (order_id, pid, asked_at, doing, asked_by) VALUES (?, ?, '', ?, 'owner')")
    .run(orderId, process.pid, doing);
};
const work: Record<string, Work> = {
  "an attempt": ({ direct }) => `attempt ${direct("a")}`,
  "a merge": (made) => (merging(made, "checking"), "merge t/m"),
  "a merge that waits": (made) => (merging(made, "waiting"), "waiting merge t/m"),
  "a check in the test line": ({ db, repo, order }) => {
    const pid = newPid();
    db.prepare("INSERT INTO test_line (repo, order_id, pid, started) VALUES (?, ?, ?, ?)")
      .run(repo, order("l").orderId, pid, `start of ${pid}`);
    return ["test line t/l", () => live.delete(pid)];
  },
  "a curator": ({ db, repo }) => `curator ${createRequest(db, { repo, text: "A request." })}`,
  "a run of the lead": ({ db, order }) => {
    const pid = newPid();
    db.prepare("UPDATE orders SET lead_pid = ? WHERE order_id = ?").run(pid, order("q").orderId);
    return ["lead t/q", () => live.delete(pid)];
  },
  "a wake that holds its lock": ({ paths }) => ["wake w", lock(join(paths.order("w"), "wake.lock"))],
  "a merge that holds its lock": ({ paths }) => ["merge w", lock(join(paths.order("w"), "merge.lock"))],
  "a curator that holds its lock": ({ paths }) => ["curator r", lock(join(paths.request("r"), "curate.lock"))],
  // Those of a whole repository, which no row of the database shows.
  "a run of the lead that holds its lock": ({ paths }) => ["lead k", lock(join(paths.root, "lead/k.lock"))],
  "a supervision that holds its lock": ({ paths }) => ["supervision k", lock(join(paths.root, "supervision/k.lock"))],
  "a merge that holds the lock of its repository": ({ paths }) => ["merge k", lock(join(paths.root, "merge/k.lock"))],
  "a started process that has no lock yet": ({ top }) => {
    const pid = newPid();
    noteStart(top, pid, "wake-run", "t");
    return [`wake-run process ${pid}`, () => live.delete(pid)];
  },
};
for (const [what, begin] of Object.entries(work)) {
  test(`releases-14: ${what} refuses a switch, which names it`, async (t) => {
    const made = await installation(t);
    let switched = 0;
    const trySwitch = () => withSwitch(made.top, () => ++switched);
    await trySwitch();
    const begun = begin(made);
    const [shown, end] = typeof begun === "string" ? [begun] : begun;
    await assert.rejects(trySwitch(), (error: Error) => {
      assert.ok(error.message.split("\n").includes(`${shown} of project t is active`), error.message);
      return true;
    });
    assert.equal(switched, 1);
    if (!end) return;
    end();
    await trySwitch();
    assert.equal(switched, 2);
  });
}

test("releases-14: work in a project that is not the first of several refuses a switch, which names that project", async (t) => {
  const { top } = await installation(t);
  for (const project of [undefined, "u"]) openDb(statePaths(process.env, project).db).close();
  const [first, ...others] = dbDirs();
  assert.equal(first!.root, top);
  assert.deepEqual(others.map(({ root }) => basename(root)).sort(), ["t", "u"]);
  for (const paths of others) {
    const db = openDb(paths.db);
    try {
      // Only a row of this database shows it.
      const id = createRequest(db, { repo: "/repo", text: "A request." });
      await assert.rejects(withSwitch(top, () => assert.fail("it switched")),
        { message: `curator ${id} of project ${basename(paths.root)} is active` });
      db.exec("DELETE FROM requests");
    } finally {
      db.close();
    }
    assert.equal(await withSwitch(top, () => "switched"), "switched");
  }
});

test("releases-14: a started process no longer refuses a switch by its mark once it has held the guard", async (t) => {
  const top = stateFolder(t);
  mkdirSync(releasesDir(top));
  noteStart(top, process.pid, "wake-run", "t");
  await assert.rejects(withSwitch(top, () => assert.fail("it switched")), /wake-run process/);
  enter(top);
  assert.equal(isFree(top), false);
  leave();
  assert.equal(await withSwitch(top, () => "switched"), "switched");
});

test("releases-14: the checks of a full run do not refuse a switch", async (t) => {
  const { top, runId, state } = await periodicRun(t);
  let switched = false;
  world.during.unit = async () => {
    assert.equal(state(), "running");
    switched = await withSwitch(top, () => true);
  };
  await fullCheckRun(runId);
  assert.equal(switched, true);
  assert.equal(state(), "passed");
});

// Databases that only have a schema version and the owner's notes, whose releases have schemas of letters.

/** A state folder of its own. */
function stateFolder(t: TestContext): string {
  t.after(leave);
  const top = mkdtempSync(join(root, "state-"));
  Object.assign(process.env, { CHURN_STATE_DIR: top, CHURN_CONFIG_DIR: join(top, "config") });
  return top;
}

function onDb<T>(path: string, use: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return use(db);
  } finally {
    db.close();
  }
}

const note = (path: string, text: string) => onDb(path, (db) => db.prepare("INSERT INTO notes VALUES (?)").run(text));
const migrate = (path: string, version: number) => onDb(path, (db) => db.exec(`UPDATE schema_version SET version = ${version}`));
const holds = (path: string) =>
  onDb(path, (db) => ({
    version: db.prepare("SELECT version FROM schema_version").get()!.version,
    notes: db.prepare("SELECT text FROM notes ORDER BY rowid").all().map((row) => row.text),
  }));

/** The database of a project, or the shared one, with a note. */
function database(project: string | undefined, version: number, text = "before"): string {
  const { root: dir, db: path } = statePaths(process.env, project);
  mkdirSync(dir, { recursive: true });
  onDb(path, (db) => {
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE schema_version (version INTEGER NOT NULL); CREATE TABLE notes (text TEXT)");
    db.prepare("INSERT INTO schema_version VALUES (?)").run(version);
  });
  note(path, text);
  return path;
}

const backups = (top: string) => {
  const dir = join(releasesDir(top), "backups");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};

/** All that a switch could change. */
function contents(top: string) {
  const shim = statePaths(process.env).churn;
  return {
    selection: existsSync(selectionFile(top)) ? readFileSync(selectionFile(top), "utf8") : undefined,
    shim: existsSync(shim) ? readFileSync(shim, "utf8") : undefined,
    backups: backups(top),
    databases: dbDirs().map(({ db }) => [db, holds(db)]),
  };
}

/**
 * Changes a value in a table but not in its index. SQLite reads such a database and copies it without an error, and only
 * the answer of its integrity check tells.
 */
function corrupt(path: string) {
  const [page, size] = onDb(path, (db) => {
    db.exec("CREATE TABLE junk (text TEXT); CREATE INDEX junk_text ON junk (text); INSERT INTO junk VALUES ('x')");
    return [
      Number(db.prepare("SELECT rootpage FROM sqlite_schema WHERE name = 'junk'").get()!.rootpage),
      Number(db.prepare("PRAGMA page_size").get()!.page_size),
    ];
  });
  const file = openSync(path, "r+");
  // The first row of a page is at its end, and its text comes last.
  writeSync(file, "y", page! * size! - 1);
  closeSync(file);
  assert.equal(onDb(path, (db) => db.prepare("SELECT text FROM junk NOT INDEXED").get()!.text), "y");
}

/** The release r1 is selected after r0, and both can open every database. */
async function twoReleases(t: TestContext) {
  const top = stateFolder(t);
  for (const id of ["r0", "r1"]) install(top, id);
  const schema = ["a", "b"];
  const paths = [undefined, "p", "q"].map((project) => database(project, 2, `note of ${project}`));
  const selection = await select(top, { current: taken("r1", schema), previous: taken("r0", schema) });
  const switches = {
    "an update": () => take(top, release("r2", schema), "/source", selection),
    "a rollback": () => rollBack(top, selection),
  };
  return { top, schema, paths, selection, switches };
}

for (const what of ["an update", "a rollback"] as const) {
  test(`releases-15: ${what} first copies every database, with what is still in a WAL`, async (t) => {
    const { top, paths, selection, switches } = await twoReleases(t);
    const writer = new DatabaseSync(paths[1]!);
    t.after(() => writer.close());
    writer.exec("PRAGMA wal_autocheckpoint = 0; INSERT INTO notes VALUES ('in the WAL')");
    assert.ok(readFileSync(`${paths[1]}-wal`).length > 0);

    const { backup } = await switches[what]();
    assert.notEqual(readSelection(top)!.current.id, selection.current.id);
    assert.deepEqual(backups(top), [backup]);
    const dir = backupDir(top, backup!);
    const { databases } = JSON.parse(readFileSync(join(dir, "backup.json"), "utf8"));
    assert.deepEqual(databases.map(({ path }: { path: string }) => join(top, path)), paths);
    assert.deepEqual(databases.map(({ file }: { file: string }) => holds(join(dir, file))), [
      { version: 2, notes: ["note of undefined"] },
      { version: 2, notes: ["note of p", "in the WAL"] },
      { version: 2, notes: ["note of q"] },
    ]);
  });

  for (const n of [0, 1, 2]) {
    test(`releases-15: ${what} changes nothing when the copy of database ${n + 1} of 3 is damaged`, async (t) => {
      const { top, paths, switches } = await twoReleases(t);
      corrupt(paths[n]!);
      const before = contents(top);
      await assert.rejects(switches[what](), { message: `cannot back up ${paths[n]}: row 1 missing from index junk_text` });
      assert.deepEqual(contents(top), before);
    });
  }
}

test("releases-16: a release opens a database exactly when its schema begins with the migrations of that database", () => {
  let opened = 0;
  let refused = 0;
  forSeeds(200, (random, seed) => {
    const by = Array.from({ length: 1 + random(6) }, (_, n) => `m${n}`);
    const version = 1 + random(by.length);
    // The first `same` migrations are those of `by`, and the next one, if any, is not.
    const same = random(by.length + 1);
    const target = [...by.slice(0, same), ...Array.from({ length: random(4) }, (_, n) => `other ${seed}/${n}`)];
    assert.equal(opens(target, by, version), same >= version, `[${target}] on version ${version} of [${by}]`);
    if (same >= version) opened++;
    else refused++;
  });
  assert.ok(opened > 20 && refused > 20, `${opened} opened, ${refused} refused`);
});

test("releases-16: an update is refused when one database was written by other migrations", async (t) => {
  const top = stateFolder(t);
  // The release has three migrations, and no database has the third yet.
  const oldest = database(undefined, 1);
  const newest = database("p", 2);
  const selection = await select(top, { current: taken("r0", ["a", "b", "c"]) });
  const before = contents(top);
  for (const [schema, path] of [
    [["a"], newest], [["a", "x"], newest], [["a", "x", "c"], newest],
    [[], oldest], [["x", "b", "c"], oldest], [["b", "a"], oldest],
  ] as [string[], string][]) {
    await assert.rejects(take(top, release("r1", schema), "/source", selection), (error: Error) =>
      error.message.startsWith(`commit commit-of-r1 cannot open ${path}, which has schema version `), `[${schema}]`);
    assert.deepEqual(contents(top), before, `[${schema}]`);
  }
  let last = selection;
  for (const schema of [["a", "b"], ["a", "b", "x"], ["a", "b", "x", "y"]]) {
    last = await take(top, release("r1", schema), "/source", last);
    assert.deepEqual(readSelection(top)!.current.schema, schema);
  }
});

test("releases-16: without a selection, the databases are those of the code that runs", async (t) => {
  const top = stateFolder(t);
  database(undefined, 2);
  const [first, second] = schemaOf(migrations) as [string, string];
  for (const schema of [[first], [first, "x"], ["a", "b"]]) {
    await assert.rejects(take(top, release("r1", schema), "/source", undefined), /cannot open/);
    assert.equal(readSelection(top), undefined);
  }
  await take(top, release("r1", [first, second]), "/source", undefined);
  assert.equal(readSelection(top)!.current.id, "r1");
});

test("releases-17: a switch that began with an older selection changes nothing", async (t) => {
  const { top, schema, selection, switches } = await twoReleases(t);
  const first = await take(top, release("r3", schema), "/source", selection);
  const before = contents(top);
  for (const again of Object.values(switches)) {
    await assert.rejects(again(), /another update ran meanwhile, so nothing was changed/);
    assert.deepEqual(contents(top), before);
  }
  assert.deepEqual(readSelection(top), first);
});

test("releases-17: a first update that another one overtook changes nothing", async (t) => {
  const top = stateFolder(t);
  await take(top, release("r1", ["a"]), "/source", undefined);
  const before = contents(top);
  await assert.rejects(take(top, release("r2", ["a"]), "/source", undefined), /another update ran meanwhile/);
  assert.deepEqual(contents(top), before);
});

test("releases-17: a switch that begins during another one changes nothing", async (t) => {
  const { top, schema, selection } = await twoReleases(t);
  const [first, second] = await Promise.allSettled(
    ["r3", "r4"].map((id) => take(top, release(id, schema), "/source", selection)),
  );
  assert.equal(first!.status, "fulfilled");
  assert.equal(second!.status, "rejected");
  assert.match(String((second as PromiseRejectedResult).reason), /another churn command is running/);
  const { current, previous, backup } = readSelection(top)!;
  assert.deepEqual([current.id, previous!.id], ["r3", "r1"]);
  assert.deepEqual(backups(top), [backup]);
});

/** Databases of the release r0, of which each has a note from before and after the update to r1. */
async function updated(t: TestContext, projects: string[]) {
  const top = stateFolder(t);
  const main = install(top, "r0");
  install(top, "r1");
  const paths = projects.map((project) => database(project, 2));
  const selection = await take(top, release("r1", ["a", "b", "c"]), "/source", await select(top, { current: taken("r0", ["a", "b"]) }));
  for (const path of paths) note(path, "after");
  const restored: string[] = [];
  const restoreOne: typeof restoreDatabase = async (from, to) => {
    await restoreDatabase(from, to);
    restored.push(to);
  };
  return { top, main, paths, selection, restored, restoreOne };
}

test("releases-18: a rollback that the previous release can open restores nothing, with or without the flag", async (t) => {
  for (const restore of [false, true]) {
    const { top, paths, selection, restored, restoreOne } = await updated(t, ["p", "q"]);
    const back = await rollBack(top, selection, { restore, restoreOne });
    assert.deepEqual([back.current.id, back.previous?.id], ["r0", "r1"]);
    assert.deepEqual(restored, []);
    for (const path of paths) assert.deepEqual(holds(path), { version: 2, notes: ["before", "after"] });
  }
});

test("releases-18: a rollback restores only what the previous release cannot open, only with the flag, and deletes nothing", async (t) => {
  const { top, paths: [p, q], selection, restored, restoreOne } = await updated(t, ["p", "q"]);
  migrate(p!, 3);
  // Made since the update, but the previous release can open it.
  const made = database("s", 2, "new");
  const before = contents(top);
  await assert.rejects(rollBack(top, selection, { restoreOne }), (error: Error) =>
    error.message.startsWith("commit commit-of-r0 cannot open projects/p/churn.sqlite. ") && error.message.includes("--restore-backup"));
  assert.deepEqual(contents(top), before);

  const back = await rollBack(top, selection, { restore: true, restoreOne });
  assert.deepEqual(readSelection(top), back);
  assert.deepEqual([back.current.id, back.restoring], ["r0", undefined]);
  assert.deepEqual(restored, [p]);
  assert.deepEqual(holds(p!), { version: 2, notes: ["before"] });
  assert.deepEqual(holds(q!), { version: 2, notes: ["before", "after"] });
  assert.deepEqual(holds(made), { version: 2, notes: ["new"] });
  // What the restore took away is in the set of the rollback.
  assert.deepEqual(holds(join(backupDir(top, back.backup!), "0.sqlite")), { version: 3, notes: ["before", "after"] });
});

test("releases-18: a database that has no copy is not deleted, and refuses the whole rollback", async (t) => {
  const { top, paths, selection, restored, restoreOne } = await updated(t, ["p"]);
  migrate(paths[0]!, 3);
  database("s", 3, "new");
  const before = contents(top);
  await assert.rejects(rollBack(top, selection, { restore: true, restoreOne }), /has no copy of projects\/s\/churn\.sqlite/);
  assert.deepEqual(contents(top), before);
  assert.deepEqual(restored, []);
});

test("releases-19: while a restore is unfinished only `churn update` runs, and a second rollback finishes it", async (t) => {
  const { top, main, paths, selection, restored, restoreOne } = await updated(t, ["p", "q"]);
  for (const path of paths) migrate(path, 3);
  await assert.rejects(rollBack(top, selection, {
    restore: true,
    restoreOne: async (from, to) => {
      if (restored.length) throw new Error("disk full");
      await restoreOne(from, to);
    },
  }), /disk full/);
  const half = readSelection(top)!;
  assert.equal(half.current.id, "r1");
  assert.deepEqual(paths.map((path) => holds(path).version), [2, 3]);

  const before = contents(top);
  replacedBy.length = 0;
  for (const args of [["outbox", "--json"], ["reconcile"], ["start", "implementer"], ["dashboard"], ["full-check", "main"], ["--help"], []]) {
    const { code, output } = await churn(...args);
    leave();
    assert.equal(code, 1, args.join(" "));
    assert.match(output, /^a rollback has not finished restoring the databases; run `churn update --rollback --restore-backup`$/);
  }
  assert.deepEqual(replacedBy, []);
  const finishing = ["update", "--rollback", "--restore-backup"];
  await churn(...finishing);
  leave();
  assert.deepEqual(replacedBy.splice(0), [[process.execPath, mainOf(runtimeDir(top, "r1")), ...finishing]]);

  await assert.rejects(update({ commit }, false), /a rollback has not finished/);
  await assert.rejects(take(top, release("r2", ["a", "b", "c"]), "/source", half), /a rollback has not finished/);
  await assert.rejects(rollBack(top, half), /a rollback has not finished/);
  assert.deepEqual(contents(top), before);

  const back = await rollBack(top, half, { restore: true, restoreOne });
  assert.deepEqual(readSelection(top), back);
  assert.deepEqual([back.current.id, back.restoring], ["r0", undefined]);
  for (const path of paths) assert.deepEqual(holds(path), { version: 2, notes: ["before"] });
  // The set from before the first restore, and not one of the half restored databases.
  assert.equal(back.backup, half.restoring!.saved);
  await churn("outbox", "--json");
  leave();
  assert.deepEqual(replacedBy, [[process.execPath, main, "outbox", "--json"]]);
});
