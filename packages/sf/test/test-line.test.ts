import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { statePaths } from "@sf/journal";
import { type Check, runCheck } from "../src/checks.ts";
import {
  alive, claimAttempt, createOrder, type Db, finishAttempt, joinLine, lineTickets, lock, openDb, setTicketGroup,
  transaction,
} from "../src/db.ts";
import { repoLockPath, takeTurn } from "../src/test-line.ts";
import { git, makeRepo, PROJECT_STATE_DIR, repo, root, sf, TEST_LIMIT_MS, until } from "./env.ts";
import { foremanFactory } from "./foreman-factory.ts";

// The check of a landing notes its order and commit, then stays while the order has a `hold` file. It also notes an
// overlap if the group named in `prior` still runs.
const ledger = join(root, "ledger");
const hold = (slug: string) => join(root, `hold-${slug}`);
const landingCheck = `s=$(git branch --show-current); s=\${s#sf/}; \
if test -e ${root}/prior && kill -0 -$(cat ${root}/prior) 2>/dev/null; then echo overlap >> ${ledger}; fi; \
echo start $s $(git rev-parse HEAD) >> ${ledger}; while test -e ${root}/hold-$s; do sleep 0.1; done; \
echo end $s $(git rev-parse HEAD) >> ${ledger}`;
const files = foremanFactory();
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!.replace(
  /fixed: \{ run: .*\}/, () => `fixed: { run: ${JSON.stringify(landingCheck)} }`);
makeRepo(files);

const check = (run: string): Check => ({ name: "line", run, required: true, timeoutMinutes: 1 });

function place(name: string) {
  const dir = join(root, name);
  mkdirSync(dir);
  return { dir, log: join(dir, "line.log"), marker: join(dir, "ran") };
}

/** Holds this thread, so that a command that did not wait would have the time to run. */
const block = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);

test("the command begins only after onStart, in the group that onStart was given", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, log, marker } = place("gate");
  let pid = 0;
  const result = await runCheck(check("echo $$ > ran"), dir, log, process.env, {
    quiet: true,
    onStart: (started) => {
      block();
      assert.equal(existsSync(marker), false);
      // Throws if there is no such process group.
      process.kill(-started, 0);
      pid = started;
    },
  });
  assert.equal(result.passed, true);
  assert.equal(result.command, "echo $$ > ran");
  assert.equal(Number(readFileSync(marker, "utf8")), pid);
});

test("a gated command keeps its arguments, output, and exit status", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, log } = place("args");
  const run = "f() { printf '<%s>\\n' \"$@\"; echo oops >&2; return 3; }; f\n";
  const result = await runCheck({ ...check("false"), runFiles: { files: "*", run } }, dir, log, process.env, {
    files: ["a b", "c  $d"],
    header: "head\n",
    quiet: true,
    onStart: () => {},
  });
  assert.equal(result.exitCode, 3);
  assert.equal(result.passed, false);
  assert.equal(result.command, run);
  // The two streams are two pipes, so their order in the log is not fixed.
  assert.deepEqual(readFileSync(log, "utf8").split("\n").sort(), ["", "<a b>", "<c  $d>", "head", "oops"]);
});

test("a command whose onStart throws never runs", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, log, marker } = place("throws");
  const onStart = () => {
    throw new Error("no record");
  };
  await assert.rejects(runCheck(check("touch ran"), dir, log, process.env, { onStart }), /no record/);
  assert.equal(existsSync(marker), false);
});

test("a command never runs if its runner is killed before it is released", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, log, marker } = place("killed");
  const script = `
    import { writeFileSync } from "node:fs";
    import { runCheck } from ${JSON.stringify(new URL("../src/checks.ts", import.meta.url).href)};
    await runCheck(${JSON.stringify(check("touch ran"))}, ${JSON.stringify(dir)}, ${JSON.stringify(log)}, process.env, {
      onStart: (pid) => {
        writeFileSync(${JSON.stringify(join(dir, "pid"))}, String(pid));
        process.kill(process.pid, "SIGKILL");
      },
    });
  `;
  const runner = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, encoding: "utf8" });
  assert.equal(runner.signal, "SIGKILL", runner.stderr);
  const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
  await until(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  }, "the gated shell to end");
  assert.equal(existsSync(marker), false);
});

/** A state directory of its own, with a work order of each of these repositories. */
function state(name: string, repos = ["/a"]) {
  const { dir } = place(name);
  const paths = statePaths({ SF_STATE_DIR: dir });
  const db = openDb(paths.db);
  const orders = repos.map((repo, i) => ({
    repo,
    orderId: createOrder(db, {
      factory: "t", repo, slug: `o${i}`, title: "o", goal: "g", direct: false, definitionHash: "h",
    }).orderId,
  }));
  return { dir, paths, db, orders };
}

const src = (file: string) => JSON.stringify(new URL(`../src/${file}`, import.meta.url).href);
/** Another process that takes a turn and then does `body`, with `db`, `turn`, and `runCheck`. */
function runner(dir: string, order: { repo: string; orderId: string }, body: string) {
  const script = `
    import { appendFileSync } from "node:fs";
    import { runCheck } from ${src("checks.ts")};
    import { openDb } from ${src("db.ts")};
    import { takeTurn } from ${src("test-line.ts")};
    import { statePaths } from "@sf/journal";
    const paths = statePaths({ SF_STATE_DIR: ${JSON.stringify(dir)} });
    const db = openDb(paths.db);
    const turn = await takeTurn(db, paths, ${JSON.stringify(order)});
    ${body}
  `;
  return spawn(process.execPath, ["--input-type=module", "-e", script], {
    cwd: import.meta.dirname,
    stdio: ["ignore", "inherit", "inherit"],
  });
}

/** A process group whose leader waits to be told to exit, with a member that stays on. */
async function processGroup(dir: string) {
  const leader = spawn("sh", ["-c", "sleep 100 >/dev/null 2>&1 & echo $!; read -r _"], {
    cwd: dir,
    detached: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const [out] = await once(leader.stdout, "data");
  const member = Number(out);
  return {
    pid: leader.pid!,
    member,
    async exitLeader() {
      const exited = once(leader, "exit");
      leader.stdin.end();
      await exited;
    },
    kill: () => process.kill(member, "SIGKILL"),
  };
}

const deadPid = () => spawnSync("true").pid!;

/** A ticket of a runner that is gone, with the group that it recorded. */
async function deadTicket(db: Db, order: { repo: string; orderId: string }, dir: string) {
  const group = await processGroup(dir);
  setTicketGroup(db, joinLine(db, { ...order, pid: deadPid() }), group.pid);
  return group;
}

/** Fails if the promise settles while there was time for it to. */
async function assertPending(promise: Promise<unknown>) {
  let settled = false;
  const done = () => (settled = true);
  promise.then(done, done);
  await sleep(700);
  assert.equal(settled, false);
}

test("runners take turns in the order of their tickets, and never overlap", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, db, orders } = state("fifo", ["/a", "/a", "/a"]);
  const events = join(dir, "events");
  // The write lock keeps each runner from the line until every ticket is reserved.
  const exits = transaction(db, () => {
    const runners = orders.map((order, i) => ({
      order,
      child: runner(dir, order, `
        appendFileSync(${JSON.stringify(events)}, "start ${i}\\n");
        await runCheck(${JSON.stringify(check("sleep 0.3"))}, ${JSON.stringify(dir)},
          ${JSON.stringify(join(dir, `${i}.log`))}, process.env, { onStart: turn.onStart });
        appendFileSync(${JSON.stringify(events)}, "end ${i}\\n");
        await turn.release();
      `),
    }));
    return runners.toReversed().map(({ order, child }) => {
      joinLine(db, { ...order, pid: child.pid! });
      return once(child, "exit");
    });
  });
  for (const exit of exits) assert.deepEqual(await exit, [0, null]);
  assert.equal(readFileSync(events, "utf8"), "start 2\nend 2\nstart 1\nend 1\nstart 0\nend 0\n");
  assert.deepEqual(lineTickets(db, "/a"), []);
});

test("other repositories and other databases do not wait", { timeout: TEST_LIMIT_MS }, async () => {
  const one = state("one", ["/a", "/b"]);
  const two = state("two");
  const turns = [
    await takeTurn(one.db, one.paths, one.orders[0]!),
    await takeTurn(one.db, one.paths, one.orders[1]!),
    await takeTurn(two.db, two.paths, two.orders[0]!),
  ];
  for (const turn of turns) await turn.release();
});

test("a turn waits for an outside holder of the repository lock", { timeout: TEST_LIMIT_MS }, async () => {
  const { paths, db, orders } = state("outside");
  const unlock = lock(repoLockPath(paths, "/a"));
  const taken = takeTurn(db, paths, orders[0]!);
  await assertPending(taken);
  unlock();
  const turn = await taken;
  assert.throws(() => lock(repoLockPath(paths, "/a"), 0), /locked/);
  await turn.release();
  lock(repoLockPath(paths, "/a"), 0)();
});

test("a dead runner without a check gives up its turn", { timeout: TEST_LIMIT_MS }, async () => {
  const { paths, db, orders } = state("childless", ["/a", "/a"]);
  joinLine(db, { ...orders[0]!, pid: deadPid() });
  const turn = await takeTurn(db, paths, orders[1]!);
  assert.deepEqual(lineTickets(db, "/a").map((ticket) => ticket.orderId), [orders[1]!.orderId]);
  await turn.release();
});

test("the check of a killed runner is stopped before the next turn", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, paths, db, orders } = state("sigkill", ["/a", "/a"]);
  const marker = join(dir, "running");
  const child = runner(dir, orders[0]!, `
    await runCheck(${JSON.stringify(check("touch running; sleep 100"))}, ${JSON.stringify(dir)},
      ${JSON.stringify(join(dir, "check.log"))}, process.env, { quiet: true, onStart: turn.onStart });
  `);
  await until(() => existsSync(marker), "the check to run");
  const group = lineTickets(db, "/a")[0]!.group!;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
  assert.equal(alive(-group), true);

  const turn = await takeTurn(db, paths, { ...orders[1]!, log: () => {} });
  assert.equal(alive(-group), false);
  await turn.release();
});

test("a group whose leader has exited keeps its turn, unsignalled", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, paths, db, orders } = state("survivor", ["/a", "/a"]);
  const group = await deadTicket(db, orders[0]!, dir);
  await group.exitLeader();
  const lines: string[] = [];
  const taken = takeTurn(db, paths, { ...orders[1]!, log: (line) => lines.push(line) });
  await assertPending(taken);
  // Throws if it was killed.
  process.kill(group.member, 0);
  assert.deepEqual(lines, [`waiting for the process group ${group.pid} of ${orders[0]!.orderId} to end`]);
  group.kill();
  await (await taken).release();
});

test("a turn keeps its group until it has ended, between checks and at release", { timeout: TEST_LIMIT_MS }, async () => {
  const { dir, paths, db, orders } = state("own", ["/a", "/a"]);
  const turn = await takeTurn(db, paths, { ...orders[0]!, log: () => {} });
  const [first, second] = [await processGroup(dir), await processGroup(dir)];
  await turn.onStart(first.pid);
  await first.exitLeader();

  const next = turn.onStart(second.pid);
  await assertPending(next);
  assert.equal(lineTickets(db, "/a")[0]!.group, first.pid);
  first.kill();
  await next;
  assert.equal(lineTickets(db, "/a")[0]!.group, second.pid);

  await second.exitLeader();
  const released = turn.release();
  const taken = takeTurn(db, paths, orders[1]!);
  await assertPending(Promise.race([released, taken]));
  second.kill();
  await released;
  await assert.rejects(turn.onStart(second.pid), /released/);
  await (await taken).release();
});

/** Orders of the test repository with a passed task, each on a branch of its own that adds the file of its name. */
function passedOrders(slugs: string[]) {
  const db = openDb(join(PROJECT_STATE_DIR, "sf.sqlite"));
  for (const slug of slugs) {
    const worktree = `${repo}.sf-${slug}`;
    git(repo, "worktree", "add", "-q", "-b", `sf/${slug}`, worktree);
    writeFileSync(join(worktree, slug), "yes\n");
    git(worktree, "add", slug);
    git(worktree, "commit", "-q", "-m", `add ${slug}`);
    const claimed = claimAttempt(db, {
      factory: "t", repo, slug, title: slug, goal: "g", definitionHash: "h", role: "implementer", checks: ["fixed"],
      minutes: 1, lastRunDir: 0, runDir: () => join(root, "runs", slug),
    });
    assert.ok("attemptId" in claimed);
    finishAttempt(db, claimed.attemptId, true);
  }
  return db;
}

const noted = () => (existsSync(ledger) ? readFileSync(ledger, "utf8").split("\n").filter(Boolean) : []);
const checking = (slug: string) => until(() => noted().some((l) => l.startsWith(`start ${slug} `)), `check of ${slug}`);
const inLine = (db: Db) => lineTickets(db, repo).map((ticket) => ticket.orderId.slice("t/".length));

function accept(slug: string) {
  const result = sf(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
}

/**
 * Waits for every merge to end. Then each order, in the order of landing, must have landed the very commit that its
 * check passed on, directly on the one before it, with its own file alone.
 */
async function assertLanded(db: Db, base: string, slugs: string[]) {
  await until(() => !db.prepare("SELECT 1 FROM merges").get(), "the merges to end");
  let main = base;
  for (const slug of slugs) {
    const order = db.prepare("SELECT state, merged_commit FROM orders WHERE slug = ?").get(slug)!;
    assert.equal(order.state, "merged", slug);
    const commit = order.merged_commit as string;
    assert.ok(noted().includes(`end ${slug} ${commit}`), slug);
    assert.equal(git(repo, "rev-parse", `${commit}^`), main);
    assert.equal(git(repo, "diff", "--name-only", main, commit), slug);
    main = commit;
  }
  assert.equal(git(repo, "rev-parse", "main"), main);
  assert.deepEqual(inLine(db), []);
}

const steps = () => noted().map((line) => line.split(" ").slice(0, 2).join(" "));

test("landings of one project check and merge in the order they asked", { timeout: TEST_LIMIT_MS }, async () => {
  const slugs = ["ant", "bee", "cat"];
  const db = passedOrders(slugs);
  const base = git(repo, "rev-parse", "main");
  writeFileSync(hold("ant"), "");
  accept("ant");
  await checking("ant");
  accept("bee");
  accept("cat");
  // Reserved by `sf merge` itself, whether or not the merge process has run yet.
  assert.deepEqual(inLine(db), slugs);
  rmSync(hold("ant"));

  await assertLanded(db, base, slugs);
  assert.deepEqual(steps(), slugs.flatMap((slug) => [`start ${slug}`, `end ${slug}`]));
  db.close();
});

test("a killed landing's check is stopped before the next, and its restart joins the back", { timeout: TEST_LIMIT_MS }, async () => {
  rmSync(ledger);
  const db = passedOrders(["dog", "eel", "fox"]);
  const base = git(repo, "rev-parse", "main");
  writeFileSync(hold("dog"), "");
  writeFileSync(hold("eel"), "");
  accept("dog");
  await checking("dog");
  accept("eel");
  const [dog] = lineTickets(db, repo);
  writeFileSync(join(root, "prior"), String(dog!.group));
  process.kill(dog!.pid, "SIGKILL");
  // Without a reconcile.
  await checking("eel");
  assert.equal(alive(-dog!.group!), false);

  accept("fox");
  rmSync(hold("dog"));
  assert.equal(sf(["reconcile"]).status, 0);
  assert.deepEqual(inLine(db), ["eel", "fox", "dog"]);
  rmSync(hold("eel"));
  await assertLanded(db, base, ["eel", "fox", "dog"]);
  assert.deepEqual(steps(), ["start dog", "start eel", "end eel", "start fox", "end fox", "start dog", "end dog"]);

  // With nothing waiting in line, a reconcile is what removes the ticket of a dead runner.
  joinLine(db, { orderId: "t/dog", repo, pid: deadPid() });
  assert.equal(sf(["reconcile"]).status, 0);
  assert.deepEqual(inLine(db), []);
  db.close();
});
