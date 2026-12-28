// The orders of the roster as work: stations, groups and one sentence for each. No Herdr imports: `node --test` runs this.
// The rules are those of packages/cli/src/dashboard-line.ts, which a mod cannot import.

export const STATIONS = ["request", "plan", "build", "review", "test", "gate"];
export const GROUPS = ["Needs you", "In progress", "Waiting", "Completed", "Cancelled"];

// Every role that is not here builds.
const ROLE_STATIONS = { planner: "plan", spiker: "plan", reviewer: "review", "tester-fixer": "test" };
export const stationOfRole = (role) => ROLE_STATIONS[role] ?? "build";

const MERGE_FAILURES = { conflict: "a conflict with the target", check: "a failed check", review: "a change that needs a new review" };

const isSettled = (order) => order.state === "merged" || order.state === "cancelled";
const running = (order) => order.tasks.find((task) => task.state === "running");

// Whether a merge failed and no worker has started since.
export const awaitsFix = (order) =>
  Boolean(order.mergeFailure) &&
  !order.tasks.some((task) =>
    task.attempts.some((a) => a.result !== "not_started" && a.startedAt >= order.mergeFailure.at));
export const isBlocked = (order) => order.state === "blocked" && !order.hold && !order.merge;
export const isReady = (order) =>
  order.state === "open" && Boolean(order.mergeable) && !order.hold && !order.merge && !order.foreman && !order.queued &&
  !awaitsFix(order);
// The roster does not give the merge policy, so a ready order waits for the owner only when Churn says so.
export const awaitsOwnerMerge = (order) => isReady(order) && order.ownerAction?.kind === "merge";
// A hold that waits for a cancelled order never ends by itself. `orders` are those of the held order's repository.
export const isUnsatisfied = (order, orders) =>
  Boolean(order.hold?.until) && !isSettled(order) &&
  orders.some((o) => o.order === order.hold.until && o.state === "cancelled");

// A tester-fixer's own checks also take a place in the line, so a running task is not at the gate by that alone.
const inLine = (order) => order.linePlace != null && !running(order);
const atGate = (order) =>
  Boolean(order.merge) || inLine(order) || awaitsFix(order) || order.ownerAction?.kind === "merge";

export function recordedStations(order) {
  const found = new Set(order.tasks.map((task) => stationOfRole(task.role)));
  if (atGate(order) || order.mergeFailure || order.state === "merged") found.add("gate");
  return STATIONS.filter((station) => found.has(station));
}

// Also takes a request of the curator. Null: nowhere now.
export function currentStation(order) {
  if (order.request !== undefined) return order.state === "handed_in" || order.state === "discarded" ? null : "request";
  if (isSettled(order)) return null;
  if (atGate(order)) return "gate";
  const task =
    running(order) ??
    order.tasks.findLast((failed, i) =>
      failed.state === "failed" && !order.tasks.slice(i + 1).some((t) => t.role === failed.role && t.state === "passed")) ??
    order.tasks.find((t) => t.state === "waiting");
  return task ? stationOfRole(task.role) : null;
}

function entriesOf(projects) {
  const entries = new Map();
  for (const project of projects) {
    for (const order of project.orders) {
      const key = `${project.repo}\n${order.order}`;
      if (!entries.has(key)) entries.set(key, { key, repo: project.repo, project, order });
    }
  }
  return [...entries.values()];
}

// `now` is where work is, `recorded` what has a record there, also of settled orders.
export function stationCounts(projects) {
  const counts = Object.fromEntries(STATIONS.map((station) => [station, { now: 0, recorded: 0 }]));
  const count = (station, field) => {
    if (station) counts[station][field]++;
  };
  for (const { order } of entriesOf(projects)) {
    count(currentStation(order), "now");
    for (const station of recordedStations(order)) count(station, "recorded");
  }
  for (const request of projects.flatMap((project) => project.requests)) {
    count(currentStation(request), "now");
    count("request", "recorded");
  }
  return counts;
}

// `orders` are those of the order's repository.
export function groupOf(order, orders = []) {
  // A patch of the project home waits for the owner, also once its order has merged.
  if (order.homePatch) return "Needs you";
  if (order.state === "merged") return "Completed";
  if (order.state === "cancelled") return "Cancelled";
  if (order.hold) return isUnsatisfied(order, orders) ? "Needs you" : "Waiting";
  if (isBlocked(order) || awaitsOwnerMerge(order)) return "Needs you";
  if (running(order) || order.foreman || order.merge) return "In progress";
  return "Waiting";
}

// Every group, also an empty one.
export function workGroups(projects) {
  const entries = entriesOf(projects);
  return GROUPS.map((group) => ({
    group,
    entries: entries.filter((entry) => groupOf(entry.order, entry.project.orders) === group),
  }));
}

// A reason as Churn records it, written as a sentence.
export const asSentence = (value) => `${value.charAt(0).toUpperCase()}${value.slice(1)}${/[.!?]$/.test(value) ? "" : "."}`;

// The row the arrow keys go to in a dropdown list of `[value, label]`, around both ends.
export function stepChoice(choices, at, by) {
  const place = choices.findIndex(([value]) => value === at);
  return choices[(place + by + choices.length) % choices.length][0];
}

// Splits text at `**bold**` and backtick code, the two marks that are drawn. An unclosed mark stays as typed.
// Stars beside a word or a slash are a glob, not a mark.
const MARKED = /`([^`\n]+)`|(?<![\w*/])\*\*(?=[^\s*])((?:`[^`\n]*`|[^`\n])*?[^\s*])\*\*(?![\w*/])/g;

export function markRuns(value, bold = false) {
  const runs = [];
  const add = (text, code = false) => text && runs.push({ text, bold, code });
  let from = 0;
  for (const found of value.matchAll(MARKED)) {
    add(value.slice(from, found.index));
    if (found[1] === undefined) runs.push(...markRuns(found[2], true));
    else add(found[1], true);
    from = found.index + found[0].length;
  }
  add(value.slice(from));
  return runs;
}

export const shortId = (request) => `REQ-${request.slice(-3)}`;
// How many completed orders show before "Show more".
const COMPLETED_SHOWN = 3;
const OPEN_GROUPS = ["Needs you", "In progress", "Waiting"];

const newest = (a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
const distinct = (rows) => new Set(rows.map((row) => row.key)).size;

const orderRow = ({ key, repo, project, order }) => ({
  key, repo, project, order, item: null,
  name: order.slug ?? order.order,
  title: order.title || order.slug,
  station: currentStation(order),
  updatedAt: order.updatedAt,
});

function needRow(item, projects) {
  const order = item.kind === "order" ? item.record : null;
  return {
    key: `${item.repo}\n${item.id}`,
    repo: item.repo,
    project: projects.find((project) => project.repo === item.repo),
    order,
    item,
    name: order ? order.slug ?? item.id : shortId(item.id),
    title: item.what,
    station: order ? currentStation(order) : "request",
    updatedAt: item.record.updatedAt,
  };
}

// A request that the curator is working on is work in progress too.
const curating = (project) => project.requests.filter((request) => request.state === "running").map((request) => ({
  key: `${project.repo}\n${request.request}`,
  repo: project.repo,
  project,
  order: null,
  item: null,
  name: shortId(request.request),
  title: (request.text ?? "").trim().split("\n")[0] || "Untitled request",
  station: "request",
  updatedAt: request.updatedAt,
}));

// The work list: its groups under a station filter and a text filter, and the counts around them.
// `needs`: the attention items of the same projects. An order listed there is not listed again.
export function workList(projects, needs, { station = null, query = "", sort = "newest", expanded = false } = {}) {
  const needRows = needs.map((item) => needRow(item, projects));
  const listed = new Set(needRows.map((row) => row.key));
  const grouped = workGroups(projects).map(({ group, entries }) => {
    if (group === "Needs you") return { group, rows: needRows };
    const rows = entries.filter((entry) => !listed.has(entry.key)).map(orderRow);
    return { group, rows: group === "In progress" ? [...rows, ...projects.flatMap(curating)] : rows };
  });

  const wanted = query.trim().toLowerCase();
  const matches = (row) => !wanted || [row.name, row.title].some((value) => value?.toLowerCase().includes(wanted));
  const there = (row) => !station || row.station === station;
  const all = grouped.flatMap(({ rows }) => rows);
  const open = grouped.filter(({ group }) => OPEN_GROUPS.includes(group)).flatMap(({ rows }) => rows.filter(matches));

  return {
    total: distinct(all),
    found: distinct(all.filter(matches)),
    open: { shown: distinct(open.filter(there)), all: distinct(open) },
    groups: grouped.map(({ group, rows }) => {
      let shown = rows.filter((row) => matches(row) && there(row)).sort(newest);
      const count = shown.length;
      if (group === "Completed" && !wanted && !expanded) shown = shown.slice(0, COMPLETED_SHOWN);
      if (sort === "oldest") shown.reverse();
      return { group, rows: shown, count, left: count - shown.length };
    }),
  };
}

// The first rows of a station's open work, for its card.
export function atStation(list, station, limit = 2) {
  const rows = list.groups
    .filter(({ group }) => OPEN_GROUPS.includes(group))
    .flatMap(({ group, rows }) => rows.filter((row) => row.station === station).map((row) => ({ ...row, group })));
  return [...new Map(rows.map((row) => [row.key, row])).values()].slice(0, limit);
}

export function afterOf(order) {
  const [first, ...rest] = order.waitsFor ?? [];
  return first ? `After ${first.slug}${rest.length ? ` +${rest.length}` : ""}` : "";
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
export const totalLine = ({ found, total }) =>
  found === total ? plural(total, "order") : `${found} of ${plural(total, "order")}`;
export const shownLine = ({ open }) => `${open.shown} of ${plural(open.all, "open order")}`;
export const quietLine = (count) =>
  `${count ? `${plural(count, "order")} ${count === 1 ? "is" : "are"}` : "Nothing is"} in progress. ` +
  "The factory will ask when a decision is yours.";
export const hiddenLine = (count) =>
  `${plural(count, "order")} at other stations ${count === 1 ? "is" : "are"} hidden by this filter.`;

const sentence = (text) => {
  const line = text.trim().split("\n")[0];
  return /[.!?]$/.test(line) ? line : `${line}.`;
};

export function explain(order) {
  if (order.homePatch) return "A patch of the project home waits for your approval.";
  if (order.state === "merged") return order.mergedCommit ? `Merged as ${order.mergedCommit}.` : "Merged.";
  if (order.state === "cancelled") return "Cancelled.";
  if (order.hold) {
    return sentence(`Held by ${order.hold.by ?? "the owner"}${order.hold.until ? ` until ${order.hold.until}` : ""}`);
  }
  if (isBlocked(order)) {
    const lead = order.ownerAction?.kind === "merge" ? "Waits for your merge" : "Blocked";
    return order.reason ? sentence(`${lead}: ${order.reason}`) : `${lead}.`;
  }
  if (order.allowanceHold) {
    const { provider, role, until } = order.allowanceHold;
    return sentence(`The ${role} waits for the ${provider} allowance${until ? ` until ${until}` : ""}`);
  }
  if (order.waitsFor?.length) return sentence(`Waits for ${order.waitsFor.map((w) => w.title || w.slug).join(", ")}`);
  if (order.queued && !order.merge && !running(order)) return "Queued, and not started yet.";
  if (order.foreman) return "The foreman is deciding the next step.";
  if (order.merge) {
    return order.merge.doing === "checking" ? "The checks for the merge are running." : "Waits its turn to merge.";
  }
  if (awaitsFix(order)) {
    return `The merge stopped on ${MERGE_FAILURES[order.mergeFailure.cause] ?? "an error"}, and no fix has started.`;
  }
  if (isReady(order)) return "Ready to merge.";
  const task = running(order);
  if (task) return `The ${task.role} is working.`;
  if (inLine(order)) return `Waits in the test line, place ${order.linePlace}.`;
  if (order.reason) return sentence(order.reason);
  if (!order.tasks.length) return "Handed in, no task yet.";
  const at = currentStation(order);
  const next = order.tasks.find((t) => stationOfRole(t.role) === at && (t.state === "failed" || t.state === "waiting"));
  if (!next) return "Nothing is running.";
  return next.state === "failed" ? `The ${next.role} task failed.` : `The ${next.role} has not started.`;
}

const attemptsIn = (tasks) => tasks.flatMap((task) => task.attempts);

function gateStage(order) {
  if (order.state === "merged") return { state: "done", note: "Merged" };
  if (order.merge) return { state: "running", note: order.merge.doing === "checking" ? "Checking" : "Waits its turn" };
  if (awaitsFix(order)) return { state: "failed", note: "Merge failed" };
  if (order.ownerAction?.kind === "merge") return { state: "waiting", note: "Your merge" };
  return { state: "ahead", note: "Not reached" };
}

// One entry for each station of an order's stage line. `state`: done, running, failed, waiting, ahead or none.
export function stagesOf(order) {
  const recorded = recordedStations(order);
  return STATIONS.map((station, at) => {
    if (station === "request") return { station, state: "done", note: "Handed in" };
    if (station === "gate") return { station, ...gateStage(order) };
    const tasks = order.tasks.filter((task) => stationOfRole(task.role) === station);
    if (!tasks.length) {
      const passed = recorded.some((other) => STATIONS.indexOf(other) > at);
      return passed ? { station, state: "none", note: "No task" } : { station, state: "ahead", note: "Not reached" };
    }
    const tries = attemptsIn(tasks).length;
    const many = tries > 1 ? `${tries} attempts` : "";
    if (tasks.some((task) => task.state === "running")) return { station, state: "running", note: many || "Running" };
    const failed = tasks.some((task, i) =>
      task.state === "failed" && !tasks.slice(i + 1).some((t) => t.role === task.role && t.state === "passed"));
    if (failed) return { station, state: "failed", note: many ? `Failed, ${many}` : "Failed" };
    if (tasks.every((task) => task.state === "passed")) return { station, state: "done", note: many || "Passed" };
    return { station, state: "waiting", note: "Waiting" };
  });
}

// The latest proof of each check, with how often it ran and failed.
export function checksOf(order) {
  const proofs = order.tasks.flatMap((task) => task.proofs ?? []).toSorted((a, b) => a.ranAt.localeCompare(b.ranAt));
  const passed = (proof) => proof.passed && !proof.timedOut;
  return [...new Set(proofs.map((proof) => proof.name))].map((name) => {
    const runs = proofs.filter((proof) => proof.name === name);
    const last = runs.at(-1);
    return { ...last, ok: passed(last), runs: runs.length, failures: runs.filter((proof) => !passed(proof)).length };
  });
}

// The title of the sliced feature that an order belongs to, or null.
export function featureOf(order, project) {
  const feature = project.features?.find(
    (f) => f.order === order.order || f.slices?.some((slice) => slice.order === order.order));
  return feature?.title ?? null;
}
