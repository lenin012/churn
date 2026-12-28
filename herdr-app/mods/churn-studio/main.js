import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, exec, panes, props, run, setShared, settings, shared, spaces, terminals, theme, watchFolder, window } from "herdr";
import { readProjects } from "./actions.js";
import { actionPanel, overview } from "./attention-view.js";
import { attentionOf, badgeOf } from "./attention.js";
import { closeWork, guideRows, loadDrafts, openWork, syncDraft, toggleGuide, workPanel } from "./intake-view.js";
import { bar, button, menu, NEW_WORK, OPEN, showTerminals, SUMMARY, SUMMARY_AGE, welcome } from "./native.js";
import { chooseRepository, onboardPanel } from "./onboard-view.js";
import { callChurn, joinProjects, readState, suggestProject } from "./project.js";
import { heading } from "./work-view.js";
import { header as factoryHeader, overviewBody } from "./factory-view.js";
import { rail, sidebar } from "./side-view.js";
import { currentStation, groupOf } from "./work.js";

const PRINT_STATE = 'printf %s "${CHURN_STATE_DIR:-$HOME/.local/state/churn}"';
const VIEW = "churn.studio.view";
const ALL = "all";
const READS = {
  factories: ["factories", "--json"],
  roster: ["roster", "--json"],
  requests: ["curate", "list", "--json"],
};
const LIST = { factories: "factories", roster: "repos", requests: "requests" };

// `project`: a repo path, "all", or null while the owner has chosen nothing.
const viewState = () => ({ project: null, closed: {}, filter: null, groups: {}, open: {}, more: {}, sort: "oldest", ...shared(VIEW) });
const changeView = (change) => setShared(VIEW, { ...viewState(), ...change });

function age(since) {
  const minutes = Math.floor((Date.now() - since) / 60_000);
  if (minutes < 1) return "less than a minute ago";
  return minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
}

// Writes only a new count or a newer time, as each write redraws every mod.
function writeSummary(projects, at) {
  const items = attentionOf(projects, Date.now());
  const needs = badgeOf(items);
  const last = shared(SUMMARY);
  if (last?.needs === needs && last.work && at - last.at < SUMMARY_AGE / 2) return;
  const station = (record) => {
    const name = currentStation(record) ?? "gate";
    return name[0].toUpperCase() + name.slice(1);
  };
  const running = (order) => {
    const attempt = order.tasks.flatMap((task) => task.attempts).find((a) => a.result === "running");
    return attempt ? `${Math.max(1, Math.floor((Date.now() - Date.parse(attempt.startedAt)) / 60_000))}m` : "";
  };
  const work = [
    ...items.filter((i) => i.kind === "order").map((i) => ({ name: `${i.record.slug} · ${station(i.record)}`, needs: true, note: "Needs you" })),
    ...projects.flatMap((p) => p.orders.filter((o) => groupOf(o, p.orders) === "In progress")
      .map((o) => ({ name: `${o.slug} · ${station(o)}`, needs: false, note: running(o) }))),
  ].slice(0, 7);
  const byName = Object.fromEntries(projects.map((p) => [p.name, badgeOf(items, p.repo)]));
  setShared(SUMMARY, { needs, at, work, byName });
}

function projectState(project, items) {
  if (!project.registered) return ["Not registered", "muted"];
  const needs = badgeOf(items, project.repo);
  if (needs) return [`Needs you · ${needs}`, "blocked"];
  const active = project.running + project.requests.filter((r) => r.state === "running").length;
  return active ? [`${active} active`, "working"] : ["Quiet", "muted"];
}

export default class ChurnStudio extends View {
  init(_props, cx) {
    this.width = undefined;
    this.focus = cx.focus_handle();
    this.data = {};
    this.output = {};
    this.errors = {};
    this.projects = null;
    this.state = "loading";
    this.stale = false;
    this.watching = false;
    this.loading = false;
    this.readAt = 0;
    this.factoriesReadAt = 0;
    this.dataAt = 0;
    this.minute = 0;
    this.panelWidth = undefined;
    this.logs = new Map();
    this.summaries = new Set();
    // Of an opened order: the log tails read, the check picked, and which parts are unfolded.
    this.tails = new Map();
    this.checks = new Map();
    this.unfolded = new Set();
    this.sortOpen = false;
    this.action = null;
    this.flash = "";
    this.switcher = false;
    this.onboard = null;
    this.work = null;
    this.guide = null;
    this.drafts = {};
    this.saves = 0;
    if (checking()) return;
    // `mod.open churn-studio` gives no role: it is the menu.
    if (!props()?.role || props().role === "menu") this.focus.focus();
    if (props()?.role === "bar") this.watchSummary(cx);
    if (props()?.role !== "factory") return;

    this.sent = shared("churn.sent");
    loadDrafts(this);
    this.refresh(cx, true);
    this.watch(cx);
    cx.timer.every(500, (cx) => {
      syncDraft(this, cx);
      // The bar's New Work: this waits for the first read, to know the projects.
      const asked = shared(NEW_WORK);
      if (!asked || !this.projects) return;
      setShared(NEW_WORK, null);
      if (Date.now() - asked < 30_000) openWork(this, viewState().project, cx);
    });
    cx.timer.every(1000, (cx) => {
      const age = Date.now() - this.readAt;
      const visible = window()?.visible !== false;
      // Ages and the minutes of a running attempt change with no new data.
      const minute = Math.floor(Date.now() / 60_000);
      if (visible && minute !== this.minute) {
        this.minute = minute;
        cx.notify();
      }
      // A killed foreman run, merge or curator run changes no file, so only a re-read ends its count.
      const counting = this.counting();
      const running = this.projects?.some((p) => p.running > 0);
      const minGap = this.stale ? 2_500 : counting ? 5_000 : 12_000;
      // Under `SUMMARY_AGE`, so that the bar does not read while this copy does.
      const due = counting || this.stale || !this.watching ||
        (running && age >= (visible ? 30_000 : 60_000)) || age >= SUMMARY_AGE - 10_000;
      if (due && age >= minGap) this.refresh(cx, false);
    });
  }

  // A hidden factory panel may not be mounted: then the bar counts for itself.
  watchSummary(cx) {
    const read = (cx) => {
      const now = Date.now();
      if (this.loading || window()?.visible === false || now - this.readAt < SUMMARY_AGE) return;
      if (now - (shared(SUMMARY)?.at ?? 0) <= SUMMARY_AGE) return;
      this.loading = true;
      this.readAt = now;
      cx.spawn(async (cx) => {
        try {
          writeSummary(await readProjects(exec), Date.now());
        } catch {
          // The factory view says why a read fails.
        }
        this.loading = false;
        cx.notify();
      });
    };
    cx.timer.every(5000, read);
    read(cx);
  }

  watch(cx) {
    cx.spawn(async () => {
      try {
        const dir = (await exec("sh", ["-c", PRINT_STATE])).stdout;
        for (;;) {
          const pending = watchFolder(dir);
          this.watching = true;
          const changed = await pending;
          if (changed.some((p) => !p.endsWith("-shm"))) this.stale = true;
        }
      } catch {
        this.watching = false;
      }
    });
  }

  counting() {
    return Boolean(this.projects?.some((p) =>
      p.orders.some((o) => o.foreman || o.merge) || p.requests.some((r) => r.state === "running")));
  }

  refresh(cx, includeFactories) {
    if (this.loading) return;
    this.loading = true;
    this.stale = false;
    this.readAt = Date.now();
    const names = includeFactories || !this.data.factories || Date.now() - this.factoriesReadAt >= SUMMARY_AGE - 10_000
      ? Object.keys(READS)
      : ["roster", "requests"];
    if (names.includes("factories")) this.factoriesReadAt = Date.now();

    cx.spawn(async (cx) => {
      // Shows the spinner.
      cx.notify();
      let changed = false;
      await Promise.all(names.map(async (name) => {
        try {
          const { stdout } = await callChurn(exec, READS[name], { timeout: 9000 });
          if (stdout !== this.output[name]) {
            this.data[name] = JSON.parse(stdout)[LIST[name]] ?? [];
            this.output[name] = stdout;
            changed = true;
          }
          if (this.errors[name]) changed = true;
          delete this.errors[name];
        } catch (e) {
          if (this.errors[name]?.message !== e.message) changed = true;
          this.errors[name] = e;
        }
      }));
      this.loading = false;
      const current = !Object.keys(this.errors).length;
      if (current) this.dataAt = Date.now();
      if (changed) {
        const { factories, roster, requests } = this.data;
        this.projects = factories && roster ? joinProjects(factories, roster, requests) : null;
        this.state = readState(this.projects, Object.values(this.errors)[0]);
      }
      cx.notify();
      if (current && this.projects) writeSummary(this.projects, this.dataAt);
    });
  }

  zoom() {
    return settings().zoom || 1;
  }

  render(cx) {
    const role = props()?.role;
    if (role === "bar") return bar(this);
    if (role === "factory") return this.factory(cx);
    if (role === "side") return sidebar();
    if (role === "rail") return rail();
    return menu(this);
  }

  change(change, cx) {
    changeView(change);
    cx.notify();
  }

  factory(cx) {
    const sent = shared("churn.sent");
    if (sent !== this.sent) {
      this.sent = sent;
      this.stale = true;
    }
    const t = theme();
    const view = viewState();
    // Studio works without a factory, which is all the card says.
    const card = this.onboard || this.state === "loading" || this.projects?.some((p) => p.registered)
      ? null
      : welcome({
        onboard: (_e, cx) => chooseRepository(this, "onboard", cx),
        existing: (_e, cx) => chooseRepository(this, "open", cx),
      }, t);
    const root = v_flex()
      .id("churn-studio-factory")
      .size_full()
      .min_h(0)
      .px(20)
      .pt(17)
      .pb(12)
      .bg(t.canvas)
      .text_color(t.foreground)
      .text_size(12)
      .track_focus(this.focus)
      .on_key_down((e, cx) => {
        if (e.key !== "escape" || !this.closeInnermost()) return;
        cx.notify();
        cx.stop_propagation();
      })
      .overflow_y_scrollbar()
      .on_size_change((size, cx) => {
        const width = size.width / this.zoom();
        if (width === this.panelWidth) return;
        this.panelWidth = width;
        cx.notify();
      });

    // With no project there is no work to show: the welcome and the notice take the panel.
    if (!this.projects?.length) {
      return root.child(v_flex().flex_none().min_h("100%").justify_center().items_center()
        .child(v_flex().w_full().max_w(520).gap(12)
          .when(Boolean(card), (el) => el.child(card))
          .when(Boolean(this.onboard), (el) => el.child(onboardPanel(this, t)))
          .when(Boolean(this.work), (el) => el.child(workPanel(this, t)))
          .child(h_flex().flex_none().gap(8).items_center()
            .child(div().flex_1().min_w(0).child(this.statusLine(t)))
            .child(this.refreshButton(t)))
          .child(this.workspaceList(t, view))));
    }

    const scope = view.project === null || view.project === ALL
      ? this.projects
      : this.projects.filter((project) => project.repo === view.project);
    const items = attentionOf(this.projects, Date.now());
    const needsYou = Boolean(shared(OPEN));
    const gone = view.project !== null && view.project !== ALL && !scope.length;
    const project = this.projects.find((p) => p.repo === view.project);
    // "Needs you" is a page of its own, over every project, with its own header.
    const page = needsYou && !this.work && !this.onboard && !this.action;
    const body = root
      .gap(12)
      .when(!page, (el) => el.child(factoryHeader(this, t, project, project?.label ?? "All projects")))
      .when(Boolean(this.flash) || this.state === "stale" || this.state === "unavailable", (el) => el.child(this.statusLine(t)))
      .when(Boolean(card), (el) => el.child(card));
    if (this.work) return body.child(workPanel(this, t));
    if (this.onboard) return body.child(onboardPanel(this, t));
    if (this.action) return body.child(actionPanel(this, t));
    if (needsYou) return body.child(overview(this, t, items, view));
    const picked = shared("churn.studio.picker");
    if (picked && Date.now() - picked < 30_000) this.switcher = true;
    const live = new Set(terminals().map((terminal) => terminal.address));
    return body
      .when(this.switcher, (el) => el.child(this.projectList(t, view, items)))
      .when(gone, (el) => el.child(div().flex_none().px(8).whitespace_normal().text_color(t.blocked)
        .child(`The selected project is no longer listed: ${view.project}`)))
      .children(overviewBody(this, scope, view, items, live, cx));
  }

  // Collapsed until asked for. It is for the selected project, so another selection closes it.
  commandList(t, view) {
    const repo = this.projects.find((p) => p.repo === view.project)?.repo ?? null;
    if (this.guide && this.guide.repo !== repo) this.guide = null;
    return v_flex()
      .flex_none()
      .gap(4)
      .child(heading(this, t, "studio-guide", "Commands", 6, Boolean(this.guide), (_e, cx) => toggleGuide(this, repo, cx)))
      .when(Boolean(this.guide), (el) => el.children(guideRows(this, t)));
  }

  // One line: the project switcher, New Work, what needs the owner, and Refresh.
  header(t, view, items, needsYou) {
    const project = this.projects.find((p) => p.repo === view.project);
    const count = badgeOf(items);
    const title = project?.label ?? "All projects";
    const needs = project ? badgeOf(items, project.repo) : 0;
    return h_flex()
      .flex_none()
      .gap(4)
      .items_center()
      .child(this.row(t, "studio-switcher", `Project: ${title}, ${needs ? `${needs} need you, ` : ""}${this.switcher ? "hide" : "show"} the list`, false, (_e, cx) => {
        this.switcher = !this.switcher;
        closeWork(this);
        this.onboard = null;
        this.action = null;
        setShared(OPEN, false);
        cx.notify();
      })
        .flex_1()
        .min_w(0)
        .tooltip(project?.repo ?? "Every factory project")
        .child(div().min_w(0).truncate().font_semibold().text_size(13).child(`${this.switcher ? "▾" : "▸"} ${title}`))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).text_size(11).child(project?.repo ?? ""))
        .when(needs > 0, (el) => el.child(div().flex_none().text_color(t.blocked).child(`${needs} !`))))
      .child(button(t, "studio-new-work", "New Work", (_e, cx) => openWork(this, view.project, cx), { primary: true })
        .child("New Work"))
      .child(this.row(t, "studio-needs-you", `Needs you, ${count}`, needsYou, (_e, cx) => {
        closeWork(this);
        this.onboard = null;
        this.action = null;
        this.switcher = false;
        setShared(OPEN, !needsYou);
        cx.notify();
      })
        .flex_none()
        .child(div().text_color(count ? t.blocked : t.muted).child(`Needs you ${count}`)))
      .child(this.refreshButton(t));
  }

  // Closes what was opened last. False: there was nothing to close.
  closeInnermost() {
    if (this.work?.confirm) this.work.confirm = "";
    else if (this.work) closeWork(this);
    else if (this.onboard) this.onboard = null;
    else if (this.action) this.action = null;
    else if (this.switcher) this.switcher = false;
    else if (shared(OPEN)) setShared(OPEN, false);
    else if (this.guide) this.guide = null;
    else return false;
    return true;
  }

  refreshButton(t) {
    const read = this.dataAt ? `Last read ${age(this.dataAt)}` : "Not read yet";
    // The status line may clip a long error, so the tooltip holds it whole.
    const problem = this.state === "stale" || this.state === "unavailable" ? ` ${this.notice()}` : "";
    const tip = `Refresh factory data. ${read}.${problem}`;
    return button(t, "studio-refresh", tip, (_e, cx) => this.refresh(cx, true), { tip }).child("↻");
  }

  // Always the same height, so that a read moves nothing. The spinner is Studio's only motion.
  statusLine(t) {
    const problem = this.state === "stale" || this.state === "unavailable";
    return h_flex()
      .flex_none()
      .h(32)
      .px(8)
      .gap(8)
      .items_center()
      .overflow_hidden()
      .child(div().w(12).h(12).flex_none()
        .when(this.loading, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.muted).spin(900))))
      .child(div().flex_1().min_w(0).whitespace_normal().text_size(11)
        .text_color(problem ? t.blocked : t.muted)
        .child((this.state === "ready" ? this.flash : this.notice()) ?? ""));
  }

  notice() {
    const message = Object.values(this.errors)[0]?.message;
    return {
      loading: "Reading the factory…",
      missing: "Churn is not installed on this computer. Terminals and workspaces work without it.",
      unavailable: `Cannot read the factory: ${message}`,
      stale: `Showing data read ${this.dataAt ? age(this.dataAt) : "earlier"}, so factory actions wait. The last read failed: ${message}`,
      empty: "No repository has a factory yet.",
      ready: "",
    }[this.state];
  }

  row(t, id, label, on, action) {
    return button(t, id, label, action, { on }).justify_start();
  }

  section(t, view, id, title, rows) {
    const closed = Boolean(view.closed[id]);
    return v_flex()
      .flex_none()
      .gap(4)
      .child(heading(this, t, `studio-section-${id}`, title, rows.length, !closed, (_e, cx) => {
        changeView({ closed: { ...view.closed, [id]: !closed } });
        cx.notify();
      }))
      .when(!closed, (el) => el.children(rows));
  }

  projectList(t, view, items) {
    const space = spaces().find((s) => s.active);
    const tabs = new Set(space?.tabs.map((tab) => tab.id));
    const cwd = panes().find((pane) => pane.terminal && tabs.has(pane.tab))?.cwd;
    const suggested = view.project === null ? suggestProject(space, this.projects, cwd) : null;
    const select = (project) => (_e, cx) => {
      this.switcher = false;
      setShared("churn.studio.picker", null);
      changeView({ project });
      cx.notify();
    };
    const lines = (title, path, note, tone) =>
      v_flex().flex_1().min_w(0)
        .child(h_flex().gap(8)
          .child(div().flex_1().min_w(0).truncate().font_semibold().child(title))
          .child(div().flex_none().text_color(t[tone]).child(note)))
        .when(Boolean(path), (el) => el.child(div().truncate().text_color(t.muted).child(path)));

    const rows = [
      this.row(t, "studio-project-all", "All projects", view.project === ALL, select(ALL))
        .child(lines("All projects", "", "", "muted")),
      ...this.projects.map((project) => {
        const [state, tone] = projectState(project, items);
        const note = project === suggested ? `Suggested · ${state}` : state;
        return this.row(t, `studio-project-${project.repo}`, `${project.label}, ${note}`, view.project === project.repo, select(project.repo))
          .tooltip(project.repo)
          .child(lines(project.label, project.repo, note, tone));
      }),
      ...[["onboard", "Onboard repository"], ["open", "Open existing project"]].map(([purpose, label]) =>
        this.row(t, `studio-project-${purpose}`, label, false, (_e, cx) => chooseRepository(this, purpose, cx))
          .child(div().text_color(t.accent).child(label))),
    ];
    return v_flex().flex_none().gap(4).children(rows);
  }

  workspaceList(t, view) {
    const rows = spaces().map((space) => {
      const machine = space.machine ?? "This computer";
      const current = space.active ? " · Current" : "";
      return this.row(t, `studio-workspace-${space.id}`, `Workspace ${space.name} on ${machine}`, space.active, () => {
        showTerminals();
        run("space.select", { id: space.id });
      }).child(v_flex().flex_1().min_w(0)
        .child(div().truncate().child(space.name))
        .child(div().truncate().text_color(t.muted).child(`${machine}${current}`)));
    });
    return this.section(t, view, "workspaces", "Workspaces", rows);
  }
}
