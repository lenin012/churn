// Waits until the factory of the repository in the current folder has something for its driver, prints it as JSON
// lines, and exits. The arguments are the keys of the reasons already reported or handled, which are not printed again.
// It only reads: whoever runs it decides what to do, and an order that is ready to merge is not permission to merge it.
import { execFileSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";

function seconds(name, fallback) {
  const value = process.env[name];
  if (value === undefined) return fallback * 1000;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`${name} must be a positive number of seconds, not "${value}"`);
  return number * 1000;
}

function mainCheckout() {
  const repo = realpathSync(process.cwd());
  if (statSync(join(repo, ".git"), { throwIfNoEntry: false })?.isDirectory()) return repo;
  throw new Error(`run this from the main checkout of the repository; ${repo} has no .git directory`);
}

function read(...args) {
  const command = `sf ${args.join(" ")}`;
  try {
    // The roster and the outbox grow with the history, past the default limit of 1 MiB.
    const options = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: Infinity };
    return JSON.parse(execFileSync("sf", args, options));
  } catch (error) {
    throw new Error([`${command} failed: ${error.message}`, error.stderr?.trim()].filter(Boolean).join("\n"));
  }
}

async function wait(handled) {
  const poll = seconds("SF_DRIVER_POLL_SECONDS", 15);
  const longAttempt = seconds("SF_DRIVER_LONG_ATTEMPT_SECONDS", 1800);
  const grace = seconds("SF_DRIVER_IDLE_GRACE_SECONDS", 60);
  const heartbeat = seconds("SF_DRIVER_HEARTBEAT_SECONDS", 1800);
  const repo = mainCheckout();
  const started = Date.now();
  let cursor = 0;
  // When each order was first seen idle, and each draft that rests on no guess first seen waiting.
  let idle = new Map();
  let drafts = new Map();

  for (;;) {
    const outbox = read("outbox", "--json", "--after", String(cursor), "--repo", repo);
    const roster = read("roster", "--json");
    const { requests } = read("curate", "list", "--json");
    cursor = outbox.cursor;
    // An event says only that the order changed since the last poll, so its grace starts again.
    for (const { data } of outbox.events) idle.delete(data.orderId ?? data.id);

    const now = Date.now();
    const nextIdle = new Map();
    const nextDrafts = new Map();
    /** Whether the condition has held in every poll for the whole grace. */
    const lasted = (before, after, id) => {
      const since = before.get(id) ?? now;
      after.set(id, since);
      return now - since >= grace;
    };
    const found = [];
    const add = (reason, key, fields) => {
      if (!handled.has(key)) found.push({ reason, key, ...fields });
    };

    const orders = roster.repos.filter((entry) => entry.repo === repo).flatMap((entry) => entry.orders);
    for (const order of orders) {
      if (order.state !== "open" && order.state !== "blocked") continue;
      const id = order.order;
      const running = order.tasks.filter((task) => task.state === "running");
      // The task's state, not the attempt's end: an attempt has ended while its checks still run.
      const long = running
        .map((task) => task.attempts.at(-1))
        .find((attempt) => attempt && now - Date.parse(attempt.startedAt) >= longAttempt);
      if (order.merge) {
        const { askedAt, doing, by } = order.merge;
        add("merging", `merging:${id}:${askedAt}`, { order: id, doing, by });
      } else if (order.hold) {
        add("held", `held:${id}:${order.hold.at}`, { order: id, until: order.hold.until });
      } else if (order.state === "blocked") {
        add("blocked", `blocked:${id}:${order.updatedAt}`, { order: id, ownerAction: order.ownerAction });
      } else if (long) {
        const { attempt, startedAt } = long;
        add("long-attempt", `long-attempt:${attempt}`, { order: id, attempt, startedAt });
      } else if (
        !running.length && !order.waitsFor.length && !order.queued && order.foreman === null && order.linePlace === null
      ) {
        if (lasted(idle, nextIdle, id)) add("idle", `idle:${id}:${order.updatedAt}`, { order: id, mergeable: order.mergeable });
      }
    }

    for (const { request, repo: requestRepo, state, updatedAt, entries } of requests) {
      if (requestRepo !== repo) continue;
      if (state === "asked") add("answer", `answer:${request}:${updatedAt}`, { request });
      if (state !== "drafted") continue;
      const draft = entries.findLast((entry) => entry.kind === "order" || entry.kind === "feature");
      // The factory hands in a single order without assumptions by itself, so it is reported only if it stays drafted.
      const waits = draft.kind === "feature" || draft.order.assumptions.length;
      if (waits || lasted(drafts, nextDrafts, request)) add("hand-in", `hand-in:${request}:${updatedAt}`, { request });
    }
    idle = nextIdle;
    drafts = nextDrafts;

    if (found.length) return found;
    const left = heartbeat - (Date.now() - started);
    if (left <= 0) return [{ reason: "heartbeat" }];
    // A longer delay than a timer takes would fire at once.
    await new Promise((resolve) => setTimeout(resolve, Math.min(poll, left, 2 ** 31 - 1)));
  }
}

try {
  for (const line of await wait(new Set(process.argv.slice(2)))) console.log(JSON.stringify(line));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
