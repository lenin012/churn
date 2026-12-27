import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Textarea } from "gpui-base";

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
const STOP_LINE = { hold: "owner hold", cancel: "cancelled" };

const two = (n) => String(n).padStart(2, "0");
const secondsSince = (iso) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));

export const slugId = (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, "_");
// repo.running already counts an order with a running task, so it must not count twice.
export const foremanOnly = (order) => Boolean(order.foreman) && !order.tasks.some((task) => task.state === "running");
// churn still calls an order mergeable between a failed merge and the start of its fix.
const awaitsFix = (order) =>
  Boolean(order.mergeFailure) &&
  !order.tasks.some((task) =>
    task.attempts.some((a) => Date.parse(a.startedAt) >= Date.parse(order.mergeFailure.at)),
  );
export const isReady = (order) => order.state === "open" && Boolean(order.mergeable) && !awaitsFix(order);
export const isSettled = (order) => order.state === "merged" || order.state === "cancelled";
const isHeld = (order) => Boolean(order.hold) && !isSettled(order);
// A held order waits for the owner by their own choice, so its block raises no alert.
export const isBlocked = (order) => order.state === "blocked" && !order.hold;
export const needsOwner = (order) => isBlocked(order) || isReady(order);
export const isActiveOpen = (order) => isHeld(order) || (order.state === "open" && !isReady(order));

function endedLabel(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day = d.toDateString() === new Date().toDateString() ? "" : `${d.getMonth() + 1}/${d.getDate()} `;
  return `${day}${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function actionButton(id, label, color, t, filled, onClick) {
  return h_flex()
    .id(id)
    .h(24)
    .px(9)
    .items_center()
    .rounded(6)
    .border(1)
    .border_color(filled ? color : `${color}88`)
    .bg(filled ? `${color}24` : t.surface)
    .text_size(11.5)
    .font_medium()
    .text_color(color)
    .cursor_pointer()
    .hover((s) => s.bg(`${color}36`))
    .on_click(onClick)
    .child(label);
}

// An open dependency needs no state. A blocked or cancelled one does not merge without the owner.
// The reason is the lead's; a wait between the slices of a feature has none.
const waitLine = (waitsFor) =>
  `Waits for ${waitsFor
    .map((w) => {
      const note = [w.state !== "open" && w.state, w.reason].filter(Boolean).join(": ");
      return `${w.title || w.slug}${note && ` (${note})`}`;
    })
    .join(", ")}`;

// `orders` are those of the held order's repository.
function holdLines({ order, hold }, orders) {
  const target = hold.until && orders.find((o) => o.order === hold.until);
  const until = hold.until ? ` · until ${target?.title || target?.slug || hold.until}` : "";
  const release = `\`churn release ${order}\``;
  const unsatisfied = target?.state === "cancelled";
  return {
    unsatisfied,
    lines: [
      `By ${hold.by} · ${endedLabel(hold.at)}${until}`,
      unsatisfied
        ? `That order is cancelled, so the hold is unsatisfied. Run ${release}`
        : `To release it, run ${release}`,
    ],
  };
}

function mergeLine(merge, t) {
  const doing = merge.doing === "checking" ? "Running checks" : "Waiting in line";
  return div()
    .text_size(11.5)
    .text_color(t.working)
    .child(`${doing} · ${secondsSince(merge.askedAt)} s`);
}

function foremanLine(foreman, t) {
  return div()
    .text_size(11.5)
    .text_color(t.working)
    .child(`Foreman is deciding tasks · ${secondsSince(foreman.askedAt)}s`);
}

function mergeFailureLine(order, t) {
  if (!order.mergeFailure || order.merge) return null;
  const why = { conflict: "conflict with the target", check: "a check failed", review: "the change needs a new review" }[
    order.mergeFailure.cause
  ];
  return div().text_size(11.5).whitespace_normal().text_color(t.blocked).child(`The merge failed: ${why}`);
}

export function requestCard(request, t) {
  const title = request.text.trim().split("\n")[0];
  return v_flex()
    .p(10)
    .gap(6)
    .rounded(8)
    .bg(t.background)
    .border(1)
    .border_color(t.border)
    .child(
      h_flex()
        .gap(7)
        .items_center()
        .child(svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().text_color(t.working).spin(900))
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(12.5)
            .font_medium()
            .text_color(t.foreground)
            .tooltip(title)
            .child(title),
        ),
    )
    .child(
      div()
        .text_size(11.5)
        .text_color(t.working)
        .child(`The curator is working · ${secondsSince(request.updatedAt)} s`),
    );
}

function logBlock(lines, t, truncateLines) {
  return v_flex()
    .p(8)
    .rounded(6)
    .bg(t.surface)
    .border(1)
    .border_color(t.border)
    .text_size(11)
    .text_color(t.muted)
    .children(lines.map((line) => div().when(truncateLines, (el) => el.truncate()).child(line || " ")));
}

function proofChip(view, proof, prefix, t) {
  const passed = proof.passed && !proof.timedOut;
  const label = proof.timedOut ? `${proof.name} (timeout)` : proof.name;
  const key = `proof:${proof.logPath}:${proof.ranAt}`;
  const open = view.expanded.has(key);
  const chip = h_flex()
    .id(`proof-${prefix}-${slugId(proof.name)}`)
    .h(20)
    .px(6)
    .gap(4)
    .items_center()
    .rounded(5)
    .bg(passed ? `${t.done}18` : `${t.blocked}20`)
    .text_size(11)
    .text_color(passed ? t.done : t.blocked)
    .child(passed ? "✓" : "✗")
    .child(label);
  if (passed) return chip;
  return chip
    .cursor_pointer()
    .tooltip(open ? "Hide check log" : "Show last 30 lines of check log")
    .hover((s) => s.bg(`${t.blocked}34`))
    .on_click((_e, cx) => view.toggle(key, () => view.logTail(proof.logPath), cx))
    .child(open ? "▴" : "▾");
}

function attemptLine(view, a, repo, t, liveTerminals) {
  const running = a.result === "running";
  const canPeek = Boolean(a.terminal) && (running || liveTerminals.has(a.terminal));
  const key = `attempt:${repo}:${a.attempt}`;
  const summary = !running ? view.expanded.get(key) : null;
  const elapsed = Math.max(0, Math.floor((Date.now() - Date.parse(a.startedAt)) / 60_000));
  const over = running && elapsed > a.minutes;
  const timeText = running ? `${elapsed}/${a.minutes}m` : endedLabel(a.endedAt);
  const tone = t[RESULT_TONE[a.result]] ?? t.muted;

  const row = h_flex()
    .id(`att-${slugId(key)}`)
    .px(6)
    .py(3)
    .gap(6)
    .items_center()
    .rounded(5)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => {
      if (running && a.terminal) view.peek(a.terminal);
      else view.toggle(key, () => (a.summary ?? "(no summary recorded)").split("\n"), cx);
    })
    .child(div().text_size(11).font_medium().text_color(tone).child(a.result))
    .when(Boolean(a.stoppedBy || a.outcome), (el) =>
      el.child(div().text_size(11).text_color(t.foreground).child(a.stoppedBy ? STOP_LINE[a.stoppedBy] : a.outcome)),
    )
    .when(a.changedLines !== null && a.changedLines !== undefined, (el) =>
      el.child(div().text_size(11).text_color(t.dim).child(`±${a.changedLines}`)),
    )
    .when(Boolean(a.headCommit), (el) => el.child(div().text_size(11).text_color(t.dim).child(a.headCommit)))
    .child(div().flex_1())
    .when(Boolean(timeText), (el) =>
      el.child(div().text_size(11).text_color(over ? t.blocked : t.dim).child(timeText)),
    )
    .when(canPeek, (el) =>
      el.child(
        div()
          .id(`peek-${slugId(key)}`)
          .px(5)
          .py(1)
          .rounded(4)
          .border(1)
          .border_color(t.border)
          .text_size(10.5)
          .text_color(t.muted)
          .hover((s) => s.bg(t.selected).text_color(t.foreground))
          .on_click((_e, cx) => {
            cx.stop_propagation();
            view.peek(a.terminal);
          })
          .child(`Peek ${a.terminal}`),
      ),
    );

  if (!summary) return row;
  return v_flex().gap(4).child(row).child(logBlock(summary, t, false));
}

function taskFunnelPill(task, index, t) {
  const attempts = [...task.attempts].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  const ran = task.state === "running" && attempts.length > 0 && attempts[0].result !== "running";
  // A stopped attempt's task stays running until its processes are gone.
  const stopping = ran && attempts[0].result === "stopped";
  const mark =
    task.state === "passed" ? "✓" : task.state === "running" ? "⟳" : task.state === "failed" ? "✗" : "→";
  const color = stopping ? t.muted : (t[TASK_TONE[task.state]] ?? t.muted);
  const note = stopping ? " · stopping" : ran ? " · checks" : "";
  const label = `${index + 1}. ${task.role}${note}`;
  return h_flex()
    .h(20)
    .px(6)
    .gap(4)
    .items_center()
    .rounded(5)
    .bg(task.state === "running" ? `${t.working}20` : task.state === "failed" ? `${t.blocked}1c` : t.surface)
    .when(task.state === "waiting", (el) => el.border(1).border_color(t.border))
    .text_size(11)
    .when(task.state === "running", (el) => el.font_medium())
    .text_color(color)
    .child(mark)
    .child(label);
}

function taskDetailBlock(view, task, repo, order, t, liveTerminals) {
  const prefix = `${slugId(repo)}-${slugId(order.order)}-${task.n}`;
  const attempts = [...task.attempts].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  const ran = task.state === "running" && attempts.length > 0 && attempts[0].result !== "running";
  const stopping = ran && attempts[0].result === "stopped";
  const openLogs = task.proofs
    .map((p) => view.expanded.get(`proof:${p.logPath}:${p.ranAt}`))
    .filter(Boolean);
  const state = stopping ? "stopping" : ran ? "running checks" : task.state;
  const color = stopping ? t.muted : (t[TASK_TONE[task.state]] ?? t.muted);

  return v_flex()
    .gap(4)
    .pt(4)
    .border_t(1)
    .border_color(t.border)
    .child(
      h_flex()
        .flex_wrap()
        .gap(6)
        .items_center()
        .child(div().text_size(11.5).font_medium().text_color(t.foreground).child(`${task.n}. ${task.role}`))
        .child(div().text_size(11).text_color(color).child(state))
        .children(task.proofs.map((p) => proofChip(view, p, prefix, t))),
    )
    .children(openLogs.map((lines) => logBlock(lines, t, true)))
    .children(attempts.map((a) => attemptLine(view, a, repo, t, liveTerminals)));
}

function inlineReplyBox(view, order, key, t) {
  return v_flex()
    .pt(4)
    .gap(6)
    .child(
      Textarea.new(view.replyInput)
        .h(68)
        .px(8)
        .py(6)
        .rounded(6)
        .border(1)
        .border_color(t.input)
        .bg(t.surface)
        .text_size(12)
        .text_color(t.foreground),
    )
    .when(Boolean(view.replyError), (el) =>
      el.child(div().text_size(11.5).whitespace_normal().text_color(t.blocked).child(view.replyError)),
    )
    .when(Boolean(view.replyNotice), (el) =>
      el.child(div().text_size(11.5).whitespace_normal().text_color(t.working).child(view.replyNotice)),
    )
    .child(
      h_flex()
        .gap(6)
        .justify_end()
        .child(actionButton(`reply-cancel-${slugId(key)}`, "Cancel", t.muted, t, false, (_e, cx) => view.closeReply(cx)))
        .child(
          actionButton(
            `reply-send-${slugId(key)}`,
            view.replyBusy ? "Sending…" : "Send · ⌘↵",
            t.accent,
            t,
            true,
            (_e, cx) => view.sendReply(order, cx),
          ),
        ),
    );
}

export function needsYouCard(view, order, repoObj, multiRepo, t, liveTerminals) {
  const repo = repoObj.repo;
  const key = `${repo} ${order.order}`;
  const sid = slugId(key);
  const blocked = order.state === "blocked";
  const ownerMerge = blocked && order.ownerAction?.kind === "merge";
  const canMerge = isReady(order) || (ownerMerge && order.mergeable && !order.merge);
  const protectedPaths = ownerMerge ? order.ownerAction.protectedPaths : [];
  const accent = blocked ? t.blocked : t.done;
  const detailsKey = `order:${key}`;
  const open = view.openOrders.has(detailsKey);
  const replying = view.replyingKey === key;
  const refused = view.refused.get(key);
  const failure = mergeFailureLine(order, t);
  const allProofs = order.tasks.flatMap((task) =>
    task.proofs.map((proof) => ({ proof, prefix: `${sid}-top-${task.n}` })),
  );
  const openTopLogs = order.tasks.flatMap((task) =>
    task.proofs
      .map((p) => view.expanded.get(`proof:${p.logPath}:${p.ranAt}`))
      .filter(Boolean),
  );
  const failedTask = order.tasks.find((task) => task.state === "failed") ?? order.tasks.at(-1);
  const latestAttempt = failedTask
    ? [...failedTask.attempts].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]
    : null;

  return v_flex()
    .p(10)
    .gap(6)
    .rounded(8)
    .bg(t.background)
    .border(1)
    .border_color(`${accent}66`)
    .border_l(3)
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(
          h_flex()
            .h(19)
            .px(6)
            .items_center()
            .rounded(4)
            .bg(`${accent}24`)
            .text_size(10.5)
            .font_semibold()
            .text_color(accent)
            .child(blocked ? "! Blocked" : "✓ Ready"),
        )
        .when(multiRepo, (el) =>
          el.child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(repoObj.name)),
        )
        .child(div().flex_1())
        .child(
          div()
            .id(`details-${sid}`)
            .px(6)
            .py(2)
            .rounded(4)
            .text_size(11)
            .text_color(t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => view.toggleOrderDetails(detailsKey, cx))
            .child(open ? "Hide tasks ▴" : `${order.tasks.length || 0} ${order.tasks.length === 1 ? "task" : "tasks"} ▾`),
        ),
    )
    .child(
      div()
        .text_size(12.5)
        .font_semibold()
        .whitespace_normal()
        .text_color(t.foreground)
        .child(order.title || order.slug),
    )
    .when(blocked && Boolean(order.reason), (el) =>
      el.child(div().text_size(12).whitespace_normal().text_color(t.blocked).child(order.reason)),
    )
    .when(protectedPaths.length > 0, (el) =>
      el.child(
        v_flex()
          .text_size(11.5)
          .text_color(t.muted)
          .children(protectedPaths.map((path) => div().whitespace_normal().child(path))),
      ),
    )
    .when(blocked && Boolean(latestAttempt?.summary) && !open, (el) =>
      el.child(
        div()
          .text_size(11.5)
          .truncate()
          .text_color(t.muted)
          .child(latestAttempt.summary.split("\n")[0]),
      ),
    )
    .when(allProofs.length > 0 && !open, (el) =>
      el
        .child(
          h_flex()
            .flex_wrap()
            .gap(5)
            .items_center()
            .children(allProofs.map(({ proof, prefix }) => proofChip(view, proof, prefix, t))),
        )
        .children(openTopLogs.map((lines) => logBlock(lines, t, true))),
    )
    .when(Boolean(refused), (el) =>
      el.child(div().text_size(11.5).whitespace_normal().text_color(t.blocked).child(refused)),
    )
    .when(Boolean(order.foreman), (el) => el.child(foremanLine(order.foreman, t)))
    .when(Boolean(order.merge), (el) => el.child(mergeLine(order.merge, t)))
    .when(Boolean(failure), (el) => el.child(failure))
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .when(canMerge, (el) =>
          el.child(
            actionButton(`merge-${sid}`, "Merge", t.done, t, true, (_e, cx) => view.merge(order, key, cx)),
          ),
        )
        .when(!replying, (el) =>
          el.child(
            actionButton(
              `reply-btn-${sid}`,
              blocked ? "Reply" : "Note",
              blocked && !ownerMerge ? t.blocked : t.muted,
              t,
              blocked && !ownerMerge,
              (_e, cx) => view.openReply(order, key, cx),
            ),
          ),
        ),
    )
    .when(replying, (el) => el.child(inlineReplyBox(view, order, key, t)))
    .when(open, (el) =>
      el
        .child(div().text_size(11).text_color(t.dim).child(`Branch: ${order.branch}`))
        .children(order.tasks.map((task) => taskDetailBlock(view, task, repo, order, t, liveTerminals))),
    );
}

export function activeOrderCard(view, order, repo, t, liveTerminals) {
  const key = `${repo} ${order.order}`;
  const sid = slugId(key);
  const detailsKey = `order:${key}`;
  const open = view.openOrders.has(detailsKey);
  const replying = view.replyingKey === key;
  const refused = view.refused.get(key);
  const failure = mergeFailureLine(order, t);

  const runningTask = order.tasks.find((task) => task.state === "running");
  const nextTasks = order.tasks.filter((task) => task.state === "waiting");
  const runningAttempts = runningTask
    ? [...runningTask.attempts].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    : [];
  const liveAttempt = runningAttempts.find((a) => a.result === "running") ?? null;
  const stoppingNow = runningAttempts[0]?.result === "stopped";
  const checkingNow = Boolean(runningTask && runningAttempts.length > 0 && !liveAttempt && !stoppingNow);
  const held = isHeld(order);
  const hold = held ? holdLines(order, view.repos?.find((r) => r.repo === repo)?.orders ?? []) : null;
  const elapsedMin = liveAttempt
    ? Math.max(0, Math.floor((Date.now() - Date.parse(liveAttempt.startedAt)) / 60_000))
    : 0;
  const overLimit = Boolean(liveAttempt && elapsedMin > liveAttempt.minutes);

  return v_flex()
    .p(10)
    .gap(6)
    .rounded(8)
    .bg(t.background)
    .border(1)
    .border_color(t.border)
    .child(
      h_flex()
        .gap(7)
        .items_center()
        .child(
          held
            ? div().flex_none().text_size(11).text_color(t.muted).child("Held")
            : svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().text_color(t.working).spin(900),
        )
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(12.5)
            .font_medium()
            .text_color(t.foreground)
            .tooltip(order.title || order.slug)
            .child(order.title || order.slug),
        )
        .child(
          div()
            .id(`act-note-${sid}`)
            .px(6)
            .py(2)
            .rounded(4)
            .text_size(11)
            .text_color(t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => view.openReply(order, key, cx))
            .child("Steer"),
        )
        .child(
          div()
            .id(`act-exp-${sid}`)
            .px(5)
            .py(2)
            .rounded(4)
            .text_size(11)
            .text_color(t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => view.toggleOrderDetails(detailsKey, cx))
            .child(open ? "▴" : "▾"),
        ),
    )
    .when(held, (el) =>
      el.child(
        v_flex()
          .text_size(11.5)
          .text_color(hold.unsatisfied ? t.blocked : t.muted)
          .children(hold.lines.map((line) => div().whitespace_normal().child(line))),
      ),
    )
    .when(held && order.state === "blocked" && Boolean(order.reason), (el) =>
      el.child(div().text_size(11.5).whitespace_normal().text_color(t.dim).child(`Blocked: ${order.reason}`)),
    )
    .when(Boolean(order.waitsFor?.length), (el) =>
      el.child(div().text_size(11.5).whitespace_normal().text_color(t.muted).child(waitLine(order.waitsFor))),
    )
    .when(Boolean(order.foreman), (el) => el.child(foremanLine(order.foreman, t)))
    .when(Boolean(refused), (el) =>
      el.child(div().text_size(11.5).whitespace_normal().text_color(t.blocked).child(refused)),
    )
    .when(Boolean(order.merge), (el) => el.child(mergeLine(order.merge, t)))
    .when(Boolean(failure), (el) => el.child(failure))
    .when(order.tasks.length > 0, (el) =>
      el.child(
        h_flex()
          .flex_wrap()
          .gap(4)
          .items_center()
          .children(order.tasks.map((task, idx) => taskFunnelPill(task, idx, t))),
      ),
    )
    .when(Boolean(liveAttempt || checkingNow || stoppingNow || nextTasks.length > 0), (el) =>
      el.child(
        h_flex()
          .flex_wrap()
          .gap(8)
          .items_center()
          .text_size(11)
          .when(Boolean(liveAttempt), (row) =>
            row
              .child(
                div()
                  .text_color(overLimit ? t.blocked : t.muted)
                  .child(`${runningTask.role} · ${elapsedMin} of ${liveAttempt.minutes} min`),
              )
              .when(Boolean(liveAttempt.terminal), (r) =>
                r.child(
                  h_flex()
                    .id(`live-peek-${sid}`)
                    .h(20)
                    .px(7)
                    .items_center()
                    .rounded(5)
                    .border(1)
                    .border_color(t.border)
                    .bg(t.surface)
                    .text_color(t.foreground)
                    .cursor_pointer()
                    .tooltip("Peek at live worker terminal")
                    .hover((s) => s.bg(t.hover))
                    .on_click(() => view.peek(liveAttempt.terminal))
                    .child(`Peek ${liveAttempt.terminal}`),
                ),
              ),
          )
          .when(checkingNow, (row) =>
            row.child(
              div()
                .text_color(t.working)
                .child(
                  `Running checks${runningAttempts[0]?.headCommit ? ` on ${runningAttempts[0].headCommit}` : ""}…`,
                ),
            ),
          )
          .when(stoppingNow, (row) => row.child(div().text_color(t.muted).child("Stopping…")))
          .when(nextTasks.length > 0, (row) =>
            row.child(
              div()
                .text_color(t.dim)
                .child(`Next: ${nextTasks.map((x) => x.role).join(" → ")}`),
            ),
          ),
      ),
    )
    .when(replying, (el) => el.child(inlineReplyBox(view, order, key, t)))
    .when(open, (el) =>
      el
        .child(div().text_size(11).text_color(t.dim).child(`Branch: ${order.branch}`))
        .children(order.tasks.map((task) => taskDetailBlock(view, task, repo, order, t, liveTerminals))),
    );
}

export function settledOrderRow(view, order, repo, t, liveTerminals) {
  const key = `${repo} ${order.order}`;
  const sid = slugId(key);
  const detailsKey = `order:${key}`;
  const open = view.openOrders.has(detailsKey);
  const merged = order.state === "merged";

  return v_flex()
    .px(8)
    .py(5)
    .gap(4)
    .rounded(6)
    .bg(t.background)
    .child(
      h_flex()
        .id(`settled-${sid}`)
        .gap(7)
        .items_center()
        .cursor_pointer()
        .on_click((_e, cx) => view.toggleOrderDetails(detailsKey, cx))
        .child(
          div()
            .text_size(11.5)
            .text_color(merged ? t.done : t.muted)
            .child(merged ? "✓" : "×"),
        )
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(11.5)
            .text_color(t.muted)
            .child(order.title || order.slug),
        )
        .when(merged && Boolean(order.mergedCommit), (el) =>
          el.child(div().flex_none().text_size(11).text_color(t.dim).child(order.mergedCommit)),
        )
        .when(!merged, (el) =>
          el.child(div().flex_none().text_size(11).text_color(t.dim).child("cancelled")),
        )
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(open ? "▴" : "▾")),
    )
    .when(Boolean(order.foreman), (el) => el.child(foremanLine(order.foreman, t)))
    .when(Boolean(order.merge), (el) => el.child(mergeLine(order.merge, t)))
    .when(Boolean(order.unreadReply), (el) =>
      el.child(
        div().text_size(11.5).whitespace_normal().text_color(t.blocked).child("Reply not read: the order had already merged"),
      ),
    )
    .when(open, (el) =>
      el
        .child(div().text_size(11).text_color(t.dim).child(`Branch: ${order.branch}`))
        .children(order.tasks.map((task) => taskDetailBlock(view, task, repo, order, t, liveTerminals))),
    );
}
