import assert from "node:assert/strict";
import { test } from "node:test";
import { choose, COMMANDS, FIRST_COMMAND, inspect, onboardState, openTerminal, start } from "./onboard.js";

const PATH = `/tmp/my repo "a" 'b' $(rm x); y`;
const repo = { path: PATH, top: PATH, branch: "main", commit: true, factory: false };
const project = (orders = []) => ({ repo: PATH, registered: true, orders });
const adapt = (state, fields) => ({ order: "a/adapt-the-factory", slug: "adapt-the-factory", state, ...fields });

// Stands in for `git` and for the `sh -c` that calls churn.
function fake({ installed = true, factories = [], orders = [] } = {}) {
  const calls = [];
  const out = (stdout, code = 0) => ({ code, stdout, stderr: "" });
  return {
    calls,
    run: (...call) => calls.push(call),
    exec: async (command, args) => {
      if (command === "git") {
        if (args.includes("--show-toplevel")) return out(`${PATH}\n`);
        return out(args.includes("branch") ? "main\n" : "");
      }
      if (!installed) return out("", 127);
      if (args[3] === "factories") return out(JSON.stringify({ factories }));
      if (args[3] === "roster") return out(JSON.stringify({ repos: [{ repo: PATH, name: "a", orders }] }));
      return out(JSON.stringify({ requests: [] }));
    },
  };
}

test("the path goes to the folder field whole, and into no command", async () => {
  const studio = fake();
  const result = await start(studio, "onboard", PATH);
  assert.deepEqual(studio.calls, [["space.new", { name: PATH.split("/").at(-1), folder: PATH, machine: "" }]]);
  assert.equal(result.command, COMMANDS.onboard);
  for (const command of [...Object.values(COMMANDS), FIRST_COMMAND]) {
    assert.ok(!command.includes("--yes"));
    assert.ok(command.includes('"$PWD"'));
  }
});

test("a path that is not absolute or has control characters is refused", async () => {
  const studio = fake();
  for (const path of ["repo", "/tmp/a\nb", "/tmp/a\u0007"]) {
    assert.throws(() => openTerminal(studio.run, path), /absolute/);
    await assert.rejects(inspect(studio.exec, path), /absolute/);
  }
  assert.deepEqual(studio.calls, []);
});

test("nothing starts on cancel or a remote selection, and no churn command without Churn", async () => {
  const studio = fake();
  assert.equal(await choose({ ...studio, pickFolder: async () => null }, null), null);
  const picker = () => assert.fail("a remote selection opens no picker");
  assert.deepEqual(await choose({ ...studio, pickFolder: picker }, "vps"), { remote: "vps" });
  assert.deepEqual(studio.calls, []);

  const bare = fake({ installed: false });
  assert.equal((await start(bare, "approve", PATH)).command, null);
  assert.deepEqual(bare.calls, []);
  assert.equal((await start(bare, "onboard", PATH)).command, FIRST_COMMAND);
});

test("approval starts only while a patch waits", async () => {
  const stale = fake({ factories: [{ repo: PATH, name: "a" }], orders: [adapt("merged")] });
  assert.equal((await start(stale, "approve", PATH)).command, null);
  assert.deepEqual(stale.calls, []);
  const ready = fake({ factories: [{ repo: PATH, name: "a" }], orders: [adapt("merged", { homePatch: {} })] });
  assert.equal((await start(ready, "approve", PATH)).command, COMMANDS.approve);
  assert.equal(ready.calls.length, 1);
});

test("every state", () => {
  const at = { repo: PATH, at: 1 };
  const cases = [
    ["missing-churn", repo, null],
    ["not-git", { ...repo, top: null }, []],
    ["no-commit", { ...repo, commit: false }, []],
    ["has-factory", { ...repo, factory: true }, []],
    ["new", repo, []],
    ["adapting", repo, [project([adapt("open")])]],
    ["needs-you", repo, [project([adapt("blocked")])]],
    ["patch-ready", repo, [project([adapt("merged", { homePatch: {} })])]],
    ["ready", { ...repo, factory: true }, [project([adapt("merged")])]],
    ["registered", repo, [project([adapt("cancelled")])]],
  ];
  for (const [state, inspected, projects] of cases) assert.equal(onboardState(inspected, projects, null), state);
  assert.equal(onboardState(repo, [], at), "launched");
});
