// Ported from Herdr Power Tools (https://github.com/stefanoginella/herdr-powertools), commit 95cf11b:
// packages/hide-names/mods/pane-names/main.js.
// Copyright 2026 Stefano Ginella, Apache License 2.0. Power Tools' files derive from Herdr (https://herdr.dev),
// also Apache License 2.0. Modified for Churn Studio.
//
// A pane's header: what runs there, where, and its state. Under the pointer, buttons split, zoom and
// close the pane. Props from the app: { pane, terminal }.
import { div, image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { home, keys, panes, props, run, spaces, theme, window } from "herdr";
import { tipWithKey } from "./shortcut.js";
import { paneName, paneWhere } from "./tabs-model.js";
import { icon, MONO, path } from "./ui.js";

// The theme with ink that reads on a full-screen program's own background.
function programInk(theme, background) {
  const rgb = [1, 3, 5].map((i) => parseInt(background.slice(i, i + 2), 16));
  const linear = (channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  const ink = black >= white ? 0 : 255;
  const mix = (weight) => "#" + rgb.map((channel) =>
    Math.round(channel + (ink - channel) * weight).toString(16).padStart(2, "0")).join("");
  const foreground = mix(1);
  return {
    ...theme, foreground, muted: foreground, dim: mix(0.78), hover: mix(0.12), border: mix(0.2),
    accent: foreground, working: foreground, blocked: foreground, done: foreground,
  };
}

function button(t, id, name, tip, command, args) {
  return div().id(id).flex_none().p(3).rounded(4)
    .hover((s) => s.bg(t.hover))
    .accessibility_label(tip).tooltip(tip)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      run(command, args);
    })
    .child(icon(name, 14, t.muted));
}

export function paneHead(view) {
  const pane = props().pane;
  const all = panes();
  const p = all.find((p) => p.pane === pane);
  if (!p) return div();
  const background = p.program_background;
  const t = background ? programInk(theme(), background) : theme();
  const space = spaces().find((s) => s.tabs?.some((tab) => tab.id === p.tab));
  const where = paneWhere(p.cwd, home(), space?.machine);
  // A terminal has the prompt mark. A mod pane has its mod's icon.
  const own = !p.terminal && p.program?.icon;
  const mark = own
    ? (p.program.tint ? svg(own).size(14).flex_none().text_color(t.muted) : image(own).size(14).flex_none())
    : icon("terminal", 14, t.muted);
  const mac = window()?.platform === "macos";
  // Read only under the pointer, as keys() reads a file.
  const bindings = view.hovered ? keys() : [];
  const tip = (text, action) => tipWithKey(text, action, bindings, mac);
  return h_flex()
    .id(`pane-head-${pane}`)
    .size_full()
    .pl(10)
    .pr(10)
    .gap(8)
    .items_center()
    .border_b(1)
    .border_color(t.border)
    .when(!background, (el) => el.bg(t.surface))
    .text_size(12.5)
    .on_hover((hovered, cx) => {
      view.hovered = hovered;
      cx.notify();
    })
    .on_click(() => run("pane.focus", { pane }))
    .child(mark)
    .child(div().flex_none().truncate().max_w(260).font_bold().text_color(t.foreground).child(paneName(p)))
    .when(p.zoomed, (el) => el.child(h_flex().id(`ph-zoomed-${pane}`).flex_none().h(20).px(7).gap(5).items_center()
      .rounded(6).bg(t.raised).text_size(11).font_medium().text_color(t.accent).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip("Show all panes")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run("pane.zoom", { pane });
      })
      .child(icon("unzoom", 12, t.accent))
      .child(`Zoomed · ${all.filter((o) => o.tab === p.tab).length} panes`)))
    .child(h_flex().id(`ph-where-${pane}`).flex_1().min_w(0)
      .when(Boolean(p.branch), (el) => el.tooltip(`Branch ${p.branch}`))
      .child(div().min_w(0).truncate().font_family(MONO).text_size(12).text_color(t.muted).child(where)))
    .when(p.status === "working", (el) => el.child(icon("loader", 14, t.working)))
    .when(p.status === "blocked", (el) => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5)
      .bg(t.raised).text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
    .when(p.status === "done", (el) => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
    .when(view.hovered, (el) => el
      .child(button(t, `ph-r-${pane}`, "columns", tip("Split right", "pane.split:right"), "pane.split", { direction: "right", pane }))
      .child(button(t, `ph-d-${pane}`, "rows", tip("Split down", "pane.split:down"), "pane.split", { direction: "down", pane }))
      .child(button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", tip(p.zoomed ? "Show all panes" : "Zoom", "pane.zoom"), "pane.zoom", { pane }))
      .child(button(t, `ph-x-${pane}`, "x", tip("Close pane", "pane.close"), "pane.close", { pane })));
}
