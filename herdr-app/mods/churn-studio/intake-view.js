// The New Work dialog. `view` is the ChurnStudio copy that draws it.
import { div } from "gpui-kit";
import { h_flex, InputState, TextareaState, v_flex } from "gpui-base";
import { exec, props, run, setShared, shared, theme } from "herdr";
import { readProjects } from "./actions.js";
import * as C from "./controls.js";
import { ask, closeSelf, DRAFTS, RESULT } from "./host.js";
import { chooseOrigin, dismiss, draftOf, editDraft, originOf, refreshed, reopened, setKind, withDraft } from "./intake.js";
import { OPEN, SUMMARY } from "./native.js";
import { lockTarget } from "./project.js";
import { backdrop, dialogButton, dialogHead, icon, label, MONO, path, radio, sheet, text } from "./ui.js";
import { shortId } from "./work.js";

const SAVE_AFTER = 500;
const HEIGHT = 690;

const CHOICES = [
  ["request", "message", "Describe a request", "Say what you want in your own words."],
  ["order", "file", "Create a work order", "Give exact instructions for one piece of work."],
  ["small", "zap", "Small direct change", "A quick fix that doesn't need a plan."],
];
const GOES = { request: "a new request", order: "a work order", small: "a small change" };
const NEXT = {
  request: "Questions or a draft come to Needs you.",
  order: "The factory plans and builds it. It is in the work list.",
  small: "The factory builds it. It is in the work list.",
};

// Each send of a project's draft has this name, so that a dialog opened again still hears of it.
const tokenOf = (repo) => `submit ${repo}`;
const registered = () => (shared(SUMMARY)?.projects ?? []).filter((project) => project.registered);
const stored = (repo) => draftOf(shared(DRAFTS), repo);
// What is typed is saved a little later, so until then it is only here.
const draftIn = (view) => {
  const { repo } = view.work.target;
  return view.pending?.repo === repo ? view.pending : stored(repo);
};

function save(draft) {
  setShared(DRAFTS, withDraft(shared(DRAFTS) ?? {}, draft));
}

// Never over a send that is out: the factory view writes its outcome.
function flush(view) {
  const draft = view.pending;
  view.pending = null;
  if (!draft) return;
  const { state } = stored(draft.repo).submit;
  if (state !== "sending" && state !== "unknown") save(draft);
}

// Takes what the fields hold into the draft.
function syncDraft(view, cx) {
  const work = view.work;
  if (!work?.fields || work.sending) return;
  const draft = draftIn(view);
  const next = editDraft(draft, { text: work.fields.text.value(), title: work.fields.title.value() });
  if (next === draft) return;
  view.pending = next;
  work.confirm = "";
  const count = ++view.saves;
  cx.timer.after(SAVE_AFTER, () => {
    if (count === view.saves) flush(view);
  });
  cx.notify();
}

const sentOf = (draft) => ({ text: draft.text, title: draft.title, kind: draft.kind });

// Text states cannot be made in render, so this runs in a click or a task.
function lockWork(view, project, cx) {
  syncDraft(view, cx);
  flush(view);
  const target = lockTarget(project);
  const draft = reopened(stored(target.repo));
  save(draft);
  const fields = {
    title: InputState.new({ placeholder: "A title of one line", value: draft.title }),
    text: TextareaState.new({ rows: 4, placeholder: "What you want", value: draft.text }),
  };
  // The dialog also reads the fields on a timer, should a change not be reported.
  for (const state of Object.values(fields)) state.on?.("change", (_event, cx) => syncDraft(view, cx));
  view.work = {
    target, fields, confirm: "", sent: null, checked: "",
    sending: draft.submit.state === "sending" ? sentOf(draft) : null,
  };
  view.choosing = false;
  C.hasKeyboard(fields.text);
  fields.text.focus();
  cx.notify();
}

export function initWork(view, cx) {
  view.work = { target: null };
  view.pending = null;
  view.saves = 0;
  view.choosing = false;
  const project = registered().find((p) => p.repo === props().project);
  cx.spawn(async (cx) => {
    await cx.sleep(0);
    if (project) lockWork(view, project, cx);
    else {
      view.choosing = true;
      view.focus.focus();
      cx.notify();
    }
  });
  cx.timer.every(200, (cx) => {
    syncDraft(view, cx);
    const work = view.work;
    const found = shared(RESULT);
    if (!work.sending || found?.token !== tokenOf(work.target.repo)) return;
    setShared(RESULT, null);
    settle(view, cx);
  });
}

// Escape, the X and Cancel all come here: what was typed is saved.
export function closeWork(view) {
  const fields = view.work?.fields;
  if (!fields) return;
  if (!view.work.sending) {
    const draft = view.pending ?? stored(view.work.target.repo);
    view.pending = editDraft(draft, { text: fields.text.value(), title: fields.title.value() });
  }
  flush(view);
}

function change(view, next, cx) {
  view.pending = null;
  save(next);
  cx.notify();
}

// The factory view sends, so that closing the dialog does not cut the call off.
function send(view, again, cx) {
  const work = view.work;
  syncDraft(view, cx);
  flush(view);
  work.sending = sentOf(stored(work.target.repo));
  work.sent = null;
  work.checked = "";
  ask({ type: "submit", token: tokenOf(work.target.repo), target: work.target, again });
  cx.notify();
}

function settle(view, cx) {
  const work = view.work;
  const { sending, fields, target } = work;
  work.sending = null;
  const draft = stored(target.repo);
  if (draft.submit.state === "sent") {
    work.sent = { id: draft.submit.id, kind: sending.kind };
    // What was typed meanwhile is kept.
    const left = { text: fields.text.value(), title: fields.title.value() };
    if (left.text !== sending.text) change(view, editDraft(draft, left), cx);
    else {
      fields.text.set_value("");
      fields.title.set_value("");
    }
  }
  cx.notify();
}

// An order has no key: the owner looks for it before it is sent again.
function check(view, cx) {
  const work = view.work;
  const { repo } = work.target;
  work.checked = "Reading the orders…";
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const projects = await readProjects(exec);
      const draft = stored(repo);
      const orders = projects.find((p) => p.repo === repo)?.orders ?? [];
      const found = orders.filter((o) => o.title === draft.title.trim()).map((o) => o.order);
      work.checked = found.length
        ? `Orders with this title: ${found.join(", ")}. It may have arrived.`
        : "No order has this title.";
      save(refreshed(draft));
    } catch (e) {
      work.checked = `The orders cannot be read: ${e.message ?? e}`;
    }
    ask({ type: "stale" });
    cx.notify();
  });
}

function show(view) {
  const { target, sent } = view.work;
  run("layout.show", { id: "factory" });
  setShared(OPEN, false);
  ask({ type: "project" });
  if (sent.kind === "request") view.changeView({ project: target.repo, filter: "request" });
  else {
    view.changeView({
      project: target.repo,
      filter: null,
      open: { [`${target.repo}\n${sent.id}`]: true },
      groups: { "Needs you": true, "In progress": true, Waiting: true },
    });
  }
  closeSelf();
}

const note = (value, color) => div().flex_none().whitespace_normal().text_size(12.5).line_height(1.45).text_color(color).child(value);
const part = (t, title, ...children) => v_flex().flex_none().gap(8).child(label(t, title)).children(children);

function tile(view, t, draft, [kind, mark, title, about], locked) {
  const on = draft.kind === kind;
  return C.control(t, `studio-kind-${kind}`, locked ? null : (cx) => change(view, setKind(draftIn(view), kind), cx),
    { name: on ? `${title}, selected` : title, role: "radio_button", hover: locked ? undefined : (s) => s.bg(t.selected) })
    .flex().flex_col().items_start().flex_1().flex_basis(0).min_w(0).p(12).gap(6).rounded(10)
    .bg(on ? t.selected : t.raised).border_color(on ? t.accent : t.border)
    .child(icon(mark, 16, on ? t.accent : t.muted))
    .child(text(title, 13).font_semibold())
    .child(div().w_full().whitespace_normal().text_size(12).line_height(1.45).text_color(t.muted).child(about));
}

const projectLine = (t, project) =>
  h_flex().flex_1().min_w(0).gap(10).items_center()
    .child(icon("folder", 15, t.muted))
    .child(text(project.label, 13).font_semibold())
    .child(div().flex_1().min_w(0).truncate().text_size(12).font_family(MONO).text_color(t.muted).child(project.repo));

function repository(view, t, locked) {
  const projects = registered();
  const { target } = view.work;
  const select = C.control(t, "studio-repository", locked ? null : () => {
    view.choosing = !view.choosing;
  }, { name: target ? `Repository ${target.label}` : "Choose a repository" })
    .flex().items_center().w_full().h(36).px(12).gap(10).rounded(8).bg(t.background).border_color(t.input)
    .child(target ? projectLine(t, target) : div().flex_1().text_size(13).text_color(t.muted).child("Choose a repository"))
    .child(icon("chevron-down", 14, t.muted));
  return part(t, "Repository", select)
    .when(view.choosing, (el) => el.child(v_flex().id("repositories").flex_none().max_h(190).overflow_y_scroll().p(4).gap(2)
      .rounded(8).border(1).border_color(t.input).bg(t.background)
      .when(!projects.length, (list) => list.child(note("No project is registered. Onboard a repository first.", t.muted).p(6)))
      .children(projects.map((project) =>
        C.control(t, `studio-work-${project.repo}`, (cx) => lockWork(view, project, cx),
          { name: project.label, hover: (s) => s.bg(t.hover) })
          .flex().items_center().w_full().h(30).px(8).rounded(6)
          .when(project.repo === target?.repo, (row) => row.bg(t.selected))
          .child(projectLine(t, project))))));
}

function origins(view, t, draft) {
  const origin = originOf(draft);
  const set = (next, cx) => {
    view.work.confirm = "";
    change(view, next, cx);
  };
  const choice = (id, title, on, pick) =>
    C.control(t, id, pick, { name: on ? `${title}, selected` : title, role: "radio_button" })
      .flex().items_center().h(24).pr(6).gap(10).rounded(6)
      .child(radio(t, on))
      .child(text(title, 13));
  const rows = [
    h_flex().flex_none().gap(22)
      .child(choice("studio-origin-owner", "Mine", origin === "owner", (cx) => {
        syncDraft(view, cx);
        const current = draftIn(view);
        if (current.pasted && !current.foreign) view.work.confirm = "owner";
        else set(chooseOrigin(current, "owner"), cx);
      }))
      .child(choice("studio-origin-external", "Someone else's, pasted in", origin === "external",
        (cx) => set(chooseOrigin(draftIn(view), "external"), cx))),
  ];
  if (origin === "external" && draft.kind !== "request") {
    rows.push(note("Text from somewhere else can only be handed in as a request.", t.blocked));
  }
  if (view.work.confirm === "owner") {
    rows.push(h_flex().flex_none().gap(12).items_center()
      .child(note("Some of this looks pasted. Did you write all of it yourself?", t.accent).flex_1().min_w(0))
      .child(dialogButton(t, "studio-origin-confirm", "Yes, I wrote it", (cx) => {
        syncDraft(view, cx);
        set(chooseOrigin(draftIn(view), "owner", { confirmed: true }), cx);
      })));
  } else if (!origin && draft.origin === "owner") {
    rows.push(note("The text changed. Say again that it is yours.", t.accent));
  }
  return part(t, "Whose words are these?", ...rows);
}

function outcome(view, t, draft) {
  const { state, message, id } = draft.submit;
  const work = view.work;
  if (work.sending || state === "sending") return [note("Sending…", t.muted)];
  if (state === "refused") return [note(message, t.blocked)];
  // `work.sent` outlasts the draft that text typed meanwhile starts.
  const sent = work.sent ?? (state === "sent" ? { id, kind: draft.kind } : null);
  if (sent && state !== "unknown") {
    const name = sent.kind === "request" ? shortId(sent.id) : sent.id;
    return [h_flex().flex_none().gap(12).items_center()
      .child(note(`Handed in as ${name}. ${NEXT[sent.kind]}`, t.done).flex_1().min_w(0))
      .child(dialogButton(t, "studio-work-show", "Show it", () => {
        work.sent = sent;
        show(view);
      }))];
  }
  if (state !== "unknown") return [];
  const order = draft.kind !== "request";
  return [
    note(`The outcome is not known${message ? `: ${message}` : ""}.`, t.blocked),
    ...(work.checked && order ? [note(work.checked, t.muted)] : []),
    h_flex().flex_none().flex_wrap().gap(8)
      .when(!order, (el) => el.child(dialogButton(t, "studio-work-retry", "Retry with the same key",
        (cx) => send(view, false, cx), { kind: "primary" })))
      .when(order, (el) => el.child(dialogButton(t, "studio-work-check", "Refresh and check", (cx) => check(view, cx),
        { kind: draft.submit.refreshed ? undefined : "primary" })))
      .when(order && Boolean(draft.submit.refreshed), (el) => el.child(dialogButton(t, "studio-work-again", "Send again",
        (cx) => send(view, true, cx), { kind: "primary" })))
      .child(dialogButton(t, "studio-work-dismiss", "Keep the text, drop this send",
        (cx) => change(view, dismiss(draftIn(view)), cx))),
  ];
}

function discard(view, cx) {
  const work = view.work;
  work.confirm = "";
  work.fields.text.set_value("");
  work.fields.title.set_value("");
  const drafts = { ...shared(DRAFTS) };
  delete drafts[work.target.repo];
  view.pending = null;
  view.saves++;
  setShared(DRAFTS, drafts);
  cx.notify();
}

export function workDialog(view, t = theme()) {
  const work = view.work;
  const close = () => {
    closeWork(view);
    closeSelf();
  };
  const draft = work.fields ? draftIn(view) : draftOf({}, "");
  const { state } = draft.submit;
  const locked = Boolean(work.sending) || state === "sending" || state === "unknown";
  const discarding = work.confirm === "discard";
  const written = Boolean(draft.text || draft.title);

  const body = div().id("work-body").flex().flex_col().flex_1().min_h(0).overflow_y_scroll().px(24).py(12).gap(16)
    .child(h_flex().flex_none().gap(10).items_stretch().children(CHOICES.map((c) => tile(view, t, draft, c, locked || !work.fields))))
    .child(repository(view, t, locked));
  if (work.fields) {
    body
      .when(draft.kind !== "request", (el) => el.child(part(t, "Title", C.field(t, work.fields.title).h(34))))
      // The line under the field is there from the start, so that typing moves nothing.
      .child(part(t, "What do you want?", C.field(t, work.fields.text).h(104))
        .child(note(locked ? "Changes to the text are not saved until this send is settled."
          : "Drafts are saved as plain text in the Herdr home.", t.muted)))
      .when(!locked, (el) => el.child(origins(view, t, draft)))
      .children(outcome(view, t, draft))
      .when(draft.kind === "small", (el) => el.child(note(
        "A small change goes through the factory. A direct edit in the owner console is an uncommitted change in your checkout.",
        t.muted)));
  }

  const foot = h_flex().flex_none().h(68).px(24).pt(8).pb(20).gap(8).items_center()
    .child(div().flex_1().min_w(0).whitespace_normal().text_size(12.5).text_color(discarding ? t.blocked : t.muted)
      .child(discarding ? "Discard this draft? It cannot be brought back."
        : work.target ? `Goes to ${work.target.label} as ${GOES[draft.kind]}.` : "Choose a repository first."));
  if (discarding) {
    foot
      .child(dialogButton(t, "studio-work-keep", "Keep it", () => {
        work.confirm = "";
      }))
      .child(dialogButton(t, "studio-work-discard-yes", "Yes, discard", (cx) => discard(view, cx), { kind: "primary" }));
  } else {
    foot
      .when(!locked && written, (el) => el.child(C.tool(t, "studio-work-discard", "Discard draft", () => {
        work.confirm = "discard";
      }).h(32)))
      .child(dialogButton(t, "studio-work-close", "Cancel", close))
      .when(!locked && Boolean(work.fields), (el) => el.child(dialogButton(t, "studio-work-send", "Send",
        (cx) => send(view, false, cx), { kind: "primary", icon: path("send") })));
  }
  return backdrop(view, "churn-studio-new-work", close)
    // One height for every state, so that the dialog never moves.
    .child(sheet(t, 640).h(HEIGHT).child(dialogHead(t, "New Work", close)).child(body).child(foot));
}
