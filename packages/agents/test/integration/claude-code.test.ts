import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, matchesGlob } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Account, LaunchRequest, Role } from "@churn/contracts";
import { directorySource, loadDefinition } from "@churn/definition";
import { fileDiffCommand } from "../../src/claude-code.ts";
import { sandbox, sessionId } from "../helpers.ts";

const loaded = await loadDefinition(
  directorySource(fileURLToPath(new URL("../../../definition/test/fixtures/example", import.meta.url))),
);
assert.ok(loaded.ok);
const roles = loaded.definition.roles;

const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name));

// As Claude Code matches: a deny rule beats an allow rule, and a trailing " *" also matches the bare command.
const matches = (rules: string[], command: string) =>
  rules.some((rule) => {
    const pattern = /^Bash\((.*)\)$/.exec(rule)?.[1];
    if (pattern === undefined) return false;
    const source = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/ \*$/, "( .*)?").replaceAll("*", ".*");
    return new RegExp(`^${source}$`).test(command);
  });

// This repository's own factory.
const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const live = await loadDefinition(directorySource(repo));
assert.ok(live.ok);
const { roles: liveRoles, checks: liveChecks } = live.definition;

/** Runs the declared command of the unit check on `files`, as `churn check` does. */
function runFiles(cwd: string, files: string[]) {
  // A test run inside a test run would report to the outer one.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const command = `${liveChecks.unit!.runFiles!.run.trimEnd()} "$@"`;
  return spawnSync("sh", ["-c", command, "sh", ...files], { cwd, env, encoding: "utf8", timeout: 60_000 });
}

const testFile = "packages/journal/test/unit/brief.test.ts";
const checkForms = [
  "churn check typecheck", "churn check install", "churn check unit", "churn check test", `churn check test ${testFile}`,
];
const testCommands = [
  "npm test", `npm test ${testFile}`, "npm test -w @churn/journal", "npm run test --workspaces", "node --test",
  `node --test ${testFile}`, `node --import tsx --test ${testFile}`,
];

/** Prepares a live role and says which commands its rules permit. */
async function livePermissions(name: string, fileDiffs?: LaunchRequest["fileDiffs"]) {
  const { request, adapter } = sandbox(liveRoles[name]!);
  const { argv } = await adapter.prepare({ ...request, fileDiffs });
  const { allow, deny } = JSON.parse(readFileSync(join(request.runDir, "settings.json"), "utf8")).permissions;
  // As the harness judges: every part on its own, and some reads need no rule.
  const readOnly = /^(ls|cat|git (diff|log|show|status|blame|ls-files))( |$)/;
  const permitted = (command: string) =>
    command
      .split(/&&|\|\||[|;&\n]/)
      .map((part) => part.trim())
      .every((part) => !matches(deny, part) && (matches(allow, part) || readOnly.test(part)));
  return { request, permitted, allow: allow as string[], deny: deny as string[], mode: argv[argv.indexOf("--permission-mode") + 1] };
}

const diffForm =
  "git --no-pager -c core.fsmonitor=false diff --cached --no-ext-diff --no-textconv --submodule=short --merge-base --end-of-options";
const lsForm = "git --no-pager -c core.fsmonitor=false ls-files --";
const logForm = "git --no-pager log --no-show-signature --pretty=medium --no-ext-diff --no-textconv --max-count=50 --stat --";
const showForm =
  "git --no-pager -c core.fsmonitor=false show --no-show-signature --pretty=medium --no-ext-diff --no-textconv --submodule=short --end-of-options";
const catalogue = "git --no-pager show --no-textconv main:docs/rules-catalogue.md";
const movedForm = "git --no-pager -c core.fsmonitor=false log --no-show-signature --oneline --end-of-options";

/** Each Git read: its rule, one use of it, its plain spelling, where its options end, and what the use prints. */
const gitForms = {
  diff: { rule: `Bash(${diffForm} *)`, read: `${diffForm} main`, plain: "git diff main...HEAD", marker: "--end-of-options", prints: /\+committed\n\+staged/ },
  ls: { rule: `Bash(${lsForm} *)`, read: `${lsForm} docs`, plain: "git ls-files", marker: "-- ", prints: /docs\/rules-catalogue\.md/ },
  log: { rule: `Bash(${logForm} *)`, read: `${logForm} a.txt`, plain: "git log --stat", marker: "-- ", prints: /committed change/ },
  show: { rule: `Bash(${showForm} *)`, read: `${showForm} HEAD`, plain: "git show HEAD", marker: "--end-of-options", prints: /committed change/ },
  catalogue: { rule: `Bash(${catalogue})`, read: catalogue, plain: "git show main:docs/rules-catalogue.md", marker: "main:", prints: /the catalogue/ },
  moved: { rule: `Bash(${movedForm} HEAD..*)`, read: `${movedForm} HEAD..main`, plain: "git log --oneline HEAD..main", marker: "--end-of-options", prints: /moved/ },
};

const gitRoles: Record<string, (keyof typeof gitForms)[]> = {
  implementer: ["diff", "ls"],
  planner: ["log"],
  architect: ["log"],
  "tester-fixer": ["diff", "show"],
  "rules-tester": ["catalogue"],
  reviewer: ["diff", "catalogue", "moved"],
};

test("gives each live role only its Git reads, in the spelling that starts no helper", async () => {
  for (const [name, forms] of Object.entries(gitRoles)) {
    const { permitted, allow } = await livePermissions(name);
    assert.deepEqual(allow.filter((rule) => rule.startsWith("Bash(git ")), forms.map((form) => gitForms[form].rule), name);
    for (const command of ["git mv a b", "git status", "hc ls"]) assert.ok(!permitted(command), `${name}: ${command}`);
    for (const form of forms) {
      const { read, plain, marker } = gitForms[form];
      assert.ok(permitted(read), `${name}: ${read}`);
      for (const command of [
        plain,
        ...["--output=x", "--ext-diff", "--textconv", "--show-signature"].map((o) => read.replace(marker, `${o} ${marker}`)),
        read.replace("git ", "git -p "),
        read.replace("git ", "git -c core.pager=x "),
        read.replace(" --no-pager", ""),
        `${read} > x`,
        `${read} | tee x`,
        `${read}; git version`,
      ]) {
        assert.ok(!permitted(command), `${name}: ${command}`);
      }
    }
  }
});

test("lets the live reviewer and tester-fixer run each listed one-file diff, and nothing wider", async () => {
  const from = "a".repeat(40);
  const to = "b".repeat(40);
  const paths = ["src/a.ts", "a (b)/[c].ts", "=ls"];
  const commands = paths.map((path) => fileDiffCommand(from, to, path)!);
  const one = commands[0]!;
  assert.ok(commands[2]!.endsWith(" -- '=ls'"), commands[2]);

  for (const name of ["reviewer", "tester-fixer"]) {
    const { permitted } = await livePermissions(name, { from, to, paths });
    for (const command of commands) assert.ok(permitted(command), `${name}: ${command}`);
    for (const command of [
      fileDiffCommand("c".repeat(40), to, "src/a.ts")!,
      fileDiffCommand(to, from, "src/a.ts")!,
      one.replace("--no-color", "--stat"),
      one.replace(" --no-textconv", ""),
      one.replace(" --literal-pathspecs", ""),
      `${one} src/b.ts`,
      fileDiffCommand(from, to, "src/b.ts")!,
      one.replace("src/a.ts", "*"),
      one.replace("src/a.ts", "':(glob)**'"),
      `${one} > x`,
      `${one}; git version`,
      `${one} $(ls -R)`,
    ]) {
      assert.ok(!permitted(command), `${name}: ${command}`);
    }

    // The launch adds these rules to what it allows without them, and changes nothing else.
    const { request, adapter } = sandbox(liveRoles[name]!);
    const rules = async (fileDiffs?: LaunchRequest["fileDiffs"]) => {
      await adapter.prepare({ ...request, fileDiffs });
      return JSON.parse(readFileSync(join(request.runDir, "settings.json"), "utf8")).permissions;
    };
    const plain = await rules();
    assert.deepEqual(await rules({ from, to, paths }), {
      allow: [...plain.allow, ...commands.map((command) => `Bash(${command})`)],
      deny: plain.deny,
    });
    const instructions = readFileSync(join(request.runDir, "instructions.md"), "utf8");
    assert.equal(instructions.split("Also allowed: each one-file diff command").length, 2);
    assert.ok(!instructions.includes("--literal-pathspecs"), instructions);
  }

  assert.throws(() => fileDiffCommand("abc1234", to, "a"), /not a full commit id/);
  for (const path of ["a*", "a > x", "a; ls -R", "$(ls)", "a'b", "a\nb"]) {
    assert.equal(fileDiffCommand(from, to, path), undefined, path);
  }
  const { request, adapter } = sandbox(liveRoles.reviewer!);
  await assert.rejects(adapter.prepare({ ...request, fileDiffs: { from, to, paths: ["a*"] } }), /can name "a\*"/);
});

test("lets the live reviewer and tester-fixer read exactly the reference files of their run folder", async () => {
  for (const name of ["reviewer", "tester-fixer"]) {
    const { root, request, adapter } = sandbox(liveRoles[name]!);
    const { runDir } = request;
    const put = (path: string) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "text");
      return path;
    };
    const readFiles = [put(join(runDir, "references/01-plan.md")), put(join(runDir, "references/02-whole.patch"))];
    put(join(runDir, "references/03-unrelated.md"));
    const rules = async (more: Partial<LaunchRequest>) => {
      await adapter.prepare({ ...request, ...more });
      return JSON.parse(readFileSync(join(runDir, "settings.json"), "utf8")).permissions;
    };
    const plain = await rules({});
    const linked = await rules({ readFiles });
    const added = (linked.allow as string[]).filter((rule) => !plain.allow.includes(rule));
    assert.deepEqual(added, readFiles.map((path) => `Read(/${path})`), name);
    assert.equal(linked.allow.length, plain.allow.length + 2, name);
    assert.deepEqual(linked.allow.filter((rule: string) => !added.includes(rule)), plain.allow, name);
    assert.deepEqual(linked.deny, plain.deny, name);
    const shell = (allow: string[]) => allow.filter((rule) => rule.startsWith("Bash("));
    assert.deepEqual(shell(linked.allow), shell(plain.allow), name);

    const outside = put(join(root, "outside/kept.md"));
    symlinkSync(outside, join(runDir, "references/link.md"));
    symlinkSync(dirname(outside), join(runDir, "linked"));
    for (const path of [
      outside,
      // Not `join`, which would take the `..` out.
      put(`${runDir}/../beside.md`),
      join(runDir, "references/link.md"),
      join(runDir, "linked/kept.md"),
      join(runDir, "references"),
      join(runDir, "references/missing.md"),
      put(join(runDir, "references/*.md")),
    ]) {
      await assert.rejects(
        adapter.prepare({ ...request, readFiles: [path] }),
        (error: Error) => error.message.includes(JSON.stringify(path)),
        path,
      );
    }
  }
});

test("denies no plain Git command to a role that lists plain Git rules", async () => {
  for (const name of ["integration", "spiker"]) {
    const { permitted, deny } = await livePermissions(name);
    assert.ok(!deny.includes("Bash(git a*)") && !deny.includes("Bash(git *>*)"), name);
    assert.ok(permitted("git status"), name);
  }
});

test("runs each Git read without starting a helper or writing the index", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-git-reads-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repository = join(root, "repo");
  const marks = join(root, "marks");
  mkdirSync(join(repository, "docs"), { recursive: true });
  mkdirSync(marks);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const sh = (command: string) => spawnSync("sh", ["-c", command], { cwd: repository, env, encoding: "utf8", timeout: 60_000 });
  const git = (args: string[], input?: string) => {
    const run = spawnSync("git", args, { cwd: repository, env, input, encoding: "utf8", timeout: 60_000 });
    assert.equal(run.status, 0, `git ${args.join(" ")}: ${run.stderr}`);
    return run.stdout.trim();
  };
  const write = (path: string, body: string) => writeFileSync(join(repository, path), body);
  const commit = (message: string) => {
    git(["add", "-A"]);
    git(["commit", "-q", "-m", message]);
  };

  git(["init", "-q", "-b", "main"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.test"]);
  git(["config", "commit.gpgsign", "false"]);
  write(".gitattributes", "*.txt diff=marked filter=marked\n");
  write("a.txt", "base\n");
  write("docs/rules-catalogue.md", "the catalogue\n");
  commit("base");

  git(["switch", "-q", "-c", "work"]);
  write("a.txt", "base\ncommitted\n");
  git(["add", "-A"]);
  const who = "Test <test@example.test> 1700000000 +0000";
  const signed = git(["hash-object", "-t", "commit", "-w", "--stdin"], [
    `tree ${git(["write-tree"])}`,
    `parent ${git(["rev-parse", "HEAD"])}`,
    `author ${who}`,
    `committer ${who}`,
    "gpgsig -----BEGIN PGP SIGNATURE-----",
    " ",
    " c2lnbmF0dXJl",
    " -----END PGP SIGNATURE-----",
    "",
    "committed change",
    "",
  ].join("\n"));
  git(["update-ref", "HEAD", signed]);

  git(["switch", "-q", "main"]);
  write("b.txt", "only main\n");
  commit("moved");
  git(["switch", "-q", "work"]);
  write("a.txt", "base\ncommitted\nstaged\n");
  git(["add", "-A"]);
  write("a.txt", "base\ncommitted\nstaged\nunstaged\n");

  const helpers = {
    "diff.external": "",
    "diff.marked.textconv": 'cat "$1"',
    "filter.marked.clean": "cat",
    "core.fsmonitor": "exit 1",
    "gpg.program": "exit 1",
  };
  for (const [key, body] of Object.entries(helpers)) {
    const script = join(root, key);
    writeFileSync(script, `#!/bin/sh\ntouch '${join(marks, key)}'\n${body}\n`, { mode: 0o755 });
    git(["config", key, script]);
  }
  git(["config", "log.showSignature", "true"]);
  git(["config", "format.pretty", "%G? %s"]);

  // Plain Git starts every helper, so the fixture proves something.
  for (const command of ["git diff", "git diff --no-ext-diff", "git status", "git show HEAD"]) sh(command);
  assert.deepEqual(readdirSync(marks).sort(), Object.keys(helpers).sort());

  const started = (command: string) => {
    rmSync(marks, { recursive: true });
    mkdirSync(marks);
    return { run: sh(command), marks: readdirSync(marks) };
  };
  const index = () => readFileSync(join(repository, ".git/index"));
  for (const { read, prints } of Object.values(gitForms)) {
    const before = index();
    const { run, marks } = started(read);
    assert.equal(run.status, 0, `${read}: ${run.stderr}`);
    assert.match(run.stdout, prints, read);
    assert.deepEqual(marks, [], read);
    assert.ok(index().equals(before), read);
  }

  const oneFile = fileDiffCommand(git(["merge-base", "main", "HEAD"]), git(["rev-parse", "HEAD"]), "a.txt")!;
  const unread = index();
  const shown = started(oneFile);
  assert.equal(shown.run.status, 0, shown.run.stderr);
  assert.match(shown.run.stdout, /\n\+committed\n/);
  assert.deepEqual(shown.marks, [], oneFile);
  assert.ok(index().equals(unread), oneFile);

  // `format.pretty` can verify signatures, and `:a.txt` reads the index. Without its option, each form starts the helper.
  for (const [command, option, helper] of [
    [`${logForm} a.txt`, " --pretty=medium", "gpg.program"],
    [`${showForm} HEAD`, " --pretty=medium", "gpg.program"],
    [`${showForm} :a.txt`, " -c core.fsmonitor=false", "core.fsmonitor"],
    [`${movedForm} HEAD..main :a.txt`, " -c core.fsmonitor=false", "core.fsmonitor"],
  ] as const) {
    const without = command.replace(option, "");
    assert.deepEqual(started(without).marks, [helper], without);
    const before = index();
    assert.deepEqual(started(command).marks, [], command);
    assert.ok(index().equals(before), command);
  }

  for (const command of [
    ...[diffForm, showForm].flatMap((form) => [`${form} --output=x`, `${form} HEAD --output=x`]),
    `${movedForm} HEAD..--output=x`,
    `${movedForm} HEAD..main --output=x`,
  ]) {
    assert.notEqual(sh(command).status, 0, command);
    assert.ok(!existsSync(join(repository, "x")), command);
  }
});

test("lets the live implementer run setup and the bare check, and no named check or test command", async () => {
  const { request, permitted, mode } = await livePermissions("implementer");
  assert.equal(mode, "dontAsk");
  for (const command of ["npm ci", "churn check"]) assert.ok(permitted(command), command);
  for (const command of ["npm ci --force", ...checkForms, ...testCommands]) assert.ok(!permitted(command), command);

  const instructions = readFileSync(join(request.runDir, "instructions.md"), "utf8");
  for (const said of [
    "without running any test: tests run at landing", "exactly `npm ci`", "exactly `churn check`, which for you runs only the typecheck",
    "the typecheck passes, hand off",
  ]) {
    assert.ok(instructions.includes(said), said);
  }
});

test("gives the live implement stage the typecheck and the unit tests, and the spike every check", () => {
  const stage = (name: string) => Object.values(live.definition.stages).find((s) => s.name === name)!;
  assert.deepEqual(stage("implement").checks, ["typecheck", "unit"]);
  assert.deepEqual(stage("spike").checks, ["install", "typecheck", "unit", "rules", "integration"]);
  assert.equal(live.definition.limits.workers, 4);
  for (const said of [
    "exactly `npm ci`", "exactly `churn check`", "the typecheck and the changed unit files",
    "Rules and integration tests run at landing",
  ]) {
    assert.ok(stage("implement").prompt.includes(said), said);
  }
});

test("lets the live reviewer run no check", async () => {
  const { permitted, deny, mode } = await livePermissions("reviewer");
  assert.equal(mode, "dontAsk");
  for (const command of ["churn check", ...checkForms, ...testCommands]) assert.ok(!permitted(command), command);
  for (const tool of ["Edit", "Write"]) assert.ok(deny.includes(tool), tool);
  assert.ok(!permitted("git --no-pager show --no-textconv HEAD:package.json"));
});

test("permits each live stage the Git commands that its prompt names", async () => {
  const stages = [live.definition, ...Object.values(live.definition.lanes ?? {})].flatMap((d) => Object.values(d.stages));
  let named = 0;
  for (const { name, role, prompt } of stages) {
    const commands = [...prompt.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]!).filter((c) => c.startsWith("git "));
    if (!commands.length) continue;
    const { permitted } = await livePermissions(role);
    for (const command of commands) assert.ok(permitted(command), `${name} (${role}): ${command}`);
    named += commands.length;
  }
  assert.ok(named > 0);
});

test("lets the live tester-fixer run the check forms, on named files too, and no test command", async () => {
  const { request, permitted, mode } = await livePermissions("tester-fixer");
  assert.equal(mode, "dontAsk");
  for (const command of ["npm ci", `${showForm} HEAD`, "churn check", ...checkForms]) assert.ok(permitted(command), command);
  for (const command of testCommands) assert.ok(!permitted(command), command);

  const instructions = readFileSync(join(request.runDir, "instructions.md"), "utf8");
  for (const said of [
    "Read the whole brief", "`churn check test [file...]`", "exactly `churn check typecheck`", "Never weaken a test", "Do not commit",
  ]) {
    assert.ok(instructions.includes(said), said);
  }
});

test("lets the live spiker run every check form, on named files too", async () => {
  const { permitted } = await livePermissions("spiker");
  for (const command of ["npm ci", "churn check", ...checkForms]) assert.ok(permitted(command), command);
});

test("runs the declared test command on files of two packages", () => {
  const run = runFiles(repo, ["packages/contracts/test/unit/unions.test.ts", testFile]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("runs each package's files from its folder, and stops at the first run that fails", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-run-files-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of [".nvmrc", "node_modules", "scripts"]) symlinkSync(join(repo, name), join(root, name));
  const write = (path: string, body: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), `import { writeFileSync } from "node:fs";\nimport { test } from "node:test";\n${body}\n`);
  };
  const first = "packages/a/test/unit/first $x.test.ts";
  const second = "packages/b/test/unit/deep/second.test.ts";
  write(first, `test("first", () => writeFileSync("ran-a", ""));`);
  write(second, `test("second", () => writeFileSync("ran-b", ""));`);

  const passed = runFiles(root, [first, second]);
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  for (const marker of ["packages/a/ran-a", "packages/b/ran-b"]) {
    assert.ok(existsSync(join(root, marker)), marker);
    rmSync(join(root, marker));
  }

  write(first, `test("first breaks", () => { throw new Error("the reason it broke"); });`);
  const failed = runFiles(root, [first, second]);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stdout, /first breaks/);
  assert.match(failed.stdout, /the reason it broke/);
  assert.ok(!existsSync(join(root, "packages/b/ran-b")));
});

for (const name of ["foreman", "implementer", "planner", "reviewer"]) {
  test(`renders the ${name} role`, async (t) => {
    const { root, request, adapter } = sandbox(roles[name]!);
    const launch = await adapter.prepare(request);
    const rendered = Object.fromEntries(
      files(request.runDir).sort().map((f) => [f.slice(request.runDir.length + 1), readFileSync(f, "utf8")]),
    );
    delete rendered["brief.md"];
    // The sandbox and its transcript folder are named at random.
    const slug = root.replace(/[^a-zA-Z0-9]/g, "-");
    t.assert.snapshot(JSON.parse(JSON.stringify({ launch, rendered }).replaceAll(root, "<root>").replaceAll(slug, "<slug>")));
  });
}

const full: Role = {
  ...roles.implementer!,
  guidance: [{ path: "AGENTS.md", text: "Use tabs." }],
  secrets: ["DEPLOY_TOKEN"],
  mcpServers: { docs: { url: "https://example.com/mcp" }, local: { command: "node", args: ["s.mjs"] } },
  skills: [{ name: "release", files: { "SKILL.md": "# Release\n", "scripts/run.sh": "true\n" } }],
};

test("renders guidance, MCP servers, and skills", async () => {
  const { request, adapter } = sandbox(full);
  const { argv } = await adapter.prepare(request);
  const read = (name: string) => readFileSync(join(request.runDir, name), "utf8");

  assert.equal(
    read("instructions.md").split("\n\n# Shell commands")[0],
    `# AGENTS.md\n\nUse tabs.\n\n${full.instructions}\n\nDo not write files through the shell: redirects to a file, heredocs, \`tee\`, \`sed -i\`, and the like are refused. Use the Edit and Write tools from the start.\n\nDelete a file with \`churn rm <path>\`, one file at a time. Run it exactly as written, with no prefix such as \`cd ...\`.`,
  );
  assert.deepEqual(JSON.parse(read("mcp.json")).mcpServers, {
    docs: { type: "http", url: "https://example.com/mcp" },
    local: { command: "node", args: ["s.mjs"] },
  });
  assert.equal(read("plugin/skills/release/scripts/run.sh"), "true\n");
  assert.equal(argv[argv.indexOf("--plugin-dir") + 1], join(request.runDir, "plugin"));
});

const bare: Account = { env: {}, secretEnv: {} };
const withServers = (mcpServers: Account["mcpServers"]): Account => ({ ...bare, mcpServers });

/** What a launch in this sandbox gives Claude Code, with the sandbox's random name taken out. */
async function rendered({ root, request, adapter }: ReturnType<typeof sandbox>, account: Account) {
  const { argv } = await adapter.prepare({ ...request, account });
  const read = (name: string) => readFileSync(join(request.runDir, name), "utf8");
  const all = {
    argv,
    settings: JSON.parse(read("settings.json")),
    mcp: JSON.parse(read("mcp.json")),
    instructions: read("instructions.md"),
  };
  return JSON.parse(JSON.stringify(all).replaceAll(root, "<root>")) as typeof all;
}

const launched = (role: Role, account: Account) => rendered(sandbox(role), account);

const mode = (argv: string[]) => argv[argv.indexOf("--permission-mode") + 1];

const accountA = withServers({
  docs: { url: "https://a.example.test/mcp", headers: { "X-Team": "a" }, tools: ["search", "read-page"] },
  local: { command: "node", args: ["a.mjs"], env: { A: "b" }, tools: [] },
});

test("an account's servers reach read and write roles of different projects, with exact grants", async () => {
  for (const [role, access] of [[roles.reviewer!, "read"], [liveRoles.implementer!, "write"]] as const) {
    const as: Role = { ...role, mcpServers: {}, permissions: { ...role.permissions, access, unlisted: "deny" } };
    const without = await launched(as, bare);
    const { argv, settings, mcp, instructions } = await launched(as, accountA);
    assert.deepEqual(mcp.mcpServers, {
      docs: { type: "http", url: "https://a.example.test/mcp", headers: { "X-Team": "a" } },
      local: { command: "node", args: ["a.mjs"], env: { A: "b" } },
    });
    const { allow, deny } = settings.permissions;
    assert.deepEqual(allow, [...without.settings.permissions.allow, "mcp__docs__search", "mcp__docs__read-page"]);
    assert.deepEqual(deny, without.settings.permissions.deny);
    assert.deepEqual(argv, without.argv);
    assert.equal(instructions, without.instructions);
    assert.ok(argv.includes("--strict-mcp-config"));
    assert.equal(argv[argv.indexOf("--setting-sources") + 1], "");
    assert.equal(mode(argv), "dontAsk");
    // The live role has rules of its own for another server.
    assert.deepEqual(
      [...allow, ...deny].filter((rule: string) => /^mcp__(docs|local)/.test(rule)),
      ["mcp__docs__search", "mcp__docs__read-page"],
    );
  }
});

const removedTools = ["Artifact", "Workflow", "ScheduleWakeup", "AskUserQuestion", "ReportFindings", "ListAgents"];
const filtered = (argv: string[]) => {
  const flag = argv.indexOf("--disallowedTools");
  return argv.slice(flag + 1, flag + 1 + removedTools.length);
};

test("takes the unused tools out of a launch and keeps the role's permissions, servers, skills, and todo tools", async () => {
  const allow = [...full.permissions.allow, "AskUserQuestion"];
  const as: Role = { ...full, permissions: { ...full.permissions, allow } };
  const { argv, settings, mcp } = await launched(as, accountA);

  assert.deepEqual(filtered(argv), removedTools);
  assert.ok(settings.permissions.allow.includes("AskUserQuestion"));
  assert.deepEqual(settings.permissions.deny.filter((rule: string) => removedTools.includes(rule)), []);
  assert.deepEqual(mcp.mcpServers, {
    docs: { type: "http", url: "https://example.com/mcp" },
    local: { command: "node", args: ["s.mjs"] },
  });
  assert.deepEqual((await launched({ ...as, mcpServers: {} }, accountA)).mcp.mcpServers, {
    docs: { type: "http", url: "https://a.example.test/mcp", headers: { "X-Team": "a" } },
    local: { command: "node", args: ["a.mjs"], env: { A: "b" } },
  });
  assert.ok(argv.includes("--plugin-dir"));
  assert.equal(settings.env.CLAUDE_CODE_ENABLE_TODO_TOOLS, "1");
});

test("an account's servers change no permission mode and lift no deny", async () => {
  for (const unlisted of ["auto", "ask"] as const) {
    for (const access of ["read", "write"] as const) {
      const as: Role = { ...full, permissions: { access, unlisted, allow: [], deny: ["mcp__docs__search"] } };
      const without = await launched({ ...as, mcpServers: {} }, bare);
      const { argv, settings } = await launched({ ...as, mcpServers: {} }, accountA);
      assert.equal(mode(argv), mode(without.argv), `${access} ${unlisted}`);
      assert.deepEqual(settings.permissions.deny, without.settings.permissions.deny, `${access} ${unlisted}`);
      assert.ok(settings.permissions.deny.includes("mcp__docs__search"), `${access} ${unlisted}`);
    }
  }
});

test("a server that the project declares stays the project's", async () => {
  const as: Role = {
    ...full,
    mcpServers: { docs: { url: "https://project.example.test/mcp" }, "my.docs": { command: "project" } },
    permissions: { access: "read", unlisted: "deny", allow: ["mcp__docs__fetch"], deny: [] },
  };
  const server = { url: "https://account.example.test/mcp", tools: ["search"] };
  const { settings, mcp } = await launched(as, withServers({ docs: server, my_docs: server, other: server }));
  assert.deepEqual(mcp.mcpServers, {
    docs: { type: "http", url: "https://project.example.test/mcp" },
    "my.docs": { command: "project" },
    other: { type: "http", url: "https://account.example.test/mcp" },
  });
  assert.deepEqual(
    settings.permissions.allow.filter((rule: string) => rule.startsWith("mcp__")),
    ["mcp__docs__fetch", "mcp__other__search"],
  );
});

test("an account without servers, or another account's, changes nothing", async () => {
  assert.deepEqual(await launched(full, bare), await launched(full, withServers({})));

  const box = sandbox(full);
  await rendered(box, accountA);
  const other = withServers({ wiki: { url: "https://b.example.test/mcp", tools: ["find"] } });
  const after = JSON.stringify(await rendered(box, other));
  assert.ok(after.includes("mcp__wiki__find"));
  for (const left of ["a.example.test", "a.mjs", "mcp__docs__", "X-Team"]) assert.ok(!after.includes(left), left);
});

test("warns only a dontAsk role not to write files through the shell", async () => {
  const base = `# AGENTS.md\n\nUse tabs.\n\n${full.instructions}`;
  const warning =
    "Do not write files through the shell: redirects to a file, heredocs, `tee`, `sed -i`, and the like are refused.";
  const remove =
    "Delete a file with `churn rm <path>`, one file at a time. Run it exactly as written, with no prefix such as `cd ...`.";
  for (const [access, unlisted, expected] of [
    ["write", "deny", `${base}\n\n${warning} Use the Edit and Write tools from the start.\n\n${remove}`],
    ["read", "deny", `${base}\n\n${warning}`],
    ["read", "auto", base],
    ["write", "auto", `${base}\n\n${remove}`],
    ["read", "ask", base],
    ["write", "ask", `${base}\n\n${remove}`],
  ] as const) {
    const { request, adapter } = sandbox({ ...full, permissions: { access, unlisted, allow: [], deny: [] } });
    await adapter.prepare(request);
    const instructions = readFileSync(join(request.runDir, "instructions.md"), "utf8");
    assert.equal(instructions.split("\n\n# Shell commands")[0], expected, `${access} ${unlisted}`);
  }
});

/** The shell rules that a launch's instructions list, and those that its settings hold. */
function shellRulesOf(runDir: string) {
  const section = readFileSync(join(runDir, "instructions.md"), "utf8").split("\n\n# Shell commands\n\n")[1]!;
  const quoted = (line: string) => [...line.matchAll(/`(Bash\(.*?\))`/g)].map((match) => match[1]!);
  const lines = section.split("\n");
  const { permissions } = JSON.parse(readFileSync(join(runDir, "settings.json"), "utf8"));
  const shell = (rules: string[]) => rules.filter((rule) => rule.startsWith("Bash("));
  return {
    section,
    listed: {
      allow: lines.filter((line) => line.startsWith("- ")).flatMap(quoted),
      deny: lines.filter((line) => line.startsWith("Refused,")).flatMap(quoted),
    },
    settings: { allow: shell(permissions.allow), deny: shell(permissions.deny) },
  };
}

test("shows each live role the shell rules of its launch, with those added at launch", async () => {
  for (const name of ["implementer", "reviewer", "tester-fixer", "spiker"]) {
    for (const namesFilesOf of [undefined, ["unit" as const, "integration" as const]]) {
      const { request, adapter } = sandbox(liveRoles[name]!);
      await adapter.prepare({ ...request, ...(namesFilesOf && { namesFilesOf }) });
      const { listed, settings } = shellRulesOf(request.runDir);
      assert.deepEqual(listed, settings, name);
      assert.ok(listed.deny.includes("Bash(hc *)"), name);
      for (const check of namesFilesOf ?? []) assert.ok(listed.allow.includes(`Bash(churn check ${check} *)`), name);
    }
  }
});

test("follows a change of a role's shell rules in both files", async () => {
  const launchedWith = async (allow: string[], deny: string[]) => {
    const { request, adapter } = sandbox({ ...roles.reviewer!, permissions: { access: "read", unlisted: "deny", allow, deny } });
    await adapter.prepare(request);
    return shellRulesOf(request.runDir);
  };
  for (const [allow, deny] of [["Bash(npm ci)", "Bash(npm publish *)"], ["Bash(ls *)", "Bash(rm *)"]] as const) {
    const { listed, settings } = await launchedWith(["Read", allow], [deny]);
    assert.deepEqual(listed, settings);
    assert.deepEqual(listed.allow, [allow]);
    assert.equal(listed.deny[0], deny);
  }
  assert.ok((await launchedWith([], [])).section.includes("Allowed: none."));
});

test("says what happens to a command that no shell rule names", async () => {
  for (const [unlisted, said] of [
    ["deny", "Any other command is refused, except some read-only ones"],
    ["auto", "Claude Code's classifier decides on any other command."],
    ["ask", "Any other command may wait for approval."],
  ] as const) {
    const { request, adapter } = sandbox({ ...full, permissions: { access: "read", unlisted, allow: [], deny: [] } });
    await adapter.prepare(request);
    assert.ok(shellRulesOf(request.runDir).section.includes(said), unlisted);
  }
});

test("merges the hooks of every source into settings.json, in order", async () => {
  const group = (command: string) => ({ hooks: [{ type: "command", command }] });
  const hooks: Role["hooks"] = [
    { format: "claude-code", path: "a", events: { Stop: [group("one")], SessionStart: [group("start")] } },
    { format: "claude-code", path: "b", events: { Stop: [group("two")] } },
  ];
  const settings = async (role: Role) => {
    const { request, adapter } = sandbox(role);
    await adapter.prepare(request);
    return JSON.parse(readFileSync(join(request.runDir, "settings.json"), "utf8"));
  };

  assert.deepEqual((await settings({ ...full, hooks })).hooks, {
    Stop: [group("one"), group("two")],
    SessionStart: [group("start")],
  });
  assert.ok(!("hooks" in (await settings(full))));
});

test("denies .env files by name and leaves .env.example readable", async () => {
  const { request, adapter } = sandbox(full);
  await adapter.prepare(request);
  const { deny } = JSON.parse(readFileSync(join(request.runDir, "settings.json"), "utf8")).permissions;
  const patterns: string[] = deny.flatMap((rule: string) => /^Read\(\/(\/\*\*\/.*)\)$/.exec(rule)?.[1] ?? []);
  const denied = (name: string) => patterns.some((pattern) => matchesGlob(`/repo/${name}`, pattern));

  for (const name of [".env", ".env.local", ".env.test.local", ".env.production"]) assert.ok(denied(name), name);
  assert.ok(!denied(".env.example"));
});

test("denies edits of a project home, and allows it nothing", async () => {
  const { request, adapter } = sandbox(full);
  const settings = () => JSON.parse(readFileSync(join(request.runDir, "settings.json"), "utf8")).permissions;
  await adapter.prepare(request);
  const without = settings();
  await adapter.prepare({ ...request, home: "/homes/project" });
  assert.deepEqual(settings(), { allow: without.allow, deny: [...without.deny, "Edit(//homes/project/**)"] });
});

test("lets a worker run churn check, a write role churn rm, and no other churn command", async () => {
  for (const [name, bare, named] of [
    ["implementer", true, false], ["reviewer", false, false], ["planner", true, true],
  ] as const) {
    const { request, adapter } = sandbox(roles[name]!);
    await adapter.prepare(request);
    const { allow, deny } = JSON.parse(readFileSync(join(request.runDir, "settings.json"), "utf8")).permissions;
    const permitted = (command: string) => !matches(deny, command) && matches(allow, command);

    assert.equal(permitted("churn check"), bare, `${name}: churn check`);
    assert.equal(permitted("churn check test"), named, `${name}: churn check test`);
    for (const command of ["churn", "churn merge x", "churn start implementer", "churn checkout", `${request.churnPath} merge x`]) {
      assert.ok(!permitted(command), `${name}: ${command}`);
    }
    assert.equal(permitted("churn rm a.txt"), name === "implementer", `${name}: churn rm`);
    assert.equal(matches(deny, "churn rm a.txt"), name !== "implementer", `${name}: churn rm denied`);
  }
});

test("gives the shell the role's whole time limit", async () => {
  const { request, adapter } = sandbox({ ...full, limits: { ...full.limits, minutes: 25 } });
  await adapter.prepare(request);
  const { env } = JSON.parse(readFileSync(join(request.runDir, "settings.json"), "utf8"));
  assert.equal(env.BASH_DEFAULT_TIMEOUT_MS, "1500000");
  assert.equal(env.BASH_MAX_TIMEOUT_MS, "1500000");
});

test("maps unlisted to a permission mode", async () => {
  for (const [access, unlisted, mode] of [
    ["write", "deny", "dontAsk"],
    ["read", "auto", "auto"],
    ["write", "ask", "acceptEdits"],
    ["read", "ask", "manual"],
  ] as const) {
    const { request, adapter } = sandbox({ ...full, permissions: { access, unlisted, allow: [], deny: [] } });
    const { argv } = await adapter.prepare(request);
    assert.equal(argv[argv.indexOf("--permission-mode") + 1], mode);
  }
});

test("puts no secret value in any file, argument, or variable", async () => {
  const { root, request, adapter } = sandbox(full);
  process.env.CHURN_TEST_SECRET = "hunter2-value";
  const account = { env: {}, secretEnv: { ANTHROPIC_AUTH_TOKEN: "CHURN_TEST_SECRET" } };
  const launch = await adapter.prepare({ ...request, account });
  delete process.env.CHURN_TEST_SECRET;

  const everything = [JSON.stringify(launch), ...files(root).map((f) => readFileSync(f, "utf8"))];
  assert.ok(everything.every((text) => !text.includes("hunter2-value")));
});

test("resumes exactly when the transcript exists", async () => {
  const { root, request, adapter } = sandbox(full);
  const first = await adapter.prepare({ ...request, message: "continue" });
  assert.equal(first.argv[first.argv.indexOf("--session-id") + 1], sessionId);
  assert.ok(!first.argv.includes("--resume"));
  // A session that never started has nothing to continue.
  assert.match(first.argv.at(-1)!, /^Read the brief at /);

  const slug = `${root}/wt.feat`.replace(/[^a-zA-Z0-9]/g, "-");
  assert.equal(first.transcriptPath, join(root, "home/.claude/projects", slug, `${sessionId}.jsonl`));
  mkdirSync(dirname(first.transcriptPath!), { recursive: true });
  writeFileSync(first.transcriptPath!, "");

  const second = await adapter.prepare({ ...request, message: "continue" });
  assert.equal(second.argv[second.argv.indexOf("--resume") + 1], sessionId);
  assert.ok(!second.argv.includes("--session-id"));
  assert.match(second.argv.at(-1)!, /^You were stopped/);

  const next = await adapter.prepare({ ...request, message: "next" });
  assert.match(next.argv.at(-1)!, /^Your next task is in the brief at /);
  assert.ok(!next.argv.includes("--system-prompt-snapshot"));

  for (const { argv } of [first, second, next]) assert.deepEqual(filtered(argv), removedTools);
});

test("finds the transcript under the account's folder, through a symlink, and when the name is hashed", async () => {
  const { root, request, adapter } = sandbox(full);
  const long = join(root, "a".repeat(200));
  mkdirSync(long);
  symlinkSync(long, join(root, "link"));
  const account = { env: { CLAUDE_CONFIG_DIR: join(root, "work-claude") }, secretEnv: {} };
  const unknown = await adapter.prepare({ ...request, worktree: join(root, "link"), account });
  assert.equal(unknown.transcriptPath, undefined);

  const path = join(root, "work-claude/projects/cut-and-hashed", `${sessionId}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
  const found = await adapter.prepare({ ...request, worktree: join(root, "link"), account });
  assert.equal(found.transcriptPath, path);
  assert.ok(found.argv.includes("--resume"));
});

test("reads folder trust without writing it", async () => {
  const { root, env, request, adapter } = sandbox(full);
  const account = { env: {}, secretEnv: {} };
  assert.equal(await adapter.isTrusted(request.worktree, account), undefined);

  mkdirSync(env.HOME);
  const projects = { [join(root, "wt.feat")]: { hasTrustDialogAccepted: true } };
  writeFileSync(join(env.HOME, ".claude.json"), JSON.stringify({ projects }));
  assert.equal(await adapter.isTrusted(request.worktree, account), true);
  assert.equal(await adapter.isTrusted(root, account), false);
});
