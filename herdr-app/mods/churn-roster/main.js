// Factory work orders, tasks, proofs, and attempts by repository, from `churn roster --json`, and the
// requests the curator is working on, from `churn curate list --json`.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, readTextFile, watchFolder, theme, props, run, openOverlay, closeOverlay, checking, notify, setBadge, shared, setShared } from "herdr";
import { fullCheckLines } from "./full-checks.js";
import { button, featureGroup, orderRow, requestRow } from "./rows.js";

// The shell reads the environment, which a mod cannot.
const STATE = 'state="${CHURN_STATE_DIR:-$HOME/.local/state/churn}"';
const PRINT_STATE = `${STATE}; printf %s "$state"`;
const CHURN = `${STATE}; "\${CHURN_COMMAND:-$state/bin/churn}"`;
const ROSTER = `${CHURN} roster --json`;
const REQUESTS = `${CHURN} curate list --json`;
const MERGE = `${CHURN} merge "$1"`;

const DAY = 24 * 60 * 60_000;

function errorLine({ code, stderr }) {
  const lines = stderr.trim().split("\n");
  return lines.find((line) => /error|not found|no such file|denied|unknown/i.test(line)) ?? (lines.at(-1) || `exit ${code}`);
}

export default class FactoryRoster extends View {
  init(_props, cx) {
    this.repos = null;
    this.fullChecks = [];
    this.error = null;
    this.output = null;
    // The requests with a curator run under way.
    this.requests = [];
    this.requestsOutput = null;
    this.requestsError = null;
    // Attempt id or proof log -> its lines, for the rows that are open.
    this.expanded = new Map();
    // By "<repo> <order id>": the lines of refused merges.
    this.refused = new Map();
    // Repositories whose older merged orders are shown.
    this.openMerged = new Set();
    this.stale = false;
    this.watching = false;
    this.loading = false;
    this.readAt = 0;
    this.sent = shared("churn.sent");
    // The orders the last read found blocked; undefined before the first read.
    this.blocked = undefined;
    if (checking()) return;
    this.refresh(cx);
    this.watch(cx);
    // The only clock: no refresh comes sooner than 10 seconds after the one before,
    // or 5 while a foreman runs, a merge is under way, or the curator runs.
    cx.timer.every(1000, (cx) => {
      const age = Date.now() - this.readAt;
      const counting = this.waiting() || this.merging() || this.requests.length > 0;
      // The row counts the seconds. A killed foreman run, merge or curator run changes no file, so only a re-read ends its count.
      if (counting) cx.notify();
      // An allowance hold can end with no file changed, so it is read again like running work.
      const due = counting || this.stale || !this.watching || ((this.running() || this.allowanceHeld()) && age >= 59_000);
      if (due && age >= (counting ? 5_000 : 10_000)) this.refresh(cx);
    });
  }

  watch(cx) {
    cx.spawn(async (cx) => {
      try {
        const dir = (await exec("sh", ["-c", PRINT_STATE])).stdout;
        for (;;) {
          const pending = watchFolder(dir);
          this.watching = true;
          const changed = await pending;
          // Reading the database rewrites its -shm file, which is not a change.
          if (changed.some((path) => !path.endsWith("-shm"))) this.stale = true;
        }
      } catch {
        // Without a watch, the timer reads every 10 seconds.
        this.watching = false;
      }
    });
  }

  running() {
    return this.repos?.some((repo) => repo.running > 0);
  }

  allowanceHeld() {
    return this.repos?.some((repo) => repo.orders.some((order) => order.allowanceHold));
  }

  waiting() {
    return this.repos?.some((repo) => repo.orders.some((order) => order.foreman));
  }

  merging() {
    return this.repos?.some((repo) => repo.orders.some((order) => order.merge));
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    this.stale = false;
    this.readAt = Date.now();
    cx.spawn(async (cx) => {
      let { repos, fullChecks, output, error, requests, requestsOutput, requestsError } = this;
      const readRoster = async () => {
        try {
          const r = await exec("sh", ["-c", ROSTER], { timeout: 9000 });
          if (r.code !== 0) throw new Error(errorLine(r));
          if (r.stdout !== output) {
            const roster = JSON.parse(r.stdout);
            repos = roster.repos;
            fullChecks = roster.fullChecks ?? [];
            this.announce(repos);
            this.settle(repos);
          }
          output = r.stdout;
          error = null;
        } catch (e) {
          error = `Cannot read the roster: ${e.message ?? e}`;
        }
      };
      const readRequests = async () => {
        try {
          const r = await exec("sh", ["-c", REQUESTS], { timeout: 9000 });
          if (r.code !== 0) throw new Error(errorLine(r));
          if (r.stdout !== requestsOutput) {
            requests = JSON.parse(r.stdout).requests.filter((request) => request.state === "running");
          }
          requestsOutput = r.stdout;
          requestsError = null;
        } catch (e) {
          requestsError = `Cannot read the requests: ${e.message ?? e}`;
        }
      };
      await Promise.all([readRoster(), readRequests()]);
      const changed =
        output !== this.output ||
        error !== this.error ||
        requestsOutput !== this.requestsOutput ||
        requestsError !== this.requestsError;
      Object.assign(this, { repos, fullChecks, output, error, requests, requestsOutput, requestsError, loading: false });
      // Elapsed minutes move on even when the roster does not.
      if (changed || this.running()) cx.notify();
    });
  }

  announce(repos) {
    const blocked = new Map(
      // A held order waits for the owner already, by their own choice.
      repos.flatMap((repo) =>
        repo.orders.filter((o) => o.state === "blocked" && !o.hold).map((o) => [`${repo.repo} ${o.order}`, o]),
      ),
    );
    if (this.blocked) {
      for (const [key, order] of blocked) {
        if (!this.blocked.has(key)) notify({ title: `Blocked: ${order.title || order.slug}`, body: order.reason ?? "", level: "warning" });
      }
    }
    if (blocked.size !== this.blocked?.size) setBadge(blocked.size ? String(blocked.size) : null);
    this.blocked = new Set(blocked.keys());
  }

  // A refusal is over when the order merges, or when the merge that was under way ends.
  settle(repos) {
    const underWay = new Set(
      this.repos?.flatMap((repo) => repo.orders.filter((o) => o.merge).map((o) => `${repo.repo} ${o.order}`)),
    );
    for (const repo of repos) {
      for (const o of repo.orders) {
        const key = `${repo.repo} ${o.order}`;
        if (o.state === "merged" || (underWay.has(key) && !o.merge)) this.refused.delete(key);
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
      this.refresh(cx);
      cx.notify();
    });
  }

  newOrder() {
    openOverlay({ mod: "churn-intake", kind: "dialog", modal: true, width: 560, height: 520 });
  }

  reply(order) {
    const props = { order: order.order, title: order.title || order.slug };
    openOverlay({ mod: "churn-intake", kind: "dialog", modal: true, width: 520, height: 260, props });
  }

  peek(terminal) {
    if (props()?.overlay) closeOverlay(props().overlay);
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

  async logTail(path) {
    try {
      const text = await readTextFile(path);
      if (text === null) return [`(no log at ${path})`];
      return text.trimEnd().split("\n").slice(-30);
    } catch (e) {
      return [`Cannot read ${path}: ${e.message ?? e}`];
    }
  }

  fullCheckRows(repo, t) {
    const entry = this.fullChecks.find((checked) => checked.repo === repo.repo);
    if (!entry) return [];
    return [
      v_flex()
        .gap(2)
        .child(div().text_color(t.foreground).child("Full checks"))
        .children(fullCheckLines(entry).map((line) => div().text_color(t.muted).child(line))),
    ];
  }

  repoRows(repo, t) {
    // A feature shows as one group, where the order that lands it would be. Its slices show only inside it.
    const features = repo.features ?? [];
    const byId = new Map(repo.orders.map((o) => [o.order, o]));
    const groups = new Map(features.map((f) => [f.order, f]));
    const slices = new Set(features.flatMap((f) => f.slices.map((s) => s.order)));
    const row = (o) => {
      const feature = groups.get(o.order);
      if (!feature) return orderRow(this, o, repo.repo, t);
      const nested = [...feature.slices.map((s) => byId.get(s.order)), o].filter(Boolean);
      return featureGroup(feature, nested.map((n) => orderRow(this, n, repo.repo, t)), t);
    };
    const top = repo.orders.filter((o) => !slices.has(o.order));
    const old = top.filter((o) => o.state === "merged" && Date.now() - Date.parse(o.updatedAt) > DAY);
    const rows = top.filter((o) => !old.includes(o)).map(row);
    if (!old.length) return rows;
    const open = this.openMerged.has(repo.repo);
    const fold = div()
      .id(`merged-${repo.repo}`)
      .px(8)
      .rounded(6)
      .cursor_pointer()
      .text_color(t.muted)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        if (!this.openMerged.delete(repo.repo)) this.openMerged.add(repo.repo);
        cx.notify();
      })
      .child(`${old.length} merged`);
    return [...rows, fold, ...(open ? old.map(row) : [])];
  }

  render(cx) {
    const sent = shared("churn.sent");
    if (sent !== this.sent) {
      this.sent = sent;
      // Tells the dialog that a roster is on screen, so that it does not open another.
      cx.spawn(async () => setShared("churn.seen", sent));
      // A read already under way may predate the order, so the timer reads once more.
      this.refresh(cx);
      this.stale = true;
    }
    const t = theme();
    const repos = (this.repos ?? []).filter((repo) => repo.orders.length);
    for (const { repo, name } of this.requests) {
      if (!repos.some((r) => r.repo === repo)) repos.push({ repo, name, running: 0, orders: [] });
    }
    for (const { repo } of this.fullChecks) {
      if (!repos.some((r) => r.repo === repo)) repos.push({ repo, name: repo.split("/").at(-1), running: 0, orders: [] });
    }
    let note = null;
    if (!this.repos) note = this.error ? null : "Loading...";
    else if (!repos.length) note = "No factory work yet. Hand some in with New work order.";
    return v_flex()
      .size_full()
      .min_h(0)
      .p(18)
      .gap(14)
      .bg(t.popover)
      .text_size(12)
      .child(
        h_flex()
          .items_center()
          .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Factory roster"))
          .child(button("new-order", "New work order", t.foreground, t, () => this.newOrder())),
      )
      .when(!!this.error, (el) => el.child(div().truncate().text_color(t.blocked).child(this.error)))
      .when(!!this.requestsError, (el) => el.child(div().truncate().text_color(t.blocked).child(this.requestsError)))
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(16)
          .children(note ? [div().text_color(t.muted).child(note)] : [])
          .children(
            repos.map((repo) =>
              v_flex()
                .gap(12)
                .child(
                  h_flex()
                    .gap(10)
                    .child(div().text_size(13).font_semibold().text_color(t.foreground).child(repo.name))
                    .child(div().text_color(t.dim).child(`${repo.running} running`)),
                )
                .children(this.fullCheckRows(repo, t))
                .children(this.requests.filter((r) => r.repo === repo.repo).map((r) => requestRow(r, t)))
                .children(this.repoRows(repo, t)),
            ),
          ),
      );
  }
}
