import { View, div, svg } from "gpui-kit";
import { h_flex, InputState, v_flex } from "gpui-base";
import { checking, exec, panes, props, run, setShared, settings, shared, spaces, terminals, theme, watchFolder, window } from "herdr";
import { readProjects, sendAction } from "./actions.js";
import { actionDialog, initAction, openItem, outcomeMessage, overview } from "./attention-view.js";
import { attentionOf, badgeOf, sentMessage } from "./attention.js";
import { ASK, DRAFTS, openDialog, RESULT } from "./host.js";
import { restoreDrafts, submit } from "./intake.js";
import { closeWork, initWork, workDialog } from "./intake-view.js";
import { closeMenu, initMenu, menu } from "./menu-view.js";
import {
  bar, button, COSTS, firstRun, fitEmpty, newTerminal, NEW_WORK, noTerminals, OPEN, openInstallGuide, showAsked, SUMMARY,
  SUMMARY_AGE, welcome,
} from "./native.js";
import { isOnboarding } from "./onboard.js";
import { approveRepository, chooseRepository, onboardPanel, openOnboarding } from "./onboard-view.js";
import { callChurn, followed, isOld, joinProjects, outsideOf, readState, suggestProject } from "./project.js";
import { closeSwitcher, initSwitcher, switcher } from "./switcher-view.js";
import { costsPage, loadCosts, loadTiming } from "./costs-view.js";
import { CONTENT, header as factoryHeader, NARROW, overviewBody } from "./factory-view.js";
import { paneHead } from "./pane-view.js";
import { initSideMenu, place, sideMenu } from "./side-menus.js";
import { sidebarOrders } from "./side-model.js";
import { initSide, rail, sidebar } from "./side-view.js";
import { initTabList, initTabs, tabList, tabStrip } from "./tabs-view.js";
import { ago, emptyState, icon, path, raisedButton, text, tint } from "./ui.js";

const PRINT_STATE = 'printf %s "${CHURN_STATE_DIR:-$HOME/.local/state/churn}"';
const VIEW = "churn.studio.view";
const ALL = "all";
const READS = {
  factories: ["factories", "--json"],
  roster: ["roster", "--json"],
  requests: ["curate", "list", "--json"],
};
const LIST = { factories: "factories", roster: "repos", requests: "requests" };
// `{at, what: "action", id, action}`: opens an action's dialog. For screenshots: a shell cannot click.
const SHOW = "churn.studio.show";

// `project`: a repo path, "all", or null while the owner has chosen nothing.
const viewState = () => ({ project: null, closed: {}, filter: null, groups: {}, open: {}, more: {}, sort: "oldest", listSort: "newest", ...shared(VIEW) });
const changeView = (change) => setShared(VIEW, { ...viewState(), ...change });

function age(since) {
  const minutes = Math.floor((Date.now() - since) / 60_000);
  if (minutes < 1) return "less than a minute ago";
  return minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
}

// Without Churn the last summary is of nothing, and the bar offers no factory work.
function writeMissing() {
  const last = shared(SUMMARY);
  if (last?.missing && Date.now() - last.at < SUMMARY_AGE / 2) return;
  setShared(SUMMARY, { missing: true, at: Date.now() });
}

// Writes only a new count or a newer time, as each write redraws every mod.
function writeSummary(projects, at) {
  const items = attentionOf(projects, Date.now());
  const needs = badgeOf(items);
  // For the project switcher, which is a copy of its own.
  const list = projects.map((p) => ({
    repo: p.repo,
    name: p.name,
    label: p.label,
    registered: p.registered,
    needs: badgeOf(items, p.repo),
    onboarding: isOnboarding(p),
  }));
  // For the sidebar, which is a copy of its own.
  const orders = sidebarOrders(projects, items);
  const last = shared(SUMMARY);
  if (last?.needs === needs && at - last.at < SUMMARY_AGE / 2 &&
    JSON.stringify([last.orders, last.projects]) === JSON.stringify([orders, list])) return;
  setShared(SUMMARY, { needs, at, orders, projects: list });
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
    this.openList = null;
    this.listAt = null;
    this.listFocus = cx.focus_handle();
    // Whether the newly selected workspace is being looked at.
    this.following = false;
    // The text filter of the work list: the factory view's own.
    this.query = null;
    this.action = null;
    // The cost reports read, by period and project, and whether the Costs page lists every order.
    this.reports = new Map();
    // Why each opened order cost what it did.
    this.timings = new Map();
    this.allCostOrders = false;
    this.flash = null;
    this.onboard = null;
    const role = props()?.role;
    // The strip needs its handles before the first draw, also under `herdr-app check`.
    if (role === "tabs") initTabs(this, cx);
    if (checking()) return;
    // `mod.open churn-studio` gives no role: it is the menu.
    if (!role || role === "menu") initMenu(this, cx);
    if (role === "switcher") initSwitcher(this, cx);
    if (role === "new-work") initWork(this, cx);
    if (role === "action") initAction(this, cx);
    if (role === "side") initSide(this, cx);
    if (role === "side-menu") initSideMenu(this, cx);
    if (role === "tab-list") initTabList(this, cx);
    if (role === "bar") {
      this.watchSummary(cx);
      cx.timer.every(200, () => {
        showAsked(this);
        fitEmpty();
      });
    }
    if (role !== "factory") return;

    this.query = InputState.new({ placeholder: "Filter orders" });
    this.query.on("change", (_e, cx) => cx.notify());
    this.sent = shared("churn.sent");
    // Paths under it are shown with "~".
    cx.spawn(async () => {
      this.home = (await exec("sh", ["-c", 'printf %s "$HOME"'])).stdout;
    });
    // A send that a restart cut off is not known to have failed or arrived.
    setShared(DRAFTS, restoreDrafts(shared(DRAFTS)));
    this.refresh(cx, true);
    this.watch(cx);
    cx.timer.every(200, (cx) => this.serve(cx));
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

  // The layout's factory view does what the bar and the overlays ask.
  serve(cx) {
    this.follow(cx);
    this.readCosts(cx);
    // The bar's New Work: this waits for the first read, to know the projects.
    const opened = shared(NEW_WORK);
    if (opened && this.projects) {
      setShared(NEW_WORK, null);
      if (Date.now() - opened < 30_000) openDialog("new-work", { project: viewState().project });
    }
    const shown = shared(SHOW);
    if (shown?.what === "action" && this.projects) {
      setShared(SHOW, null);
      const item = attentionOf(this.projects, Date.now())
        .find((i) => i.id === shown.id && (!shown.action || i.action === shown.action));
      if (item && Date.now() - shown.at < 30_000) openItem(this, item, cx);
    }
    const asked = shared(ASK);
    if (!asked) return;
    setShared(ASK, null);
    if (Date.now() - asked.at > 30_000) return;
    if (asked.type === "submit") this.submit(asked, cx);
    else if (asked.type === "send") this.send(asked, cx);
    else if (asked.type === "stale") this.stale = true;
    else {
      // The owner chose something else than the onboarding that shows.
      this.onboard = null;
      if (asked.type === "repository") chooseRepository(this, asked.purpose, cx);
      if (asked.type === "approve") approveRepository(this, asked.repo, cx);
      // A project that is being onboarded opens on its steps.
      if (asked.type === "project" && isOnboarding(this.projects?.find((p) => p.repo === asked.repo))) {
        openOnboarding(this, asked.repo, cx);
      }
      cx.notify();
    }
  }

  // The report behind the Costs page, or behind the overview's figure, and the timing of the order that is open.
  readCosts(cx) {
    const open = shared(COSTS)?.open;
    if (open) loadTiming(this, cx, open);
    const project = this.costsProject(viewState());
    if (project && window()?.visible !== false) loadCosts(this, cx, project.repo, shared(COSTS)?.days ?? 1);
  }

  costsProject(view) {
    return this.projects?.find((p) => p.repo === view.project && p.registered);
  }

  // The panel goes to the project of each workspace as it is selected. What the switcher picks stays until then.
  follow(cx) {
    const space = spaces().find((s) => s.active);
    if (!space || !this.projects || this.following || viewState().space === space.id) return;
    this.following = true;
    cx.spawn(async (cx) => {
      const folder = place(space, panes());
      const project = suggestProject(space, this.projects.filter((p) => p.registered), folder);
      let top = null;
      // Folders of another machine are not read.
      if (!project && !space.machine && folder) {
        const found = await exec("git", ["-C", folder, "rev-parse", "--show-toplevel"], { timeout: 9000 }).catch(() => null);
        if (found?.code === 0) top = found.stdout.trim();
      }
      this.following = false;
      // Another one was selected meanwhile: the next turn takes it.
      if (spaces().find((s) => s.active)?.id !== space.id) return;
      const next = followed(project, space, folder || space.name, top);
      // The onboarding of this very folder stays: its own terminal is a new workspace.
      if (this.onboard && !this.onboard.busy && this.onboard.repo?.top !== next.project) this.onboard = null;
      this.openList = null;
      setShared(OPEN, false);
      this.change({ ...next, space: space.id }, cx);
    });
  }

  answer(token, result, cx, unheard) {
    setShared(RESULT, { token, result });
    // The dialog takes the result at once. If it is closed, the view says what came of it.
    cx.timer.after(2000, (cx) => {
      if (shared(RESULT)?.token !== token) return;
      setShared(RESULT, null);
      if (!unheard) return;
      this.flash = unheard;
      cx.notify();
    });
  }

  submit({ token, target, again }, cx) {
    const store = { get: () => shared(DRAFTS) ?? {}, set: (drafts) => setShared(DRAFTS, drafts) };
    // `submit` saves the draft as "sending", with its key, before its first await.
    const sending = submit({ exec, store }, target, { again });
    cx.spawn(async (cx) => {
      const { state, message } = (await sending).submit;
      this.stale = true;
      if (state === "sent" || state === "unknown") setShared("churn.sent", Date.now());
      const unheard = state === "sent" ? { text: "New Work was handed in." }
        : state === "refused" && { text: message, failed: true };
      this.answer(token, state, cx, unheard);
      cx.notify();
    });
  }

  send({ token, open, text, what }, cx) {
    cx.spawn(async (cx) => {
      let result = await sendAction(exec, open, text);
      this.stale = true;
      if (result.status === "sent" || result.status === "unknown") setShared("churn.sent", Date.now());
      if (result.status === "sent") this.flash = { text: sentMessage(open.action, what) };
      if (result.status === "changed") {
        const item = attentionOf(result.projects, Date.now()).find((i) => i.repo === open.target.repo && i.id === open.id);
        result = { status: "changed", record: result.record, item };
      }
      const failure = result.status !== "sent" && { text: `${what}: ${outcomeMessage(open, result)}`, failed: true };
      this.answer(token, result, cx, failure);
      cx.notify();
    });
  }

  // Cleanup when an overlay goes: by Escape too, which the mod does not hear of.
  async close() {
    if (props()?.role === "new-work") closeWork(this);
    if (props()?.role === "switcher") closeSwitcher();
    if (!props()?.role || props().role === "menu") closeMenu();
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
        } catch (e) {
          // The factory view says why a read fails.
          if (e.kind === "missing") writeMissing();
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
      if (!this.projects && Object.values(this.errors)[0]?.kind === "missing") writeMissing();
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
    if (role === "factory") return this.shielded(this.factory(cx));
    if (role === "tabs") return tabStrip(this, cx);
    if (role === "tab-list") return tabList(this);
    if (role === "pane-head") return paneHead(this);
    if (role === "side") return sidebar(this);
    if (role === "no-terminals") return noTerminals();
    if (role === "rail") return rail();
    if (role === "switcher") return switcher(this);
    if (role === "new-work") return workDialog(this);
    if (role === "action") return actionDialog(this);
    if (role === "side-menu") return sideMenu(this);
    return menu(this);
  }

  changeView(change) {
    changeView(change);
  }

  // While a dropdown is open, a press beside it closes it and does nothing else.
  shielded(content) {
    const close = (_e, cx) => {
      this.openList = null;
      cx.stop_propagation();
      cx.notify();
    };
    return v_flex().size_full().min_h(0).relative().child(content)
      .when(Boolean(this.openList), (el) => el.child(div().id("studio-shield").absolute().top(0).left(0).size_full()
        .on_mouse_down("left", close).on_mouse_down("right", close)));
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
    const root = v_flex()
      .id("churn-studio-factory")
      .size_full()
      .min_h(0)
      .px(this.panelWidth < NARROW ? 16 : Math.max(20, ((this.panelWidth ?? 0) - CONTENT) / 2))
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

    const page = (child) => root.child(v_flex().flex_none().min_h("100%").justify_center().items_center().child(child));
    if (this.onboard) {
      return root.gap(12)
        .when(this.state === "stale", (el) => el.child(this.statusLine(t)))
        .child(v_flex().flex_none().w_full().max_w(760).self_center().gap(12).child(onboardPanel(this, t)));
    }
    if (firstRun()) {
      return page(welcome({
        onboard: (_e, cx) => chooseRepository(this, "onboard", cx),
        missing: this.state === "missing",
      }, t));
    }
    const outside = this.projects && !shared(OPEN) && outsideOf(view, this.projects);
    if (outside) return page(this.outsidePage(t, outside));
    const empty = this.emptyPage(t);
    if (empty) return page(empty);

    const scope = view.project === null || view.project === ALL
      ? this.projects
      : this.projects.filter((project) => project.repo === view.project);
    const items = attentionOf(this.projects, Date.now());
    const needsYou = Boolean(shared(OPEN));
    const gone = view.project !== null && view.project !== ALL && !scope.length;
    const project = this.projects.find((p) => p.repo === view.project);
    // "Needs you" is a page of its own, over every project, with its own header.
    const old = isOld(this.state, this.dataAt, Date.now());
    const body = root
      .gap(12);
    if (shared(COSTS) && !needsYou) {
      const width = this.panelWidth ?? 1000;
      return body.children(costsPage(this, this.costsProject(view), Math.min(width, CONTENT) - (width < NARROW ? 32 : 40), cx));
    }
    body
      .when(!needsYou, (el) => el.child(factoryHeader(this, t, project, project?.label ?? "All projects")))
      .when(old, (el) => el.child(this.staleBanner(t)))
      .when(this.state === "ready" && Boolean(this.flash), (el) => el.child(this.flashStrip(t)))
      .when(!old && this.state === "stale", (el) => el.child(this.statusLine(t)));
    const why = () => div().flex_none().whitespace_normal().line_height(1.5).text_size(13).text_color(t.muted)
      .child(`The last read failed: ${this.problem()}. Your terminals still work.`);
    if (needsYou) return body.child(overview(this, t, items, view)).when(old, (el) => el.child(why()));
    const live = new Set(terminals().map((terminal) => terminal.address));
    return body
      .when(gone, (el) => el.child(div().flex_none().px(8).whitespace_normal().text_color(t.blocked)
        .child(`The selected project is no longer listed: ${view.project}`)))
      .when(isOnboarding(project), (el) => el.child(this.onboardingNote(t, project)))
      .children(overviewBody(this, scope, view, items, live, cx))
      .when(old, (el) => el.child(why()));
  }

  // The last error, without its full stop.
  problem() {
    return (Object.values(this.errors)[0]?.message ?? "").replace(/[.\s]+$/, "");
  }

  // The selected workspace's folder has no factory, or is on another machine.
  outsidePage(t, { path: folder, git, machine, name: space }) {
    const link = { id: "outside-all", label: "See all projects", action: (_e, cx) => this.change({ project: ALL }, cx) };
    if (machine) {
      return emptyState(t, {
        id: "studio-outside",
        mark: "folder",
        title: `${space} is on ${machine}`,
        line: "The factory here sees only the projects on this computer.",
        link,
      });
    }
    const name = folder.split("/").filter(Boolean).at(-1);
    return emptyState(t, {
      id: "studio-outside",
      mark: "folder",
      title: git ? `${name} isn't onboarded yet` : "No project in this folder",
      line: git
        ? "Onboard this repository and the factory can take work for it."
        : "The factory works on Git repositories. Open a project folder to see its work.",
      buttons: [git
        ? { id: "outside-onboard", label: `Onboard ${name}`, action: (cx) => openOnboarding(this, folder, cx) }
        : { id: "outside-open", label: "Open a project", action: (cx) => chooseRepository(this, "open", cx) }],
      link,
    });
  }

  // Null: there are records to show.
  emptyPage(t) {
    if (this.projects?.length) return null;
    const onboard = (purpose) => (cx) => chooseRepository(this, purpose, cx);
    if (this.state === "loading") return text("Reading the factory…", 13, t.muted);
    if (this.state === "missing") {
      return emptyState(t, {
        id: "studio-missing",
        mark: "layout",
        title: "The factory isn't set up here",
        line: "Churn isn't installed on this computer. Terminals work as usual.",
        buttons: [
          { id: "empty-guide", label: "Open the install guide", action: openInstallGuide },
          { id: "empty-terminal", label: "Open a terminal", icon: "terminal", action: newTerminal },
        ],
      });
    }
    if (this.state === "unavailable") {
      // Churn is read on this computer only, so there is no machine to connect to.
      return emptyState(t, {
        id: "studio-unreadable",
        mark: "alert",
        tone: t.ansi1,
        title: "Can't read the factory's records",
        line: `The records didn't load: ${this.problem()}. Your terminals aren't affected.`,
        buttons: [{ id: "empty-retry", label: "Try again", icon: "refresh", action: (cx) => this.refresh(cx, true) }],
      });
    }
    return emptyState(t, {
      id: "studio-no-projects",
      mark: "folder",
      title: "No projects yet",
      line: "Onboard a repository and the factory can take work for it.",
      buttons: [
        { id: "empty-onboard", label: "Onboard a repository", icon: "plus", action: onboard("onboard") },
        { id: "empty-open", label: "Open a project", action: onboard("open") },
      ],
    });
  }

  staleBanner(t) {
    return h_flex().flex_none().h(40).pl(12).pr(8).gap(8).items_center().rounded(8).border(1)
      .border_color(tint(t.blocked, "66")).bg(tint(t.blocked, "17"))
      .child(icon("clock", 14, t.blocked))
      .child(div().flex_1().min_w(0).truncate().text_size(13).child(`Showing records from ${ago(this.dataAt)}`))
      .child(raisedButton(t, "stale-refresh", "Refresh", (cx) => this.refresh(cx, true), { icon: path("refresh") }));
  }

  // What came of the last action.
  flashStrip(t) {
    const { text: message, failed } = this.flash;
    const color = failed ? t.blocked : t.done;
    return h_flex().flex_none().px(12).py(10).gap(8).items_center().rounded(8).border(1)
      .border_color(tint(color, "66")).bg(tint(color, "17"))
      .child(icon(failed ? "alert" : "check", 14, color))
      .child(div().flex_1().min_w(0).whitespace_normal().text_size(13).child(message));
  }

  onboardingNote(t, project) {
    return h_flex().flex_none().h(40).pl(12).pr(8).gap(8).items_center().rounded(8).border(1)
      .border_color(t.border).bg(t.surface)
      .child(icon("layout", 14, t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(13).child("This project is being onboarded."))
      .child(raisedButton(t, "onboarding-steps", "See the steps", (cx) => openOnboarding(this, project.repo, cx)));
  }

  // Closes what was opened last. False: there was nothing to close.
  closeInnermost() {
    if (this.onboard) this.onboard = null;
    else if (shared(OPEN)) setShared(OPEN, false);
    else if (shared(COSTS)) setShared(COSTS, null);
    else return false;
    return true;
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
        .child(this.notice() ?? ""));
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
}
