import { View } from "gpui-kit";
import { v_flex } from "gpui-base";
import { checking, props, settings, theme } from "herdr";
import { bar, menu, welcome } from "./native.js";

export default class ChurnStudio extends View {
  init(_props, cx) {
    this.width = undefined;
    this.focus = cx.focus_handle();
    if (checking()) return;
    if (props()?.role === "menu") this.focus.focus();
  }

  zoom() {
    return settings().zoom || 1;
  }

  render() {
    const role = props()?.role;
    if (role === "menu") return menu(this);
    if (role === "factory") return this.factory();
    return bar(this);
  }

  factory() {
    const t = theme();
    const card = welcome(t);
    return v_flex()
      .id("churn-studio-factory")
      .size_full()
      .min_h(0)
      .pl(8)
      .text_size(12)
      .overflow_y_scrollbar()
      .when(Boolean(card), (el) => el.child(card));
  }
}
