// What waits for the owner, and the dialog that acts on one record. `view` is the ChurnStudio copy that draws them.
import { div } from "gpui-kit";
import { h_flex, InputState, TextareaState, v_flex } from "gpui-base";
import { exec, props, run, setShared, shared, theme } from "herdr";
import { answerText, isKeyed, newKey, readRequest } from "./actions.js";
import * as C from "./controls.js";
import { ask, closeSelf, openDialog, RESULT } from "./host.js";
import { OPEN } from "./native.js";
import { lockTarget } from "./project.js";
import {
  accentButton, ago, backdrop, badge, card, COLUMNS, dialogButton, dialogHead, dropdown, emptyState, icon, iconTile, label, marked,
  MONO, path, radio, raisedButton, sheet, text, tint,
} from "./ui.js";
import { asSentence, checksOf, explain, markRuns, quietLine, shortId, workList } from "./work.js";

const SEND = { Merge: "Merge now", Release: "Release now", Reply: "Send reply", Answer: "Send answer", Retry: "Send", "Hand in": "Hand in now" };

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

// A card holds the first sentence of a reason: the rest says how, and the panel shows it whole.
const sentence = (value) => asSentence(value.split(/(?<=[.!?])\s/)[0]);

// The curator's own question says more than that it has one.
function happened(item) {
  const asked = item.action === "Answer" && item.record.entries?.findLast((entry) => entry.kind === "questions");
  return sentence(asked?.questions?.[0]?.question ?? item.why);
}

// Opens the factory view with the order unfolded, where its failed check is.
export function showOrder(view, item, cx) {
  const state = shared("churn.studio.view");
  setShared(OPEN, false);
  view.query?.set_value("");
  view.change({
    project: item.repo,
    filter: null,
    groups: { ...state?.groups, "Needs you": true },
    // Columns have room for one opened order.
    open: { ...(view.panelWidth >= COLUMNS ? {} : state?.open), [`${item.repo}\n${item.id}`]: true },
  }, cx);
}

export function needCard(view, t, item) {
  const [kind, mark] = KINDS[item.action] ?? [item.action, "alert"];
  const where = item.kind === "order" ? item.record.slug ?? item.id : shortId(item.id);
  // Not beside the order's own column: it shows the check already.
  const beside = !shared(OPEN) && view.panelWidth >= COLUMNS && shared("churn.studio.view")?.open?.[`${item.repo}\n${item.id}`];
  const failed = item.kind === "order" && !beside && checksOf(item.record).some((check) => !check.ok);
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

// With no decision left, the page says what the factory is doing.
function quiet(view, t, state) {
  const working = workList(view.projects, []).groups.find((g) => g.group === "In progress").count;
  return v_flex().flex_none().pt(96).child(emptyState(t, {
    id: "studio-quiet",
    face: path("face"),
    title: "Nothing needs you",
    line: quietLine(working),
    link: working > 0 && {
      id: "see-progress",
      label: "See work in progress",
      action: (_e, cx) => {
        setShared(OPEN, false);
        view.change({ project: "all", filter: null, groups: { ...state.groups, "In progress": true } }, cx);
      },
    },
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
      .when(items.length > 0, (el) => el.child(badge(items.length, t.canvas, t.blocked)))
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.muted)
        .child(items.length
          ? `Every decision that is yours, across ${projects} ${projects === 1 ? "project" : "projects"}.`
          : ""))
      .when(items.length > 0, (el) => el.child(dropdown(view, { ...t, raised: t.surface }, "needs-sort",
        SORTS.find(([value]) => value === state.sort)[1], SORTS, state.sort, (sort, cx) => view.change({ sort }, cx)))))
    .when(!items.length, (el) => el.child(quiet(view, t, state)))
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
  view.flash = null;
  openDialog("action", { item, target: lockTarget(project) });
  cx.notify();
}

// The dialog's own copy starts here, with the record as the factory view showed it.
export function initAction(view, cx) {
  const { item, target } = props();
  const open = {
    kind: item.kind,
    id: item.id,
    // Fix says what to do, and takes a reply.
    action: item.action === "Fix" ? "Reply" : item.action,
    target,
    shown: item.record,
    key: newKey(),
    attempted: false,
  };
  const current = { item, open, form: null, message: "", busy: "", done: false, token: null };
  view.action = current;
  cx.spawn(async (cx) => {
    await cx.sleep(0);
    if (item.kind === "order") {
      current.form = formFor(open.action, item.record);
      current.form.text?.focus();
    } else {
      current.busy = "Reading the request…";
      cx.notify();
      try {
        open.shown = await readRequest(exec, target.repo, open.id);
        current.form = formFor(open.action, open.shown);
      } catch (e) {
        current.message = `Nothing can be sent. ${e.message ?? e}`;
        current.done = true;
      }
      current.busy = "";
    }
    cx.notify();
  });
  cx.timer.every(200, (cx) => {
    const found = shared(RESULT);
    if (!current.token || found?.token !== current.token) return;
    setShared(RESULT, null);
    current.token = null;
    finish(current, found.result);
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

export function outcomeMessage(open, result) {
  if (result.status === "refused") return result.message;
  if (result.status === "unknown") {
    return isKeyed(open.action)
      ? `The outcome is not known: ${result.message}. A retry with the same key is safe.`
      : `The outcome is not known: ${result.message}. Refresh and check the record before you try again.`;
  }
  if (!result.item) {
    return `The record changed, so nothing was sent. ${open.kind === "order" ? explain(result.record) : "Open it again."}`;
  }
  return "The record changed, so nothing was sent. Read it again.";
}

function showChanged(current, result) {
  const { open } = current;
  const { item } = result;
  open.shown = result.record;
  open.key = newKey();
  if (!item) {
    current.done = true;
    return;
  }
  const action = item.action === "Fix" ? "Reply" : item.action;
  // New questions need new fields; a reply that was typed is kept.
  if (action !== open.action || open.kind === "request") current.form = formFor(action, result.record);
  open.action = action;
  current.item = item;
}

function finish(current, result) {
  const { open } = current;
  current.busy = "";
  if (result.status === "sent") return closeSelf();
  current.message = outcomeMessage(open, result);
  if (result.status === "changed") return showChanged(current, result);
  if (result.status === "unknown") {
    open.attempted = true;
    current.done = !isKeyed(open.action);
  } else {
    open.attempted = false;
    open.key = newKey();
  }
}

// The factory view sends, so that closing the dialog does not cut the call off.
function send(current, cx) {
  if (current.busy) return;
  const { open } = current;
  // A repeat sends the very text of the first call.
  const value = open.attempted ? current.sent : textOf(current);
  if (value === null) {
    current.message = open.action === "Answer" ? "Answer every question first." : "Write something first.";
    cx.notify();
    return;
  }
  current.busy = "Sending…";
  current.sent = value;
  current.message = "";
  current.token = newKey();
  ask({ type: "send", token: current.token, open, text: value, what: current.item.what });
  cx.notify();
}

const prose = (value, color) =>
  div().flex_none().whitespace_normal().line_height(1.5).text_size(13).when(Boolean(color), (el) => el.text_color(color)).child(value);

const part = (t, title, ...children) =>
  v_flex().flex_none().gap(7).child(label(t, title)).children(children);

const box = (t) => v_flex().flex_none().px(12).py(10).gap(4).rounded(8).bg(t.background).border(1).border_color(t.border);

function option(t, i, j, q, value, suggested) {
  const picked = q.picked === value;
  return C.control(t, `studio-option-${i}-${j}`, () => {
    q.picked = picked ? null : value;
  }, { name: value, role: "radio_button", hover: (s) => s.bg(t.hover) })
    .flex().items_center().w_full().px(10).py(6).gap(10).rounded(8).when(picked, (el) => el.bg(t.selected))
    .child(radio(t, picked))
    .child(div().flex_1().min_w(0).whitespace_normal().text_size(13).child(value))
    .when(suggested, (el) => el.child(text("Suggested", 12, t.muted)));
}

function questions(t, current) {
  return current.form.questions.map((q, i) =>
    v_flex().flex_none().gap(6)
      .child(prose(`${i + 1}. ${q.question.question}`).font_semibold())
      .children((q.question.options ?? []).map((value, j) => option(t, i, j, q, value, value === q.question.default)))
      .child(C.field(t, q.words).h(32)));
}

// The draft as it will be handed in, with every assumption.
function draft(t, record) {
  const entry = record.draft;
  if (!entry) return [prose("The draft cannot be shown.", t.blocked)];
  const rich = (id, value, color) => prose(marked(`draft-${id}`, value), color);
  const guesses = (list) => (list ?? []).map((a, i) => rich(`guess-${i}`, `Assumption: ${a.text}`, t.accent));
  if (entry.order) {
    const { title, scope, outcome, assumptions } = entry.order;
    return [part(t, "Draft", box(t)
      .child(rich("title", title).font_semibold())
      .when(Boolean(scope?.change?.length), (el) => el.child(prose(`Changes: ${scope.change.join(", ")}`, t.muted)))
      .when(Boolean(scope?.add?.length), (el) => el.child(prose(`Adds: ${scope.add.join(", ")}`, t.muted)))
      .children((outcome ?? []).map((o, i) => rich(`outcome-${i}`, o.text)))
      .children(guesses(assumptions)))];
  }
  const { title, slices, assumptions } = entry.feature;
  return [
    part(t, "Draft", box(t).child(rich("title", title).font_semibold()).children(guesses(assumptions))),
    ...slices.map((s) => box(t)
      .child(rich(`${s.id}-title`, `${s.id} · ${s.title}`).font_semibold())
      .child(rich(`${s.id}-change`, s.change, t.muted))
      .child(rich(`${s.id}-outcome`, s.outcome, t.muted))),
  ];
}

function content(t, current) {
  const { item, open } = current;
  const record = open.shown;
  if (item.kind === "request") {
    const request = part(t, "Request", prose(marked("request-text", record.text ?? "")));
    const reason = record.reason ? [prose(record.reason, t.blocked)] : [];
    if (open.action === "Retry") {
      const field = current.form ? [...reason, part(t, "Your answer", C.field(t, current.form.text).h(90))] : [];
      return [request, ...field];
    }
    // What the owner acts on comes first, so the request waits for the read: it would move down when that lands.
    if (!current.form) return current.busy ? [] : [request];
    return [...(open.action === "Answer" ? questions(t, current) : draft(t, record)), ...reason, request];
  }
  const paths = record.ownerAction?.protectedPaths ?? [];
  const rows = [part(t, "Why it waits", prose(record.reason ? asSentence(record.reason) : explain(record)))];
  if (record.branch) {
    rows.push(part(t, "Branch", box(t).child(div().whitespace_normal().text_size(12).font_family(MONO).child(record.branch))));
  }
  if (paths.length) {
    rows.push(part(t, "Protected paths", box(t).children(paths.map((value) =>
      h_flex().gap(8).items_center()
        .child(icon("file", 14, t.blocked))
        .child(div().flex_1().min_w(0).whitespace_normal().text_size(12).font_family(MONO).child(value))))));
  }
  rows.push(prose(item.next, t.muted));
  if (open.action === "Reply" && current.form?.text) rows.push(part(t, "Your reply", C.field(t, current.form.text).h(104)));
  return rows;
}

export function actionDialog(view, t = theme()) {
  const current = view.action;
  const root = backdrop(view, "churn-studio-action", closeSelf);
  if (!current) return root;
  const { item, open } = current;
  const [kind, mark] = KINDS[item.action] ?? [item.action, "alert"];
  const where = item.kind === "order" ? item.record.slug ?? item.id : shortId(item.id);
  const retry = open.attempted && isKeyed(open.action);
  const sends = Boolean(SEND[open.action]) && Boolean(current.form) && !current.done;
  const main = open.action === "Approve"
    // Approval is read and answered in a terminal.
    ? dialogButton(t, "studio-approve", "Approve in a terminal…", () => {
      run("layout.show", { id: "factory" });
      ask({ type: "approve", repo: open.target.repo });
      closeSelf();
    }, { kind: "primary", icon: path("terminal") })
    : sends && dialogButton(t, "studio-send", retry ? "Retry with the same key" : SEND[open.action],
      (cx) => send(current, cx),
      { kind: "primary", icon: path(open.action === "Merge" ? "git-merge" : "send"), off: Boolean(current.busy) });
  // A request is read after the dialog opens, so its height is set before.
  const read = item.kind === "request";

  return root.child(sheet(t, 640).when(read, (el) => el.h(640))
    .child(dialogHead(t, open.action, closeSelf))
    .child(div().id("action-body").flex().flex_col().min_h(0).overflow_y_scroll().px(24).py(12).gap(16)
      .when(read, (el) => el.flex_1())
      .child(h_flex().flex_none().gap(10).items_center()
        .child(iconTile(mark, t.blocked, tint(t.blocked)))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().truncate().text_size(13.5).font_semibold()
            .child(markRuns(item.what).map((run) => run.text).join("")))
          .child(div().truncate().text_size(12).text_color(t.muted)
            .child(`${kind} · ${open.target.label} · ${where} · ${ago(item.record.updatedAt)}`))))
      .children(content(t, current)))
    .child(v_flex().flex_none().px(24).pt(8).pb(20).gap(10)
      // Two lines are kept for a message, so that none moves the buttons.
      .child(div().id("action-message").flex_none().h(40).overflow_y_scroll()
        .child(current.busy ? prose(current.busy, t.muted) : prose(current.message, t.blocked)))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(open.target.repo))
        .child(dialogButton(t, "studio-back", "Cancel", closeSelf))
        .when(Boolean(main), (el) => el.child(main)))));
}
