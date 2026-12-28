// What waits for the owner, and the panel that acts on one record. `view` is the ChurnStudio copy that draws them.
import { div } from "gpui-kit";
import { h_flex, Input, InputState, Popover, Textarea, TextareaState, v_flex } from "gpui-base";
import { exec, setShared, shared } from "herdr";
import { answerText, isKeyed, newKey, readRequest, sendAction } from "./actions.js";
import { attentionOf } from "./attention.js";
import * as C from "./controls.js";
import { button as studioButton, OPEN } from "./native.js";
import { approveRepository } from "./onboard-view.js";
import { lockTarget } from "./project.js";
import { accentButton, ago, badge, card, iconTile, path, raisedButton, text, tint } from "./ui.js";
import { checksOf, explain } from "./work.js";

const SEND = { Merge: "Merge now", Release: "Release now", Reply: "Send reply", Answer: "Send answer", Retry: "Send", "Hand in": "Hand in now" };

const line = (t, text, tone = "foreground") => div().flex_none().whitespace_normal().text_color(t[tone]).child(text);
const field = (t, element) =>
  element.px(12).rounded(8).border(1).border_color(t.input).bg(t.background).text_color(t.foreground);

const KINDS = {
  Answer: ["Curator's question", "message"],
  "Hand in": ["Draft to hand in", "pencil"],
  Retry: ["Failed request", "x-circle"],
  Reply: ["Blocked order", "alert"],
  Fix: ["Blocked order", "alert"],
  "Start new work": ["Unread reply", "inbox"],
  Merge: ["Merge only you may make", "git-merge"],
  Approve: ["Project-home patch to approve", "file"],
  Release: ["Hold that cannot end", "clock"],
};
const SORTS = [["oldest", "Oldest first"], ["newest", "Newest first"]];

export const shortId = (request) => `REQ-${request.slice(-3)}`;

// A card holds the first sentence of a reason: the rest says how, and the panel shows it whole.
const sentence = (value) => {
  const first = value.split(/(?<=[.!?])\s/)[0];
  return `${first.charAt(0).toUpperCase()}${first.slice(1)}${/[.!?]$/.test(first) ? "" : "."}`;
};

// The curator's own question says more than that it has one.
function happened(item) {
  const asked = item.action === "Answer" && item.record.entries?.findLast((entry) => entry.kind === "questions");
  return sentence(asked?.questions?.[0]?.question ?? item.why);
}

// Opens the factory view with the order unfolded, where its failed check is.
function showOrder(view, item, cx) {
  const state = shared("churn.studio.view");
  setShared(OPEN, false);
  view.change({
    project: item.repo,
    filter: null,
    groups: { ...state?.groups, "Needs you": true },
    open: { ...state?.open, [`${item.repo}\n${item.id}`]: true },
  }, cx);
}

function needCard(view, t, item) {
  const [kind, mark] = KINDS[item.action] ?? [item.action, "alert"];
  const where = item.kind === "order" ? item.record.slug ?? item.id : shortId(item.id);
  const failed = item.kind === "order" && checksOf(item.record).some((check) => !check.ok);
  const fact = (label, value) =>
    h_flex().flex_none().items_start().line_height(1.45)
      .child(div().flex_none().w(112).text_size(12).text_color(t.muted).child(label))
      .child(div().flex_1().min_w(0).max_h(38).overflow_hidden().whitespace_normal().text_size(13).child(value));

  return card(t).flex().flex_col().flex_1().min_w(0).p(16).gap(14)
    .child(h_flex().flex_none().gap(10).items_center()
      .child(iconTile(mark, t.blocked, tint(t.blocked)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().text_size(13.5).font_semibold().child(kind))
        .child(div().truncate().text_size(12).text_color(t.muted)
          .child(`${item.project} · ${where} · ${ago(item.record.updatedAt)}`)))
      .when(failed, (el) => el.child(raisedButton(t, `check-${item.key}`, "Read failed check",
        (cx) => showOrder(view, item, cx))))
      .child(accentButton(t, `need-${item.key}`, item.action, (cx) => openItem(view, item, cx)).h(28)))
    .child(v_flex().flex_none().gap(5)
      .child(fact("Work", item.what))
      .child(fact("What happened", happened(item)))
      .child(fact("What to do next", item.next)));
}

function sortMenu(view, t, sort) {
  const label = SORTS.find(([value]) => value === sort)[1];
  const lifted = { ...t, raised: t.surface };
  return Popover.new("needs-sort").anchor("top_right").open(view.sortOpen)
    .on_open_change((open, cx) => {
      view.sortOpen = open;
      cx.notify();
    })
    .trigger(C.dropdown(lifted, "needs-sort-button", label, null, { open: view.sortOpen })
      .h(31).px(12).rounded(8).border(1).border_color(t.input).text_size(13).font_semibold())
    .content(C.choices(t, "needs-sort-list", SORTS, sort, (value, cx) => {
      view.sortOpen = false;
      view.change({ sort: value }, cx);
    }));
}

export function overview(view, t, items, state) {
  const sorted = items.toSorted((a, b) => (a.record.updatedAt ?? "").localeCompare(b.record.updatedAt ?? ""));
  if (state.sort === "newest") sorted.reverse();
  const width = view.panelWidth ?? 1000;
  const size = width < 760 ? 1 : width < 1800 ? 2 : 3;
  const rows = [];
  for (let i = 0; i < sorted.length; i += size) rows.push(sorted.slice(i, i + size));
  const projects = view.projects.length;

  return v_flex().flex_none().gap(20)
    .child(h_flex().flex_none().h(34).gap(12).items_center()
      .child(C.icon(t, "needs-back", path("arrow-left"), "Back to the factory", (cx) => {
        setShared(OPEN, false);
        cx.notify();
      }))
      .child(text("Needs you", 18).font_bold())
      .child(badge(items.length, t.canvas, t.blocked))
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.muted)
        .child(items.length
          ? `Every decision that is yours, across ${projects} ${projects === 1 ? "project" : "projects"}.`
          : "Nothing needs you."))
      .child(sortMenu(view, t, state.sort)))
    .child(v_flex().flex_none().gap(12).children(rows.map((row) =>
      h_flex().flex_none().gap(12).items_stretch()
        .children(row.map((item) => needCard(view, t, item)))
        // Keeps the last card as wide as the others.
        .children(Array.from({ length: size - row.length }, () => div().flex_1().min_w(0))))));
}

// Text states cannot be made in render, so this runs in a click or a task.
function formFor(action, record) {
  if (action === "Answer") {
    return {
      questions: (record.questions ?? []).map((question) => ({
        question,
        picked: null,
        words: InputState.new({ placeholder: "In your own words" }),
      })),
    };
  }
  if (action === "Reply" || action === "Retry") {
    const placeholder = action === "Retry" ? "What it should do now, for example: try again" : "Your reply";
    return { text: TextareaState.new({ rows: 4, placeholder }) };
  }
  return {};
}

export function openItem(view, item, cx) {
  const project = view.projects.find((p) => p.repo === item.repo);
  if (!project) return;
  const open = {
    kind: item.kind,
    id: item.id,
    // Fix says what to do, and takes a reply.
    action: item.action === "Fix" ? "Reply" : item.action,
    target: lockTarget(project),
    shown: item.record,
    key: newKey(),
    attempted: false,
  };
  const current = { item, open, form: null, message: "", busy: "", done: false };
  view.action = current;
  view.flash = "";
  if (item.kind === "order") {
    current.form = formFor(open.action, item.record);
    cx.notify();
    return;
  }
  current.busy = "Reading the request…";
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      open.shown = await readRequest(exec, open.target.repo, open.id);
      current.form = formFor(open.action, open.shown);
    } catch (e) {
      current.message = `Nothing can be sent. ${e.message ?? e}`;
      current.done = true;
    }
    current.busy = "";
    cx.notify();
  });
}

// Null: the form does not hold what the call needs.
function textOf({ open, form }) {
  if (open.action === "Answer") {
    return answerText(form.questions.map((q) => q.question),
      form.questions.map((q) => ({ picked: q.picked, words: q.words.value() })));
  }
  if (!form.text) return "";
  return form.text.value().trim() ? form.text.value() : null;
}

function showChanged(view, current, result) {
  const { open } = current;
  const item = attentionOf(result.projects, Date.now()).find((i) => i.repo === open.target.repo && i.id === open.id);
  open.shown = result.record;
  open.key = newKey();
  if (!item) {
    current.done = true;
    current.message = `The record changed, so nothing was sent. ${open.kind === "order" ? explain(result.record) : "Open it again."}`;
    return;
  }
  const action = item.action === "Fix" ? "Reply" : item.action;
  // New questions need new fields; a reply that was typed is kept.
  if (action !== open.action || open.kind === "request") current.form = formFor(action, result.record);
  open.action = action;
  current.item = item;
  current.message = "The record changed, so nothing was sent. Read it again.";
}

function send(view, current, cx) {
  if (current.busy || view.action !== current) return;
  const { open } = current;
  // A repeat sends the very text of the first call.
  const text = open.attempted ? current.sent : textOf(current);
  if (text === null) {
    current.message = open.action === "Answer" ? "Answer every question first." : "Write something first.";
    cx.notify();
    return;
  }
  current.busy = "Sending…";
  current.sent = text;
  current.message = "";
  cx.notify();
  cx.spawn(async (cx) => {
    const result = await sendAction(exec, open, text);
    current.busy = "";
    view.stale = true;
    if (result.status === "sent") {
      setShared("churn.sent", Date.now());
      view.flash = `Sent: ${open.action} “${current.item.what}”.`;
      if (view.action === current) view.action = null;
    } else if (result.status === "changed") {
      showChanged(view, current, result);
    } else if (result.status === "unknown") {
      setShared("churn.sent", Date.now());
      open.attempted = true;
      current.done = !isKeyed(open.action);
      current.message = current.done
        ? `The outcome is not known: ${result.message}. Refresh and check the record before you try again.`
        : `The outcome is not known: ${result.message}. A retry with the same key is safe.`;
    } else {
      open.attempted = false;
      open.key = newKey();
      current.message = result.message;
    }
    // The owner may have left the panel: the outcome is then shown above the list.
    if (view.action !== current && result.status !== "sent") view.flash = `${current.item.what}: ${current.message}`;
    cx.notify();
  });
}

const button = (t, id, label, primary, action) => studioButton(t, id, label, action, { primary }).child(label);

function questions(view, t, current) {
  return current.form.questions.map((q, i) =>
    v_flex().flex_none().gap(4)
      .child(line(t, `${i + 1}. ${q.question.question}`).font_semibold())
      .children((q.question.options ?? []).map((option, j) => {
        const picked = q.picked === option;
        return view
          .row(t, `studio-option-${i}-${j}`, option, picked, (_e, cx) => {
            q.picked = picked ? null : option;
            cx.notify();
          })
          .child(div().flex_1().min_w(0).whitespace_normal()
            .child(`${picked ? "● " : "○ "}${option}${option === q.question.default ? " (suggested)" : ""}`));
      }))
      .child(field(t, Input.new(q.words)).h(32)));
}

// The draft as it will be handed in, with every assumption.
function draft(t, record) {
  const entry = record.draft;
  if (!entry) return [line(t, "The draft cannot be shown.", "blocked")];
  const guesses = (list) => (list ?? []).map((a) => line(t, `Assumption: ${a.text}`, "accent"));
  if (entry.order) {
    const { title, scope, outcome, assumptions } = entry.order;
    return [
      line(t, title).font_semibold(),
      ...(scope?.change?.length ? [line(t, `Changes: ${scope.change.join(", ")}`, "muted")] : []),
      ...(scope?.add?.length ? [line(t, `Adds: ${scope.add.join(", ")}`, "muted")] : []),
      ...(outcome ?? []).map((o) => line(t, o.text)),
      ...guesses(assumptions),
    ];
  }
  const { title, slices, assumptions } = entry.feature;
  return [
    line(t, title).font_semibold(),
    ...guesses(assumptions),
    ...slices.map((s) => v_flex().flex_none().pl(8)
      .child(line(t, `${s.id} · ${s.title}`))
      .child(line(t, s.change, "muted"))
      .child(line(t, s.outcome, "muted"))),
  ];
}

function content(view, t, current) {
  const { item, open } = current;
  const record = open.shown;
  if (item.kind === "request") {
    const rows = [line(t, record.text ?? "", "muted")];
    if (!current.form) return rows;
    if (record.reason) rows.push(line(t, record.reason, "blocked"));
    if (open.action === "Answer") return [...rows, ...questions(view, t, current)];
    if (open.action === "Retry") return [...rows, field(t, Textarea.new(current.form.text)).h(90)];
    return [...rows, ...draft(t, record)];
  }
  const paths = record.ownerAction?.protectedPaths ?? [];
  const rows = [
    line(t, record.reason || explain(record)),
    ...(record.branch ? [line(t, `Branch: ${record.branch}`, "muted")] : []),
    ...(paths.length ? [line(t, `Protected paths: ${paths.join(", ")}`, "accent")] : []),
    line(t, item.next, "muted"),
  ];
  if (open.action === "Reply" && current.form?.text) rows.push(field(t, Textarea.new(current.form.text)).h(90));
  return rows;
}

export function actionPanel(view, t) {
  const current = view.action;
  const { item, open } = current;
  const retry = open.attempted && isKeyed(open.action);
  const sends = Boolean(SEND[open.action]) && Boolean(current.form) && !current.done;
  return v_flex().flex_none().gap(8).px(8)
    .child(line(t, `${open.action}: ${item.what}`).font_semibold())
    .child(line(t, `${open.target.label} · ${open.target.repo}`, "muted"))
    .children(content(view, t, current))
    .when(Boolean(current.message), (el) => el.child(line(t, current.message, "blocked")))
    .when(Boolean(current.busy), (el) => el.child(line(t, current.busy, "muted")))
    .child(h_flex().gap(8)
      // Approval is read and answered in a terminal.
      .when(open.action === "Approve", (el) => el.child(button(t, "studio-approve", "Approve in a terminal…", true,
        (_e, cx) => approveRepository(view, open.target.repo, cx))))
      .when(sends && !current.busy, (el) => el.child(button(t, "studio-send",
        retry ? "Retry with the same key" : SEND[open.action], true, (_e, cx) => send(view, current, cx))))
      .child(button(t, "studio-back", "Back", false, (_e, cx) => {
        view.action = null;
        cx.notify();
      })));
}
