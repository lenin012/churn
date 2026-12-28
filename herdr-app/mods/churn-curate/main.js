// Requests to the curator, from `churn curate list --json`: type a new one, answer its questions, or hand in its drafts.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { exec, theme, props, closeOverlay, shared, setShared, checking, run } from "herdr";

// The shell reads the environment, which a mod cannot.
const CHURN = 'state="${CHURN_STATE_DIR:-$HOME/.local/state/churn}"; churn="${CHURN_COMMAND:-$state/bin/churn}"';
const CALL = `${CHURN}; "$churn" "$@"`;
// $1 goes into a new file, whose path follows the last argument.
const CALL_WITH_FILE = `${CHURN}; mkdir -p "$state/intake" && file=$(mktemp "$state/intake/XXXXXX") && printf %s "$1" >"$file" || exit; shift; "$churn" "$@" "$file"`;

// State -> its words and theme colour.
const STATES = {
  running: ["The curator is working", "working"],
  asked: ["Has questions for you", "accent"],
  drafted: ["Draft ready", "done"],
  failed: ["Failed", "blocked"],
  handed_in: ["Handed in", "muted"],
  discarded: ["Discarded", "muted"],
};

async function churn(script, args) {
  const r = await exec("sh", ["-c", script, "churn", ...args]);
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1) || `churn exited ${r.code}`);
  return r.stdout;
}

export default class FactoryCurate extends View {
  init(_props, cx) {
    this.factories = null;
    this.repo = null;
    this.requests = null;
    this.output = null;
    this.readError = "";
    this.reading = false;
    this.error = "";
    this.sending = false;
    // The one open form, under its request's row.
    this.form = null;
    this.answering = false;
    // The id of the request being handed in, and the last hand-in that failed.
    this.handingIn = null;
    this.handInError = null;
    this.handle = cx.focus_handle();
    this.text = TextareaState.new({ rows: 4, placeholder: "What you want, in your own words" });
    this.text.focus();
    cx.timer.after(600, () => this.text.focus());
    if (checking()) return;
    this.load(cx);
    this.read(cx);
    cx.timer.every(5000, (cx) => this.read(cx));
  }

  load(cx) {
    cx.spawn(async (cx) => {
      try {
        this.factories = JSON.parse(await churn(CALL, ["factories", "--json"])).factories;
        if (this.factories.length === 1) this.repo = this.factories[0].repo;
      } catch (e) {
        this.error = `Cannot list the repositories: ${e.message ?? e}`;
      }
      cx.notify();
    });
  }

  read(cx) {
    if (this.reading) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      let { requests, output } = this;
      let readError = "";
      try {
        const stdout = await churn(CALL, ["curate", "list", "--json"]);
        if (stdout !== output) requests = JSON.parse(stdout).requests;
        output = stdout;
      } catch (e) {
        readError = `Cannot read the requests: ${e.message ?? e}`;
      }
      const changed = output !== this.output || readError !== this.readError;
      Object.assign(this, { requests, output, readError, reading: false });
      if (changed) cx.notify();
    });
  }

  submit(cx) {
    if (this.sending) return;
    const text = this.text.value();
    if (!this.repo || !text.trim()) {
      this.error = "Pick a repository and write a request.";
      cx.notify();
      return;
    }
    this.sending = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await churn(CALL_WITH_FILE, [text, "curate", "new", "--repo", this.repo, "--text-file"]);
        this.text.set_value("");
        this.read(cx);
      } catch (e) {
        this.error = e.message ?? String(e);
      }
      this.sending = false;
      cx.notify();
    });
  }

  // Called from a click, because text states cannot be created in render.
  open(request, cx) {
    const form = { id: request.request, at: request.updatedAt, error: "" };
    if (request.state === "asked") {
      form.questions = request.entries.at(-1).questions.map((q) => ({ ...q, picked: null, words: InputState.new({ placeholder: "In your own words" }) }));
    } else {
      form.retry = TextareaState.new({ rows: 4, value: "Try again." });
    }
    this.form = form;
    cx.notify();
  }

  answer(cx) {
    const form = this.form;
    if (this.answering) return;
    let text;
    if (form.questions) {
      const answers = form.questions.map((q) => [q.picked, q.words.value().trim()].filter(Boolean));
      if (answers.some((a) => !a.length)) return this.refuse("Answer every question first.", cx);
      // `churn` treats every name in an answer as approved by the owner, so the
      // text holds neither the question nor the options that were not picked.
      text = answers.map((a, i) => `${i + 1}. ${form.questions[i].field}: ${a.join(" ")}`).join("\n");
    } else {
      text = form.retry.value();
      if (!text.trim()) return this.refuse("Write something first.", cx);
    }
    this.answering = true;
    form.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await churn(CALL_WITH_FILE, [text, "curate", "answer", form.id, "--text-file"]);
        if (this.form === form) this.form = null;
        this.read(cx);
      } catch (e) {
        form.error = e.message ?? String(e);
      }
      this.answering = false;
      cx.notify();
    });
  }

  refuse(message, cx) {
    this.form.error = message;
    cx.notify();
  }

  handIn(id, cx) {
    if (this.handingIn) return;
    this.handingIn = id;
    this.handInError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await churn(CALL, ["curate", "hand-in", id]);
        // So that the button goes now and not at the next poll.
        const request = this.requests.find((r) => r.request === id);
        if (request) request.state = "handed_in";
        // An open roster reads again when this changes.
        setShared("churn.sent", Date.now());
        this.read(cx);
      } catch (e) {
        this.handInError = { id, message: e.message ?? String(e) };
      }
      this.handingIn = null;
      cx.notify();
    });
  }

  openRoster(cx) {
    const sent = Date.now();
    setShared("churn.sent", sent);
    cx.timer.after(300, () => {
      // mod.open closes an open roster, so only call it if none answered.
      if (shared("churn.seen") !== sent) run("mod.open", { name: "churn-roster" });
      closeOverlay(props().overlay);
    });
  }

  key(e, cx) {
    if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); }
  }

  field(element, t) {
    return element.px(10).rounded(8).border(1).border_color(t.input).bg(t.background).text_color(t.foreground);
  }

  button(id, label, primary, t, action) {
    return h_flex()
      .id(id)
      .h(32)
      .px(14)
      .items_center()
      .rounded(8)
      .border(1)
      .border_color(primary ? t.solid : t.input)
      .bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .cursor_pointer()
      .hover((s) => s.opacity(0.88))
      .on_click(action)
      .child(label);
  }

  repositories(t) {
    const label = (text) => div().text_color(t.dim).child(text);
    if (!this.factories) return [label(this.error ? "" : "Loading repositories...")];
    if (!this.factories.length) return [label("No repository has a factory yet.")];
    return [
      h_flex()
        .flex_wrap()
        .gap(6)
        .children(
          this.factories.map((f) =>
            this.button(`repo-${f.repo}`, f.name, f.repo === this.repo, t, (_e, cx) => {
              this.repo = f.repo;
              cx.notify();
            }),
          ),
        ),
      label(this.repo ?? "Pick one").truncate(),
    ];
  }

  // Long option texts wrap, so these have no fixed height.
  option(q, i, option, j, t) {
    const picked = q.picked === option;
    return div()
      .id(`option-${i}-${j}`)
      .px(12)
      .py(8)
      .rounded(8)
      .border(1)
      .border_color(picked ? t.solid : t.input)
      .bg(picked ? t.solid : t.raised)
      .text_color(picked ? t.solid_foreground : t.foreground)
      .cursor_pointer()
      .hover((s) => s.opacity(0.88))
      .on_click((_e, cx) => {
        q.picked = q.picked === option ? null : option;
        cx.notify();
      })
      .child(option === q.default ? `${option} (suggested)` : option);
  }

  formRows(request, t) {
    const form = this.form;
    const full = v_flex().text_color(t.dim).children(request.text.split("\n").map((line) => div().child(line || " ")));
    const fields = form.questions
      ? form.questions.map((q, i) =>
          v_flex()
            .gap(6)
            .child(div().font_semibold().child(`${i + 1}. ${q.question}`))
            .children(q.options.map((option, j) => this.option(q, i, option, j, t)))
            .child(this.field(Input.new(q.words), t).h(32)),
        )
      : [this.field(Textarea.new(form.retry), t).h(90)];
    return v_flex()
      .gap(12)
      .child(full)
      .children(fields)
      .when(!!form.error, (el) => el.child(div().text_color(t.blocked).child(form.error)))
      .child(
        h_flex()
          .justify_end()
          .child(this.button("answer", this.answering ? "Sending..." : "Send", true, t, (_e, cx) => this.answer(cx))),
      );
  }

  card(t, lines) {
    return v_flex()
      .gap(4)
      .p(10)
      .rounded(8)
      .border(1)
      .border_color(t.input)
      .children(lines.map((line) => div().child(line)));
  }

  draftRows(request, t) {
    const entry = request.entries.findLast((e) => e.kind === "order" || e.kind === "feature");
    const { order, feature } = entry;
    // A handed-in draft shows only titles.
    if (request.state === "handed_in") {
      const titles = order ? [order.title] : feature.slices.map((s) => s.title);
      return v_flex().gap(4).text_color(t.muted).children(titles.map((title) => div().child(title)));
    }
    const guesses = (list) => list.map((a) => `Guess: ${a.text}`);
    const paths = (label, list) => (list.length ? [`${label}: ${list.join(", ")}`] : []);
    let rows;
    if (order) {
      rows = [
        this.card(t, [
          order.title,
          ...paths("Changes", order.scope.change),
          ...paths("Adds", order.scope.add),
          ...order.outcome.map((o) => o.text),
          ...guesses(order.assumptions),
        ]),
      ];
    } else {
      // A feature keeps its guesses itself; each names its slice in `field`.
      const about = (a, slice) => a.field.split(/\W+/).includes(slice.id);
      const general = feature.assumptions.filter((a) => !feature.slices.some((s) => about(a, s)));
      rows = [
        div().font_semibold().child(feature.title),
        ...guesses(general).map((line) => div().child(line)),
        ...feature.slices.map((s) =>
          this.card(t, [
            `${s.id} · ${s.title}`,
            s.change,
            s.outcome,
            ...guesses(feature.assumptions.filter((a) => about(a, s))),
            ...(s.after.length ? [`Waits for ${s.after.join(", ")}`] : []),
          ]),
        ),
      ];
    }
    const failed = this.handInError?.id === request.request;
    return v_flex()
      .gap(6)
      .children(rows)
      .when(failed, (el) => el.child(div().text_color(t.blocked).child(this.handInError.message)))
      .child(
        h_flex()
          .justify_end()
          .child(
            this.button(`hand-in-${request.request}`, this.handingIn === request.request ? "Handing in..." : "Hand in", true, t, (_e, cx) =>
              this.handIn(request.request, cx),
            ),
          ),
      );
  }

  row(request, t) {
    const [words, color] = STATES[request.state];
    const action = { asked: "Answer", failed: "Try again" }[request.state];
    // A form made for an earlier updatedAt would show old questions.
    const open = action && this.form?.id === request.request && this.form.at === request.updatedAt;
    return v_flex()
      .gap(6)
      .child(
        h_flex()
          .gap(10)
          .child(div().font_semibold().child(request.name))
          .child(div().flex_1().min_w(0).truncate().child(request.text.split("\n")[0]))
          .child(div().text_color(t[color]).child(words)),
      )
      .when(request.state === "failed", (el) => el.child(div().text_color(t.blocked).child(request.reason ?? "")))
      .when(!!action && !open, (el) =>
        el.child(h_flex().child(this.button(`open-${request.request}`, action, false, t, (_e, cx) => this.open(request, cx)))),
      )
      .when(!!open, (el) => el.child(this.formRows(request, t)))
      .when(request.state === "drafted" || request.state === "handed_in", (el) => el.child(this.draftRows(request, t)));
  }

  render() {
    const t = theme();
    let note = null;
    if (!this.requests) note = this.readError ? null : "Loading...";
    else if (!this.requests.length) note = "No requests yet.";
    return v_flex()
      .id("churn-curate")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .min_h(0)
      .p(18)
      .gap(6)
      .bg(t.popover)
      .text_size(12)
      .text_color(t.foreground)
      .child(
        h_flex()
          .justify_between()
          .items_center()
          .child(div().text_size(15).font_semibold().child("Curator requests"))
          .child(this.button("roster", "Open the roster", false, t, (_e, cx) => this.openRoster(cx))),
      )
      .children(this.repositories(t))
      .child(this.field(Textarea.new(this.text), t).h(80))
      .when(!!this.error, (el) => el.child(div().text_color(t.blocked).child(this.error)))
      .child(
        h_flex()
          .justify_end()
          .child(this.button("send", this.sending ? "Sending..." : "Send to the curator", true, t, (_e, cx) => this.submit(cx))),
      )
      .when(!!this.readError, (el) => el.child(div().text_color(t.blocked).child(this.readError)))
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(16)
          .children(note ? [div().text_color(t.muted).child(note)] : [])
          .children((this.requests ?? []).map((request) => this.row(request, t))),
      );
  }
}
