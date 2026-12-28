// The project switcher: a popover under the bar's project button. `view` is the ChurnStudio copy that draws it.
import { div } from "gpui-kit";
import { InputState, v_flex } from "gpui-base";
import { panes, run, setShared, shared, spaces, theme } from "herdr";
import * as C from "./controls.js";
import { ask, closeSelf } from "./host.js";
import { OPEN, SUMMARY, SWITCHER } from "./native.js";
import { openTerminal } from "./onboard.js";
import { spaceOf, suggestProject } from "./project.js";
import { place } from "./side-menus.js";
import { badge, icon, MONO, pill, popover, press, text } from "./ui.js";

const ALL = "all";

export function initSwitcher(view, cx) {
  view.find = null;
  // The row the arrow keys are on; -1 until the owner types or presses one.
  view.at = -1;
  setShared(SWITCHER, true);
  cx.spawn(async (cx) => {
    await cx.sleep(0);
    view.find = InputState.new({ placeholder: "Find a project" });
    view.find.on("change", (_e, cx) => {
      view.at = 0;
      cx.notify();
    });
    view.find.on("submit", () => pick(view, rowsOf(view)[view.at]));
    C.hasKeyboard(view.find);
    view.find.focus();
    cx.notify();
  });
}

export function closeSwitcher() {
  setShared(SWITCHER, false);
}

// The projects the search finds, after "All projects" while nothing is searched for.
function rowsOf(view) {
  const projects = shared(SUMMARY)?.projects ?? [];
  const wanted = view.find?.value().trim().toLowerCase() ?? "";
  const found = projects.filter((p) => `${p.label} ${p.repo}`.toLowerCase().includes(wanted));
  return wanted ? found.map((p) => p.repo) : [ALL, ...found.map((p) => p.repo)];
}

function pick(view, repo) {
  if (!repo) return;
  run("layout.show", { id: "factory" });
  setShared(OPEN, false);
  // The terminals go to the project too: to its open workspace, or to a new one in its folder.
  const projects = shared(SUMMARY)?.projects ?? [];
  const space = spaceOf(repo, spaces(), projects, (s) => place(s, panes()));
  view.changeView(space ? { project: repo, space: space.id } : { project: repo });
  if (space && !space.active) run("space.select", { id: space.id });
  if (!space && projects.some((p) => p.repo === repo)) openTerminal(run, repo);
  ask({ type: "project", repo });
  closeSelf();
}

function choose(purpose) {
  run("layout.show", { id: "factory" });
  setShared(OPEN, false);
  ask({ type: "repository", purpose });
  closeSelf();
}

export function switcher(view, t = theme()) {
  const summary = shared(SUMMARY);
  const projects = summary?.projects ?? [];
  const chosen = shared("churn.studio.view")?.project ?? null;
  const current = shared(OPEN) ? ALL : chosen;
  const space = spaces().find((s) => s.active);
  const tabs = new Set(space?.tabs.map((tab) => tab.id));
  const cwd = panes().find((pane) => pane.terminal && tabs.has(pane.tab))?.cwd;
  const suggested = chosen === null ? suggestProject(space, projects, cwd)?.repo : null;
  const rows = rowsOf(view);
  const needs = summary?.needs ?? 0;

  const row = (repo, label, height) =>
    press(`studio-project-${repo}`, label, () => pick(view, repo))
      .w_full().h(height).px(10).gap(12).rounded(8).justify_start()
      .when(rows[view.at] === repo, (el) => el.bg(t.hover))
      .when(current === repo, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover));
  const count = (n) => badge(n, t.canvas, t.blocked);

  const projectRow = (project) =>
    row(project.repo, `${project.label}, ${project.needs ? `${project.needs} need you` : "nothing needs you"}`, 48)
      .tooltip(project.repo)
      .child(icon("folder", 16, t.muted))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().truncate().text_size(13).font_semibold().child(project.label))
        .child(div().truncate().text_size(12).font_family(MONO).text_color(t.muted).child(project.repo)))
      .when(project.repo === suggested, (el) => el.child(pill("Suggested", t.muted)))
      .when(!project.registered, (el) => el.child(pill("Not registered", t.muted)))
      .when(project.onboarding, (el) => el.child(pill("Onboarding", t.working)))
      .child(project.needs ? count(project.needs) : text("Nothing needs you", 12, t.muted))
      .when(current === project.repo, (el) => el.child(icon("check", 16, t.accent)));

  const action = (purpose, mark, color, label) =>
    press(`studio-project-${purpose}`, label, () => choose(purpose))
      .w_full().h(36).px(10).gap(12).rounded(8).justify_start().hover((s) => s.bg(t.hover))
      .child(icon(mark, 16, color))
      .child(text(label, 13).when(purpose === "onboard", (el) => el.font_semibold()));

  const all = rows.includes(ALL);
  const found = projects.filter((p) => rows.includes(p.repo));
  const card = popover(t, 400).p(10).gap(4)
    .on_key_down((e, cx) => {
      const by = e.key === "down" ? 1 : e.key === "up" ? -1 : 0;
      if (!by || !rows.length) return;
      view.at = view.at < 0 && by < 0 ? rows.length - 1 : (view.at + by + rows.length) % rows.length;
      cx.notify();
      cx.stop_propagation();
    })
    .when(Boolean(view.find), (el) => el.child(C.picker(t, view.find)))
    .when(all, (el) => el.child(row(ALL, `All projects, ${needs} need you`, 36).mt(4)
      .child(icon("inbox", 16, t.muted))
      .child(div().flex_1().text_size(13).child("All projects"))
      .when(needs > 0, (line) => line.child(count(needs)))
      .when(current === ALL, (line) => line.child(icon("check", 16, t.accent)))))
    .child(text("Projects", 12, t.muted).font_semibold().px(10).pt(6).pb(2))
    .when(!found.length, (el) => el.child(text(summary ? "No project matches" : "Reading the projects…", 12, t.muted).px(10).py(6)))
    .child(v_flex().id("studio-projects").max_h(360).min_h(0).overflow_y_scroll().gap(2).children(found.map(projectRow)))
    .child(div().flex_none().h(1).my(4).bg(t.input))
    .child(action("onboard", "plus", t.accent, "Onboard a repository…"))
    .child(action("open", "folder", t.muted, "Open a project folder…"));

  return div().id("churn-studio-switcher").size_full().flex().flex_col().items_start().text_color(t.foreground)
    .on_mouse_down("left", (_e, cx) => {
      closeSelf();
      cx.stop_propagation();
    })
    .child(card);
}
