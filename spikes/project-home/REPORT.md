# A project home outside the code repository

Scope: evidence for deciding whether a factory's files, releases and backups can live in a project home outside the
code repository. This report recommends and adopts nothing. No model was called and no API credit was spent. No `sf`
command ran other than `sf check`, and no `wt` or `hc` command was run.

## How to rerun

To be filled in when `restore-drill.ts` exists. Until then, the probes of Answers 1 and 2 are at the end of each answer.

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

## Answer 2: an external home, how it is found, and what protects it

A recommendation, not a decision. No home exists in the code: everything under "change" is unbuilt. Short paths are as
in Answer 1. Letters A to Q are the second probe, at the end of this answer.

### Recommended layout

One Git repository for each factory, outside the code repository and the state directory. A private remote is optional.

```
~/factories/<id>/            the project home (the owner chooses the path)
├── .git/                    declaration history; optional private remote
├── .factory/                the same tree as today, so names and relative paths do not change
│   ├── factory.yaml
│   ├── rules.md             the factory's own guidance
│   ├── workers/  runners/  stages/  skills/  hooks/
├── home.yaml                factory id, and the code repository that this home is for
├── .gitignore               releases/ and backups/
├── releases/                contents: a later answer
└── backups/                 contents: a later answer
```

Records stay in `<state>/projects/<id>/` (`sf/state.ts:69-74`), with the token and databases, which must not reach a
remote.

**The loader needs no change to read two roots.** A `Source` that serves `.factory/**` from the home and everything else
from the code repository loaded this factory with the same hash as today (A, B: `14dfb1d2`), from disk and from a home
commit (C). It must take `defaultBranch` from the code repository only: `def/load.ts:55-60` compares it with
`merge.target`, and both `directorySource` and `commitSource` report the branch of their own repository
(`def/sources.ts:55`, `:72`). A home on `main` for a code repository on `trunk` would be judged wrongly (G shows the
refusal that a mismatched answer gives).

Load it from a recorded, approved home commit, not from the home's files. An uncommitted home edit changed what disk
loading saw (D) and nothing at the commit (E).

### Discovery

| From | To | How |
|---|---|---|
| checkout, subfolder, linked worktree | main checkout | `mainCheckout`, unchanged (`sf/start.ts:68-70`). All three gave the same path (L) |
| main checkout | home | a `home:` beside `path:` in the owner's `config.yaml`. Change: `def/user-config.ts:31` keeps only `path`, and the user-config schema |
| inside the home | main checkout | `mainCheckout` returns the home itself (M). Change: a command that finds `home.yaml` there follows it, then checks that `config.yaml` agrees |
| home | main checkout | `home.yaml`'s back record, used only to check, never to grant |

`config.yaml` is the one authority. Workers are already denied reading and editing it (`agents/claude-code.ts:72-73`).
A marker in the code repository would be a committed factory file, or an uncommitted one that worktrees lack (C of
Answer 1). A Git config key in the common directory would move with the checkout, but any process in a worktree of that
repository can write it (not probed).

| Case | Behaviour to build |
|---|---|
| Checkout moved | The new path is not registered (O gives the new path), so it has no home. Refuse, and print the command that links it again. Linked worktrees fail until `git worktree repair` (P, Q). Records and trust are also keyed by the path (Answer 1, rows 83 and 85) |
| Home moved | The registered `home:` does not exist. Refuse; never fall back to in-repository files |
| Second clone | It is another main checkout (N). It has no home until linked. One home names one code repository, so linking a clone replaces the link and is the owner's explicit act |
| Two entries claim one home, or one id | Refuse both. `factoryIdProblem` refuses a second registered id only at registration (`def/user-config.ts:53-61`, `:74-75`), and `loadFactory` does not consult the registry (`sf/start.ts:124-137`). Change: check at every load. Two factories with one id share `projects/<id>` |
| `home.yaml` names another repository or id | Refuse |

Paths need resolving: `expand` does not follow symlinks (`def/user-config.ts:10`), while `git worktree list` gave the
real path in the probe. Change: compare real paths, as `def/account.ts:6-13` does.

### Three identities, and what pins them

| Identity | Today | Proposed |
|---|---|---|
| Code commit | proofs and `merged_commit` name it | unchanged |
| Definition identity: `definition_hash`, a hash of the parsed definition with the guidance text (`def/load.ts:13-20`) | written for an order and never read; recomputed at each launch (Answer 1) | keep it, as the identity of what a worker was given |
| Declaration commit: the home commit | none | stored and pinned as below |

The hash and the declaration commit are not interchangeable. An edit of the code repository's `AGENTS.md` changed the
hash with the same home commit (F).

- **Order:** intake stores the approved declaration commit beside `definition_hash` (`sf/order.ts:29-43`,
  `sf/curate.ts:260-277`, `sf/db.ts:546`, `:1261`). Its roles, stages, limits and worker permissions come from that commit.
- **Attempt:** every wake and launch loads the order's commit, and `attempt.json` records it beside `definition`
  (`sf/start.ts:340-362`).
- **Merge:** authority (protected paths, merge policy, account, review requirement, declared checks) comes from the
  newest approved commit, so a rule that the owner tightens also binds running orders. The merge records that commit
  with the code commit it landed.

This gives ADR 0024's "the definition that was applied when it was created" to workers, but not to merge authority. The
owner has to choose that split.

**Proofs must name the declaration commit.** `hasPassingProof` looks a proof up by order, check name and code commit
(`sf/db.ts:2370-2380`), and the merge skips a check that has one (`sf/merge.ts:106-108`). Today a command cannot change
without a new code commit or `proveChanged`, which ignores earlier proofs. With declarations elsewhere it can, so a
pass of the old command would count for the new one: a proof recorded with the command `true` counted for its name and
commit (K). Change: key merge proofs by the declaration commit or the command too, as `check_passes` already keys by
command (`sf/db.ts:153-162`, `:838-842`).

### What protects what

| Protection | Current code | Change needed |
|---|---|---|
| Protected code paths | `land` loads the main checkout's definition (`sf/merge.ts:213`, `:240`) and matches `protectedPaths` to the branch's changed paths (`:244-251`, `:193-200`). Foreman merges only | Load the approved commit instead. Matching is unchanged; `package.json` is still found (J) |
| `**/package.json`, lockfile, `tsconfig*.json`, `**/*.pem` | `.factory/factory.yaml:35-43` | Keep all |
| `.factory/**` in the code repository | same | Keep: a branch that adds such a tree still goes to the owner |
| Repository `AGENTS.md`, `.ai-memory.toml`, `.config/wt.toml` | same | Keep while they exist |
| The home's files | n/a | `protectedPaths` cannot cover them: it sees only the code repository's diff. Their guard is that only an owner-approved commit is loaded |
| Checks proved on the landing commit (ADR 0062, proposed) | `checksAt` reads the pinned target and the rebased head, and `proveChanged` runs a changed set (`sf/merge.ts:253-262`, `:276`, `:148-190`; `sf/checks.ts:100-109`) | The code commits no longer hold checks, so this comparison always finds nothing, or fails for a missing `factory.yaml` (`sf/checks.ts:102-107`). Replace it: `before` is the declarations that last landed for the code target, `after` is the candidate home commit, run on the exact rebased code head |
| Check selection before a merge | attempts use the copy in `attempt.json`; `pickFiles` reads the merge target from disk (`sf/checks.ts:88-91`) | Read it from the order's pinned commit |
| Worker edits of the home | Only the worktree is allowed for edits (`agents/claude-code.ts:55`); state and config are denied (`:66-73`) | Add `Edit(<home>/**)` to the denied rules. Reading can stay allowed |
| Who lands a change of declarations | n/a | Only the owner. The foreman's merge refuses it, as `sf/merge.ts:259-262` does for checks |

**Why a worker cannot loosen rules, and where that stops.** Rules are read from a commit that is recorded in the state
database, which its branch is not part of. A worker's tool edits are limited to its tree, and the home and state
directories are denied. This is a tool-permission boundary, not an operating-system one. Checks run a branch's code as
the owner (`sf/merge.ts:134`, `runCheck` with `process.env`; `sf/checks.ts:208-212`), and the spiker runs with
`unlisted: auto` (`.factory/workers/spiker/worker.md:9`). Such a process could write the home, the database or
`config.yaml`. That is equally true of the main checkout's `.factory/` today. A real boundary needs another user or a
sandbox. How Claude Code enforces these rules was not tested.

### A change of declarations, from intake to landing

1. **Intake.** The request is taken as any other; ADR 0046's wait for "Hand in" holds for external words. The order is
   marked as changing the home. The curator's reader is rooted at one repository (`sf/reader.ts:57-61`), so it needs
   the home as a second root.
2. **Work.** A worktree of the home, on `sf/<slug>`. The worker's edit rule covers only that tree. The code repository
   is not edited.
3. **Load check.** The candidate commit must load, with the code target's files for the non-`.factory/` half.
4. **Review.** The reviewer reads the home diff; `changeId` works on any Git worktree (`sf/review.ts:55-61`).
5. **Proof.** If checks differ, run the ADR 0062 set on the code target's head with the candidate's commands, and one
   file for a new or changed `runFiles`. The owner reads the diff first, because the commands run with their rights.
6. **Owner approval.** `sf merge` by the owner fast-forwards the home and records the new approved commit. No foreman
   merge and no push.

Today an order has one repository (`sf/start.ts:408`, `wt.ensure(repo, …)` at `:279`), so steps 1, 2 and 6 are the
largest change. A smaller first version: the owner or driver edits and commits in the home, and one owner command shows
the diff, runs step 5 and records the commit.

**A change that needs code and declarations together** (a renamed script and the check that runs it) is one commit
today and two repositories after. The owner's merge must take both: prove the candidate declarations on the candidate
code head, record the intent, then fast-forward each, and finish on rerun if killed between them, as `setLanding` does
for one repository (`sf/merge.ts:284-288`).

### A Git repository, or plain files

| | Git repository (recommended) | Plain files |
|---|---|---|
| Identity to pin | a commit; `commitSource` already reads it (C, E) | the content hash only; old content must be copied somewhere to be loaded again |
| Review and approval | a diff, a branch, a fast-forward | a copy and a directory diff, both to be built |
| History, undo | yes | only from backups |
| Second copy | optional private remote; pushing stays the owner's act | a file copy |
| Cost | a second repository to commit in; signing and hooks apply; Git objects a tree-less process can still rewrite | simplest to edit |

A remote publishes guidance, hook commands and server configuration, so secrets must stay in `config.yaml` and the
environment.

### Where AGENTS.md guidance goes

`guidance` names are repository-relative (`def/guidance.ts:15-26`). With the two-root source, a name under `.factory/`
comes from the home and any other from the code repository, with no schema change.

| Code repository | `guidance` | Result |
|---|---|---|
| has its own `AGENTS.md` | `[AGENTS.md, .factory/rules.md]` | project conventions stay with the project; factory rules (`sf check`, Landing) move to the home |
| has none | `[.factory/rules.md]` | loads (I). Listing a missing `AGENTS.md` is a load error (H) |

The files are given to the worker in the listed order (`agents/claude-code.ts:118`). That order is not an enforced
precedence, so `rules.md` should say that it wins over `AGENTS.md`. A worker's own list replaces the default
(`def/roles.ts:104`, `:133`; spike row B17), so `curator` and `lead` need the same edit. `docs/adr/` stays in the code
repository. The repository's `AGENTS.md` stays protected.

### Compatibility, precedence, migration

| Registered `home:` | `.factory/` in the main checkout | Result |
|---|---|---|
| no | yes | as today |
| yes | no | the home |
| yes | yes | refuse, and say which to remove. No silent precedence |
| no | no | no factory |

Migration costs:

- Copy `.factory/` to the home, split `AGENTS.md`, register, and remove the tree from the code repository.
- **The removal cannot be an ordinary factory order under today's code:** the merge loads `factory.yaml` from the new
  commit and fails without it (`sf/checks.ts:102-107`; probe H of Answer 1). The owner commits it, with no order open.
- Open orders, their pins and proofs: drain them first, rather than convert them.
- A database migration for the declaration commit on orders, attempts and proofs.
- `sf onboard` writes and commits the starter in the code repository (`sf/onboard.ts:324-343`). It must create a home
  instead.
- `.ai-memory.toml` is not moved by this (Answer 1: a worker's tree needs it).
- Backups now have two repositories and the state to cover.

### Load sites to change

| Call | Sites |
|---|---|
| `directorySource` | `sf/start.ts:125`, `sf/checks.ts:88`, `sf/onboard.ts:330`, `def/user-config.ts:48` (`factoryId`). `sf/onboard-starter.ts:13` reads `sf`'s own assets: no change |
| `commitSource` | `sf/checks.ts:101` |
| `loadDefinition` | `sf/start.ts:125`, `sf/checks.ts:88`, `:101`, `sf/onboard.ts:330` |
| `loadFactory` | `sf/start.ts:409`; `sf/wake.ts:37`, `:103`, `:183`, `:250`, `:281`; `sf/merge.ts:59`, `:82`, `:213`, `:240`, `:335`; `sf/curate.ts:24`, `:260`; `sf/order.ts:29`, `:124`; `sf/main.ts:80`; `sf/move.ts:73`; `sf/roster.ts:20`; `sf/lead-run.ts:19`, `:40`; `sf/worker-allowance.ts:79`; `sf/dashboard-data.ts:120` |
| through `factoryId` | `sf/onboard-preflight.ts:262`, `:278`; `def/user-config.ts:57`, `:72` |

`loadFactory(repo)` needs the order, or its declaration commit, at the sites that act for an order.

### Spec conformance is a separate question

From `spikes/open-factory-spec/REPORT.md`, at upstream commit `131a6e0`:

- **Tree (row A1, `:215`).** The spec's part is the tree layout, file formats and identity (`SPEC.md:18-72`), and the
  loader is "partial": it ignores files that match no pattern. So a home that keeps `.factory/` as it is stays where
  today's tree stands, and `rules.md` is an ignored-pattern file that only our `guidance` reads (B, I). `home.yaml`,
  `releases/` and `backups/` are outside `.factory/`.
- **Guidance (row B17, `:289`).** `guidance` is an `x-sf` key, ours. "Inside the repository" is our loader's rule
  (`def/guidance.ts:19-22`), so reading `.factory/` names from a home changes our meaning of it, not the spec's.
- **The report does not settle** whether the spec requires the tree to sit in the repository it describes (this
  factory names one, `.factory/factory.yaml:5-8`), whether two roots conform, or anything about discovery, approval or
  pinning. It quotes no text of `SPEC.md:18-72`, and nothing in it was run through the loader (`:381-384`). The spec was
  not re-read for this answer.

### Not verified

- No home, registry field, pin or approval command exists, and no launch or merge was run with two roots. The split
  source in the probe is the probe's own.
- The permission rules were not tried against Claude Code. `wt` was not run: its worktrees for a home repository, and
  its default branch, are unknown. `hooks` and `skills` loaded as part of the definition, but no hook was run.
- Submodules, bare repositories and case-only path differences were not tried.

### Probe 2

Node 24.20.0, under `env -i` with a scratch `HOME`, `XDG_CONFIG_HOME`, `SF_STATE_DIR`, `SF_CONFIG_DIR` and `TMPDIR`,
`GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null` and `HC_SESSION=spike-probe`: `node probe2.mjs <this checkout>`.
Output (`$T` is its temporary directory; an error line that Git wrote to stderr is left out):

```
A in-repo (this checkout):        {"hash":"14dfb1d2","typecheck":5,"guidance":["AGENTS.md"]}
B split, disk home + code:        {"hash":"14dfb1d2","typecheck":5,"guidance":["AGENTS.md"]}
C split, home commit d0:          {"hash":"14dfb1d2","typecheck":5,"guidance":["AGENTS.md"]}
D uncommitted home edit, disk:    {"hash":"9d2344ac","typecheck":9,"guidance":["AGENTS.md"]}
E uncommitted home edit, at d0:   {"hash":"14dfb1d2","typecheck":5,"guidance":["AGENTS.md"]}
F code AGENTS.md edited, at d0:   {"hash":"54b24d90","typecheck":5,"guidance":["AGENTS.md"]}
G split with target main, source says trunk: ["v0.1 supports only the default branch as the merge target; it is \"trunk\", not \"main\""]
H repo has no AGENTS.md, still listed: ["AGENTS.md does not exist","AGENTS.md does not exist"]
I home rules.md only:             {"hash":"fd384578","typecheck":5,"guidance":[".factory/rules.md"]}
J protected on code branch: ["package.json"]
K proof of command 'true' counts for name+commit: true
L from checkout / subfolder / worktree: $T/code $T/code $T/code
M from inside the home: $T/home
N from a second clone: $T/clone
O after move, from new path: $T/moved
P after move, from old linked worktree: error: fatal: not a git repository: $T/code/.git/worktrees/tree
Q after `git worktree repair`: $T/moved
```

<details>
<summary>probe2.mjs</summary>

```js
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sf = process.argv[2];
const from = (path) => import(join(sf, path));
const { loadDefinition, directorySource, commitSource } = await from("packages/definition/src/index.ts");
const { protectedChanges } = await from("packages/sf/src/merge.ts");
const { mainCheckout } = await from("packages/sf/src/start.ts");
const { openDb, hasPassingProof } = await from("packages/sf/src/db.ts");

const dir = realpathSync(mkdtempSync(join(tmpdir(), "p2-")));
const git = (at, ...args) =>
  execFileSync("git", ["-C", at, "-c", "user.name=probe", "-c", "user.email=probe@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const init = (at) => { mkdirSync(at, { recursive: true }); git(at, "init", "-q", "-b", "main"); };
const commit = (at, m) => { git(at, "add", "-A"); git(at, "commit", "-qm", m); return git(at, "rev-parse", "HEAD"); };
const rel = (p) => p.replaceAll(dir, "$T");

const code = join(dir, "code"), home = join(dir, "home");
init(code); init(home);
cpSync(join(sf, ".factory"), join(home, ".factory"), { recursive: true });
mkdirSync(join(code, "docs/adr"), { recursive: true });
for (const p of ["AGENTS.md", "docs/adr/README.md"]) cpSync(join(sf, p), join(code, p));
const d0 = commit(home, "declarations");
commit(code, "code");

// The home serves .factory/**, the code repository everything else. wt is left out: no defaultBranch.
const split = (decl, rest) => {
  const pick = (p) => (p === ".factory" || p.startsWith(".factory/") ? decl : rest);
  return { list: (p) => pick(p).list(p), read: (p) => pick(p).read(p) };
};
const load = async (source) => {
  const r = await loadDefinition(source);
  return r.ok ? { hash: r.hash.slice(0, 8), typecheck: r.definition.checks.typecheck.timeoutMinutes, guidance: r.definition.roles.implementer.guidance.map((g) => g.path) }
    : r.problems.filter((p) => p.level === "error").map((p) => p.message);
};
const show = async (label, source) => console.log(label, JSON.stringify(await load(source)));
const bare = ({ list, read }) => ({ list, read });
const disk = () => split(directorySource(home), directorySource(code));

await show("A in-repo (this checkout):       ", bare(directorySource(sf)));
await show("B split, disk home + code:       ", disk());
await show("C split, home commit d0:         ", split(commitSource(home, d0), directorySource(code)));

const yaml = join(home, ".factory/factory.yaml");
writeFileSync(yaml, readFileSync(yaml, "utf8").replace("timeoutMinutes: 5\n    test:", "timeoutMinutes: 9\n    test:"));
await show("D uncommitted home edit, disk:   ", disk());
await show("E uncommitted home edit, at d0:  ", split(commitSource(home, d0), directorySource(code)));
git(home, "checkout", "-q", "--", ".");

writeFileSync(join(code, "AGENTS.md"), "changed project rules\n");
await show("F code AGENTS.md edited, at d0:  ", split(commitSource(home, d0), directorySource(code)));
git(code, "checkout", "-q", "--", ".");

await show("G split with target main, source says trunk:", { ...disk(), defaultBranch: async () => "trunk" });

git(code, "rm", "-q", "AGENTS.md"); commit(code, "no repo guidance");
await show("H repo has no AGENTS.md, still listed:", disk());
writeFileSync(join(home, ".factory/rules.md"), "Factory rules.\n");
writeFileSync(yaml, readFileSync(yaml, "utf8").replace("guidance: [AGENTS.md]", "guidance: [.factory/rules.md]"));
for (const w of ["curator", "lead"]) {
  const f = join(home, `.factory/workers/${w}/worker.md`);
  writeFileSync(f, readFileSync(f, "utf8").replaceAll("AGENTS.md", ".factory/rules.md"));
}
await show("I home rules.md only:            ", disk());

// protected paths look at the code diff only
git(code, "checkout", "-q", "-b", "sf/x");
writeFileSync(join(code, "package.json"), "{}\n"); commit(code, "pkg");
console.log("J protected on code branch:", JSON.stringify(await protectedChanges(code, "main", [".factory/**", "**/package.json"])));
git(code, "checkout", "-q", "main");

// proofs are looked up without the command
const db = openDb(join(dir, "state.sqlite"));
db.exec("PRAGMA foreign_keys = OFF");
db.prepare("INSERT INTO proofs (order_id,name,commit_sha,task_id,attempt_id,command,exit_code,passed,timed_out,log_path,output_sha256,ran_at) VALUES ('o','test','abc','t','a','true',0,1,0,'/l','h','now')").run();
console.log("K proof of command 'true' counts for name+commit:", hasPassingProof(db, "o", "test", "abc", "merge"));
db.close();

// discovery
mkdirSync(join(code, "sub/deeper"), { recursive: true });
const tree = join(dir, "tree");
git(code, "worktree", "add", "-q", "-b", "sf/y", tree);
const at = (p) => { try { return rel(mainCheckout(p)); } catch (e) { return "error: " + rel(String(e.stderr ?? e.message)).trim(); } };
console.log("L from checkout / subfolder / worktree:", at(code), at(join(code, "sub/deeper")), at(tree));
console.log("M from inside the home:", at(join(home, ".factory")));
const clone = join(dir, "clone");
git(dir, "clone", "-q", code, clone);
console.log("N from a second clone:", at(clone));
const moved = join(dir, "moved");
renameSync(code, moved);
console.log("O after move, from new path:", at(moved));
console.log("P after move, from old linked worktree:", at(tree));
git(moved, "worktree", "repair", tree);
console.log("Q after `git worktree repair`:", at(tree));
```

</details>
