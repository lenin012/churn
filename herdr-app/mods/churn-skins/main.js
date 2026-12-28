import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, checking, layoutOptions, machines, openOverlay, panes, props, run, setAgentOrder, spaces, theme, window } from "herdr";

const urgency = ["blocked", "done", "working", "idle"];
const art = (skin, name) => `mods/churn-skins/art/${skin}/${name}.svg`;

function stateLabel(state, since) {
  if (state === "working") {
    const minutes = since ? Math.floor((Date.now() - since) / 60000) : 0;
    return minutes > 0 ? `Working · ${minutes}m` : "Working";
  }
  return { blocked: "Needs you", done: "Done", idle: "Idle" }[state] ?? "";
}

function agentName(agent) {
  return agent.pane_name || (agent.app === "pi" ? "Pi console" : agent.program.name);
}

export default class ChurnSkins extends View {
  init(_props, cx) {
    this.foldedMachines = new Set();
    if (checking() || !["sidebar", "pane"].includes(props()?.role)) return;
    cx.timer.every(60000, (cx) => {
      if (window()?.visible && agents().some((agent) => agent.status === "working")) cx.notify();
    });
  }

  icon(skin, state, size, id) {
    const pic = div().id(id).size(size).flex_none().child(image(art(skin, state)).size(size));
    return state === "working" && layoutOptions().motion !== false
      ? pic.loop("opacity", { from: 0.6, to: 1, period: 1600 })
      : pic;
  }

  render() {
    const { role, skin, pane } = props() ?? {};
    if (role === "header") return this.header(skin);
    if (role === "sidebar") return this.sidebar(skin);
    if (role === "pane") return this.pane(skin, pane);
    return div();
  }

  header(skin) {
    const t = theme();
    const activeSpace = spaces().find((space) => space.active)?.id;
    const live = agents().filter((agent) => agent.space === activeSpace);
    const stat = (label, state) => h_flex().gap(6).items_center().flex_none().text_size(12)
      .child(div().font_semibold().text_color(t[state]).child(String(live.filter((a) => a.status === state).length)))
      .child(div().text_color(t.muted).child(label));
    return h_flex().size_full().min_w(0).overflow_hidden().px(14).gap(14).items_center().bg(t.canvas)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).truncate().child("Factory floor"))
      .child(stat("Working", "working"))
      .child(stat("Blocked", "blocked"))
      .child(div().flex_1().min_w(0))
      .when(layoutOptions().artwork !== false, (el) => el.child(image(art(skin, "hero")).w(64).h(44).flex_none()));
  }

  sidebar(skin) {
    const t = theme();
    const live = [...agents()].sort((a, b) => Number(b.pinned) - Number(a.pinned) || urgency.indexOf(a.status) - urgency.indexOf(b.status));
    setAgentOrder(live.map((a) => a.address));
    const heading = (label) => div().px(8).pb(4).text_size(12).font_semibold().text_color(t.muted).child(label);
    const byMachine = new Map(machines().map(({ name, layout }) => [name, { layout, spaces: [] }]));
    if (!byMachine.has(null)) byMachine.set(null, { spaces: [] });
    for (const space of spaces()) {
      if (!byMachine.has(space.machine)) byMachine.set(space.machine, { spaces: [] });
      byMachine.get(space.machine).spaces.push(space);
    }
    const iconButton = (id, label, icon, onClick) => h_flex().id(id).size(20).flex_none().items_center()
      .justify_center().rounded(4).cursor_pointer().tooltip(label)
      .hover((el) => el.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(); }).child(icon);
    const spaceRow = (space) => {
      const menu = () => openOverlay({
        mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: space.id } },
      });
      return h_flex().id(`space-${space.id}`).pl(24).pr(4).py(3).gap(5).rounded(6).items_center().text_size(13).cursor_pointer()
        .text_color(space.active ? t.foreground : t.muted)
        .when(space.active, (el) => el.bg(t.selected))
        .hover((el) => el.bg(t.hover))
        .on_click(() => run("space.select", { id: space.id }))
        .on_mouse_down("right", menu)
        .child(div().flex_1().min_w(0).truncate().child(space.name))
        .child(div().text_color(t.muted).child(String(space.tabs.length)))
        .child(iconButton(`space-menu-${space.id}`, `Actions for ${space.name}`, "⋯", menu));
    };
    const machineRows = [...byMachine].map(([name, group]) => {
      const status = { loading: "Loading", unavailable: "Unavailable" }[group.layout];
      const folded = this.foldedMachines.has(name);
      const label = name ?? "This computer";
      const id = name ?? "local";
      return v_flex().flex_none()
        .child(h_flex().id(`machine-${id}`).h(26).px(4).gap(5).items_center().rounded(6).text_size(12).text_color(t.muted)
          .cursor_pointer().tooltip(`${folded ? "Show" : "Hide"} workspaces on ${label}`)
          .hover((el) => el.bg(t.hover))
          .on_click((_e, cx) => {
            if (!this.foldedMachines.delete(name)) this.foldedMachines.add(name);
            cx.notify();
          })
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(10).flex_none())
          .child(svg(`mods/workspace-chrome/${name === null ? "monitor" : "server"}.svg`).size(13).flex_none())
          .child(div().flex_1().min_w(0).truncate().font_semibold().child(label))
          .when(Boolean(status), (el) => el.child(div().text_size(10).text_color(group.layout === "unavailable" ? t.blocked : t.muted).child(status)))
          .when(name === null || group.layout === "ready", (el) => el.child(iconButton(
            `machine-new-${id}`, `New workspace and terminal on ${label}`, svg("mods/workspace-chrome/plus.svg").size(12),
            () => run("space.new", { machine: name ?? "" }),
          ))))
        .when(!folded, (el) => el.children(group.spaces.map(spaceRow)));
    });
    const agentRow = (agent) => h_flex().id(`agent-${agent.address}`).px(8).py(6).gap(8).rounded(6).items_center().cursor_pointer()
      .when(agent.focused, (el) => el.bg(t.selected))
      .hover((el) => el.bg(t.hover))
      .on_click(() => run("agent.focus", { terminal: agent.address }))
      .child(this.icon(skin, agent.status, 23, `icon-${agent.address}`))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(13).font_semibold().text_color(t.foreground).child(agentName(agent)))
        .child(div().truncate().text_size(11).text_color(agent.status === "blocked" ? t.blocked : t.muted)
          .child(stateLabel(agent.status, agent.since))));
    return v_flex().size_full().bg(t.chrome).border_r(1).border_color(t.border).p(10).gap(12)
      .child(h_flex().flex_none().px(8).gap(8).items_center()
        .child(image(art(skin, "mark")).w(22).h(28).flex_none())
        .child(div().text_size(18).font_semibold().text_color(t.foreground).child("Churn")))
      .child(v_flex().id("churn-skins-lists").flex_1().min_h(0).gap(16).overflow_y_scrollbar()
        .child(v_flex().flex_none().gap(3)
          .child(h_flex().justify_between().items_center()
            .child(heading("Machines"))
            .child(div().id("churn-skins-manage-machines").px(8).py(3).rounded(6).text_size(11).text_color(t.muted)
              .cursor_pointer().tooltip("Manage machines").hover((el) => el.bg(t.hover).text_color(t.foreground))
              .on_click(() => run("app.settings", { section: "machines" })).child("Manage")))
          .children(machineRows))
        .child(v_flex().flex_none().child(heading("Agents")).children(live.map(agentRow))
          .when(live.length === 0, (el) => el.child(div().px(8).text_size(12).text_color(t.muted).child("No live agents")))))
      .child(h_flex().id("churn-skins-settings").flex_none().px(8).py(7).gap(7).rounded(6).items_center()
        .text_size(12).text_color(t.muted).cursor_pointer().hover((el) => el.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("app.settings"))
        .child(svg("mods/workspace-chrome/settings.svg").size(15).flex_none())
        .child("Settings"));
  }

  pane(skin, id) {
    const t = theme();
    const pane = panes().find((p) => p.pane === id);
    if (!pane) return div();
    const agent = agents().find((a) => a.address === pane.terminal);
    const name = pane.name || (agent ? agentName(agent) : pane.title || "Terminal");
    return h_flex().id(`churn-skins-pane-${id}`).size_full().min_w(0).px(9).gap(8).items_center().bg(t.raised).border_b(1).border_color(t.border).text_size(12)
      .on_click(() => run("pane.focus", { pane: id }))
      .when(Boolean(agent), (el) => el.child(this.icon(skin, agent.status, 19, `pane-icon-${id}`)))
      .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(name))
      .when(Boolean(agent), (el) => el.child(div().flex_none().text_color(agent.status === "blocked" ? t.blocked : t.muted)
        .child(stateLabel(agent.status, agent.since))));
  }
}
