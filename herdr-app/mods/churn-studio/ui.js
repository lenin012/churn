// The brand's parts, drawn from the theme: icons, pills, chips and buttons.
import { div, image, svg } from "gpui-kit";
import { Button, h_flex, Popover, TextView, v_flex } from "gpui-base";
import { theme } from "herdr";
import * as C from "./controls.js";
import { markRuns, stepChoice } from "./work.js";

export const MONO = "JetBrains Mono";
// From this panel width the factory's groups stand side by side and an opened order has a column of its own.
export const COLUMNS = 1500;

// A running mark is Herdr's own spinner; the rest are Lucide at the brand's 1.75 stroke.
export const icon = (name, size, color) =>
  (name === "loader"
    ? svg(C.chrome("spinner")).spin(900)
    : svg(`mods/churn-studio/icons/${name}.svg`)).size(size).flex_none().text_color(color);

export const tint = (color, alpha = "26") => `${color.slice(0, 7)}${alpha}`;

export const text = (value, size = 13, color = theme().foreground) =>
  div().flex_none().text_size(size).text_color(color).child(value);

export const pill = (label, color, mark) =>
  h_flex().flex_none().h(22).px(8).gap(6).rounded(11).items_center().bg(tint(color))
    .when(Boolean(mark), (el) => el.child(icon(mark, 13, color)))
    .child(text(label, 12, color).font_semibold());

export const badge = (count, color, fill = tint(color)) =>
  h_flex().flex_none().h(20).min_w(20).px(6).rounded(10).items_center().justify_center().bg(fill)
    .child(text(`${count}`, 11.5, color).font_bold());

export const chip = (label, t) =>
  h_flex().flex_none().h(22).px(9).rounded(6).items_center().bg(t.raised).border(1).border_color(t.border)
    .child(text(label, 12, t.muted).font_medium());

const escaped = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// Text with its marks drawn. Only TextView wraps differently styled runs as one line, and only a marked line needs it.
export const marked = (id, value) =>
  v_flex().flex_none().children(value.split("\n").map((line, i) => {
    const runs = markRuns(line);
    if (!runs.some((run) => run.bold || run.code)) return div().whitespace_normal().child(line || " ");
    const html = runs.map(({ text, bold, code }) => {
      const inner = code ? `<code>${escaped(text)}</code>` : escaped(text);
      return bold ? `<b>${inner}</b>` : inner;
    });
    return TextView.html(`${id}-${i}`, `<p>${html.join("")}</p>`);
  }));

// A bare clickable box: the caller styles it.
export const press = (id, label, action) =>
  Button.new(id).flex().flex_none().items_center().accessibility_label(label).on_click(action);

export const path = (name) => `mods/churn-studio/icons/${name}.svg`;

export function ago(at) {
  const seconds = Math.max(0, Math.floor((Date.now() - (typeof at === "number" ? at : Date.parse(at))) / 1000));
  if (Number.isNaN(seconds)) return "";
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

export const card = (t) => div().rounded(10).border(1).border_color(t.border).bg(t.surface);

export const iconTile = (name, color, fill) =>
  h_flex().flex_none().size(30).rounded(8).bg(fill).items_center().justify_center().child(icon(name, 16, color));

export const raisedButton = (t, id, label, action, o = {}) =>
  C.button(t, id, label, action, { place: "panel", ...o }).h(28).px(12).rounded(7).font_semibold();

export const accentButton = (t, id, label, action) =>
  C.button(t, id, label, action, { kind: "primary", place: "panel" }).h(26).px(12).rounded(7).font_semibold();

// A button that shows the choice and opens the list. `view.openList` holds which list is open, `view.listAt` the row
// the arrow keys are on, and `view.listFocus` gives the list the keyboard.
export function dropdown(view, t, id, label, choices, value, pick) {
  const toggle = (open, cx) => {
    view.openList = open ? id : null;
    view.listAt = value;
    cx.notify();
    // The list can take the keyboard only once it is drawn.
    if (open) cx.timer.after(40, () => { if (view.openList === id) view.listFocus.focus(); });
  };
  const choose = (next, cx) => {
    view.openList = null;
    pick(next, cx);
  };
  const list = C.choices(t, `${id}-list`, choices, value, choose, { at: view.listAt })
    .track_focus(view.listFocus)
    // A press in the list does not reach what closes it from outside.
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_key_down((e, cx) => {
      if (e.key === "up" || e.key === "down") view.listAt = stepChoice(choices, view.listAt, e.key === "down" ? 1 : -1);
      else {
        if (e.key === "enter" || e.key === "space") choose(view.listAt, cx);
        else if (e.key === "escape") toggle(false, cx);
        else return;
        view.focus.focus();
      }
      cx.stop_propagation();
      cx.notify();
    });
  return Popover.new(id).anchor("top_right").open(view.openList === id).track_focus(view.listFocus)
    .on_open_change(toggle)
    .trigger(C.dropdown(t, `${id}-button`, label, null, { open: view.openList === id })
      .flex_none().h(31).px(12).rounded(8).border(1).border_color(t.input).text_size(13).font_semibold())
    .content(list);
}

// A dialog in the middle of the dimmed window. A press beside it closes it, as Escape does.
export const backdrop = (view, id, close) =>
  div().id(id).size_full().flex().flex_col().items_center().justify_center().text_color(theme().foreground)
    .track_focus(view.focus)
    // The press that closes does nothing else.
    .on_mouse_down("left", (_e, cx) => {
      close();
      cx.stop_propagation();
    });

export const sheet = (t, width) =>
  div().id("sheet").flex().flex_col().flex_none().w(width).max_h("92%").overflow_hidden().rounded(12).bg(t.popover)
    .border(1).border_color(t.input).shadow_lg()
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation());

// What opens from a button of the bar. Its copy fills more than the card, so that the card is as tall as what it holds.
export const popover = (t, width) =>
  div().flex().flex_col().flex_none().w(width).rounded(12).bg(t.popover).border(1).border_color(t.input).shadow_lg()
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation());

export const dialogHead = (t, title, close) =>
  h_flex().flex_none().px(24).pt(20).pb(4).gap(12).items_center()
    .child(div().flex_1().min_w(0).truncate().text_size(18).font_bold().child(title))
    .child(C.icon(t, "dialog-close", path("x"), "Close (Esc)", close, { place: "close" }));

export const dialogButton = (t, id, label, action, o = {}) =>
  C.button(t, id, label, action, o).px(16).font_semibold().text_size(13);

export const radio = (t, on) =>
  h_flex().flex_none().size(16).rounded(8).border(1).border_color(on ? t.accent : t.muted).items_center().justify_center()
    .when(on, (el) => el.bg(t.accent).child(div().size(6).rounded(3).bg(t.accent_foreground)));

export const label = (t, value) => text(value, 13, t.muted).font_semibold();

export const tilde = (path, home) => (home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);

// The place of a region that has nothing to show, or cannot tell. `mark`: an icon in a tile, or `face`, the path of
// an image in its place. `buttons`: up to two of `{ id, label, icon, action }`, the first one primary.
export function emptyState(t, { id, mark, face, tone = t.muted, title, line, buttons = [], link }) {
  const top = face
    ? image(face).w(40).h(58).flex_none()
    : h_flex().flex_none().size(40).rounded(10).items_center().justify_center()
      .bg(tone === t.muted ? t.raised : tint(tone)).child(icon(mark, 18, tone));
  return v_flex().id(id).flex_none().w_full().px(24).items_center()
    .child(top)
    .child(div().flex_none().mt(16).text_center().text_size(15).font_semibold().child(title))
    .child(div().flex_none().mt(8).w_full().max_w(300).whitespace_normal().text_center().line_height(1.5).text_size(13)
      .text_color(t.muted).child(line))
    .when(buttons.length > 0, (el) => el.child(h_flex().flex_none().mt(16).gap(8).flex_wrap().justify_center()
      .children(buttons.map((b, i) => C.button(t, b.id, b.label, b.action,
        { kind: i ? undefined : "primary", icon: b.icon && path(b.icon), place: "panel" })
        .h(32).px(12).rounded(8).font_semibold().text_size(13)))))
    .when(Boolean(link), (el) => el.child(press(link.id, link.label, link.action)
      .mt(12).h(32).px(12).rounded(8).hover((s) => s.bg(t.hover))
      .child(text(link.label, 13, t.muted).font_semibold())));
}
