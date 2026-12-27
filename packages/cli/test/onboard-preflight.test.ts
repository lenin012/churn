// The real git in throwaway repositories. The other tools are stubs, and `./env.ts` is left out: it runs the real hc.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { onboardPreflight } from "../src/onboard-preflight.ts";

const inherited = { ...process.env };
const git = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "sfo-")));
const bin = join(root, "bin");

for (const name of Object.keys(process.env)) if (/^(HC_|SF_|XDG_|GIT_|CLAUDE|ANTHROPIC_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  HOME: join(root, "home"),
  CHURN_STATE_DIR: join(root, "state"),
  CHURN_CONFIG_DIR: join(root, "config"),
  HC_SESSION: "sfo-test",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  PATH: bin,
});

after(() => {
  for (const name of Object.keys(process.env)) if (!(name in inherited)) delete process.env[name];
  Object.assign(process.env, inherited);
  rmSync(root, { recursive: true, force: true });
});

function stub(tool: string, body = `echo "$@" >> '${join(root, `${tool}.log`)}'\necho 1.0.0`) {
  writeFileSync(join(bin, tool), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

mkdirSync(bin);
mkdirSync(process.env.HOME!);
stub("git", `exec '${git}' "$@"`);
for (const tool of ["claude", "pi", "hc", "wt"]) stub(tool);

const DEFAULT_CONFIG = "accounts: { personal: {} }\n";
write(process.env.CHURN_CONFIG_DIR!, "config.yaml", DEFAULT_CONFIG);

const trustFile = join(process.env.HOME!, ".claude.json");
const trusted: Record<string, { hasTrustDialogAccepted: boolean }> = {};

function trust(dir: string, file = trustFile) {
  trusted[dir] = { hasTrustDialogAccepted: true };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ projects: trusted }));
}

function run(dir: string, ...args: string[]) {
  return execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
}

function init(name: string, ...args: string[]) {
  const dir = join(root, name);
  execFileSync("git", ["init", "-q", "-b", "main", ...args, dir]);
  trust(dir);
  return dir;
}

function write(dir: string, file: string, text: string) {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

function makeRepo(name: string) {
  const dir = init(name);
  for (const file of ["staged.txt", "modified.txt", "both.txt"]) write(dir, file, "first\n");
  run(dir, "add", ".");
  run(dir, "commit", "-q", "-m", "first");
  return dir;
}

async function refused(options: Parameters<typeof onboardPreflight>[0]) {
  const result = await onboardPreflight(options);
  assert.ok(!result.ok);
  return result;
}

const clean = makeRepo("clean");

test("a clean checkout passes, and each tool is asked for its version", async () => {
  assert.deepEqual(await onboardPreflight({ repo: clean }), {
    ok: true,
    inputs: {
      repo: clean,
      folder: "clean",
      repository: { owner: "local", name: "clean" },
      target: "main",
      id: "clean",
      account: "personal",
      advisories: [],
      staged: [],
      dirty: [],
    },
  });
  for (const tool of ["claude", "pi", "hc", "wt"]) assert.match(readFileSync(join(root, `${tool}.log`), "utf8"), /^--version$/m);
});

test("a subfolder and a linked worktree lead to the main checkout", async () => {
  const main = makeRepo("main");
  mkdirSync(join(main, "sub"));
  const linked = join(root, "linked");
  run(main, "worktree", "add", "-q", "-b", "other", linked);
  for (const repo of [join(main, "sub"), linked]) {
    const result = await onboardPreflight({ repo });
    assert.ok(result.ok);
    assert.equal(result.inputs.repo, main);
    assert.equal(result.inputs.folder, "main");
  }
});

test("staged and dirty paths are reported, sorted, and the index is left alone", async () => {
  const dir = makeRepo("changed");
  write(dir, "staged.txt", "second\n");
  write(dir, "both.txt", "second\n");
  run(dir, "add", "staged.txt", "both.txt");
  write(dir, "both.txt", "third\n");
  write(dir, "modified.txt", "second\n");
  write(dir, "new/nested.txt", "new\n");
  write(dir, "with space.txt", "new\n");
  const index = readFileSync(join(dir, ".git/index"));

  const result = await onboardPreflight({ repo: dir });
  assert.ok(result.ok);
  assert.deepEqual(result.inputs.staged, ["both.txt", "staged.txt"]);
  assert.deepEqual(result.inputs.dirty, ["both.txt", "modified.txt", "new/nested.txt", "with space.txt"]);
  assert.deepEqual(readFileSync(join(dir, ".git/index")), index);
});

test("a folder that is no repository is refused, and the retry keeps the options", async () => {
  const dir = join(root, "it's plain");
  mkdirSync(dir);
  const { problem, next } = await refused({ repo: dir, id: "demo", account: "personal" });
  assert.match(problem, /not a git repository/);
  assert.ok(next.includes(`churn onboard '${root}/it'\\''s plain' --id 'demo' --account 'personal'`), next);
});

test("a bare repository is refused", async () => {
  const { problem, next } = await refused({ repo: init("bare.git", "--bare") });
  assert.match(problem, /bare repository/);
  assert.ok(next.includes(`churn onboard '${root}/bare-checkout'`), next);
});

test("a repository with no commit is refused", async () => {
  const dir = init("unborn");
  const { problem, next } = await refused({ repo: dir });
  assert.match(problem, /no commit/);
  assert.ok(next.includes(`git -C '${dir}' commit --allow-empty -m 'chore: first commit'`), next);
});

/** A repository on `main`, which is its default branch, with these remotes. */
function withRemotes(name: string, remotes: Record<string, string>) {
  const dir = makeRepo(name);
  run(dir, "config", "worktrunk.default-branch", "main");
  for (const [remote, url] of Object.entries(remotes)) run(dir, "remote", "add", remote, url);
  return dir;
}

async function passed(options: Parameters<typeof onboardPreflight>[0]) {
  const result = await onboardPreflight(options);
  assert.ok(result.ok, JSON.stringify(result));
  return result.inputs;
}

test("the identity comes from origin, else the only usable remote, else the folder", async () => {
  const cases: [name: string, remotes: Record<string, string>, owner: string, repository: string][] = [
    ["https", { origin: "https://user:s3cret@example.com/acme/tool.git" }, "acme", "tool"],
    ["http", { origin: "http://example.com/acme/tool/" }, "acme", "tool"],
    ["scp", { origin: "git@example.com:acme/tool.git" }, "acme", "tool"],
    ["scpbare", { origin: "example.com:acme/tool" }, "acme", "tool"],
    ["ssh", { origin: "ssh://git@example.com:22/acme/tool.git" }, "acme", "tool"],
    ["gitproto", { origin: "git://example.com/acme/tool.git" }, "acme", "tool"],
    ["nested", { origin: "https://example.com/acme/team/tool.git" }, "acme/team", "tool"],
    ["prefers", { a: "git@example.com:other/one.git", origin: "git@example.com:acme/tool.git" }, "acme", "tool"],
    ["sole", { upstream: "git@example.com:acme/tool.git", disk: "../elsewhere/repo" }, "acme", "tool"],
    ["several", { a: "git@example.com:a/one.git", b: "git@example.com:b/two.git" }, "local", "several"],
    ["path", { origin: "/srv/git/acme/tool.git" }, "local", "path"],
    ["file", { origin: "file:///srv/git/acme/tool.git" }, "local", "file"],
    ["noowner", { origin: "https://example.com/tool.git" }, "local", "noowner"],
  ];
  for (const [name, remotes, owner, repository] of cases) {
    const inputs = await passed({ repo: withRemotes(name, remotes) });
    assert.deepEqual(inputs.repository, { owner, name: repository }, name);
    assert.ok(!JSON.stringify(inputs).includes("s3cret"), name);
  }
});

test("the default branch is worktrunk's, else the remote's HEAD", async () => {
  const dir = withRemotes("remotehead", { origin: "git@example.com:acme/remotehead.git" });
  run(dir, "branch", "trunk");
  run(dir, "update-ref", "refs/remotes/origin/trunk", "HEAD");
  run(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  assert.equal((await passed({ repo: dir })).target, "main");

  run(dir, "config", "--unset", "worktrunk.default-branch");
  run(dir, "switch", "-q", "trunk");
  assert.equal((await passed({ repo: dir })).target, "trunk");
});

test("the HEAD of the identity remote serves when there is no origin", async () => {
  const dir = withRemotes("upstreamhead", { upstream: "git@example.com:acme/tool.git" });
  run(dir, "config", "--unset", "worktrunk.default-branch");
  run(dir, "update-ref", "refs/remotes/upstream/main", "HEAD");
  run(dir, "symbolic-ref", "refs/remotes/upstream/HEAD", "refs/remotes/upstream/main");
  assert.equal((await passed({ repo: dir })).target, "main");
});

test("with no remote, the default branch is the only one, else the first known name", async () => {
  const dir = init("branches", "-b", "solo");
  run(dir, "commit", "-q", "--allow-empty", "-m", "first");
  assert.equal((await passed({ repo: dir })).target, "solo");

  run(dir, "branch", "master");
  run(dir, "switch", "-q", "master");
  assert.equal((await passed({ repo: dir })).target, "master");

  run(dir, "branch", "main");
  run(dir, "switch", "-q", "main");
  assert.equal((await passed({ repo: dir })).target, "main");

  run(dir, "config", "init.defaultBranch", "solo");
  run(dir, "switch", "-q", "solo");
  assert.equal((await passed({ repo: dir })).target, "solo");
});

test("an unknown default branch is refused with both remedies, and no URL", async () => {
  const dir = withRemotes("nohead", { origin: "https://user:s3cret@example.com/acme/tool.git" });
  run(dir, "config", "--unset", "worktrunk.default-branch");
  const result = await refused({ repo: dir });
  assert.match(result.problem, /default branch/);
  assert.equal(
    result.next,
    [
      `Run \`git -C '${dir}' remote set-head origin --auto\`, or`,
      `Run \`git -C '${dir}' config worktrunk.default-branch main\``,
      `Then run \`churn onboard '${dir}'\``,
    ].join("\n"),
  );
  assert.ok(!JSON.stringify(result).includes("s3cret"));
});

test("with no remote and no known name, there is no set-head remedy", async () => {
  const dir = init("unnamed", "-b", "one");
  run(dir, "commit", "-q", "--allow-empty", "-m", "first");
  run(dir, "branch", "two");
  run(dir, "switch", "-q", "--detach");
  const { next } = await refused({ repo: dir });
  assert.doesNotMatch(next, /set-head/);
  assert.ok(next.includes(`git -C '${dir}' config worktrunk.default-branch <branch>`), next);
});

test("another branch and a detached HEAD are refused with the switch and the retry", async () => {
  const dir = makeRepo("it's off");
  const quoted = `'${root}/it'\\''s off'`;
  const next = `Run \`git -C ${quoted} switch 'main' && churn onboard ${quoted} --id 'off' --account 'personal'\``;
  for (const args of [["-c", "other"], ["--detach"]]) {
    run(dir, "switch", "-q", ...args);
    assert.equal((await refused({ repo: dir, id: "off", account: "personal" })).next, next);
  }
});

test("a side is returned, and the retry commands keep it", async () => {
  const dir = join(root, "sideplain");
  mkdirSync(dir);
  const { next } = await refused({ repo: dir, side: "work" });
  assert.ok(next.includes(`churn onboard '${dir}' --side 'work'`), next);

  const outside = await refused({ repo: clean, side: "work" });
  assert.match(outside.problem, /outside every tree of this work installation/);
  assert.ok(outside.next.includes(`  - path: ${JSON.stringify(root)}\n    accounts: [personal]`), outside.next);
  assert.ok(outside.next.includes(`churn onboard '${clean}' --side 'work'`), outside.next);

  const trees = `trees: [{ path: '${root}', accounts: [personal] }]\n`;
  write(process.env.CHURN_CONFIG_DIR!, "config.yaml", `${DEFAULT_CONFIG}${trees}`);
  try {
    const result = await onboardPreflight({ repo: clean, side: "work" });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.inputs.side, "work");
    write(process.env.CHURN_CONFIG_DIR!, "config.yaml", `side: personal\n${DEFAULT_CONFIG}${trees}`);
    const conflict = await refused({ repo: clean, side: "work" });
    assert.match(conflict.problem, /declares the side personal, not work/);
    assert.equal(conflict.next, `Run \`churn onboard '${clean}'\``);
  } finally {
    write(process.env.CHURN_CONFIG_DIR!, "config.yaml", DEFAULT_CONFIG);
  }
});

/** A checkout whose factory.yaml declares `id`. */
function factory(name: string, id: string) {
  const dir = makeRepo(name);
  write(dir, ".factory/factory.yaml", `x-churn:\n  id: ${id}\n`);
  return dir;
}

async function withConfig(text: string, body: () => Promise<void>) {
  write(process.env.CHURN_CONFIG_DIR!, "config.yaml", text);
  try {
    await body();
  } finally {
    write(process.env.CHURN_CONFIG_DIR!, "config.yaml", DEFAULT_CONFIG);
  }
}

test("the id is made from the repository name, or given", async () => {
  const dir = withRemotes("derived", { origin: "git@example.com:acme/42-My_Great.Tool.git" });
  assert.equal((await passed({ repo: dir })).id, "mygreatt");
  assert.equal((await passed({ repo: dir, id: "other1" })).id, "other1");

  for (const id of ["Bad", "1abc", "toolongid", ""]) {
    const { problem, next } = await refused({ repo: dir, id });
    assert.match(problem, /lower-case letter/);
    assert.equal(next, `Run \`churn onboard '${dir}' --id <id>\``);
  }
  const digits = withRemotes("digits", { origin: "git@example.com:acme/123.git" });
  assert.match((await refused({ repo: digits })).next, /--id <id>/);
});

test("the id in the checkout's factory.yaml is kept", async () => {
  assert.equal((await passed({ repo: factory("declared", "kept") })).id, "kept");
});

test("an id of another registered checkout is refused", async () => {
  const other = factory("registered", "taken");
  await withConfig(`factories: [{ path: '${other}' }]\n`, async () => {
    const { problem, next } = await refused({ repo: clean, id: "taken" });
    assert.ok(problem.includes(other), problem);
    assert.equal(next, `Run \`churn onboard '${clean}' --id <another id>\``);
  });
});

test("a checkout registered under a symlink resumes with its own id", async () => {
  const dir = factory("resumed", "mine");
  const alias = join(root, "alias");
  symlinkSync(dir, alias);
  for (const path of [dir, alias]) {
    const text = `${DEFAULT_CONFIG}factories: [{ path: '${path}' }]\n`;
    await withConfig(text, async () => {
      assert.equal((await passed({ repo: alias })).id, "mine");
      assert.equal(readFileSync(join(process.env.CHURN_CONFIG_DIR!, "config.yaml"), "utf8"), text);
    });
  }
});

test("an invalid config.yaml is refused with its path", async () => {
  const path = join(process.env.CHURN_CONFIG_DIR!, "config.yaml");
  for (const text of ["factories: [\n", "nonsense: 1\n"]) {
    await withConfig(text, async () => {
      const { problem, next } = await refused({ repo: clean });
      assert.ok(problem.startsWith(`${path}: `), problem);
      assert.ok(next.includes(`Fix '${path}'`), next);
    });
  }
});

const runs = (dir: string, ...accounts: string[]) => accounts.map((account) => `Run \`churn onboard '${dir}' --account '${account}'\``).join("\n");

test("the sole eligible account is chosen, and several are listed with their retries", async () => {
  await withConfig("accounts: { work: {} }\n", async () => {
    assert.equal((await passed({ repo: clean })).account, "work");
  });
  await withConfig("accounts: { work: {}, personal: {} }\n", async () => {
    const { problem, next } = await refused({ repo: clean });
    assert.match(problem, /More than one account.*personal, work/);
    assert.equal(next, runs(clean, "personal", "work"));
    assert.equal((await passed({ repo: clean, account: "work" })).account, "work");
  });
});

test("with no eligible account, the refusal says how to add or allow one", async () => {
  const path = join(process.env.CHURN_CONFIG_DIR!, "config.yaml");
  for (const text of ["", `accounts: { personal: {} }\ntrees: [{ path: '${root}', accounts: [other] }]\n`]) {
    await withConfig(text, async () => {
      const { problem, next } = await refused({ repo: clean });
      assert.ok(problem.includes(path), problem);
      for (const part of [path, "`accounts:`", "personal: {}", "`trees:`", `churn onboard '${clean}'`])
        assert.ok(next.includes(part), next);
    });
  }
});

test("a given account must be known and allowed by the trees", async () => {
  await withConfig(`accounts: { a: {}, b: {} }\ntrees: [{ path: '${root}', accounts: [a] }]\n`, async () => {
    assert.equal((await passed({ repo: clean })).account, "a");
    assert.equal((await passed({ repo: clean, account: "a" })).account, "a");
    for (const [account, expected] of [["nobody", /is not in the user config/], ["b", /may not run in/]] as const) {
      const { problem, next } = await refused({ repo: clean, account });
      assert.match(problem, expected);
      assert.equal(next, runs(clean, "a"));
    }
  });
});

test("an untrusted checkout and a missing or unreadable trust file are refused", async () => {
  const dir = makeRepo("it's new");
  const quoted = `'${root}/it'\\''s new'`;
  const next = `Run \`cd ${quoted} && claude\`, accept the trust dialog, exit, then run \`churn onboard ${quoted} --id 'new' --account 'personal'\``;
  const saved = readFileSync(trustFile, "utf8");
  try {
    for (const text of ['{"projects":{}}', "not json", undefined]) {
      if (text === undefined) rmSync(trustFile);
      else writeFileSync(trustFile, text);
      const result = await refused({ repo: dir, id: "new", account: "personal" });
      assert.match(result.problem, /not trusted/);
      assert.equal(result.next, next);
    }
  } finally {
    writeFileSync(trustFile, saved);
  }
  assert.equal((await passed({ repo: dir, id: "new" })).account, "personal");
});

test("an account's config folder holds its own trust, and no credential is shown", async () => {
  const dir = makeRepo("elsewhere");
  const folder = join(root, "claude work");
  const config = `accounts: { work: { env: { CLAUDE_CONFIG_DIR: '${folder}', ANTHROPIC_API_KEY: s3cret } } }\n`;
  await withConfig(config, async () => {
    const result = await refused({ repo: dir });
    assert.ok(result.next.startsWith(`Run \`cd '${dir}' && CLAUDE_CONFIG_DIR='${folder}' claude\`,`), result.next);
    assert.ok(!JSON.stringify(result).includes("s3cret"));
    trust(dir, join(folder, ".claude.json"));
    assert.equal((await passed({ repo: dir })).account, "work");
  });
});

test("an inherited config folder that the account does not set is dropped from the command", async () => {
  const dir = makeRepo("inherited");
  delete trusted[dir];
  trust(clean);
  process.env.CLAUDE_CONFIG_DIR = join(root, "shell-claude");
  try {
    const { next } = await refused({ repo: dir });
    assert.ok(next.startsWith(`Run \`cd '${dir}' && env -u CLAUDE_CONFIG_DIR claude\`,`), next);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

function hook(dir: string, name: string, mode = 0o755) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n: > '${join(root, "hook-ran")}'\n`, { mode });
}

test("signing and executable hooks are advised, not refused", async () => {
  const dir = makeRepo("advised");
  run(dir, "config", "commit.gpgsign", "yes");
  const hooks = join(dir, ".git/hooks");
  hook(hooks, "pre-commit");
  hook(hooks, "commit-msg");
  hook(hooks, "pre-push.sample");
  hook(hooks, "post-commit", 0o644);
  const signing = "commit.gpgsign is true: signing can prompt or stall within the commit's 2-minute limit";
  const stall = (folder: string, names: string) => `Slow or interactive hooks may stall commits; ${folder} holds: ${names}`;
  assert.deepEqual((await passed({ repo: dir })).advisories, [signing, stall(hooks, "commit-msg, pre-commit")]);

  run(dir, "config", "commit.gpgsign", "false");
  run(dir, "config", "core.hooksPath", "my-hooks");
  hook(join(dir, "my-hooks"), "prepare-commit-msg");
  assert.deepEqual((await passed({ repo: dir })).advisories, [stall(join(dir, "my-hooks"), "prepare-commit-msg")]);
  assert.ok(!existsSync(join(root, "hook-ran")));
});

/** Every entry under `dir`, `.git` included, with its contents. */
function snapshot(dir: string): [path: string, contents: string][] {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return [[path, "folder"] as [string, string], ...snapshot(path)];
      return [[path, entry.isSymbolicLink() ? readlinkSync(path) : readFileSync(path).toString("base64")] as [string, string]];
    });
}

test("success and refusal write nothing, read no secret and ask no model", async () => {
  const dir = makeRepo("untouched");
  run(dir, "config", "commit.gpgsign", "true");
  hook(join(dir, ".git/hooks"), "pre-commit");
  // An index refresh would follow from the new mtime.
  utimesSync(join(dir, "modified.txt"), new Date(0), new Date(0));
  const marker = join(root, "secret-ran");
  const config = [
    "accounts: { personal: { secretEnv: { TOKEN: token } } }",
    `secrets: { token: { command: [/usr/bin/touch, '${marker}'] } }`,
    "",
  ].join("\n");
  const logs = ["claude", "pi", "hc", "wt"].map((tool) => join(root, `${tool}.log`));
  for (const log of logs) rmSync(log, { force: true });

  await withConfig(config, async () => {
    const all = () => [dir, process.env.HOME!, process.env.CHURN_CONFIG_DIR!].map(snapshot);
    const before = all();
    const expected = {
      ok: true,
      inputs: {
        repo: dir,
        folder: "untouched",
        repository: { owner: "local", name: "untouched" },
        target: "main",
        id: "untouche",
        account: "personal",
        advisories: [
          "commit.gpgsign is true: signing can prompt or stall within the commit's 2-minute limit",
          `Slow or interactive hooks may stall commits; ${join(dir, ".git/hooks")} holds: pre-commit`,
        ],
        staged: [],
        dirty: [],
      },
    };
    assert.deepEqual(await onboardPreflight({ repo: dir }), expected);
    assert.deepEqual(await onboardPreflight({ repo: dir }), expected);
    await refused({ repo: dir, account: "nobody" });
    assert.deepEqual(all(), before);
  });
  assert.ok(!existsSync(process.env.CHURN_STATE_DIR!));
  assert.ok(!existsSync(marker));
  for (const log of logs) assert.match(readFileSync(log, "utf8"), /^(--version\n)+$/);
});

test("every missing tool is reported at once, in order", async () => {
  for (const tool of ["claude", "wt"]) renameSync(join(bin, tool), join(root, tool));
  try {
    const { problem, next } = await refused({ repo: clean });
    assert.equal(problem, "claude is not on your PATH\nwt is not on your PATH");
    assert.equal(
      next,
      `Run \`npm install -g @anthropic-ai/claude-code\`\nRun \`brew install worktrunk\`\nThen run \`churn onboard '${clean}'\``,
    );
  } finally {
    for (const tool of ["claude", "wt"]) renameSync(join(root, tool), join(bin, tool));
  }
});

test("a tool that fails is reported with what it said", async () => {
  stub("pi", "echo broken >&2\nexit 3");
  try {
    const { problem, next } = await refused({ repo: clean });
    assert.equal(problem, "`pi --version` exited with code 3: broken");
    assert.match(next, /Run `pi --version`/);
  } finally {
    stub("pi");
  }
});

test("a tool that hangs is stopped at the limit", async () => {
  stub("hc", "exec /bin/sleep 30");
  try {
    const { problem, next } = await refused({ repo: clean, limitMs: 1000 });
    assert.equal(problem, "`hc --version` did not finish in 1 s");
    assert.match(next, /Run `hc --version`/);
  } finally {
    stub("hc");
  }
});
