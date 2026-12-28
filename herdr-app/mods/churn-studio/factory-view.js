// The factory overview: header, counts, stations and the work tables.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, setShared, spaces, theme } from "herdr";
import * as C from "./controls.js";
import { openItem } from "./attention-view.js";
import { OPEN } from "./native.js";
import { accentButton, ago, badge, chip, dropdown, icon, MONO, path, pill, press, text, tint } from "./ui.js";
import { details } from "./work-view.js";
import {
  afterOf, atStation, currentStation, hiddenLine, shownLine, STATIONS, stationCounts, totalLine, workList,
} from "./work.js";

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
// The narrowest panel where the table has its header and every column, and the title still reads.
const WIDE = 860;
const SORT_CHOICES = [["newest", "Last activity"], ["oldest", "Oldest first"]];
const STATION_CHOICES = [["", "All stations"], ...STATIONS.map((station) => [station, NAMES[station]])];
const GROUP_LOOKS = {
  "Needs you": { mark: "alert", color: "blocked" },
  "In progress": { mark: "loader", color: "working" },
  Waiting: { mark: "clock", color: "muted", badge: "muted" },
  Completed: { mark: "check-circle", color: "done" },
  Cancelled: { mark: "x-circle", color: "muted", badge: "muted" },
};

const cell = (width, child) =>
  h_flex().flex_none().w(width).items_center().overflow_hidden().when(Boolean(child), (el) => el.child(child));

function cells(t, wide, { mark, id, title, station, why, attempts, last, end }) {
  const columns = wide
    ? [cell(92, station), cell(158, why), cell(88, attempts), cell(104, last)]
    : why ? [cell(140, why)] : [cell(78, station), cell(68, last).justify_end()];
  return [
    cell(wide ? 48 : 40, mark).pl(12),
    cell(wide ? 104 : 96, id).pr(8),
    h_flex().flex_1().min_w(0).pr(12).child(title),
    ...columns,
    cell(wide || why ? 88 : 32, end).justify_end().pr(10),
  ];
}

const title = (value) => div().min_w(0).truncate().text_size(13).font_medium().child(value);
const mono = (t, value) => text(value, 12, t.muted).font_family(MONO).font_medium().min_w(0).truncate();

const table = (t, rows) =>
  v_flex().flex_none().rounded(10).border(1).border_color(t.border).bg(t.surface).overflow_hidden()
    .children(rows.map((row, i) => row.when(i > 0, (el) => el.border_t(1).border_color(t.border))));

const headerRow = (t) => {
  const name = (value) => text(value, 12, t.muted).font_medium();
  return h_flex().flex_none().h(31).items_center().children(cells(t, true, {
    id: name("Order"),
    title: name("Work"),
    station: name("Station"),
    why: name("Why it is here"),
    attempts: name("Attempts"),
    last: name("Last activity"),
  }));
};

const orderKey = (repo, order) => `${repo}\n${order}`;

function workRow(view, t, wide, group, row, state, live, cx) {
  const { item, order, project } = row;
  const open = Boolean(order && state.open[row.key]);
  const act = (cx) => openItem(view, item, cx);
  const tries = order ? attemptsOf(order) : 0;
  const after = group === "Waiting" && wide && order ? afterOf(order) : "";
  const { mark, color } = GROUP_LOOKS[group];
  const id = item?.key ?? row.key;
  let line;
  if (order) {
    line = press(`order-${id}`, `${row.title}, ${open ? "hide" : "show"} details`, (_e, cx) =>
      view.change({ open: { ...state.open, [row.key]: !open } }, cx));
  } else if (item) {
    line = press(`need-${id}`, `${item.action}: ${row.title}`, (_e, cx) => act(cx));
  } else {
    line = h_flex().flex_none();
  }
  line.w_full().h(open ? 41 : 39).when(open, (el) => el.bg(t.selected));
  if (order || item) line.hover((s) => s.bg(open ? t.selected : t.hover));

  let end = order && icon(open ? "chevron-down" : "chevron-right", 15, t.muted);
  if (item && !open) {
    end = accentButton(t, `act-${id}`, item.action === "Start new work" ? "Start" : item.action, act);
  }
  line.children(cells(t, wide, {
    mark: icon(mark, 15, t[color]),
    id: mono(t, row.name).flex_shrink(1),
    title: title(row.title),
    station: row.station && chip(NAMES[row.station], t),
    why: item ? pill(WHY[item.action] ?? item.action, t.blocked) : after && pill(after, t.muted),
    attempts: tries > 0 && text(`Attempt ${tries}`, 12, t.muted),
    last: text(ago(row.updatedAt), 12, t.muted),
    end,
  }));
  if (!open) return line;
  return v_flex().flex_none().child(line)
    .child(details(view, t, project, order, `${row.repo} ${order.order}`, live, item, cx));
}

function section(view, t, state, { group, count }, body) {
  const open = state.groups[group] ?? group !== "Cancelled";
  const { color, badge: quiet } = GROUP_LOOKS[group];
  return v_flex().flex_none().gap(8)
    .child(press(`group-${group}`, `${open ? "Hide" : "Show"} ${group}, ${count}`, (_e, cx) =>
      view.change({ groups: { ...state.groups, [group]: !open } }, cx))
      .h(26).px(6).gap(9).rounded(6).self_start()
      .child(icon(open ? "chevron-down" : "chevron-right", 14, t.muted))
      .child(text(group, 13.5).font_semibold())
      .child(badge(count, t[color], quiet ? t.raised : tint(t[color]))))
    .when(open && count > 0, (el) => el.child(body()));
}

// The groups as tables. The first one that shows rows has the header.
function groupSections(view, t, wide, list, state, filtered, live, cx) {
  let header = wide;
  return list.groups.filter((g) => g.count || !filtered).map((g) =>
    section(view, t, state, g, () => {
      const rows = g.rows.map((row) => workRow(view, t, wide, g.group, row, state, live, cx));
      if (header) rows.unshift(headerRow(t));
      header = false;
      if (g.left) {
        rows.push(press(`more-${g.group}`, `Show ${g.left} more ${g.group}`, (_e, cx) =>
          view.change({ more: { ...state.more, [g.group]: true } }, cx))
          .w_full().h(37).px(18).justify_start().hover((s) => s.bg(t.hover))
          .child(text(`Show ${g.left} more`, 12, t.muted).font_semibold()));
      }
      return table(t, rows);
    }));
}

// The field shrinks first: the rest keeps its size.
function listControls(view, t, state, list) {
  const station = state.filter ?? "";
  const sort = SORT_CHOICES.find(([value]) => value === state.listSort)[1];
  const width = view.panelWidth ?? 1000;
  const field = view.query && C.filter(t, view.query, {
    clear: (cx) => {
      view.query.set_value("");
      cx.notify();
    },
  }).h(31).bg(t.surface);
  if (field && !C.hasKeyboard(view.query)) field.border_color(t.input);
  return h_flex().flex_none().h(31).gap(8).items_center()
    .child(div().flex_shrink(1).w(280).min_w(60).when(Boolean(field), (el) => el.child(field)))
    .child(dropdown(view, t, "list-station", STATION_CHOICES.find(([value]) => value === station)[1], STATION_CHOICES,
      station, (next, cx) => view.change({ filter: next || null }, cx)))
    .child(dropdown(view, t, "list-sort", `Sort: ${sort.toLowerCase()}`, SORT_CHOICES, state.listSort,
      (listSort, cx) => view.change({ listSort }, cx)))
    .child(div().flex_1())
    .when(width >= 460, (el) => el.child(text(totalLine(list), 12, t.muted)));
}

function filterLine(view, t, state, list) {
  const name = NAMES[state.filter];
  const clear = (_e, cx) => view.change({ filter: null }, cx);
  return h_flex().flex_none().h(28).gap(10).items_center()
    .child(text("Showing", 13, t.muted))
    .child(press("filter-chip", `Station: ${name}, remove the filter`, clear)
      .h(26).px(10).gap(8).rounded(7).border(1).border_color(t.accent).bg(t.selected)
      .child(text(`Station: ${name}`, 12).font_semibold())
      .child(icon("x", 12, t.muted)))
    .child(text(shownLine(list), 13, t.muted).flex_shrink(1).min_w(0).truncate())
    .child(div().flex_1())
    .child(press("filter-off", "Clear filter", clear).h(26).px(8).rounded(6).hover((s) => s.bg(t.hover))
      .child(text("Clear filter", 12, t.muted).font_semibold()));
}

function hiddenNote(view, t, count) {
  return h_flex().flex_none().min_h(44).px(14).py(6).gap(10).items_center()
    .rounded(10).border(1).border_color(t.input).border_dashed()
    .child(icon("eye", 14, t.muted))
    .child(div().flex_1().min_w(0).whitespace_normal().text_size(13).text_color(t.muted).child(hiddenLine(count)))
    .child(press("filter-show-all", "Show all", (_e, cx) => view.change({ filter: null }, cx))
      .h(26).px(8).rounded(6).hover((s) => s.bg(t.hover))
      .child(text("Show all", 12, t.muted).font_semibold()));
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

function stationCards(view, t, projects, state, items, entries, list) {
  const tight = view.panelWidth !== undefined && view.panelWidth < 760;
  const wide = (view.panelWidth ?? 1000) >= WIDE;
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
    const peeks = wide ? atStation(list, station) : [];
    const peek = ({ name, group }) => h_flex().h(16).gap(6).items_center()
      .child(icon(GROUP_LOOKS[group].mark, 12, t[GROUP_LOOKS[group].color]))
      .child(mono(t, name).flex_shrink(1));
    const box = press(`station-${station}`, `${NAMES[station]}, ${counts[station].now} now`, (_e, cx) =>
      view.change({ filter: on ? null : station }, cx))
      .flex_1().min_w(0).h(tight ? 61 : wide ? 113 : 93).rounded(10).border(1).border_color(on ? t.accent : t.border)
      .bg(on ? t.selected : t.surface)
      .hover((s) => s.bg(on ? t.selected : t.raised));
    // With order ids under it, the count stays at the top of every card.
    if (wide) box.items_start().pt(12);
    return box
      .child(v_flex().w_full().min_w(0).px(tight ? 9 : 16).gap(tight ? 2 : wide ? 3 : 5)
        .child(text(NAMES[station], 12, t.muted).font_semibold())
        .child(h_flex().gap(8).items_center()
          .child(text(`${counts[station].now}`, 22).font_bold())
          .when(mine > 0, (el) => el.child(h_flex().gap(3).items_center()
            .child(icon("alert", 12, t.blocked))
            .child(text(`${mine}`, 12, t.blocked).font_bold()))))
        .when(!tight && !peeks.length, (el) => el.child(text(note, 12, t.muted)))
        .children(peeks.map(peek)));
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
  const mine = items.filter((item) => repos.has(item.repo));
  const query = view.query?.value().trim() ?? "";
  // The counts and the stations are of all the work, whatever the list is filtered to.
  const all = workList(scope, mine);
  const list = workList(scope, mine, {
    station: state.filter, query, sort: state.listSort, expanded: state.more.Completed,
  });
  const size = (name) => all.groups.find((g) => g.group === name).count;
  const wide = (view.panelWidth ?? 1000) >= WIDE;
  const filtered = Boolean(state.filter || query);
  const hidden = list.open.all - list.open.shown;
  // An opened order takes the room of the counts, stations and controls.
  const reading = !filtered && scope.some((p) => p.orders.some((o) => state.open[orderKey(p.repo, o.order)]));
  const needs = mine.length;

  const summary = [
    h_flex().flex_none().gap(10)
      .child(press("needs-page", `Needs you, ${needs}, all projects`, (_e, cx) => {
        setShared(OPEN, true);
        cx.notify();
      }).flex_1().min_w(0).rounded(10).line_height(1.618)
        .child(countCard(t, "Needs you", needs, "alert", t.blocked, tint(t.blocked))))
      .child(countCard(t, "In progress", size("In progress"), "loader", t.working, tint(t.working)))
      .child(countCard(t, "Waiting", size("Waiting"), "clock", t.muted, t.raised)),
    stationCards(view, t, scope, state, mine, scope.flatMap((p) => p.orders.map((order) => ({ order }))), all),
  ];
  return [
    ...(reading ? [] : [...summary, listControls(view, t, state, list)]),
    ...(state.filter ? [filterLine(view, t, state, list)] : []),
    v_flex().flex_none().gap(10).pt(2)
      .children(groupSections(view, t, wide, list, state, filtered, live, cx))
      .when(Boolean(query) && !list.found, (el) => el.child(text(`No order matches “${query}”.`, 13, t.muted).px(6)))
      .when(Boolean(state.filter) && hidden > 0, (el) => el.child(hiddenNote(view, t, hidden))),
  ];
}
