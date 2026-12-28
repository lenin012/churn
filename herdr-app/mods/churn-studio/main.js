import { View, div } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { checking, exec, panes, props, run, setShared, settings, shared, spaces, theme, watchFolder, window } from "herdr";
import { bar, menu, showTerminals, welcome } from "./native.js";
import { callChurn, joinProjects, readState, suggestProject } from "./project.js";
import { accordion, stationRow } from "./work-view.js";
import { groupOf } from "./work.js";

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
const viewState = () => ({ project: null, closed: {}, filter: null, groups: {}, open: {}, more: {}, ...shared(VIEW) });
const changeView = (change) => setShared(VIEW, { ...viewState(), ...change });

function age(since) {
  const minutes = Math.floor((Date.now() - since) / 60_000);
  if (minutes < 1) return "less than a minute ago";
  return minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
}

function projectState(project) {
  if (!project.registered) return ["Not registered", "muted"];
  const needs = project.orders.filter((o) => groupOf(o, project.orders) === "Needs you").length;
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
    if (checking()) return;
    // `mod.open churn-studio` gives no role: it is the menu.
    if (!props()?.role || props().role === "menu") this.focus.focus();
    if (props()?.role !== "factory") return;

    this.sent = shared("churn.sent");
    this.refresh(cx, true);
    this.watch(cx);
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
      const due = counting || this.stale || !this.watching ||
        (running && age >= (visible ? 30_000 : 60_000)) || Date.now() - this.factoriesReadAt >= 60_000;
      if (due && age >= minGap) this.refresh(cx, false);
    });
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
    const names = includeFactories || !this.data.factories || Date.now() - this.factoriesReadAt >= 60_000
      ? Object.keys(READS)
      : ["roster", "requests"];
    if (names.includes("factories")) this.factoriesReadAt = Date.now();

    cx.spawn(async (cx) => {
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
      if (!Object.keys(this.errors).length) this.dataAt = Date.now();
      if (!changed) return;
      const { factories, roster, requests } = this.data;
      this.projects = factories && roster ? joinProjects(factories, roster, requests) : null;
      this.state = readState(this.projects, Object.values(this.errors)[0]);
      cx.notify();
    });
  }

  zoom() {
    return settings().zoom || 1;
  }

  render() {
    const role = props()?.role;
    if (role === "bar") return bar(this);
    if (role === "factory") return this.factory();
    return menu(this);
  }

  change(change, cx) {
    changeView(change);
    cx.notify();
  }

  factory() {
    const sent = shared("churn.sent");
    if (sent !== this.sent) {
      this.sent = sent;
      this.stale = true;
    }
    const t = theme();
    const view = viewState();
    const card = welcome(t);
    const root = v_flex()
      .id("churn-studio-factory")
      .size_full()
      .min_h(0)
      .pl(8)
      .text_size(12)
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
        .child(v_flex().w_full().max_w(520).gap(10)
          .when(Boolean(card), (el) => el.child(card))
          .child(this.notice(t))
          .child(this.workspaceList(t, view))));
    }

    const scope = view.project === null || view.project === ALL
      ? this.projects
      : this.projects.filter((project) => project.repo === view.project);
    return root
      .gap(10)
      .when(Boolean(card), (el) => el.child(card))
      .child(this.notice(t))
      .child(this.projectList(t, view))
      .child(stationRow(this, t, scope, view))
      .child(accordion(this, t, scope, view))
      .child(this.workspaceList(t, view));
  }

  notice(t) {
    const message = Object.values(this.errors)[0]?.message;
    const text = {
      loading: "Reading the factory…",
      missing: "Churn is not installed on this computer. Terminals and workspaces work without it.",
      unavailable: `Cannot read the factory: ${message}`,
      stale: `Showing data read ${this.dataAt ? age(this.dataAt) : "earlier"}, so factory actions wait. The last read failed: ${message}`,
      empty: "No repository has a factory yet. Run `churn onboard <repository>` in a terminal.",
      ready: "",
    }[this.state];
    return h_flex()
      .flex_none()
      .gap(8)
      .items_center()
      .child(div().flex_1().min_w(0).whitespace_normal()
        .text_color(this.state === "stale" || this.state === "unavailable" ? t.blocked : t.muted).child(text))
      .child(this.row(t, "studio-refresh", "Refresh factory data", false, (_e, cx) => this.refresh(cx, true))
        .flex_none()
        .child("Refresh"));
  }

  row(t, id, label, on, action) {
    return Button.new(id)
      .flex()
      .items_center()
      .gap(8)
      .px(8)
      .py(5)
      .rounded(7)
      .text_color(t.foreground)
      .when(on, (el) => el.bg(t.selected))
      .hover((s) => s.bg(on ? t.selected : t.hover))
      .focus((s) => s.bg(t.hover))
      .accessibility_label(on ? `${label}, selected` : label)
      .on_click(action);
  }

  section(t, view, id, title, rows) {
    const closed = Boolean(view.closed[id]);
    return v_flex()
      .flex_none()
      .gap(2)
      .child(this.row(t, `studio-section-${id}`, `${closed ? "Show" : "Hide"} ${title}`, false, (_e, cx) => {
        changeView({ closed: { ...view.closed, [id]: !closed } });
        cx.notify();
      }).child(div().font_semibold().text_color(t.muted).child(`${closed ? "▸" : "▾"} ${title}`)))
      .when(!closed, (el) => el.children(rows));
  }

  projectList(t, view) {
    const space = spaces().find((s) => s.active);
    const tabs = new Set(space?.tabs.map((tab) => tab.id));
    const cwd = panes().find((pane) => pane.terminal && tabs.has(pane.tab))?.cwd;
    const suggested = view.project === null ? suggestProject(space, this.projects, cwd) : null;
    const select = (project) => (_e, cx) => {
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
        const [state, tone] = projectState(project);
        const note = project === suggested ? `Suggested · ${state}` : state;
        return this.row(t, `studio-project-${project.repo}`, `${project.label}, ${note}`, view.project === project.repo, select(project.repo))
          .tooltip(project.repo)
          .child(lines(project.label, project.repo, note, tone));
      }),
    ];
    const gone = view.project !== null && view.project !== ALL && !this.projects.some((p) => p.repo === view.project);
    if (gone) {
      rows.unshift(div().px(8).whitespace_normal().text_color(t.blocked)
        .child(`The selected project is no longer listed: ${view.project}`));
    }
    return this.section(t, view, "projects", "Factory projects", rows);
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
