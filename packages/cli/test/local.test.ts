import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { commands } from "../src/index.ts";
import { program, read, world } from "./helpers.ts";

test("validate works with no daemon", async (t) => {
  const w = await world(t);
  const result = await w.sf(["validate"]);
  assert.equal(result.code, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /^sf: valid, 0 errors/m);
});

test("validate reports an account that may not run in the checkout", async (t) => {
  const w = await world(t);
  w.configure(`trees:\n  - path: ${w.root}\n    accounts: [work]\n`);
  const result = await w.sf(["validate"]);
  assert.equal(result.code, 1);
  assert.match(result.stdout, /error \.factory\/factory\.yaml\/x-sf\/account: account "personal" may not run in/);
  assert.match(result.stdout, /sf: invalid, 1 errors/);
});

test("validate reports an id that another registered checkout uses", async (t) => {
  const w = await world(t);
  const other = join(w.root, "other");
  mkdirSync(join(other, ".factory"), { recursive: true });
  writeFileSync(join(other, ".factory/factory.yaml"), "x-sf:\n  id: sf\n");
  w.configure(`factories:\n  - path: ${w.repo}\n  - path: ${other}\n`);
  const result = await w.sf(["validate", "--json"]);
  assert.equal(result.code, 1);
  assert.match(JSON.parse(result.stdout).problems[0].message, /"sf" is already used by/);
});

test("register adds the checkout from a directory inside it", async (t) => {
  const w = await world(t);
  w.configure("");
  const result = await w.sf(["register"], { cwd: join(w.repo, ".factory") });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(read(join(w.config, "config.yaml")).includes(`path: ${w.repo}`));
});

test("report works with no daemon, for a worker, with the text from stdin", async (t) => {
  const w = await world(t);
  const run = join(w.state, "items/sf-1/runs/plan-1");
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "outcomes.json"), '["done","failed"]');
  const env = { ...w.env, SF_WORKER: "1" };

  const wrong = await w.sf(["report", "sf-1/plan/1", "--outcome", "approve"], { env });
  assert.equal(wrong.code, 1);
  assert.match(wrong.stderr, /use one of: done, failed/);

  const result = await w.sf(["report", "sf-1/plan/1", "--outcome", "done"], { env, input: "The plan.\n" });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(read(join(run, "result.json"))).text, "The plan.\n");

  const traversal = await w.sf(["report", "../../x", "--outcome", "done"], { env });
  assert.match(traversal.stderr, /is not a run id/);
});

test("launch works with no daemon and passes the other program's arguments on", async (t) => {
  const w = await world(t);
  program(w.bin, "agent", 'echo "$SF_WORKER $*"');
  const result = await w.sf(["launch", "--account", "personal", "--", "agent", "--model", "x", "--", "message"]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "1 --model x -- message\n");
});

test("trust starts Claude Code through sf launch, with no daemon", async (t) => {
  const w = await world(t);
  program(w.bin, "claude", 'echo "claude in $(pwd) worker=$SF_WORKER key=${ANTHROPIC_API_KEY-none}"');
  const result = await w.sf(["trust", w.repo], { env: { ...w.env, ANTHROPIC_API_KEY: "inherited" }, cwd: w.root });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, `claude in ${w.repo} worker=1 key=none\n`);

  w.configure(`trees:\n  - path: ${w.root}\n    accounts: [work]\n`);
  const refused = await w.sf(["trust", w.repo]);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /may not run in/);
  assert.equal(refused.stdout, "");
});

test("a command that needs the daemon says how to start it", async (t) => {
  const w = await world(t);
  const lines = [
    ["plan"],
    ["apply"],
    ["work", "A thing"],
    ["ls"],
    ["show", "sf-1"],
    ["say", "sf-1", "hello"],
    ["answer", "sf-1", "merge"],
    ["keys", "sf-1", "1"],
    ["pause", "sf-1"],
    ["resume", "sf-1"],
    ["retry", "sf-1"],
    ["cancel", "sf-1"],
    ["attach", "sf-1"],
    ["ui"],
    ["daemon", "status"],
    ["daemon", "pid"],
  ];
  for (const args of lines) {
    const result = await w.sf(args);
    assert.equal(result.code, 1, args.join(" "));
    assert.match(result.stderr + result.stdout, /not running\. Start it with `sf daemon install`/, args.join(" "));
  }
  assert.ok(!existsSync(join(w.state, "token")));
});

test("every command of the brief is in the table", () => {
  const names =
    "register trust validate plan apply work ls show say answer keys pause resume retry cancel attach ui report launch";
  const daemon = "run install uninstall status pid logs";
  assert.deepEqual(
    Object.keys(commands).sort(),
    [...names.split(" "), ...daemon.split(" ").map((name) => `daemon ${name}`)].sort(),
  );
});
