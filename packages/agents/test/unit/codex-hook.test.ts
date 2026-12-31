import assert from "node:assert/strict";
import { homedir } from "node:os";
import { test } from "node:test";
import { type HookRules, judge, sandboxSettings, unknownRules } from "../../src/codex-hook.ts";

const rules: HookRules = {
  access: "write",
  worktree: "/work/tree",
  protected: ["/state/token", "/config", `${homedir()}/.codex/.env`, `${homedir()}/secret`],
  allow: ["Bash(npm ci)", "Bash(npm run *)", "Bash(node tool.js *)", "Bash(git log *)"],
  deny: ["Bash(npm run publish *)", "Bash(git log -p *)", "apply_patch(*.lock)"],
};
const bash = (command: unknown) => judge(rules, { tool_name: "Bash", tool_input: { command }, cwd: "/work/tree" });

const allowed = [
  "cat a.txt",
  "cat a.txt | grep -n 'x;y' && ls; pwd",
  "grep 'a$' \"b (c) {d}\" a.txt",
  "grep \"end$\" a.txt 2>/dev/null",
  "ls 2>&1",
  "ls >&2 &>/dev/null",
  "wc -l < a.txt",
  "cat .env.example",
  "env cat a.txt",
  "time nice ls",
  "sh -c 'cat a.txt'",
  "/bin/zsh -lc \"ls && pwd\"",
  "node tool.js --fast",
  "[ -f a.txt ]",
  "find . -name '*.ts'",
  "sed -n '1,20p' a.txt",
  "sed -n '$p' a.txt",
  "rg -n pattern src",
  "npm ci",
  "npm run test",
  "git log --oneline",
  "cd src",
  "ls && cd src",
  "sh -c 'cd src' && ls",
  "cat ~/notes.txt a~b '~user/x'",
  "ls ~; ls ~",
  "printf '%s $x' a",
  "node tool.js -p x",
];

const refused: [string, string][] = [
  ["a `b`", "certainty"],
  ["echo \"`b`\"", "certainty"],
  ["echo $HOME", "certainty"],
  ["echo \"$(ls)\"", "certainty"],
  ["echo ${x}", "certainty"],
  ["echo $'x'", "certainty"],
  ["cat $=HOME/secret", "certainty"],
  ["cat $~HOME/secret", "certainty"],
  ["cat $^HOME/secret", "certainty"],
  ["cat $+HOME", "certainty"],
  ["cat \"$~HOME/secret\"", "certainty"],
  ["cat $\\\nHOME/secret", "certainty"],
  ["cat ~user/secret", "certainty"],
  ["cat ~+/a.txt", "certainty"],
  ["cat < ~user/secret", "certainty"],
  ["ls --a=~user/secret", "certainty"],
  ["printf %d 'a[$(ls)]'", "certainty"],
  ["test 'a[`ls`]' -eq 1", "certainty"],
  ["[ 'a[$(ls)]' -eq 1 ]", "certainty"],
  ["cat <<EOF", "certainty"],
  ["diff <(ls) a", "certainty"],
  ["(ls)", "certainty"],
  ["echo {a,b}", "certainty"],
  ["=ls", "certainty"],
  ["ls # '\ngit commit'", "certainty"],
  ["echo 'open", "certainty"],
  ["echo x > a.txt", "redirected"],
  ["echo x >> a.txt", "redirected"],
  ["echo x >| a.txt", "redirected"],
  ["echo x &> a.txt", "redirected"],
  ["echo x >& a.txt", "redirected"],
  // 1
  ["A=1 ls", "assigned"],
  // 2
  ["env -i ls", "wrapper"],
  ["env A=1 ls", "wrapper"],
  ["env git commit", "commits"],
  ["command git push", "commits"],
  ["env", "not listed"],
  // 3
  ["bash", "shell"],
  ["sh script.sh", "shell"],
  ["/bin/sh -x -c ls", "shell"],
  ["sh -c \"git commit\"", "commits"],
  // 4
  ["eval ls", "never"],
  [". ./a.sh", "never"],
  ["sudo ls", "never"],
  ["ls | xargs rm", "never"],
  // 5
  ["node", "interpreter"],
  ["node -i", "interpreter"],
  ["node -e '1'", "interpreter"],
  ["python3 - a", "interpreter"],
  ["python -c 'x'", "interpreter"],
  ["node -r mod -e '1'", "interpreter"],
  ["node inspect -e '1'", "interpreter"],
  ["deno run -", "interpreter"],
  // 6
  ["wt list", "factory"],
  ["hc connect", "factory"],
  ["/usr/local/bin/churn check", "factory"],
  ["git commit -m x", "commits"],
  ["GIT commit", "commits"],
  ["git -C . push", "commits"],
  ["/usr/bin/git merge x", "commits"],
  ["git -c alias.c=commit c", "alias"],
  ["ls\ngit push", "commits"],
  ["ls & git push", "commits"],
  // 7
  ["npm run publish", "deny rule"],
  ["/usr/bin/git -C . log -p", "deny rule"],
  // 8
  ["cat .env", "env file"],
  ["cat sub/.env.local", "env file"],
  ["cat .env.ci.local", "env file"],
  ["grep x --file=.env.production", "env file"],
  ["cat .en*", "env file"],
  ["cat < .env", "env file"],
  // 9
  ["cat /state/token", "protected"],
  ["cat /config/config.yaml", "protected"],
  ["cat ../../state/token", "protected"],
  ["cat ~/secret", "protected"],
  ["ls --a=/config", "protected"],
  ["cd /state && cat token", "change of folder"],
  ["cd ../.. && cat state/token", "change of folder"],
  ["sh -c 'cd /state; cat token'", "change of folder"],
  ["command cd /state\ncat token", "change of folder"],
  // 10 comes after 9
  ["npm run test /config", "protected"],
  // 11 and 12
  ["find . -delete", "not listed"],
  ["find . -exec rm x ';'", "not listed"],
  ["sed -i s/a/b/ a.txt", "not listed"],
  ["sed -n 'w out' a.txt", "not listed"],
  ["rg --pre cat x", "not listed"],
  ["rg --hostname-bin=x y", "not listed"],
  ["rm a.txt", "not listed"],
  ["npm publish", "not listed"],
  ["git status", "not listed"],
  ["< a.txt", "not listed"],
];

test("allows the commands that the rules allow", () => {
  for (const command of allowed) assert.equal(bash(command), undefined, command);
});

test("refuses the rest, each for its reason", () => {
  for (const [command, reason] of refused) assert.ok(bash(command)?.includes(reason), `${command}: ${bash(command)}`);
});

test("judges the tool", () => {
  assert.equal(judge(rules, { tool_name: "exec", tool_input: "anything" }), undefined);
  assert.ok(judge(rules, { tool_name: "web_search", tool_input: {} }));
  assert.ok(bash(["ls"]));
  assert.ok(judge(rules, { tool_name: "Bash" }));
});

const patch = (...headers: string[]) => `*** Begin Patch\n${headers.map((header) => `*** ${header}\n+x\n`).join("")}*** End Patch`;
const apply = (tool_input: object, over: Partial<HookRules> = {}) =>
  judge({ ...rules, ...over }, { tool_name: "apply_patch", tool_input, cwd: "/work/tree" });

test("allows a patch inside the worktree, under either key", () => {
  assert.equal(apply({ command: patch("Add File: a.txt", "Update File: /work/tree/b", "Delete File: c") }), undefined);
  assert.equal(apply({ input: patch("Add File: a.txt") }), undefined);
});

test("refuses every other patch", () => {
  const cases: [string, string][] = [
    ["Add File: ../a", "outside"],
    ["Update File: /etc/hosts", "outside"],
    ["Update File: a\n*** Move to: ../b", "outside"],
    ["Delete File: .git/config", "git or Codex"],
    ["Add File: sub/.codex/config.toml", "git or Codex"],
    ["Add File: sub/.env", "env file"],
    ["Add File: package.lock", "deny rule"],
  ];
  for (const [header, reason] of cases) assert.ok(apply({ command: patch(header) })?.includes(reason), header);
  assert.ok(apply({ command: patch("Add File: a") }, { protected: ["/work/tree/a"] })?.includes("protected"));
  assert.ok(apply({ command: patch("Add File: a") }, { access: "read" })?.includes("may not change"));
  assert.ok(apply({ command: patch() })?.includes("no file"));
  assert.ok(apply({ a: patch("Add File: a"), b: patch("Add File: b") })?.includes("no file"));
});

test("names the rules that Codex cannot enforce", () => {
  assert.deepEqual(unknownRules(["Bash(ls)", "apply_patch(a)", "Read(x)"], ["Bash(rm *)", "apply_patch(a)", "Edit"]), [
    "apply_patch(a)",
    "Read(x)",
    "Edit",
  ]);
});

test("denies the protected paths and env files in the profile", () => {
  const [name, extension, filesystem] = sandboxSettings(rules);
  assert.equal(name, 'default_permissions="factory"');
  assert.equal(extension, 'permissions.factory.extends=":workspace"');
  assert.ok(filesystem.includes('"/config"="deny"'));
  assert.ok(filesystem.includes('".env"="deny"'));
  assert.ok(filesystem.includes('"**/.env.*.local"="deny"'));
  assert.ok(filesystem.endsWith('"glob_scan_max_depth"=3}'));
  assert.equal(sandboxSettings({ ...rules, access: "read" })[1], 'permissions.factory.extends=":read-only"');
});
