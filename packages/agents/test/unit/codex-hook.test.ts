import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type HookRules, canGitMove, classifyTreeMetadata, judge, sandboxSettings, unknownRules } from "../../src/codex-hook.ts";
import { fileDiffCommand } from "../../src/claude-code.ts";

const rules: HookRules = {
  access: "write",
  worktree: "/work/tree",
  protected: [
    "/state/token",
    "/config",
    `${homedir()}/.codex/.env`,
    `${homedir()}/.codex/auth.json`,
    `${homedir()}/secret`,
  ],
  allow: ["Bash(npm ci)", "Bash(npm run *)", "Bash(node tool.js *)", "Bash(git log *)", "Bash(git diff *)"],
  deny: ["Bash(npm run publish *)", "Bash(git log -p *)", "apply_patch(*.lock)"],
  actions: { check: false, rm: false },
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
  "cd src",
  "ls && cd src",
  "sh -c 'cd src' && ls",
  "cat ~/notes.txt a~b '~user/x'",
  "ls ~; ls ~",
  "printf '%s $x' a",
  "node tool.js -p x",
  "ls src/*.ts",
  "cat src/**/*.ts",
  "rg x src",
  "grep '*' a.txt",
  "[ -f a.txt ] && echo \\* '?'",
  "ls -l ~",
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
  ["git log --oneline", "not listed"],
  ["git diff main..HEAD -- src", "not listed"],
  ["< a.txt", "not listed"],
  // the login file, wildcards and recursive reads
  ["cat ~/.codex/auth.json", "protected"],
  ["cat ~/.codex/*", "pattern"],
  ["cat ../*/x", "pattern"],
  ["cat */../../x", "pattern"],
  ["cat < ../*", "pattern"],
  ["ls --a=../*", "pattern"],
  ["cat a[", "pattern"],
  ["cat ***/x", "pattern"],
  ["rg x ~", "holds a protected path"],
  ["rg / src", "holds a protected path"],
  ["grep -r x /", "holds a protected path"],
  ["egrep x ~", "holds a protected path"],
  ["fgrep x ~", "holds a protected path"],
  ["diff -r ~ a", "holds a protected path"],
  ["find ~", "holds a protected path"],
  ["env find ~", "holds a protected path"],
  ["ls -lR ~", "holds a protected path"],
  ["ls --recursive ~", "holds a protected path"],
  ["git diff --no-index ~ a", "holds a protected path"],
  ["git diff ~/.codex src", "holds a protected path"],
  ["git --no-pager diff src ~/.codex", "holds a protected path"],
];

const envExclusions = [".env", ".env.local", ".env.*.local", ".env.development", ".env.production", ".env.staging", ".env.test"]
  .flatMap((name) => [`':(top,exclude,icase,glob)**/${name}'`, `':(top,exclude,icase,glob)**/${name}/**'`]).join(" ");

test("Git grammar is enforced with and without a role allow", () => {
  const { worktree, mine } = linked();
  const id = "a".repeat(40);
  const recognized = [
    `git --no-pager --no-optional-locks -c core.fsmonitor=false diff --no-ext-diff --no-textconv --ignore-submodules=all HEAD -- src ${envExclusions}`,
    `git --no-pager --no-optional-locks -c core.fsmonitor=false diff --no-ext-diff --no-textconv --ignore-submodules=all --cached --stat -- ${envExclusions}`,
    `git --no-pager --no-optional-locks -c core.fsmonitor=false diff --no-ext-diff --no-textconv --ignore-submodules=all --name-only -- ${envExclusions}`,
    `git --no-pager --no-optional-locks -c core.fsmonitor=false status --short --ignore-submodules=all -- ${envExclusions}`,
    "git --no-pager -c core.fsmonitor=false log --no-show-signature --oneline",
    `git --no-pager -c core.fsmonitor=false show --no-show-signature --no-ext-diff --no-textconv HEAD -- ${envExclusions}`,
    "git --no-pager -c core.fsmonitor=false rev-parse --verify HEAD",
    "git --no-pager -c core.fsmonitor=false merge-base HEAD HEAD^",
    `git --no-pager --no-optional-locks -c core.fsmonitor=false ls-files -- src ${envExclusions}`,
    `git --no-pager -c core.fsmonitor=false ls-files -- src ${envExclusions}`,
    "git --no-pager -c core.fsmonitor=false branch --list",
    "git --no-pager -c core.fsmonitor=false branch --show-current",
    "git --no-pager -c core.fsmonitor=false log --no-show-signature --oneline --end-of-options HEAD..main",
    `git --no-pager --literal-pathspecs -c core.fsmonitor=false diff --no-ext-diff --no-textconv --no-color --find-renames ${id} ${id} -- src/a.ts`,
  ];
  const invalid = [
    "git status --short", "git add file", "git checkout HEAD", "git dif", "GIT status",
    "/usr/bin/git status", "git --git-dir=other status", "git -C other status",
    "git -c core.pager=evil status", "git --no-pager -c core.fsmonitor=false branch --delete main",
    "git --no-pager -c core.fsmonitor=false log --no-show-signature --oneline --output=file",
    "git --no-pager -c core.fsmonitor=false show --no-show-signature --no-ext-diff --textconv HEAD",
    "git --no-pager --no-optional-locks -c core.fsmonitor=false diff --no-ext-diff --no-textconv --no-index a b",
    "git --no-pager --no-optional-locks -c core.fsmonitor=false diff --no-ext-diff --no-textconv --ext-diff",
    "git --no-pager -c core.fsmonitor=false rev-parse --verify HEAD other",
    "git --no-pager --no-optional-locks -c core.fsmonitor=false status --short",
    "git --no-pager --no-optional-locks -c core.fsmonitor=false diff --no-ext-diff --no-textconv --ignore-submodules=all src/a.ts",
    "git --no-pager --no-optional-locks -c core.fsmonitor=false diff --no-ext-diff --no-textconv -- src",
  ];
  for (const allow of [[], ["Bash(git *)", "Bash(/usr/bin/git *)", "Bash(GIT *)"]]) {
    for (const command of recognized) assert.equal(judge({ ...mine, allow }, { tool_name: "Bash", tool_input: { command }, cwd: worktree }, () => "file"), undefined, command);
    for (const command of invalid) assert.ok(judge({ ...mine, allow }, { tool_name: "Bash", tool_input: { command }, cwd: worktree }), command);
  }
  for (const command of ["git --no-pager log --no-show-signature --pretty=medium --no-ext-diff --no-textconv --max-count=50 --stat -- src", "git --no-pager -c core.fsmonitor=false diff --cached --no-ext-diff --no-textconv --submodule=short --merge-base --end-of-options HEAD", "git --no-pager -c core.fsmonitor=false show --no-show-signature --pretty=medium --no-ext-diff --no-textconv --submodule=short --end-of-options HEAD"]) {
    const call = (allow: string[]) => judge({ ...mine, allow }, { tool_name: "Bash", tool_input: { command }, cwd: worktree });
    assert.ok(call([]), command);
    assert.equal(call(["Bash(git *)"]), undefined, command);
  }
  for (const command of [
    "git --no-pager -c core.fsmonitor=false diff --cached '--no-ext-diff --no-textconv' --submodule=short --merge-base --end-of-options HEAD",
    "git --no-pager -c core.fsmonitor=false log '--no-show-signature --oneline' --end-of-options HEAD..main",
    "git --no-pager -c core.fsmonitor=false show --no-show-signature --pretty=medium '--no-ext-diff --no-textconv' --submodule=short --end-of-options HEAD",
  ]) assert.ok(judge({ ...mine, allow: ["Bash(git *)"] }, { tool_name: "Bash", tool_input: { command }, cwd: worktree }));
});

test("Git file show requires the role's exact invocation and file metadata", () => {
  const { worktree, mine } = linked();
  const command = "git --no-pager show --no-textconv main:docs/synthetic.txt";
  const call = (text: string, allow: string[], protectedPaths = mine.protected, result: "file" | "absent" | "unavailable" = "file") =>
    judge({ ...mine, allow, protected: protectedPaths }, { tool_name: "Bash", tool_input: { command: text }, cwd: join(worktree, "src") },
      (folder, ref, path, expected) => {
        assert.equal(folder, worktree);
        assert.equal(ref, "main");
        assert.equal(path, expected);
        return result;
      });
  const exact = [`Bash(${command})`];
  assert.equal(call(command, exact), undefined);
  assert.ok(judge({ ...mine, allow: exact, deny: exact }, { tool_name: "Bash", tool_input: { command: "git --no-pager show --no-textconv 'main:docs/synthetic.txt'" }, cwd: worktree }, () => "file"));
  assert.ok(call(command, []));
  assert.ok(call(command, ["Bash(git *)"]));
  assert.ok(call(command, exact, [join(worktree, "docs/synthetic.txt")]));
  assert.ok(call(command, exact, mine.protected, "absent"));
  assert.ok(call(command, exact, mine.protected, "unavailable"));
  for (const path of ["docs/.env", "../outside", "/absolute", "docs/*.txt"]) {
    const unsafe = `git --no-pager show --no-textconv main:${path}`;
    assert.ok(call(unsafe, [`Bash(${unsafe})`]));
  }
  const repositoryRule = "git --no-pager show --no-textconv main:docs/rules-catalogue.md";
  assert.equal(call(repositoryRule, [`Bash(${repositoryRule})`]), undefined);
});

test("bare Git reads suggest safe commands", () => {
  const { mine, worktree } = linked();
  for (const sub of ["diff", "status", "log", "show", "rev-parse", "merge-base", "ls-files", "branch"]) {
    const call = (command: string) => judge({ ...mine, allow: [] }, { tool_name: "Bash", tool_input: { command }, cwd: worktree });
    for (const command of [`git ${sub}`, `git ${sub} unsafe-operand`]) {
      const reason = call(command);
      assert.ok(reason, command);
      assert.ok(reason.includes("only the listed Git commands; try "), command);
      const suggestion = reason.split("; try ")[1];
      assert.ok(!suggestion.includes("unsafe-operand"));
      assert.equal(call(suggestion), undefined, suggestion);
    }
  }
  assert.ok(judge({ ...mine, allow: [] }, { tool_name: "Bash", tool_input: { command: "git add file" }, cwd: worktree })?.includes("only the listed Git commands"));
});

test("Git ls-files requires fixed env exclusions for root reads", () => {
  const { mine, worktree } = linked();
  writeFileSync(join(worktree, "src/.env"), "synthetic");
  writeFileSync(join(worktree, "src/deep/.ENV.test"), "synthetic");
  const prefix = "git --no-pager --no-optional-locks -c core.fsmonitor=false ls-files --";
  const call = (command: string) => judge({ ...mine, allow: [] }, { tool_name: "Bash", tool_input: { command }, cwd: worktree });
  assert.ok(call(prefix));
  assert.equal(call("git ls-files"), `the command is not listed; Codex workers take only the listed Git commands; try ${prefix} ${envExclusions}`);
  assert.equal(call(`${prefix} ${envExclusions}`), undefined);
  assert.equal(call(`${prefix} src ${envExclusions}`), undefined);
  assert.ok(call(`${prefix} ${envExclusions} src`));
  assert.ok(call(`${prefix} ${envExclusions.replace("icase,", "")}`));
  assert.ok(call(`${prefix} ${envExclusions.replaceAll("top,", "")}`));
  assert.ok(call(`${prefix} ':(exclude)other' ${envExclusions}`));
  assert.ok(call(`${prefix} ${envExclusions.replaceAll("'", "")}`));
  const nested = "git -C src --no-pager --no-optional-locks -c core.fsmonitor=false ls-files --";
  assert.ok(call(`${nested} ../other ${envExclusions.replaceAll("top,", "")}`));
  assert.equal(call(`${nested} ../other ${envExclusions}`), undefined);
});

test("Git status, cached diff and show require env exclusions for implicit scopes", () => {
  const { mine, worktree } = linked();
  writeFileSync(join(worktree, "src/.env"), "synthetic");
  const call = (command: string) => judge({ ...mine, allow: [] }, { tool_name: "Bash", tool_input: { command }, cwd: worktree });
  // Git's pathspec documentation says exclusion-only pathspecs subtract from the
  // result as if no pathspec were given; top anchors them at the worktree root.
  // This applies to the index and commit too, independent of files on disk.
  for (const command of [
    "git --no-pager --no-optional-locks -c core.fsmonitor=false status --short --ignore-submodules=all",
    "git --no-pager --no-optional-locks -c core.fsmonitor=false diff --no-ext-diff --no-textconv --ignore-submodules=all --cached --name-only",
    "git --no-pager -c core.fsmonitor=false show --no-show-signature --no-ext-diff --no-textconv HEAD",
  ]) {
    assert.ok(call(command));
    assert.ok(call(`${command} --`));
    assert.equal(call(`${command} -- ${envExclusions}`), undefined);
    assert.ok(call(`${command} -- ${envExclusions.replace("icase,", "")}`));
    assert.ok(call(`${command} -- ${envExclusions} ':(top)src'`));
    assert.ok(call(`${command} -- ${envExclusions.replaceAll("'", "")}`));
  }
});

test("hardened Git show accepts only HEAD without a role allow", () => {
  const { mine, worktree } = linked();
  const call = (revision: string) => judge({ ...mine, allow: [] }, {
    tool_name: "Bash",
    tool_input: { command: `git --no-pager -c core.fsmonitor=false show --no-show-signature --no-ext-diff --no-textconv ${revision} -- ${envExclusions}` },
    cwd: worktree,
  });
  assert.equal(call("HEAD"), undefined);
  assert.ok(call("a".repeat(40)));
  assert.ok(call("HEAD^"));
});

test("generated literal diff accepts quoted brackets while retaining path checks", () => {
  const { worktree, mine } = linked();
  const id = "a".repeat(40);
  const other = "b".repeat(40);
  const command = fileDiffCommand(id, other, "app/[id]/page.ts")!;
  const allow = [`Bash(${command})`];
  let entries: Record<string, "file" | "absent" | "unavailable"> = { [id]: "file", [other]: "file" };
  const metadata = (folder: string, commit: string, path: string, expected: string) => {
    assert.equal(folder, worktree);
    assert.equal(path, "app/[id]/page.ts");
    assert.equal(expected, path);
    return entries[commit];
  };
  const call = (value: string, protectedPaths = mine.protected, deny: string[] = []) =>
    judge({ ...mine, allow, protected: protectedPaths, deny }, { tool_name: "Bash", tool_input: { command: value }, cwd: worktree }, metadata);
  assert.equal(call(command), undefined);
  for (const pair of [["file", "absent"], ["absent", "file"], ["unavailable", "file"], ["file", "unavailable"], ["absent", "absent"]] as const) {
    entries = { [id]: pair[0], [other]: pair[1] };
    assert.equal(call(command) === undefined, (pair[0] === "file" && pair[1] === "absent") || (pair[0] === "absent" && pair[1] === "file"));
  }
  entries = { [id]: "file", [other]: "file" };
  assert.ok(call(command, [join(worktree, "app/[id]/page.ts")]));
  assert.ok(call(command, mine.protected, [allow[0]]));
  assert.ok(call(command.replace("'app/[id]/page.ts'", "app/[id]/page.ts")));
  assert.ok(call(command.replace("app/[id]/page.ts", "../[id]/page.ts")));
  assert.ok(call(command.replace("--literal-pathspecs", "--glob-pathspecs")));
  const envCommand = fileDiffCommand(id, other, "app/.env")!;
  assert.ok(judge({ ...mine, allow: [`Bash(${envCommand})`] },
    { tool_name: "Bash", tool_input: { command: envCommand }, cwd: worktree }, () => { throw new Error("unexpected lookup"); }));
  for (const commit of [id, other]) {
    const directory = "gone";
    const directoryCommand = fileDiffCommand(id, other, directory)!;
    assert.equal(existsSync(join(worktree, directory)), false);
    const lookup = (_folder: string, revision: string, _path: string, expected: string) =>
      classifyTreeMetadata(Buffer.from(`${revision === commit ? "040000 tree" : "100644 blob"} ${id}\t${expected}\0`), expected);
    assert.ok(judge({ ...mine, allow: [`Bash(${directoryCommand})`] },
      { tool_name: "Bash", tool_input: { command: directoryCommand }, cwd: worktree }, lookup));
  }
});

test("Git containment and patch scope reject ambiguous paths", () => {
  const { root, worktree, mine } = linked();
  const sibling = join(root, "WT");
  const distinct = !existsSync(sibling);
  if (distinct) mkdirSync(sibling);
  mkdirSync(join(worktree, "~"));
  const diff = "git --no-pager --no-optional-locks -c core.fsmonitor=false diff --no-ext-diff --no-textconv --ignore-submodules=all";
  const branch = "--no-pager -c core.fsmonitor=false branch --list";
  for (const allow of [[], ["Bash(git *)"]]) {
    const call = (command: string, cwd = worktree, protectedPaths = mine.protected) =>
      judge({ ...mine, allow, protected: protectedPaths }, { tool_name: "Bash", tool_input: { command }, cwd });
    if (distinct) {
      assert.ok(call(`git ${branch}`, sibling));
      assert.ok(call(`git -C ../WT ${branch}`));
    }
    assert.ok(call(`git -C '~' ${branch}`));
    assert.ok(call(`${diff} -- '~/file' ${envExclusions}`));
    assert.ok(call(`${diff} -- 'src/*.ts' ${envExclusions}`, worktree, [join(worktree, "src/private.ts")]));
    assert.ok(call(`${diff} -- ${envExclusions}`, join(worktree, "src"), [join(worktree, "other/private.ts")]));
    assert.ok(call(`git --no-pager -c core.fsmonitor=false show --no-show-signature --no-ext-diff --no-textconv HEAD -- ${envExclusions}`, join(worktree, "src"), [join(worktree, "other/private.ts")]));
  }
});

test("Git checks its effective directory and path operands", () => {
  const { root, worktree, mine } = linked();
  symlinkSync(join(root, "outside"), join(worktree, "out"));
  const prefix = "git -C src --no-pager --no-optional-locks -c core.fsmonitor=false ls-files --";
  for (const allow of [[], ["Bash(git *)"]]) {
    const call = (command: string, cwd = worktree, extra: Partial<HookRules> = {}) =>
      judge({ ...mine, allow, ...extra }, { tool_name: "Bash", tool_input: { command }, cwd });
    assert.equal(call(`${prefix} a.ts ${envExclusions}`), undefined);
    for (const command of [`${prefix} ../../outside/secret.txt`, `${prefix} ../out/secret.txt`, `${prefix} ':../x'`, `${prefix} *.ts`,
      "git -C ../outside --no-pager -c core.fsmonitor=false branch --list",
      "git -C out --no-pager -c core.fsmonitor=false branch --list"]) assert.ok(call(command.includes("ls-files") ? `${command} ${envExclusions}` : command), command);
    assert.ok(call(`${prefix} a.ts ${envExclusions}`, join(root, "outside")));
    assert.ok(call(`${prefix} a.ts ${envExclusions}`, worktree, { protected: [join(worktree, "src/a.ts")] }));
    assert.ok(call(`${prefix} a.ts ${envExclusions}`, worktree, { deny: ["Bash(git ls-files *)"] }));
    assert.ok(call("git --no-pager show --no-textconv main:docs/rules-catalogue.md", join(worktree, "src"),
      { allow: ["Bash(git --no-pager show --no-textconv main:docs/rules-catalogue.md)"], protected: [join(worktree, "docs/rules-catalogue.md")] }));
  }
});

test("Git uses the parsed separator and refuses nested repository discovery", () => {
  const { worktree, mine } = linked();
  mkdirSync(join(worktree, "--"));
  mkdirSync(join(worktree, "src/.git"));
  const diff = "--no-pager --no-optional-locks -c core.fsmonitor=false diff --no-ext-diff --no-textconv --ignore-submodules=all --";
  const branch = "--no-pager -c core.fsmonitor=false branch --list";
  for (const allow of [[], ["Bash(git *)"]]) {
    const call = (command: string, cwd = worktree, protectedPaths = mine.protected) =>
      judge({ ...mine, allow, protected: protectedPaths }, { tool_name: "Bash", tool_input: { command }, cwd });
    assert.ok(call(`git -C -- ${diff} ${envExclusions}`, worktree, [join(worktree, "other/private.ts")]));
    assert.equal(call(`git -C -- ${diff} ${envExclusions}`), undefined);
    assert.ok(call(`git ${branch}`, join(worktree, "src/deep")));
    assert.ok(call(`git -C src/deep ${branch}`));
    assert.equal(call(`git ${branch}`), undefined);
  }
});

test("Git refuses nested bare repository discovery", () => {
  const { worktree, mine } = linked();
  mkdirSync(join(worktree, "bare/objects"), { recursive: true });
  mkdirSync(join(worktree, "bare/refs"));
  mkdirSync(join(worktree, "bare/deep"));
  writeFileSync(join(worktree, "bare/HEAD"), "ref: refs/heads/main\n");
  const branch = "--no-pager -c core.fsmonitor=false branch --list";
  for (const allow of [[], ["Bash(git *)"]]) {
    const call = (command: string, cwd = worktree) =>
      judge({ ...mine, allow }, { tool_name: "Bash", tool_input: { command }, cwd });
    assert.ok(call(`git ${branch}`, join(worktree, "bare/deep")));
    assert.ok(call(`git -C bare/deep ${branch}`));
    assert.equal(call(`git ${branch}`), undefined);
  }
});

test("Git status refuses a worktree holding a protected path", () => {
  const { worktree, mine } = linked();
  const command = `git --no-pager --no-optional-locks -c core.fsmonitor=false status --short --ignore-submodules=all -- ${envExclusions}`;
  for (const allow of [[], ["Bash(git *)"]]) {
    const call = (protectedPaths: string[], cwd = worktree) =>
      judge({ ...mine, allow, protected: protectedPaths }, { tool_name: "Bash", tool_input: { command }, cwd });
    assert.ok(call([join(worktree, "src/a.ts")])?.includes("holds a protected path"));
    assert.ok(call([join(worktree, "src/a.ts")], join(worktree, "src/deep"))?.includes("holds a protected path"));
    assert.equal(call(mine.protected), undefined);
  }
});

test("Git ls-files refuses a cwd below a protected directory", () => {
  const { worktree, mine } = linked();
  mkdirSync(join(worktree, "other"));
  const command = `git --no-pager -c core.fsmonitor=false ls-files -- ${envExclusions}`;
  for (const allow of [[], ["Bash(git *)"]]) {
    const call = (cwd: string) => judge({ ...mine, allow, protected: [join(worktree, "src")] },
      { tool_name: "Bash", tool_input: { command }, cwd });
    assert.ok(call(join(worktree, "src/deep")));
    assert.equal(call(join(worktree, "other")), undefined);
  }
});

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

test("refuses a recursive read from a folder above a protected path", () => {
  for (const cwd of ["/state", "/"]) {
    const reason = judge(rules, { tool_name: "Bash", tool_input: { command: "rg x" }, cwd });
    assert.ok(reason?.includes("holds a protected path"), `${cwd}: ${reason}`);
  }
});

/** A worktree and a synthetic Codex home beside it, with the judge of commands run in that worktree. */
function linked() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-hook-")));
  const [worktree, codex] = [join(root, "wt"), join(root, "home/.codex")];
  for (const folder of [join(worktree, "src/deep"), join(worktree, "app/[id]"), codex, join(root, "outside")]) {
    mkdirSync(folder, { recursive: true });
  }
  for (const file of ["wt/src/a.ts", "wt/src/deep/b.ts", "home/.codex/auth.json", "outside/secret.txt"]) {
    writeFileSync(join(root, file), "");
  }
  const mine: HookRules = { ...rules, worktree, protected: [join(codex, "auth.json")] };
  const run = (command: string) => judge(mine, { tool_name: "Bash", tool_input: { command }, cwd: worktree });
  return { root, worktree, codex, run, mine };
}

test("git move requires the exact write grant and safe paths", () => {
  const { root, worktree, mine } = linked();
  const grant = { ...mine, allow: ["Bash(git mv *)"] };
  const record = (path: string, mode = "100644") => `${mode} ${"a".repeat(40)} 0\t${path}\0`;
  let entries: Buffer | undefined = Buffer.from(record("src/a.ts") + record("src/deep/b.ts"));
  const call = (command: string, overrides: Partial<HookRules> = {}) =>
    judge({ ...grant, ...overrides }, { tool_name: "Bash", tool_input: { command }, cwd: worktree }, undefined, () => entries);
  assert.equal(canGitMove(grant), true);
  for (const command of ["git mv src/a.ts renamed.ts", "git mv -- src/a.ts renamed.ts", "git mv src/a.ts app"]) {
    assert.equal(call(command), undefined, command);
  }
  for (const overrides of [{ allow: [] }, { allow: ["Bash(git *)"] }, { access: "read" as const }, { deny: ["Bash(git mv *)"] }]) {
    assert.ok(call("git mv src/a.ts renamed.ts", overrides));
  }
  for (const command of ["git mv", "git mv src/a.ts", "git mv src/a.ts x y", "git mv -f src/a.ts x", "git mv -- src/a.ts -x", "git -C . mv src/a.ts x", "/usr/bin/git mv src/a.ts x", "GIT mv src/a.ts x", "git mv src/*.ts x", "git mv src/a.ts ../outside/x", "git mv missing x", "git mv src/a.ts missing/x", "git mv .git x", "git mv src/a.ts .codex/x", "git mv src/a.ts .env"]) {
    assert.ok(call(command), command);
  }
  symlinkSync(join(root, "outside"), join(worktree, "out"));
  symlinkSync(join(worktree, "src/a.ts"), join(worktree, "alias"));
  assert.ok(call("git mv out/secret.txt x"));
  assert.ok(call("git mv alias x"));
  assert.ok(call("git mv src/a.ts x", { protected: [join(worktree, "src/a.ts")] }));
  assert.equal(call("git mv src/a.ts x", { protected: [join(worktree, ".gitmodules")] }), undefined);
  assert.equal(call("git mv src new", { protected: [join(worktree, ".gitmodules")] }), undefined);
  entries = Buffer.from(record("src/a.ts") + record("src/.env"));
  assert.ok(call("git mv src new"));
  entries = Buffer.from(record("src/a.ts") + record("src/hidden.txt"));
  assert.ok(call("git mv src new", { protected: [join(worktree, "src/hidden.txt")] }));
  assert.ok(call("git mv src new", { protected: [join(worktree, "new/hidden.txt")] }));
  entries = Buffer.from(record("src/a.ts") + record("src/module", "160000"));
  assert.ok(call("git mv src new", { protected: [join(worktree, ".gitmodules")] }));
  entries = Buffer.from("malformed\0");
  assert.ok(call("git mv src/a.ts x"));
  entries = undefined;
  assert.ok(call("git mv src/a.ts x"));
  entries = Buffer.from(record("src/a.ts") + record("src/deep/b.ts"));
  assert.ok(call("git mv src/a.ts app", { protected: [join(worktree, "app/a.ts")] }));
  assert.ok(call("git mv src new", { protected: [join(worktree, "src/deep/b.ts")] }));
  assert.ok(call("git mv src new", { protected: [join(worktree, "new/deep/b.ts")] }));
  writeFileSync(join(worktree, "src/.env"), "");
  assert.ok(call("git mv src new"));
  for (const allow of [["Bash(git *)"], ["Bash(git mv *)"]]) {
    for (const command of ["git commit", "git push", "git merge x", "git -c alias.x=commit x", "git reset --hard"]) {
      assert.ok(call(command, { allow }), command);
    }
  }
});

test("git move scopes index metadata to the literal source", () => {
  const { worktree, mine } = linked();
  const entries = [
    { path: "src/a.ts", stage: 0 },
    { path: "conflict.txt", stage: 1 },
  ];
  let requested: string | undefined;
  const reason = judge({ ...mine, allow: ["Bash(git mv *)"] },
    { tool_name: "Bash", tool_input: { command: "git mv src/a.ts renamed.ts" }, cwd: worktree },
    undefined, (folder, source) => {
      assert.equal(folder, worktree);
      requested = source;
      return Buffer.from(entries.filter((entry) => entry.path === source || entry.path.startsWith(`${source}/`))
        .map((entry) => `100644 ${"a".repeat(40)} ${entry.stage}\t${entry.path}\0`).join(""));
    });
  assert.equal(requested, "src/a.ts");
  assert.equal(reason, undefined);
});

test("follows links to a protected file", () => {
  const { worktree, codex, run } = linked();
  symlinkSync(join(codex, "auth.json"), join(worktree, "login"));
  linkSync(join(codex, "auth.json"), join(worktree, "hard"));
  symlinkSync(codex, join(worktree, "codex"));
  for (const command of ["cat login", "cat < login", "cat hard", "cat codex/auth.json"]) {
    assert.ok(run(command)?.includes("protected"), `${command}: ${run(command)}`);
  }
  assert.ok(run("cat *")?.includes("pattern"));
  assert.ok(run("rg x codex")?.includes("holds a protected path"));
});

test("reads `..` after a link as the system does", () => {
  const { worktree, codex, run, mine } = linked();
  mkdirSync(join(codex, "sessions"));
  symlinkSync(join(codex, "sessions"), join(worktree, "codex"));
  const reads = [
    "cat codex/../auth.json",
    `cat ${worktree}/codex/../auth.json`,
    "cat < codex/../auth.json",
    "grep x --file=codex/../auth.json",
  ];
  for (const command of reads) assert.ok(run(command)?.includes("names a protected"), `${command}: ${run(command)}`);
  for (const command of ["rg x codex/..", "git diff codex/.. src"]) {
    assert.ok(run(command)?.includes("holds a protected path"), `${command}: ${run(command)}`);
  }
  const command = "*** Begin Patch\n*** Update File: codex/../auth.json\n+x\n*** End Patch";
  const reason = judge(mine, { tool_name: "apply_patch", tool_input: { command }, cwd: worktree });
  assert.ok(reason?.includes("names a protected"), reason);
  assert.equal(run("cat src/../src/a.ts"), undefined);
});

test("refuses a bracket expression in a word with quotes", () => {
  const { root, worktree, run } = linked();
  symlinkSync(join(root, "outside"), join(worktree, "b"));
  for (const command of ["cat [a']'b]/secret.txt", "cat [a\\]b]/secret.txt", 'wc -l < [a"]"b]/secret.txt']) {
    assert.ok(run(command)?.includes("pattern"), `${command}: ${run(command)}`);
  }
});

test("allows a pattern that stays inside the worktree", () => {
  const { worktree, run } = linked();
  symlinkSync(join(worktree, "src"), join(worktree, "also"));
  const commands = [
    "ls src/*.ts",
    "cat src/**/*.ts",
    "cat **",
    "cat */a.ts s?c/[a-z].ts",
    `cat ${worktree}/src/*`,
    "cat app/'[id]'/*",
    "cat none/*",
  ];
  for (const command of commands) assert.equal(run(command), undefined, command);
});

test("refuses a pattern that passes through a link out of the worktree", () => {
  const { root, worktree, run } = linked();
  symlinkSync(join(root, "outside"), join(worktree, "app/[id]/out"));
  const commands = [
    "cat app/*/out/*",
    "cat app/'[id]'/*/secret.txt",
    "cat app/'[id]'/out/*",
    "cat app/**",
    "cat */*/*/secret.txt",
    "wc -l < app/*/o?t/secret.txt",
  ];
  for (const command of commands) assert.ok(run(command)?.includes("pattern"), `${command}: ${run(command)}`);
});

test("refuses a pattern that reaches too many entries", () => {
  const { worktree, run } = linked();
  mkdirSync(join(worktree, "many"));
  for (let i = 0; i <= 20_000; i++) writeFileSync(join(worktree, "many", String(i)), "");
  assert.ok(run("ls many/*")?.includes("pattern"));
});

test("allows the runtime's tools only where the role has them", () => {
  const cases: [HookRules["actions"], string[]][] = [
    [{ check: false, rm: false }, []],
    [{ check: "any", rm: false }, ["churn_check"]],
    [{ check: [], rm: true }, ["churn_check", "churn_rm"]],
    [{ check: false, rm: true }, ["churn_rm"]],
  ];
  for (const [actions, names] of cases) {
    for (const tool of ["churn_check", "churn_rm", "other"]) {
      const reason = judge({ ...rules, actions }, { tool_name: `mcp__churn__${tool}`, tool_input: {} });
      assert.equal(reason === undefined, names.includes(tool), `${tool} of ${JSON.stringify(actions)}`);
    }
    for (const tool_name of ["mcp__docs__x", "churn_check", "mcp__docs__churn_check"]) {
      assert.ok(judge({ ...rules, actions }, { tool_name, tool_input: {} }), tool_name);
    }
  }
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
  const names = ["Read", "Grep", "Glob"];
  assert.deepEqual(unknownRules([...names, "Bash(ls)"], []), []);
  const others = ["read", "GREP", "Read(x)", "Read()", "Glob(*)", "Edit", "WebFetch"];
  assert.deepEqual(unknownRules(others, []), others);
  assert.deepEqual(unknownRules([], names), names);
});

test("the names of Claude Code's reading tools change no hook decision", () => {
  const named = { ...rules, allow: ["Read", "Grep", "Glob", ...rules.allow] };
  for (const command of [...allowed, ...refused.map(([command]) => command)]) {
    const call = { tool_name: "Bash", tool_input: { command }, cwd: "/work/tree" };
    assert.deepEqual(judge(named, call), bash(command), command);
  }
  for (const tool_name of ["Read", "Grep", "Glob"]) {
    assert.ok(judge(named, { tool_name, tool_input: { file_path: "a.txt" }, cwd: "/work/tree" }), tool_name);
  }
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
