// Factory work orders, tasks, proofs, and attempts by repository, from `sf roster --json`.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, readTextFile, watchFolder, theme, props, run, openOverlay, closeOverlay, checking, notify, setBadge, shared } from "herdr";

// The shell reads the environment, which a mod cannot.
const STATE = 'state="${SF_STATE_DIR:-$HOME/.local/state/software-factories}"';
const PRINT_STATE = `${STATE}; printf %s "$state"`;
const ROSTER = `${STATE}; "\${SF_COMMAND:-$state/bin/sf}" roster --json`;

const ORDER_COLOR = { blocked: "blocked", merged: "done", cancelled: "muted" };
const TASK_COLOR = { waiting: "muted", running: "working", passed: "done", failed: "blocked" };
const RESULT_COLOR = {
  running: "working",
  reported: "done",
  no_report: "blocked",
  over_minutes: "blocked",
  over_diff: "blocked",
  lost: "blocked",
  not_started: "blocked",
};

const two = (n) => String(n).padStart(2, "0");

function ended(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const day = d.toDateString() === new Date().toDateString() ? "" : `${d.getMonth() + 1}/${d.getDate()} `;
  return `ended ${day}${two(d.getHours())}:${two(d.getMinutes())}`;
}

function errorLine({ code, stderr }) {
  const lines = stderr.trim().split("\n");
  return lines.find((line) => /error|not found|no such file|denied|unknown/i.test(line)) ?? (lines.at(-1) || `exit ${code}`);
}

export default class FactoryRoster extends View {
  init(_props, cx) {
    this.repos = null;
    this.error = null;
    this.output = null;
    // Attempt id or proof log -> its lines, for the rows that are open.
    this.expanded = new Map();
    this.stale = false;
    this.watching = false;
    this.loading = false;
    this.readAt = 0;
    this.sent = shared("sf.sent");
    // The orders the last read found blocked; undefined before the first read.
    this.blocked = undefined;
    if (checking()) return;
    this.refresh(cx);
    this.watch(cx);
    // The only clock: no refresh comes sooner than 10 seconds after the one before.
    cx.timer.every(10_000, (cx) => {
      const minute = this.running() && Date.now() - this.readAt >= 59_000;
      if (this.stale || !this.watching || minute) this.refresh(cx);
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

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    this.stale = false;
    this.readAt = Date.now();
    cx.spawn(async (cx) => {
      let { repos, output, error } = this;
      try {
        const r = await exec("sh", ["-c", ROSTER], { timeout: 9000 });
        if (r.code !== 0) throw new Error(errorLine(r));
        if (r.stdout !== output) {
          repos = JSON.parse(r.stdout).repos;
          this.announce(repos);
        }
        output = r.stdout;
        error = null;
      } catch (e) {
        error = `Cannot read the roster: ${e.message ?? e}`;
      }
      const changed = output !== this.output || error !== this.error;
      Object.assign(this, { repos, output, error, loading: false });
      // Elapsed minutes move on even when the roster does not.
      if (changed || this.running()) cx.notify();
    });
  }

  announce(repos) {
    const blocked = new Map(
      repos.flatMap((repo) => repo.orders.filter((o) => o.state === "blocked").map((o) => [`${repo.repo} ${o.order}`, o])),
    );
    if (this.blocked) {
      for (const [key, order] of blocked) {
        if (!this.blocked.has(key)) notify({ title: `Blocked: ${order.title || order.slug}`, body: order.reason ?? "", level: "warning" });
      }
    }
    if (blocked.size !== this.blocked?.size) setBadge(blocked.size ? String(blocked.size) : null);
    this.blocked = new Set(blocked.keys());
  }

  newOrder() {
    openOverlay({ mod: "sf-intake", kind: "dialog", modal: true, width: 560, height: 520 });
  }

  reply(order) {
    const props = { order: order.order, title: order.title || order.slug };
    openOverlay({ mod: "sf-intake", kind: "dialog", modal: true, width: 520, height: 260, props });
  }

  button(id, label, color, t, action) {
    return div().id(id).px(8).rounded(6).border(1).border_color(color).text_color(color).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(action).child(label);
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

  block(lines, t, truncate) {
    return v_flex()
      .mx(8)
      .p(8)
      .rounded(6)
      .bg(t.background)
      .text_size(11)
      .text_color(t.muted)
      .children(lines.map((line) => div().when(truncate, (el) => el.truncate()).child(line || " ")));
  }

  proof(proof, id, t) {
    const passed = proof.passed && !proof.timedOut;
    const mark = h_flex()
      .id(`proof-${id}-${proof.name}`)
      .gap(4)
      .px(4)
      .rounded(4)
      .text_color(passed ? t.done : t.blocked)
      .child(passed ? "✓" : "✗")
      .child(proof.name);
    if (passed) return mark;
    const key = `${proof.logPath} ${proof.ranAt}`;
    return mark
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.toggle(key, () => this.logTail(proof.logPath), cx));
  }

  attempt(a, repo, t) {
    const running = a.result === "running";
    const key = `${repo} ${a.attempt}`;
    const time = running
      ? `${Math.max(0, Math.floor((Date.now() - Date.parse(a.startedAt)) / 60_000))} of ${a.minutes} min`
      : ended(a.endedAt);
    const row = h_flex()
      .id(`attempt-${key}`)
      .gap(10)
      .pl(24)
      .pr(8)
      .py(3)
      .rounded(6)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        if (running) this.peek(a.terminal);
        else this.toggle(key, () => (a.summary ?? "(no summary)").split("\n"), cx);
      })
      .child(div().w(100).text_color(t[RESULT_COLOR[a.result]] ?? t.muted).child(a.result))
      .child(div().w(100).truncate().text_color(t.foreground).child(a.outcome ?? ""))
      .child(div().flex_1().text_color(t.muted).child(time));
    const summary = !running && this.expanded.get(key);
    if (!summary) return row;
    return v_flex().child(row).child(this.block(summary, t, false));
  }

  task(task, repo, order, t) {
    const id = `${repo}-${order.order}-${task.n}`;
    const attempts = [...task.attempts].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    const logs = task.proofs.map((p) => this.expanded.get(`${p.logPath} ${p.ranAt}`)).filter(Boolean);
    return v_flex()
      .gap(2)
      .child(
        h_flex()
          .flex_wrap()
          .gap(10)
          .px(8)
          .child(div().text_color(t.foreground).child(task.role))
          .child(div().text_color(t[TASK_COLOR[task.state]] ?? t.muted).child(task.state))
          .children(task.proofs.map((proof) => this.proof(proof, id, t))),
      )
      .children(logs.map((lines) => this.block(lines, t, true)))
      .children(attempts.map((a) => this.attempt(a, repo, t)));
  }

  order(order, repo, t) {
    const open = order.state === "open";
    const color = t[ORDER_COLOR[order.state]] ?? t.muted;
    return v_flex()
      .gap(4)
      .child(
        h_flex()
          .gap(10)
          .px(8)
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).font_medium().child(order.title || order.slug))
          .child(div().text_color(t.dim).child(order.branch))
          .when(!open, (el) => el.child(div().text_color(color).child(order.state)))
          .child(
            this.button(`reply-${repo}-${order.order}`, "Reply", order.state === "blocked" ? color : t.dim, t, () => this.reply(order)),
          ),
      )
      .when(order.state === "blocked" && !!order.reason, (el) => el.child(div().px(8).text_color(color).child(order.reason)))
      .children(order.tasks.map((task) => this.task(task, repo, order, t)));
  }

  render(cx) {
    const sent = shared("sf.sent");
    if (sent !== this.sent) {
      this.sent = sent;
      // A read already under way may predate the order, so the timer reads once more.
      this.refresh(cx);
      this.stale = true;
    }
    const t = theme();
    const repos = (this.repos ?? []).filter((repo) => repo.orders.length);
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
          .child(this.button("new-order", "New work order", t.foreground, t, () => this.newOrder())),
      )
      .when(!!this.error, (el) => el.child(div().truncate().text_color(t.blocked).child(this.error)))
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
                .children(repo.orders.map((order) => this.order(order, repo.repo, t))),
            ),
          ),
      );
  }
}
