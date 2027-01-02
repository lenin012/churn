// Waits until the factory of the repository in the current folder has something for its driver, prints it as JSON
// lines, and exits. The arguments are the keys of the reasons already reported or handled, which are not printed again.
// With `--after` and the cursor of the last lines, it also reports what landed on the default branch since then.
// It only reads: whoever runs it decides what to do, and an order that is ready to merge is not permission to merge it.
import { execFileSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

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

function read(churn, timeout, ...args) {
  const command = `churn ${args.join(" ")}`;
  try {
    // The roster and the outbox grow with the history, past the default limit of 1 MiB.
    const options = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: Infinity,
      ...(timeout && { timeout, killSignal: "SIGKILL" }) };
    return JSON.parse(execFileSync(churn, args, options));
  } catch (error) {
    if (timeout && error.code === "ETIMEDOUT") throw error;
    const stderr = error.stderr?.trim();
    // `churn` prints the error that ended it last; an earlier warning may mention a lock without that.
    const locked = error.status === 1 && stderr?.split("\n").at(-1) === "database is locked";
    throw Object.assign(new Error([`${command} failed: ${error.message}`, stderr].filter(Boolean).join("\n")), { locked });
  }
}

export async function wait(handled, after, { repo, read, timedRead, now, delay, poll, longAttempt, grace, heartbeat, deadline, graceState }) {
  const started = now();
  let cursor = after ?? 0;
  // With no cursor to start from, what the first poll holds is history, not news.
  let baseline = after === undefined;
  // When each order was first seen idle, and each draft that rests on no guess first seen waiting.
  let idle = new Map(graceState?.idle ?? []);
  let drafts = new Map(graceState?.drafts ?? []);
  const withState = (lines) => graceState === undefined ? lines : lines.map((line) => ({ ...line,
    graceState: { idle: [...idle], drafts: [...drafts] } }));
  // The polls in a row that a locked database stopped. A poll counts only once all its reads have answered.
  let locks = 0;
  const remaining = () => Math.min(heartbeat, deadline ?? Infinity) - (now() - started);
  // A longer delay than a timer takes would fire at once.
  const pause = (left) => delay(Math.min(poll, left, 2 ** 31 - 1));

  for (;;) {
    const expired = () => withState([{ reason: "heartbeat", ...(baseline ? {} : { cursor }) }]);
    const get = (...args) => {
      if (deadline === undefined) return read(...args);
      const remaining = deadline - (now() - started);
      if (remaining <= 0) throw Object.assign(new Error("deadline"), { code: "ETIMEDOUT" });
      return timedRead(Math.max(1, Math.floor(remaining)), ...args);
    };
    let outbox, roster, requests;
    try {
      outbox = get("outbox", "--json", "--after", String(cursor), "--repo", repo);
      roster = get("roster", "--json", "--short");
      ({ requests } = get("curate", "list", "--json", "--short"));
      if (deadline !== undefined && now() - started >= deadline) return expired();
    } catch (error) {
      if (deadline !== undefined && error.code === "ETIMEDOUT") return expired();
      if (!error.locked) throw error;
      const left = remaining();
      if (left <= 0) return expired();
      if (++locks === 3) throw error;
      await pause(left);
      continue;
    }
    locks = 0;
    cursor = outbox.cursor;
    // An event says only that the order changed since the last poll, so its grace starts again.
    for (const { data } of outbox.events) idle.delete(data.orderId ?? data.id);

    const at = now();
    const nextIdle = new Map();
    const nextDrafts = new Map();
    /** Whether the condition has held in every poll for the whole grace. */
    const lasted = (before, after, id) => {
      const since = before.get(id) ?? at;
      after.set(id, since);
      return at - since >= grace;
    };
    const found = [];
    const add = (reason, key, fields) => {
      if (!handled.has(key)) found.push({ reason, key, ...fields });
    };

    const entries = roster.repos.filter((entry) => entry.repo === repo);
    const orders = entries.flatMap((entry) => entry.orders);
    // A slice lands on its feature's branch; the order that lands the feature is what reaches the default branch.
    const features = entries.flatMap((entry) => entry.features ?? []);
    const slices = new Set(features.flatMap((feature) => feature.slices.map((slice) => slice.order)));
    for (const { name, data } of baseline ? [] : outbox.events) {
      if (name === "order.merged" && !slices.has(data.id)) add("merged", `merged:${data.id}`, { order: data.id });
    }
    baseline = false;
    for (const order of orders) {
      if (order.homePatch) add("home-patch", `home-patch:${order.order}`, { order: order.order });
      if (order.state !== "open" && order.state !== "blocked") continue;
      const id = order.order;
      const running = order.tasks.filter((task) => task.state === "running");
      // The task's state, not the attempt's end: an attempt has ended while its checks still run.
      const long = running
        .map((task) => task.attempts.at(-1))
        .find((attempt) => attempt && at - Date.parse(attempt.startedAt) >= longAttempt);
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

    // One line for the orders that one limit holds, keyed by the limit alone: its reading changes between polls.
    const holds = Map.groupBy(orders.filter((order) => order.allowanceHold), ({ allowanceHold }) => {
      const { window, model, until } = allowanceHold;
      return ["allowance-hold", window, encodeURIComponent(model ?? ""), until ?? ""].join(":");
    });
    for (const [key, held] of holds) {
      add("allowance-hold", key, { until: held[0].allowanceHold.until, orders: held.map((order) => order.order) });
    }

    for (const { request, repo: requestRepo, state, reason, updatedAt, entries } of requests) {
      if (requestRepo !== repo) continue;
      if (state === "asked") add("answer", `answer:${request}:${updatedAt}`, { request });
      if (state === "failed") add("request-failed", `request-failed:${request}:${updatedAt}`, { request, message: reason });
      if (state !== "drafted") continue;
      const draft = entries.findLast((entry) => entry.kind === "order" || entry.kind === "feature");
      // The factory hands in a single order without assumptions by itself, so it is reported only if it stays drafted.
      const waits = draft.kind === "feature" || draft.order.assumptions.length;
      if (waits || lasted(drafts, nextDrafts, request)) add("hand-in", `hand-in:${request}:${updatedAt}`, { request });
    }
    idle = nextIdle;
    drafts = nextDrafts;

    if (found.length) return withState(found.map((line) => ({ ...line, cursor })));
    const left = remaining();
    if (left <= 0) return withState([{ reason: "heartbeat", cursor }]);
    await pause(left);
  }
}

if (import.meta.main) try {
  const { values, positionals } = parseArgs({ options: { after: { type: "string" }, codex: { type: "boolean" },
    churn: { type: "string" }, "grace-state": { type: "string" } }, allowPositionals: true });
  if (values.codex && (!values.churn || !values.churn.startsWith("/"))) throw new Error("Codex wait requires an absolute --churn path");
  const options = {
    poll: seconds("CHURN_DRIVER_POLL_SECONDS", 15),
    longAttempt: seconds("CHURN_DRIVER_LONG_ATTEMPT_SECONDS", 1800),
    grace: seconds("CHURN_DRIVER_IDLE_GRACE_SECONDS", 60),
    heartbeat: seconds("CHURN_DRIVER_HEARTBEAT_SECONDS", 1800),
    repo: mainCheckout(), read: (...args) => read("churn", undefined, ...args), now: Date.now,
    ...(values.codex && { deadline: 20_000, graceState: values["grace-state"] ? JSON.parse(values["grace-state"]) : {},
      timedRead: (timeout, ...args) => read(values.churn, timeout, ...args) }),
    delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
  for (const line of await wait(new Set(positionals), values.after, options)) console.log(JSON.stringify(line));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
