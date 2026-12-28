// The onboarding panel. `view` is the ChurnStudio copy that draws it.
import { div } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { exec, pickFolder, run, setShared, shared, spaces } from "herdr";
import { showTerminals } from "./native.js";
import { choose, COMMANDS, FIRST_COMMAND, onboardState, PREREQUISITES, projectOf, start } from "./onboard.js";

const LAUNCH = "churn.studio.onboard";

const STATES = {
  "missing-churn": "The installed churn command is not there yet. Open a terminal here, set CHURN_HOME to your copy of Churn, and run the command below.",
  "not-git": "This folder is not a Git repository. Run `git init` and make a commit, then choose it again.",
  "no-commit": "This repository has no commit. Make one, then choose it again.",
  "has-factory": "This repository has a .factory/ of its own. Move it into a project home with `churn home migrate`.",
  new: "Onboarding asks you to confirm in the terminal before it writes anything.",
  launched: "Onboarding was started, and the repository is not registered yet. Read the terminal, then run it again.",
  adapting: "Registered. The first work order is adapting the factory to your repository.",
  "needs-you": "The first work order is blocked. See Needs you.",
  "patch-ready": "A patch of the project home waits for your approval. The terminal shows the diff and asks.",
  ready: "This repository is ready.",
  registered: "Registered. A second run does only the missing steps.",
};
const STARTS = {
  "missing-churn": ["onboard", "Open terminal here"],
  new: ["onboard", "Open terminal to onboard"],
  launched: ["onboard", "Open terminal again"],
  registered: ["onboard", "Continue onboarding"],
  "patch-ready": ["approve", "Open terminal to approve"],
};

const line = (t, text, tone = "foreground") => div().flex_none().whitespace_normal().text_color(t[tone]).child(text);

function button(t, id, label, primary, action) {
  return Button.new(id)
    .flex()
    .flex_none()
    .items_center()
    .px(9)
    .py(5)
    .rounded(7)
    .text_color(primary ? t.solid_foreground : t.foreground)
    .when(primary, (el) => el.bg(t.solid).hover((s) => s.opacity(0.9)).focus((s) => s.opacity(0.75)))
    .when(!primary, (el) => el.hover((s) => s.bg(t.hover)).focus((s) => s.bg(t.hover)))
    .accessibility_label(label)
    .on_click(action)
    .child(label);
}

export function openProject(view, repo, cx) {
  view.onboard = null;
  view.action = null;
  view.switcher = false;
  view.change({ project: repo }, cx);
}

// `purpose`: "onboard", or "open" for a project that Churn already knows.
export function chooseRepository(view, purpose, cx) {
  if (view.onboard?.busy) return;
  const current = { repo: null, message: "", busy: "Choosing a folder…", command: null };
  view.onboard = current;
  view.action = null;
  view.switcher = false;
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
  const current = { repo: { path: repo, top: repo, branch: "", commit: true, factory: false }, message: "", busy: "", command: null };
  view.onboard = current;
  view.action = null;
  startTerminal(view, current, "approve", cx);
}

export function onboardPanel(view, t) {
  const current = view.onboard;
  const { repo } = current;
  // Older data is only looked at: nothing starts from it.
  const read = view.state === "ready" || view.state === "empty" || view.state === "missing";
  const usable = Boolean(repo?.top && repo.commit);
  // A folder that cannot take a factory is told so, also without Churn.
  const state = repo && read
    ? onboardState(repo, !usable ? [] : view.state === "missing" ? null : view.projects, shared(LAUNCH))
    : null;
  const starts = state && usable ? STARTS[state] : null;
  const project = state && state !== "missing-churn" ? projectOf(repo, view.projects) : null;
  return v_flex().flex_none().w_full().gap(8).px(8)
    .child(line(t, "Onboard a repository").font_semibold())
    .when(Boolean(repo), (el) => el
      .child(line(t, repo.top ?? repo.path, "muted"))
      .when(Boolean(repo.branch), (body) => body.child(line(t, `Branch: ${repo.branch}`, "muted")))
      .child(line(t, "Its factory goes into a project home, a separate repository. Your code repository is not written to."))
      .when(!project, (body) => body
        .child(line(t, "Before you start").font_semibold())
        .children(PREREQUISITES.map((item) => line(t, `• ${item}`, "muted"))))
      .child(line(t, state ? STATES[state] : "Waiting for current factory data…")))
    // What to type in the terminal that opened, or without it, to see first.
    .when(Boolean(starts || current.command), (el) => el
      .child(line(t, "Run this in the terminal:", "muted"))
      .child(div().flex_none().p(8).rounded(6).bg(t.surface).border(1).border_color(t.border).whitespace_normal()
        .child(current.command ?? (state === "missing-churn" ? FIRST_COMMAND : COMMANDS[starts[0]]))))
    .when(Boolean(current.message), (el) => el.child(line(t, current.message, "blocked")))
    .when(Boolean(current.busy), (el) => el.child(line(t, current.busy, "muted")))
    .child(h_flex().flex_wrap().gap(8)
      .when(Boolean(starts) && !current.busy, (el) => el.child(button(t, "studio-onboard-start", starts[1], true,
        (_e, cx) => startTerminal(view, current, starts[0], cx))))
      .when(Boolean(project), (el) => el.child(button(t, "studio-onboard-open", "Open project", !starts,
        (_e, cx) => openProject(view, project.repo, cx))))
      .child(button(t, "studio-onboard-choose", "Choose another folder", false, (_e, cx) =>
        chooseRepository(view, "onboard", cx)))
      .child(button(t, "studio-onboard-back", "Back", false, (_e, cx) => {
        view.onboard = null;
        cx.notify();
      })));
}
