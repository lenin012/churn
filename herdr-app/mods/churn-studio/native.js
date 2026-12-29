// The parts of Studio that work without Churn: they use only Herdr's own commands.
import { div, image, svg } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import {
  layout,
  machines,
  notify,
  openOverlay,
  pickFolder,
  run,
  setShared,
  shared,
  spaces,
  theme,
} from "herdr";
import * as C from "./controls.js";
import { ask } from "./host.js";
import { emptyState, icon, path, press, text } from "./ui.js";

const NARROW = 480;
// Whether the factory view shows what needs the owner.
export const OPEN = "churn.studio.open";
// `{days}`: the factory view shows the Costs page over that period. Null: it does not.
export const COSTS = "churn.studio.costs";
// `{needs, at}`: the count, and when it was read. `{missing: true, at}`: Churn is not installed.
export const SUMMARY = "churn.studio.summary";
export const SUMMARY_AGE = 60_000;
// When the bar asked the factory view for New Work.
export const NEW_WORK = "churn.studio.new";
// Whether the project switcher is open, so that its button shows it.
export const SWITCHER = "churn.studio.switcher";
export const MENU = "churn.studio.menu";
// `{at, what}`: opens a popover as its button does. For screenshots: a shell cannot click.
const SHOW = "churn.studio.show";

export function openSwitcher(view) {
  const compact = view.width !== undefined && view.width < 1100;
  const zoom = view.zoom();
  openOverlay({
    mod: "churn-studio", kind: "popup", frame: "none", width: 400, height: 640,
    at: { x: (compact ? 110 : 136) * zoom, y: 45 * zoom }, props: { role: "switcher" },
  });
}

// Wide enough for the guide beside the menu. The bar is as wide as the window.
export function openMenu(view, guide = false) {
  const zoom = view.zoom();
  openOverlay({
    mod: "churn-studio", kind: "popup", frame: "none", width: 692, height: 760,
    at: { x: Math.max(0, ((view.width ?? 1280) - 700) * zoom), y: 45 * zoom }, props: { role: "menu", guide },
  });
}

export function showAsked(view) {
  const asked = shared(SHOW);
  if (!asked || (asked.what !== "projects" && asked.what !== "menu" && asked.what !== "guide")) return;
  setShared(SHOW, null);
  if (Date.now() - asked.at > 30_000) return;
  if (asked.what === "projects") openSwitcher(view);
  else openMenu(view, asked.what === "guide");
}

export function findNode(node, id) {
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
  if (isShown("sheet")) return;
  run("layout.show", { id: "sheet" });
  run("layout.hide", { id: "rail" });
}

export function newTerminal() {
  const space = activeSpace();
  showTerminals();
  if (space) run("tab.new", { space: space.id });
  else run("space.new", { machine: "" });
}

export function openFolder(_e, cx) {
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

export const SIDEBAR_WIDTH = 231;
export const RAIL_WIDTH = 52;
// Below this width the sidebar is its icon rail.
const NARROW_WINDOW = 1000;
const FOLDED_HERE = "churn.studio.side.narrow";

export const sidebarWidth = () => findNode(layout(), "sidebar")?.size?.px ?? SIDEBAR_WIDTH;

export const resizeSidebar = (px) => run("layout.resize", { id: "sidebar", px });

// Folds the sidebar as the window gets narrow, and opens it again as it gets wide, but only if this folded it.
export function fitSidebar(width) {
  if (width < NARROW_WINDOW) {
    if (shared(FOLDED_HERE) || sidebarWidth() <= RAIL_WIDTH) return;
    setShared(FOLDED_HERE, true);
    resizeSidebar(RAIL_WIDTH);
  } else if (shared(FOLDED_HERE)) {
    setShared(FOLDED_HERE, false);
    resizeSidebar(SIDEBAR_WIDTH);
  }
}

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

// The window's top bar.
export function bar(view, t = theme()) {
  const compact = view.width !== undefined && view.width < 1100;
  const narrow = view.width !== undefined && view.width < NARROW_WINDOW;
  const first = firstRun();
  // No factory to work with: the bar of the first run.
  const reduced = first || Boolean(shared(SUMMARY)?.missing);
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
      fitSidebar(width);
      cx.notify();
    })
    .child(h_flex().flex_none().gap(9).items_center()
      .child(image("mods/churn-studio/icons/mark.svg").size(22).flex_none())
      .when(!compact, (el) => el.child(h_flex().gap(4)
        .child(text("Churn", 13.5).font_bold())
        .child(text("Studio", 13.5, t.muted)))))
    .when(!reduced, (el) => el.child(boxed("bar-project", `Project ${name}`, () => openSwitcher(view)).px(11)
      .when(Boolean(shared(SWITCHER)), (b) => b.border_color(t.accent))
      .child(icon("folder", 15, t.muted))
      .child(text(name, 13).font_semibold())
      .child(icon("chevron-down", 13, t.muted))))
    .child(narrow
      ? h_flex().flex_1().min_w(0).justify_end()
        .child(press("bar-search", "Search or run a command", () => run("app.palette"))
          .size(31).rounded(8).justify_center().hover((s) => s.bg(t.hover))
          .child(icon("search", 15, t.muted)))
      : h_flex().flex_1().min_w(0).justify_center()
        .child(boxed("bar-search", "Search or run a command", () => run("app.palette"))
          .w_full().max_w(340).px(11).justify_start().overflow_hidden()
          .child(icon("search", 15, t.muted))
          .child(text("Search or run a command", 13, t.muted).min_w(0).truncate())))
    .when(!reduced, (el) => el
      .child(C.segmented({ ...t, background: t.surface, raised: t.selected }, "studio-mode",
        MODES.map((item) => [item.id, compact ? "" : item.label, { icon: path(item.icon), tip: item.tip, name: item.tip }]),
        mode, (id, cx) => setMode(MODES.find((item) => item.id === id), cx)).h(31).items_center().rounded(9))
      .child(C.button(t, "studio-bar-new-work", "New Work", (cx) => {
        run("layout.show", { id: "factory" });
        setShared(NEW_WORK, Date.now());
        cx.notify();
      }, { kind: "primary", icon: path("plus") }).h(31).font_semibold().text_size(13)))
    .when(reduced, (el) => el.child(press("studio-set-up", "Set up the factory", () => {
      // The factory view asks, and may be hidden.
      run("layout.show", { id: "factory" });
      ask({ type: "repository", purpose: "onboard" });
    })
      .h(31).px(12).gap(8).rounded(8).hover((s) => s.bg(t.hover))
      .child(icon("layout", 15, t.muted))
      .child(text("Set up the factory", 13, t.muted).font_semibold())))
    .child(narrow && !reduced
      ? boxed("studio-new-terminal", "New terminal", newTerminal).w(31).child(icon("terminal", 15, t.foreground))
      : C.button({ ...t, raised: t.surface }, "studio-new-terminal", "Terminal", newTerminal,
        { icon: path("plus"), name: "New terminal", kind: reduced ? "primary" : undefined })
        .h(31).px(13).font_semibold().text_size(13))
    .child(press("studio-more", "More", () => openMenu(view))
      .size(28).rounded(6).justify_center().hover((s) => s.bg(t.hover))
      .when(Boolean(shared(MENU)), (el) => el.bg(t.selected))
      .child(icon("ellipsis", 16, t.muted)));
}

const INSTALL_GUIDE = "https://github.com/lenin012/churn#set-up-once";
export const openInstallGuide = (cx) => cx.open_url(INSTALL_GUIDE);
export const addMachine = () => run("mod.open", { name: "machine-add" });

// The first run: no workspace, and no project with a factory yet.
export const firstRun = () => !spaces().length && !shared(SUMMARY)?.projects?.some((project) => project.registered);

// Set when the first run hid the terminals, so that they come back with the first workspace.
const HID_SHEET = "churn.studio.firstrun";
// The first run takes the whole centre, and a terminal area with nothing open says what to do.
export function fitEmpty() {
  if (firstRun()) {
    if (isShown("sheet") || !isShown("factory")) {
      run("layout.show", { id: "factory" });
      run("layout.hide", { id: "sheet" });
      run("layout.hide", { id: "rail" });
      setShared(HID_SHEET, true);
    }
  } else if (shared(HID_SHEET)) {
    showTerminals();
    setShared(HID_SHEET, false);
  }
  const none = !spaces().length;
  if (none === isShown("no-terminals")) return;
  run(none ? "layout.show" : "layout.hide", { id: "no-terminals" });
  run(none ? "layout.hide" : "layout.show", { id: "main" });
}

// The terminal area with no terminal in it.
export function noTerminals(t = theme()) {
  return v_flex().size_full().items_center().justify_center().bg(t.canvas).text_color(t.foreground)
    .child(emptyState(t, {
      id: "studio-no-terminals",
      mark: "terminal",
      title: "No terminals open",
      line: "Open a shell here, or connect to a machine.",
      buttons: [
        { id: "empty-new-terminal", label: "New terminal", icon: "plus", action: newTerminal },
        { id: "empty-connect", label: "Connect to a machine", icon: "plug", action: addMachine },
      ],
    }));
}

// The centre of the first run. `missing`: Churn is not installed.
export function welcome({ onboard, missing }, t = theme()) {
  const way = (id, mark, title, note, action, first = false) =>
    press(id, `${title}. ${note}`, action)
      .flex_1().min_w(0).min_h(74).p(16).gap(14).rounded(10).border(1)
      .border_color(first ? t.accent : t.border).bg(t.surface).hover((s) => s.bg(t.hover))
      .child(h_flex().flex_none().size(40).rounded(10).items_center().justify_center().bg(first ? t.solid : t.raised)
        .child(icon(mark, 18, first ? t.solid_foreground : t.foreground)))
      .child(v_flex().flex_1().min_w(0).items_start().gap(3)
        .child(text(title, 13.5).font_semibold())
        .child(div().w_full().whitespace_normal().line_height(1.45).text_size(12.5).text_color(t.muted).child(note)));
  const row = (...ways) => h_flex().w_full().gap(12).items_stretch().children(ways);

  return v_flex().id("studio-welcome").flex_none().w_full().max_w(632).items_center()
    .child(image("mods/churn-studio/icons/mark.svg").size(56).flex_none())
    .child(div().flex_none().mt(20).text_size(26).font_bold().child("Welcome to Churn Studio"))
    .child(div().flex_none().mt(8).text_size(14).text_color(t.muted)
      .child("Your terminals and your software factory, in one window."))
    .child(v_flex().flex_none().w_full().mt(24).gap(12)
      .child(row(
        way("welcome-terminal", "terminal", "Open a terminal", "Start a shell on this computer.", newTerminal, true),
        way("welcome-folder", "folder", "Open a folder", "Make a workspace from a project folder.",
          (_e, cx) => openFolder(null, cx))))
      .child(row(
        way("welcome-machine", "plug", "Connect to a machine", "Work on a remote machine over SSH.", addMachine),
        way("welcome-onboard", "layout", "Onboard a repository", "Set the factory up for a repository.", onboard))))
    .when(missing, (el) => el.child(h_flex().flex_none().w_full().mt(28).px(16).py(12).gap(12).items_center()
      .rounded(10).border(1).border_color(t.input).border_dashed()
      .child(icon("layout", 14, t.muted))
      .child(div().flex_1().min_w(0).whitespace_normal().text_size(12.5).text_color(t.muted)
        .child("Churn isn't installed on this computer. Studio works as a terminal app until it is."))
      .child(press("welcome-guide", "Install guide", (_e, cx) => openInstallGuide(cx))
        .h(24).px(8).rounded(6).hover((s) => s.bg(t.hover))
        .child(text("Install guide", 12.5, t.muted).font_semibold()))));
}
