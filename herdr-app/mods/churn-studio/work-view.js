// The station row and the work accordion of the factory view. `view` is the ChurnStudio copy that draws them.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { readTextFile, run, terminals } from "herdr";
import { currentStation, explain, featureOf, recordedStations, STATIONS, stationCounts, workGroups } from "./work.js";

const ONE_ROW = 560;
const MORE = 20;
const OPEN_AT_START = ["Needs you", "In progress"];
const SETTLED = ["Completed", "Cancelled"];

const STATION_TEXT = {
  request: ["Request", "A request with the curator, not yet handed in."],
  plan: ["Plan", "A planner or spiker works out how to do it."],
  build: ["Build", "An implementer or another building role changes the code."],
  review: ["Review", "A reviewer reads the change."],
  test: ["Test", "A tester-fixer runs the checks and fixes what fails."],
  gate: ["Gate", "The merge: its turn in line, its checks, or your merge."],
};
const REQUEST_STATES = {
  running: ["The curator is working", "working"],
  asked: ["Has questions for you", "blocked"],
  drafted: ["Draft ready for you", "blocked"],
  failed: ["Failed", "blocked"],
  handed_in: ["Handed in", "muted"],
};
const TASK_TONE = { waiting: "muted", running: "working", passed: "done", failed: "blocked" };
const RESULT_TONE = {
  running: "working",
  reported: "done",
  no_report: "blocked",
  over_minutes: "blocked",
  over_diff: "blocked",
  lost: "blocked",
  not_started: "blocked",
  stopped: "muted",
};

const two = (n) => String(n).padStart(2, "0");

function when(iso) {
  const d = new Date(iso ?? "");
  if (Number.isNaN(d.getTime())) return "";
  const day = d.toDateString() === new Date().toDateString() ? "" : `${d.getMonth() + 1}/${d.getDate()} `;
  return `${day}${two(d.getHours())}:${two(d.getMinutes())}`;
}

const counted = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const note = (t, text, tone = "muted") => div().px(8).whitespace_normal().text_color(t[tone]).child(text);

// Connected dots, each with its name and how many are there now, and one sentence of totals.
export function stationRow(view, t, projects, state, items) {
  const counts = stationCounts(projects);
  const repos = new Set(projects.map((project) => project.repo));
  const mine = items.filter((item) => repos.has(item.repo));
  const waitingOnYou = new Set(mine.map((item) => (item.kind === "request" ? "request" : currentStation(item.record))));
  const rail = (visible) => div().flex_1().h(1).when(visible, (el) => el.bg(t.border));
  const dot = (station, first, last) => {
    const [name, about] = STATION_TEXT[station];
    const { now, recorded } = counts[station];
    const on = state.filter === station;
    const needs = waitingOnYou.has(station);
    const unit = station === "request" ? "request" : "order";
    const you = needs ? ", needs you" : "";
    const tip = `${about} Now: ${counted(now, unit)}${you}. Recorded: ${counted(recorded, unit)}.`;
    const tone = needs ? t.blocked : now ? t.working : t.muted;
    return view
      .row(t, `studio-station-${station}`, `${name}, ${now} now, ${recorded} recorded${you}`, on, (_e, cx) =>
        view.change({ filter: on ? null : station }, cx))
      .flex_1()
      .min_w(0)
      .px(0)
      .justify_center()
      .tooltip(tip)
      .child(v_flex().w_full().items_center().gap(4)
        .child(h_flex().w_full().items_center()
          .child(rail(!first))
          .child(div().w(12).h(12).flex_none().rounded(6).border(1).border_color(tone)
            .when(now > 0 || needs, (el) => el.bg(tone)))
          .child(rail(!last)))
        .child(div().when(on, (el) => el.font_semibold()).text_color(now || needs ? t.foreground : t.muted).child(name))
        .child(div().text_color(tone).child(needs ? `${now} !` : `${now}`)));
  };
  const size = view.panelWidth !== undefined && view.panelWidth < ONE_ROW ? 3 : STATIONS.length;
  const rows = [];
  for (let i = 0; i < STATIONS.length; i += size) rows.push(STATIONS.slice(i, i + size));
  const groups = workGroups(projects);
  const total = (name) => {
    const group = groups.find((g) => g.group === name);
    return group.entries.length + group.left;
  };
  return v_flex().flex_none().gap(4)
    .children(rows.map((row) => h_flex().children(row.map((station, i) => dot(station, i === 0, i === row.length - 1)))))
    .child(note(t, `${total("In progress")} active, ${total("Waiting")} waiting, ${mine.length} need you.`));
}

// Left-aligned, with the chevron before the title and the count at the right.
export function heading(view, t, id, title, count, open, action) {
  return view
    .row(t, id, `${open ? "Hide" : "Show"} ${title}, ${count}`, false, action)
    .child(div().flex_1().min_w(0).font_semibold().text_color(t.muted).child(`${open ? "▾" : "▸"} ${title}`))
    .child(div().flex_none().text_color(t.muted).child(`${count}`));
}

function requestList(view, t, projects, state, items, onItem) {
  const all = projects
    .flatMap((project) => project.requests.map((request) => ({ project, request })))
    .sort((a, b) => (b.request.updatedAt ?? "").localeCompare(a.request.updatedAt ?? ""));
  const limit = state.more.Requests ?? MORE;
  const rows = all.slice(0, limit).map(({ project, request }) => {
    const [words, tone] = REQUEST_STATES[request.state] ?? [request.state, "muted"];
    const item = items.find((i) => i.kind === "request" && i.repo === project.repo && i.id === request.request);
    const title = request.text.trim().split("\n")[0] || "Untitled request";
    const body = v_flex().flex_1().min_w(0)
      .child(div().truncate().child(title))
      .child(h_flex().gap(8)
        .child(div().text_color(t[tone]).child(words))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(projects.length > 1 ? project.label : ""))
        .child(nextAndTime(t, item, request.updatedAt)));
    if (!item) return v_flex().flex_none().px(8).py(4).child(body);
    return view
      .row(t, `studio-request-${item.key}`, `${item.action}: ${title}`, false, (_e, cx) => onItem(item, cx))
      .child(body);
  });
  return v_flex().flex_none().gap(4)
    .child(note(t, all.length ? "Recorded requests. Orders have no request record to filter by." : "No requests are recorded."))
    .children(rows)
    .when(all.length > limit, (el) => el.child(showMore(view, t, state, "Requests", all.length - limit)));
}

function showMore(view, t, state, name, left) {
  return view
    .row(t, `studio-more-${name}`, `Show ${MORE} more ${name.toLowerCase()}`, false, (_e, cx) =>
      view.change({ more: { ...state.more, [name]: (state.more[name] ?? MORE) + MORE } }, cx))
    .child(div().text_color(t.muted).child(`Show ${MORE} more (${left} left)`));
}

const nextAndTime = (t, item, at) =>
  h_flex().flex_none().gap(8)
    .when(Boolean(item), (el) => el.child(div().text_color(t.blocked).child(item.action)))
    .child(div().text_color(t.muted).child(when(at)));

export function accordion(view, t, projects, state, items, onItem) {
  if (state.filter === "request") return requestList(view, t, projects, state, items, onItem);
  const single = projects.length === 1;
  const itemOf = ({ project, order }) =>
    items.find((i) => i.kind === "order" && i.repo === project.repo && i.id === order.order);
  const station = state.filter;
  const limit = Object.fromEntries(SETTLED.map((name) => [name, state.more[name] ?? MORE]));
  const groups = workGroups(projects, { station, limit });
  const total = groups.reduce((sum, g) => sum + g.entries.length + g.left, 0);
  const live = new Set(terminals().map((terminal) => terminal.address));
  const summary = station
    ? `Showing orders with recorded work at ${STATION_TEXT[station][0]}: ${total}. There now: ${
      groups.flatMap((g) => g.entries).filter((e) => currentStation(e.order) === station).length}. Select the station again to show all.`
    : total ? "" : "No work orders yet.";

  return v_flex().flex_none().gap(8)
    .when(Boolean(summary), (el) => el.child(note(t, summary)))
    .children(groups.map(({ group, entries, left }) => {
      const open = state.groups[group] ?? OPEN_AT_START.includes(group);
      return v_flex().flex_none().gap(4)
        .child(heading(view, t, `studio-group-${group}`, group, entries.length + left, open, (_e, cx) =>
          view.change({ groups: { ...state.groups, [group]: !open } }, cx)))
        .when(open, (el) => el
          .when(!entries.length, (body) => body.child(note(t, "Nothing here.")))
          .children(entries.map((entry) => orderRow(view, t, entry, state, live, single, itemOf(entry), onItem)))
          // A count of hidden orders belongs only to the two settled groups.
          .when(left > 0, (body) => body.child(showMore(view, t, state, group, left))));
    }));
}

function orderRow(view, t, { key, project, order }, state, live, single, item, onItem) {
  const open = Boolean(state.open[key]);
  const id = `${project.repo} ${order.order}`;
  const title = order.title || order.slug;
  const station = currentStation(order);
  const at = station ? STATION_TEXT[station][0] : "";
  // With one project in view its name says nothing.
  const about = single ? explain(order) : [project.label, at].filter(Boolean).join(" · ");
  const header = view
    .row(t, `studio-order-${id}`, `${title}, ${open ? "hide" : "show"} details`, false, (_e, cx) =>
      view.change({ open: { ...state.open, [key]: !open } }, cx))
    .child(div().flex_none().text_color(t.muted).child(open ? "▾" : "▸"))
    .child(v_flex().flex_1().min_w(0)
      .child(div().truncate().child(title))
      .child(h_flex().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(about))
        .child(nextAndTime(t, item, order.updatedAt))));
  return v_flex().flex_none()
    .child(header)
    .when(open, (el) => el
      .when(Boolean(item), (body) => body.child(h_flex().pl(12).child(view
        .row(t, `studio-act-${id}`, `${item.action}: ${title}`, false, (_e, cx) => onItem(item, cx))
        .child(div().text_color(t.blocked).child(`${item.action}…`)))))
      .child(details(view, t, project, order, id, live)));
}

export function details(view, t, project, order, id, live) {
  const feature = featureOf(order, project);
  const facts = [
    feature && `Feature: ${feature}`,
    order.branch && `Branch: ${order.branch}`,
    order.updatedAt && `Last activity: ${when(order.updatedAt)}`,
    recordedStations(order).length && `Recorded: ${recordedStations(order).map((s) => STATION_TEXT[s][0]).join(", ")}`,
  ].filter(Boolean);
  return v_flex().flex_none().pl(16).pr(8).pb(8).gap(4)
    .child(div().whitespace_normal().child(explain(order)))
    .children(facts.map((fact) => div().whitespace_normal().text_color(t.muted).child(fact)))
    .children(order.tasks.map((task, i) => taskBlock(view, t, task, `${id} ${task.n ?? i + 1}`, live)));
}

function taskBlock(view, t, task, id, live) {
  const attempts = [...task.attempts].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return v_flex().flex_none().gap(4).pt(4)
    .child(h_flex().gap(8)
      .child(div().flex_1().min_w(0).truncate().font_semibold().child(task.title || task.role))
      .child(div().flex_none().text_color(t.muted).child(task.role))
      .child(div().flex_none().text_color(t[TASK_TONE[task.state]] ?? t.muted).child(task.state)))
    .children(attempts.map((attempt) => attemptBlock(view, t, attempt, `${id} ${attempt.attempt}`, live)))
    .children((task.proofs ?? []).map((proof) => proofBlock(view, t, proof, `${id} ${proof.name} ${proof.ranAt}`)));
}

function attemptBlock(view, t, attempt, id, live) {
  const running = attempt.result === "running";
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(attempt.startedAt)) / 60_000));
  const time = running ? `${minutes} of ${attempt.minutes} min` : when(attempt.endedAt);
  const facts = [
    attempt.stoppedBy ? `stopped by ${attempt.stoppedBy}` : attempt.outcome,
    attempt.changedLines != null && `±${attempt.changedLines}`,
    attempt.headCommit,
  ].filter(Boolean).join(" · ");
  const summaryKey = `summary ${id}`;
  const open = view.summaries.has(summaryKey);
  return v_flex().flex_none().gap(4)
    .child(h_flex().px(8).gap(8).items_center()
      .child(div().flex_none().text_color(t[RESULT_TONE[attempt.result]] ?? t.muted).child(attempt.result))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(facts))
      .child(div().flex_none().text_color(running && minutes > attempt.minutes ? t.blocked : t.muted).child(time))
      .when(Boolean(attempt.terminal) && live.has(attempt.terminal), (el) => el.child(view
        .row(t, `studio-peek-${id}`, `Peek at terminal ${attempt.terminal}`, false, () =>
          run("terminal.peek", { terminal: attempt.terminal }))
        .flex_none()
        .child("Peek"))))
    .when(Boolean(attempt.summary), (el) => el.child(view
      .row(t, `studio-summary-${id}`, `${open ? "Hide" : "Show"} summary`, false, (_e, cx) => {
        if (!view.summaries.delete(summaryKey)) view.summaries.add(summaryKey);
        cx.notify();
      })
      .child(div().flex_1().min_w(0).text_color(t.muted)
        .when(open, (text) => text.whitespace_normal().child(attempt.summary))
        .when(!open, (text) => text.truncate().child(`Summary: ${attempt.summary.split("\n")[0]}`)))));
}

async function logTail(path) {
  try {
    const text = await readTextFile(path);
    if (text === null) return [`(no log at ${path})`];
    return text.trimEnd().split("\n").slice(-30);
  } catch (e) {
    return [`Cannot read ${path}: ${e.message ?? e}`];
  }
}

function proofBlock(view, t, proof, id) {
  const passed = proof.passed && !proof.timedOut;
  const label = `${passed ? "✓" : "✗"} ${proof.name}${proof.timedOut ? " (timeout)" : ""}`;
  if (passed) return div().flex_none().px(8).text_color(t.done).child(label);
  const lines = view.logs.get(id);
  return v_flex().flex_none().gap(4)
    .child(view
      .row(t, `studio-proof-${id}`, `${proof.name} failed, ${lines ? "hide" : "show"} the last lines of its log`, false, (_e, cx) => {
        if (view.logs.delete(id)) {
          cx.notify();
          return;
        }
        cx.spawn(async (cx) => {
          view.logs.set(id, await logTail(proof.logPath));
          cx.notify();
        });
      })
      .child(div().text_color(t.blocked).child(`${label} ${lines ? "▴" : "▾"}`)))
    .when(Boolean(lines), (el) => el.child(v_flex().flex_none().p(8).rounded(8).bg(t.surface)
      .border(1).border_color(t.border).text_color(t.muted)
      .children(lines.map((line) => div().truncate().child(line || " ")))));
}
