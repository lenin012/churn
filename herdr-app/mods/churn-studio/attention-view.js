// What waits for the owner, and the panel that acts on one record. `view` is the ChurnStudio copy that draws them.
import { div } from "gpui-kit";
import { Button, h_flex, Input, InputState, Textarea, TextareaState, v_flex } from "gpui-base";
import { exec, setShared } from "herdr";
import { answerText, isKeyed, newKey, readRequest, sendAction } from "./actions.js";
import { attentionOf } from "./attention.js";
import { approveRepository } from "./onboard-view.js";
import { lockTarget } from "./project.js";
import { explain } from "./work.js";

const SEND = { Merge: "Merge now", Release: "Release now", Reply: "Send reply", Answer: "Send answer", Retry: "Send", "Hand in": "Hand in now" };

const line = (t, text, tone = "foreground") => div().flex_none().whitespace_normal().text_color(t[tone]).child(text);
const field = (t, element) =>
  element.px(10).rounded(8).border(1).border_color(t.input).bg(t.background).text_color(t.foreground);

export function overview(view, t, items) {
  return v_flex().flex_none().gap(2)
    .child(line(t, items.length ? "All projects" : "Nothing needs you.", "muted").px(8))
    .children(items.map((item) => {
      const path = item.repo;
      return view
        .row(t, `studio-item-${item.key}`, `${item.action}: ${item.what}, ${item.project}`, false, (_e, cx) =>
          openItem(view, item, cx))
        .child(v_flex().flex_1().min_w(0)
          .child(h_flex().gap(8)
            .child(div().flex_1().min_w(0).truncate().font_semibold().child(item.what))
            .child(div().flex_none().text_color(t.accent).child(item.action)))
          .child(div().truncate().text_color(t.muted).child(item.why))
          .child(div().truncate().text_color(t.muted).child(`${item.project} · ${path}`)));
    }));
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

function button(t, id, label, primary, action) {
  return Button.new(id)
    .flex()
    .flex_none()
    .items_center()
    .px(9)
    .py(5)
    .rounded(7)
    .text_color(primary ? t.solid_foreground : t.foreground)
    .when(primary, (el) => el.bg(t.solid).hover((s) => s.opacity(0.9)).focus((s) => s.opacity(0.75)))
    .when(!primary, (el) => el.hover((s) => s.bg(t.hover)).focus((s) => s.bg(t.hover)))
    .accessibility_label(label)
    .on_click(action)
    .child(label);
}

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
