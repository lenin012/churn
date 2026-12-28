import assert from "node:assert/strict";
import { test } from "node:test";
import { dropGap, moveTo, paneName, paneWhere, tabLabel } from "./tabs-model.js";

const shell = { key: "shell", name: "zsh", shell: true, agent: false };
const claude = { key: "claude", name: "Claude Code", shell: false, agent: true };

test("a shell is called Shell, and a name someone gave stays", () => {
  assert.equal(tabLabel({ named: false, name: "1" }, { program: shell }), "Shell");
  assert.equal(tabLabel({ named: true, name: "Logs" }, { program: shell }), "Logs");
  assert.equal(paneName({ program: shell, terminal: "t1", title: "t1" }), "Shell");
  assert.equal(paneName({ program: shell, name: "build-box" }), "build-box");
});

test("an unnamed tab follows its agent's live title, unless it is a path", () => {
  const tab = { named: false, name: "1" };
  assert.equal(tabLabel(tab, { program: claude, terminal: "t1", title: "✳ Fix the retry" }), "Fix the retry");
  assert.equal(tabLabel(tab, { program: claude, terminal: "t1", title: "~/code/churn" }), "Claude Code");
});

test("a pane says where it is, and on another machine how it got there", () => {
  assert.equal(paneWhere("/home/sam/code/churn", "/home/sam"), "~/code/churn");
  assert.equal(paneWhere("/srv/api", "/home/sam", "build-box"), "ssh · /srv/api");
  assert.equal(paneWhere(null, "/home/sam", "build-box"), "build-box");
});

test("a dragged tab moves only where that changes the order", () => {
  assert.equal(dropGap(1, false, 1), null);
  assert.equal(dropGap(1, true, 1), null);
  assert.equal(dropGap(2, true, 0), 3);
  assert.equal(moveTo(3, 0), 3);
  assert.equal(moveTo(0, 2), 1);
});
