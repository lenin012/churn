// Ported from Herdr Power Tools (https://github.com/stefanoginella/herdr-powertools), commit 95cf11b:
// packages/hide-names/mods/side-names/main.js (the parts of the sidebar, its rail, the foot and the
// update dot) and sidebar.js (folding to the rail).
// Copyright 2026 Stefano Ginella, Apache License 2.0. Power Tools' files derive from Herdr (https://herdr.dev),
// also Apache License 2.0. Modified for Churn Studio.
//
// The sidebar, its icon rail, and the rail that stands for the folded terminals.
import { div } from "gpui-kit";
import { h_flex, ScrollHandle, v_flex } from "gpui-base";
import { agents, checking, run, setShared, shared, theme, updates, window } from "herdr";
import * as C from "./controls.js";
import { openMachines, resizeSidebar, SIDEBAR_WIDTH, sidebarWidth, SUMMARY } from "./native.js";
import { openSideMenu } from "./side-menus.js";
import { listed, orders } from "./side-orders.js";
import { initSpaces, readMachines, sidebarRow, workspaces } from "./side-spaces.js";
import { badge, icon, path } from "./ui.js";

// `{at, what: "side-menu", space | machine}`: opens a right-click menu. For screenshots: a shell cannot click.
const SHOW = "churn.studio.show";
// Narrower than this, the sidebar draws as its rail.
const RAIL_BELOW = 160;

export function initSide(view, cx) {
  initSpaces(view);
  view.scroll = ScrollHandle.new();
  if (checking()) return;
  readMachines(view, cx);
  cx.timer.every(15_000, (cx) => {
    if (window()?.visible !== false) readMachines(view, cx);
  });
  // The minutes of the rows change with no new data.
  cx.timer.every(5000, (cx) => {
    const minute = Math.floor(Date.now() / 60_000);
    if (window()?.visible === false || minute === view.minute) return;
    view.minute = minute;
    cx.notify();
  });
  cx.timer.every(200, () => {
    const asked = shared(SHOW);
    if (asked?.what !== "side-menu") return;
    setShared(SHOW, null);
    const { what, at, ...menu } = asked;
    if (Date.now() - at < 30_000) openSideMenu(menu, { x: 120, y: 180 });
  });
}

const updateReady = () => {
  const { app, mode } = updates();
  return Boolean(app.ready || (app.available && !(mode === "auto" && app.downloading)));
};

const foot = (t, id, name, label, action) =>
  sidebarRow(t, id, label, action).text_color(t.foreground)
    .child(icon(name, 15, t.muted))
    .child(div().flex_1().child(label));

function railButton(t, id, name, label, action, { on = false, dot = false } = {}) {
  return C.control(t, id, action, { tip: label, name: label })
    .relative().flex().items_center().justify_center().size(36).rounded(8)
    .when(on, (el) => el.bg(t.selected))
    .hover((s) => s.bg(on ? t.selected : t.hover))
    .child(icon(name, 16, on ? t.foreground : t.muted))
    .when(dot, (el) => el.child(div().absolute().top(3).right(3).size(8).rounded_full().bg(t.blocked)));
}

function iconRail(t) {
  const open = () => resizeSidebar(SIDEBAR_WIDTH);
  const needs = (shared(SUMMARY)?.needs ?? 0) > 0 || agents().some((a) => a.status === "blocked");
  return v_flex().size_full().min_h(0).pt(8).pb(8).gap(4).items_center()
    .child(railButton(t, "side-unfold", "panel-left", "Expand sidebar", open))
    .child(railButton(t, "side-rail-spaces", "folder", "Workspaces", open, { on: true }))
    .child(railButton(t, "side-rail-machines", "server", "Machines", openMachines))
    .child(railButton(t, "side-rail-agents", "bot", needs ? "Agents, something needs you" : "Agents", open, { dot: needs }))
    .child(div().flex_1())
    .child(railButton(t, "side-rail-help", "help", "Help", () => run("app.help")))
    .child(railButton(t, "side-rail-settings", "sliders", updateReady() ? "Settings, an update is ready" : "Settings",
      () => run("app.settings")));
}

export function sidebar(view, t = theme()) {
  const width = sidebarWidth();
  if (width < RAIL_BELOW) return iconRail(t);
  return v_flex().size_full().min_h(0).pt(11).pb(9).gap(1).text_color(t.foreground)
    // A drag ends when the button goes up, also outside the list.
    .on_window_mouse_move((e, cx) => {
      if (view.pressed === null || e.pressed_button === "left") return;
      view.pressed = view.over = null;
      cx.notify();
    })
    .children(workspaces(view, t))
    .children(orders(t))
    .child(div().flex_none().mx(8).mb(8).h(1).bg(t.border))
    .child(foot(t, "side-help", "help", "Help", () => run("app.help")))
    .child(foot(t, "side-settings", "sliders", "Settings", () => run("app.settings"))
      .when(updateReady(), (el) => el.child(h_flex().size(6).rounded_full().bg(t.accent))));
}

// The rail of the folded terminals, in the factory view.
export function rail(t = theme()) {
  const found = listed();
  const count = found.orders.length + found.agents.length;
  return v_flex().size_full().pt(10).gap(10).items_center()
    .child(C.icon(t, "rail-terminals", path("terminal"), "Show terminals", () => {
      run("layout.show", { id: "sheet" });
      run("layout.hide", { id: "rail" });
    }))
    .when(count > 0, (el) => el.child(badge(count, t.muted, t.raised)));
}
