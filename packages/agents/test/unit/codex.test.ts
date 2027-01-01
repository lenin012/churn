import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { LaunchRequest, Role } from "@churn/contracts";
import { hookSettings, judge, sandboxSettings } from "../../src/codex-hook.ts";
import { codexProblem, createCodexAdapter } from "../../src/index.ts";

const temporary = () => realpathSync(mkdtempSync(join(tmpdir(), "churn-codex-")));

function put(path: string, text = "") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

const reader: Role = {
  name: "planner",
  kind: "spec",
  instructions: "Plan the work.",
  harness: { type: "codex", model: "gpt-6.2-sol" },
  guidance: [{ path: "AGENTS.md", text: "Be small." }],
  secrets: [],
  permissions: { access: "read", unlisted: "deny", allow: ["Bash(git log *)"], deny: ["Bash(rm *)"] },
  limits: { minutes: 10 },
  mcpServers: {},
  skills: [{ name: "plan", files: { "SKILL.md": "How to plan." } }] as Role["skills"],
  setupCommands: [],
  hooks: [],
};
const writer: Role = {
  ...reader,
  name: "implementer",
  kind: "implement",
  harness: { type: "codex", model: "gpt-6.1-terra", effort: "high" },
  guidance: [],
  permissions: { access: "write", unlisted: "deny", allow: [], deny: [] },
  skills: [],
};

function sandbox(role: Role) {
  const root = temporary();
  const state = join(root, "state");
  const runDir = join(state, "orders/o/attempts/planner-1");
  const request: Omit<LaunchRequest, "sessionId"> = {
    runId: "o/planner/1",
    role,
    worktree: join(root, "wt"),
    repo: join(root, "repo"),
    runDir,
    briefPath: put(join(runDir, "brief.md")),
    message: "start",
    churnPath: join(state, "bin/churn"),
    account: { env: { CODEX_HOME: join(root, "codex") }, secretEnv: {} },
  };
  for (const folder of [request.worktree, request.repo, join(root, "codex")]) mkdirSync(folder);
  put(join(state, "projects/p/churn.sqlite"));
  put(join(state, "daemon.sock"));
  const adapter = createCodexAdapter({ HOME: join(root, "home"), CHURN_CONFIG_DIR: join(root, "config") });
  return { root, state, runDir, request, adapter };
}

const off = [
  "apps", "plugins", "remote_plugin", "shell_snapshot", "multi_agent", "image_generation", "browser_use",
  "computer_use", "goals", "memories", "skill_mcp_dependency_install",
].flatMap((name) => ["--disable", name]);

/** The whole argv, but for the text of `developer_instructions`, which is taken from the launch's. */
function expected({ runDir, request }: ReturnType<typeof sandbox>, argv: string[], model: string[]) {
  const rulesPath = join(runDir, "codex-rules.json");
  const rules = JSON.parse(readFileSync(rulesPath, "utf8"));
  const settings = [
    'approval_policy="never"', 'web_search="disabled"', "agents.enabled=false", "project_doc_max_bytes=0",
    "skills.include_instructions=false", "skills.bundled.enabled=false",
    ...sandboxSettings(rules),
    `projects={"${request.repo}"={trust_level="untrusted"}}`,
    argv.find((arg) => arg.startsWith("developer_instructions="))!,
    ...hookSettings(rulesPath),
  ];
  return [
    "codex", "exec", "--ignore-user-config", "--ignore-rules", "--json", "-o", join(runDir, "last-message.txt"),
    ...model,
    "--cd", request.worktree,
    ...off,
    ...settings.flatMap((setting) => ["-c", setting]),
    `Read the brief at ${request.briefPath} and do what it says.`,
  ];
}

const instructionsOf = (argv: string[]): string =>
  JSON.parse(argv.find((arg) => arg.startsWith("developer_instructions="))!.slice("developer_instructions=".length));

test("launches a read role on Sol", async () => {
  const box = sandbox(reader);
  const launch = await box.adapter.prepare(box.request);
  assert.deepEqual(launch.argv, expected(box, launch.argv, ["--model", "gpt-6.2-sol"]));
  assert.deepEqual(launch.env, {});
  assert.equal(launch.transcriptPath, undefined);
  assert.ok(launch.argv.includes('permissions.factory.extends=":read-only"'));
  for (const flag of ["--sandbox", "--trust", "resume"]) assert.ok(!launch.argv.includes(flag));
  assert.ok(!launch.argv.some((arg) => arg.includes("bypass")));

  const text = instructionsOf(launch.argv);
  const skill = join(box.runDir, "skills/plan/SKILL.md");
  assert.equal(readFileSync(skill, "utf8"), "How to plan.");
  const parts = [
    "Be small.", "Plan the work.", "Bash(git log *)", "Bash(rm *)", "`churn check` and `churn rm` are not available", skill,
  ];
  const places = parts.map((part) => text.indexOf(part));
  assert.ok(places.every((place, i) => place >= 0 && place > (places[i - 1] ?? -1)), text);
  assert.ok(!text.includes("apply_patch"));
});

test("takes the names of Claude Code's reading tools and lists only the shell rules", async () => {
  const said = async (allow: string[]) => {
    const box = sandbox({ ...reader, permissions: { ...reader.permissions, allow } });
    return instructionsOf((await box.adapter.prepare(box.request)).argv);
  };
  const names = ["Read", "Grep", "Glob"];
  const text = await said([...names, "Bash(git log *)"]);
  assert.ok(text.includes("- `Bash(git log *)`"), text);
  for (const name of names) assert.ok(!text.includes(`- \`${name}\``), name);
  assert.ok((await said(names)).includes("Allowed by the role: none."));
});

test("launches a write role on Terra, with its one-file diffs", async () => {
  const box = sandbox(writer);
  const [from, to] = ["a".repeat(40), "b".repeat(40)];
  const launch = await box.adapter.prepare({ ...box.request, fileDiffs: { from, to, paths: ["a.ts"] } });
  assert.deepEqual(launch.argv, expected(box, launch.argv, ["--model", "gpt-6.1-terra", "--effort", "high"]));
  assert.ok(launch.argv.includes('permissions.factory.extends=":workspace"'));
  assert.ok(instructionsOf(launch.argv).includes("Change files only with `apply_patch`."));
  const rules = JSON.parse(readFileSync(join(box.runDir, "codex-rules.json"), "utf8"));
  assert.equal(rules.allow.length, 1);
  assert.match(rules.allow[0], /^Bash\(git --no-pager .* -- a\.ts\)$/);
});

test("describes git moves only for a write role with the exact grant", async () => {
  for (const [access, allow, eligible] of [
    ["write", ["Bash(git mv *)"], true],
    ["write", ["Bash(git *)"], false],
    ["write", [], false],
    ["read", ["Bash(git mv *)"], false],
  ] as const) {
    const box = sandbox({ ...writer, permissions: { ...writer.permissions, access, allow: [...allow] } });
    const text = instructionsOf((await box.adapter.prepare(box.request)).argv);
    assert.equal(text.includes("`git mv <from> <to>`"), eligible);
    assert.equal(text.includes("`git mv -- <from> <to>`"), eligible);
    assert.equal(text.includes("exactly two plain, unprotected worktree paths"), eligible);
    assert.equal(text.includes("Change files only with `apply_patch`."), access === "write" && !eligible);
  }
});

test("says which setup commands have run, and that they cannot run again", async () => {
  const said = async (setupCommands: string[]) => {
    const box = sandbox({ ...writer, setupCommands });
    return instructionsOf((await box.adapter.prepare(box.request)).argv);
  };
  const text = await said(["npm ci", "make deps"]);
  assert.match(text, /have already run in the worktree\. This session has no network to run them again:\n\n- `npm ci`\n- `make deps`/);
  assert.ok(!(await said([])).includes("setup commands"));
});

test("declares the runtime's tools that each kind of role may use", async () => {
  const cases: [string, Partial<Role>, string[] | undefined, string[], unknown][] = [
    ["review", { ...reader, kind: "review" }, undefined, [], false],
    ["planner", reader, undefined, ["churn_check"], "any"],
    ["implementer", writer, ["unit"], ["churn_check", "churn_rm"], ["unit"]],
    ["implementer of no files", writer, undefined, ["churn_check", "churn_rm"], []],
    ["verifier", { ...writer, kind: "verify" }, undefined, ["churn_check", "churn_rm"], "any"],
  ];
  for (const [name, role, namesFilesOf, tools, check] of cases) {
    const box = sandbox({ ...role, limits: { minutes: 90 } } as Role);
    const { argv } = await box.adapter.prepare({
      ...box.request,
      actionsServer: "/runtime/actions.ts",
      namesFilesOf: namesFilesOf as LaunchRequest["namesFilesOf"],
    });
    const rules = JSON.parse(readFileSync(join(box.runDir, "codex-rules.json"), "utf8"));
    assert.deepEqual(rules.actions, { check, rm: role.permissions!.access === "write" }, name);
    const declared = argv.filter((arg) => arg.startsWith("mcp_servers."));
    const expectedSettings = [
      `command=${JSON.stringify(process.execPath)}`,
      `args=${JSON.stringify(["/runtime/actions.ts", box.request.churnPath, box.runDir])}`,
      `enabled_tools=${JSON.stringify(tools)}`,
      'default_tools_approval_mode="approve"',
      "required=true",
      "tool_timeout_sec=5400",
    ].map((setting) => `mcp_servers.churn.${setting}`);
    assert.deepEqual(declared, tools.length ? expectedSettings : [], name);
    const text = instructionsOf(argv);
    assert.equal(text.includes("are not available here"), !tools.length, name);
    for (const tool of ["churn_check", "churn_rm"]) assert.equal(text.includes(`\`${tool}\``), tools.includes(tool), name);
    if (tools.length) assert.match(text, /call the tool; the shell form is refused/);
    assert.equal(text.includes("`churn_check` takes no `check`, or one of: `unit`."), namesFilesOf !== undefined, name);
  }
});

test("gives an isolated launch the check tool only with checks that its role may run", async () => {
  const cases: [string, Role, Partial<LaunchRequest>, unknown][] = [
    ["without checks", writer, {}, false],
    ["implementer", writer, { isolatedChecks: true, namesFilesOf: ["unit"] }, ["unit"]],
    ["verifier", { ...writer, kind: "verify" }, { isolatedChecks: true }, "any"],
    ["reviewer", { ...reader, kind: "review" }, { isolatedChecks: true }, false],
  ];
  for (const [name, role, more, check] of cases) {
    const box = sandbox(role);
    const { argv } = await box.adapter.prepare({
      ...box.request, ...more, isolated: true, actionsServer: "/runtime/actions.ts",
    });
    const rules = JSON.parse(readFileSync(join(box.runDir, "codex-rules.json"), "utf8"));
    assert.deepEqual(rules.actions.check, check, name);
    assert.deepEqual(rules.isolatedRun,
      { id: box.request.runId, worktree: box.request.worktree, ...(check !== false && { checks: true }) }, name);
    assert.equal(argv.some((arg) => arg.startsWith("mcp_servers.churn.enabled_tools=") && arg.includes("churn_check")),
      check !== false, name);
  }
});

test("writes the rules that the hook judges by", async () => {
  const box = sandbox(reader);
  await box.adapter.prepare(box.request);
  const { root, state } = box;
  const databases = (folder: string) =>
    ["token", "churn.sqlite", "churn.sqlite-wal", "churn.sqlite-shm"].map((name) => join(folder, name));
  const rules = JSON.parse(readFileSync(join(box.runDir, "codex-rules.json"), "utf8"));
  assert.deepEqual(rules, {
    access: "read",
    worktree: box.request.worktree,
    protected: [
      ...databases(state),
      ...databases(join(state, "projects/p")),
      join(state, "daemon.sock"),
      join(state, "definitions"),
      join(root, "config"),
      join(root, "codex/.env"),
      join(root, "codex/auth.json"),
      join(box.runDir, "codex-check-env.json"),
    ],
    allow: ["Bash(git log *)"],
    deny: ["Bash(rm *)"],
    actions: { check: "any", rm: false },
  });
  assert.ok(!rules.protected.some((path: string) => box.request.briefPath.startsWith(path)));
});

test("reads a reference file with the rules and profile that it has anyway", async () => {
  const box = sandbox(reader);
  const file = put(join(box.runDir, "references/01-plan.md"), "plan");
  const prepare = async (readFiles?: string[]) => {
    const { argv } = await box.adapter.prepare({ ...box.request, readFiles });
    return { argv, rules: JSON.parse(readFileSync(join(box.runDir, "codex-rules.json"), "utf8")) };
  };
  const plain = await prepare();
  const linked = await prepare([file]);
  assert.deepEqual(linked.argv, plain.argv);
  assert.deepEqual(linked.rules.protected, plain.rules.protected);
  const said = (command: string) =>
    judge(linked.rules, { tool_name: "Bash", tool_input: { command }, cwd: box.request.worktree });
  assert.equal(said(`cat ${file}`), undefined);
  assert.equal(said(`sed -n '1,5p' ${file}`), undefined);
  for (const path of [join(box.runDir, "codex-check-env.json"), join(box.state, "projects/p/churn.sqlite")]) {
    assert.ok(said(`cat ${path}`), path);
  }

  const link = join(box.runDir, "references/link.md");
  symlinkSync(put(join(temporary(), "kept.md")), link);
  await assert.rejects(box.adapter.prepare({ ...box.request, readFiles: [link] }), /not a readable reference file/);
});

test("protects the login files and where their links lead", async () => {
  const box = sandbox(reader);
  const kept = temporary();
  for (const name of [".env", "auth.json"]) symlinkSync(put(join(kept, name)), join(box.root, "codex", name));
  const launch = await box.adapter.prepare(box.request);
  const profile = launch.argv.find((arg) => arg.startsWith("permissions.factory.filesystem="))!;
  for (const path of [join(box.root, "codex/auth.json"), join(kept, "auth.json"), join(kept, ".env")]) {
    assert.ok(profile.includes(`${JSON.stringify(path)}="deny"`), path);
  }
  const text = instructionsOf(launch.argv);
  assert.ok(text.includes("a wildcard that may lead out of the worktree"));
  assert.ok(text.includes("of a folder that holds a protected path"));
});

test("protects a linked folder under both of its paths", async () => {
  const box = sandbox(reader);
  const kept = join(temporary(), "config");
  mkdirSync(kept);
  symlinkSync(kept, join(box.root, "config"));
  await box.adapter.prepare(box.request);
  const rules = JSON.parse(readFileSync(join(box.runDir, "codex-rules.json"), "utf8"));
  for (const path of [kept, join(box.root, "config")]) assert.ok(rules.protected.includes(path), path);
  assert.equal(new Set(rules.protected).size, rules.protected.length);
});

test("refuses a role that Codex cannot hold to", async () => {
  const { permissions } = reader;
  const cases: [Partial<Role>, RegExp][] = [
    [{ hooks: [{ format: "claude-code", events: {} }] as unknown as Role["hooks"] }, /no hooks/],
    [{ mcpServers: { docs: { command: "docs" } } }, /no MCP servers/],
    [{ permissions: { ...permissions, unlisted: "auto" } }, /deny unlisted/],
    [{ permissions: { ...permissions, unlisted: "ask" } }, /deny unlisted/],
    [{ permissions: { ...permissions, allow: ["Read(x)"] } }, /cannot enforce.*Read\(x\)/],
    [{ permissions: { ...permissions, deny: ["mcp__docs__search"] } }, /cannot enforce/],
  ];
  for (const [over, message] of cases) {
    const box = sandbox({ ...reader, ...over });
    await assert.rejects(box.adapter.prepare(box.request), message);
  }
});

test("refuses Codex on a work installation", () => {
  const home = temporary();
  assert.match(codexProblem("work", { CODEX_HOME: home })!, /work installation/);
  assert.equal(codexProblem("personal", { CODEX_HOME: home }), undefined);
  assert.equal(codexProblem(undefined, { CODEX_HOME: home }), undefined);
});

test("refuses a Codex home that is not there", () => {
  const home = temporary();
  assert.match(codexProblem("personal", { HOME: home })!, /Codex home/);
  assert.match(codexProblem("personal", { CODEX_HOME: "relative" })!, /Codex home/);
  assert.match(codexProblem("personal", {})!, /Codex home/);
  mkdirSync(join(home, ".codex"));
  assert.equal(codexProblem("personal", { HOME: home }), undefined);
});

test("refuses a link that leads out of the Codex home", () => {
  for (const name of ["AGENTS.md", ".env"]) {
    const linked = (target: (home: string) => string) => {
      const home = temporary();
      symlinkSync(target(home), join(home, name));
      return codexProblem("personal", { CODEX_HOME: home });
    };
    const outside = linked(() => put(join(temporary(), "kept"), "secret text"));
    assert.ok(outside?.includes(name) && outside.includes("replace it"), outside);
    assert.ok(!outside?.includes("secret text"));
    assert.ok(linked((home) => join(home, "gone"))?.includes(name));
    assert.equal(linked((home) => put(join(home, "kept"))), undefined);
  }
});

/** 2026-12-27T06:28:39.670Z as a version 7 UUID. */
const id = `${Date.parse("2026-12-27T06:28:39.670Z").toString(16).padStart(12, "0").replace(/^(.{8})/, "$1-")}-7000-8000-000000000001`;
const started = (thread_id = id) => JSON.stringify({ type: "thread.started", thread_id });

function sessions() {
  process.env.TZ = "America/New_York";
  const home = temporary();
  const env = { CODEX_HOME: home };
  const path = (second: string, session = id) =>
    join(home, `sessions/2026/12/27/rollout-2026-12-27T01-28-${second}-${session}.jsonl`);
  const write = (second: string, meta = id, session = id) =>
    put(path(second, session), `${JSON.stringify({ type: "session_meta", payload: { id: meta } })}\n`);
  return { env, path, write, announced: createCodexAdapter({}).announcedSession };
}

test("finds the announced session's file by its ID and the local time", () => {
  for (const second of ["38", "39", "40"]) {
    const { env, path, write, announced } = sessions();
    write(second);
    assert.deepEqual(announced(started(), env), { sessionId: id, transcriptPath: path(second) });
  }
});

test("looks again at each later line, and keeps the first ID", () => {
  const { env, path, write, announced } = sessions();
  const newer = id.replace(/1$/, "2");
  write("39", newer, newer);
  assert.equal(announced(started(), env), undefined);
  write("39");
  assert.deepEqual(announced(started(newer), env), { sessionId: id, transcriptPath: path("39") });
});

test("takes no file that is not surely the session's", () => {
  const wrong = sessions();
  wrong.write("39", "another");
  assert.equal(wrong.announced(started(), wrong.env), undefined);

  const two = sessions();
  two.write("39");
  two.write("40");
  assert.equal(two.announced(started(), two.env), undefined);

  const linked = sessions();
  const kept = put(join(temporary(), "kept.jsonl"), `${JSON.stringify({ type: "session_meta", payload: { id } })}\n`);
  mkdirSync(dirname(linked.path("39")), { recursive: true });
  symlinkSync(kept, linked.path("39"));
  assert.equal(linked.announced(started(), linked.env), undefined);
});

test("takes no ID from another line", () => {
  const { env, write, announced } = sessions();
  write("39");
  assert.equal(announced("not JSON", env), undefined);
  assert.equal(announced("null", env), undefined);
  assert.equal(announced(started("../../x"), env), undefined);
  assert.equal(announced(started(id.replace("-7000-", "-4000-")), env), undefined);
  assert.equal(announced(JSON.stringify({ type: "turn.started" }), env), undefined);
  assert.equal(announced(started(), env)?.sessionId, id);
});
