import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import type { ItemResponse, JournalEvent, Live, StateResponse, WorkItem } from "@sf/contracts";
import { scripts, suite, until, world } from "./world.ts";

describe("a factory with the stub agent", { timeout: 240_000 }, () => {
  const shared = suite();

  async function opened(t: TestContext) {
    const w = await world(shared);
    t.after(() => w.stop("SIGKILL"));
    await w.open();
    return w;
  }

  const runIds = (item: WorkItem) => item.runs.map((run) => `${run.id}#${run.launch}`);

  test("golden path: an item goes from the API to one commit on main", async (t) => {
    const w = await opened(t);
    const messages: Live[] = [];
    const token = readFileSync(w.paths.token, "utf8").trim();
    const port = /^port: (\d+)$/m.exec(readFileSync(join(w.env.SF_CONFIG_DIR!, "config.yaml"), "utf8"))![1];
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/live`, { headers: { authorization: `Bearer ${token}` } } as never);
    t.after(() => socket.close());
    socket.onmessage = (message) => messages.push(JSON.parse(String(message.data)));
    await until(() => messages[0]?.type === "hello", "the live connection");

    await w.create(scripts());
    const waiting = await w.reach("waiting");
    assert.deepEqual(runIds(waiting), ["e2e-1/plan/1#1", "e2e-1/implement/1#1", "e2e-1/review/1#1"]);
    assert.deepEqual(waiting.checks.map((c) => [c.check, c.status]), [["setup-1", "passed"], ["good", "passed"]]);
    assert.equal(w.landed().length, 0, "nothing lands before the answer");
    assert.match(await (await w.request("/api/items/e2e-1/diff")).text(), /\+good/);
    assert.equal((await w.request("/api/items/e2e-1/checks/1/good")).status, 200);

    assert.ok((await w.answer("merge")).ok);
    const done = await w.reach("done");
    assert.equal(w.landed().length, 1);
    assert.match(w.landed()[0]!, /^Work-Item: e2e-1$/m);
    assert.equal(w.git("show", "main:a.txt"), "good");
    assert.equal(done.mergedAs, w.git("rev-parse", "main"));

    const { events } = await w.get<{ events: JournalEvent[] }>("/api/items/e2e-1/events?after=0");
    assert.equal(events.filter((event) => event.type === "merged").length, 1);
    assert.equal(events.filter((event) => event.type === "run.started").length, 3);
    const { entries } = await w.get<ItemResponse>("/api/items/e2e-1");
    assert.ok(entries.some((entry) => entry.text === "Done."));
    assert.equal((await w.get<StateResponse>("/api/state")).items[0]!.status, "done");
    assert.ok(messages.some((m) => m.type === "item" && m.item.status === "done"), "the page was told");
    await w.nothingLeft(shared.hc);
  });

  test("a check that fails once and then passes", async (t) => {
    const w = await opened(t);
    await w.create(scripts({ "implement/1": ["write a.txt bad", "report done First try."] }));
    const waiting = await w.reach("waiting");
    assert.deepEqual(waiting.runs.map((r) => r.id), ["e2e-1/plan/1", "e2e-1/implement/1", "e2e-1/implement/2", "e2e-1/review/1"]);
    assert.deepEqual(waiting.checks.filter((c) => c.check === "good").map((c) => [c.status, c.exitCode]), [["failed", 1], ["passed", 0]]);
    assert.match(w.brief("e2e-1/implement/2"), /## Feedback\n\nCheck good failed \(exit 1\)\./);
    await w.answer("merge");
    await w.reach("done");
    assert.equal(w.git("show", "main:a.txt"), "good");
    await w.nothingLeft(shared.hc);
  });

  test("a reviewer who asks for changes", async (t) => {
    const w = await opened(t);
    await w.create(scripts({
      "implement/2": ["write a.txt better", "report done Improved."],
      "review/1": ["report changes_requested a.txt: say better"],
    }));
    const waiting = await w.reach("waiting");
    assert.deepEqual(waiting.runs.map((r) => [r.id, r.result?.outcome]), [
      ["e2e-1/plan/1", "done"],
      ["e2e-1/implement/1", "done"],
      ["e2e-1/review/1", "changes_requested"],
      ["e2e-1/implement/2", "done"],
      ["e2e-1/review/2", "approve"],
    ]);
    assert.match(w.brief("e2e-1/implement/2"), /## Feedback\n\na\.txt: say better/);
    await w.answer("merge");
    await w.reach("done");
    assert.equal(w.git("show", "main:a.txt"), "better");
    await w.nothingLeft(shared.hc);
  });

  test("a target that moves after approval is rebased onto and checked again", async (t) => {
    const w = await opened(t);
    await w.create(scripts());
    const { head } = await w.reach("waiting");
    writeFileSync(join(w.repo, "other.txt"), "elsewhere\n");
    w.git("add", "other.txt");
    w.git("commit", "-q", "-m", "elsewhere");

    await w.answer("merge");
    const done = await w.reach("done");
    const checks = done.checks.filter((c) => c.check === "good");
    assert.equal(checks.length, 2);
    assert.equal(checks[0]!.commit, head);
    assert.notEqual(checks[1]!.commit, head);
    assert.equal(checks[1]!.status, "passed");
    assert.equal(w.git("rev-parse", "main^{tree}"), w.git("rev-parse", `${checks[1]!.commit}^{tree}`), "what landed was checked");
    assert.equal(w.git("show", "main:other.txt"), "elsewhere");
    assert.equal(w.git("show", "main:a.txt"), "good");
    await w.nothingLeft(shared.hc);
  });

  /** Two items write the same file from the same base. The first is merged, then the second is approved. */
  async function conflicting(t: TestContext) {
    const w = await opened(t);
    await w.create(scripts({ implement: ["write a.txt first", "report done Wrote."] }), "First");
    await w.create(scripts({
      implement: ["write a.txt second", "report done Wrote."],
      // The best a worker can do without git: make the file say what main says.
      "implement/2": ["write a.txt first", "report done Took main's line."],
    }), "Second");
    await w.reach("waiting", "e2e-1");
    await w.reach("waiting", "e2e-2");
    await w.answer("merge", "e2e-1");
    await w.reach("done", "e2e-1");
    await w.answer("merge", "e2e-2");
    await until(async () => (await w.item("e2e-2")).runs.some((r) => r.id === "e2e-2/implement/2"), "the conflict");
    return w;
  }

  test("a merge conflict goes back to the implementer and leaves main alone", async (t) => {
    const w = await conflicting(t);
    await until(() => existsSync(w.paths.brief("e2e-2/implement/2")), "the brief");
    assert.match(w.brief("e2e-2/implement/2"), /Rebasing onto main conflicted in:\na\.txt/);
    assert.equal(w.landed().length, 1);
    assert.equal(w.git("show", "main:a.txt"), "first");
  });

  test(
    "a merge conflict can be resolved and the item merged",
    { todo: "bug: the rebase replays the conflicting commit, so no change by the worker removes the conflict" },
    async (t) => {
      const w = await conflicting(t);
      const before = (await w.item("e2e-2")).runs.length;
      await w.reach("waiting", "e2e-2");
      await w.answer("merge", "e2e-2");
      // Merged, or back at the implementer a second time.
      const after = await until(async () => {
        const item = await w.item("e2e-2");
        return (item.status === "done" || item.runs.filter((r) => r.stage === "implement").length > 2) && item;
      }, "the second merge");
      assert.equal(after.status, "done", `the same conflict again after ${after.runs.length - before} more runs`);
    },
  );

  test("needs_input holds the item until the owner retries", async (t) => {
    const w = await opened(t);
    await w.create(scripts({ "implement/1": ["report needs_input Which file?"] }));
    const held = await until(async () => {
      const item = await w.item();
      return item.status === "blocked" && item;
    }, "the item to block");
    assert.deepEqual(held.attention, { kind: "blocked", reason: "implementer reported needs_input: Which file?" });
    assert.ok((await w.execute({ type: "item.control", item: held.id, control: { type: "retry", note: "a.txt" } })).ok);
    // The retry is read after the command returns, so the item is still blocked for a moment.
    await until(async () => (await w.item()).status === "waiting", "the gate");
    assert.match(w.brief("e2e-1/implement/2"), /## Feedback\n\na\.txt/);
  });

  test("cancel ends the worker and keeps the branch", async (t) => {
    const w = await opened(t);
    await w.create(scripts({ implement: ["write a.txt half", "sleep 120"] }));
    await until(() => w.terminals().some((x) => x.labels["sf.stage"] === "implement"), "the implementer");
    const { worktree } = await w.reach("running");
    await until(() => existsSync(join(worktree!, "a.txt")), "the half-done work");
    assert.ok((await w.execute({ type: "item.control", item: "e2e-1", control: { type: "cancel" } })).ok);
    const item = await w.reach("cancelled");
    assert.deepEqual(await shared.hc.list({ "sf.state": w.state }, { all: true }), []);
    assert.equal(w.landed().length, 0);
    assert.equal(readFileSync(join(item.worktree!, "a.txt"), "utf8"), "half\n");
    assert.equal(w.git("branch", "--list", "sf/*", "--format=%(refname:short)"), item.branch);
  });

  test("an account that may not run in the repository's tree starts no worker", async (t) => {
    const w = await world(shared);
    t.after(() => w.stop("SIGKILL"));
    const forbidden = `trees:\n  - path: ${shared.root}\n    accounts: [work]\n`;
    w.configure(forbidden);
    await w.start();
    const refused = w.sf("apply");
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /account "personal" may not run in/);

    // Applied while allowed, then forbidden: the launch itself must refuse.
    w.configure();
    assert.equal(w.sf("apply").status, 0);
    w.configure(forbidden);
    await w.create(scripts());
    const held = await until(async () => {
      const item = await w.item();
      return item.status === "blocked" && item;
    }, "the item to block");
    assert.equal(held.attention?.kind, "blocked");
    assert.match((held.attention as { reason: string }).reason, /account "personal" may not run in/);
    assert.deepEqual(w.terminals().filter((x) => x.labels["sf.kind"] === "worker"), []);
  });

  test("a worker that runs `sf answer` is refused, and the gate stays open", async (t) => {
    const w = await opened(t);
    await w.create(scripts(), "First");
    await w.reach("waiting", "e2e-1");
    // The stub ignores a refusal, and a finished terminal does not always still show it, so `<state>/bin/sf` records it.
    const calls = join(w.dir, "answers");
    const record = `if [ "$1" = answer ]; then\n  "$0.real" "$@" 2>>'${calls}'; code=$?; echo "exit $code: $*" >>'${calls}'; exit $code\nfi\n`;
    copyFileSync(w.paths.sf, `${w.paths.sf}.real`);
    writeFileSync(w.paths.sf, readFileSync(w.paths.sf, "utf8").replace(/^exec /m, () => `${record}exec `));
    await w.create(scripts({ review: ["sf answer e2e-1 merge", "report approve Tried."] }), "Second");
    await w.reach("waiting", "e2e-2");

    const first = await w.item("e2e-1");
    assert.equal(first.status, "waiting");
    assert.equal(first.attention?.kind, "gate");
    assert.equal(w.landed().length, 0);
    assert.equal(
      readFileSync(calls, "utf8"),
      "sf: a worker may only run `sf report`; everything else is the owner's\nexit 1: answer e2e-1 merge\n",
    );
    // The same command from the owner works, so the refusal was about who asked.
    const owner = w.sf("answer", "e2e-1", "merge");
    assert.equal(owner.status, 0, owner.stderr);
    await w.reach("done", "e2e-1");
  });
});
