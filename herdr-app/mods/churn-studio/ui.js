// The brand's parts, drawn from the theme: icons, pills, chips and buttons.
import { div, svg } from "gpui-kit";
import { Button, h_flex } from "gpui-base";
import { theme } from "herdr";
import * as C from "./controls.js";

export const MONO = "JetBrains Mono";

// A running mark is Herdr's own spinner; the rest are Lucide at the brand's 1.75 stroke.
export const icon = (name, size, color) =>
  (name === "loader"
    ? svg(C.chrome("spinner")).spin(900)
    : svg(`mods/churn-studio/icons/${name}.svg`)).size(size).flex_none().text_color(color);

export const tint = (color, alpha = "26") => `${color.slice(0, 7)}${alpha}`;

export const text = (value, size = 13, color = theme().foreground) =>
  div().flex_none().text_size(size).text_color(color).child(value);

export const pill = (label, color) =>
  h_flex().flex_none().h(22).px(8).rounded(11).items_center().bg(tint(color))
    .child(text(label, 12, color).font_semibold());

export const badge = (count, color, fill = tint(color)) =>
  h_flex().flex_none().h(20).min_w(20).px(6).rounded(10).items_center().justify_center().bg(fill)
    .child(text(`${count}`, 11.5, color).font_bold());

export const chip = (label, t) =>
  h_flex().flex_none().h(22).px(9).rounded(6).items_center().bg(t.raised).border(1).border_color(t.border)
    .child(text(label, 12, t.muted).font_medium());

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
