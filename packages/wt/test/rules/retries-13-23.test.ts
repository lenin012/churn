// The rules retries-16 and retries-23 of docs/rules-catalogue.md, as far as the driver keeps them: which resolution it
// commits, and when it tries a rebase again. Git and `wt` are stand-ins, and no process starts.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, test, type TestContext } from "node:test";
import { WtError } from "@churn/contracts";
import { wtDriver as wt } from "../../src/index.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-wt-rules-")));
after(() => rmSync(root, { recursive: true, force: true }));

type Answer = string | { code: number; stdout?: string; stderr?: string };
/** What the next commands print. It is called when the command starts. */
let answer: (file: string, args: string[]) => Answer;

const refuse = (file: string, args: unknown) => {
  throw new Error(`a rules test would have started ${file} ${JSON.stringify(args)}`);
};
Object.assign(childProcess, {
  spawn(file: string, args: string[]) {
    const given = answer(file, args);
    const { code, stdout = "", stderr = "" } = typeof given === "string" ? { code: 0, stdout: given } : given;
    const child = Object.assign(new EventEmitter(), { pid: 2 ** 30, stdout: new PassThrough(), stderr: new PassThrough() });
    let open = 2;
    for (const [stream, text] of [[child.stdout, stdout], [child.stderr, stderr]] as const) {
      stream.on("end", () => --open || child.emit("close", code, null));
      stream.end(text);
    }
    return child;
  },
  spawnSync: refuse, exec: refuse, execSync: refuse, execFile: refuse, execFileSync: refuse, fork: refuse,
});
syncBuiltinESMExports();
Object.assign(process, { kill: (pid: number) => refuse("a signal to", pid) });

/** The command of a Git call and its arguments. */
const gitArgs = (args: string[]) => args.slice(args.indexOf("-C") + 2).filter((arg) => arg !== "--literal-pathspecs");

/** The resolution of a conflict in these files, as a worker leaves it. Says which commands changed the branch. */
function resolution(files: Record<string, string>, check?: { code: number }) {
  const changes: string[] = [];
  answer = (file, args) => {
    const [command, ...rest] = gitArgs(args);
    if (file !== "git") return refuse(file, args);
    if (command === "log") return `churn: unresolved\0${JSON.stringify({ files: Object.keys(files), notes: [], subjects: ["feat: mine"] })}\n`;
    if (command === "add") return "";
    if (command === "diff" && rest.includes("--check")) {
      if (check) return { ...check, stderr: "fatal: broken" };
      const asked = rest.slice(rest.indexOf("--") + 1);
      // Git reports every kind of marker line, and whitespace errors too.
      const found = asked.flatMap((path) => files[path]!.split("\n").flatMap((line, i) => [
        ...(/^(<{7}|={7}|>{7}|\|{7})( |$)/.test(line) ? [`${path}:${i + 1}: leftover conflict marker\n`] : []),
        ...(/\s$/.test(line) ? [`${path}:${i + 1}: trailing whitespace.\n+${line}\n`] : []),
      ]));
      return { code: found.length ? 2 : 0, stdout: found.join("") };
    }
    if (command === "cat-file") return files[rest[1]!.slice(":0:".length)]!;
    if (command === "diff" && rest.includes("--quiet")) return { code: 1 };
    if (command === "commit") {
      changes.push(command);
      return "";
    }
    if (command === "rev-parse") return `${"c".repeat(40)}\n`;
    return refuse(file, args);
  };
  return changes;
}

const START = "<<<<<<< main";
const END = ">>>>>>> mine";

test("retries-16: a resolution is committed exactly when no file of the conflict holds an opening or closing marker", async () => {
  const lines = ["x", "", "trailing ", "=======", "<<<<<< six", " <<<<<<< indented", "a >>>>>>> b", START, END];
  let refused = 0;
  let committed = 0;
  for (let seed = 1; seed <= 200; seed++) {
    let state = seed;
    const random = (n: number) => (state = (state * 48271) % 2147483647) % n;
    const text = () => Array.from({ length: 1 + random(4) }, () => lines[random(lines.length)]!).join("\n");
    const files = { "a.txt": text(), "b/c d.txt": text() };
    const marked = Object.entries(files)
      .filter(([, content]) => content.split("\n").some((line) => line === START || line === END)).map(([path]) => path);
    const changes = resolution(files);
    const why = `failed with seed ${seed}: ${JSON.stringify(files)}`;
    if (marked.length) {
      const error = await wt.commit("/worktree", "m").then(() => undefined, (error: Error) => error);
      assert.equal(error?.message, `conflict markers are left in ${marked.join(", ")}`, why);
      assert.deepEqual(changes, [], why);
      refused++;
    } else {
      const made = await wt.commit("/worktree", "m").catch((error: Error) => {
        throw new Error(`${why}: ${error.message}`, { cause: error });
      });
      assert.deepEqual(made, { head: "c".repeat(40), committed: true }, why);
      assert.deepEqual(changes, ["commit"], why);
      committed++;
    }
  }
  assert.ok(refused > 20 && committed > 20, `${refused} refused, ${committed} committed`);
});

for (const [what, text, holds] of [
  ["an opening marker", `a\n${START}\nb`, true],
  ["a closing marker", `a\n${END}\nb`, true],
  ["an opening marker after a lone divider", `=======\n${START}`, true],
  ["a lone divider, as under a heading", "Both\n=======\n", false],
  ["a whitespace error", "both \n", false],
] as const) {
  test(`retries-16: a resolved file with ${what} is ${holds ? "not " : ""}committed`, async () => {
    const changes = resolution({ "a.txt": text });
    if (holds) await assert.rejects(wt.commit("/worktree", "m"), /^Error: conflict markers are left in a\.txt$/);
    else assert.equal((await wt.commit("/worktree", "m")).committed, true);
    assert.equal(changes.length, holds ? 0 : 1);
  });
}

test("retries-16: a resolution that Git cannot check is not committed", async () => {
  const changes = resolution({ "a.txt": "fine" }, { code: 128 });
  await assert.rejects(wt.commit("/worktree", "m"), WtError);
  assert.deepEqual(changes, []);
});

const overwritten = (...paths: string[]) => ({
  code: 2,
  stderr: [
    "\u001b[31m✗ Rebase onto main incomplete\u001b[39m",
    "  error: Your local changes to the following files would be overwritten by merge:",
    ...paths.map((path) => `  \t${path}`),
    "  Aborting",
  ].join("\n"),
});
const LIMIT = 60_000;
let worktrees = 0;

/** A worktree behind its target, where each run of `wt step rebase` does the next of `runs`, and the last one lands. */
function behind(t: TestContext, ...runs: ((state: Behind) => Answer)[]) {
  const path = join(root, `${++worktrees}`);
  mkdirSync(path);
  writeFileSync(join(path, "a.txt"), "text\n");
  const state = {
    path, head: "a".repeat(40), status: "", clock: 1_000_000,
    /** The hash that `a.txt` has now. That of the index is `1`. */
    hash: "1",
    unmerged: "",
    /** What happened, in order: each run with its time limit, each text that was logged, and each abort. */
    events: [] as string[],
    logged: [] as string[],
    open: (is: boolean) => (is ? mkdirSync(join(path, "rebase-merge")) : rmSync(join(path, "rebase-merge"), { recursive: true })),
    isOpen: () => existsSync(join(path, "rebase-merge")),
    /** What happens when Git is asked for the status. */
    asked: () => {},
  };
  let starting = false;
  let left = 0;
  const { setTimeout } = globalThis;
  t.mock.method(Date, "now", () => state.clock);
  t.mock.method(globalThis, "setTimeout", (run: () => void, ms: number) => {
    if (starting) state.events.push(`run for ${ms}`);
    starting = false;
    return setTimeout(run, ms);
  });
  t.mock.method(console, "error", (text: string) => {
    state.events.push(text.startsWith("churn: retrying") ? "say retry" : "log");
    state.logged.push(text);
  });
  answer = (file, args) => {
    if (file === "wt") {
      assert.deepEqual(args.slice(2, 5), ["step", "rebase", "main"]);
      starting = true;
      const next = runs[left++];
      if (next) return next(state);
      state.head = "b".repeat(40);
      return "{}";
    }
    const [command, ...rest] = gitArgs(args);
    if (command === "rev-parse" && rest.includes("--git-path")) return `${join(path, "rebase-merge")}\n${join(path, "rebase-apply")}\n`;
    if (command === "rev-parse") return `${state.head}\n`;
    if (command === "status") {
      assert.ok(rest.includes("--untracked-files=all"), "the configuration may hide them");
      state.asked();
      return state.status;
    }
    if (command === "ls-files") return `100644 1 0\t${rest.at(-1)}\0`;
    if (command === "hash-object") return `${state.hash}\n`;
    if (command === "diff") return state.unmerged;
    if (command === "rebase" && rest[0] === "--abort") {
      state.events.push("abort");
      state.open(false);
      state.status = "";
      return "";
    }
    return refuse(file, args);
  };
  return state;
}
type Behind = ReturnType<typeof behind>;

test("retries-23: a rebase that local changes stopped is logged and tried once more, in the time that is left", async (t) => {
  const state = behind(t, (state) => {
    state.clock += 20_000;
    return overwritten("a.txt", "gone.txt", "../outside.txt");
  });
  assert.deepEqual(await wt.rebase(state.path, "main", LIMIT), { status: "rebased", head: "b".repeat(40) });
  assert.deepEqual(state.events, ["run for 60000", "log", "say retry", "run for 40000"]);
  const [log] = state.logged;
  assert.match(log!, /exited 2: .*Rebase onto main incomplete/);
  assert.match(log!, /^status:\nclean$/m);
  assert.match(log!, /^"a\.txt": size 5, mtime \S+, ctime \S+, contents do not differ from the index$/m);
  assert.match(log!, /^"gone\.txt": unavailable$/m);
  assert.match(log!, /^"\.\.\/outside\.txt": outside the worktree, not inspected$/m);
});

test("retries-23: a rebase that it left open is logged as it was, then aborted, and then tried once more", async (t) => {
  const state = behind(t, (state) => {
    state.open(true);
    state.status = " M a.txt\n";
    state.hash = "2";
    return overwritten("a.txt");
  });
  assert.equal((await wt.rebase(state.path, "main", LIMIT)).status, "rebased");
  assert.deepEqual(state.events, ["run for 60000", "log", "abort", "say retry", "run for 60000"]);
  assert.match(state.logged[0]!, /^status:\n M a\.txt$/m);
  assert.match(state.logged[0]!, /^"a\.txt": .*, contents differ from the index$/m);
  assert.equal(state.isOpen(), false);
});

test("retries-23: a rebase that local changes stop twice is not tried a third time", async (t) => {
  const state = behind(t, () => overwritten("a.txt"), () => overwritten("a.txt"));
  await assert.rejects(wt.rebase(state.path, "main", LIMIT), WtError);
  assert.deepEqual(state.events, ["run for 60000", "log", "say retry", "run for 60000", "log"]);
});

test("retries-23: a conflict of the second try is returned, and is not tried again", async (t) => {
  const state = behind(t, () => overwritten("a.txt"), (state) => {
    state.open(true);
    state.unmerged = "a.txt\0";
    return { code: 1, stderr: "conflict" };
  });
  assert.deepEqual(await wt.rebase(state.path, "main", LIMIT), { status: "conflict", files: ["a.txt"] });
  assert.deepEqual(state.events, ["run for 60000", "log", "say retry", "run for 60000", "abort"]);
});

const once: [what: string, before: (state: Behind) => void, run: (state: Behind) => void][] = [
  ["a rebase was open before", (state) => state.open(true), () => {}],
  ["a tracked file is changed", () => {}, (state) => (state.status = " M a.txt\n")],
  ["an untracked file is there", () => {}, (state) => (state.status = "?? stray\n")],
  ["HEAD has moved", () => {}, (state) => (state.head = "d".repeat(40))],
  ["the time is up", () => {}, (state) => (state.clock += LIMIT)],
  ["the time runs out while the worktree is read", () => {}, (state) => {
    // The first status is of the log, and the second asks whether the worktree is as it was.
    let asked = 0;
    state.asked = () => void (++asked === 2 && (state.clock += LIMIT));
  }],
];
for (const [what, before, run] of once) {
  test(`retries-23: a rebase that local changes stopped is logged and not tried again if ${what}`, async (t) => {
    const state = behind(t, (state) => {
      run(state);
      return overwritten("a.txt");
    });
    before(state);
    const open = state.isOpen();
    await assert.rejects(wt.rebase(state.path, "main", LIMIT), WtError);
    assert.deepEqual(state.events, ["run for 60000", "log"]);
    assert.equal(state.isOpen(), open, "a rebase of someone else is left alone");
  });
}

test("retries-23: another failure of a rebase is neither logged nor tried again", async (t) => {
  for (const stderr of ["error: Your local changes would be overwritten by checkout:\n\ta.txt", "error: gpg failed to sign the data", ""]) {
    const state = behind(t, () => ({ code: 2, stderr }));
    await assert.rejects(wt.rebase(state.path, "main", LIMIT), WtError);
    assert.deepEqual(state.events, ["run for 60000"]);
    t.mock.restoreAll();
  }
});
