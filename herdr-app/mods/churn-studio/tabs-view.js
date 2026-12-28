// Ported from Herdr Power Tools (https://github.com/stefanoginella/herdr-powertools), commit 95cf11b:
// packages/hide-names/mods/tabs-names/main.js, and the Files and Changes part of panels.js.
// Copyright 2026 Stefano Ginella, Apache License 2.0. Power Tools' files derive from Herdr (https://herdr.dev),
// also Apache License 2.0. Modified for Churn Studio.
//
// The tab strip of the terminals, and the list of the tabs scrolled out of it.
import { Background, div, image, PathBuilder, svg } from "gpui-kit";
import { h_flex, ScrollHandle, v_flex } from "gpui-base";
import {
  checking, closeOverlay, focused, keys, layout, openOverlay, panes, props, run, setShared, settings, shared, spaces,
  theme, window,
} from "herdr";
import { findNode } from "./native.js";
import { tipWithKey } from "./shortcut.js";
import { dropGap, leadPane, moveTo, tabLabel } from "./tabs-model.js";
import { icon, path } from "./ui.js";

const CHIP = 28;
// The space after a chip.
const GAP = 4;
const BUTTON = 28;
// How far (px at zoom 1) the pointer moves with a tab held before it is a drag, so a plain click
// draws nothing new; and how faint the dragged tab gets.
const DRAG_FROM = 4;
const DRAG_DIM = 0.4;
// `{at, what: "tab-menu"}`: opens the shown tab's menu. For screenshots: a shell cannot click.
const SHOW = "churn.studio.show";
// The panels of the side panel, where the layout lists them and Herdr's preferences have them.
const PANELS = [
  { id: "files", label: "Files", icon: "file" },
  { id: "changes", label: "Changes", icon: "git-branch" },
];

const zoom = () => Number(settings()?.zoom) || 1;
const stop = (_e, cx) => cx.stop_propagation();

function openTabMenu(space, id, at) {
  openOverlay({ mod: "menu", kind: "popup", width: 200, ...(at && { at }), props: { tab: "tab", target: { id, space } } });
}

export function initTabs(view, cx) {
  view.tabs = {
    pressed: null,
    // The tab held: { id, x, y } where it was pressed, `moving` once the pointer left that spot,
    // `gap` where it would land (null: nowhere), `pane` the one that had the keyboard.
    drag: null,
    // Holds the keyboard while a tab is dragged, for Escape.
    keys: cx.focus_handle(),
    scroll: ScrollHandle.new(),
    swipe: { acc: 0, steps: 0, at: 0, last: 0 },
    shown: [],
    widths: new Map(),
    edges: { left: [], right: [] },
    hover: null,
  };
  if (checking()) return;
  cx.timer.every(200, () => {
    const asked = shared(SHOW);
    if (asked?.what !== "tab-menu") return;
    setShared(SHOW, null);
    const space = spaces().find((s) => s.active);
    const tab = space?.tabs.find((tab) => tab.active);
    if (tab && Date.now() - asked.at < 30_000) openTabMenu(space.id, tab.id, { x: 242 * zoom(), y: 84 * zoom() });
  });
}

// Tabs at least partly scrolled out of view on each side, nearest first.
function hiddenTabs(s) {
  const off = s.scroll.offset().x;
  const view = s.scroll.viewport_size().width;
  const left = [];
  const right = [];
  if (view <= 0) return { left, right };
  let x = 0;
  for (const { id } of s.shown) {
    const w = s.widths.get(id);
    if (w === undefined) return s.edges;
    if (x < off - 1) left.unshift(id);
    else if (x + w - GAP > off + view + 1) right.push(id);
    x += w;
  }
  return { left, right };
}

// The scroll position only settles after layout: look once things have moved.
function measure(s, cx) {
  if (!s.shown.length || s.measuring) return;
  s.measuring = cx.timer.after(30, (cx) => {
    s.measuring = null;
    const next = hiddenTabs(s);
    const key = (e) => `${e.left}|${e.right}`;
    if (key(next) === key(s.edges)) return;
    s.edges = next;
    cx.notify();
  });
}

// A press on a tab only arms a drag. It starts once the pointer has moved, and ends with a release
// over a tab (release()), or with no move on a release anywhere else, Escape, a press elsewhere, or
// a move with the button no longer held.
function stir(s, e, cx) {
  const d = s.drag;
  if (!d || d.moving) return;
  if (Math.hypot(e.position.x - d.x, e.position.y - d.y) <= DRAG_FROM * zoom()) return;
  d.moving = true;
  d.pane = focused()?.pane ?? null;
  s.keys.focus();
  cx.notify();
}

function aim(s, gap, cx) {
  const d = s.drag;
  if (!d?.moving || d.gap === gap) return;
  d.gap = gap;
  cx.notify();
}

// Ends the drag with no move, and gives the keyboard back to the pane that had it.
function still(s, cx) {
  const d = s.drag;
  if (!d) return;
  s.drag = null;
  if (!d.moving) return;
  if (s.keys.is_focused() && d.pane) run("pane.focus", { pane: d.pane });
  cx.notify();
}

// A release over a tab: a drag lands at its gap. Without a drag it is a click.
function release(s, tab, shown, cx) {
  const from = s.pressed;
  s.pressed = null;
  const d = s.drag;
  if (d?.moving) {
    const at = shown.findIndex((other) => other.id === d.id);
    still(s, cx);
    if (at >= 0 && d.gap !== null) run("tab.move", { id: d.id, index: moveTo(d.gap, at) });
    return;
  }
  s.drag = null;
  if (!from || from === tab.id) run("tab.select", { id: tab.id });
}

// The button went up anywhere in the window. This runs before a tab's own release, so it ends the
// drag a step later.
function ended(s, cx) {
  const d = s.drag;
  if (!d) return;
  cx.timer.after(0, (cx) => {
    if (s.drag !== d) return;
    s.pressed = null;
    still(s, cx);
  });
}

// One tab per wheel notch. A touchpad sends many small events per gesture: a short swipe switches
// one tab, a longer one keeps going a tab per 60 px, at most one every 100 ms.
function wheel(s, e) {
  if (e.delta_lines) {
    if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
    return;
  }
  const w = s.swipe;
  const now = Date.now();
  if (e.touch_phase === "started" || now - w.at > 250 || e.delta.y * w.acc < 0) Object.assign(w, { acc: 0, steps: 0 });
  w.at = now;
  w.acc += e.delta.y;
  const need = w.steps ? 60 : 20;
  if (Math.abs(w.acc) < need || now - w.last < 100) return;
  w.acc -= Math.sign(w.acc) * need;
  w.steps++;
  w.last = now;
  run(e.delta.y > 0 ? "tab.prev" : "tab.next");
}

// The side panel each space showed, kept across space switches.
function savedPanels() {
  try {
    const saved = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (saved && typeof saved === "object" && !Array.isArray(saved)) return saved;
  } catch {}
  return {};
}

function savePanel(space, value) {
  const saved = savedPanels();
  if (checking() || saved[space] === value) return;
  localStorage.setItem("panels", JSON.stringify({ ...saved, [space]: value }));
}

function showPanel(s, value, cx) {
  const pending = { want: value };
  s.pending = pending;
  cx.timer.after(1000, (cx) => {
    if (s.pending !== pending) return;
    s.pending = null;
    cx.notify();
  });
  if (value) {
    run("layout.select", { stack: "panel-body", child: value });
    run("layout.show", { id: "panel" });
  } else {
    run("layout.hide", { id: "panel" });
  }
}

function choosePanel(s, space, value, cx) {
  if (space) savePanel(space.id, value);
  showPanel(s, value, cx);
}

// The first space follows the layout's saved clicks. Only a space switch restores a panel.
function syncPanel(s, space, now, enabled, cx) {
  if (!space) return;
  const stored = savedPanels()[space.id];
  if (space.id !== s.space) {
    const switching = s.space !== undefined;
    s.space = space.id;
    s.pending = null;
    const want = enabled.has(stored) ? stored : null;
    if (switching && want !== now) return showPanel(s, want, cx);
  }
  if (s.pending && s.pending.want !== now) return;
  s.pending = null;
  // A choice for a panel that another layout has is kept.
  if (now !== null || typeof stored !== "string" || enabled.has(stored)) savePanel(space.id, now);
}

// The status of a tab in place of its icon while its agent works, else what runs there.
function mark(t, lead, status, color) {
  if (status === "working") return icon("loader", 14, t.working);
  const program = lead?.program;
  if (program?.icon && (program.agent || !lead.terminal)) {
    return program.tint ? svg(program.icon).size(14).flex_none().text_color(color) : image(program.icon).size(14).flex_none();
  }
  return icon("terminal", 14, color);
}

const statusDot = (t, status) => div().size(6).rounded(3).flex_none().bg(t[status]);

export function tabList(view, t = theme()) {
  const m = view.list;
  const close = () => closeOverlay(props().overlay);
  const all = panes();
  const tabs = (spaces().find((s) => s.active)?.tabs ?? []).filter((tab) => m.ids.includes(tab.id));
  const pick = (tab) => {
    close();
    run("tab.select", { id: tab.id });
  };
  return v_flex().id("hidden-tabs").track_focus(m.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.5)
    .when(tabs.length > 9, (el) => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(m.scroll))
    .on_key_down((e, cx) => {
      if (e.key === "escape") close();
      else if ((e.key === "up" || e.key === "down") && tabs.length) {
        m.at = (m.at + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
        if (tabs.length > 9) m.scroll.scroll_to_item(m.at);
      } else if (e.key === "enter") {
        if (tabs[m.at]) pick(tabs[m.at]);
      } else return;
      cx.stop_propagation();
      cx.notify();
    })
    .children(tabs.map((tab, i) => {
      const lead = leadPane(all, tab.id);
      return h_flex().id(`hidden-tab-${tab.id}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none()
        .text_color(t.foreground).when(i === m.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover)).cursor_pointer()
        .on_click(() => pick(tab))
        .child(mark(t, lead, tab.status, t.muted))
        .child(div().flex_1().min_w(0).truncate().when(Boolean(tab.active), (el) => el.text_color(t.accent))
          .child(tabLabel(tab, lead)))
        .when(tab.status === "blocked" || tab.status === "done", (el) => el.child(statusDot(t, tab.status)));
    }));
}

export function initTabList(view, cx) {
  view.list = { ids: props().hidden, at: 0, focus: cx.focus_handle(), scroll: ScrollHandle.new() };
  view.list.focus.focus();
}

const toolButton = (t, id, name, label, tip, action, { on = false, size = BUTTON } = {}) =>
  div().id(id).size(size).flex_none().flex().items_center().justify_center().rounded(7)
    .when(on, (el) => el.bg(t.selected))
    .hover((s) => s.bg(on ? t.selected : t.hover))
    .accessibility_label(label).tooltip(tip)
    .on_mouse_down("left", stop).on_click(action)
    .child(icon(name, 16, on ? t.foreground : t.muted));

export function tabStrip(view, cx, t = theme()) {
  const s = view.tabs;
  const space = spaces().find((p) => p.active);
  const shown = space?.tabs ?? [];
  const active = shown.findIndex((tab) => tab.active);
  const selected = shown[active]?.id;
  const all = panes();
  const root = layout();
  const sidebar = findNode(root, "sidebar");
  const w = window();
  const mac = w?.platform === "macos";
  if (selected !== s.selected || active !== s.selectedIndex) {
    s.selected = selected;
    s.selectedIndex = active;
    if (active >= 0) s.scroll.scroll_to_item(active);
  }

  const panel = findNode(root, "panel");
  const body = findNode(panel, "panel-body");
  const preferred = shared("workspace.panels") ?? ["files", "changes"];
  const panels = PANELS.filter(({ id }) =>
    preferred.includes(id) && body?.children.some((child) => child.id === id && !child.hidden));
  const enabled = new Set(panels.map(({ id }) => id));
  const open = panel && !panel.hidden ? body?.active ?? null : null;
  syncPanel(s, space, open, enabled, cx);

  // Under a narrow strip the tabs keep their room: the other buttons go, and the panel's stays.
  const rowWidth = (s.rowWidth ?? Infinity) / zoom();
  const captions = w?.buttons ? 3 * BUTTON + 8 : 0;
  const restore = sidebar?.hidden ? BUTTON + GAP : 0;
  const room = rowWidth - 16 - BUTTON - (BUTTON + GAP) - captions - restore;
  const full = room - (2 + (open ? panels.length : 0)) * (BUTTON + GAP) >= 150;
  // Read only where a tooltip can show, as keys() reads a file.
  const bindings = s.over ? keys() : [];
  const tip = (text, action) => tipWithKey(text, action, bindings, mac);

  const moving = Boolean(s.drag?.moving);
  const dragged = moving ? s.drag.id : null;
  const landing = moving ? s.drag.gap : null;
  const marker = () => div().absolute().top(2).w(2).h(CHIP - 4).rounded(1).bg(t.accent);

  const item = (tab, i) => {
    const lead = leadPane(all, tab.id);
    const name = tabLabel(tab, lead);
    const ink = tab.active ? t.foreground : t.muted;
    const chip = h_flex().id(`tab-${tab.id}`).relative().h(CHIP).px(11).gap(7).rounded(8).items_center().flex_none()
      .text_size(12.5).font_medium().text_color(ink)
      .when(Boolean(tab.active), (el) => el.bg(t.selected).tooltip(name)
        .when(Number.isFinite(room), (el) => el.max_w(Math.max(60, room))))
      .when(!tab.active, (el) => el.hover((h) => h.bg(t.hover)))
      // A dragged tab keeps a slab under it, so it reads as held.
      .when(!tab.active && dragged === tab.id, (el) => el.bg(t.selected))
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        s.pressed = tab.id;
        still(s, cx);
        s.drag = { id: tab.id, x: e.position.x, y: e.position.y, moving: false, gap: null, hit: false, pane: null };
        if (e.click_count === 2) run("tab.rename", { id: tab.id });
      })
      .on_mouse_up("left", (_e, cx) => release(s, tab, shown, cx))
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openTabMenu(space.id, tab.id);
      })
      .child(mark(t, lead, tab.status, ink))
      .child(div().min_w(0).max_w(170).truncate().child(name))
      .when(Boolean(tab.zoomed), (el) => el.child(icon("unzoom", 12, t.accent)))
      .when(tab.status === "blocked" || tab.status === "done", (el) => el.child(statusDot(t, tab.status)))
      // The shown tab's close button lies over the end of its chip while the pointer is on it.
      .when(Boolean(tab.active) && s.hover === tab.id && !moving, (el) => el.child(
        div().id(`close-${tab.id}`).absolute().top(5).right(3).size(18).flex().items_center().justify_center()
          .rounded(5).bg(t.selected).hover((h) => h.bg(t.hover))
          .accessibility_label("Close tab").tooltip(tip("Close tab", "tab.close"))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => {
            cx.stop_propagation();
            run("tab.close", { id: tab.id });
          })
          .child(icon("x", 13, t.muted))));
    return h_flex().id(`tab-slot-${tab.id}`).relative().h(CHIP).flex_none().pr(GAP)
      // The dragged tab fades, as if lifted out of the row.
      .opacity(dragged === tab.id ? DRAG_DIM : 1).transition("opacity", { duration: 120, easing: "ease-out" })
      .when(moving, (el) => el.on_mouse_move((e, cx) => {
        s.drag.hit = true;
        const from = shown.findIndex((other) => other.id === s.drag.id);
        aim(s, dropGap(i, e.local_position.x >= e.bounds.width / 2, from), cx);
      }))
      .when(landing === i, (el) => el.child(marker().left(i === 0 ? 0 : -3)))
      .when(landing === shown.length && i === shown.length - 1, (el) => el.child(marker().right(1)))
      .on_hover((hovered, cx) => {
        if (hovered) s.hover = tab.id;
        else if (s.hover === tab.id) s.hover = null;
        cx.notify();
      })
      .on_size_change((size, cx) => {
        s.widths.set(tab.id, size.width / zoom());
        if (i <= active) {
          s.scroll.scroll_to_item(active);
          cx.notify();
        }
        measure(s, cx);
      })
      .child(chip);
  };

  s.shown = shown;
  const ids = new Set(shown.map((tab) => tab.id));
  for (const id of s.widths.keys()) if (!ids.has(id)) s.widths.delete(id);
  if (!shown.length) {
    s.measuring?.cancel();
    s.measuring = null;
    s.edges = { left: [], right: [] };
  }
  const shape = `${[...ids]}|${selected}|${s.rowWidth}`;
  if (shape !== s.shape) {
    s.shape = shape;
    measure(s, cx);
  }
  const hiddenLeft = s.edges.left.filter((id) => ids.has(id));
  const hiddenRight = s.edges.right.filter((id) => ids.has(id));
  // How many tabs are off that side; a click lists them.
  const more = (side, hidden) => h_flex().id(`more-${side}`).flex_none().h(22).px(7).mx(GAP).items_center().rounded(11)
    .text_size(11.5).font_medium().bg(t.raised).text_color(t.muted).hover((h) => h.bg(t.hover).text_color(t.foreground))
    .accessibility_label(`${hidden.length} more tabs`).tooltip(`${hidden.length} more`)
    .on_mouse_down("left", stop)
    .on_click(() => openOverlay({
      mod: "churn-studio", kind: "popup", width: 220, height: Math.min(310, hidden.length * 31 + 10),
      props: { role: "tab-list", hidden },
    }))
    .child(side === "left" ? `‹ ${hidden.length}` : `${hidden.length} ›`);
  const rect = PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
  const fade = (side) => div().absolute().top(0).h_full().w(36)
    .when(side === "left", (el) => el.left(0)).when(side === "right", (el) => el.right(0))
    .child(globalThis.window.paint_path(rect, Background.linear_gradient(side === "left" ? 270 : 90, `${t.chrome}00`, t.chrome))
      .absolute().top(0).left(0).size_full());

  return h_flex().id("studio-tab-strip").relative().size_full().min_w(0).px(8).items_center()
    .bg(t.chrome).border_b(1).border_color(t.border)
    .on_size_change(({ width }, cx) => {
      if (width === s.rowWidth) return;
      s.rowWidth = width;
      cx.notify();
    })
    .on_hover((over, cx) => {
      s.over = over;
      cx.notify();
    })
    // The move also starts the drag; outside the strip nothing is aimed at.
    .on_window_mouse_move((e, cx) => {
      if (e.pressed_button !== "left") {
        s.pressed = null;
        still(s, cx);
        return;
      }
      stir(s, e, cx);
      const l = e.local_position;
      if (l.x < 0 || l.y < 0 || l.x >= e.bounds.width || l.y >= e.bounds.height) aim(s, null, cx);
    })
    // Over the strip but not over a tab: nowhere.
    .when(moving, (el) => el.on_mouse_move((_e, cx) => {
      const d = s.drag;
      if (!d?.moving) return;
      if (!d.hit) aim(s, null, cx);
      d.hit = false;
    }))
    .on_mouse_up("left", (_e, cx) => {
      s.pressed = null;
      still(s, cx);
    })
    .on_window_mouse_up("left", (_e, cx) => ended(s, cx))
    .on_mouse_down("left", (_e, cx) => still(s, cx))
    .on_mouse_down_out((_e, cx) => still(s, cx))
    .when(moving, (el) => el.cursor_grabbing())
    .child(div().id("tab-drag-keys").absolute().size(0).track_focus(s.keys).on_key_down((e, cx) => {
      if (e.key !== "escape" || !s.drag?.moving) return;
      cx.stop_propagation();
      s.pressed = null;
      still(s, cx);
    }))
    .on_scroll_wheel((e, cx) => {
      wheel(s, e);
      measure(s, cx);
    })
    .when(Boolean(sidebar?.hidden), (el) => el.child(
      toolButton(t, "restore-sidebar", "panel-left", "Show sidebar", tip("Show sidebar", "layout.toggle:sidebar"),
        () => run("layout.show", { id: "sidebar" })).mr(GAP)))
    .when(hiddenLeft.length > 0, (el) => el.child(more("left", hiddenLeft)))
    .child(div().relative().flex_initial().min_w(0).h_full()
      .child(h_flex().id("tab-scroll").h_full().items_center().overflow_x_scroll().track_scroll(s.scroll)
        .on_size_change((_size, cx) => {
          if (active >= 0) {
            s.scroll.scroll_to_item(active);
            cx.notify();
          }
          measure(s, cx);
        })
        .children(shown.map(item)))
      .when(hiddenLeft.length > 0, (el) => el.child(fade("left")))
      .when(hiddenRight.length > 0, (el) => el.child(fade("right"))))
    .when(hiddenRight.length > 0, (el) => el.child(more("right", hiddenRight)))
    .child(toolButton(t, "tab-new", "plus", "New tab", tip("New tab", "tab.new"),
      () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
    .child(div().flex_1())
    .child(h_flex().flex_none().gap(GAP).items_center()
      // Files and Changes pick what the open side panel shows.
      .when(full && open !== null, (el) => el.children(panels.map(({ id, label, icon }) =>
        toolButton(t, `panel-${id}`, icon, label, label, (_e, cx) => choosePanel(s, space, id, cx), { on: open === id }))))
      .when(full, (el) => el
        .child(toolButton(t, "split-right", "columns", "Split right", tip("Split right", "pane.split:right"),
          () => run("pane.split", { direction: "right" })))
        .child(toolButton(t, "split-down", "rows", "Split down", tip("Split down", "pane.split:down"),
          () => run("pane.split", { direction: "down" }))))
      .when(panels.length > 0, (el) => el.child(
        toolButton(t, "side-panel", "panel-right", "Side panel", open === null ? "Show the side panel" : "Hide the side panel",
          (_e, cx) => choosePanel(s, space, open === null ? (enabled.has(body.active) ? body.active : panels[0].id) : null, cx),
          { on: open !== null })))
      .when(Boolean(w?.buttons), (el) => el.child(h_flex().flex_none().ml(8)
        .child(toolButton(t, "minimize", "minus", "Minimize", "Minimize", () => run("window.minimize")))
        .child(toolButton(t, "maximize", "square", w.maximized ? "Restore" : "Maximize", w.maximized ? "Restore" : "Maximize",
          () => run("window.maximize")))
        .child(toolButton(t, "close-window", "x", "Close window", "Close window", () => run("window.close"))))));
}
