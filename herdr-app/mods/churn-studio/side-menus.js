// Ported from Herdr Power Tools (https://github.com/stefanoginella/herdr-powertools), commit 95cf11b:
// packages/hide-names/mods/side-names/menus.js (the space menu, its git check and its keys).
// Copyright 2026 Stefano Ginella, Apache License 2.0. Power Tools' files derive from Herdr (https://herdr.dev),
// also Apache License 2.0. Modified for Churn Studio.
//
// The right-click menus of a workspace and of a machine, each in a popup of its own at the pointer.
import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { closeOverlay, exec, openOverlay, panes, props, run, spaces, theme } from "herdr";
import * as C from "./controls.js";
import { showTerminals } from "./native.js";
import { neighbor } from "./side-model.js";
import { icon, path, text } from "./ui.js";

export const openSideMenu = (menu, at) =>
  openOverlay({ mod: "churn-studio", kind: "popup", width: 216, height: 320, at, props: { role: "side-menu", ...menu } });

// Where a space is now: its first terminal's live folder, else where it was made.
// `all`: panes(), read once by the caller, as each read copies every pane.
export function place(space, all) {
  const tabs = new Set((space.tabs ?? []).map((tab) => tab.id));
  return all.find((pane) => tabs.has(pane.tab) && pane.cwd)?.cwd || space.folder;
}

export function initSideMenu(view, cx) {
  view.at = 0;
  view.focus.focus();
  const space = spaces().find((s) => s.id === props().space);
  const cwd = space && place(space, panes());
  if (!cwd) return;
  // Worktree rows show only in a git repository.
  cx.spawn(async (cx) => {
    try {
      const on = space.machine;
      const [top, common] = await Promise.all([
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      ]);
      if (top.code !== 0 || common.code !== 0) return;
      view.git = common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
      cx.notify();
    } catch {
      // The machine is away: the menu has no worktree rows.
    }
  });
}

function spaceItems(view, id) {
  const all = spaces();
  const worktree = (label, action, size) => ({
    label,
    icon: "git-branch",
    action: () => openOverlay({ mod: "worktree", kind: "dialog", ...size, props: { space: id, action } }),
  });
  const small = { width: 440, height: 260 };
  const move = (label, step, glyph) => {
    const other = neighbor(all, id, step);
    return other
      ? [{ label, icon: glyph, action: () => run("space.move", { id, index: all.findIndex((s) => s.id === other.id) + 1 }) }]
      : [];
  };
  return [
    { label: "Rename…", icon: "pencil", action: () => run("space.rename", { id }) },
    { label: "New tab", icon: "plus", action: () => { showTerminals(); run("tab.new", { space: id }); } },
    ...(view.git ? [worktree("New worktree…", "new", small), worktree("Open worktree…", "open", { width: 560, height: 480 })] : []),
    ...(view.git === "linked" ? [worktree("Remove worktree…", "remove", small)] : []),
    ...move("Move up", -1, "chevron-up"),
    ...move("Move down", 1, "chevron-down"),
    { label: "Close…", icon: "x", action: () => run("space.close", { id }), separated: true },
  ];
}

function machineItems({ machine, login }) {
  return [
    { label: `New workspace on ${machine ?? "this computer"}`, icon: "plus", action: () => run("space.new", { machine: machine ?? "" }) },
    ...(login ? [{ label: "Copy login command", icon: "copy", action: (cx) => cx.write_to_clipboard(`hc machine login ${machine}`) }] : []),
    { label: "Machine settings…", icon: "sliders", action: () => run("app.settings", { section: "machines" }) },
  ];
}

export function sideMenu(view, t = theme()) {
  const options = props();
  const items = options.space ? spaceItems(view, options.space) : machineItems(options);
  const choose = (item, cx) => {
    closeOverlay(options.overlay);
    item.action(cx);
  };
  return v_flex().id("studio-side-menu").track_focus(view.focus).w_full().min_h(0).p(5).bg(t.popover)
    .text_size(12.8).text_color(t.foreground)
    .on_key_down((e, cx) => {
      if (e.key === "up" || e.key === "down") view.at = (view.at + (e.key === "down" ? 1 : items.length - 1)) % items.length;
      else if (e.key === "enter") choose(items[view.at], cx);
      else if (e.key === "escape") closeOverlay(options.overlay);
      else return;
      cx.stop_propagation();
      cx.notify();
    })
    .children(items.map((item, i) => {
      const row = C.control(t, `side-menu-${i}`, (cx) => choose(item, cx), { name: item.label, role: "menu_item" })
        .flex().items_center().justify_start().h(31).px(8).gap(9).rounded(7)
        .when(i === view.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
        .child(icon(item.icon, 14, t.muted))
        .child(div().flex_1().min_w(0).truncate().child(item.label));
      return v_flex().flex_none()
        .when(Boolean(item.separated), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(row);
    }));
}
