// For shots.sh: copies the keys of poke.json into shared state, then closes. A shell cannot click.
import { View, div } from "gpui-kit";
import { appHome, checking, closeOverlay, props, readTextFile, setShared } from "herdr";

export default class Poke extends View {
  init(_props, cx) {
    if (checking()) return;
    cx.spawn(async () => {
      const text = await readTextFile(`${appHome()}/poke.json`);
      for (const [key, value] of Object.entries(JSON.parse(text ?? "{}"))) setShared(key, value);
      closeOverlay(props().overlay);
    });
  }
  render() {
    return div();
  }
}
