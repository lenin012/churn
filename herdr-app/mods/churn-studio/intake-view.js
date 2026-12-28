// The New Work panel and the command guide. `view` is the ChurnStudio copy that draws them.
import { div } from "gpui-kit";
import { Button, h_flex, Input, InputState, Textarea, TextareaState, v_flex } from "gpui-base";
import { exec, setShared, shared } from "herdr";
import { readProjects } from "./actions.js";
import { guide, PLACES } from "./commands.js";
import {
  chooseOrigin, dismiss, draftOf, editDraft, originOf, refreshed, restoreDrafts, setKind, submit, withDraft,
} from "./intake.js";
import { lockTarget } from "./project.js";

const DRAFTS = "churn.studio.drafts";
const SAVE_AFTER = 500;

const CHOICES = [
  ["request", "Describe a request", "“Sign-in should remember me for a week.” The curator asks what it needs to."],
  ["order", "Create a work order", "“Add a --json flag to the status command.” The factory plans, builds and checks it."],
  ["small", "Small change", "“Fix the typo in the help text.” Still built, reviewed and checked, without a plan."],
];
const NEXT = {
  request: "The curator reads it. Its questions or draft show under Needs you.",
  order: "The factory plans it, then builds, reviews and lands it. It shows in the work list.",
  small: "The factory builds, reviews and lands it. It shows in the work list.",
};

const line = (t, text, tone = "foreground") => div().flex_none().whitespace_normal().text_color(t[tone]).child(text);
const field = (t, element) =>
  element.px(10).rounded(8).border(1).border_color(t.input).bg(t.background).text_color(t.foreground);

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
    .on_click(action);
}
export const action = (t, id, label, primary, on) => button(t, id, label, primary, on).child(label);

// A row that is picked or not, with a line that says more.
function choice(t, id, title, about, on, pick) {
  return button(t, id, on ? `${title}, selected` : title, false, pick)
    .when(on, (el) => el.bg(t.selected))
    .child(v_flex().flex_1().min_w(0)
      .child(div().font_semibold().child(`${on ? "● " : "○ "}${title}`))
      .when(Boolean(about), (el) => el.child(div().whitespace_normal().text_color(t.muted).child(about))));
}

export function loadDrafts(view) {
  view.drafts = restoreDrafts(shared(DRAFTS));
  setShared(DRAFTS, view.drafts);
}

const store = (view) => ({
  get: () => view.drafts,
  set: (drafts) => {
    view.drafts = drafts;
    setShared(DRAFTS, drafts);
  },
});

const draftIn = (view) => draftOf(view.drafts, view.work.target.repo);

// Takes what the fields hold into the draft, and saves it a little later.
export function syncDraft(view, cx) {
  const work = view.work;
  if (!work?.fields) return;
  const draft = draftIn(view);
  const next = editDraft(draft, { text: work.fields.text.value(), title: work.fields.title.value() });
  if (next === draft) return;
  view.drafts = withDraft(view.drafts, next);
  work.confirm = "";
  const save = ++view.saves;
  cx.timer.after(SAVE_AFTER, () => {
    if (save === view.saves) setShared(DRAFTS, view.drafts);
  });
  cx.notify();
}

// Text states cannot be made in render, so this runs in a click or a task.
function fieldsFor(view, draft) {
  const fields = {
    title: InputState.new({ placeholder: "A title of one line", value: draft.title }),
    text: TextareaState.new({ rows: 6, placeholder: "What you want", value: draft.text }),
  };
  // The panel also reads the fields on a timer, should a change not be reported.
  for (const state of Object.values(fields)) state.on?.("change", (_event, cx) => syncDraft(view, cx));
  return fields;
}

// The project is locked here: the panel does not follow a later selection.
function lockWork(view, project, cx) {
  const target = lockTarget(project);
  view.work = { target, fields: null, confirm: "", sent: null };
  view.work.fields = fieldsFor(view, draftIn(view));
  cx.notify();
}

export function openWork(view, selected, cx) {
  syncDraft(view, cx);
  view.onboard = null;
  view.action = null;
  view.switcher = false;
  const project = view.projects?.find((p) => p.repo === selected && p.registered);
  if (project) lockWork(view, project, cx);
  else {
    view.work = { target: null };
    cx.notify();
  }
}

export function closeWork(view) {
  if (!view.work) return;
  view.work = null;
  setShared(DRAFTS, view.drafts);
}

function change(view, next, cx) {
  view.drafts = withDraft(view.drafts, next);
  setShared(DRAFTS, view.drafts);
  cx.notify();
}

function send(view, again, cx) {
  const work = view.work;
  syncDraft(view, cx);
  const { target, fields } = work;
  const before = draftIn(view);
  const sent = { text: before.text, title: before.title, kind: before.kind };
  work.sent = null;
  work.checked = "";
  // `submit` saves the draft as "sending", with its key, before its first await.
  const sending = submit({ exec, store: store(view) }, target, { again });
  cx.notify();
  cx.spawn(async (cx) => {
    const draft = await sending;
    view.stale = true;
    if (draft.submit.state === "sent") {
      setShared("churn.sent", Date.now());
      work.sent = { id: draft.submit.id, kind: sent.kind };
      // What was typed meanwhile is kept.
      const left = { text: fields.text.value(), title: fields.title.value() };
      if (left.text !== sent.text) change(view, editDraft(draft, left), cx);
      else {
        fields.text.set_value("");
        fields.title.set_value("");
      }
    } else if (draft.submit.state === "unknown") setShared("churn.sent", Date.now());
    cx.notify();
  });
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
      const draft = draftOf(view.drafts, repo);
      const orders = projects.find((p) => p.repo === repo)?.orders ?? [];
      const found = orders.filter((o) => o.title === draft.title.trim()).map((o) => o.order);
      work.checked = found.length
        ? `Orders with this title: ${found.join(", ")}. It may have arrived.`
        : "No order has this title.";
      view.drafts = withDraft(view.drafts, refreshed(draft));
      setShared(DRAFTS, view.drafts);
    } catch (e) {
      work.checked = `The orders cannot be read: ${e.message ?? e}`;
    }
    view.stale = true;
    cx.notify();
  });
}

function show(view, cx) {
  const { target, sent } = view.work;
  closeWork(view);
  if (sent.kind === "request") return view.change({ project: target.repo, filter: "request" }, cx);
  view.change({
    project: target.repo,
    filter: null,
    open: { [`${target.repo}\n${sent.id}`]: true },
    groups: { "Needs you": true, "In progress": true, Waiting: true },
  }, cx);
}

function picker(view, t) {
  const projects = (view.projects ?? []).filter((project) => project.registered);
  return [
    line(t, projects.length ? "Which project is it for?" : "No project is registered. Onboard a repository first.", "muted"),
    ...projects.map((project) =>
      button(t, `studio-work-${project.repo}`, project.label, false, (_e, cx) => lockWork(view, project, cx))
        .child(v_flex().flex_1().min_w(0)
          .child(div().font_semibold().child(project.label))
          .child(div().truncate().text_color(t.muted).child(project.repo)))),
  ];
}

function originRows(view, t, draft) {
  const origin = originOf(draft);
  const set = (next, cx) => {
    view.work.confirm = "";
    change(view, next, cx);
  };
  const rows = [
    line(t, "Whose words are these?").font_semibold(),
    choice(t, "studio-origin-owner", "I typed this myself", "", origin === "owner", (_e, cx) => {
      syncDraft(view, cx);
      const current = draftIn(view);
      if (current.pasted && !current.foreign) {
        view.work.confirm = "owner";
        cx.notify();
      } else set(chooseOrigin(current, "owner"), cx);
    }),
    choice(t, "studio-origin-external", "It came from somewhere else", "It can only be handed in as a request.",
      origin === "external", (_e, cx) => set(chooseOrigin(draftIn(view), "external"), cx)),
  ];
  if (view.work.confirm === "owner") {
    rows.push(line(t, "Some of this looks pasted. Did you write all of it yourself?", "accent"),
      h_flex().flex_none().child(action(t, "studio-origin-confirm", "Yes, I wrote it", false, (_e, cx) => {
        syncDraft(view, cx);
        set(chooseOrigin(draftIn(view), "owner", { confirmed: true }), cx);
      })));
  } else if (!origin && draft.origin === "owner") {
    rows.push(line(t, "The text changed. Say again that you typed it.", "accent"));
  }
  return rows;
}

function outcome(view, t, draft) {
  const { state, message, id } = draft.submit;
  const work = view.work;
  if (state === "sending") return [line(t, "Sending…", "muted")];
  if (state === "refused") return [line(t, message, "blocked")];
  // `work.sent` outlasts the draft that text typed meanwhile starts.
  const sent = work.sent ?? (state === "sent" ? { id, kind: draft.kind } : null);
  if (sent && state !== "unknown") {
    return [
      line(t, `Handed in as ${sent.id}. ${NEXT[sent.kind]}`),
      h_flex().flex_none().child(action(t, "studio-work-show", `Show ${sent.id}`, false, (_e, cx) => {
        work.sent = sent;
        show(view, cx);
      })),
    ];
  }
  if (state !== "unknown") return [];
  const order = draft.kind !== "request";
  return [
    line(t, `The outcome is not known${message ? `: ${message}` : ""}.`, "blocked"),
    ...(work.checked && order ? [line(t, work.checked, "muted")] : []),
    h_flex().flex_none().flex_wrap().gap(8)
      .when(!order, (el) => el.child(action(t, "studio-work-retry", "Retry with the same key", true,
        (_e, cx) => send(view, false, cx))))
      .when(order, (el) => el.child(action(t, "studio-work-check", "Refresh and check", !draft.submit.refreshed,
        (_e, cx) => check(view, cx))))
      .when(order && Boolean(draft.submit.refreshed), (el) => el.child(action(t, "studio-work-again", "Send again", true,
        (_e, cx) => send(view, true, cx))))
      .child(action(t, "studio-work-dismiss", "Keep the text, drop this send", false,
        (_e, cx) => change(view, dismiss(draftIn(view)), cx))),
  ];
}

export function workPanel(view, t) {
  const work = view.work;
  const close = action(t, "studio-work-close", "Close", false, (_e, cx) => {
    syncDraft(view, cx);
    closeWork(view);
    cx.notify();
  });
  const panel = v_flex().flex_none().w_full().gap(8).px(8).child(line(t, "New Work").font_semibold());
  if (!work.target) return panel.children(picker(view, t)).child(h_flex().flex_none().child(close));

  const draft = draftIn(view);
  const locked = draft.submit.state === "sending" || draft.submit.state === "unknown";
  const discard = work.confirm === "discard";
  return panel
    .child(line(t, `${work.target.label} · ${work.target.repo}`, "muted"))
    .children(CHOICES.map(([kind, title, about]) =>
      choice(t, `studio-kind-${kind}`, title, about, draft.kind === kind, (_e, cx) =>
        change(view, setKind(draftIn(view), kind), cx))))
    .child(line(t, "A small change goes through the factory. A direct edit in the owner console is an uncommitted change in your checkout.", "muted"))
    .when(draft.kind !== "request", (el) => el.child(field(t, Input.new(work.fields.title)).h(32)))
    .child(field(t, Textarea.new(work.fields.text)).h(120))
    .child(line(t, "Drafts are saved as plain text in the Herdr home.", "muted"))
    .when(locked, (el) => el.child(line(t, "Changes to the text are not saved until this send is settled.", "muted")))
    .when(!locked, (el) => el.children(originRows(view, t, draft)))
    .children(outcome(view, t, draft))
    .when(discard, (el) => el.child(line(t, "Discard this draft? It cannot be brought back.", "blocked")))
    .child(h_flex().flex_none().flex_wrap().gap(8)
      .when(!locked && !discard, (el) => el.child(action(t, "studio-work-send", "Hand in", true,
        (_e, cx) => send(view, false, cx))))
      .when(!locked && !discard, (el) => el.child(action(t, "studio-work-discard", "Discard", false, (_e, cx) => {
        work.confirm = "discard";
        cx.notify();
      })))
      .when(discard, (el) => el
        .child(action(t, "studio-work-discard-yes", "Yes, discard", true, (_e, cx) => {
          work.confirm = "";
          work.fields.text.set_value("");
          work.fields.title.set_value("");
          const drafts = { ...view.drafts };
          delete drafts[work.target.repo];
          view.drafts = drafts;
          view.saves++;
          setShared(DRAFTS, drafts);
          cx.notify();
        }))
        .child(action(t, "studio-work-keep", "Keep it", false, (_e, cx) => {
          work.confirm = "";
          cx.notify();
        })))
      .child(close));
}

// A read-only use of a text field, so that a command can be selected where Copy does not work.
export function toggleGuide(view, repo, cx) {
  view.guide = view.guide
    ? null
    : {
      repo,
      note: "",
      rows: guide(repo).map((entry) => ({ ...entry, field: InputState.new({ value: entry.command }) })),
    };
  cx.notify();
}

export function guideRows(view, t) {
  const { rows, note } = view.guide;
  return [
    line(t, "Copy, or select the text. Studio runs none of these.", "muted").px(8),
    ...(note ? [line(t, note, "accent").px(8)] : []),
    ...rows.map((entry, i) =>
      v_flex().flex_none().gap(2).px(8)
        .child(h_flex().gap(6).items_center()
          .child(field(t, Input.new(entry.field)).flex_1().min_w(0).h(30))
          .child(action(t, `studio-copy-${i}`, "Copy", false, (_e, cx) => {
            try {
              cx.write_to_clipboard(entry.command);
              view.guide.note = `Copied: ${entry.command}`;
            } catch (e) {
              view.guide.note = `Copy is not available, so select the text. ${e.message ?? e}`;
            }
            cx.notify();
          })))
        .child(line(t, entry.label, "muted"))),
    ...PLACES.map((place) => line(t, place, "muted").px(8)),
  ];
}
