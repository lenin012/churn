// The bar's menu and the command guide beside it. `view` is the ChurnStudio copy that draws them.
import { div } from "gpui-kit";
import { h_flex, Input, InputState, v_flex } from "gpui-base";
import { keys, layouts, props, run, setShared, shared, theme } from "herdr";
import * as C from "./controls.js";
import { guide, PLACES } from "./commands.js";
import { openCosts } from "./costs-view.js";
import { closeSelf } from "./host.js";
import { MENU } from "./native.js";
import { icon, MONO, path, popover, press, text } from "./ui.js";

const keyName = (keystroke) =>
  keystroke.split("-").map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`).join(" ");

export function initMenu(view, cx) {
  view.guide = null;
  view.layoutsOpen = false;
  const bound = keys().find((key) => key.action === "layout.switch");
  view.layoutKey = bound ? keyName(bound.keys) : "";
  view.focus.focus();
  // The bar's button shows that the menu is open.
  cx.spawn(async (cx) => {
    await cx.sleep(0);
    setShared(MENU, true);
  });
  if (!props().guide) return;
  cx.spawn(async (cx) => {
    await cx.sleep(0);
    toggleGuide(view, cx);
  });
}

// A read-only use of a text field, so that a command can be selected where Copy does not work.
function toggleGuide(view, cx) {
  const chosen = shared("churn.studio.view")?.project;
  view.guide = view.guide
    ? null
    : {
      note: "",
      copied: null,
      rows: guide(chosen && chosen !== "all" ? chosen : null)
        .map((entry) => ({ ...entry, field: InputState.new({ value: entry.command }) })),
    };
  cx.notify();
}

function copy(view, entry, cx) {
  try {
    cx.write_to_clipboard(entry.command);
    view.guide.copied = entry.command;
    view.guide.note = `Copied: ${entry.command}`;
  } catch (e) {
    view.guide.note = `Copy is not available, so select the text. ${e.message ?? e}`;
  }
  cx.notify();
}

function guidePanel(view, t) {
  const { rows, note, copied } = view.guide;
  return popover(t, 420).id("studio-guide").max_h("100%").overflow_y_scroll().p(20).gap(10)
    .child(text("Command guide", 16).font_bold())
    .child(div().flex_none().whitespace_normal().text_size(12.5).text_color(t.muted)
      .child(note || "Copy, or select the text. Studio runs none of these."))
    .children(rows.map((entry, i) =>
      h_flex().flex_none().pt(10).gap(12).items_center().border_t(1).border_color(t.input)
        .child(v_flex().flex_1().min_w(0).gap(6).items_start()
          .child(h_flex().h(28).px(12).rounded(8).bg(t.background).items_center()
            // The field fills what it is given, so the chip is sized to the command.
            .w(Math.min(330, Math.ceil(entry.command.length * 7.8) + 30))
            .child(Input.new(entry.field).flex_1().min_w(0).text_size(13).font_family(MONO).font_semibold()
              .text_color(t.foreground)))
          .child(div().flex_none().whitespace_normal().text_size(12.5).text_color(t.muted).child(entry.label)))
        .child(C.icon(t, `studio-copy-${i}`, path(copied === entry.command ? "check" : "copy"), `Copy ${entry.command}`,
          (cx) => copy(view, entry, cx)))))
    .child(v_flex().flex_none().pt(10).gap(4).border_t(1).border_color(t.input)
      .children(PLACES.map((place) => div().whitespace_normal().text_size(11.5).text_color(t.muted).child(place))));
}

export function closeMenu() {
  setShared(MENU, false);
}

export function menu(view, t = theme()) {
  const current = shared("layout");
  const row = (id, mark, label, action, { on = false, end } = {}) =>
    press(id, on ? `${label}, selected` : label, action)
      .w_full().h(32).px(10).gap(12).rounded(7).justify_start()
      .when(on, (el) => el.bg(t.selected))
      .hover((s) => s.bg(on ? t.selected : t.hover))
      .child(mark ? icon(mark, 16, t.muted) : div().flex_none().w(16))
      .child(div().flex_1().min_w(0).truncate().text_size(13).child(label))
      .when(Boolean(end), (el) => el.child(end));
  const command = (name, args) => () => {
    closeSelf();
    run(name, args);
  };
  const line = () => div().flex_none().h(1).mx(7).my(4).bg(t.input);
  const keyBox = (value) =>
    h_flex().flex_none().h(20).px(6).rounded(5).border(1).border_color(t.input).items_center()
      .child(text(value, 11, t.muted).font_family(MONO));

  const list = popover(t, 264).id("studio-menu-list").max_h("100%").overflow_y_scroll().p(6).gap(1)
    .child(row("studio-palette", "search", "Search and commands", command("app.palette", {})))
    .child(row("studio-guide-row", "terminal", "Command guide", (_e, cx) => toggleGuide(view, cx), { on: Boolean(view.guide) }))
    .child(row("studio-costs", "coins", "Costs", () => {
      openCosts();
      closeSelf();
      run("layout.show", { id: "factory" });
    }))
    .child(row("studio-help", "keyboard", "Keyboard shortcuts", command("app.help", {})))
    .child(line())
    .child(row("studio-look", "sun", "Appearance", command("app.settings", { section: "look" })))
    .child(row("studio-switch", "layout", "Switch layout", (_e, cx) => {
      view.layoutsOpen = !view.layoutsOpen;
      cx.notify();
    }, { end: view.layoutKey ? keyBox(view.layoutKey) : null }))
    .when(view.layoutsOpen, (el) => el.children(layouts().map((name) =>
      row(`studio-layout-${name}`, null, name, command("layout.switch", { name }),
        { end: name === current ? icon("check", 14, t.accent) : null }))))
    .child(line())
    .child(row("studio-machines", "server", "Machines", command("app.settings", { section: "machines" })))
    .child(row("studio-settings", "sliders", "Settings", command("app.settings", {})));

  return h_flex()
    .id("churn-studio-menu")
    .track_focus(view.focus)
    .on_key_down((e, cx) => {
      if (e.key !== "escape") return;
      closeSelf();
      cx.stop_propagation();
    })
    .on_mouse_down("left", (_e, cx) => {
      closeSelf();
      cx.stop_propagation();
    })
    .size_full()
    .min_h(0)
    .gap(8)
    .justify_end()
    .items_start()
    .text_color(t.foreground)
    .when(Boolean(view.guide), (el) => el.child(guidePanel(view, t)))
    .child(list);
}
