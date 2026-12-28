// The sidebar and the folded-terminals rail.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, machines, run, shared, spaces, theme } from "herdr";
import * as C from "./controls.js";
import { badge, icon, path, press, text } from "./ui.js";
import { openMachines, SUMMARY } from "./native.js";

const heading = (t, label) =>
  h_flex().flex_none().h(30).px(16).gap(4).items_center()
    .child(div().flex_1().text_size(12).text_color(t.muted).font_semibold().child(label));

const row = (t, id, label, action) =>
  press(id, label, action).h(30).mx(8).px(8).gap(8).rounded(7).justify_start().hover((s) => s.bg(t.hover));

const iconButton = (t, id, name, label, action) => C.icon(t, id, path(name), label, action);

export function sidebar(t = theme()) {
  const summary = shared(SUMMARY) ?? {};
  const names = [...new Set([null, ...machines().map((m) => m.name)])];
  const groups = names.flatMap((name) => {
    const state = machines().find((m) => m.name === name)?.layout;
    return [
      row(t, `side-machine-${name}`, name ?? "This computer", openMachines).px(8)
        .child(icon("chevron-down", 13, t.muted))
        .child(icon(name ? "server" : "monitor", 15, t.muted))
        .child(div().flex_1().text_size(13).font_semibold().child(name ?? "This computer"))
        .when(state === "unavailable", (el) => el.child(text("Offline", 12, t.muted))),
      ...spaces().filter((s) => s.machine === name).map((space) =>
        row(t, `side-space-${space.id}`, space.name, () => run("space.select", { id: space.id }))
          .pl(30)
          .when(space.active, (el) => el.bg(t.selected))
          .child(icon("folder", 15, t.muted))
          .child(div().flex_1().min_w(0).truncate().text_size(13).child(space.name))
          .when(Boolean(summary.byName?.[space.name]), (el) =>
            el.child(badge(summary.byName[space.name], t.canvas, t.blocked)))),
    ];
  });
  const work = summary.work ?? [];
  const live = agents();

  return v_flex().size_full().min_h(0).pt(8).pb(4).gap(2).text_color(t.foreground)
    .child(heading(t, "Workspaces")
      .child(iconButton(t, "side-new-space", "plus", "New workspace", () => run("space.new", { machine: "" })))
      .child(iconButton(t, "side-fold", "panel-left", "Hide sidebar", () => run("layout.hide", { id: "sidebar" }))))
    .children(groups)
    .child(row(t, "side-connect", "Connect to a machine", openMachines)
      .child(icon("plug", 15, t.muted)).child(text("Connect to a machine", 13, t.muted)))
    .child(heading(t, "Agents").mt(14).child(badge(work.length || live.length, t.muted, t.raised)))
    .child(v_flex().flex_1().min_h(0).gap(1).overflow_hidden()
      .children(work.map((item, i) =>
        row(t, `side-work-${i}`, item.name, () => run("layout.show", { id: "factory" }))
          .child(icon(item.needs ? "alert" : "loader", 15, item.needs ? t.blocked : t.working))
          .child(div().flex_1().min_w(0).truncate().text_size(13).child(item.name))
          .child(text(item.needs && i ? "" : item.note, 12, t.muted))))
      .when(!work.length, (el) => el.children(live.map((agent) =>
        row(t, `side-agent-${agent.address}`, agent.title, () => run("agent.focus", { terminal: agent.address }))
          .child(icon("loader", 15, t.working))
          .child(div().flex_1().min_w(0).truncate().text_size(13).child(agent.title))))))
    .child(div().flex_none().mx(8).h(1).bg(t.border))
    .child(row(t, "side-help", "Help", () => run("app.help"))
      .child(icon("help", 15, t.muted)).child(text("Help", 13, t.muted)))
    .child(row(t, "side-settings", "Settings", () => run("app.settings"))
      .child(icon("sliders", 15, t.muted)).child(text("Settings", 13, t.muted)));
}

export function rail(t = theme()) {
  const count = shared(SUMMARY)?.work?.length || agents().length;
  return v_flex().size_full().pt(10).gap(10).items_center()
    .child(iconButton(t, "rail-terminals", "terminal", "Show terminals", () => {
      run("layout.show", { id: "sheet" });
      run("layout.hide", { id: "rail" });
    }))
    .when(count > 0, (el) => el.child(badge(count, t.muted, t.raised)));
}
