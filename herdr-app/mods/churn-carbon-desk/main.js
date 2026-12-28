import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, Switch } from "gpui-base";
import {
  checking,
  exec,
  layoutOptions,
  notify,
  panes,
  playSound,
  readTextFile,
  run,
  setBadge,
  setShared,
  setWindowTitle,
  shared,
  spaces,
  terminals,
  theme,
  watchFolder,
  window,
} from "herdr";
import {
  actionButton,
  activeOrderCard,
  foremanOnly,
  isActiveOpen,
  isBlocked,
  isReady,
  isSettled,
  mailboxRow,
  needsYouCard,
  requestCard,
  requestSubject,
  settledOrderRow,
} from "./rows.js";
import { workspaceRepo } from "./workspace.js";

const DAY = 24 * 60 * 60_000;

function hasLateReply(order) {
  return order.unreadReply && Date.now() - Date.parse(order.updatedAt) < DAY;
}

function needsAttention(order) {
  return isBlocked(order) || isReady(order) || hasLateReply(order);
}

const STATE = 'state="${CHURN_STATE_DIR:-$HOME/.local/state/churn}"';
const PRINT_STATE = `${STATE}; printf %s "$state"`;
const CHURN = `${STATE}; churn="\${CHURN_COMMAND:-$state/bin/churn}"`;
const ROSTER = `${CHURN}; "$churn" roster --json`;
const FACTORIES = `${CHURN}; "$churn" factories --json`;
const REQUESTS = `${CHURN}; "$churn" curate list --json`;
const MERGE = `${CHURN}; "$churn" merge "$1"`;
const CALL_WITH_FILE = `${CHURN}; mkdir -p "$state/intake" && file=$(mktemp "$state/intake/XXXXXX") && printf %s "$1" >"$file" || exit; shift; "$churn" "$@" "$file"`;
const MERGE_WARNING = "A merge is running: this reply may not be read";

function errorLine({ code, stderr }) {
  const lines = (stderr ?? "").trim().split("\n");
  return (
    lines.find((line) => /error|not found|no such file|denied|unknown|refused/i.test(line)) ??
    (lines.at(-1) || `exit ${code}`)
  );
}

function mergeRepos(factories, rosterRepos) {
  const map = new Map();
  for (const f of factories ?? []) {
    map.set(f.repo, { repo: f.repo, name: f.name, running: 0, orders: [] });
  }
  for (const r of rosterRepos ?? []) {
    map.set(r.repo, r);
  }
  return [...map.values()];
}

function withRequestRepos(repos, requests) {
  const all = [...repos];
  for (const { repo, name } of requests) {
    if (!all.some((r) => r.repo === repo)) all.push({ repo, name, running: 0, orders: [] });
  }
  return all;
}

export default class FactoryDesk extends View {
  init(_props, cx) {
    this.factories = null;
    this.rosterRepos = null;
    this.repos = null;
    this.error = null;
    this.output = null;
    this.factoriesOut = null;
    this.requests = [];
    this.requestsOutput = null;
    this.requestsError = null;

    this.workspaceId = null;
    this.workspacePath = null;
    this.showProjects = false;
    this.expanded = new Map();
    this.openOrders = new Set();
    this.mailFolder = null;
    this.messageId = null;
    this.refused = new Map();

    this.composing = false;
    this.composeRepo = null;
    this.composeDirect = false;
    this.composeBusy = false;
    this.composeError = "";

    this.replyingKey = null;
    this.replyBusy = false;
    this.replyError = "";
    this.replyNotice = "";

    this.focusHandle = cx.focus_handle();
    this.titleInput = InputState.new({ placeholder: "One-line title" });
    this.goalInput = TextareaState.new({ rows: 4, placeholder: "What must be true when done" });
    this.replyInput = TextareaState.new({ rows: 3, placeholder: "Your answer or steering direction" });
    this.titleInput.on("submit", () => this.goalInput.focus());

    this.stale = false;
    this.watching = false;
    this.loading = false;
    this.readAt = 0;
    this.factoriesReadAt = 0;

    this.sent = shared("churn.sent");
    const initialCompose = shared("churn.carbon.compose");
    this.seenComposeAt = initialCompose?.at && Date.now() - initialCompose.at < 3000 ? 0 : initialCompose?.at;

    this.seenBlocked = undefined;
    this.seenReady = undefined;
    this.lastBadge = undefined;
    this.lastTitle = undefined;
    this.lastSummaryJson = "";

    if (checking()) return;
    this.refresh(cx, true);
    this.watch(cx);

    cx.timer.every(1000, (cx) => {
      const age = Date.now() - this.readAt;
      const visible = window()?.visible !== false;
      // A killed foreman run, merge or curator run changes no file, so only a re-read ends its count.
      const counting = this.waiting() || this.merging() || this.requests.length > 0;
      if (counting && visible) cx.notify();
      const runningInterval = visible ? 30_000 : 60_000;
      const minGap = this.stale ? 2_500 : counting ? 5_000 : 12_000;
      const due = counting || this.stale || !this.watching || (this.running() && age >= runningInterval);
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

  running() {
    return Boolean(this.repos?.some((r) => r.running > 0));
  }

  waiting() {
    return Boolean(this.repos?.some((r) => r.orders.some((o) => o.foreman)));
  }

  merging() {
    return Boolean(this.repos?.some((r) => r.orders.some((o) => o.merge)));
  }

  activeRepo(space = spaces().find((s) => s.active)) {
    const tabs = new Set(space?.tabs.map((tab) => tab.id));
    const firstTerminal = panes().find((pane) => pane.terminal && tabs.has(pane.tab));
    return workspaceRepo(space, withRequestRepos(this.repos ?? [], this.requests), firstTerminal?.cwd);
  }

  openComposer(repo, cx) {
    if (!repo || this.composeBusy) return;
    this.composing = true;
    this.composeError = "";
    this.composeRepo = repo;
    cx.notify();
    cx.timer.after(40, () => this.titleInput.focus());
  }

  closeComposer(cx) {
    this.composing = false;
    this.composeError = "";
    this.titleInput.blur();
    this.goalInput.blur();
    cx.notify();
  }

  submitOrder(cx) {
    if (this.composeBusy) return;
    const repo = this.composeRepo;
    const title = this.titleInput.value().trim();
    const goal = this.goalInput.value().trim();
    if (!repo || repo !== this.activeRepo()?.repo) {
      this.composeError = "Open this order’s factory workspace before handing it in.";
      cx.notify();
      return;
    }
    if (!title || !goal) {
      this.composeError = "Give both a one-line title and a goal.";
      cx.notify();
      return;
    }
    const args = [
      goal,
      "order",
      "--repo",
      repo,
      "--title",
      title,
      ...(this.composeDirect ? ["--direct"] : []),
      "--goal-file",
    ];
    this.composeBusy = true;
    this.composeError = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", CALL_WITH_FILE, "churn", ...args]);
        if (r.code !== 0) throw new Error(errorLine(r));
        const sent = Date.now();
        this.sent = sent;
        setShared("churn.seen", sent);
        setShared("churn.sent", sent);
        this.titleInput.set_value("");
        this.goalInput.set_value("");
        this.composeDirect = false;
        this.composeBusy = false;
        this.composing = false;
        this.stale = true;
        notify({ title: `Handed in: ${title}`, level: "success" });
        this.refresh(cx, false);
      } catch (e) {
        this.composeBusy = false;
        this.composeError = e.message ?? String(e);
      }
      cx.notify();
    });
  }

  openReply(order, key, cx) {
    if (this.replyingKey === key) {
      this.closeReply(cx);
      return;
    }
    this.replyingKey = key;
    this.replyError = "";
    this.replyNotice = "";
    this.replyInput.set_value("");
    cx.notify();
    cx.timer.after(40, () => this.replyInput.focus());
  }

  closeReply(cx) {
    this.replyingKey = null;
    this.replyError = "";
    this.replyNotice = "";
    this.replyInput.blur();
    cx.notify();
  }

  sendReply(order, cx) {
    const repo = this.activeRepo();
    if (this.replyBusy || !repo || this.replyingKey !== `${repo.repo} ${order.order}`) return;
    const text = this.replyInput.value().trim();
    if (!text) {
      this.replyError = "Write a reply first.";
      cx.notify();
      return;
    }
    this.replyBusy = true;
    this.replyError = "";
    this.replyNotice = "";
    cx.notify();
    const key = this.replyingKey;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", CALL_WITH_FILE, "churn", text, "say", order.order, "--text-file"]);
        if (r.code !== 0) throw new Error(errorLine(r));
        const sent = Date.now();
        this.sent = sent;
        setShared("churn.seen", sent);
        setShared("churn.sent", sent);
        this.replyBusy = false;
        // The owner may have opened another order while the reply was sent.
        if (this.replyingKey === key) {
          this.replyInput.set_value("");
          const warned = (r.stderr ?? "").split("\n").includes(MERGE_WARNING);
          if (warned) this.replyNotice = MERGE_WARNING;
          else this.replyingKey = null;
        }
        this.stale = true;
        this.refresh(cx, false);
      } catch (e) {
        this.replyBusy = false;
        if (this.replyingKey === key) this.replyError = e.message ?? String(e);
      }
      cx.notify();
    });
  }

  refresh(cx, includeFactories = false) {
    if (this.loading) return;
    this.loading = true;
    this.stale = false;
    this.readAt = Date.now();
    const readFactories = includeFactories || !this.factories || Date.now() - this.factoriesReadAt > 60_000;

    cx.spawn(async (cx) => {
      let { factories, rosterRepos, output, factoriesOut, error, requests, requestsOutput, requestsError } = this;
      const readRoster = async () => {
        try {
          if (readFactories) {
            const fr = await exec("sh", ["-c", FACTORIES], { timeout: 9000 });
            if (fr.code === 0 && fr.stdout !== factoriesOut) {
              factories = JSON.parse(fr.stdout).factories ?? [];
              factoriesOut = fr.stdout;
            }
            this.factoriesReadAt = Date.now();
          }
          const rr = await exec("sh", ["-c", ROSTER], { timeout: 9000 });
          if (rr.code !== 0) throw new Error(errorLine(rr));
          if (rr.stdout !== output) {
            rosterRepos = JSON.parse(rr.stdout).repos ?? [];
            output = rr.stdout;
          }
          const merged = mergeRepos(factories, rosterRepos);
          this.announce(merged);
          this.settleMerges(merged);
          this.repos = merged;
          // The reply box goes away with the order's card, so it must not keep the composer's keys.
          const hasCard = (r, o) => !isSettled(o) && `${r.repo} ${o.order}` === this.replyingKey;
          if (this.replyingKey && !merged.some((r) => r.orders.some((o) => hasCard(r, o)))) {
            this.replyingKey = null;
            this.replyNotice = "";
          }
          error = null;
        } catch (e) {
          error = `Cannot read factory state: ${e.message ?? e}`;
        }
      };
      const readRequests = async () => {
        try {
          const r = await exec("sh", ["-c", REQUESTS], { timeout: 9000 });
          if (r.code !== 0) throw new Error(errorLine(r));
          if (r.stdout !== requestsOutput) {
            requests = JSON.parse(r.stdout).requests.filter((request) => request.state === "running");
            requestsOutput = r.stdout;
          }
          requestsError = null;
        } catch (e) {
          requestsError = `Cannot read the requests: ${e.message ?? e}`;
        }
      };
      await Promise.all([readRoster(), readRequests()]);
      const prevOut = this.output;
      const prevFact = this.factoriesOut;
      const prevErr = this.error;
      const prevRequestsOut = this.requestsOutput;
      const prevRequestsErr = this.requestsError;
      Object.assign(this, {
        factories,
        rosterRepos,
        output,
        factoriesOut,
        error,
        requests,
        requestsOutput,
        requestsError,
        loading: false,
      });
      if (
        output !== prevOut ||
        factoriesOut !== prevFact ||
        error !== prevErr ||
        requestsOutput !== prevRequestsOut ||
        requestsError !== prevRequestsErr ||
        this.running()
      ) {
        cx.notify();
      }
    });
  }

  announce(repos) {
    const blocked = new Map();
    const ready = new Map();
    for (const repo of repos) {
      for (const order of repo.orders) {
        const key = `${repo.repo} ${order.order}`;
        if (isBlocked(order)) blocked.set(key, { order, repoName: repo.name });
        else if (isReady(order)) ready.set(key, { order, repoName: repo.name });
      }
    }

    if (this.seenBlocked !== undefined) {
      for (const [key, { order, repoName }] of blocked) {
        if (!this.seenBlocked.has(key)) {
          notify({
            title: `Blocked: ${order.title || order.slug}`,
            body: order.reason ? `${repoName} · ${order.reason}` : repoName,
            level: "warning",
            action: { name: "layout.show", args: { id: "factory" } },
          });
          playSound("blocked");
        }
      }
    }
    if (this.seenReady !== undefined) {
      for (const [key, { order, repoName }] of ready) {
        if (!this.seenReady.has(key)) {
          notify({
            title: `Ready to merge: ${order.title || order.slug}`,
            body: `${repoName} · all checks passed`,
            level: "success",
            action: { name: "layout.show", args: { id: "factory" } },
          });
          playSound("done");
        }
      }
    }

    this.seenBlocked = new Set(blocked.keys());
    this.seenReady = new Set(ready.keys());
  }

  publishSummary(repo, cx) {
    if (checking()) return;
    const orders = repo?.orders ?? [];
    const blocked = orders.filter(isBlocked).length;
    const mergeable = orders.filter(isReady).length;
    const running = (repo?.running ?? 0) + orders.filter(foremanOnly).length;
    const attention = blocked + mergeable;
    const badge = attention > 0 ? String(attention) : null;
    if (badge !== this.lastBadge) {
      this.lastBadge = badge;
      cx.spawn(async () => setBadge(badge));
    }

    const title =
      blocked > 0
        ? `Herdr · ${blocked} blocked`
        : mergeable > 0
          ? `Herdr · ${mergeable} ready to merge`
          : null;
    if (title !== this.lastTitle) {
      this.lastTitle = title;
      cx.spawn(async () => setWindowTitle(title));
    }

    const summary = { blocked, mergeable, running, repos: repo ? 1 : 0 };
    const json = JSON.stringify(summary);
    if (json !== this.lastSummaryJson) {
      this.lastSummaryJson = json;
      cx.spawn(async () => setShared("churn.carbon.summary", summary));
    }
  }

  // A refusal is over when the order merges or blocks, or when the merge that was under way ends.
  settleMerges(repos) {
    const underWay = new Set(
      this.repos?.flatMap((repo) => repo.orders.filter((o) => o.merge).map((o) => `${repo.repo} ${o.order}`)),
    );
    for (const repo of repos) {
      for (const o of repo.orders) {
        const key = `${repo.repo} ${o.order}`;
        if (o.state === "merged" || o.state === "blocked" || (underWay.has(key) && !o.merge)) this.refused.delete(key);
      }
    }
  }

  merge(order, key, cx) {
    this.refused.delete(key);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", MERGE, "churn", order.order]);
        if (r.code !== 0) throw new Error(errorLine(r));
      } catch (e) {
        this.refused.set(key, e.message ?? String(e));
      }
      // If a read is already under way, it may predate the merge, so the timer reads again within a second.
      this.stale = true;
      this.readAt = 0;
      this.refresh(cx, false);
      cx.notify();
    });
  }

  peek(terminal) {
    if (!terminal) return;
    run("terminal.peek", { terminal });
  }

  toggle(key, load, cx) {
    if (this.expanded.delete(key)) {
      cx.notify();
      return;
    }
    cx.spawn(async (cx) => {
      this.expanded.set(key, await load());
      cx.notify();
    });
  }

  toggleOrderDetails(key, cx) {
    if (!this.openOrders.delete(key)) this.openOrders.add(key);
    cx.notify();
  }

  async logTail(path) {
    try {
      const text = await readTextFile(path);
      if (text === null) return [`(no log at ${path})`];
      return text.trimEnd().split("\n").slice(-30);
    } catch (e) {
      return [`Cannot read ${path}: ${e.message ?? e}`];
    }
  }

  handleKey(e, cx) {
    const submitChord = e.key === "enter" && Boolean(e.modifiers?.platform || e.modifiers?.control);
    if (e.key === "escape") {
      if (this.replyingKey) {
        this.closeReply(cx);
        cx.stop_propagation();
      } else if (this.composing) {
        this.closeComposer(cx);
        cx.stop_propagation();
      } else if (this.messageId) {
        this.closeMessage(cx);
        cx.stop_propagation();
      }
      return;
    }
    if (submitChord) {
      if (this.replyingKey) {
        const repo = this.activeRepo();
        const order = repo?.orders.find((o) => `${repo.repo} ${o.order}` === this.replyingKey);
        if (order) {
          this.sendReply(order, cx);
          cx.stop_propagation();
        }
      } else if (this.composing) {
        this.submitOrder(cx);
        cx.stop_propagation();
      }
    }
  }

  renderProjects(t) {
    const list = v_flex().id("desk-projects").flex_1().min_h(0).overflow_y_scrollbar().p(8).gap(4)
      .child(div().p(8).text_color(t.muted).child("Projects in open local workspaces"));
    let count = 0;
    for (const space of spaces()) {
      const repo = this.activeRepo(space);
      if (!repo) continue;
      count++;
      const needs = repo.orders.filter(needsAttention).length;
      list.child(v_flex().id(`desk-project-${space.id}`).flex_none().p(8).gap(4).rounded(6)
        .cursor_pointer().tooltip(repo.repo)
        .when(space.active, (el) => el.bg(t.selected))
        .hover((el) => el.bg(t.hover))
        .on_click((_e, cx) => {
          this.showProjects = false;
          if (!space.active) run("space.select", { id: space.id });
          cx.notify();
        })
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(repo.name))
          .when(space.active, (el) => el.child(div().text_color(t.muted).child("Current")))
          .when(needs > 0, (el) => el.child(div().text_color(t.blocked).child(`Needs you · ${needs}`))))
        .child(div().truncate().text_color(t.muted).child(space.name))
        .child(div().whitespace_normal().text_color(t.muted).child(repo.repo)));
    }
    if (!count) list.child(div().p(8).whitespace_normal().text_color(t.muted)
      .child("Open a registered repository in a local workspace to see it here."));
    return list;
  }

  renderHeader(repo, t) {
    const totalRunning = repo ? (repo.running || 0) + repo.orders.filter(foremanOnly).length : 0;
    const subtitle =
      !this.repos && !this.error
        ? "loading…"
        : totalRunning > 0
          ? `${totalRunning} active`
          : repo ? "quiet" : "No factory";

    const iconBtn = (id, tip, child, onClick) =>
      h_flex()
        .id(id)
        .size(24)
        .flex_none()
        .items_center()
        .justify_center()
        .rounded(6)
        .text_color(t.muted)
        .cursor_pointer()
        .tooltip(tip)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(onClick)
        .child(child);

    return h_flex()
      .h(38)
      .px(12)
      .gap(8)
      .flex_none()
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(h_flex().id("desk-project-switcher").min_w(0).h(26).px(5).gap(4).rounded(5).items_center()
        .tooltip(this.composing || this.replyingKey ? "Finish or close your draft before switching projects" : repo ? `Switch projects · ${repo.repo}` : "Switch projects")
        .when(Boolean(this.repos) && !this.composing && !this.replyingKey, (el) => el.cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.showProjects = !this.showProjects; cx.notify(); })
          .child(svg(`mods/workspace-chrome/chevron-${this.showProjects ? "down" : "right"}.svg`).size(10).flex_none()))
        .child(div().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground)
          .child(this.showProjects ? "Projects" : repo?.name ?? "Projects")))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(11.5)
          .text_color(totalRunning > 0 ? t.working : t.dim)
          .child(subtitle),
      )
      .when(Boolean(repo), (el) => el.child(
        h_flex()
          .id("desk-new-btn")
          .h(24)
          .px(9)
          .gap(4)
          .flex_none()
          .items_center()
          .rounded(6)
          .bg(this.composing ? t.selected : t.solid)
          .text_size(11.5)
          .font_medium()
          .text_color(this.composing ? t.foreground : t.solid_foreground)
          .cursor_pointer()
          .hover((s) => s.opacity(0.9))
          .on_click((_e, cx) => (this.composing ? this.closeComposer(cx) : this.openComposer(repo.repo, cx)))
          .child(this.composing ? "Close" : "+ New"),
      ))
      .child(
        iconBtn(
          "desk-refresh",
          "Refresh factory roster",
          this.loading
            ? svg("mods/workspace-chrome/spinner.svg").size(13).text_color(t.working).spin(900)
            : "↻",
          (_e, cx) => this.refresh(cx, true),
        ),
      )
      .child(
        iconBtn(
          "desk-hide",
          "Hide factory column",
          svg("mods/workspace-chrome/panel-right.svg").size(14),
          () => run("layout.hide", { id: "factory" }),
        ),
      );
  }

  renderComposer(repo, t) {
    return v_flex()
      .p(12)
      .gap(8)
      .flex_none()
      .bg(t.background)
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .child(div().text_size(12).font_semibold().text_color(t.foreground).child("New work order"))
          .child(div().text_size(11).text_color(t.dim).child(repo.name)),
      )
      .child(
        Input.new(this.titleInput)
          .h(30)
          .px(9)
          .rounded(7)
          .border(1)
          .border_color(t.input)
          .bg(t.surface)
          .text_size(12)
          .text_color(t.foreground),
      )
      .child(
        Textarea.new(this.goalInput)
          .h(82)
          .px(9)
          .py(6)
          .rounded(7)
          .border(1)
          .border_color(t.input)
          .bg(t.surface)
          .text_size(12)
          .text_color(t.foreground),
      )
      .when(Boolean(this.composeError), (el) =>
        el.child(div().text_size(11.5).whitespace_normal().text_color(t.blocked).child(this.composeError)),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(
                Switch.new("churn-carbon-direct")
                  .checked(this.composeDirect)
                  .accessibility_label("Small change: skip the plan")
                  .on_change((on, cx) => {
                    this.composeDirect = on;
                    cx.notify();
                  })
                  .w(28)
                  .h(16)
                  .p(2)
                  .flex()
                  .rounded(8)
                  .cursor_pointer()
                  .bg(this.composeDirect ? t.accent : t.input)
                  .when(this.composeDirect, (el) => el.justify_end())
                  .child(div().size(12).rounded(6).bg(t.background)),
              )
              .child(div().text_size(11).text_color(t.muted).child("Direct (skip plan)")),
          )
          .child(div().flex_1())
          .child(actionButton("compose-cancel", "Cancel", t.muted, t, false, (_e, cx) => this.closeComposer(cx)))
          .child(
            h_flex()
              .id("compose-submit")
              .h(24)
              .px(10)
              .items_center()
              .rounded(6)
              .bg(t.solid)
              .text_size(11.5)
              .font_medium()
              .text_color(t.solid_foreground)
              .cursor_pointer()
              .hover((s) => s.opacity(0.9))
              .on_click((_e, cx) => this.submitOrder(cx))
              .child(this.composeBusy ? "Handing in…" : "Hand in · ⌘↵"),
          ),
      );
  }

  closeMessage(cx) {
    this.messageId = null;
    if (this.replyingKey) this.closeReply(cx);
    cx.notify();
  }

  renderMailbox(repo, t, liveTerminals) {
    const inbox = [];
    const attention = [];
    const history = [];
    for (const order of repo.orders) {
      const settled = isSettled(order);
      const blocked = isBlocked(order);
      const ready = isReady(order);
      const running = order.tasks.find((task) => task.state === "running");
      const [status, tone] = blocked ? ["Blocked", "blocked"]
        : ready ? ["Ready", "done"]
        : order.state === "merged" ? ["Merged", "done"]
        : settled ? ["Cancelled", "muted"]
        : order.hold ? ["Held", "muted"]
        : running || order.foreman || order.merge ? ["Working", "working"]
        : ["Waiting", "muted"];
      // A reply nobody read must still surface on the day its order settles.
      const lateReply = hasLateReply(order);
      const row = {
        id: `order:${order.order}`,
        order,
        subject: order.title || order.slug,
        preview: lateReply ? "Reply not read" : order.reason?.split("\n")[0] || running?.title || order.mergedCommit ||
          (order.tasks.length ? `${order.tasks.length} ${order.tasks.length === 1 ? "stage" : "stages"}` : ""),
        status, tone, updatedAt: order.updatedAt, attention: needsAttention(order),
      };
      (settled ? history : inbox).push(row);
      if (row.attention) attention.push(row);
    }
    for (const request of this.requests) {
      if (request.repo !== repo.repo) continue;
      inbox.push({ id: `request:${request.request}`, request, subject: requestSubject(request),
        preview: "Curator is working", status: "Curating", tone: "working", updatedAt: request.updatedAt });
    }

    const folders = [
      { id: "inbox", title: "Inbox", rows: inbox, empty: "No active work orders" },
      { id: "attention", title: "Needs you", rows: attention, empty: "Nothing needs your attention" },
      { id: "history", title: "History", rows: history, empty: "No merged or cancelled work orders" },
    ];
    const folder = folders.find((item) => item.id === (this.mailFolder ?? (layoutOptions().settled_orders ? "history" : "inbox")));
    const message = inbox.find((row) => row.id === this.messageId) ?? history.find((row) => row.id === this.messageId);
    if (this.messageId && !message) this.messageId = null;

    const toolbar = h_flex().h(38).px(8).gap(4).items_center().flex_none().border_b(1).border_color(t.border);
    if (message) {
      const order = message.order;
      const body = message.request ? requestCard(message.request, t)
        : isSettled(order) ? settledOrderRow(this, order, repo.repo, t, liveTerminals)
        : isActiveOpen(order) ? activeOrderCard(this, order, repo.repo, t, liveTerminals)
        : needsYouCard(this, order, repo.repo, t, liveTerminals);
      return v_flex().flex_1().min_h(0)
        .child(toolbar.child(div().id("mail-back").px(8).py(4).rounded(5).cursor_pointer().text_color(t.muted)
          .hover((el) => el.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.closeMessage(cx)).child(`← ${folder.title}`)))
        .child(v_flex().id("mail-message-scroll").flex_1().min_h(0).overflow_y_scrollbar().p(12).child(body));
    }

    return v_flex().flex_1().min_h(0)
      .child(toolbar.children(folders.map((item) =>
        h_flex().id(`mail-folder-${item.id}`).h(27).px(10).gap(7).items_center().rounded(6).cursor_pointer()
          .when(item === folder, (el) => el.bg(t.selected).font_semibold())
          .text_color(item === folder ? t.foreground : t.muted)
          .hover((el) => el.bg(item === folder ? t.selected : t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.mailFolder = item.id; cx.notify(); })
          .child(item.title)
          .child(div().text_size(10.5).text_color(t.dim).child(String(item.rows.length))),
      )))
      .child(v_flex().id(`mail-list-${folder.id}`).flex_1().min_h(0).overflow_y_scrollbar()
        .when(!folder.rows.length, (el) => el.child(div().p(16).text_color(t.dim).child(folder.empty)))
        .children(folder.rows.toSorted((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")).map((row) =>
          mailboxRow(row, t, (_e, cx) => {
            this.messageId = row.id;
            if (row.order) this.openOrders.add(`order:${repo.repo} ${row.order.order}`);
            cx.notify();
          }),
        )));
  }

  render(cx) {
    const sent = shared("churn.sent");
    if (sent !== this.sent) {
      this.sent = sent;
      cx.spawn(async () => setShared("churn.seen", sent));
      this.refresh(cx, false);
      this.stale = true;
    }

    const space = spaces().find((s) => s.active);
    const repo = this.activeRepo(space);
    if (this.workspaceId !== (space?.id ?? null) || this.workspacePath !== (repo?.repo ?? null)) {
      this.showProjects = false;
      this.workspaceId = space?.id ?? null;
      this.workspacePath = repo?.repo ?? null;
      this.mailFolder = null;
      this.messageId = null;
      if (this.composing) this.closeComposer(cx);
      if (this.replyingKey) this.closeReply(cx);
      this.composeRepo = null;
      this.titleInput.set_value("");
      this.goalInput.set_value("");
      this.composeDirect = false;
    }
    this.publishSummary(repo, cx);

    const composeReq = shared("churn.carbon.compose");
    if (composeReq?.at && composeReq.at !== this.seenComposeAt && this.repos) {
      this.seenComposeAt = composeReq.at;
      if (composeReq.space === space?.id) this.openComposer(repo?.repo, cx);
    }

    const t = theme();
    const liveTerminals = new Set(terminals().map((term) => term.address).filter(Boolean));

    if (this.composing || this.replyingKey || !this.repos) this.showProjects = false;
    let emptyNote = null;
    if (!this.repos && !this.error) emptyNote = "Loading factory roster…";
    else if (this.repos && !repo) emptyNote = "No factory for this workspace. Open a registered repository workspace.";

    return div()
      .id("churn-carbon-desk-wrap")
      .track_focus(this.focusHandle)
      .on_key_down((e, cx) => this.handleKey(e, cx))
      .size_full()
      .min_h(0)
      .pl(8)
      .child(
        v_flex()
          .size_full()
          .min_h(0)
          .rounded(11)
          .bg(t.surface)
          .border(1)
          .border_color(t.border)
          .text_size(12)
          .child(this.renderHeader(repo, t))
          .when(this.composing && Boolean(repo), (el) => el.child(this.renderComposer(repo, t)))
          .when(Boolean(this.error), (el) =>
            el.child(
              div()
                .px(12)
                .py(8)
                .border_b(1)
                .border_color(t.border)
                .text_size(11.5)
                .whitespace_normal()
                .text_color(t.blocked)
                .child(this.error),
            ),
          )
          .when(Boolean(this.requestsError), (el) =>
            el.child(
              div()
                .px(12)
                .py(8)
                .border_b(1)
                .border_color(t.border)
                .text_size(11.5)
                .whitespace_normal()
                .text_color(t.blocked)
                .child(this.requestsError),
            ),
          )
          .when(this.showProjects, (el) => el.child(this.renderProjects(t)))
          .when(!this.showProjects && Boolean(emptyNote), (el) => el.child(div().p(12).text_color(t.muted).child(emptyNote)))
          .when(!this.showProjects && Boolean(repo), (el) => el.child(this.renderMailbox(repo, t, liveTerminals))),
      );
  }
}
