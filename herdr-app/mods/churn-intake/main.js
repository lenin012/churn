// The factory's dialogs: a new work order, or with props().order a reply to one.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, Switch } from "gpui-base";
import { exec, theme, props, closeOverlay, shared, setShared, checking, notify, run } from "herdr";

// The shell reads the environment, which a mod cannot.
const CHURN = 'state="${CHURN_STATE_DIR:-$HOME/.local/state/churn}"; churn="${CHURN_COMMAND:-$state/bin/churn}"';
const CALL = `${CHURN}; "$churn" "$@"`;
// $1 goes into a new file, whose path follows the last argument.
const CALL_WITH_FILE = `${CHURN}; mkdir -p "$state/intake" && file=$(mktemp "$state/intake/XXXXXX") && printf %s "$1" >"$file" || exit; shift; "$churn" "$@" "$file"`;
const MERGE_WARNING = "A merge is running: this reply may not be read";

async function churn(script, args) {
  const r = await exec("sh", ["-c", script, "churn", ...args]);
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1) || `churn exited ${r.code}`);
  return r;
}

export default class FactoryIntake extends View {
  init(_props, cx) {
    this.order = props()?.order;
    this.error = "";
    this.busy = false;
    this.handle = cx.focus_handle();
    this.goal = TextareaState.new({ rows: 6, placeholder: this.order ? "Your answer" : "What must be true when the work is done" });
    let first = this.goal;
    if (!this.order) {
      this.factories = null;
      this.repo = null;
      this.direct = false;
      this.title = InputState.new({ placeholder: "One line" });
      this.title.on("submit", () => this.goal.focus());
      first = this.title;
      if (!checking()) this.load(cx);
    }
    first.focus();
    cx.timer.after(600, () => first.focus());
  }

  load(cx) {
    cx.spawn(async (cx) => {
      try {
        this.factories = JSON.parse((await churn(CALL, ["factories", "--json"])).stdout).factories;
        if (this.factories.length === 1) this.repo = this.factories[0].repo;
      } catch (e) {
        this.error = `Cannot list the repositories: ${e.message ?? e}`;
      }
      cx.notify();
    });
  }

  submit(cx) {
    if (this.busy) return;
    const text = this.goal.value();
    let args;
    let title;
    if (this.order) {
      if (!text.trim()) return this.fail("Write a reply first.", cx);
      args = [text, "say", this.order, "--text-file"];
    } else {
      title = this.title.value().trim();
      if (!this.repo || !title || !text.trim()) return this.fail("Pick a repository, then give a title and a goal.", cx);
      args = [text, "order", "--repo", this.repo, "--title", title, ...(this.direct ? ["--direct"] : []), "--goal-file"];
    }
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const { stderr } = await churn(CALL_WITH_FILE, args);
        const sent = Date.now();
        // The roster reads again when this changes.
        setShared("churn.sent", sent);
        if (this.order) {
          if (stderr.split("\n").includes(MERGE_WARNING)) notify({ title: MERGE_WARNING, level: "warning" });
          return closeOverlay(props().overlay);
        }
        notify({ title: `Handed in: ${title}`, level: "success" });
        cx.timer.after(300, () => {
          // mod.open closes an open roster, so only call it if none answered.
          if (shared("churn.seen") !== sent) run("mod.open", { name: "churn-roster" });
          closeOverlay(props().overlay);
        });
      } catch (e) {
        this.busy = false;
        this.fail(e.message ?? String(e), cx);
      }
    });
  }

  fail(message, cx) {
    this.error = message;
    cx.notify();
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

  direct_switch(t) {
    return h_flex()
      .gap(8)
      .items_center()
      .child(
        Switch.new("direct")
          .checked(this.direct)
          .accessibility_label("Small change: skip the plan")
          .on_change((on, cx) => {
            this.direct = on;
            cx.notify();
          })
          .w(32)
          .h(18)
          .p(2)
          .flex()
          .rounded(9)
          .cursor_pointer()
          .bg(this.direct ? t.accent : t.input)
          .when(this.direct, (el) => el.justify_end())
          .child(div().size(14).rounded(7).bg(t.background)),
      )
      .child("Small change: skip the plan");
  }

  render() {
    const t = theme();
    const label = (text) => div().pt(6).text_color(t.dim).child(text);
    const heading = this.order ? `Reply to ${props().title}` : "New work order";
    const send = this.order ? "Send reply" : "Hand in";
    return v_flex()
      .id("churn-intake")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .min_h(0)
      .p(18)
      .gap(6)
      .bg(t.popover)
      .text_size(12)
      .text_color(t.foreground)
      .child(div().truncate().text_size(15).font_semibold().child(heading))
      .when(!this.order, (el) =>
        el
          .child(label("Repository"))
          .children(this.repositories(t))
          .child(label("Title"))
          .child(this.field(Input.new(this.title), t).h(32))
          .child(label("Goal")),
      )
      .child(this.field(Textarea.new(this.goal), t).h(120))
      .when(!this.order, (el) => el.child(this.direct_switch(t)))
      .when(!!this.error, (el) => el.child(div().text_color(t.blocked).child(this.error)))
      .child(
        h_flex()
          .pt(10)
          .gap(8)
          .justify_end()
          .child(this.button("cancel", "Cancel", false, t, () => closeOverlay(props().overlay)))
          .child(this.button("send", this.busy ? "Sending..." : send, true, t, (_e, cx) => this.submit(cx))),
      );
  }
}
