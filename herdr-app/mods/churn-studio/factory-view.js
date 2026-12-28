// The factory overview: header, counts, stations and the work tables.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, setShared, spaces, theme } from "herdr";
import * as C from "./controls.js";
import { openItem, shortId } from "./attention-view.js";
import { OPEN } from "./native.js";
import { accentButton, ago, badge, chip, icon, MONO, path, pill, press, text, tint } from "./ui.js";
import { details } from "./work-view.js";
import { currentStation, STATIONS, stationCounts, workGroups } from "./work.js";

const NAMES = { request: "Request", plan: "Plan", build: "Build", review: "Review", test: "Test", gate: "Gate" };
const WHY = {
  Answer: "Curator's question",
  Merge: "Merge is yours",
  Reply: "Blocked",
  Fix: "Blocked",
  Retry: "Failed",
  "Hand in": "Draft ready",
  Approve: "Patch to approve",
  Release: "Hold is stuck",
  "Start new work": "Reply unread",
};

const attemptsOf = (record) => Math.max(0, ...(record.tasks ?? []).map((task) => task.attempts.length));
const stationOf = (item) => (item.kind === "request" ? "request" : currentStation(item.record));

// Which columns still fit.
function columns(width) {
  return { compact: width < 720, attempts: width >= 820 };
}

const cell = (width, child) => h_flex().flex_none().w(width).items_center().when(Boolean(child), (el) => el.child(child));

function cells(t, fit, { mark, id, title, station, why, attempts, last, end }) {
  const columns = fit.compact
    ? [...(why ? [cell(140, why)] : [cell(78, station), cell(68, last).justify_end()])]
    : [cell(92, station), cell(158, why), ...(fit.attempts ? [cell(88, attempts)] : []), cell(104, last)];
  return [
    cell(fit.compact ? 40 : 48, mark).pl(12),
    cell(fit.compact ? 90 : 104, id).overflow_hidden(),
    h_flex().flex_1().min_w(0).pr(12).child(title),
    ...columns,
    cell(fit.compact ? (why ? 82 : 32) : 88, end).justify_end().pr(10),
  ];
}

const title = (value) => div().min_w(0).truncate().text_size(13).font_medium().child(value);
const mono = (t, value) => text(value, 12, t.muted).font_family(MONO).font_medium().min_w(0).truncate();

const table = (t, rows) =>
  v_flex().flex_none().rounded(10).border(1).border_color(t.border).bg(t.surface).overflow_hidden()
    .children(rows.map((row, i) => row.when(i > 0, (el) => el.border_t(1).border_color(t.border))));

const headerRow = (t, fit) => {
  const name = (value) => text(value, 12, t.muted).font_medium();
  return h_flex().flex_none().h(31).items_center().children(cells(t, fit, {
    id: name("Order"),
    title: name("Work"),
    station: name("Station"),
    why: name("Why it is here"),
    attempts: name("Attempts"),
    last: name("Last activity"),
  }));
};

const orderKey = (repo, order) => `${repo}\n${order}`;

const orderLine = (view, t, state, key, label) => {
  const open = Boolean(state.open[key]);
  return press(`order-${key}`, label, (_e, cx) => view.change({ open: { ...state.open, [key]: !open } }, cx))
    .w_full().h(open ? 41 : 39).when(open, (el) => el.bg(t.selected)).hover((s) => s.bg(open ? t.selected : t.hover));
};

function needsTable(view, t, fit, items, state, live, cx) {
  const expanded = items.some((item) => item.kind === "order" && state.open[orderKey(item.repo, item.id)]);
  const rows = items.map((item) => {
    const order = item.kind === "order" ? item.record : null;
    const key = order && orderKey(item.repo, item.id);
    const open = Boolean(key && state.open[key]);
    const act = (cx) => openItem(view, item, cx);
    const at = stationOf(item);
    const tries = order ? attemptsOf(order) : 0;
    const line = order
      ? orderLine(view, t, state, key, `${item.what}, ${open ? "hide" : "show"} details`)
      : press(`need-${item.key}`, `${item.action}: ${item.what}`, (_e, cx) => act(cx))
        .w_full().h(39).hover((s) => s.bg(t.hover));
    line.children(cells(t, fit, {
      mark: icon("alert", 15, t.blocked),
      id: mono(t, order ? order.slug ?? item.id : shortId(item.id)),
      title: title(item.what),
      station: at && chip(NAMES[at], t),
      why: pill(WHY[item.action] ?? item.action, t.blocked),
      attempts: text(tries ? `Attempt ${tries}` : "—", 12, t.muted),
      last: text(ago(item.record.updatedAt), 12, t.muted),
      end: open
        ? icon("chevron-down", 15, t.muted)
        : accentButton(t, `act-${item.key}`, item.action === "Start new work" ? "Start" : item.action, act),
    }));
    if (!open) return line;
    const project = view.projects.find((p) => p.repo === item.repo);
    return v_flex().flex_none().child(line)
      .child(details(view, t, project, order, `${item.repo} ${item.id}`, live, item, cx));
  });
  return table(t, fit.compact || expanded ? rows : [headerRow(t, fit), ...rows]);
}

function workTable(view, t, fit, entries, state, live, mark, cx) {
  const rows = entries.map(({ key, project, order }) => {
    const open = Boolean(state.open[key]);
    const at = currentStation(order);
    const tries = attemptsOf(order);
    const line = orderLine(view, t, state, key, order.title || order.slug)
      .children(cells(t, fit, {
        mark: mark(),
        id: mono(t, order.slug ?? order.order),
        title: title(order.title || order.slug),
        station: at && chip(NAMES[at], t),
        attempts: text(tries ? `Attempt ${tries}` : "—", 12, t.muted),
        last: text(ago(order.updatedAt), 12, t.muted),
        end: icon(open ? "chevron-down" : "chevron-right", 15, t.muted),
      }));
    return v_flex().flex_none().child(line)
      .when(open, (el) => el.child(details(view, t, project, order, `${project.repo} ${order.order}`, live, null, cx)));
  });
  return table(t, rows);
}

function section(view, t, state, name, count, color, openAtStart, body) {
  const open = state.groups[name] ?? openAtStart;
  return v_flex().flex_none().gap(8)
    .child(press(`group-${name}`, `${open ? "Hide" : "Show"} ${name}, ${count}`, (_e, cx) =>
      view.change({ groups: { ...state.groups, [name]: !open } }, cx))
      .h(26).px(6).gap(9).rounded(6).self_start()
      .child(icon(open ? "chevron-down" : "chevron-right", 14, t.muted))
      .child(text(name, 13.5).font_semibold())
      .child(badge(count, color ?? t.muted, color ? tint(color) : t.raised)))
    .when(open && count > 0, (el) => el.child(body()));
}

function countCard(t, label, count, name, color, fill) {
  return h_flex().flex_1().min_w(0).h(64).px(14).gap(12).items_center()
    .rounded(10).border(1).border_color(t.border).bg(t.surface)
    .child(h_flex().flex_none().size(34).rounded(8).bg(fill).items_center().justify_center()
      .child(icon(name, 17, color)))
    .child(v_flex()
      .child(text(label, 12, t.muted).font_medium())
      .child(text(`${count}`, 20).font_bold()));
}

function stationCards(view, t, projects, state, items, entries) {
  const tight = view.panelWidth !== undefined && view.panelWidth < 760;
  const counts = stationCounts(projects);
  const card = (station) => {
    const mine = items.filter((item) => stationOf(item) === station).length;
    const here = entries.filter(({ order }) => currentStation(order) === station);
    const running = here.filter(({ order }) => order.tasks.some((task) => task.state === "running")).length;
    const requests = station === "request" ? projects.flatMap((p) => p.requests).filter((r) => r.state === "running").length : 0;
    const merging = station === "gate" && here.some(({ order }) => order.merge);
    const note = requests ? `${requests} running` : merging ? "Merging" : running ? `${running} running`
      : counts[station].now ? `${counts[station].now} waiting` : "Idle";
    const on = state.filter === station;
    return press(`station-${station}`, `${NAMES[station]}, ${counts[station].now} now`, (_e, cx) =>
      view.change({ filter: on ? null : station }, cx))
      .flex_1().min_w(0).h(tight ? 61 : 93).rounded(10).border(1).border_color(on ? t.accent : t.border).bg(t.surface)
      .hover((s) => s.bg(t.raised))
      .child(v_flex().w_full().px(tight ? 9 : 16).gap(tight ? 2 : 5)
        .child(text(NAMES[station], 12, t.muted).font_semibold())
        .child(h_flex().gap(8).items_center()
          .child(text(`${counts[station].now}`, 22).font_bold())
          .when(mine > 0, (el) => el.child(h_flex().gap(3).items_center()
            .child(icon("alert", 12, t.blocked))
            .child(text(`${mine}`, 12, t.blocked).font_bold()))))
        .when(!tight, (el) => el.child(text(note, 12, t.muted))));
  };
  const arrow = () => h_flex().flex_none().w(tight ? 16 : 29).justify_center().items_center().child(icon("chevron-right", 14, t.muted));
  const size = view.panelWidth !== undefined && view.panelWidth < 500 ? 3 : STATIONS.length;
  const rows = [];
  for (let i = 0; i < STATIONS.length; i += size) rows.push(STATIONS.slice(i, i + size));
  return v_flex().flex_none().gap(8).children(rows.map((row) =>
    h_flex().items_center().children(row.flatMap((station, i) => (i ? [arrow(), card(station)] : [card(station)])))));
}

export function header(view, t, project, label) {
  const branch = spaces().find((s) => s.name === project?.name)?.branch ?? "main";
  return h_flex().flex_none().h(34).gap(10).items_center()
    .child(text(label, 18).font_bold())
    .when(Boolean(project), (el) => el
      .child(h_flex().flex_none().h(22).px(8).gap(6).rounded(6).items_center().bg(t.raised).border(1).border_color(t.border)
        .child(icon("git-branch", 12, t.muted))
        .child(text(branch, 12, t.muted).font_family(MONO).font_semibold()))
      .child(text(project.repo, 12, t.muted).font_family(MONO).flex_shrink(1).min_w(0).truncate()))
    
    .child(div().flex_1())
    .child(press("refresh", "Refresh factory data", (_e, cx) => view.refresh(cx, true)).gap(6)
      .child(text(view.dataAt ? `Updated ${Math.max(0, Math.floor((Date.now() - view.dataAt) / 1000))} s ago` : "Reading…", 12, t.muted)))
    .child(C.icon(t, "factory-both", path("panel-right"), "Terminals and factory", () => {
      run("layout.show", { id: "sheet" });
      run("layout.hide", { id: "rail" });
    }));
}

export function overviewBody(view, scope, state, items, live, cx) {
  const t = theme();
  const repos = new Set(scope.map((p) => p.repo));
  const mine = items.filter((item) => repos.has(item.repo) && (!state.filter || stationOf(item) === state.filter));
  const all = workGroups(scope);
  const groups = workGroups(scope, { station: state.filter === "request" ? null : state.filter });
  const size = (list, name) => {
    const group = list.find((g) => g.group === name);
    return group.entries.length + group.left;
  };
  const group = (name) => groups.find((g) => g.group === name).entries;
  const fit = columns((view.panelWidth ?? 1000) - 40);
  const spinner = () => icon("loader", 15, t.working);
  const still = (name, color) => () => icon(name, 15, color);
  const folded = (name, mark) =>
    section(view, t, state, name, size(groups, name), null, false, () => workTable(view, t, fit, group(name), state, live, mark, cx));

  // An opened order takes the room of the counts and stations.
  const reading = !state.filter && scope.some((p) => p.orders.some((o) => state.open[orderKey(p.repo, o.order)]));
  const needs = items.filter((i) => repos.has(i.repo)).length;

  const summary = [
    h_flex().flex_none().gap(10)
      .child(press("needs-page", `Needs you, ${needs}, all projects`, (_e, cx) => {
        setShared(OPEN, true);
        cx.notify();
      }).flex_1().min_w(0).rounded(10).line_height(1.618)
        .child(countCard(t, "Needs you", needs, "alert", t.blocked, tint(t.blocked))))
      .child(countCard(t, "In progress", size(all, "In progress"), "loader", t.working, tint(t.working)))
      .child(countCard(t, "Waiting", size(all, "Waiting"), "clock", t.muted, t.raised)),
    stationCards(view, t, scope, state, items.filter((i) => repos.has(i.repo)), all.flatMap((g) => g.entries)),
  ];
  return [
    ...(reading ? [] : summary),
    v_flex().flex_none().gap(10).pt(2)
      .child(section(view, t, state, "Needs you", mine.length, t.blocked, true, () => needsTable(view, t, fit, mine, state, live, cx)))
      .child(section(view, t, state, "In progress", size(groups, "In progress"), t.working, true, () =>
        workTable(view, t, fit, group("In progress"), state, live, spinner, cx)))
      .child(folded("Waiting", still("clock", t.muted)))
      .child(folded("Completed", still("chevron-right", t.done)))
      .child(folded("Cancelled", still("ellipsis", t.muted))),
  ];
}
