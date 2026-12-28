// The onboarding page. `view` is the ChurnStudio copy that draws it.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, pickFolder, run, setShared, shared, spaces, theme } from "herdr";
import { showOrder } from "./attention-view.js";
import * as C from "./controls.js";
import { showTerminals } from "./native.js";
import {
  adaptOrder, choose, COMMANDS, currentStep, FIRST_COMMAND, inspect, onboardState, projectOf, repoChecks, start, stepState,
} from "./onboard.js";
import { ago, chip, icon, MONO, path, pill, press, raisedButton, text, tilde, tint } from "./ui.js";
import { currentStation } from "./work.js";

const LAUNCH = "churn.studio.onboard";

const STATES = {
  "missing-churn": "The installed churn command is not there yet. Open a terminal here, set CHURN_HOME to your copy of Churn, and run the command below.",
  "not-git": "This folder is not a Git repository. Run `git init` and make a commit, then choose it again.",
  "no-commit": "This repository has no commit. Make one, then choose it again.",
  "has-factory": "This repository has a .factory/ of its own. Move it into a project home with `churn home migrate`.",
  new: "Onboarding asks you to confirm in the terminal before it writes anything.",
  launched: "The repository is not registered yet. Read the terminal, then run the command again.",
  "needs-you": "The first work order is blocked. See Needs you.",
  registered: "Registered. A second run does only the missing steps.",
};
const STARTS = {
  "missing-churn": "Open terminal here",
  new: "Open terminal to onboard",
  launched: "Open terminal again",
  registered: "Continue onboarding",
};
const STATION_NAMES = { request: "Request", plan: "Plan", build: "Build", review: "Review", test: "Test", gate: "Gate" };

export function openProject(view, repo, cx) {
  view.onboard = null;
  view.change({ project: repo }, cx);
}

// The page of a repository whose folder is already known.
export function openOnboarding(view, repo, cx) {
  const current = {
    repo: { path: repo, top: repo, branch: "", commit: true, factory: false }, message: "", busy: "", command: null,
  };
  view.onboard = current;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const inspected = await inspect(exec, repo);
      if (inspected.top) current.repo = inspected;
    } catch (e) {
      current.message = e.message ?? String(e);
    }
    cx.notify();
  });
  return current;
}

// `purpose`: "onboard", or "open" for a project that Churn already knows.
export function chooseRepository(view, purpose, cx) {
  if (view.onboard?.busy) return;
  const current = { repo: null, message: "", busy: "Choosing a folder…", command: null };
  view.onboard = current;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const machine = spaces().find((space) => space.active)?.machine ?? null;
      const chosen = await choose({ exec, pickFolder }, machine);
      if (view.onboard !== current) return;
      current.busy = "";
      if (!chosen) view.onboard = null;
      else if (chosen.remote) {
        current.message = `Your workspace is on ${chosen.remote}, and onboarding takes folders on this computer. Select a workspace on this computer, then choose again.`;
      } else {
        current.repo = chosen;
        view.refresh(cx, true);
        const project = purpose === "open" && projectOf(chosen, view.projects);
        if (project) openProject(view, project.repo, cx);
      }
    } catch (e) {
      current.busy = "";
      current.message = e.message ?? String(e);
    }
    cx.notify();
  });
}

function startTerminal(view, current, kind, cx) {
  if (current.busy) return;
  current.busy = "Checking…";
  current.message = "";
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const result = await start({ exec, run }, kind, current.repo.top);
      current.repo = result.repo;
      current.command = result.command;
      if (!result.command) current.message = "The repository changed, so no terminal was opened.";
      else {
        if (kind === "onboard") setShared(LAUNCH, { repo: current.repo.top, at: Date.now() });
        showTerminals();
      }
    } catch (e) {
      current.message = `No terminal was opened. ${e.message ?? e}`;
    }
    current.busy = "";
    view.stale = true;
    cx.notify();
  });
}

// For the Approve item of the attention list.
export function approveRepository(view, repo, cx) {
  startTerminal(view, openOnboarding(view, repo, cx), "approve", cx);
}

const clock = (at) => new Date(at).toTimeString().slice(0, 5);
const para = (t, value, color = t.muted) =>
  div().flex_none().w_full().whitespace_normal().line_height(1.5).text_size(13).text_color(color).child(value);
const commandBox = (t, command) =>
  v_flex().flex_none().gap(4)
    .child(text("Run this in the terminal:", 12, t.muted))
    .child(div().flex_none().w_full().p(8).rounded(6).bg(t.surface).border(1).border_color(t.border).whitespace_normal()
      .text_size(12).font_family(MONO).child(command));

function step(t, number, title, at, status, body) {
  const state = stepState(number, at);
  const mark = h_flex().flex_none().size(24).rounded(12).items_center().justify_center();
  if (state === "done") mark.bg(tint(t.done)).child(icon("check", 14, t.done));
  else {
    mark.border(state === "current" ? 2 : 1).border_color(state === "current" ? t.accent : t.input)
      .child(text(`${number}`, 12, state === "current" ? t.accent : t.muted).font_bold());
  }
  return h_flex().flex_none().gap(12).items_stretch()
    .child(v_flex().flex_none().w(24).items_center()
      .child(mark)
      .when(number < 5, (el) => el.child(div().flex_1().w(1).my(4).bg(t.input))))
    .child(v_flex().flex_1().min_w(0).gap(8).pb(number < 5 ? 16 : 0)
      .child(h_flex().flex_none().h(24).gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_semibold().child(title))
        .when(Boolean(status), (el) => el.child(status)))
      .children(body.filter(Boolean)));
}

function checkCard(t, repo) {
  const cell = ({ label, value, ok }) =>
    h_flex().flex_1().min_w(0).gap(12).items_center()
      .child(icon(ok ? "check" : "x", 14, ok ? t.done : t.ansi1))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().text_size(12).text_color(t.muted).child(label))
        .child(div().truncate().text_size(12.5).font_family(MONO).font_semibold().child(value)));
  const checks = repoChecks(repo);
  return v_flex().flex_none().px(16).py(12).gap(12).rounded(10).border(1).border_color(t.border).bg(t.surface)
    .children([checks.slice(0, 2), checks.slice(2)].map((pair) => h_flex().gap(16).children(pair.map(cell))));
}

// The first work order, as a row of the work list. A press opens it there.
function adaptRow(view, t, project, order) {
  const running = order.tasks.flatMap((task) => task.attempts).find((attempt) => attempt.result === "running");
  const blocked = order.state === "blocked";
  const merged = order.state === "merged";
  const mark = blocked ? ["alert", t.blocked] : merged ? ["check-circle", t.done]
    : running ? ["loader", t.working] : ["clock", t.muted];
  const station = currentStation(order);
  const since = running ? `${Math.max(0, Math.floor((Date.now() - Date.parse(running.startedAt)) / 60_000))} min`
    : ago(order.updatedAt);
  const id = order.order.split("/")[0];
  return press("onboard-order", `Open the order ${order.title}`, (_e, cx) => {
    view.onboard = null;
    showOrder(view, { repo: project.repo, id: order.order }, cx);
  }).w_full().h(42).px(12).gap(12).rounded(10).border(1).border_color(t.border).bg(t.surface)
    .hover((s) => s.bg(t.hover))
    .child(icon(mark[0], 15, mark[1]))
    .child(text(id, 12, t.muted).font_family(MONO).font_medium())
    .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().child(order.title || order.slug))
    .when(Boolean(station), (el) => el.child(chip(STATION_NAMES[station], t)))
    .child(text(since, 12, t.muted))
    .child(icon("chevron-right", 14, t.muted));
}

export function onboardPanel(view, t = theme()) {
  const current = view.onboard;
  const { repo } = current;
  // Older data is only looked at: nothing starts from it.
  const read = view.state === "ready" || view.state === "empty" || view.state === "missing";
  const usable = Boolean(repo?.top && repo.commit);
  const launch = shared(LAUNCH);
  // A folder that cannot take a factory is told so, also without Churn.
  const state = repo && (read || view.state === "stale")
    ? onboardState(repo, !usable ? [] : view.state === "missing" ? null : view.projects, launch)
    : null;
  const at = currentStep(repo, state);
  const project = state && state !== "missing-churn" ? projectOf(repo, view.projects) : null;
  const order = adaptOrder(project);
  const folder = repo ? repo.top ?? repo.path : "";
  const space = spaces().find((s) => !s.machine && s.folder === folder);
  const opened = launch?.repo === folder ? `Terminal opened ${clock(launch.at)}` : "";
  const done = () => pill("Done", t.done);
  const waiting = () => pill("Waiting", t.muted, "clock");
  const startButton = (label) => raisedButton(t, "studio-onboard-start", label,
    (cx) => startTerminal(view, current, "onboard", cx), { icon: path("terminal") });

  const statuses = [
    repo && done(),
    at > 2 ? pill("Ready to start", t.done) : at === 2 && (state ? pill("Not ready", t.ansi1) : repo && waiting()),
    opened && at >= 3 ? pill(opened, t.done) : at > 3 ? done() : null,
    at > 4 ? done() : at < 4 ? waiting()
      : state === "needs-you" ? pill("Needs you", t.blocked, "alert")
        : order?.tasks.some((task) => task.state === "running") ? pill("Working", t.working, "loader") : waiting(),
    at > 5 ? done() : at === 5 ? pill("Ready for you", t.blocked, "alert") : waiting(),
  ];

  const viewTerminal = space && raisedButton(t, "studio-onboard-view", "View terminal", () => {
    showTerminals();
    run("space.select", { id: space.id });
  }, { icon: path("terminal") });
  const running = at === 3
    ? [
      para(t, STATES[state]),
      commandBox(t, current.command ?? (state === "missing-churn" ? FIRST_COMMAND : COMMANDS.onboard)),
      h_flex().flex_none().gap(8)
        .when(read && Boolean(STARTS[state]) && !current.busy, (el) => el.child(startButton(STARTS[state])))
        .when(Boolean(viewTerminal), (el) => el.child(viewTerminal)),
    ]
    : [
      h_flex().flex_none().gap(12).items_center()
        .child(div().flex_1().min_w(0).whitespace_normal().text_size(13).text_color(t.muted).child(at < 3
          ? "churn onboard runs in a terminal beside this panel."
          : space ? "Its terminal is beside this panel." : "The project is registered."))
        .when(Boolean(viewTerminal), (el) => el.child(viewTerminal)),
    ];

  const ready = state === "patch-ready";
  const steps = [
    step(t, 1, "Pick a folder", at, statuses[0], [
      h_flex().flex_none().gap(12).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_family(MONO).font_semibold()
          .child(repo ? tilde(folder, view.home) : ""))
        .child(press("studio-onboard-choose", repo ? "Change the folder" : "Choose a folder",
          (_e, cx) => chooseRepository(view, "onboard", cx))
          .h(24).px(8).rounded(6).hover((s) => s.bg(t.hover))
          .child(text(repo ? "Change" : "Choose a folder", 12.5, t.muted).font_semibold())),
    ]),
    step(t, 2, "Check the repository", at, statuses[1], [
      usable && repo.remote !== undefined && checkCard(t, repo),
      at === 2 && state && para(t, STATES[state], t.blocked),
      at === 2 && repo && !state && para(t, "Waiting for current factory data…"),
      usable && para(t, "churn onboard checks the rest in the terminal, before it writes anything."),
    ]),
    step(t, 3, "Start churn onboard", at, statuses[2], at < 3 ? running.slice(0, 1) : running),
    step(t, 4, "Adaptation work", at, statuses[3], [
      para(t, state === "needs-you" ? STATES[state]
        : at > 4 ? "The factory has adapted itself to this repository."
          : "The factory is adapting itself to this repository. You can follow the work here."),
      order && adaptRow(view, t, project, order),
    ]),
    step(t, 5, "Approve the patch", at, statuses[4], [
      para(t, "When the patch is ready, you approve it in a terminal. Nothing lands before that."),
      ready && commandBox(t, current.command ?? COMMANDS.approve),
      h_flex().flex_none().gap(8)
        .child(C.button(t, "studio-onboard-approve", "Approve in a terminal",
          (cx) => startTerminal(view, current, "approve", cx),
          { kind: "primary", place: "panel", icon: path("check"), off: !ready || !read || Boolean(current.busy) })
          .h(32).px(12).rounded(8).text_size(13).font_semibold())
        .when(state === "ready", (el) => el.child(raisedButton(t, "studio-onboard-open", "Open project",
          (cx) => openProject(view, project.repo, cx)).h(32))),
    ]),
  ];

  const name = folder.split("/").filter(Boolean).at(-1);
  return v_flex().flex_none().w_full()
    .child(h_flex().flex_none().h(34).gap(8).items_center()
      .child(C.icon(t, "studio-onboard-back", path("arrow-left"), "Back to the factory", (cx) => {
        view.onboard = null;
        cx.notify();
      }))
      .child(text(name ? `Onboard ${name}` : "Onboard a repository", 18).font_bold())
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_family(MONO).text_color(t.muted)
        .child(folder ? tilde(folder, view.home) : ""))
      .child(C.icon(t, "onboard-both", path("panel-right"), "Terminals and factory", () => {
        run("layout.show", { id: "sheet" });
        run("layout.hide", { id: "rail" });
      })))
    .child(div().flex_none().mt(12).whitespace_normal().text_size(13).text_color(t.muted)
      .child("Five steps. The folder and the approval are yours. The factory does the rest."))
    .when(Boolean(current.message), (el) => el.child(para(t, current.message, t.blocked).mt(12)))
    .when(Boolean(current.busy), (el) => el.child(para(t, current.busy).mt(12)))
    .child(v_flex().flex_none().mt(24).children(steps));
}
