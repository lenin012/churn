import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, Switch } from "gpui-base";
import {
  checking,
  exec,
  focused,
  layoutOptions,
  notify,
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
  needsOwner,
  needsYouCard,
  requestCard,
  settledOrderRow,
  slugId,
} from "./rows.js";

const DAY = 24 * 60 * 60_000;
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

function pathMatchesRepo(cwd, repoPath) {
  if (!cwd || !repoPath) return false;
  return cwd === repoPath || cwd.startsWith(`${repoPath}/`) || cwd.startsWith(`${repoPath}.`);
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

    this.repoFilter = null;
    this.expanded = new Map();
    this.openOrders = new Set();
    this.openSettled = new Set();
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

  pickSmartRepo(preferred) {
    const list = withRequestRepos(this.repos ?? this.factories ?? [], this.requests);
    if (!list.length) return null;
    if (preferred && list.some((r) => r.repo === preferred)) return preferred;
    if (this.repoFilter && list.some((r) => r.repo === this.repoFilter)) return this.repoFilter;
    const cwd = focused()?.cwd;
    const spaceFolder = spaces().find((s) => s.active)?.folder;
    const byContext = list.find((r) => pathMatchesRepo(cwd, r.repo) || pathMatchesRepo(spaceFolder, r.repo));
    if (byContext) return byContext.repo;
    if (this.composeRepo && list.some((r) => r.repo === this.composeRepo)) return this.composeRepo;
    return list[0].repo;
  }

  openComposer(preferredRepo, cx) {
    this.composing = true;
    this.composeError = "";
    this.composeRepo = this.pickSmartRepo(preferredRepo);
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
    const repo = this.composeRepo ?? this.pickSmartRepo(null);
    const title = this.titleInput.value().trim();
    const goal = this.goalInput.value().trim();
    if (!repo) {
      this.composeError = "Register a repository factory first.";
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
    if (this.replyBusy) return;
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
        this.replyInput.set_value("");
        this.replyBusy = false;
        // The owner may have closed this box, or opened another order's, while the reply was sent.
        const warned = (r.stderr ?? "").split("\n").includes(MERGE_WARNING);
        if (warned && this.replyingKey === key) this.replyNotice = MERGE_WARNING;
        else this.replyingKey = null;
        this.stale = true;
        this.refresh(cx, false);
      } catch (e) {
        this.replyBusy = false;
        this.replyError = e.message ?? String(e);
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
          if (!this.composeRepo && merged.length) this.composeRepo = this.pickSmartRepo(null);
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
    let running = 0;
    for (const repo of repos) {
      running += repo.running || 0;
      for (const order of repo.orders) {
        const key = `${repo.repo} ${order.order}`;
        if (isBlocked(order)) blocked.set(key, { order, repoName: repo.name });
        else if (isReady(order)) ready.set(key, { order, repoName: repo.name });
        else if (foremanOnly(order)) running += 1;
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

    const attention = blocked.size + ready.size;
    const badge = attention > 0 ? String(attention) : null;
    if (badge !== this.lastBadge) {
      this.lastBadge = badge;
      setBadge(badge);
    }

    const title =
      blocked.size > 0
        ? `Herdr · ${blocked.size} blocked`
        : ready.size > 0
          ? `Herdr · ${ready.size} ready to merge`
          : null;
    if (title !== this.lastTitle) {
      this.lastTitle = title;
      setWindowTitle(title);
    }

    const summary = {
      blocked: blocked.size,
      mergeable: ready.size,
      running,
      repos: repos.length,
    };
    const json = JSON.stringify(summary);
    if (json !== this.lastSummaryJson) {
      this.lastSummaryJson = json;
      setShared("churn.carbon.summary", summary);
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
      }
      return;
    }
    if (submitChord) {
      if (this.replyingKey) {
        const target = (this.repos ?? [])
          .flatMap((r) => r.orders.map((o) => ({ key: `${r.repo} ${o.order}`, order: o })))
          .find((item) => item.key === this.replyingKey);
        if (target) {
          this.sendReply(target.order, cx);
          cx.stop_propagation();
        }
      } else if (this.composing) {
        this.submitOrder(cx);
        cx.stop_propagation();
      }
    }
  }

  renderHeader(repos, t) {
    const totalRunning = repos.reduce(
      (sum, r) => sum + (r.running || 0) + r.orders.filter(foremanOnly).length,
      0,
    );
    const subtitle =
      !this.repos && !this.error
        ? "loading…"
        : totalRunning > 0
          ? `${totalRunning} active`
          : repos.length > 1
            ? `${repos.length} repos · quiet`
            : "quiet";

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
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Factory"))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(11.5)
          .text_color(totalRunning > 0 ? t.working : t.dim)
          .child(subtitle),
      )
      .child(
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
          .on_click((_e, cx) => (this.composing ? this.closeComposer(cx) : this.openComposer(null, cx)))
          .child(this.composing ? "Close" : "+ New"),
      )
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

  renderComposer(repos, t) {
    const chosen = this.composeRepo ?? this.pickSmartRepo(null);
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
          .when(repos.length === 1, (el) =>
            el.child(div().text_size(11).text_color(t.dim).child(repos[0].name)),
          ),
      )
      .when(repos.length > 1, (el) =>
        el.child(
          h_flex()
            .flex_wrap()
            .gap(5)
            .children(
              repos.map((r) => {
                const active = r.repo === chosen;
                return h_flex()
                  .id(`compose-repo-${slugId(r.repo)}`)
                  .h(23)
                  .px(8)
                  .items_center()
                  .rounded(6)
                  .border(1)
                  .border_color(active ? t.solid : t.border)
                  .bg(active ? t.solid : t.surface)
                  .text_size(11.5)
                  .text_color(active ? t.solid_foreground : t.muted)
                  .cursor_pointer()
                  .hover((s) => s.opacity(0.9))
                  .on_click((_e, cx) => {
                    this.composeRepo = r.repo;
                    cx.notify();
                  })
                  .child(r.name);
              }),
            ),
        ),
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

  renderRepoStrip(repos, t) {
    if (repos.length < 2) return null;
    const chip = (id, label, active, badges, onClick) =>
      h_flex()
        .id(id)
        .h(23)
        .px(8)
        .gap(5)
        .items_center()
        .rounded(6)
        .border(1)
        .border_color(active ? t.accent : t.border)
        .bg(active ? t.selected : t.background)
        .text_size(11.5)
        .text_color(active ? t.foreground : t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(active ? t.selected : t.hover).text_color(t.foreground))
        .on_click(onClick)
        .child(label)
        .children(badges);

    return h_flex()
      .px(12)
      .py(8)
      .gap(5)
      .flex_none()
      .flex_wrap()
      .border_b(1)
      .border_color(t.border)
      .child(
        chip("filter-all", "All", this.repoFilter === null, [], (_e, cx) => {
          this.repoFilter = null;
          cx.notify();
        }),
      )
      .children(
        repos.map((r) => {
          const blocked = r.orders.filter(isBlocked).length;
          const ready = r.orders.filter(isReady).length;
          const active = (r.running || 0) + r.orders.filter(foremanOnly).length;
          const marks = [];
          if (blocked) marks.push(div().text_size(10.5).font_semibold().text_color(t.blocked).child(`!${blocked}`));
          if (ready) marks.push(div().text_size(10.5).font_semibold().text_color(t.done).child(`✓${ready}`));
          if (active) marks.push(div().text_size(10.5).font_medium().text_color(t.working).child(`⟳${active}`));
          return chip(
            `filter-${slugId(r.repo)}`,
            r.name,
            this.repoFilter === r.repo,
            marks,
            (_e, cx) => {
              this.repoFilter = this.repoFilter === r.repo ? null : r.repo;
              cx.notify();
            },
          );
        }),
      );
  }

  renderRepoGroup(repoObj, t, liveTerminals, expandSettledDefault) {
    const activeOrders = repoObj.orders.filter(isActiveOpen);
    const urgentCount = repoObj.orders.filter(needsOwner).length;
    const settledOrders = repoObj.orders.filter(isSettled);
    const mergedCount = settledOrders.filter((o) => o.state === "merged").length;
    const cancelledCount = settledOrders.length - mergedCount;
    const busyCount = (repoObj.running || 0) + repoObj.orders.filter(foremanOnly).length;
    const dotColor =
      repoObj.orders.some(isBlocked)
        ? t.blocked
        : busyCount > 0
          ? t.working
          : urgentCount > 0
            ? t.done
            : t.dim;

    const settledOpen = expandSettledDefault
      ? !this.openSettled.has(`closed:${repoObj.repo}`)
      : this.openSettled.has(repoObj.repo);
    // A reply nobody read must not hide in the fold on the day of the merge.
    const shownSettled = settledOpen
      ? settledOrders
      : settledOrders.filter((o) => o.unreadReply && Date.now() - Date.parse(o.updatedAt) < DAY);

    const settledParts = [];
    if (mergedCount) settledParts.push(`${mergedCount} merged`);
    if (cancelledCount) settledParts.push(`${cancelledCount} cancelled`);
    const latestMerged = settledOrders.find((o) => o.state === "merged" && o.mergedCommit);

    return v_flex()
      .gap(7)
      .child(
        h_flex()
          .h(24)
          .gap(7)
          .items_center()
          .child(div().size(7).flex_none().rounded_full().bg(dotColor))
          .child(
            div()
              .min_w(0)
              .truncate()
              .text_size(12.5)
              .font_semibold()
              .text_color(t.foreground)
              .child(repoObj.name),
          )
          .child(
            div()
              .text_size(11.5)
              .text_color(busyCount > 0 ? t.working : t.dim)
              .child(busyCount > 0 ? `${busyCount} running` : "idle"),
          )
          .child(div().flex_1())
          .child(
            h_flex()
              .id(`repo-new-${slugId(repoObj.repo)}`)
              .size(22)
              .flex_none()
              .items_center()
              .justify_center()
              .rounded(5)
              .text_color(t.muted)
              .cursor_pointer()
              .tooltip(`New work order in ${repoObj.name}`)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => this.openComposer(repoObj.repo, cx))
              .child(svg("mods/workspace-chrome/plus.svg").size(13)),
          ),
      )
      .children(this.requests.filter((r) => r.repo === repoObj.repo).map((r) => requestCard(r, t)))
      .children(activeOrders.map((o) => activeOrderCard(this, o, repoObj.repo, t, liveTerminals)))
      .when(activeOrders.length === 0, (el) =>
        el.child(
          div()
            .px(10)
            .text_size(11.5)
            .text_color(t.dim)
            .child(
              urgentCount > 0
                ? `${urgentCount} waiting in Needs you above · no tasks running`
                : "No active work orders",
            ),
        ),
      )
      .when(settledOrders.length > 0, (el) =>
        el
          .child(
            h_flex()
              .id(`settled-toggle-${slugId(repoObj.repo)}`)
              .px(10)
              .py(4)
              .gap(6)
              .items_center()
              .rounded(6)
              .cursor_pointer()
              .text_size(11.5)
              .text_color(t.dim)
              .hover((s) => s.bg(t.hover).text_color(t.muted))
              .on_click((_e, cx) => {
                const token = expandSettledDefault ? `closed:${repoObj.repo}` : repoObj.repo;
                if (!this.openSettled.delete(token)) this.openSettled.add(token);
                cx.notify();
              })
              .child(settledOpen ? "▾" : "▸")
              .child(settledParts.join(" · "))
              .when(!settledOpen && Boolean(latestMerged), (row) =>
                row.child(div().text_color(t.dim).child(`· latest ${latestMerged.mergedCommit}`)),
              ),
          )
          .when(shownSettled.length > 0, (s) =>
            s.child(
              v_flex()
                .gap(4)
                .children(
                  shownSettled.map((o) => settledOrderRow(this, o, repoObj.repo, t, liveTerminals)),
                ),
            ),
          ),
      );
  }

  render(cx) {
    const sent = shared("churn.sent");
    if (sent !== this.sent) {
      this.sent = sent;
      cx.spawn(async () => setShared("churn.seen", sent));
      this.refresh(cx, false);
      this.stale = true;
    }

    const composeReq = shared("churn.carbon.compose");
    if (composeReq?.at && composeReq.at !== this.seenComposeAt) {
      this.seenComposeAt = composeReq.at;
      this.composing = true;
      this.composeError = "";
      this.composeRepo = this.pickSmartRepo(composeReq.repo ?? null);
      cx.timer.after(40, () => this.titleInput.focus());
    }

    const t = theme();
    const repos = withRequestRepos(this.repos ?? [], this.requests);
    const shownRepos =
      this.repoFilter && repos.some((r) => r.repo === this.repoFilter)
        ? repos.filter((r) => r.repo === this.repoFilter)
        : repos;
    const multiRepo = repos.length > 1;
    const liveTerminals = new Set(terminals().map((term) => term.address).filter(Boolean));
    const expandSettledDefault = layoutOptions().settled_orders === true;

    const blockedItems = [];
    const readyItems = [];
    for (const repoObj of shownRepos) {
      for (const order of repoObj.orders) {
        if (isBlocked(order)) blockedItems.push({ order, repoObj });
        else if (isReady(order)) readyItems.push({ order, repoObj });
      }
    }
    const needsYou = [...blockedItems, ...readyItems];
    const repoStrip = this.renderRepoStrip(repos, t);

    let emptyNote = null;
    if (!this.repos && !this.error) emptyNote = "Loading factory roster…";
    else if (this.repos && !repos.length) emptyNote = "No factory repositories registered yet.";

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
          .child(this.renderHeader(repos, t))
          .when(this.composing, (el) => el.child(this.renderComposer(repos, t)))
          .when(Boolean(repoStrip), (el) => el.child(repoStrip))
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
          .child(
            v_flex()
              .id("churn-carbon-scroll")
              .flex_1()
              .min_h(0)
              .overflow_y_scrollbar()
              .p(12)
              .gap(16)
              .when(Boolean(emptyNote), (el) =>
                el.child(div().text_color(t.muted).child(emptyNote)),
              )
              .when(needsYou.length > 0, (el) =>
                el.child(
                  v_flex()
                    .gap(8)
                    .child(
                      h_flex()
                        .gap(6)
                        .items_center()
                        .child(
                          div()
                            .text_size(11)
                            .font_semibold()
                            .text_color(blockedItems.length > 0 ? t.blocked : t.done)
                            .child("NEEDS YOU"),
                        )
                        .child(
                          div()
                            .px(5)
                            .rounded(4)
                            .bg(blockedItems.length > 0 ? `${t.blocked}22` : `${t.done}22`)
                            .text_size(10.5)
                            .font_semibold()
                            .text_color(blockedItems.length > 0 ? t.blocked : t.done)
                            .child(String(needsYou.length)),
                        ),
                    )
                    .children(
                      needsYou.map(({ order, repoObj }) =>
                        needsYouCard(this, order, repoObj, multiRepo, t, liveTerminals),
                      ),
                    ),
                ),
              )
              .children(
                shownRepos.map((repoObj) =>
                  this.renderRepoGroup(repoObj, t, liveTerminals, expandSettledDefault),
                ),
              ),
          ),
      );
  }
}
