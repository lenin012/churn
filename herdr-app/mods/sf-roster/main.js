// Factory workers by repository and work order, from the sf.* labels on their terminals.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, hc, run, theme, props, closeOverlay, checking, window } from "herdr";

// `hc ls --json` and hc() leave labels out; the protocol's terminal.list carries them.
const LIST = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "terminal.list", params: { all: true } });

const RESULT_COLOR = { running: "working", reported: "done", no_report: "blocked", over_minutes: "blocked", over_diff: "blocked" };

const two = (n) => String(n).padStart(2, "0");

function ended(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const day = d.toDateString() === new Date().toDateString() ? "" : `${d.getMonth() + 1}/${d.getDate()} `;
  return `ended ${day}${two(d.getHours())}:${two(d.getMinutes())}`;
}

function group(items, key) {
  const groups = new Map();
  for (const item of items) {
    if (!groups.has(key(item))) groups.set(key(item), []);
    groups.get(key(item)).push(item);
  }
  return [...groups];
}

const isRunning = (a) => a.labels["sf.result"] === "running" && a.state === "live";

export default class FactoryRoster extends View {
  init(_props, cx) {
    this.attempts = null;
    this.error = null;
    this.tail = null;
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(10_000, (cx) => {
      if (window()?.visible) this.refresh(cx);
    });
    cx.timer.every(60_000, (cx) => {
      if (window()?.visible && this.attempts?.some(isRunning)) cx.notify();
    });
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      let attempts = this.attempts;
      let error = null;
      try {
        const r = await exec("sh", ["-c", 'printf "%s\\n" "$1" | hc connect', "sh", LIST], { timeout: 9000 });
        const reply = JSON.parse(r.stdout.split("\n")[0]);
        attempts = reply.result.terminals
          .filter((t) => t.labels?.["sf.order"])
          .map(({ address, state, finished_ms, labels }) => ({ address, state, finished_ms, labels }))
          .sort((a, b) => Date.parse(b.labels["sf.started"]) - Date.parse(a.labels["sf.started"]));
      } catch (e) {
        error = `Cannot list terminals: ${e.message ?? e}`;
      }
      if (error === this.error && JSON.stringify(attempts) === JSON.stringify(this.attempts)) return;
      this.attempts = attempts;
      this.error = error;
      cx.notify();
    });
  }

  open(attempt, cx) {
    const { address, state } = attempt;
    if (state === "live") {
      if (props()?.overlay) closeOverlay(props().overlay);
      run("terminal.peek", { terminal: address });
      return;
    }
    if (this.tail?.address === address) {
      this.tail = null;
      cx.notify();
      return;
    }
    cx.spawn(async (cx) => {
      const r = await hc(["read", address, "--lines", "20"]);
      const text = (r.code === 0 ? r.stdout : r.stderr).trimEnd();
      this.tail = { address, lines: text ? text.split("\n").slice(-20) : ["(no output)"] };
      cx.notify();
    });
  }

  attemptRow(a, t) {
    const { labels } = a;
    const result = labels["sf.result"];
    // A dead terminal still labelled running never got its result written.
    const color = result === "running" && !isRunning(a) ? t.muted : (t[RESULT_COLOR[result]] ?? t.muted);
    const time = isRunning(a)
      ? `${Math.max(0, Math.floor((Date.now() - Date.parse(labels["sf.started"])) / 60_000))} of ${labels["sf.minutes"]} min`
      : ended(a.finished_ms);
    const row = h_flex()
      .id(`attempt-${a.address}`)
      .gap(10)
      .px(8)
      .py(4)
      .rounded(6)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.open(a, cx))
      .child(div().w(130).truncate().text_color(t.foreground).child(labels["sf.role"] ?? ""))
      .child(div().w(100).text_color(color).child(result ?? ""))
      .child(div().flex_1().text_color(t.muted).child(time));
    if (this.tail?.address !== a.address) return row;
    return v_flex()
      .child(row)
      .child(v_flex().mx(8).p(8).rounded(6).bg(t.background).text_size(11).text_color(t.muted)
        .children(this.tail.lines.map((line) => div().truncate().child(line || " "))));
  }

  order([slug, attempts], t) {
    const { labels } = attempts[0];
    return v_flex()
      .id(`order-${labels["sf.repo"]}-${slug}`)
      .gap(2)
      .child(
        h_flex()
          .gap(10)
          .px(8)
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).font_medium().child(labels["sf.title"] ?? slug))
          .child(div().text_color(t.dim).child(labels["sf.branch"] ?? "")),
      )
      .children(attempts.map((a) => this.attemptRow(a, t)));
  }

  render() {
    const t = theme();
    const repos = group(this.attempts ?? [], (a) => a.labels["sf.repo"] ?? "");
    let note = null;
    if (this.error) note = this.error;
    else if (!this.attempts) note = "Loading...";
    else if (!repos.length) note = "No factory workers. Start one with: sf start <role> --brief <file> --order <slug>";
    return v_flex()
      .size_full()
      .min_h(0)
      .p(18)
      .gap(14)
      .bg(t.popover)
      .text_size(12)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Factory roster"))
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(16)
          .children(note ? [div().text_color(t.muted).child(note)] : [])
          .children(
            repos.map(([repo, attempts]) =>
              v_flex()
                .gap(10)
                .child(
                  h_flex()
                    .gap(10)
                    .child(div().text_size(13).font_semibold().text_color(t.foreground).child(repo.split("/").filter(Boolean).pop() ?? "?"))
                    .child(div().text_color(t.dim).child(`${attempts.filter(isRunning).length} running`)),
                )
                .children(group(attempts, (a) => a.labels["sf.order"]).map((order) => this.order(order, t))),
            ),
          ),
      );
  }
}
