import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, setShared, shared, spaces, theme } from "herdr";

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function readSummary() {
  const raw = shared("churn.carbon.summary");
  if (!raw || typeof raw !== "object") return { blocked: 0, mergeable: 0, running: 0 };
  return {
    blocked: Number(raw.blocked) || 0,
    mergeable: Number(raw.mergeable) || 0,
    running: Number(raw.running) || 0,
  };
}

export default class FactoryBar extends View {
  openNew(_e, cx) {
    cx.stop_propagation();
    const factory = findNode(layout(), "factory");
    setShared("churn.carbon.compose", { at: Date.now(), space: spaces().find((s) => s.active)?.id ?? null });
    if (factory?.hidden) run("layout.show", { id: "factory" });
  }

  toggleDesk(_e, cx) {
    cx.stop_propagation();
    run("layout.toggle", { id: "factory" });
  }

  badge(id, text, color) {
    return h_flex()
      .id(id)
      .h(18)
      .px(5)
      .items_center()
      .rounded(5)
      .bg(`${color}26`)
      .text_size(11)
      .font_semibold()
      .text_color(color)
      .child(text);
  }

  render() {
    const t = theme();
    const stop = (_e, cx) => cx.stop_propagation();
    const factory = findNode(layout(), "factory");
    const open = Boolean(factory && !factory.hidden);
    const { blocked, mergeable, running } = readSummary();
    const urgentColor = blocked > 0 ? t.blocked : mergeable > 0 ? t.done : null;
    const iconColor = urgentColor ?? (open ? t.foreground : t.muted);

    return h_flex()
      .id("churn-carbon-bar")
      .size_full()
      .pr(10)
      .items_end()
      .child(
        h_flex()
          .h(35)
          .w_full()
          .gap(6)
          .items_center()
          .justify_end()
          .text_size(12.5)
          .child(div().w(1).h(15).flex_none().bg(t.border))
          .child(
            h_flex()
              .id("churn-bar-new")
              .h(28)
              .px(8)
              .gap(5)
              .flex_none()
              .items_center()
              .rounded(7)
              .text_color(t.muted)
              .cursor_pointer()
              .tooltip("Hand in a new work order")
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_mouse_down("left", stop)
              .on_click((e, cx) => this.openNew(e, cx))
              .child(svg("mods/workspace-chrome/plus.svg").size(13))
              .child("Order"),
          )
          .child(
            h_flex()
              .id("churn-bar-toggle")
              .h(28)
              .px(9)
              .gap(6)
              .flex_none()
              .items_center()
              .rounded(7)
              .when(open, (el) => el.bg(t.selected))
              .when(!open && Boolean(urgentColor), (el) => el.bg(`${urgentColor}1a`))
              .text_color(open || urgentColor ? t.foreground : t.muted)
              .cursor_pointer()
              .tooltip(open ? "Hide factory column" : "Show factory column")
              .hover((s) => s.bg(open ? t.selected : t.hover).text_color(t.foreground))
              .on_mouse_down("left", stop)
              .on_click((e, cx) => this.toggleDesk(e, cx))
              .child(
                running > 0 && !urgentColor
                  ? svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().text_color(t.working).spin(900)
                  : svg("mods/workspace-chrome/layers.svg").size(14).flex_none().text_color(iconColor),
              )
              .child("Factory")
              .when(blocked > 0, (el) => el.child(this.badge("churn-bar-blocked", `!${blocked}`, t.blocked)))
              .when(mergeable > 0, (el) => el.child(this.badge("churn-bar-ready", `✓${mergeable}`, t.done)))
              .when(running > 0 && !urgentColor, (el) =>
                el.child(div().text_size(11.5).font_medium().text_color(t.working).child(String(running))),
              ),
          ),
      );
  }
}
