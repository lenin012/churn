// An order opened in place. `view` is the ChurnStudio copy that draws them.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { readTextFile, run } from "herdr";
import { openItem } from "./attention-view.js";
import * as C from "./controls.js";
import { accentButton, ago, icon, marked, MONO, path, press, raisedButton, text, tint } from "./ui.js";
import { asSentence, checksOf, currentStation, explain, featureOf, stagesOf } from "./work.js";

const STATION_NAMES = { request: "Request", plan: "Plan", build: "Build", review: "Review", test: "Test", gate: "Gate" };
const TASK_TONE = { waiting: "muted", running: "working", passed: "done", failed: "blocked" };
const RESULT_TONE = {
  running: "working",
  reported: "done",
  no_report: "blocked",
  over_minutes: "blocked",
  over_diff: "blocked",
  lost: "blocked",
  not_started: "blocked",
  stopped: "muted",
};

// The last lines of a log that show before "Show more".
const SHOWN = 8;
const two = (n) => String(n).padStart(2, "0");

function when(iso) {
  const d = new Date(iso ?? "");
  if (Number.isNaN(d.getTime())) return "";
  const day = d.toDateString() === new Date().toDateString() ? "" : `${d.getMonth() + 1}/${d.getDate()} `;
  return `${day}${two(d.getHours())}:${two(d.getMinutes())}`;
}

const MARKS = {
  done: ["check-circle", "done"],
  running: ["loader", "working"],
  failed: ["x-circle", "ansi1"],
  waiting: ["alert", "blocked"],
  ahead: ["clock", "muted"],
  none: ["clock", "muted"],
};
const LEADS = { Merge: "Waits for your merge", Approve: "Patch to approve", Release: "Hold cannot end", "Start new work": "Reply unread" };

const panel = (t) => div().flex().flex_col().min_w(0).rounded(9).border(1).border_color(t.border).bg(t.canvas).p(14).gap(8);
const panelTitle = (title) => div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(title);
const mono = (value, color) => text(value, 12, color).font_family(MONO).min_w(0).truncate();

function notice(view, t, order, item, check, width, cx) {
  const at = STATION_NAMES[currentStation(order)];
  const lead = item && (LEADS[item.action] ?? (at ? `Blocked at ${at}` : "Blocked"));
  const reason = item && order.reason;
  const why = reason ? asSentence(reason) : explain(order);
  // Only while the log holds more than shows: else the press would change nothing.
  const more = check && !view.unfolded.has(`log ${order.order}`) && logOf(view, check, cx)?.length > SHOWN;
  const buttons = [
    more && raisedButton(t, `read-${order.order}`, "Read failed check", (cx) => {
      view.unfolded.add(`log ${order.order}`);
      cx.notify();
    }, { icon: path("file") }),
    item && accentButton(t, `notice-${item.key}`, item.action, (cx) => openItem(view, item, cx)).h(28),
  ].filter(Boolean);
  // With little room the buttons go under the reason.
  const slim = width < 520;
  const reasonRow = h_flex().flex_1().min_w(0).gap(12).items_center()
    .child(icon(item ? "alert" : "clock", 16, item ? t.blocked : t.muted))
    .child(v_flex().flex_1().min_w(0).line_height(1.45)
      .when(Boolean(lead), (el) => el.child(div().text_size(13).font_semibold().child(`${lead}.`)))
      .child(div().whitespace_normal().text_size(13).child(why)));
  return h_flex().flex_none().gap(12).px(14).py(10).items_center().rounded(9).border(1)
    .border_color(item ? tint(t.blocked, "66") : t.border)
    .bg(item ? tint(t.blocked, "17") : t.raised)
    .when(slim, (el) => el.flex_col().items_start().gap(8))
    .child(slim ? reasonRow.flex_none().w_full() : reasonRow)
    .when(buttons.length > 0, (el) => el.child(h_flex().flex_none().gap(8).children(buttons)));
}

function stageLine(t, order, width) {
  const tight = width < 820;
  const stages = stagesOf(order).map(({ station, state, note }) => {
    const [name, tone] = MARKS[state];
    return h_flex().flex_none().gap(8).items_center()
      .child(icon(name, 17, t[tone] ?? t.muted))
      .child(v_flex()
        .child(text(STATION_NAMES[station], 12.5).font_semibold())
        .child(text(note, 12, state === "failed" ? t.ansi1 : t.muted)));
  });
  const box = div().flex().flex_none().px(14).py(9).rounded(9).border(1).border_color(t.border);
  // With little room, two rows of three.
  if (width < 520) {
    return box.flex_col().gap(8).children([0, 3].map((from) => h_flex().gap(8)
      .children(stages.slice(from, from + 3).map((stage) => div().flex_1().min_w(0).child(stage)))));
  }
  return box.gap(tight ? 8 : 12).items_center()
    .when(tight, (el) => el.flex_wrap())
    .children(stages.flatMap((stage, i) =>
      (i && !tight ? [div().flex_1().min_w(8).h(1).bg(t.input), stage] : [stage])));
}

function checkRows(view, t, order, checks, picked) {
  return panel(t)
    .child(h_flex().flex_none().h(28).child(panelTitle("Checks")))
    .when(!checks.length, (el) => el.child(text("No check has run.", 12, t.muted)))
    .children(checks.map((check) => {
      const result = check.ok ? "Passed" : check.timedOut ? "Timed out" : "Failed";
      const note = check.runs > 1 && !check.ok ? `${result} · ${check.failures} of ${check.runs}` : `${result} · ${when(check.ranAt)}`;
      const row = press(`check-${order.order}-${check.name}`, `${check.name}, ${result}`, (_e, cx) => {
        if (check.ok) return;
        view.checks.set(order.order, check.name);
        cx.notify();
      }).w_full().h(26).px(4).gap(9).rounded(6)
        .when(picked?.name === check.name, (el) => el.bg(t.surface));
      if (!check.ok) row.hover((s) => s.bg(t.hover));
      return row
        .child(icon(check.ok ? "check-circle" : "x-circle", 14, check.ok ? t.done : t.ansi1))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_family(MONO).font_medium().child(check.name))
        .child(text(note, 12, check.ok ? t.muted : t.ansi1));
    }));
}

// Read after the first draw: a task started in render must wait before it may notify.
function tailOf(view, path, key, cx) {
  if (!view.tails.has(key)) {
    view.tails.set(key, null);
    cx.spawn(async (cx) => {
      await cx.sleep(0);
      view.tails.set(key, await logTail(path));
      cx.notify();
    });
  }
  return view.tails.get(key);
}

const logOf = (view, check, cx) => tailOf(view, check.logPath, `${check.logPath} ${check.ranAt}`, cx);

function logPanel(view, t, order, check, cx) {
  const all = logOf(view, check, cx);
  const key = `log ${order.order}`;
  const full = view.unfolded.has(key);
  const lines = all ? all.slice(full ? 0 : -SHOWN) : ["Reading the log…"];
  return panel(t)
    .child(h_flex().flex_none().h(28).gap(8).items_center()
      .child(panelTitle(`${check.name} · ${check.commit}`))
      .when((all?.length ?? 0) > SHOWN, (el) => el.child(C.tool(t, `log-${order.order}`, full ? "Show less" : "Show more", (cx) => {
        if (!view.unfolded.delete(key)) view.unfolded.add(key);
        cx.notify();
      }))))
    .child(v_flex().flex_none().p(10).rounded(8).bg(t.background).line_height(1.55)
      .children(lines.map((line) => div().truncate().text_size(12).font_family(MONO)
        .when(/\b(fail|error)\b|✗/i.test(line), (el) => el.text_color(t.ansi1))
        .when(/^\s+at /.test(line), (el) => el.text_color(t.muted))
        .child(line || " "))));
}

function reportPanel(t, order, attempt) {
  return panel(t)
    .child(h_flex().flex_none().h(28).child(panelTitle("Last report")))
    .child(div().flex_none().max_h(130).overflow_hidden().whitespace_normal().line_height(1.45).text_size(13)
      .child(marked(`report-${order.order}`, attempt.summary)));
}

function detailsPanel(view, t, project, order, attempts, live) {
  const last = attempts.at(-1);
  const role = last && order.tasks.find((task) => task.attempts.includes(last))?.role;
  const terminal = attempts.findLast((a) => a.terminal && live.has(a.terminal))?.terminal;
  const fact = (label, value, more) =>
    h_flex().flex_none().h(24).gap(8).items_center()
      .child(div().flex_none().w(86).text_size(12).text_color(t.muted).child(label))
      .child(value)
      .when(Boolean(more), (el) => el.child(more));
  const plain = (value) => div().flex_1().min_w(0).truncate().text_size(12.5).child(value);
  const feature = featureOf(order, project);
  return panel(t)
    .child(h_flex().flex_none().h(28).gap(8).items_center()
      .child(panelTitle("Details"))
      .when(Boolean(terminal), (el) => el.child(raisedButton(t, `terminal-${order.order}`, "View worker's terminal",
        () => run("terminal.peek", { terminal }), { icon: path("terminal") }))))
    .when(Boolean(order.branch), (el) => el.child(fact("Branch", mono(order.branch, t.foreground).flex_shrink(1),
      C.icon(t, `copy-${order.order}`, path("copy"), "Copy the branch name",
        (cx) => cx.write_to_clipboard(order.branch), { place: "row" }))))
    .when(Boolean(feature), (el) => el.child(fact("Feature", plain(feature))))
    .when(attempts.length > 0, (el) => el.child(fact("Attempts",
      plain(`${attempts.length}, the last started ${when(last.startedAt)}`))))
    .when(Boolean(order.updatedAt), (el) => el.child(fact("Last activity", plain(ago(order.updatedAt)))))
    .when(Boolean(last), (el) => el.child(fact("Worker", mono([role, last.terminal].filter(Boolean).join(" · "), t.foreground))));
}

// An order opened in place. `item`: what it needs from the owner, or null.
export function details(view, t, project, order, id, live, item, cx, width = view.panelWidth ?? 1000) {
  const checks = checksOf(order);
  const picked = checks.find((c) => !c.ok && c.name === view.checks.get(order.order)) ?? checks.find((c) => !c.ok);
  const attempts = order.tasks.flatMap((task) => task.attempts).toSorted((a, b) => a.startedAt.localeCompare(b.startedAt));
  const report = !picked && attempts.findLast((attempt) => attempt.summary);
  const stacked = width < 820;
  const key = `history ${order.order}`;
  const history = view.unfolded.has(key);
  const column = (child, grow) => (stacked ? child : child.flex_1().flex_basis(0).flex_grow(grow));

  return v_flex().flex_none().p(14).gap(10).border_t(1).border_color(t.border)
    .child(notice(view, t, order, item, picked, width, cx))
    .child(stageLine(t, order, width))
    .child(div().flex().flex_none().gap(10)
      .when(stacked, (el) => el.flex_col())
      .child(column(checkRows(view, t, order, checks, picked), 27))
      .when(Boolean(picked), (el) => el.child(column(logPanel(view, t, order, picked, cx), 34)))
      .when(Boolean(report), (el) => el.child(column(reportPanel(t, order, report), 34)))
      .child(column(detailsPanel(view, t, project, order, attempts, live), 37)))
    .when(order.tasks.length > 0, (el) => el
      .child(press(`history-${order.order}`, `${history ? "Hide" : "Show"} tasks and attempts`, (_e, cx) => {
        if (!view.unfolded.delete(key)) view.unfolded.add(key);
        cx.notify();
      }).self_start().h(24).px(6).gap(8).rounded(6).hover((s) => s.bg(t.hover))
        .child(icon(history ? "chevron-down" : "chevron-right", 14, t.muted))
        .child(text(`Tasks and attempts (${order.tasks.length})`, 12.5, t.muted).font_semibold()))
      .when(history, (body) => body.child(panel(t)
        .children(order.tasks.map((task, i) => taskBlock(view, t, task, `${id} ${task.n ?? i + 1}`, live))))));
}

function taskBlock(view, t, task, id, live) {
  const attempts = [...task.attempts].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return v_flex().flex_none().gap(4).pt(4)
    .child(h_flex().gap(8)
      .child(div().flex_1().min_w(0).truncate().font_semibold().child(task.title || task.role))
      .when(Boolean(task.title), (el) => el.child(div().flex_none().text_color(t.muted).child(task.role)))
      .child(div().flex_none().text_color(t[TASK_TONE[task.state]] ?? t.muted).child(task.state)))
    .children(attempts.map((attempt) => attemptBlock(view, t, attempt, `${id} ${attempt.attempt}`, live)))
    .children((task.proofs ?? []).map((proof) => proofBlock(view, t, proof, `${id} ${proof.name} ${proof.ranAt}`)));
}

function attemptBlock(view, t, attempt, id, live) {
  const running = attempt.result === "running";
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(attempt.startedAt)) / 60_000));
  const time = running ? `${minutes} of ${attempt.minutes} min` : when(attempt.endedAt);
  const facts = [
    attempt.stoppedBy ? `stopped by ${attempt.stoppedBy}` : attempt.outcome,
    attempt.changedLines != null && `±${attempt.changedLines}`,
    attempt.headCommit,
  ].filter(Boolean).join(" · ");
  const summaryKey = `summary ${id}`;
  const open = view.summaries.has(summaryKey);
  return v_flex().flex_none().gap(4)
    .child(h_flex().px(8).gap(8).items_center()
      .child(div().flex_none().text_color(t[RESULT_TONE[attempt.result]] ?? t.muted).child(attempt.result))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(facts))
      .child(div().flex_none().text_color(running && minutes > attempt.minutes ? t.blocked : t.muted).child(time))
      .when(Boolean(attempt.terminal) && live.has(attempt.terminal), (el) => el.child(view
        .row(t, `studio-peek-${id}`, `Peek at terminal ${attempt.terminal}`, false, () =>
          run("terminal.peek", { terminal: attempt.terminal }))
        .flex_none()
        .child("Peek"))))
    .when(Boolean(attempt.summary), (el) => el.child(view
      .row(t, `studio-summary-${id}`, `${open ? "Hide" : "Show"} summary`, false, (_e, cx) => {
        if (!view.summaries.delete(summaryKey)) view.summaries.add(summaryKey);
        cx.notify();
      })
      .child(div().flex_1().min_w(0).text_color(t.muted)
        .when(open, (text) => text.whitespace_normal().child(attempt.summary))
        .when(!open, (text) => text.truncate().child(`Summary: ${attempt.summary.split("\n")[0]}`)))));
}

async function logTail(path) {
  try {
    const text = await readTextFile(path);
    if (text === null) return [`(no log at ${path})`];
    return text.trimEnd().split("\n").slice(-30);
  } catch (e) {
    return [`Cannot read ${path}: ${e.message ?? e}`];
  }
}

function proofBlock(view, t, proof, id) {
  const passed = proof.passed && !proof.timedOut;
  const label = `${proof.name}${proof.timedOut ? " (timeout)" : ""}`;
  const mark = (color) => h_flex().gap(6).items_center()
    .child(icon(passed ? "check-circle" : "x-circle", 14, color))
    .child(div().text_color(color).child(label));
  if (passed) return mark(t.done).flex_none().px(8);
  const lines = view.logs.get(id);
  return v_flex().flex_none().gap(4)
    .child(view
      .row(t, `studio-proof-${id}`, `${proof.name} failed, ${lines ? "hide" : "show"} the last lines of its log`, false, (_e, cx) => {
        if (view.logs.delete(id)) {
          cx.notify();
          return;
        }
        cx.spawn(async (cx) => {
          view.logs.set(id, await logTail(proof.logPath));
          cx.notify();
        });
      })
      .child(mark(t.blocked).child(icon(lines ? "chevron-up" : "chevron-down", 14, t.muted))))
    .when(Boolean(lines), (el) => el.child(v_flex().flex_none().p(8).rounded(8).bg(t.surface)
      .border(1).border_color(t.border).text_color(t.muted)
      .children(lines.map((line) => div().truncate().child(line || " ")))));
}
