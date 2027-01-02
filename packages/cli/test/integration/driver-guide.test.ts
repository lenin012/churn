import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { pages, topics } from "../../src/driver-guide-pages.ts";
import { guideText } from "../../src/driver-guide.ts";
import { churn, cli, makeRepo, root } from "../env.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { auditGuide } from "../guide-usage.ts";
import { pin } from "../release-env.ts";

makeRepo(foremanFactory());

const outside = join(root, "outside");
mkdirSync(outside);

test("the index and each page print as the reader gives them, also outside a repository", async () => {
  for (const topic of [undefined, ...topics.map((entry) => entry.topic)]) {
    const args = topic === undefined ? ["guide"] : ["guide", topic];
    const inside = churn(args);
    assert.equal(inside.status, 0, inside.stderr);
    assert.equal(inside.stdout, `${await guideText(topic)}\n`);
    // With no side declared, other commands print a warning.
    assert.equal(inside.stderr, "");
    const elsewhere = spawnSync(process.execPath, [cli, ...args], { cwd: outside, encoding: "utf8" });
    assert.equal(elsewhere.status, 0, elsewhere.stderr);
    assert.equal(elsewhere.stdout, inside.stdout);
    const named = churn([...args, "--repo", outside]);
    assert.equal(named.status, 0, named.stderr);
    assert.equal(named.stdout, inside.stdout);
  }
});

test("the pages match what `churn --help` shows", () => {
  const help = churn(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.deepEqual(auditGuide(help.stdout, pages), { undocumented: [], unknown: [] });
});

test("the CLI refuses unknown topics and unsupported arguments", () => {
  for (const topic of ["nothing-here", "constructor"]) {
    const result = churn(["guide", topic]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^unknown topic; the topics are workflow, /);
    assert.ok(!result.stderr.includes(topic));
  }
  for (const args of [["guide", "workflow", "extra"], ["guide", "--json"], ["guide", "--repo", " "], ["guide", "--repo="]]) {
    const result = churn(args);
    assert.equal(result.status, 1, args.join(" "));
    assert.equal(result.stdout, "", args.join(" "));
    assert.match(result.stderr, /^usage:/, args.join(" "));
  }
});

test("a worker may not read the guide", () => {
  const result = churn(["guide"], { CHURN_WORKER: "1" });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /a worker may run no churn command/);
});

test("the selected release prints its own pages", async () => {
  const state = join(root, "released-state");
  const tree = await pin(state, "guide", "GUIDE");
  const source = join(tree, "packages/cli/src/driver-guide-pages.ts");
  const text = readFileSync(source, "utf8");
  const edited = text.replace('"# Workflow",', '"# Workflow of the release",');
  assert.notEqual(edited, text);
  writeFileSync(source, edited);
  const result = churn(["guide", "workflow"], { CHURN_STATE_DIR: state });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^# Workflow of the release\n/);
});
