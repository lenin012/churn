// The parts of Studio that work without Churn: they use only Herdr's own commands.
import { div, svg } from "gpui-kit";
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

const NARROW = 760;
// Whether the factory view shows what needs the owner.
export const OPEN = "churn.studio.open";
// `{needs, at}`: the count, and when it was read.
export const SUMMARY = "churn.studio.summary";
export const SUMMARY_AGE = 60_000;
// When the bar asked the factory view for New Work.
export const NEW_WORK = "churn.studio.new";
const icon = (name) => `mods/workspace-chrome/${name}.svg`;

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
  if (sheet) return factory ? "split" : "terminal";
  return factory ? "factory" : null;
}

// Shows come before hides, so the work area is never empty in between.
const MODES = [
  { id: "split", label: "Split", icon: "panel-right", tip: "Split: sidebar, terminals and factory", show: ["sidebar", "sheet", "factory"], hide: [] },
  { id: "terminal", label: "Terminal", icon: "terminal", tip: "Terminal: terminals only", show: ["sheet"], hide: ["sidebar", "factory"] },
  { id: "factory", label: "Factory", icon: "layers", tip: "Factory: the factory in place of terminals", show: ["factory"], hide: ["sheet"] },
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

const openMachines = () => run("app.settings", { section: "machines" });

function control(t, { id, label, tip = label, image, text = label, compact = false, on = false, primary = false, action }) {
  return Button.new(id)
    .h(28)
    .px(compact ? 7 : 9)
    .gap(6)
    .flex()
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(7)
    .text_size(12.5)
    .text_color(primary ? t.solid_foreground : on ? t.foreground : t.muted)
    .when(primary, (el) => el.bg(t.solid).hover((s) => s.opacity(0.9)))
    .when(!primary, (el) => el.when(on, (b) => b.bg(t.selected)).hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground)))
    .focus((s) => s.opacity(0.75))
    .accessibility_label(on ? `${label}, selected` : label)
    .tooltip(tip)
    .on_click(action)
    .when(Boolean(image), (el) => el.child(svg(image).size(14).flex_none()))
    .when(!compact || !image, (el) => el.child(text));
}

export function bar(view, t = theme()) {
  const compact = view.width !== undefined && view.width < NARROW;
  const mode = viewMode();
  const space = activeSpace();
  const name = space?.machine ?? null;
  const state = machines().find((machine) => machine.name === name)?.layout;
  const status = { loading: "Loading", unavailable: "Unavailable" }[state];
  const machine = name ?? "This computer";
  const machineLabel = status ? `${machine} · ${status}` : machine;
  const needs = shared(SUMMARY)?.needs;
  const needsLabel = needs === undefined ? "Needs you" : `Needs you ${needs}`;

  return h_flex()
    .id("churn-studio-bar")
    .size_full()
    .min_w(0)
    .px(8)
    .gap(2)
    .items_center()
    .on_size_change((size, cx) => {
      const width = size.width / view.zoom();
      if (width === view.width) return;
      view.width = width;
      cx.notify();
    })
    .children(MODES.map((item) => control(t, {
      id: `studio-mode-${item.id}`,
      label: item.label,
      tip: item.tip,
      image: icon(item.icon),
      compact,
      on: mode === item.id,
      action: (_e, cx) => setMode(item, cx),
    })))
    .child(div().w(1).h(15).mx(4).flex_none().bg(t.border))
    .child(control(t, {
      id: "studio-sidebar",
      label: "Sidebar",
      tip: isShown("sidebar") ? "Hide sidebar" : "Show sidebar",
      image: icon("sidebar"),
      compact,
      on: isShown("sidebar"),
      action: (_e, cx) => {
        run("layout.toggle", { id: "sidebar" });
        cx.notify();
      },
    }))
    .child(div().flex_1())
    .child(control(t, {
      id: "studio-new-terminal",
      label: "New terminal",
      tip: `New terminal on ${machineName(space)}`,
      image: icon("plus"),
      compact,
      action: newTerminal,
    }))
    // The factory panel has its own New Work, so this one shows only while that is hidden.
    .when(!isShown("factory"), (el) => el.child(control(t, {
      id: "studio-bar-new-work",
      label: "New Work",
      tip: "Hand new work to the factory",
      primary: true,
      action: (_e, cx) => {
        run("layout.show", { id: "factory" });
        setShared(NEW_WORK, Date.now());
        cx.notify();
      },
    })))
    .child(control(t, {
      id: "studio-open-folder",
      label: "Open folder",
      tip: "Open a folder on this computer as a new workspace",
      image: "mods/files/file.svg",
      compact,
      action: openFolder,
    }))
    .child(div().flex_1())
    .child(control(t, {
      id: "studio-bar-needs-you",
      label: needsLabel,
      tip: `${needsLabel}: show what waits for you in the factory`,
      on: Boolean(needs),
      action: (_e, cx) => {
        run("layout.show", { id: "factory" });
        setShared(OPEN, true);
        cx.notify();
      },
    }))
    .child(control(t, {
      id: "studio-machine",
      label: machineLabel,
      tip: `${machineLabel}: open Settings > Machines`,
      image: icon(name === null ? "monitor" : "server"),
      text: div().max_w(180).truncate().when(Boolean(status), (el) => el.text_color(state === "unavailable" ? t.blocked : t.muted)).child(machineLabel),
      compact,
      on: false,
      action: openMachines,
    }))
    .child(control(t, {
      id: "studio-more",
      label: "More",
      tip: "Commands, help, appearance, settings and layouts",
      text: "⋯",
      action: () => openOverlay({ mod: "churn-studio", kind: "popup", width: 300, height: 380, props: { role: "menu" } }),
    }));
}

export function menu(view, t = theme()) {
  const close = () => {
    const overlay = props()?.overlay;
    if (overlay) closeOverlay(overlay);
  };
  const current = shared("layout");
  const row = (id, label, command, args, on = false) =>
    Button.new(id)
      .h(31)
      .px(8)
      .gap(8)
      .flex()
      .flex_none()
      .items_center()
      .rounded(7)
      .text_color(t.foreground)
      .when(on, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .focus((s) => s.bg(t.hover))
      .accessibility_label(on ? `${label}, current` : label)
      .on_click(() => {
        close();
        run(command, args);
      })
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
    .p(5)
    .bg(t.popover)
    .text_size(12.8)
    .overflow_y_scrollbar()
    .child(row("studio-palette", "Search and commands", "app.palette", {}))
    .child(row("studio-help", "Shortcuts and help", "app.help", {}))
    .child(row("studio-look", "Appearance", "app.settings", { section: "look" }))
    .child(row("studio-machines", "Machines", "app.settings", { section: "machines" }))
    .child(row("studio-settings", "All settings", "app.settings", {}))
    .child(div().flex_none().mx(7).my(4).h(1).bg(t.border))
    .child(div().flex_none().px(8).py(3).text_size(11).text_color(t.muted).child("Layouts"))
    .children(layouts().map((name) => row(`studio-layout-${name}`, name, "layout.switch", { name }, name === current)));
}

// Shown while no project is registered. `onboard` and `existing` are click handlers.
export function welcome({ onboard, existing }, t = theme()) {
  return v_flex()
    .flex_none()
    .p(16)
    .gap(10)
    .items_center()
    .rounded(11)
    .border(1)
    .border_color(t.border)
    .bg(t.background)
    .child(div().text_size(16).font_semibold().text_color(t.foreground).child("Welcome to Churn Studio"))
    .child(div().whitespace_normal().text_color(t.foreground)
      .child("Churn runs coding agents on your repository and lands their work only after it passes its checks."))
    .child(h_flex()
      .flex_wrap()
      .justify_center()
      .gap(6)
      .child(control(t, { id: "welcome-onboard", label: "Onboard repository", primary: true, action: onboard }))
      .child(control(t, { id: "welcome-existing", label: "Open existing project", primary: true, action: existing })))
    .child(div().whitespace_normal().text_color(t.muted).child("Request → Plan → Implement → Review → Land"));
}
