import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, matchesGlob } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Role } from "@sf/contracts";
import { directorySource, loadDefinition } from "@sf/definition";
import { sandbox, sessionId } from "./helpers.ts";

const loaded = await loadDefinition(
  directorySource(fileURLToPath(new URL("../../definition/test/fixtures/example", import.meta.url))),
);
assert.ok(loaded.ok);
const roles = loaded.definition.roles;

const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name));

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
    read("instructions.md"),
    `# AGENTS.md\n\nUse tabs.\n\n${full.instructions}\n\nDo not write files through the shell: redirects to a file, heredocs, \`tee\`, \`sed -i\`, and the like are refused. Use the Edit and Write tools from the start.\n\nDelete a file with \`sf rm <path>\`, one file at a time. Run it exactly as written, with no prefix such as \`cd ...\`.`,
  );
  assert.deepEqual(JSON.parse(read("mcp.json")).mcpServers, {
    docs: { type: "http", url: "https://example.com/mcp" },
    local: { command: "node", args: ["s.mjs"] },
  });
  assert.equal(read("plugin/skills/release/scripts/run.sh"), "true\n");
  assert.equal(argv[argv.indexOf("--plugin-dir") + 1], join(request.runDir, "plugin"));
});

test("warns only a dontAsk role not to write files through the shell", async () => {
  const base = `# AGENTS.md\n\nUse tabs.\n\n${full.instructions}`;
  const warning =
    "Do not write files through the shell: redirects to a file, heredocs, `tee`, `sed -i`, and the like are refused.";
  const remove =
    "Delete a file with `sf rm <path>`, one file at a time. Run it exactly as written, with no prefix such as `cd ...`.";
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
    assert.equal(readFileSync(join(request.runDir, "instructions.md"), "utf8"), expected, `${access} ${unlisted}`);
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

test("lets a worker run sf check, a write role sf rm, and no other sf command", async () => {
  for (const name of ["implementer", "reviewer"]) {
    const { request, adapter } = sandbox(roles[name]!);
    await adapter.prepare(request);
    const { allow, deny } = JSON.parse(readFileSync(join(request.runDir, "settings.json"), "utf8")).permissions;
    // As Claude Code matches: a deny rule beats an allow rule, and a trailing " *" also matches the bare command.
    const matches = (rules: string[], command: string) =>
      rules.some((rule) => {
        const pattern = /^Bash\((.*)\)$/.exec(rule)?.[1];
        if (pattern === undefined) return false;
        const source = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/ \*$/, "( .*)?").replaceAll("*", ".*");
        return new RegExp(`^${source}$`).test(command);
      });
    const permitted = (command: string) => !matches(deny, command) && matches(allow, command);

    for (const command of ["sf check", "sf check test"]) assert.ok(permitted(command), `${name}: ${command}`);
    for (const command of ["sf", "sf merge x", "sf start implementer", "sf checkout", `${request.sfPath} merge x`]) {
      assert.ok(!permitted(command), `${name}: ${command}`);
    }
    assert.equal(permitted("sf rm a.txt"), name === "implementer", `${name}: sf rm`);
    assert.equal(matches(deny, "sf rm a.txt"), name === "reviewer", `${name}: sf rm denied`);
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
  process.env.SF_TEST_SECRET = "hunter2-value";
  const account = { env: {}, secretEnv: { ANTHROPIC_AUTH_TOKEN: "SF_TEST_SECRET" } };
  const launch = await adapter.prepare({ ...request, account });
  delete process.env.SF_TEST_SECRET;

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
