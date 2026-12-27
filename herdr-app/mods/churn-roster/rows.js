// The roster's rows. `view` is the FactoryRoster that holds their state and runs their actions.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";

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
  stopped: "muted",
};
const STOP_LINE = { hold: "owner hold", cancel: "cancelled" };

const two = (n) => String(n).padStart(2, "0");

// An open dependency needs no state. A blocked or cancelled one does not merge without the owner.
// The reason is the lead's; a wait between the slices of a feature has none.
const waitLine = (waitsFor) =>
  `Waits for ${waitsFor
    .map((w) => {
      const note = [w.state !== "open" && w.state, w.reason].filter(Boolean).join(": ");
      return `${w.title || w.slug}${note && ` (${note})`}`;
    })
    .join(", ")}`;

const FAILURE_LINE = { conflict: "conflict with the target", check: "a check failed", review: "the change needs a new review" };

// A merge failed and no attempt, so no fix, has started since. `churn merge` still works then, but the roster offers none.
const awaitingFix = ({ mergeFailure, tasks }) =>
  !!mergeFailure &&
  !tasks.some((task) => task.attempts.some((a) => Date.parse(a.startedAt) >= Date.parse(mergeFailure.at)));

const secondsSince =(iso) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));

// Place 1 has the turn, and the roster does not always say what it runs.
const placeLine = (place) => (place > 1 ? `Waiting in line, place ${place}` : "Place 1 in the test line");

// The time of day, with the date when it is not today.
function stamp(iso) {
  const d = new Date(iso);
  const day = d.toDateString() === new Date().toDateString() ? "" : `${d.getMonth() + 1}/${d.getDate()} `;
  return `${day}${two(d.getHours())}:${two(d.getMinutes())}`;
}

const ended = (iso) => (iso ? `ended ${stamp(iso)}` : "");

// The lines of the owner's hold. `orders` are those of the held order's repository.
function holdLines({ order, hold }, orders) {
  const target = hold.until && orders.find((o) => o.order === hold.until);
  const until = hold.until ? ` · until ${target?.title || target?.slug || hold.until}` : "";
  const release = `\`churn release ${order}\``;
  const unsatisfied = target?.state === "cancelled";
  return {
    unsatisfied,
    lines: [
      `By ${hold.by} · ${stamp(hold.at)}${until}`,
      unsatisfied
        ? `That order is cancelled, so the hold is unsatisfied. Run ${release}`
        : `To release it, run ${release}`,
    ],
  };
}

const WINDOW_NAME = { session: "session", weekly_all: "weekly", weekly_scoped: "one-model weekly" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// The reading's percent is null when it says nothing of the window.
function allowanceLine({ window, usedPercent, until }) {
  const used = usedPercent === null ? "" : ` ${usedPercent}%`;
  const d = until && new Date(until);
  const reset = d ? `resets ${MONTHS[d.getMonth()]} ${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}` : "reset unknown";
  return `Waits for Claude allowance · ${WINDOW_NAME[window]}${used} · ${reset}`;
}

export function button(id, label,color, t, action) {
  return div().id(id).px(8).rounded(6).border(1).border_color(color).text_color(color).cursor_pointer()
    .hover((s) => s.bg(t.hover)).on_click(action).child(label);
}

function block(lines, t, truncate) {
  return v_flex()
    .mx(8)
    .p(8)
    .rounded(6)
    .bg(t.background)
    .text_size(11)
    .text_color(t.muted)
    .children(lines.map((line) => div().when(truncate, (el) => el.truncate()).child(line || " ")));
}

function proofMark(view, proof, id, t) {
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
    .on_click((_e, cx) => view.toggle(key, () => view.logTail(proof.logPath), cx));
}

function attemptRow(view, a, repo, t) {
  const running = a.result === "running";
  const key = `${repo} ${a.attempt}`;
  const minutes = (Date.now() - Date.parse(a.startedAt)) / 60_000;
  const time = running ? `${Math.max(0, Math.floor(minutes))} of ${a.minutes} min` : ended(a.endedAt);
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
      if (running) view.peek(a.terminal);
      else view.toggle(key, () => (a.summary ?? "(no summary)").split("\n"), cx);
    })
    .child(div().w(100).text_color(t[RESULT_COLOR[a.result]] ?? t.muted).child(a.result))
    .child(div().w(100).truncate().text_color(t.foreground).child((a.stoppedBy ? STOP_LINE[a.stoppedBy] : a.outcome) ?? ""))
    .child(div().flex_1().text_color(running && minutes > a.minutes ? t.blocked : t.muted).child(time));
  const summary = !running && view.expanded.get(key);
  if (!summary) return row;
  return v_flex().child(row).child(block(summary, t, false));
}

function taskRows(view, task, repo, order, t) {
  const id = `${repo}-${order.order}-${task.n}`;
  const attempts = [...task.attempts].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  const logs = task.proofs.map((p) => view.expanded.get(`${p.logPath} ${p.ranAt}`)).filter(Boolean);
  // The roster has no field for checks: the task still runs after its newest attempt has ended.
  const ran = task.state === "running" && !!attempts.length && attempts[0].result !== "running";
  // A stopped attempt's task stays running until its processes are gone.
  const stopping = ran && attempts[0].result === "stopped";
  const state = stopping ? "Stopping" : ran ? "Running checks" : task.state;
  const stateColor = stopping ? t.muted : (t[TASK_COLOR[task.state]] ?? t.muted);
  return v_flex()
    .gap(2)
    .child(
      h_flex()
        .flex_wrap()
        .gap(10)
        .px(8)
        .child(div().text_color(t.foreground).child(task.role))
        .child(div().text_color(stateColor).child(state))
        .children(task.proofs.map((proof) => proofMark(view, proof, id, t))),
    )
    .children(logs.map((lines) => block(lines, t, true)))
    .children(attempts.map((a) => attemptRow(view, a, repo, t)));
}

// `rows` are those of the feature's slices and of the order that lands it.
export function featureGroup(feature, rows, t) {
  const { task } = feature;
  const landed = feature.slices.filter((slice) => slice.landed).length;
  return v_flex()
    .gap(4)
    .child(
      h_flex()
        .gap(10)
        .px(8)
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).font_semibold().child(feature.title))
        .child(div().text_color(t.dim).child(`${landed} of ${feature.slices.length} slices landed`))
        .when(!!feature.landed, (el) => el.child(div().text_color(t.done).child(feature.landed))),
    )
    .when(!!task, (el) =>
      el.child(div().px(8).text_color(t[TASK_COLOR[task.state]] ?? t.muted).child(`${task.role} ${task.state}`)),
    )
    .when(!!feature.linePlace, (el) => el.child(div().px(8).text_color(t.working).child(placeLine(feature.linePlace))))
    .child(v_flex().pl(16).gap(12).children(rows));
}

export function requestRow(request, t) {
  return v_flex()
    .gap(4)
    .child(div().px(8).truncate().text_color(t.foreground).font_medium().child(request.text.trim().split("\n")[0]))
    .child(div().px(8).text_color(t.working).child(`The curator is working · ${secondsSince(request.updatedAt)} s`));
}

export function orderRow(view, order, repo, t) {
  const open = order.state === "open";
  const color = t[ORDER_COLOR[order.state]] ?? t.muted;
  const key = `${repo} ${order.order}`;
  const refused = view.refused.get(key);
  const merge = order.merge;
  const place = merge?.doing !== "checking" && order.linePlace ? placeLine(order.linePlace) : null;
  const doing = merge?.doing === "checking" ? "Running checks" : (place ?? "Waiting in line");
  const mergeLine = merge ? `${doing} · ${secondsSince(merge.askedAt)} s` : place;
  const failure = !merge && order.mergeFailure;
  const held = !!order.hold;
  // A held block is not one to act on until it is released.
  const blocked = order.state === "blocked" && !held;
  const hold = held ? holdLines(order, view.repos?.find((r) => r.repo === repo)?.orders ?? []) : null;
  const ownerMerge = blocked && order.ownerAction?.kind === "merge";
  const protectedPaths = ownerMerge ? order.ownerAction.protectedPaths : [];
  const mergeButton =
    !held && order.mergeable && !awaitingFix(order)
      ? button(`merge-${key}`, "Merge", t.done, t, (_e, cx) => view.merge(order, key, cx))
      : null;
  const replyButton = button(`reply-${repo}-${order.order}`, "Reply", blocked && !ownerMerge ? color : t.dim, t, () => view.reply(order));
  const buttons = blocked && order.ownerAction?.kind === "reply" ? [replyButton, mergeButton] : [mergeButton, replyButton];
  return v_flex()
    .gap(4)
    .child(
      h_flex()
        .gap(10)
        .px(8)
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).font_medium().child(order.title || order.slug))
        .child(div().text_color(t.dim).child(order.branch))
        .when(held, (el) => el.child(div().text_color(t.muted).child("Held")))
        .when(!held && !open, (el) => el.child(div().text_color(color).child(order.state)))
        .when(order.state === "merged" && !!order.mergedCommit, (el) => el.child(div().text_color(t.dim).child(order.mergedCommit)))
        .children(buttons.filter(Boolean)),
    )
    .when(held, (el) =>
      el.child(
        v_flex()
          .px(8)
          .text_color(hold.unsatisfied ? t.blocked : t.muted)
          .children(hold.lines.map((line) => div().child(line))),
      ),
    )
    .when(!!order.allowanceHold, (el) => el.child(div().px(8).text_color(t.muted).child(allowanceLine(order.allowanceHold))))
    .when(held && order.state === "blocked" && !!order.reason, (el) =>
      el.child(div().px(8).text_color(t.muted).child(`Blocked: ${order.reason}`)),
    )
    .when(blocked && !!order.reason, (el) => el.child(div().px(8).text_color(color).child(order.reason)))
    .when(!!protectedPaths.length, (el) =>
      el.child(v_flex().px(8).text_color(t.muted).children(protectedPaths.map((path) => div().child(path)))),
    )
    .when(!!refused, (el) => el.child(div().px(8).text_color(t.blocked).child(refused)))
    .when(open && !!order.waitsFor?.length, (el) => el.child(div().px(8).text_color(t.muted).child(waitLine(order.waitsFor))))
    .when(!!order.foreman, (el) => el.child(div().px(8).text_color(t.working).child(`The foreman is deciding · ${secondsSince(order.foreman.askedAt)} s`)))
    .when(!!mergeLine, (el) => el.child(div().px(8).text_color(t.working).child(mergeLine)))
    .when(!!failure, (el) => el.child(div().px(8).text_color(t.blocked).child(`The merge failed: ${FAILURE_LINE[failure.cause]}`)))
    .when(order.unreadReply, (el) => el.child(div().px(8).text_color(t.blocked).child("Reply not read: the order had already merged")))
    .children(order.tasks.map((task) => taskRows(view, task, repo, order, t)));
}
