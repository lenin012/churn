import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chooseOrigin, dismiss, draftOf, editDraft, emptyDraft, looksPasted, originOf, refreshed, reopened, restoreDrafts, resultOf,
  routeOf, setKind, submit, validate, withDraft,
} from "./intake.js";

const target = { repo: "/app", label: "app" };
const projects = [{ repo: "/app", label: "app", registered: true, orders: [] }];
// Typed a little at a time, so that nothing looks pasted.
const typed = (kind = "request", repo = "/app") =>
  chooseOrigin(editDraft(setKind(emptyDraft(repo), kind), { title: "Fix it", text: "Do the thing" }), "owner");
const keyed = (draft) => ({ ...draft, submit: { state: "editing", key: "k" } });

// Stands in for `sh -c`. `write` answers the call that hands in.
function fake(write = () => ({ request: "r1" }), { repo = "/app" } = {}) {
  const writes = [];
  const exec = async (_cmd, [, , , ...args]) => {
    const out = (value) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
    if (args[0] === "factories") return out({ factories: [{ repo, name: "app" }] });
    if (args[0] === "roster") return out({ repos: [] });
    if (args[0] === "curate" && args[1] === "list") return out({ requests: [] });
    writes.push(args);
    return out(write());
  };
  return { exec, writes };
}
function storeOf(draft) {
  let drafts = withDraft({}, draft);
  return { get: () => drafts, set: (next) => (drafts = next) };
}
const lost = () => {
  throw new Error("timed out");
};

test("the four routes", () => {
  assert.deepEqual(routeOf(keyed(typed()), target), ["curate", "new", "--repo", "/app", "--key", "k", "--text-file"]);
  assert.deepEqual(routeOf(keyed(chooseOrigin(typed(), "external")), target),
    ["curate", "new", "--repo", "/app", "--external", "--key", "k", "--text-file"]);
  assert.deepEqual(routeOf(typed("order"), target), ["order", "--repo", "/app", "--title", "Fix it", "--goal-file"]);
  assert.deepEqual(routeOf(typed("small"), target),
    ["order", "--repo", "/app", "--title", "Fix it", "--direct", "--goal-file"]);
});

test("origin has no default, and text from elsewhere cannot become an order", () => {
  const fresh = editDraft(emptyDraft("/app"), { text: "Do it" });
  assert.equal(originOf(fresh), null);
  assert.throws(() => routeOf(fresh, target), /typed this/);
  for (const kind of ["order", "small"]) {
    assert.throws(() => routeOf(chooseOrigin(typed(kind), "external"), target), /only be handed in as a request/);
  }
});

test("a paste selects elsewhere, and only a confirmation changes that", () => {
  assert.ok(looksPasted("ab", `a${"x".repeat(40)}b`));
  assert.ok(!looksPasted("ab", `a${"x".repeat(39)}b`));
  const pasted = editDraft(emptyDraft("/app"), { text: "x".repeat(40) });
  assert.equal(originOf(pasted), "external");
  assert.equal(originOf(chooseOrigin(pasted, "owner")), "external");
  assert.equal(originOf(chooseOrigin(pasted, "owner", { confirmed: true })), "owner");

  const model = editDraft(emptyDraft("/app"), { text: "short" }, { foreign: true });
  assert.equal(originOf(chooseOrigin(model, "owner", { confirmed: true })), "external");
  assert.equal(originOf(chooseOrigin(editDraft(model, { text: "short!" }), "owner", { confirmed: true })), "external");
});

test("an edit ends the attestation, also of the title of an order", () => {
  assert.equal(originOf(editDraft(typed(), { text: "Do the thing!" })), null);
  assert.equal(originOf(editDraft(typed("order"), { title: "Other" })), null);
  const request = typed();
  assert.equal(originOf({ ...request, title: "Other" }), "owner");
  assert.equal(originOf(setKind({ ...request, title: "Other" }, "order")), null);
});

test("a wrong or removed repository is refused", () => {
  assert.doesNotThrow(() => validate(keyed(typed()), target, projects));
  assert.throws(() => validate(typed(), { repo: "/other", label: "other" }, projects), /another project/);
  assert.throws(() => validate(typed(), target, []), /no longer listed/);
  assert.throws(() => validate(typed(), target, projects, "stale"), /not current/);
  for (const title of ["", "-x", "a\nb"]) {
    assert.throws(() => validate({ ...typed("order"), title, attested: { text: "Do the thing", title } }, target, projects),
      /title/);
  }
});

test("drafts stay separate and restore from JSON", () => {
  const drafts = withDraft(withDraft({}, typed()), editDraft(emptyDraft("/b"), { text: "other" }));
  assert.equal(draftOf(drafts, "/b").text, "other");
  assert.equal(draftOf(drafts, "/app").text, "Do the thing");
  assert.equal(draftOf(drafts, "/c").text, "");
  assert.deepEqual(restoreDrafts(JSON.parse(JSON.stringify(drafts))), drafts);
  const cut = withDraft({}, { ...typed(), submit: { state: "sending", key: "k" } });
  assert.deepEqual(restoreDrafts(cut)["/app"].submit, { state: "unknown", key: "k" });
});

test("a double submit sends once and keeps the id", async () => {
  const studio = fake();
  const store = storeOf(typed());
  await Promise.all([submit({ ...studio, store }, target), submit({ ...studio, store }, target)]);
  assert.equal(studio.writes.length, 1);
  assert.equal(studio.writes[0][0], "Do the thing");
  assert.deepEqual(draftOf(store.get(), "/app").submit, { state: "sent", id: "r1" });
  assert.equal(draftOf(store.get(), "/app").text, "");
});

test("a refusal keeps the draft", async () => {
  const gone = fake(undefined, { repo: "/other" });
  const store = storeOf(typed());
  const draft = await submit({ ...gone, store }, target);
  assert.equal(draft.submit.state, "refused");
  assert.equal(draft.text, "Do the thing");
  assert.equal(originOf(draft), "owner");
  assert.deepEqual(gone.writes, []);
});

test("an unknown request is repeated with the same key and text", async () => {
  const store = storeOf(typed());
  const first = fake(lost);
  assert.equal((await submit({ ...first, store }, target)).submit.state, "unknown");
  assert.equal(editDraft(draftOf(store.get(), "/app"), { text: "new" }).text, "Do the thing");
  const second = fake();
  assert.equal((await submit({ ...second, store }, target)).submit.state, "sent");
  assert.deepEqual(second.writes, first.writes);
});

test("an unknown order needs a refresh and Send again", async () => {
  const store = storeOf(typed("order"));
  await submit({ ...fake(lost), store }, target);
  const retry = fake(() => ({ order: "a/fix-it", slug: "fix-it" }));
  await submit({ ...retry, store }, target);
  await submit({ ...retry, store }, target, { again: true });
  assert.deepEqual(retry.writes, []);
  store.set(withDraft(store.get(), refreshed(draftOf(store.get(), "/app"))));
  assert.equal((await submit({ ...retry, store }, target, { again: true })).submit.id, "a/fix-it");
  assert.equal(retry.writes.length, 1);
  assert.equal(dismiss({ ...typed(), submit: { state: "unknown", key: "k" } }).submit.state, "editing");
});

test("the printed ids", () => {
  assert.deepEqual(resultOf('{"request":"r"}'), { id: "r" });
  assert.deepEqual(resultOf('{"order":"a/b","slug":"b","event":1}'), { id: "a/b", slug: "b" });
  assert.throws(() => resultOf("{}"));
});

test("a dialog that opens shows nothing of an earlier send, but keeps an unknown one", () => {
  for (const state of ["sent", "refused"]) {
    const draft = { ...typed(), submit: { state, id: "r1", message: "no" } };
    assert.deepEqual(reopened(draft), { ...draft, submit: { state: "editing" } });
  }
  for (const state of ["editing", "sending", "unknown"]) {
    const draft = { ...typed(), submit: { state, key: "k" } };
    assert.equal(reopened(draft), draft);
  }
});
