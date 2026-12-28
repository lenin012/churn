// The writes of Studio against test/churn.sh: what a click in a test window reaches.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readProjects, readRequest, sendAction } from "../mods/churn-studio/actions.js";
import { attentionOf } from "../mods/churn-studio/attention.js";
import { lockTarget } from "../mods/churn-studio/project.js";

const home = mkdtempSync(join(tmpdir(), "churn-stand-in-"));
after(() => rmSync(home, { recursive: true, force: true }));
const env = {
  ...process.env, HOME: home, TMPDIR: home, CHURN_STATE_DIR: home, CHURN_CONFIG_DIR: home, CHURN_STAND_IN: "",
  CHURN_COMMAND: fileURLToPath(new URL("churn.sh", import.meta.url)),
};
const exec = (command, args) => new Promise((resolve) => execFile(command, args, { env }, (error, stdout, stderr) =>
  resolve({ code: error?.code ?? 0, stdout, stderr })));

// As the dialog opens it: the record that the list showed, and for a request the one with its revision.
async function opened(id, action) {
  const projects = await readProjects(exec);
  const item = attentionOf(projects, Date.now()).find((i) => i.id.endsWith(id) && i.action === action);
  const target = lockTarget(projects.find((p) => p.repo === item.repo));
  const shown = item.kind === "request" ? await readRequest(exec, item.repo, item.id) : item.record;
  return { kind: item.kind, id: item.id, action, target, shown, key: "k", attempted: false };
}

test("the stand-in's records stay as they are, so each write goes through", async () => {
  const writes = [
    ["churn/rate-limit", "Reply"], ["000000000004", "Answer"], ["000000000002", "Retry"],
    ["000000000006", "Hand in"], ["000000000003", "Hand in"], ["churn/owner-paths", "Merge"],
  ];
  const all = await Promise.all(writes.map(([id, action]) => opened(id, action)));
  // The clock moves a second before the send.
  await new Promise((resolve) => setTimeout(resolve, 1100));
  for (const open of all) {
    assert.deepEqual(await sendAction(exec, open, "go on"), { status: "sent" }, `${open.action} ${open.id}`);
  }
});

test("a record that changed since it was shown is still refused", async () => {
  const reply = await opened("churn/rate-limit", "Reply");
  reply.shown = { ...reply.shown, updatedAt: "2026-01-01T00:00:00Z" };
  assert.equal((await sendAction(exec, reply, "go on")).status, "changed");
  const hand = await opened("000000000006", "Hand in");
  hand.shown = { ...hand.shown, revision: "v0" };
  assert.equal((await sendAction(exec, hand, "")).status, "changed");
});

test("an opened request has what the dialog draws", async () => {
  assert.equal((await opened("000000000004", "Answer")).shown.questions.length, 2);
  assert.ok((await opened("000000000006", "Hand in")).shown.draft.feature);
  assert.ok((await opened("000000000003", "Hand in")).shown.draft.order);
});
