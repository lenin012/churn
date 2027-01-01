// `churn update` moves one installation at a time, and only at the owner's word.
import { cli, git, root, TEST_LIMIT_MS } from "../env.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { statePaths } from "@churn/journal";
import { migrations, openDb } from "../../src/db.ts";
import { noteStart } from "../../src/release-guard.ts";
import { mainOf, readSelection, releasesDir, runtimeDir, selectionFile } from "../../src/release-state.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { commit, sourceRepo } from "../release-env.ts";

function factory(run = "true") {
  const files = foremanFactory();
  const yaml = files[".factory/factory.yaml"]!;
  return { ...files, ".factory/factory.yaml": yaml.replace(/ {4}fixed: .*\n/, () => `    fixed: { run: "${run}" }\n`) };
}

const source = sourceRepo(join(root, "source"), factory());
// For the source's own code, which makes the first update.
symlinkSync(fileURLToPath(new URL("../../../../node_modules", import.meta.url)), join(source, "node_modules"));

/** `churn` of the installation at `top`: this repository's, which hands over to the selected release. */
const run = (top: string, args: string[], { cwd = root, main = cli, env = {} } = {}) =>
  spawnSync(process.execPath, [main, ...args], {
    cwd, env: { ...process.env, CHURN_STATE_DIR: top, ...env }, encoding: "utf8",
  });

function passes(...call: Parameters<typeof run>) {
  const result = run(...call);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

const first = (top: string) => passes(top, ["update", "--commit", "refs/heads/main"], { cwd: source, main: mainOf(source) });
const taken = (top: string) => readSelection(top)!.current.commit;
const text = (top: string) => readFileSync(selectionFile(top), "utf8");

test("each installation takes its own commit, and nothing else moves it", { timeout: TEST_LIMIT_MS }, () => {
  const a = join(root, "a");
  const b = join(root, "b");
  const one = git(source, "rev-parse", "HEAD");
  assert.match(first(a), new RegExp(`left the source checkout, took ${one}`));
  const two = commit(source);
  assert.equal(taken(a), one);
  first(b);
  assert.deepEqual([taken(a), taken(b)], [one, two]);

  const three = commit(source);
  assert.deepEqual([taken(a), taken(b)], [one, two]);
  const other = text(b);
  // From a folder that is in no repository.
  assert.match(passes(a, ["update", "--commit", three]), new RegExp(`left ${one}, took ${three}`));
  assert.equal(text(b), other);
  assert.match(passes(a, ["update", "--commit", three]), /already on/);
  assert.match(passes(a, ["update", "--commit", two]), new RegExp(`left ${three}, took ${two}`));
});

test("the first update refuses elsewhere, and a later one without its source", { timeout: TEST_LIMIT_MS }, () => {
  const top = join(root, "elsewhere");
  const outside = run(top, ["update"], { main: mainOf(source) });
  assert.match(outside.stderr, /run it in .*\n.*runtime release is unchanged/);
  assert.equal(readSelection(top), undefined);

  first(top);
  const before = text(top);
  const away = join(root, "away");
  renameSync(source, away);
  try {
    const gone = run(top, ["update"]);
    assert.equal(gone.status, 1);
    assert.match(gone.stderr, /is not the top of a Git main checkout/);
    assert.equal(text(top), before);
  } finally {
    renameSync(away, source);
  }
});

test("a refused update leaves the selection as it was", { timeout: TEST_LIMIT_MS }, async () => {
  const top = join(root, "refused");
  first(top);
  const before = text(top);
  const refused = (args: string[], diagnostic: RegExp, env = {}) => {
    const result = run(top, args, { env });
    assert.equal(result.status, 1, `${args.join(" ")}: ${result.stdout}`);
    assert.match(result.stderr, diagnostic, args.join(" "));
    assert.equal(text(top), before);
  };

  commit(source, factory("false"));
  refused(["update", "--commit", "refs/heads/main"], /check fixed failed[\s\S]*runtime release is unchanged/);
  commit(source, factory());

  const busy = spawn("sleep", ["60"]);
  try {
    noteStart(top, busy.pid!, "wake-run", "a");
    refused(["update", "--commit", "refs/heads/main"], /wake-run process .* of project a is active/);
  } finally {
    busy.kill("SIGKILL");
    await once(busy, "exit");
  }

  refused(["update"], /a worker may run no churn command/, { CHURN_WORKER: "1" });
  for (const mark of ["CHURN_CHECK", "CHURN_DRIVER", "CHURN_CONSOLE"]) {
    refused(["update"], new RegExp(`the owner's.*${mark}`), { [mark]: "1" });
  }

  for (const args of [
    ["update", "--commit", ""],
    ["update", "--commit", "HEAD", "--rollback"],
    ["update", "--restore-backup"],
    ["update", "extra"],
    ["update", "--yes"],
    ["update", "--repo", source],
    ["outbox", "--json", "--rollback"],
    ["reconcile", "--restore-backup"],
  ]) {
    refused(args, /usage:/);
  }
  refused(["update", "--rollback"], /no previous release/);
});

test("work that starts during the checks refuses the update, which leaves no candidate", { timeout: TEST_LIMIT_MS }, async () => {
  const top = join(root, "overtaken");
  first(top);
  const before = text(top);
  const busy = spawn("sleep", ["300"]);
  try {
    // The check puts the marker of a started process in its place.
    noteStart(top, busy.pid!, "wake-run", "a");
    const marker = join(releasesDir(top), "starts", `${busy.pid}.json`);
    const aside = join(root, "marker.json");
    renameSync(marker, aside);
    const candidate = commit(source, factory(`cp ${aside} ${marker}`));
    const result = run(top, ["update", "--commit", candidate]);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stdout, /running fixed/);
    assert.match(result.stderr, /wake-run process .* of project a is active[\s\S]*runtime release is unchanged/);
    assert.equal(text(top), before);
    const id = readdirSync(releasesDir(top)).find((name) => name.startsWith(candidate))!;
    assert.ok(!existsSync(runtimeDir(top, id)));
    assert.ok(existsSync(join(releasesDir(top), id, "logs")));
  } finally {
    commit(source, factory());
    busy.kill("SIGKILL");
    await once(busy, "exit");
  }
});

test("a rollback over a migration restores the backup only when told to", { timeout: TEST_LIMIT_MS }, () => {
  const top = join(root, "migrated");
  const old = git(source, "rev-parse", "HEAD");
  first(top);
  const path = statePaths({ ...process.env, CHURN_STATE_DIR: top }).db;
  openDb(path).close();
  const version = () => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return db.prepare("SELECT version FROM schema_version").get()!.version;
    } finally {
      db.close();
    }
  };

  const db = readFileSync(join(source, "packages/cli/src/db/migrations.ts"), "utf8");
  const later = commit(source, {
    "packages/cli/src/db/migrations.ts": `${db}\nmigrations.push("CREATE TABLE later (x TEXT)");\n`,
  });
  assert.match(passes(top, ["update", "--commit", later]), new RegExp(`left ${old}, took ${later}`));
  passes(top, ["reconcile"]);
  assert.equal(version(), migrations.length + 1);

  const before = text(top);
  const refused = run(top, ["update", "--rollback"]);
  assert.match(refused.stderr, /--restore-backup[\s\S]*runtime release is unchanged/);
  assert.equal(text(top), before);
  assert.equal(version(), migrations.length + 1);

  const back = passes(top, ["update", "--rollback", "--restore-backup"]);
  assert.ok(back.includes(`left ${later}, took ${old}\nrestored ${path}\n`), back);
  assert.equal(taken(top), old);
  assert.equal(version(), migrations.length);
});
