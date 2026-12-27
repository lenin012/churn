# A project home outside the code repository

Scope: evidence for deciding whether a factory's files, releases and backups can live in a project home outside the
code repository. This report recommends and adopts nothing. No model was called and no API credit was spent. No `sf`
command ran other than `sf check`, and no `wt` or `hc` command was run.

## How to rerun

To be filled in when `restore-drill.ts` exists. Until then, the probe of Answer 1 is at the end of that answer.

## Answer 1: what the factory keeps in a code repository

Read at commit `a09055c`. Short paths: `sf/` is `packages/sf/src/`, `def/` is `packages/definition/src/`, `wt/` is
`packages/wt/src/`, `agents/` is `packages/agents/src/`.

**Context** says what is read or written: **disk** is the working copy of the main checkout, uncommitted edits
included; **commit** is a Git object; **tree** is the order's worktree; **common** is the shared `.git` directory;
**outside** is not in the repository. "If absent" comes from reading the code, except where a probe letter (A to H)
shows it.

### The two questions about where definitions come from

- **`loadFactory` reads the main checkout's working directory.** `sf/start.ts:124-126` calls
  `loadDefinition(directorySource(repo))`, and `repo` is the first entry of `git worktree list`
  (`sf/start.ts:69-70`, `:408`). `directorySource` reads files with `readFile` (`def/sources.ts:44-58`). Probe B: an
  uncommitted edit of `factory.yaml` and `AGENTS.md` changed the loaded hash, check timeout and guidance. `loadFactory`
  itself was not called, because its source also runs `wt` (`def/sources.ts:19-26`); the probe leaves that part out.
- **`checksAt` reads a commit.** `sf/checks.ts:100-101` uses `commitSource(repo, commit)`, which reads with
  `git ls-tree` and `cat-file` (`def/sources.ts:61-78`). Probe B: the same uncommitted edit changed nothing there. Its
  only caller is the merge, for the pinned target and the rebased head of an order that is not a feature's slice
  (`sf/merge.ts:254-258`). The merge runs the checks' commands from disk (`sf/merge.ts:82`, `:110`), unless the commit
  changes them (`:274-277`).
- `checksAt` loads the whole definition, not only the checks. A commit without `factory.yaml` fails it (probe H), so
  `sf/checks.ts:102-106` throws. By the same path, a guidance file or hook file that `.factory/` names must be in the
  commit (`def/guidance.ts:23-24`, `def/hooks.ts:24-27`).

### ADR 0024 pinning, `definition_hash` and `attempt.json`

ADR 0024 (accepted) says `sf apply` stores a definition and "a work item uses the definition that was applied when it
was created" (`docs/adr/0024-terminals-are-found-by-labels.md:24-28`). The code does not do this.

| What exists | Evidence |
|---|---|
| No `sf apply`, `sf plan` or `sf validate` | search $2 below: not found |
| `orders.definition_hash` is written at intake and never read | written: `sf/start.ts:437` to `sf/db.ts:546-549`, `sf/order.ts:41` to `sf/db.ts:1261-1264`, `sf/db.ts:1396`, `:1407`. Search $1: no reader |
| Every launch, wake and merge loads the definition again from disk | `sf/wake.ts:37`, `:103`, `:183`, `:281`; `sf/merge.ts:213`, `:240` |
| `attempt.json` holds the hash of the definition of this launch, and a copy of its checks, limits and argv | `sf/start.ts:340-362`; `sf/check.ts:16` uses the copy |
| The hash is read once: a changed definition stops a step from resuming the earlier session | `sf/session.ts:40-44` |
| A deny rule still names `<state>/definitions/**` | `agents/claude-code.ts:70` |

So an uncommitted edit of `.factory/` in the main checkout applies to orders already in progress, from their next launch.
A worker's edit in its own tree does not, because the tree is not what `loadFactory` reads.

### Inventory

| Item | Actor | Read/write | Context | If absent | Evidence |
|---|---|---|---|---|---|
| `.factory/factory.yaml` | intake, launch, wake, merge, curator, dashboard | read | disk; at merge also commit | no command that needs the factory runs; merge fails if only the commit lacks it (H) | `def/load.ts:24-37`; `sf/start.ts:125`; `sf/checks.ts:101` |
| `.factory/workers/*`, `runners/*`, `stages/*` | the loader, then each launch | read | disk; inlined into the launch | the definition does not load | `def/load.ts:24-52`; `.factory/factory.yaml:87`, `:95`, `:115`; `agents/claude-code.ts:117-126` |
| `.factory/skills/*` | launch | read | disk; copied to `<run>/plugin` | a role that names the skill cannot be built (not probed) | `agents/claude-code.ts:128-132` |
| `.factory/hooks/memory/hooks.json` | loader, launch; then Claude Code runs `ai-memory hook` | read | disk; inlined into `<run>/settings.json` | load error "does not exist" | `.factory/factory.yaml:16-18`; `def/hooks.ts:24-27`; `agents/claude-code.ts:112` |
| Guidance `AGENTS.md`; the curator also `docs/adr/README.md` | launch, curator, lead | read | disk; inlined into the instructions | load error. The probe's first run, without `docs/adr/README.md`, failed with `docs/adr/README.md does not exist` | `def/guidance.ts:15-26`; `.factory/factory.yaml:23-24`; `.factory/workers/curator/worker.md:10`; `sf/curator-pi.ts:47` |
| `docs/adr/**` | planner, curator (by instruction) | read | tree; curator reads disk | the worker plans without the decisions | `.factory/workers/planner/worker.md:13`; `.factory/workers/curator/worker.md:23`; `sf/curator-pi.ts:65` |
| `.config/wt.toml` | loader warns on `pre-merge`; `wt` runs its creation hooks | read | disk (loader); tree (hooks) | nothing: not present today | `def/guidance.ts:46-47`; `wt/index.ts:114-124`; see below |
| `.ai-memory.toml` | `writeMemory` after a merge | read | disk | no page is written for a merged order | `sf/memory.ts:28-43`; `sf/merge.ts:371` |
| `.ai-memory.toml` | `ai-memory` hooks and bridge in a worker | read | tree | worker capture is off, going by the file's own comment (`.ai-memory.toml:1-2`); `ai-memory` behavior not verified. A new tree lacks an uncommitted one (C) | `.factory/hooks/memory/hooks.json`; `.ai-memory.toml:1-2` |
| `protectedPaths` | foreman's merge | read | patterns from disk, matched to committed changes | protected changes land without the owner | `sf/merge.ts:192-200`, `:244-251`; `.factory/factory.yaml:35-43`. A file only on disk never matches (F, G) |
| Declared checks | launch, `sf check`, attempt end, merge | read | disk; merge compares two commits | a merge of an order with no checks goes to the owner | `sf/start.ts:254-264`; `sf/checks.ts:88-89`; `sf/merge.ts:84-104`, `:253-262` |
| `package.json`, `package-lock.json`, `node_modules` | check commands | read; `npm ci` writes | tree | checks fail. A new tree has no `node_modules` | `.factory/factory.yaml:45-76`; `sf/checks.ts:241-246`; `AGENTS.md` Commands |
| Order branch `sf/<slug>` | launch creates; merge rebases, fast-forwards, deletes | write | common | the order cannot merge | `sf/start.ts:269-279`; `sf/db.ts:549`; `wt/index.ts:229-269` |
| Feature branch `sf-feature/<title>-<8>` | curator hand-in names it; launch creates; slices land on it | write | common | refused if it is missing after work landed on it | `sf/curate.ts:229`; `sf/start.ts:197-232` |
| Conflict commit `sf: unresolved`, then the amended commit | launch, attempt end | write | common; its body is JSON state | the worker is not told of the conflict | `wt/index.ts:7`, `:155-209`; `sf/start.ts:283-299` |
| Commit trailer `Work order <slug>, attempt <id>.` | attempt end writes; `sf timing` and dashboard read | write/read | commit | landed lines are not matched to attempts | `sf/attempt.ts:261-269`; `sf/timing.ts:42-48` |
| Sibling worktree `<repo>.sf-<slug>` | `wt`, for each order | write | outside; registered in common | no worker can run | `wt/index.ts:119-135`; `docs/ONBOARDING.md:166`. The path comes from `wt`'s own setting, which was not read |
| Git objects from tree hashing | `sf check`, proofs | write | common; index in the run directory | no proof | `sf/checks.ts:19-32` |
| Uncommitted and untracked files | launch, review, merge, attempt end | read | tree | n/a. A dirty tree refuses a review and a merge; untracked, non-ignored files are committed | `sf/start.ts:283-286`; `sf/merge.ts:222`; `wt/index.ts:214-217` |
| Ignored files (`.env`, `node_modules`) | proofs, curator, `sf onboard` | excluded | disk, tree | not in a new tree (C), a tree hash or a commit. The curator may not read them; onboarding refuses an ignored starter file | `sf/checks.ts:27`; `sf/reader.ts:57-61`, `:105-108`; `sf/onboard.ts:106-120` |
| `.gitignore` | Git | read | tree | `.env` and `node_modules` could be committed. No `sf` code writes it (search $4) | `.gitignore` |
| `.gitattributes` `docs/adr/README.md merge=union` | Git, at the factory's rebases | read | tree | two new ADR rows conflict | `.gitattributes`; commit `78ce700` |
| `.git/config` `worktrunk.default-branch` | loader through `wt`; onboarding preflight through Git | read; `wt` may write what it finds | common | a merge target that differs from the default branch is refused | `def/sources.ts:18-26`; `def/load.ts:55-60`; `sf/onboard-preflight.ts` `defaultBranch` and its comment |
| Git hooks | Git, at the factory's commits | run | common, or `core.hooksPath` | nothing. This repository has no non-sample hook (`ls <common>/hooks \| grep -vc sample` printed 0). A hook under the tree can be edited by a worker | `sf/onboard-preflight.ts` `commitAdvisories`; `docs/ONBOARDING.md:183` |
| Commit signing | Git, at the factory's and onboarding's commits | read | Git config | nothing. A prompt can stall until the 2-minute limit. The owner's setting is not reported here | `wt/index.ts:5`, `:211-219`; `sf/onboard-preflight.ts` `commitAdvisories`; `docs/ONBOARDING.md:182` |
| Claude Code trust, keyed by the main checkout's real path | launch, onboarding | read | outside: `.claude.json` | no worker starts; a moved repository needs trust again | `agents/claude-code.ts:191-199`; `sf/start.ts:151-154`; `sf/onboard-preflight.ts` `checkTrust` |
| Claude transcripts, keyed by the tree's path | launch, attempt end | read | outside | no resume, no report | `agents/claude-code.ts:149-159`; `sf/session.ts:48-55` |
| Records keyed by repository path: registration, `repo` column, locks, dashboard key | every `sf` command | read/write | outside | a moved repository loses its records' link | `def/user-config.ts:36-59`; `sf/state.ts:69-74`, `:93-96`; `sf/test-line.ts:13-15`; `sf/dashboard-data.ts:37-38` |
| `docs/**`, `spikes/**`, `docs/roadmap/roadmap.json` | dashboard | read | disk | no roadmap or file pages | `sf/dashboard-data.ts:61-73`; `sf/dashboard-server.ts:59`, `:69` |
| `spikes/<name>/REPORT.md` and scripts | spiker, then merge | write | tree, then commit | the spike has no result | `.factory/workers/spiker/worker.md:38-44`; ADR 0036 |

### Documented workflows

| Workflow | Touches in the repository | Evidence |
|---|---|---|
| Set up and run this repository's factory | `npm ci`; registers the checkout path outside | `README.md` "Set up (once)" |
| Onboard another repository | see the next table; optional tag `before-factory` | `docs/ONBOARDING.md:43-55` |
| Read and merge a protected change | `git diff target...branch` (read), `sf merge` | `docs/ONBOARDING.md:62-75`; `skills/sf-driver/SKILL.md` "Merge" |
| Driver session | must run from the main checkout; installs its skill outside | `skills/sf-driver/wait.mjs:21`; `README.md` "Drive a factory" |
| Take the factory out | removes worktrees and `sf/*`, `sf-feature/*` branches; may reset the default branch | `docs/ONBOARDING.md:185-191`. It does not say to remove `.factory/` |

### What `sf onboard` adds, in order

It first requires a clean checkout on the default branch and a trusted path (`sf/onboard-preflight.ts`
`onboardPreflight`), and no `.factory/` other than the starter (`sf/onboard.ts:56-104`).

| Step | Adds | Evidence |
|---|---|---|
| 1 | The starter's files under `.factory/`: `factory.yaml`, `runners/`, `stages/`, `workers/` | `sf/onboard.ts:324-329`; `sf/onboard-starter.ts:24-37`; `ls -R packages/sf/assets/starter-factory` |
| 2 | One commit, `chore: add the factory starter`, of only those paths, with the repository's signing and hooks | `sf/onboard.ts:282-307`, `:336` |
| 3 | The checkout's path in `config.yaml`, outside | `sf/onboard.ts:339-341` |
| 4 | The order `<id>/adapt-the-factory` in the state database, outside | `sf/onboard.ts:342-347` |

It adds no `AGENTS.md`, `.ai-memory.toml`, `.config/wt.toml` or ignore rule: it writes only `plan.files`
(`sf/onboard.ts:324-329`). The starter protects `.factory/**` and secret patterns
(`packages/sf/assets/starter-factory/factory.yaml:23-29`). ADR 0061, which decides this, is still proposed.

### `.config/wt.toml`

It is protected (`.factory/factory.yaml:37`) and **not tracked, and not present**: `git ls-files .config` and
`git log --all --oneline -- .config` printed nothing, and `ls -d .config` printed `No such file or directory` (search
$3). The protection covers a branch that would add it (probe G). The owner's user-level `wt` settings were not read.

### For no committed factory files

**Must leave the repository:**

- All of `.factory/` (15 tracked files).
- `.ai-memory.toml`, or be replaced by another opt-in that workers' trees can see.
- `.config/wt.toml`, if one is ever added.
- Optional, because they are project files that the factory also uses: the factory's rules inside `AGENTS.md`, and the
  `merge=union` line of `.gitattributes`.

**Leaving them on disk, uncommitted, is not enough today:**

1. Every merge that is not a slice's fails in `checksAt`, because the commits lack the definition (H). ADR 0062
   (proposed) and ADR 0028 take check declarations from the target and the commit that lands. Another source needs a new
   decision.
2. A new worktree lacks uncommitted files (C), so `.ai-memory.toml` is missing there.
3. `sf onboard` commits the starter and refuses an ignored or changed one (`sf/onboard.ts:89-120`, `:336`).
4. Protected paths do not guard uncommitted files (F).
5. `.git/info/exclude` hides them in every worktree of that clone (D, E), but it is not committed, so a new clone has
   neither the files nor the rule. If they are not excluded, onboarding refuses them as changes.

**Can stay uncommitted, or already is:** state, records, registration, trust and transcripts are outside the repository
already. `.factory/hooks`, skills, prompts, runners and workers are read from disk at launch and are copied or inlined
into the run directory, so a launch does not need them in the tree. The merge does need them, for reason 1. Branches,
conflict commits, trailers and worktree entries are Git data and product history, not files of the tree.

**Recommendation (not adopted):** read the definition and its guidance through one source rooted at the project home,
and decide first what replaces the commit comparison of `checksAt`. That comparison is the only reader found that
requires factory files to be committed.

### Searches

```
$1  grep -rnE "definition_hash|definitionHash" packages/sf/src | grep -vE "definitionHash: (hash|factory\.hash)|claim\.definitionHash|order\.definitionHash|definitionHash: string|TEXT NOT NULL|INSERT INTO"   -> no lines, exit 1
$2  grep -nE "sf (apply|plan|validate)\b|command === \"(apply|plan|validate)\"" packages/sf/src/main.ts   -> no lines, exit 1
$3  git ls-files .config; git log --all --oneline -- .config; ls -d .config   -> "ls: .config: No such file or directory" only
$4  grep -rnE "info/exclude|\.gitignore|\.gitattributes|hooksPath" packages/*/src   -> no lines, exit 1
    git ls-files .factory | wc -l   -> 15
```

### Not verified

- No factory was run end to end: no launch, merge or onboarding. Rows without a probe letter are from the code.
- What `wt` does: hook sources, worktree paths, and what it writes to `.git/config`. What `ai-memory` does with the
  marker. Whether Claude Code would load a tree's `CLAUDE.md` or `AGENTS.md` itself under `--setting-sources ""`.
- The owner's state, configuration and `wt` settings.

### Probe

Run with Node 24.20.0, with `HOME`, `SF_STATE_DIR`, `SF_CONFIG_DIR` and `TMPDIR` set to scratch directories,
`HC_SESSION=spike-probe` and `SF_WORKER` unset: `node probe.mjs <this checkout>`. Output:

```
A clean:
  directorySource {"hash":"14dfb1d2","typecheck":5,"guidanceEdited":false}
  commitSource HEAD {"hash":"14dfb1d2","typecheck":5,"guidanceEdited":false}
B uncommitted edit of factory.yaml and AGENTS.md:
  directorySource {"hash":"7012dd1a","typecheck":9,"guidanceEdited":true}
  commitSource HEAD {"hash":"14dfb1d2","typecheck":5,"guidanceEdited":false}
C new worktree has: .ai-memory.toml=false .config/wt.toml=false .env=false .factory/factory.yaml=true
D main status after info/exclude: ""
E same exclude in the worktree: ""
F protected, file only on disk: []
G protected, file committed on the branch: [".config/wt.toml"]
H factory only on disk: commitSource HEAD ok = false [ 'factory.yaml does not exist' ]
  directorySource ok = true
```

<details>
<summary>probe.mjs</summary>

```js
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sf = process.argv[2];
const from = (path) => import(join(sf, path));
const { loadDefinition, directorySource, commitSource } = await from("packages/definition/src/index.ts");
const { protectedChanges } = await from("packages/sf/src/merge.ts");

const dir = mkdtempSync(join(tmpdir(), "probe-"));
const repo = join(dir, "repo");
for (const folder of [".config", "docs/adr"]) mkdirSync(join(repo, folder), { recursive: true });
for (const path of [".factory", "AGENTS.md", "docs/adr/README.md"]) cpSync(join(sf, path), join(repo, path), { recursive: true });
const git = (at, ...args) =>
  execFileSync("git", ["-C", at, "-c", "user.name=probe", "-c", "user.email=probe@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
git(repo, "init", "-q", "-b", "main");
git(repo, "add", "-A");
git(repo, "commit", "-qm", "one");

// No defaultBranch: that would run wt.
const bare = ({ list, read }) => ({ list, read });
const load = async (source) => {
  const loaded = await loadDefinition(bare(source));
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.problems));
  const { checks, roles } = loaded.definition;
  return { hash: loaded.hash.slice(0, 8), typecheck: checks.typecheck.timeoutMinutes, guidanceEdited: roles.implementer.guidance.some((g) => g.text.includes("UNCOMMITTED")) };
};
const both = async (label) =>
  console.log(label, "\n  directorySource", JSON.stringify(await load(directorySource(repo))), "\n  commitSource HEAD", JSON.stringify(await load(commitSource(repo, "HEAD"))));
await both("A clean:");
const yaml = join(repo, ".factory/factory.yaml");
writeFileSync(yaml, readFileSync(yaml, "utf8").replace("timeoutMinutes: 5\n    test:", "timeoutMinutes: 9\n    test:"));
appendFileSync(join(repo, "AGENTS.md"), "UNCOMMITTED\n");
await both("B uncommitted edit of factory.yaml and AGENTS.md:");
git(repo, "checkout", "-q", "--", ".");

for (const path of [".ai-memory.toml", ".config/wt.toml", ".env"]) writeFileSync(join(repo, path), "x\n");
const tree = join(dir, "tree");
git(repo, "worktree", "add", "-q", "-b", "sf/x", tree);
console.log("C new worktree has:", [".ai-memory.toml", ".config/wt.toml", ".env", ".factory/factory.yaml"].map((p) => `${p}=${existsSync(join(tree, p))}`).join(" "));
appendFileSync(join(repo, ".git/info/exclude"), ".ai-memory.toml\n.config/\n.env\n");
console.log("D main status after info/exclude:", JSON.stringify(git(repo, "status", "--porcelain")));
mkdirSync(join(tree, ".config"), { recursive: true });
writeFileSync(join(tree, ".config/wt.toml"), "y\n");
console.log("E same exclude in the worktree:", JSON.stringify(git(tree, "status", "--porcelain")));

const patterns = [".factory/**", ".config/wt.toml", ".ai-memory.toml"];
console.log("F protected, file only on disk:", JSON.stringify(await protectedChanges(tree, "main", patterns)));
git(tree, "add", "-f", ".config/wt.toml");
git(tree, "commit", "-qm", "two");
console.log("G protected, file committed on the branch:", JSON.stringify(await protectedChanges(tree, "main", patterns)));

git(repo, "rm", "-rq", "--cached", ".factory");
git(repo, "commit", "-qm", "three");
const at = await loadDefinition(bare(commitSource(repo, "HEAD")));
console.log("H factory only on disk: commitSource HEAD ok =", at.ok, at.problems.filter((p) => p.level === "error").map((p) => p.message));
console.log("  directorySource ok =", (await loadDefinition(bare(directorySource(repo)))).ok);
```

</details>
