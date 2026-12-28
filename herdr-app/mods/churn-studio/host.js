// Studio's dialogs and popovers are overlays, each a copy of its own, and closing a copy drops its pending calls. So an
// overlay draws and asks, and a copy that stays in the layout does what has to outlast it.
import { closeOverlay, openOverlay, props, setShared } from "herdr";

// What an overlay asks of the factory view.
export const ASK = "churn.studio.ask";
// `{token, result}`: what came of it, for the overlay that asked, should it still be open.
export const RESULT = "churn.studio.result";
export const DRAFTS = "churn.studio.drafts";

export const ask = (request) => setShared(ASK, { ...request, at: Date.now() });

// The mod draws the whole frame, so that a dialog is as tall as what it holds.
export const openDialog = (role, more) =>
  openOverlay({ mod: "churn-studio", kind: "dialog", frame: "none", width: 1, height: 1, props: { role, ...more } });

export const closeSelf = () => {
  const overlay = props()?.overlay;
  if (overlay) closeOverlay(overlay);
};
