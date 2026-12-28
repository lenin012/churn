// The parts of Studio that work without Churn: they use only Herdr's own commands.
import { div, image, svg } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import {
  closeOverlay,
  layout,
  layouts,
  machines,
  notify,
  openOverlay,
  pickFolder,
  props,
  run,
  setShared,
  shared,
  spaces,
  theme,
} from "herdr";
import * as C from "./controls.js";
import { icon, path, press, text } from "./ui.js";

const NARROW = 480;
// Whether the factory view shows what needs the owner.
export const OPEN = "churn.studio.open";
// `{needs, at}`: the count, and when it was read.
export const SUMMARY = "churn.studio.summary";
export const SUMMARY_AGE = 60_000;
// When the bar asked the factory view for New Work.
export const NEW_WORK = "churn.studio.new";

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function isShown(id) {
  const node = findNode(layout(), id);
  return Boolean(node && !node.hidden);
}

function viewMode() {
  const sheet = isShown("sheet");
  const factory = isShown("factory");
  if (sheet) return factory ? "both" : "terminals";
  return factory ? "factory" : null;
}

// Shows come before hides, so the work area is never empty in between. The sidebar has its own button.
const MODES = [
  { id: "terminals", label: "Terminals", icon: "terminal", tip: "Terminals only", show: ["sheet"], hide: ["factory", "rail"] },
  { id: "both", label: "Both", icon: "columns", tip: "Terminals and factory", show: ["sheet", "factory"], hide: ["rail"] },
  { id: "factory", label: "Factory", icon: "layout", tip: "Factory in place of terminals", show: ["factory", "rail"], hide: ["sheet"] },
];

function setMode(mode, cx) {
  for (const id of mode.show) run("layout.show", { id });
  for (const id of mode.hide) run("layout.hide", { id });
  cx.notify();
}

const activeSpace = () => spaces().find((space) => space.active);
const machineName = (space) => space?.machine ?? "this computer";

// A new terminal must be seen, also from the Factory view.
export function showTerminals() {
  if (!isShown("sheet")) run("layout.show", { id: "sheet" });
}

function newTerminal() {
  const space = activeSpace();
  showTerminals();
  if (space) run("tab.new", { space: space.id });
  else run("space.new", { machine: "" });
}

function openFolder(_e, cx) {
  cx.spawn(async () => {
    try {
      const folder = await pickFolder({ prompt: "Open folder" });
      if (folder === null) return;
      showTerminals();
      run("space.new", { folder, machine: "" });
    } catch (e) {
      notify({ title: "Could not open the folder", body: e.message ?? String(e), level: "error" });
    }
  });
}

export const openMachines = () => run("app.settings", { section: "machines" });

// Studio's one button: the caller adds what it holds. `on` is a picked state, shown by its background.
export function button(t, id, label, action, { primary = false, on = false, tip } = {}) {
  return Button.new(id)
    .flex()
    .flex_none()
    .items_center()
    .gap(8)
    .px(8)
    .py(4)
    .rounded(8)
    .border(1)
    .border_color("#00000000")
    .text_color(primary ? t.solid_foreground : t.foreground)
    .when(primary, (el) => el.bg(t.solid).hover((s) => s.opacity(0.88)))
    .when(!primary, (el) => el.when(on, (b) => b.bg(t.selected)).hover((s) => s.bg(on ? t.selected : t.hover)))
    .focus((s) => s.border_color(t.accent))
    .accessibility_label(on ? `${label}, selected` : label)
    .when(Boolean(tip), (el) => el.tooltip(tip))
    .on_click(action);
}

function control(t, { id, label, tip = label, image, text = label, compact = false, on = false, primary = false, action }) {
  return button(t, id, label, action, { primary, on, tip })
    .h(28)
    .gap(4)
    .justify_center()
    .text_size(12)
    .when(Boolean(image), (el) => el.child(svg(image).size(12).flex_none()))
    .when(!compact || !image, (el) => el.child(text));
}

// The window's top bar.
export function bar(view, t = theme()) {
  const compact = view.width !== undefined && view.width < 1100;
  const mode = viewMode();
  const project = shared("churn.studio.view")?.project;
  const name = shared(OPEN) || !project || project === "all" ? "All projects" : project.split("/").at(-1);
  const boxed = (id, label, action) =>
    press(id, label, action).h(31).rounded(8).border(1).border_color(t.input).bg(t.surface)
      .hover((s) => s.bg(t.hover)).justify_center().gap(8);

  return h_flex()
    .id("churn-studio-bar")
    .size_full()
    .min_w(0)
    // The system draws its window buttons at the left.
    .pl(78)
    .pr(8)
    .gap(10)
    .items_center()
    .overflow_hidden()
    .on_size_change((size, cx) => {
      const width = size.width / view.zoom();
      if (width === view.width) return;
      view.width = width;
      cx.notify();
    })
    .child(h_flex().flex_none().gap(9).items_center()
      .child(image("mods/churn-studio/icons/mark.svg").size(22).flex_none())
      .when(!compact, (el) => el.child(h_flex().gap(4)
        .child(text("Churn", 13.5).font_bold())
        .child(text("Studio", 13.5, t.muted)))))
    .child(boxed("bar-project", `Project ${name}`, () => {
      run("layout.show", { id: "factory" });
      setShared(OPEN, false);
      setShared("churn.studio.picker", Date.now());
    }).px(11)
      .child(icon("folder", 15, t.muted))
      .child(text(name, 13).font_semibold())
      .child(icon("chevron-down", 13, t.muted)))
    .child(h_flex().flex_1().min_w(0).justify_center()
      .child(boxed("bar-search", "Search or run a command", () => run("app.palette"))
        .w_full().max_w(340).px(11).justify_start().overflow_hidden()
        .child(icon("search", 15, t.muted))
        .child(text("Search or run a command", 13, t.muted).min_w(0).truncate())))
    .child(C.segmented({ ...t, background: t.surface, raised: t.selected }, "studio-mode",
      MODES.map((item) => [item.id, compact ? "" : item.label, { icon: path(item.icon), tip: item.tip, name: item.tip }]),
      mode, (id, cx) => setMode(MODES.find((item) => item.id === id), cx)).h(31).items_center().rounded(9))
    .child(C.button(t, "studio-bar-new-work", "New Work", (cx) => {
      run("layout.show", { id: "factory" });
      setShared(NEW_WORK, Date.now());
      cx.notify();
    }, { kind: "primary", icon: path("plus") }).h(31).font_semibold().text_size(13))
    .child(C.button({ ...t, raised: t.surface }, "studio-new-terminal", "Terminal", newTerminal,
      { icon: path("plus"), name: "New terminal" }).h(31).px(13).font_semibold().text_size(13))
    .child(press("studio-more", "More", () => openOverlay({ mod: "churn-studio", kind: "popup", width: 300, height: 380, props: { role: "menu" } }))
      .size(28).rounded(6).justify_center().hover((s) => s.bg(t.hover))
      .child(icon("ellipsis", 16, t.muted)));
}

export function menu(view, t = theme()) {
  const close = () => {
    const overlay = props()?.overlay;
    if (overlay) closeOverlay(overlay);
  };
  const current = shared("layout");
  const row = (id, label, command, args, on = false) =>
    button(t, id, label, () => {
      close();
      run(command, args);
    }, { on })
      .h(32)
      .child(div().flex_1().min_w(0).truncate().child(label))
      .when(on, (el) => el.child(div().text_size(11).text_color(t.muted).child("Current")));

  return v_flex()
    .id("churn-studio-menu")
    .track_focus(view.focus)
    .on_key_down((e, cx) => {
      if (e.key !== "escape") return;
      close();
      cx.stop_propagation();
    })
    .size_full()
    .min_h(0)
    .p(4)
    .bg(t.popover)
    .text_size(13)
    .overflow_y_scrollbar()
    .child(row("studio-palette", "Search and commands", "app.palette", {}))
    .child(row("studio-help", "Shortcuts and help", "app.help", {}))
    .child(row("studio-look", "Appearance", "app.settings", { section: "look" }))
    .child(row("studio-machines", "Machines", "app.settings", { section: "machines" }))
    .child(row("studio-settings", "All settings", "app.settings", {}))
    .child(div().flex_none().mx(8).my(4).h(1).bg(t.border))
    .child(div().flex_none().px(8).py(4).text_size(11).text_color(t.muted).child("Layouts"))
    .children(layouts().map((name) => row(`studio-layout-${name}`, name, "layout.switch", { name }, name === current)));
}

// Shown while no project is registered. `onboard` and `existing` are click handlers.
export function welcome({ onboard, existing }, t = theme()) {
  return v_flex()
    .flex_none()
    .p(16)
    .gap(12)
    .items_center()
    .rounded(11)
    .border(1)
    .border_color(t.border)
    .bg(t.background)
    .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Welcome to Churn Studio"))
    .child(div().whitespace_normal().text_color(t.foreground)
      .child("Churn runs coding agents on your repository and lands their work only after it passes its checks."))
    .child(h_flex()
      .flex_wrap()
      .justify_center()
      .gap(8)
      .child(control(t, { id: "welcome-onboard", label: "Onboard repository", primary: true, action: onboard }))
      .child(control(t, { id: "welcome-existing", label: "Open existing project", primary: true, action: existing })))
    .child(div().whitespace_normal().text_color(t.muted).child("Request → Plan → Implement → Review → Land"));
}
