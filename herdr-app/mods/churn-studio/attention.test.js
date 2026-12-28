import assert from "node:assert/strict";
import { test } from "node:test";
import { attentionOf, badgeOf, sameRecord, sentMessage } from "./attention.js";
import { groupOf } from "./work.js";

const NOW = Date.parse("2026-01-10T12:00:00Z");
const ago = (seconds) => new Date(NOW - seconds * 1000).toISOString();
const order = (id, fields = {}) => ({
  order: id,
  title: id,
  state: "open",
  reason: null,
  hold: null,
  mergeable: false,
  merge: null,
  mergeFailure: null,
  foreman: null,
  updatedAt: ago(3600),
  tasks: [],
  ...fields,
});
const request = (id, state, fields = {}) => ({
  request: id,
  text: `${id}\nmore`,
  state,
  origin: "owner",
  updatedAt: ago(3600),
  entries: [],
  ...fields,
});
const draft = (kind, assumptions = []) => ({ entries: [{ kind, [kind]: { assumptions } }] });
const project = (repo, orders = [], requests = []) => ({ repo, label: repo, orders, requests });

const projects = () => [
  project(
    "/a",
    [
      order("a/release", { hold: { by: "owner", until: "a/gone" } }),
      order("a/gone", { state: "cancelled" }),
      order("a/late", { state: "merged", unreadReply: true }),
      order("a/old-reply", { state: "merged", unreadReply: true, updatedAt: ago(25 * 3600) }),
      order("a/patch", { state: "merged", homePatch: {} }),
      order("a/ready", { mergeable: true, ownerAction: { kind: "merge" } }),
      // Mergeable alone may merge by itself.
      order("a/mergeable", { mergeable: true }),
      order("a/reply", { state: "blocked", reason: "Which port?" }),
    ],
    [request("asked", "asked"), request("failed", "failed", { reason: "no draft" })],
  ),
  project(
    "/b",
    [
      order("b/merge", { state: "blocked", ownerAction: { kind: "merge" } }),
      order("b/fix", { state: "blocked", ownerAction: { kind: "fix" } }),
    ],
    [request("drafted", "drafted", draft("feature"))],
  ),
];
const actions = (items) => items.map((item) => `${item.id} ${item.action}`);

test("each thing that waits for the owner is listed once, in order", () => {
  const items = attentionOf(projects(), NOW);
  assert.deepEqual(actions(items), [
    "a/reply Reply",
    "b/merge Merge",
    "b/fix Fix",
    "a/ready Merge",
    "a/patch Approve",
    "asked Answer",
    "failed Retry",
    "drafted Hand in",
    "a/release Release",
    "a/late Start new work",
  ]);
  assert.equal(new Set(items.map((item) => item.key)).size, items.length);
  assert.deepEqual(attentionOf([...projects(), ...projects()], NOW).map((i) => i.key), items.map((i) => i.key));
  for (const item of items) assert.ok(item.what && item.why && item.next);
  assert.equal(items.find((item) => item.id === "asked").what, "asked");
});

test("badges count the same list", () => {
  const items = attentionOf(projects(), NOW);
  assert.equal(badgeOf(items, "/a") + badgeOf(items, "/b"), items.length);
  assert.equal(badgeOf(items), items.length);
  assert.equal(badgeOf(items, "/b"), 3);
});

test("what happens by itself is left out", () => {
  const automatic = [
    order("merging", { mergeable: true, merge: { doing: "checking" } }),
    order("blocked-merging", { state: "blocked", merge: { doing: "waiting" } }),
    order("foreman", { mergeable: true, foreman: {} }),
    order("queued", { mergeable: true, queued: true }),
    order("allowance", { allowanceHold: {} }),
    order("held", { state: "blocked", hold: { by: "owner", until: null } }),
    order("waits-for-open", { hold: { by: "owner", until: "merging" } }),
  ];
  assert.deepEqual(attentionOf([project("/a", automatic, [request("running", "running")])], NOW), []);
});

test("an owner's draft that hands itself in gets 60 seconds, an external one none", () => {
  const listed = (fields) => attentionOf([project("/a", [], [request("r", "drafted", fields)])], NOW).length;
  assert.equal(listed({ ...draft("order"), updatedAt: ago(59) }), 0);
  assert.equal(listed({ ...draft("order"), updatedAt: ago(60) }), 1);
  assert.equal(listed({ ...draft("order"), updatedAt: ago(1), origin: "external" }), 1);
  assert.equal(listed({ ...draft("order", [{ field: "need" }]), updatedAt: ago(1) }), 1);
  assert.equal(listed({ ...draft("feature"), updatedAt: ago(1) }), 1);
});

test("a changed record is not the same", () => {
  const shown = order("a/reply", { state: "blocked", reason: "Which port?" });
  assert.ok(sameRecord(shown, { ...shown }));
  for (const change of [{ state: "open" }, { updatedAt: ago(0) }, { reason: "Which host?" }]) {
    assert.ok(!sameRecord(shown, { ...shown, ...change }));
  }
  assert.ok(!sameRecord(shown, undefined));
});

test("every unsettled order in the list is in Needs you", () => {
  const all = projects();
  const unsettled = attentionOf(all, NOW).filter(
    (item) => item.kind === "order" && item.record.state !== "merged" && item.record.state !== "cancelled");
  assert.equal(unsettled.length, 5);
  for (const item of unsettled) {
    assert.equal(groupOf(item.record, all.find((p) => p.repo === item.repo).orders), "Needs you", item.id);
  }
});

test("the confirmation is one sentence with one full stop", () => {
  assert.equal(sentMessage("Reply", "Rate-limit the webhook receiver"), "Reply sent for “Rate-limit the webhook receiver”.");
  assert.equal(sentMessage("Hand in", "Limit how many times a check is retried."),
    "Handed in “Limit how many times a check is retried”.");
});
