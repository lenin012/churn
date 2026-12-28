// A direct edit on a throwaway checkout.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs, {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { attach, type Context, type Pi } from "../../assets/owner-console/attach.ts";
import { type Binding, fingerprint } from "../../assets/owner-console/binding.ts";
import type { Exec } from "../../assets/owner-console/client.ts";
import { apply, type Edit, plan, preview } from "../../assets/owner-console/direct-edit.ts";

const exec: Exec["exec"] = (command, args, { cwd, timeout }) =>
  new Promise((resolve) => {
    execFile(command, args, { cwd, timeout }, (error, stdout, stderr) => {
      resolve({ stdout, stderr, code: error ? Number(error.code) : 0, killed: error?.killed ?? false });
    });
  });

function checkout(t: test.TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-edit-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const folder = join(root, "console");
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(folder);
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(repo, "a.txt"), "one\ntwo\nthree\n");
  writeFileSync(join(repo, "src", "b.sh"), "echo b\n");
  chmodSync(join(repo, "src", "b.sh"), 0o755);
  const read = (path: string) => readFileSync(join(repo, path), "utf8");
  /** Every name in the checkout but Git's own, so that a temporary file shows. */
  const names = () =>
    readdirSync(repo, { recursive: true, encoding: "utf8" }).filter((name) => !name.startsWith(".git")).sort();
  return { repo, folder, read, names };
}

const both: Edit[] = [
  { path: "a.txt", old: "two", new: "2" },
  { path: "src/b.sh", old: "echo b", new: "echo $& b" },
];

interface Dialog {
  kind: "select" | "confirm" | "input" | "editor" | "view";
  title: string;
  options?: string[];
  text?: string;
}

/** What the owner does at one dialog. */
type Step = (dialog: Dialog) => unknown;

const reply = (value: unknown): Step => () => value;
const choose = (wanted: string): Step => ({ options }) => {
  assert.ok(options!.includes(wanted), `${wanted} is not among ${options!.join(", ")}`);
  return wanted;
};

/** A console on a throwaway checkout, attached as Pi attaches it, with a scripted owner. */
function tui(t: test.TestContext, side: Binding["side"] = "personal") {
  const found = checkout(t);
  const { repo, folder } = found;
  for (const name of ["sessions", "snapshot"]) mkdirSync(join(folder, name));
  writeFileSync(join(folder, "config.yaml"), "side: personal\n");
  writeFileSync(join(folder, "churn"), "#!/bin/sh\n");
  const parts: Omit<Binding, "fingerprint"> = {
    repo, factory: "t", account: "personal", side, route: { kind: "none", reason: "test" },
    config: folder, state: folder, churn: join(folder, "churn"), sessions: join(folder, "sessions"),
    snapshot: join(folder, "snapshot"),
  };

  const calls: string[][] = [];
  const handlers = new Map<string, (event: any, ctx: Context) => any>();
  const tools = new Map<string, Parameters<Pi["registerTool"]>[0]>();
  let menu: ((args: string, ctx: Context) => Promise<void>) | undefined;
  const floor = { repo, orders: [], requests: [], homePatches: [], outbox: { store: null, cursor: 0, events: [], more: false, reset: false } };
  const pi: Pi = {
    registerProvider: () => {},
    registerTool: (tool) => void tools.set(tool.name, tool),
    registerCommand: (_name, options) => void (menu = options.handler),
    on: (event, handler) => void handlers.set(event, handler),
    async exec(command, args, options) {
      if (command === "git") return exec(command, args, options);
      calls.push(args);
      return { stdout: JSON.stringify(floor), stderr: "", code: 0, killed: false };
    },
  };
  process.env.CHURN_CONSOLE = JSON.stringify({ ...parts, fingerprint: fingerprint(parts) });
  try {
    attach(pi, [], [], { truncateToWidth: (text) => text, wrapTextWithAnsi: (text) => [text] });
  } finally {
    delete process.env.CHURN_CONSOLE;
  }

  const steps: Step[] = [];
  const dialogs: Dialog[] = [];
  const notices: string[] = [];
  const widgets: string[] = [];
  const session = { id: "s" };
  const ask = async (dialog: Dialog): Promise<any> => {
    dialogs.push(dialog);
    const step = steps.shift();
    assert.ok(step, `nothing was scripted for ${dialog.kind} "${dialog.title}"`);
    return step(dialog);
  };
  const ctx: Context = {
    mode: "print",
    sessionManager: { getSessionId: () => session.id, getBranch: () => [] },
    ui: {
      notify: (message) => void notices.push(message),
      setWidget: (_key, content) => void widgets.push((content as string[]).join("\n")),
      select: (title, options) => ask({ kind: "select", title, options }),
      confirm: (title, text) => ask({ kind: "confirm", title, text }),
      input: (title) => ask({ kind: "input", title }),
      editor: (title, text) => ask({ kind: "editor", title, text }),
      async custom<T>(factory: Parameters<Context["ui"]["custom"]>[0]) {
        let done: unknown;
        const component = factory({ requestRender() {} }, {}, { matches: (data, id) => data === id }, (value) => {
          done = value;
        });
        // Scrolls through the whole view, as the owner would.
        const lines: string[] = [];
        for (let page = 0; page < 5; page++) {
          lines.push(...component.render(200).slice(0, -1));
          component.handleInput("tui.select.pageDown");
        }
        const more = await ask({ kind: "view", title: lines[0]!, text: lines.join("\n") });
        component.handleInput(more ? "tui.select.confirm" : "tui.select.cancel");
        return done as T;
      },
    },
  };

  const propose = (edits: Edit[] = both) =>
    tools.get("propose_edit")!.execute("c", { summary: "two small changes", edits }, undefined, undefined, ctx);
  /** Runs `/churn` with these steps, which end at its menu with Close. */
  const run = async (...script: Step[]) => {
    steps.push(...script, choose("Close"));
    await menu!("", ctx);
    assert.deepEqual(steps, []);
  };
  const unchanged = () => {
    assert.equal(found.read("a.txt"), "one\ntwo\nthree\n");
    assert.equal(found.read("src/b.sh"), "echo b\n");
  };
  return { ...found, ctx, handlers, propose, run, unchanged, calls, dialogs, notices, widgets, session };
}

const review = [choose("Review direct edit"), reply(true)];

test("escape, cancel and Return to read-only write nothing", async (t) => {
  const console = tui(t);
  await console.run(choose("Review direct edit"));
  assert.match(console.notices.at(-1)!, /ask the assistant for one small change/);

  await console.propose();
  console.unchanged();
  assert.match(console.notices.at(-1)!, /a\.txt, src\/b\.sh proposed, not applied/);
  await console.run(choose("Review direct edit"), reply(false));
  await console.run(...review, reply(undefined));

  const readOnly: Step = (dialog) => {
    assert.deepEqual(dialog.options!.slice(0, 2), ["New request", "Review direct edit"]);
    assert.ok(!dialog.options!.includes("Return to read-only"));
    assert.match(dialog.title, /assistant: read-only/);
    return "Review direct edit";
  };
  // Escape kept the proposal, and this drops it.
  await console.run(choose("Return to read-only"), readOnly);
  assert.match(console.notices.at(-1)!, /no direct edit is proposed/);

  await console.propose();
  await console.run(
    ...review,
    (dialog) => {
      assert.deepEqual(dialog.options, ["Cancel: change nothing", "Apply this patch", "Use the factory instead"]);
      return "Cancel: change nothing";
    },
    readOnly,
  );
  assert.match(console.notices.at(-1)!, /no direct edit is proposed/);
  console.unchanged();
});

test("apply writes what was shown, names the files, and cannot be repeated", async (t) => {
  const console = tui(t);
  await console.propose();
  let shown = "";
  await console.run(
    choose("Review direct edit"),
    (dialog) => {
      shown = dialog.text!;
      return true;
    },
    choose("Apply this patch"),
  );
  for (const part of ["in the assistant's words", "two small changes", "  src/b.sh", "-two", "+2", "+echo $& b"]) {
    assert.ok(shown.includes(part), `${part} is not in ${shown}`);
  }
  assert.equal(console.read("a.txt"), "one\n2\nthree\n");
  assert.equal(console.read("src/b.sh"), "echo $& b\n");
  assert.match(console.notices.at(-1)!, /applied: a\.txt, src\/b\.sh changed, uncommitted/);
  assert.ok(console.widgets.some((widget) => widget.includes("direct edit is being applied")));

  await console.run(choose("Review direct edit"));
  assert.match(console.notices.at(-1)!, /no direct edit is proposed/);
});

test("what changes during a review stops the apply", async (t) => {
  const meanwhile: [change: (console: ReturnType<typeof tui>) => unknown, diagnostic: RegExp][] = [
    [(console) => writeFileSync(join(console.repo, "src", "b.sh"), "echo other\n"), /changed since the patch was shown/],
    [(console) => console.propose([{ path: "new.txt", old: "", new: "x" }]), /replaced or dropped/],
    [(console) => void (console.session.id = "another"), /session changed/],
    [(console) => console.handlers.get("session_start")!({ reason: "reload" }, console.ctx), /replaced or dropped/],
    [(console) => console.handlers.get("session_tree")!({}, console.ctx), /replaced or dropped/],
    [(console) => writeFileSync(join(console.folder, "config.yaml"), "side: work\n"), /Churn changed/],
  ];
  for (const [change, diagnostic] of meanwhile) {
    const console = tui(t);
    await console.propose();
    await console.run(
      ...review,
      async () => {
        await change(console);
        return "Apply this patch";
      },
      choose("Back"),
    );
    assert.match(console.notices.join("\n"), diagnostic);
    assert.equal(console.read("a.txt"), "one\ntwo\nthree\n", String(diagnostic));
    assert.ok(!existsSync(join(console.repo, "new.txt")));
  }
});

test("without a side there is nothing to propose or review", async (t) => {
  const console = tui(t, null);
  await assert.rejects(console.propose(), /no side is declared/);
  await console.run();
  assert.ok(!console.dialogs[0]!.options!.includes("Review direct edit"));
  console.unchanged();
});

test("after a refusal the factory route opens with external text, and submits nothing by itself", async (t) => {
  const console = tui(t);
  await console.propose();
  writeFileSync(join(console.repo, "a.txt"), "something else\n");
  await console.run(
    choose("Review direct edit"),
    choose("Use the factory instead"),
    (dialog) => {
      assert.match(dialog.title, /external text/);
      assert.ok(dialog.text!.startsWith("two small changes\n\n"), dialog.text);
      assert.ok(dialog.text!.includes('"old": "two"'), dialog.text);
      return dialog.text;
    },
    (dialog) => {
      assert.match(dialog.text!, /Origin: external/);
      return false;
    },
  );
  assert.equal(console.read("a.txt"), "something else\n");
  assert.ok(console.calls.every((args) => args[0] === "driver-floor"));
});

test("files are written exactly as previewed, with their mode, and a new one is created",async (t) => {
  const { repo, folder, read, names } = checkout(t);
  const { changes, patch } = await preview(exec, folder, repo, [
    ...both,
    { path: "a.txt", old: "2\n", new: "2\n2b\n" },
    { path: "src/new.txt", old: "", new: "new\n" },
    { path: "src/new.txt", old: "new", new: "newer" },
  ]);
  assert.match(patch, /^--- a\/a\.txt\n\+\+\+ b\/a\.txt\n@@ /);
  assert.ok(patch.includes("--- /dev/null\n+++ b/src/new.txt\n"), patch);
  assert.equal(read("a.txt"), "one\ntwo\nthree\n");
  assert.deepEqual(readdirSync(folder), []);

  assert.deepEqual(apply(repo, changes), { written: ["a.txt", "src/b.sh", "src/new.txt"] });
  assert.equal(read("a.txt"), "one\n2\n2b\nthree\n");
  assert.equal(read("src/b.sh"), "echo $& b\n");
  assert.equal(read("src/new.txt"), "newer\n");
  assert.equal(statSync(join(repo, "src", "b.sh")).mode & 0o777, 0o755);
  assert.deepEqual(names(), ["a.txt", "src", "src/b.sh", "src/new.txt"]);
});

test("a refused edit writes nothing", (t) => {
  const { repo, read, names } = checkout(t);
  writeFileSync(join(repo, "latin1.txt"), Buffer.from([0x61, 0xff]));
  writeFileSync(join(repo, "nul.txt"), "a\0b");
  writeFileSync(join(repo, "twice.txt"), "aaa");
  symlinkSync(join(repo, "a.txt"), join(repo, "link.txt"));
  symlinkSync(join(repo, "src"), join(repo, "linked"));
  const before = names();
  const create = (path: string): Edit => ({ path, old: "", new: "x" });
  const cases: [edits: Edit[], diagnostic: RegExp][] = [
    [[], /no edit/],
    ...["", "/tmp/x", "./x", "src//x", "src/", "../x", "src/../x", "src\\x", "x\u202e", "x\n"].map(
      (path): [Edit[], RegExp] => [[create(path)], /not a plain path/],
    ),
    [[create(".git/x")], /inside \.git/],
    [[create("src/.GIT")], /inside \.git/],
    [[create("missing/x")], /parent/],
    [[create("linked/x")], /parent/],
    [[create("a.txt/x")], /parent/],
    [[{ path: "link.txt", old: "one", new: "1" }], /not a regular file/],
    [[create("src")], /not a regular file/],
    [[create("x"), create("X")], /letter case/],
    [[create("\u00e9.txt"), create("e\u0301.txt")], /Unicode form/],
    [[{ path: "latin1.txt", old: "a", new: "b" }], /UTF-8/],
    [[{ path: "nul.txt", old: "a", new: "c" }], /UTF-8/],
    [[{ path: "a.txt", old: "one", new: "\0" }], /UTF-8/],
    [[{ path: "a.txt", old: "one", new: "\ud800" }], /UTF-8/],
    [[create("a.txt")], /exists already/],
    [[{ path: "none.txt", old: "a", new: "b" }], /does not exist/],
    [[{ path: "a.txt", old: "four", new: "4" }], /exactly once/],
    [[{ path: "a.txt", old: "o", new: "0" }], /exactly once/],
    [[{ path: "twice.txt", old: "aa", new: "b" }], /exactly once/],
    [[{ path: "x", old: "", new: "" }], /changes nothing/],
    [[{ path: "a.txt", old: "one", new: "one" }], /changes nothing/],
    [[{ path: "a.txt", old: "one", new: "1" }, { path: "a.txt", old: "1", new: "one" }], /would not change/],
  ];
  for (const [edits, diagnostic] of cases) {
    // A good edit beside the bad one is not written either.
    const all = edits.length ? [both[1]!, ...edits] : edits;
    assert.throws(() => plan(repo, all), diagnostic, JSON.stringify(edits));
  }
  assert.deepEqual(names(), before);
  assert.equal(read("a.txt"), "one\ntwo\nthree\n");
  assert.equal(read("src/b.sh"), "echo b\n");
});

test("a stale second file leaves the first untouched", (t) => {
  const { repo, read, names } = checkout(t);
  const changes = plan(repo, both);
  writeFileSync(join(repo, "src", "b.sh"), "echo other\n");
  const { written, error } = apply(repo, changes);
  assert.deepEqual(written, []);
  assert.match(error!.message, /changed since/);
  assert.equal(read("a.txt"), "one\ntwo\nthree\n");
  assert.equal(read("src/b.sh"), "echo other\n");
  assert.deepEqual(names(), ["a.txt", "src", "src/b.sh"]);
});

test("a write that fails halfway is rolled back", (t) => {
  const { repo, read, names } = checkout(t);
  const changes = plan(repo, [{ path: "new.txt", old: "", new: "x" }, ...both]);
  const rename = fs.renameSync;
  let calls = 0;
  t.mock.method(fs, "renameSync", (from: string, to: string) => {
    if (++calls === 2) throw new Error("disk full");
    rename(from, to);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const { written, error } = apply(repo, changes);
  assert.deepEqual(written, []);
  assert.equal(error!.message, "disk full");
  assert.ok(!existsSync(join(repo, "new.txt")));
  assert.equal(read("a.txt"), "one\ntwo\nthree\n");
  assert.equal(read("src/b.sh"), "echo b\n");
  assert.deepEqual(names(), ["a.txt", "src", "src/b.sh"]);
});

test("the preview shows what a terminal would hide", async (t) => {
  const { repo, folder } = checkout(t);
  const { patch } = await preview(exec, folder, repo, [{ path: "a.txt", old: "two", new: "\ttw\u202eo\r" }]);
  assert.ok(patch.includes("+⇥ tw<U+202E>o<U+000D>\n"), patch);
  assert.deepEqual(readdirSync(folder), []);
});
