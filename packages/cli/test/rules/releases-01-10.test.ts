// The rules releases-01 to releases-10 of docs/rules-catalogue.md: which copy of Churn an installation runs, and what a
// commit must pass to become its release. The real `main.ts` runs, on repositories in memory and with stand-in checks.
import {
  churnFiles, commandsEnd, type Factory, gitCalls, installation, land, mainOf, one, oneCheck, project, releasesDir, type Run,
  runs, runtimeDir, select, selectionFile, selectionText, trees, two,
} from "./releases-01-10-fixtures.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const checkouts = [one, two];

/** What a command of the installation leaves behind besides its releases. */
const others = (top: string) => (existsSync(top) ? readdirSync(top).filter((name) => name !== "releases") : []);

/** An update is refused, and selects nothing. */
async function refused(top: string, diagnostic: RegExp, { args = [], cwd }: { args?: string[]; cwd?: string } = {}) {
  const before = selectionText(top);
  const { code, output } = await one.churn(["update", ...(args.length ? args : ["--commit", "refs/heads/main"])], cwd);
  assert.equal(code, 1, output);
  assert.match(output, diagnostic);
  assert.equal(selectionText(top), before);
}

test("releases-01: with a selection, every checkout becomes the release before it reads its arguments", async () => {
  const top = installation();
  await select(top, "r1");
  const main = mainOf(runtimeDir(top, "r1"));
  process.env.CHURN_EXTRA = "a b";
  try {
    for (const checkout of checkouts) {
      for (const cwd of [one.dir, join(two.dir, "packages"), dirname(top)]) {
        // The second is no option of this code, and the release may know it.
        for (const args of [["--help"], ["later", "--from-later", "x y"], ["update"], []]) {
          const { replacement } = await checkout.churn(args, cwd);
          assert.ok(replacement, `${checkout.main} ${args} in ${cwd}`);
          assert.equal(replacement.file, process.execPath);
          assert.deepEqual(replacement.argv, [process.execPath, main, ...args]);
          assert.equal(replacement.env.CHURN_STATE_DIR, top);
          assert.equal(replacement.env.CHURN_EXTRA, "a b");
        }
      }
    }
  } finally {
    delete process.env.CHURN_EXTRA;
  }
  assert.deepEqual(others(top), []);

  // The release itself goes on, and is not replaced again.
  one.becomesRelease(top);
  const { replacement, output } = await one.churn(["--help"]);
  assert.equal(replacement, undefined);
  assert.match(output, /^usage: one\n/);
});

test("releases-01: without a selection, each checkout runs its own code", async () => {
  const top = installation();
  for (const folder of [false, true]) {
    // Such as after a first update that failed.
    if (folder) mkdirSync(releasesDir(top), { recursive: true });
    for (const [checkout, name] of [[one, "one"], [two, "two"]] as const) {
      const help = await checkout.churn(["--help"], one.dir);
      assert.deepEqual([help.code, help.replacement], [0, undefined]);
      assert.equal(help.output.split("\n")[0], `usage: ${name}`);
      const unknown = await checkout.churn(["later", "--from-later"]);
      assert.deepEqual([unknown.code, unknown.replacement], [1, undefined]);
      assert.match(unknown.output, /--from-later/);
    }
  }
});

/** No copy of Churn runs `args`: not another one, and not this one, which would print its usage or make a database. */
async function stops(top: string, args: string[], diagnostic: RegExp) {
  for (const checkout of checkouts) {
    const { code, replacement, output } = await checkout.churn(args);
    assert.deepEqual([code, replacement], [1, undefined], output);
    assert.match(output, diagnostic);
    assert.doesNotMatch(output, /usage:/);
    assert.deepEqual(others(top), []);
  }
}

test("releases-02: a missing selected release stops every command, though other copies are there", async () => {
  for (const emptied of [false, true]) {
    const top = installation();
    const { current: previous } = await select(top, "r0");
    const selection = await select(top, "r1", { present: false });
    writeFileSync(selectionFile(top), JSON.stringify({ ...selection, previous }));
    // Its folder is there, but not its program.
    if (emptied) mkdirSync(runtimeDir(top, "r1"), { recursive: true });
    for (const args of [["--help"], ["outbox", "--json"], ["update"], ["update", "--rollback"]]) {
      await stops(top, args, new RegExp(`commit-of-r1, is missing from ${runtimeDir(top, "r1")}`));
    }
  }
});

test("releases-03: a selection that cannot be read stops every command", async () => {
  const top = installation();
  const good = await select(top, "r1");
  const file = selectionFile(top);
  const { current } = good;
  const texts: [string, RegExp][] = [
    ["", /is not valid JSON/],
    [JSON.stringify(good).slice(0, -1), /is not valid JSON/],
    ...[null, [], {}, { ...good, version: 2 }, { ...good, version: "1" }]
      .map((value): [string, RegExp] => [JSON.stringify(value), /has version .* reads only 1/]),
    ...[
      { ...good, source: undefined }, { ...good, current: undefined }, { ...good, current: null },
      { ...good, current: { ...current, id: "" } }, { ...good, current: { ...current, commit: 1 } },
      { ...good, current: { ...current, takenAt: undefined } }, { ...good, current: { ...current, schema: [1] } },
      { ...good, previous: undefined }, { ...good, previous: {} }, { ...good, backup: undefined },
      { ...good, restoring: { saved: "s" } }, { ...good, restoring: { saved: "s", databases: [1] } },
    ].map((value): [string, RegExp] => [JSON.stringify(value), /has a missing or wrong field/]),
  ];
  for (const [text, diagnostic] of texts) {
    writeFileSync(file, text);
    for (const args of [["--help"], ["outbox", "--json"], ["update"]]) await stops(top, args, diagnostic);
    assert.equal(selectionText(top), text);
  }
  // One that the system does not let it read.
  rmSync(file);
  mkdirSync(file);
  for (const args of [["--help"], ["outbox", "--json"], ["update"]]) await stops(top, args, /EISDIR/);
});

test("releases-04: a new commit and a landing in the source move no installation, and `churn update` does", async (t) => {
  const made = project(t);
  const top = installation(oneCheck, process.env.CHURN_STATE_DIR);
  const first = one.repository.at("main")!;
  const taken = await one.update(top, [], one.dir);
  assert.equal(taken.current.commit, first);
  const selected = selectionText(top);
  const stays = async () => {
    assert.equal(selectionText(top), selected);
    const { replacement } = await two.churn(["outbox", "--json"]);
    assert.equal(replacement?.argv[1], mainOf(runtimeDir(top, taken.current.id)));
  };

  const advanced = one.repository.commit("main");
  await stays();
  one.becomesRelease(top);
  const landed = await land(made, one, one);
  assert.notEqual(landed, advanced);
  await stays();

  const { current, previous } = await one.update(top);
  assert.equal(current.commit, landed);
  assert.equal(previous!.commit, first);
});

for (const mark of ["CHURN_WORKER", "CHURN_CHECK", "CHURN_DRIVER", "CHURN_CONSOLE"]) {
  test(`releases-05: \`churn update\` refuses under ${mark}`, async () => {
    const top = installation();
    const first = one.repository.at("main")!;
    await one.update(top, [], one.dir);
    one.becomesRelease(top);
    one.repository.commit("main");
    await one.update(top);
    one.becomesRelease(top);
    one.repository.commit("main");
    const before = selectionText(top);
    const { update } = await import(pathToFileURL(join(one.dir, "packages/cli/src/release-update.ts")).href);

    process.env[mark] = "1";
    gitCalls.length = runs.length = 0;
    try {
      // The command itself refuses a worker before its update could.
      const diagnostic = mark === "CHURN_WORKER" ? /a worker may run no churn command/ : new RegExp(`the owner's.*${mark} is set`);
      for (const args of [[], ["--commit", first], ["--rollback"]]) await refused(top, diagnostic, { args });
      for (const options of [{}, { commit: first }, { rollback: true }]) {
        await assert.rejects(update(options), new RegExp(`the owner's.*${mark} is set`));
      }
      assert.equal(selectionText(top), before);
      assert.deepEqual([gitCalls, runs], [[], []]);
    } finally {
      delete process.env[mark];
    }
    // Without the mark, the same update passes.
    assert.notEqual((await one.update(top)).current.commit, first);
  });
}

test("releases-06: the first update binds the main checkout that runs it, and later ones read only that", async () => {
  const top = installation();
  const { source } = await one.update(top, [], join(one.dir, "packages"));
  assert.equal(source, one.dir);

  // The other checkout's code is now the release, and is called from its own folder.
  for (const args of [["--commit", "refs/heads/main"], ["--commit", "main"]]) {
    two.becomesRelease(top);
    const tip = one.repository.commit("main");
    two.repository.commit("main");
    gitCalls.length = 0;
    const later = await two.update(top, args, two.dir);
    assert.deepEqual([later.source, later.current.commit], [one.dir, tip]);
    assert.deepEqual(gitCalls.filter(({ dir }) => dir.startsWith(two.dir)), []);
  }

  // Without its source, an update takes no other one.
  two.becomesRelease(top);
  const before = selectionText(top);
  const tree = trees.get(one.dir)!;
  for (const now of [undefined, { ...tree, repository: two.repository }]) {
    trees.delete(one.dir);
    if (now) trees.set(one.dir, now);
    const { code, output } = await two.churn(["update"], two.dir);
    assert.equal(code, 1);
    assert.match(output, new RegExp(`the source of Churn, ${one.dir}, is not the top of a Git main checkout`));
    assert.equal(selectionText(top), before);
  }
});

test("releases-06: the first update refuses outside the main checkout that runs it", async () => {
  const top = installation();
  await refused(top, new RegExp(`run it in ${one.dir}`), { cwd: two.dir });
  await refused(top, new RegExp(`run it in ${one.dir}`), { cwd: dirname(top) });
  // A linked worktree of the other checkout.
  trees.set(one.dir, { repository: two.repository, head: "main" });
  await refused(top, new RegExp(`is not a main checkout: run this from the Churn in ${two.dir}`), { cwd: one.dir });
  assert.deepEqual(runs, []);
});

test("releases-07: an update holds the one commit that it resolved, though the branch moves", async () => {
  const named = (name: string) => (name === "sha" ? one.repository.at("side")!.slice(0, 10) : name);
  for (const [name, branch] of [["refs/heads/main", "main"], ["side", "side"], ["sha", "side"], ["HEAD", "topic"]] as const) {
    const top = installation();
    const { repository } = one;
    // The checkout is on neither the default branch nor the named one.
    for (const other of ["side", "topic"]) repository.commit(other, {}, repository.at("main"));
    trees.get(one.dir)!.head = "topic";
    const chosen = repository.at(branch)!;
    const moved: string[] = [];
    const move = () => void moved.push(repository.commit(branch));
    repository.resolved = move;
    commandsEnd(() => {
      move();
      return 0;
    });

    const args = ["--commit", named(name)];
    const { current } = await one.update(top, args, one.dir);
    assert.equal(current.commit, chosen, name);
    assert.equal(moved.length, 3, "after it was resolved, in the install and in the check");
    assert.equal(repository.at(branch), moved.at(-1));
    assert.equal(gitCalls.filter(({ args }) => args[1] === "--verify").length, 1);
    assert.deepEqual(runs.map(({ commit }) => commit), [chosen, chosen, chosen]);
    assert.equal(trees.get(runtimeDir(top, current.id))!.head, chosen);
  }
});

test("releases-08: a release is a detached clone of its own, with no remote and no shared objects", async () => {
  const top = installation();
  const { current: { id, commit } } = await one.update(top, [], one.dir);
  const runtime = runtimeDir(top, id);
  assert.equal(trees.get(runtime)!.repository.dir, runtime);
  const reads = ["rev-parse", "config", "for-each-ref", "status", "ls-tree", "cat-file"];
  // `remote` and `worktree` can write too, so only the forms that list are reads.
  const lists = ["remote", "worktree list --porcelain"];
  const isRead = (args: string[]) => reads.includes(args[0]!) || lists.includes(args.join(" "));
  // A new repository gets the one commit by path. The double refuses `clone`, `remote add` and `worktree add`, and this
  // list would show them if it did not.
  assert.deepEqual(gitCalls.filter(({ args }) => !isRead(args)), [
    { dir: dirname(runtime), args: ["init", "-q", runtime] },
    { dir: runtime, args: ["fetch", "-q", "--no-tags", one.dir, commit] },
    { dir: runtime, args: ["checkout", "-q", "--detach", commit] },
  ]);
});

test("releases-08: what runs in a candidate gets no state, config or terminals of the installation", async () => {
  const top = installation({ checks: { fixed: { level: "merge", inheritEnv: ["CHURN_EXTRA", "HC_SOCKET"] } } });
  const own = { CHURN_EXTRA: "own", HC_SOCKET: "own" };
  Object.assign(process.env, own);
  try {
    const { current: { id } } = await one.update(top, [], one.dir);
    assert.deepEqual(runs.map(({ command }) => command), ["npm ci", "release-info", "fixed"]);
    const [{ env: scratch }] = runs as [Run, ...Run[]];
    for (const { command, cwd, env } of runs) {
      assert.equal(cwd, runtimeDir(top, id), command);
      const { CHURN_CHECK: _, ...marked } = Object.fromEntries(Object.entries(env).filter(([name]) => /^(CHURN|HC)_/.test(name)));
      assert.deepEqual(Object.keys(marked).sort(), ["CHURN_CONFIG_DIR", "CHURN_STATE_DIR", "HC_SESSION"], command);
      for (const [name, value] of Object.entries(marked)) {
        assert.ok(value, name);
        assert.notEqual(value, process.env[name], name);
        assert.ok(!value.startsWith(dirname(top)), `${name} is of the installation: ${value}`);
        assert.equal(value, scratch[name], name);
      }
    }
    assert.ok(!existsSync(dirname(scratch.CHURN_STATE_DIR!)), "the scratch folder is gone");
  } finally {
    for (const name of Object.keys(own)) delete process.env[name];
  }
});

const layered: Factory = {
  checks: {
    types: { level: "station" },
    unit: { level: "merge", workerDefault: false, runFiles: { run: "unit-files", files: "**/*.ts" } },
    slow: { level: "full", runFiles: { run: "slow-files", files: "**/*.ts" } },
  },
  docs: { extra: { level: "full" } },
};
const declared = ["types", "unit", "slow", "extra"];

test("releases-09: every declared check, of all levels and lanes, runs in full before a commit is selected", async () => {
  const top = installation(layered);
  const seen: (string | undefined)[] = [];
  commandsEnd(() => {
    seen.push(selectionText(top));
    return 0;
  });
  const { current } = await one.update(top, [], one.dir);
  const checks = runs.filter(({ command }) => !["npm ci", "release-info"].includes(command));
  assert.deepEqual(checks.map(({ command }) => command).sort(), [...declared].sort());
  for (const { extra, cwd, commit } of checks) {
    assert.deepEqual([extra, cwd, commit], [[], runtimeDir(top, current.id), current.commit]);
  }
  // The install and each check ran while nothing was selected.
  assert.deepEqual(seen, Array(5).fill(undefined));
});

test("releases-09: one check that fails or times out refuses the commit", async () => {
  const top = installation(layered);
  await one.update(top, [], one.dir);
  one.becomesRelease(top);
  for (const name of declared) {
    one.repository.commit("main");
    commandsEnd(({ command }) => Number(command === name));
    await refused(top, new RegExp(`check (docs:)?${name} failed[\\s\\S]*The runtime release is unchanged`));
  }
  const hanging = { checks: { ...layered.checks, slow: { ...layered.checks!.slow, timeoutMinutes: 0.0005 } } };
  one.repository.commit("main", churnFiles(hanging));
  // It ends with 0 once it is stopped, which is no pass.
  commandsEnd(({ command }) => (command === "slow" ? "hangs" : 0));
  await refused(top, /check slow timed out/);

  const good = one.repository.commit("main", churnFiles(layered));
  commandsEnd(() => 0);
  assert.equal((await one.update(top)).current.commit, good);
});

test("releases-09: checks that pass but change the copy refuse the commit", async () => {
  const top = installation(layered);
  await one.update(top, [], one.dir);
  one.becomesRelease(top);
  const changes: Record<string, (cwd: string) => void> = {
    "a new file": (cwd) => writeFileSync(join(cwd, "left-over"), "x"),
    "an edit": (cwd) => writeFileSync(join(cwd, "packages/cli/src/main.ts"), "// Changed.\n"),
    "a deletion": (cwd) => rmSync(join(cwd, ".factory/factory.yaml")),
    "another commit": (cwd) => {
      const tree = trees.get(cwd)!;
      tree.head = tree.repository.commit("moved", {}, tree.head);
    },
  };
  for (const [what, change] of Object.entries(changes)) {
    for (const name of [declared[0], declared.at(-1)]) {
      const commit = one.repository.commit("main");
      commandsEnd(({ command, cwd }) => {
        if (command === name) change(cwd);
        return 0;
      });
      await refused(top, new RegExp(`the checks changed the copy of ${commit}`));
      assert.ok(runs.some((run) => run.command === name && run.commit === commit), what);
    }
  }
});

test("releases-10: a commit that declares no check is refused, as a first release and as a later one", async () => {
  const top = installation({});
  const none = /declares no check, so nothing would prove it\nThe runtime release is unchanged/;
  await refused(top, none, { cwd: one.dir });
  assert.equal(selectionText(top), undefined);

  one.repository.commit("main", churnFiles(oneCheck));
  await one.update(top, [], one.dir);
  one.becomesRelease(top);
  one.repository.commit("main", churnFiles({}));
  await refused(top, none);

  // One check of one lane is enough.
  const lane = one.repository.commit("main", churnFiles({ docs: { extra: { level: "full" } } }));
  assert.equal((await one.update(top)).current.commit, lane);
});
