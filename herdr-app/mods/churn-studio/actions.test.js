import assert from "node:assert/strict";
import { test } from "node:test";
import { answerText, readRequest, sendAction } from "./actions.js";

const order = {
  order: "app/a",
  title: "a",
  state: "blocked",
  reason: "Protected",
  ownerAction: { kind: "merge", protectedPaths: ["turbo.json"] },
  updatedAt: "2026-01-01T00:00:00Z",
  tasks: [],
};
const floor = { request: "r", state: "asked", updatedAt: "2026-01-01T00:00:00Z", reason: null, revision: "v1" };
const target = { repo: "/app", label: "app" };

// Stands in for `sh -c`: the arguments follow the script and its name.
function fake({ orders = [order], requests = [floor], write = { code: 0 } } = {}) {
  const writes = [];
  const exec = async (_cmd, [, , , ...args]) => {
    const out = (value) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
    if (args[0] === "factories") return out({ factories: [{ repo: "/app", name: "app" }] });
    if (args[0] === "roster") return out({ repos: [{ repo: "/app", name: "app", orders }] });
    if (args[0] === "curate" && args[1] === "list") return out({ requests: [] });
    if (args[0] === "driver-floor") return out({ requests });
    writes.push(args);
    if (write instanceof Error) throw write;
    return { stdout: "", stderr: "", ...write };
  };
  return { exec, writes };
}
const open = (fields) => ({ kind: "order", id: "app/a", action: "Merge", target, shown: order, key: "k", ...fields });
const answer = () => open({ kind: "request", id: "r", action: "Answer", shown: floor });

test("an unchanged record is sent once, with the guard of what was shown", async () => {
  const merge = fake();
  assert.equal((await sendAction(merge.exec, open())).status, "sent");
  assert.deepEqual(merge.writes, [["merge", "app/a"]]);

  const asks = { ...order, ownerAction: { kind: "reply" } };
  const reply = fake({ orders: [asks] });
  assert.equal((await sendAction(reply.exec, open({ action: "Reply", shown: asks }), "yes")).status, "sent");
  assert.deepEqual(reply.writes, [["yes", "say", "app/a", "--key", "k", "--text-file"]]);

  const curate = fake();
  assert.equal((await sendAction(curate.exec, answer(), "1. port: 80")).status, "sent");
  assert.deepEqual(curate.writes, [
    ["1. port: 80", "curate", "answer", "r", "--repo", "/app", "--if-current", "v1", "--key", "k", "--text-file"],
  ]);
});

test("a changed record sends nothing", async () => {
  for (const change of [{ reason: "Other" }, { ownerAction: { kind: "merge", protectedPaths: [] } }, { merge: {} }]) {
    const { exec, writes } = fake({ orders: [{ ...order, ...change }] });
    assert.equal((await sendAction(exec, open())).status, "changed");
    assert.deepEqual(writes, []);
  }
  const { exec, writes } = fake({ requests: [{ ...floor, revision: "v2" }] });
  assert.equal((await sendAction(exec, answer(), "x")).status, "changed");
  assert.deepEqual(writes, []);
});

test("a gone or unreadable record sends nothing", async () => {
  for (const setup of [{ orders: [] }, {}]) {
    const { exec, writes } = fake(setup);
    const other = setup.orders ? open() : open({ target: { repo: "/gone", label: "gone" } });
    assert.equal((await sendAction(exec, other)).status, "refused");
    assert.deepEqual(writes, []);
  }
  await assert.rejects(readRequest(fake({ requests: [{ ...floor, revision: null }] }).exec, "/app", "r"), /revision/);
  await assert.rejects(readRequest(fake({ requests: [] }).exec, "/app", "r"), /no longer open/);
});

test("an unknown outcome can be repeated with the same key, though the record changed", async () => {
  const lost = fake({ write: new Error("timed out") });
  assert.equal((await sendAction(lost.exec, answer(), "x")).status, "unknown");

  const after = fake({ requests: [] });
  assert.equal((await sendAction(after.exec, { ...answer(), attempted: true }, "x")).status, "sent");
  assert.ok(after.writes[0].includes("k"));
});

test("an answer holds only what was picked or typed", () => {
  const questions = [{ field: "port", default: "80" }, { field: "host", default: "a" }];
  assert.equal(answerText(questions, [{ picked: "443" }, { words: " b " }]), "1. port: 443\n2. host: b");
  assert.equal(answerText(questions, [{ picked: "443" }, {}]), null);
  assert.equal(answerText([], []), null);
});
