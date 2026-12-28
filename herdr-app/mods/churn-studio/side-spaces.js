// Ported from Herdr Power Tools (https://github.com/stefanoginella/herdr-powertools), commit 95cf11b:
// packages/hide-names/mods/side-names/spaces.js (machine groups and their folding, a workspace's row,
// selecting, dragging to reorder, keeping the shown one in view) and main.js (the headings).
// Copyright 2026 Stefano Ginella, Apache License 2.0. Power Tools' files derive from Herdr (https://herdr.dev),
// also Apache License 2.0. Modified for Churn Studio.
//
// The "Workspaces" part of the sidebar.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { hc, machines, panes, run, shared, spaces } from "herdr";
import * as C from "./controls.js";
import { openFolder, resizeSidebar, RAIL_WIDTH, showTerminals, SUMMARY } from "./native.js";
import { openSideMenu, place } from "./side-menus.js";
import { machineGroups, moveIndex, spaceNeeds } from "./side-model.js";
import { icon, path, text } from "./ui.js";

const FOLDED = "machines.folded";

export function initSpaces(view) {
  view.pressed = null;
  view.over = null;
  view.known = [];
  try {
    view.folded = JSON.parse(localStorage.getItem(FOLDED) ?? "{}");
  } catch {
    view.folded = {};
  }
}

// Herdr's machines() does not say why a machine is away, or name one it has not reached: the core does.
export function readMachines(view, cx) {
  cx.spawn(async (cx) => {
    try {
      const result = await hc(["machine", "ls", "--json"]);
      if (result.code !== 0) return;
      view.known = (JSON.parse(result.stdout).machines ?? []).filter((m) => !m.temporary);
      cx.notify();
    } catch {
      // Herdr's own list still shows.
    }
  });
}

export const sidebarRow = (t, id, label, action, o = {}) =>
  C.control(t, id, action, { name: label, ...o })
    .justify_start().items_center().h(30).mx(8).px(7).gap(8).rounded(7).text_size(13)
    .hover((s) => s.bg(t.hover));

export const sectionHeading = (t, label) =>
  h_flex().flex_none().h(28).pl(16).pr(11).gap(4).items_center().font_bold()
    .child(div().flex_1().text_size(12).text_color(t.muted).child(label));

const quietRow = (t, id, name, label, action) =>
  sidebarRow(t, id, label, action).text_color(t.muted)
    .child(icon(name, 15, t.muted))
    .child(div().flex_1().min_w(0).truncate().child(label));

function drop(view, cx) {
  if (view.pressed === null) return;
  view.pressed = view.over = null;
  cx.notify();
}

function machineRow(view, t, group, folded) {
  const key = group.name ?? "";
  const title = group.name ?? "This computer";
  const toggle = (cx) => {
    view.folded[key] = !folded;
    localStorage.setItem(FOLDED, JSON.stringify(view.folded));
    cx.notify();
  };
  return sidebarRow(t, `side-machine-${key}`, `${title}${group.status && `, ${group.status}`}`, toggle, { role: "button" })
    .gap(7).font_semibold()
    .on_mouse_down("right", () => openSideMenu({ machine: group.name, login: group.status === "Needs login" }))
    .child(icon(folded ? "chevron-right" : "chevron-down", 12, t.muted))
    .child(icon(group.name ? "server" : "monitor", 14, t.muted))
    .child(div().flex_1().min_w(0).truncate().child(title))
    .when(Boolean(group.status), (el) => el.child(text(group.status, 12, t.muted).font_normal()));
}

function spaceRow(view, t, space, all, needs) {
  const select = () => {
    showTerminals();
    run("space.select", { id: space.id });
  };
  const dragging = view.pressed !== null && view.pressed !== space.id;
  const target = dragging && view.over === space.id ? moveIndex(all, view.pressed, space.id) : null;
  const down = target !== null && all.findIndex((s) => s.id === view.pressed) < target - 1;
  const label = needs ? `${space.name}, ${needs} ${needs === 1 ? "needs" : "need"} you` : space.name;
  return sidebarRow(t, `side-space-${space.id}`, label, select, { press: () => { view.pressed = view.over = space.id; } })
    .relative().pl(27).gap(12)
    .when(space.active, (el) => el.bg(t.selected).hover((s) => s.bg(t.selected)))
    .when(view.pressed === space.id && view.over !== space.id, (el) => el.opacity(0.5))
    .when(target !== null, (el) => el.child(
      div().absolute().left(0).right(0).h(2).bg(t.accent).when(down, (l) => l.bottom(0)).when(!down, (l) => l.top(0))))
    .on_mouse_move((_e, cx) => {
      if (view.pressed === null || view.over === space.id) return;
      view.over = space.id;
      cx.notify();
    })
    .on_mouse_up("left", (_e, cx) => {
      const index = view.pressed === null ? null : moveIndex(spaces(), view.pressed, space.id);
      if (index !== null) run("space.move", { id: view.pressed, index });
      drop(view, cx);
    })
    .on_mouse_down("right", () => openSideMenu({ space: space.id }))
    .child(icon("folder", 15, t.muted))
    .child(div().flex_1().min_w(0).truncate().child(space.name))
    .when(needs > 0, (el) => el.child(
      h_flex().flex_none().h(18).min_w(18).px(5).rounded(9).items_center().justify_center().bg(t.blocked)
        .child(text(`${needs}`, 11.5, t.canvas).font_bold())));
}

// The heading and the machines with their workspaces. The list alone scrolls when the sidebar is short.
export function workspaces(view, t) {
  const all = spaces();
  const projects = shared(SUMMARY)?.projects ?? [];
  const everyPane = panes();
  const rows = [];
  let active = -1;
  for (const group of machineGroups(all, machines(), view.known)) {
    // A machine that is away starts folded.
    const folded = view.folded[group.name ?? ""] ?? group.status === "Offline";
    rows.push(machineRow(view, t, group, folded));
    if (folded) continue;
    for (const space of group.spaces) {
      if (space.active) active = rows.length;
      rows.push(spaceRow(view, t, space, all, spaceNeeds(space, projects, place(space, everyPane))));
    }
    if (group.spaces.length) continue;
    rows.push(group.loading || !group.name
      ? div().flex_none().h(26).pl(43).flex().items_center().text_size(13).text_color(t.muted)
        .child(group.loading ? "Loading…" : "No workspaces yet")
      : quietRow(t, `side-new-${group.name}`, "plus", "New workspace there", () => run("space.new", { machine: group.name }))
        .pl(27));
  }
  if (!all.length) rows.push(quietRow(t, "side-open-folder", "folder", "Open a folder", (cx) => openFolder(null, cx)));
  rows.push(quietRow(t, "side-connect", "plug", "Connect to a machine", () => run("mod.open", { name: "machine-add" })));

  const shown = all.find((s) => s.active)?.id;
  if (shown !== view.revealed && active >= 0) {
    view.revealed = shown;
    view.scroll.scroll_to_item(active);
  }
  return [
    sectionHeading(t, "Workspaces")
      .child(C.icon(t, "side-new-space", path("plus"), "New workspace", () => run("space.new", { machine: "" }),
        { place: "sidebar" }).text_color(t.muted))
      .child(C.icon(t, "side-fold", path("panel-left"), "Fold sidebar", () => resizeSidebar(RAIL_WIDTH),
        { place: "sidebar" }).text_color(t.muted)),
    v_flex().id("side-spaces").flex_initial().min_h(60).gap(1)
      .overflow_y_scroll().track_scroll(view.scroll)
      .on_mouse_up("left", (_e, cx) => drop(view, cx))
      .children(rows),
  ];
}
