// Ported from Herdr Power Tools (https://github.com/stefanoginella/herdr-powertools), commit 95cf11b:
// packages/hide-names/mods/side-names/agents.js (a plain agent's row, its state mark, its click and the
// agent order). The rows of factory orders are Studio's own.
// Copyright 2026 Stefano Ginella, Apache License 2.0. Power Tools' files derive from Herdr (https://herdr.dev),
// also Apache License 2.0. Modified for Churn Studio.
//
// The "Agents" part of the sidebar: the factory's orders, or without a factory the terminals' agents.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, run, setAgentOrder, setShared, shared } from "herdr";
import { OPEN, showTerminals, SUMMARY } from "./native.js";
import { age, agentRows, needsLabel } from "./side-model.js";
import { sectionHeading, sidebarRow } from "./side-spaces.js";
import { icon, text } from "./ui.js";

const VIEW = "churn.studio.view";

// Opens the order in the factory view, as a click on it there does.
function showOrder(order) {
  run("layout.show", { id: "factory" });
  run("layout.hide", { id: "rail" });
  const view = shared(VIEW) ?? {};
  setShared(OPEN, false);
  setShared(VIEW, {
    ...view,
    project: view.project === "all" ? "all" : order.repo,
    filter: null,
    open: { ...view.open, [`${order.repo}\n${order.id}`]: true },
    groups: { ...view.groups, [order.needs ? "Needs you" : "In progress"]: true },
  });
}

const note = (t, value) => text(value, 12, t.muted);

function orderRow(t, order, width, now) {
  const said = order.needs ? needsLabel(order.name, order.station, width) : order.since ? age(now - order.since) : "";
  const label = `${order.name} · ${order.station}`;
  return sidebarRow(t, `side-order-${order.repo}-${order.id}`, order.needs ? `${label}, needs you` : label,
    () => showOrder(order), { tip: label })
    .child(icon(order.needs ? "alert" : "loader", 15, order.needs ? t.blocked : t.working))
    .child(h_flex().flex_1().min_w(0).gap(4)
      .child(div().min_w(0).flex_initial().truncate().child(order.name))
      .child(div().flex_none().child(`· ${order.station}`)))
    .child(note(t, said));
}

const MARKS = {
  blocked: (t) => icon("alert", 15, t.blocked),
  working: (t) => icon("loader", 15, t.working),
  done: (t) => icon("check-circle", 15, t.done),
  idle: (t) => h_flex().size(15).flex_none().items_center().justify_center()
    .child(div().size(7).rounded_full().border_1().border_color(t.muted)),
};

function agentRow(t, { agent, name, note: said }) {
  const go = () => {
    showTerminals();
    run("pane.focus", { pane: agent.pane });
  };
  const state = { blocked: "needs you", working: "working", done: "done", idle: "idle" }[agent.status];
  return sidebarRow(t, `side-agent-${agent.address}`, `${name}, ${state}`, go, { tip: `${agent.space_name} · ${agent.tab_name}` })
    .when(agent.focused, (el) => el.bg(t.selected))
    .child(MARKS[agent.status](t))
    .child(div().flex_1().min_w(0).truncate().child(name))
    .child(note(t, said));
}

export function orders(t, width) {
  const summary = shared(SUMMARY);
  // With no registered repository there is no factory, so the plain agents are what there is to list.
  const factory = summary?.projects?.some((project) => project.registered);
  const now = Date.now();
  let rows;
  if (factory) {
    rows = (summary.orders ?? []).map((order) => orderRow(t, order, width, now));
  } else {
    const found = agentRows(agents(), now);
    setAgentOrder(found.map(({ agent }) => agent.address));
    rows = found.map((row) => agentRow(t, row));
  }
  return [
    sectionHeading(t, "Agents").mt(14).pr(16)
      .child(h_flex().flex_none().h(20).min_w(20).px(6).rounded(10).items_center().justify_center().bg(t.raised)
        .child(text(`${rows.length}`, 11.5, t.muted).font_bold())),
    v_flex().id("side-agents").flex_1().min_h(64).gap(1).overflow_y_scroll()
      .children(rows.length ? rows : [
        div().flex_none().h(26).px(16).flex().items_center().text_size(13).text_color(t.muted)
          .child(factory ? "No orders in progress" : "No agents running"),
      ]),
  ];
}
