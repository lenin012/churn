// `churn roster` and the dashboard say when a checkout's own `.factory/` is ignored, and when a home cannot be used.
import { CHURN_CONFIG_DIR, churn, git, makeRepo, repo, root } from "./env.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { readFloor } from "../src/dashboard-data.ts";

// A tree that no factory reader would accept.
makeRepo({ ".factory/factory.yaml": "not: [a factory\n" });

/** A checkout of its own with one commit of this file; returns that commit. */
function checkout(dir: string, file: string) {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), "x-churn: { account: personal }\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", ".");
  git(dir, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "-m", "first");
  return git(dir, "rev-parse", "HEAD");
}

const home = join(root, "home");
const commit = checkout(home, ".factory/factory.yaml");
const code = join(root, "code");
checkout(code, "README.md");

const entry = (path: string, at?: string) => `  - path: ${path}\n${at ? `    home: { path: ${at}, commit: "${commit}" }\n` : ""}`;
function register(entries: string, side = "") {
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `${side}accounts: { personal: {} }\ntrees: [{ path: ${root}, accounts: [personal] }]\nfactories:\n${entries}`,
  );
}

/** The lines of each surface that name a checkout; a missing side has a line of its own on both. */
async function shown() {
  const roster = churn(["roster", "--json"]);
  assert.equal(roster.status, 0, roster.stderr);
  assert.deepEqual(JSON.parse(roster.stdout), { repos: [] });
  const named = (lines: string[]) => lines.filter((line) => line.startsWith(`${root}/`));
  const onRoster = named(roster.stderr.split("\n"));
  assert.deepEqual(named((await readFloor()).warnings), onRoster);
  return onRoster;
}

test("an ignored embedded factory gives one line that names the checkout and the home, without any work", async () => {
  register(entry(repo, home));
  assert.deepEqual(await shown(), [
    `${repo}: the .factory/ on main is ignored; the factory is read from the project home ${home}`,
  ]);
});

test("a home alone and an embedded factory alone give none", async () => {
  register(entry(code, home));
  assert.deepEqual(await shown(), []);
  register(entry(repo));
  assert.deepEqual(await shown(), []);
});

test("a missing home gives its own line, once also with a side", async () => {
  const gone = join(root, "gone");
  for (const side of ["", "side: personal\n"]) {
    register(entry(code, gone), side);
    const lines = await shown();
    assert.equal(lines.length, 1, lines.join("\n"));
    assert.ok(lines[0]!.startsWith(`${code}: The project home ${gone} is not the top of a Git checkout. `), lines[0]);
  }
});
