// The rule orders-58 of docs/rules-catalogue.md. The adapter only writes files, in a folder of the test's own.
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Permissions, Role } from "@churn/contracts";
import { sandbox } from "../helpers.ts";

const gitRead = "Bash(git --no-pager log --stat *)";

/** The commands that the settings of a role with these permissions deny. */
async function denied(t: TestContext, unlisted: Permissions["unlisted"], allow: string[]) {
  const role: Role = {
    name: "builder", kind: "implement", instructions: "Build it.", harness: { type: "claude-code", model: "sonnet" },
    guidance: [], secrets: [], permissions: { access: "write", unlisted, allow, deny: [] }, limits: { minutes: 1 },
    mcpServers: {}, skills: [], setupCommands: [], hooks: [],
  };
  const { root, request, adapter } = sandbox(role);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  await adapter.prepare(request);
  const { deny } = JSON.parse(readFileSync(join(request.runDir, "settings.json"), "utf8")).permissions;
  // As Claude Code matches: `*` stands for any text, and a trailing " *" also matches the bare command.
  const patterns = (deny as string[]).flatMap((rule) => /^Bash\((.*)\)$/.exec(rule)?.[1] ?? []).map((pattern) => {
    const source = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/ \*$/, "( .*)?").replaceAll("*", ".*");
    return new RegExp(`^${source}$`);
  });
  return (command: string) => patterns.some((pattern) => pattern.test(command));
}

const plain = [
  ...[..."abcdefghijklmnopqrstuvwxyz"].map((letter) => `git ${letter}command --option`),
  "git add -A", "git diff main...HEAD", "git log", "git show HEAD", "git status",
];
const redirects = ["git --no-pager log --stat > out", "git --no-pager log --stat >> out", "git --no-pager log --stat 2>out"];

test("orders-58 only a role that is refused unlisted commands and has a `git --no-pager` rule is denied plain Git and redirects", async (t) => {
  const roles: [Permissions["unlisted"], allow: string[], isRefused: boolean][] = [
    ["deny", [gitRead], true], ["deny", ["Bash(npm ci)", gitRead], true],
    ["ask", [gitRead], false], ["auto", [gitRead], false],
    ["deny", [], false], ["deny", ["Bash(git log *)"], false], ["deny", ["Bash(npm ci)"], false],
  ];
  for (const [unlisted, allow, isRefused] of roles) {
    const isDenied = await denied(t, unlisted, allow);
    for (const command of [...plain, ...redirects]) assert.equal(isDenied(command), isRefused, `${unlisted} ${allow}: ${command}`);
    // What its rule allows stays allowed, and so does a command that is not Git's.
    for (const command of ["git --no-pager log --stat", "git --no-pager log --stat a.txt", "npm ci"]) assert.ok(!isDenied(command), command);
  }
});
