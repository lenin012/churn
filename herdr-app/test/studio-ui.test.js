// The rules of mods/churn-studio/DESIGN.md that a script can test, after docs/check-ui.py of
// Herdr Power Tools (https://github.com/stefanoginella/herdr-powertools, Apache-2.0).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const MOD = new URL("../mods/churn-studio/", import.meta.url);

// controls.js is a copy of Power Tools' file and stays identical to it.
const files = readdirSync(MOD)
  .filter((name) => name.endsWith(".js") && !name.endsWith(".test.js") && name !== "controls.js")
  .map((name) => ({ name, code: readFileSync(new URL(name, MOD), "utf8").replace(/^\s*\/\/.*$/gm, "") }));
const icons = readdirSync(new URL("icons/", MOD)).filter((name) => name.endsWith(".svg")).map((name) => name.slice(0, -4));

// Text sizes of churn-studio-brand/tokens.json and of the design guide of Power Tools.
// 44: the headline figure of the Costs page.
// 26: "Welcome to Churn Studio" on the first run (native.js), as the owner's mockup draws it.
const SIZES = [10, 10.5, 11, 11.5, 12, 12.5, 12.8, 13, 13.5, 14, 15, 18, 26, 44];
const ICON_CHARACTERS = /[×✕✗▸▾▴◂‹›✓□●↗⚠]/g;
const NO_COLOR = "#00000000";

// What breaks a rule and stays: one text in one file, with the reason. An entry that matches nothing fails.
const KEPT = [
  { rule: "icon", file: "tabs-view.js", text: "‹", why: "The count of tabs hidden at the left, as in Power Tools' tab strip." },
  { rule: "icon", file: "tabs-view.js", text: "›", why: "The count of tabs hidden at the right, as in Power Tools' tab strip." },
  { rule: "icon", file: "work-view.js", text: "✗", why: "A pattern that reads the lines of a log. Nothing draws it." },
];

function findings() {
  const found = [];
  const add = (rule, file, text) => found.push({ rule, file, text: String(text) });
  for (const { name, code } of files) {
    for (const call of code.matchAll(/\.text_size\(([^)]*)\)/g)) {
      for (const size of call[1].match(/\d+(?:\.\d+)?/g) ?? []) {
        if (!SIZES.includes(Number(size))) add("size", name, size);
      }
    }
    for (const color of code.matchAll(/["'`](#[0-9a-fA-F]{3,8})["'`]/g)) {
      if (color[1] !== NO_COLOR) add("color", name, color[1]);
    }
    for (const character of code.match(ICON_CHARACTERS) ?? []) add("icon", name, character);
    if (code.includes(".SystemUIFont")) add("font", name, ".SystemUIFont");
    for (const label of code.matchAll(/["'`]([^"'`\n]*\b[A-Z]{3,} [A-Z]{3,}\b[^"'`\n]*)["'`]/g)) add("capitals", name, label[1]);
    for (const use of code.matchAll(/\b(?:icon|iconTile|path)\(\s*["']([a-z0-9-]+)["']|\bicon:\s*["']([a-z0-9-]+)["']/g)) {
      const icon = use[1] ?? use[2];
      if (!icons.includes(icon)) add("missing icon", name, icon);
    }
  }
  const all = files.map((file) => file.code).join("\n");
  for (const icon of icons) {
    if (!new RegExp(`["'\`/]${icon}["'\`.]`).test(all)) add("unused icon", "icons", icon);
  }
  return found;
}

test("the Studio views keep the design rules a script can test", () => {
  const kept = (found) => KEPT.some((entry) => entry.rule === found.rule && entry.file === found.file && entry.text === found.text);
  const found = findings();
  const broken = found.filter((entry) => !kept(entry)).map((entry) => `[${entry.rule}] ${entry.file}: ${entry.text}`);
  assert.deepEqual([...new Set(broken)], []);
  const stale = KEPT.filter((entry) => !found.some((f) => f.rule === entry.rule && f.file === entry.file && f.text === entry.text));
  assert.deepEqual(stale, []);
});
