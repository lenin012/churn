# A project home outside the code repository

Scope: evidence for deciding whether a factory's files, releases and backups can live in a project home outside the
code repository. This report recommends designs and adopts none of them. No model was called and no API credit was
spent. Besides
`sf check`, the only `sf` commands run were the `sf roster` and `sf timing` of Answer 3's drill, against its own temporary
state. No `wt` or `hc` command was run. Answer 5 ran no `sf` command from an archive or an install. The answers are followed by [Answer 6](#answer-6-build-sequence-draft-decision-and-what-is-not-proven):
the build sequence, a draft decision and what was not proven.

## Summary

Nothing here is adopted, built or decided.

| Question | Recommendation |
|---|---|
| 1. What is in the code repository | The factory reads `.factory/` and guidance from the main checkout's disk; only a merge's check comparison needs them committed. Replace that comparison before moving them |
| 2. External home | A **project home**: a Git repository for each factory, outside the code repository and the state directory, found through the owner's `config.yaml`, loaded from an owner-approved commit |
| 3. Backup and restore | One `sf backup` that holds the factory still, and one `sf restore` that restores **paused**, built together |
| 4. Remote compute | Run the owner's experiment first. If it passes, one main machine keeps state and landing and sends only **remote gates** out |
| 5. Releases | Self-host on a tagged release installed outside the checkout, with a drain and a recovery point at each upgrade. Only a writable database open can migrate; a read-only open requires the exact schema |
| 5. Work and personal | Two installations on separate machines (or OS users), a `/` tree as admission guard, only signed release artifacts crossing to work, and compute that belongs to one side |
| 6. Sequence | Admission guard (configuration only), backup and paused restore, releases, project home, then remote gates if the experiment passes. Release-based operation comes **before** the project home |

## How to rerun

From the repository root, after `npm ci`:

```
node spikes/project-home/restore-drill.ts            # the lines quoted in Answer 3, then PASS or FAIL
node spikes/project-home/restore-drill.ts --json     # also prints the before and after JSON
node spikes/project-home/restore-drill.ts --keep     # leaves the temporary directory and prints its path
node spikes/project-home/restore-drill.ts schema     # Answer 5: upgrades, refusals and rollback
node spikes/project-home/restore-drill.ts admission  # Answer 5, work and personal: the account rule and a signature
node spikes/project-home/restore-drill.ts preflight  # Answer 3: stale records and unwritten result files
```

It exits 1 on a failed assertion. It needs `git` on the `PATH`, for `admission` `/usr/bin/ssh-keygen`, and no dependency beyond this repository (it imports
`packages/sf/src/db.ts` to seed and to open databases, and runs `packages/sf/src/main.ts`). The probes of Answers 1 and 2
are at the end of each answer.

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
| Records keyed by repository path: registration, `repo` column, locks, dashboard key | every `sf` command | read/write | outside | a moved repository loses its records' link | `def/user-config.ts:65-89`; `sf/state.ts:69-74`, `:93-96`; `sf/test-line.ts:13-15`; `sf/dashboard-data.ts:37-38` |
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
| Checkout moved | The new path is not registered (O gives the new path), so it has no home. Refuse, and print the command that links it again. Linked worktrees fail until `git worktree repair` (P, Q). Records and trust are also keyed by the path (Answer 1 inventory, "Claude Code trust" and "Records keyed by repository path") |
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

The files are given to the worker in the listed order (`agents/claude-code.ts:120`). That order is not an enforced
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

## Answer 3: what to back up, one backup command, one restore path

A proposal, not a decision. **Neither command exists** (`sf`'s usage lists none, `sf/main.ts:26-50`), and **no pause
of a factory is stored or enforced**. The shared contract does have the word: `ItemStatus` has a member `paused`, "by
the owner" (`packages/contracts/src/work.ts:13`), a status of one `WorkItem` (`:64-70`). `grep -rnw ItemStatus packages/*/src`
and `grep -rnw WorkItem packages/*/src` found no use outside that file, and `grep -rniw "pause\|paused"
packages/*/src` found only that member and a comment about what a launch says (`:21`). The
[restore drill](#evidence-the-restore-drill) below is a synthetic test of the data steps, not of these commands. Short
paths are as in Answer 1; `journal/` is `packages/journal/src/`. `<project>` is `<state>/projects/<id>/`.

### Inventory

**Include** goes into the archive. **Recreate** is made again by `sf`, a tool or the owner. **Exclude** is lost.

| Item | Archive | Why | Writer, reader |
|---|---|---|---|
| `.factory/`, `AGENTS.md`, guidance, `.ai-memory.toml` | include: committed in the code bundle, and the main checkout's working copy of `.factory/`, guidance and `.ai-memory.toml` as files | `sf` loads the disk, not a commit (Answer 1) | owner, orders; `def/sources.ts:44-58`, `sf/start.ts:125` |
| Project home of Answer 2, if adopted | include as a second bundle | approved declaration commits would be pinned by rows | unbuilt |
| `<project>/sf.sqlite` | include, as one online snapshot | orders, attempts, events, proofs, requests, merges, outbox, keys, schema version | `sf/db.ts:1`, `:382-401` |
| Shared `<state>/sf.sqlite` | exclude. **Refuse the backup while it holds records of this repository**; run `sf move-state` first | it also holds other repositories' rows; new records still go there if it has old ones | `sf/state.ts:69-74`, `sf/move.ts:71-87` |
| `<project>/orders/` | include | run directories (`attempt.json`, briefs, results, check logs), foreman sessions, `wake.log`, merge logs | `sf/start.ts:340-363`, `sf/attempt.ts:385`, `sf/checks.ts:226-227`, `sf/pi.ts:109-113`, `sf/detach.ts:29-30`, `docs/ONBOARDING.md:165`; read by `sf/wake.ts`, `sf/session.ts:36`, `sf/memory.ts:21`, `sf/check.ts:16` |
| `<project>/requests/` | include | curator sessions, run output, `curate.log` | `sf/curator-pi.ts:36-66`, `sf/detach.ts:32-33` |
| `<project>/lead/` | include | run output and `lead.log`; history only, the lead runs with `--no-session` | `sf/lead-pi.ts:48-70`, `sf/detach.ts:38` |
| `<state>/allowance.json` | exclude | a cache for all projects; missing reads as empty, and the next probe fills it. A current hold is lost until then | `sf/allowance.ts:172-196`, `:47-60` |
| `*.lock` (`wake`, `merge`, `curate`, `check`, `lead/<key>`, `merge/<key>`, `allowance`, `onboard`) | recreate | SQLite files used only as locks, created on use | `sf/db.ts:1972-1993` |
| `*.tmp` | exclude | unfinished writes | `journal/files.ts:10-15`, `sf/allowance.ts:191` |
| `<state>/bin/sf` | recreate | generated at each start, and holds this machine's Node, `sf` and state paths | `sf/start.ts:74-96`, `:365` |
| `<state>/pi-agent/`, `pi-cwd/` | exclude, recreate | `auth.json` is a link to the owner's `pi` sign-in | `sf/pi.ts:48-57`, `sf/lead-pi.ts:68-70` |
| `<state>/token`, `daemon.*`, `definitions/` | exclude | named only by deny rules; no writer found in `packages/*/src`. The owner's state was not read | `agents/claude-code.ts:66-70` |
| `config.yaml` | include **a redacted copy, never applied**: this repository's entry, account and `trees` rules, the names of secrets and of environment variables. No `command` argv and no `env` value | secrets are `{env: name}` or `{command: argv}`, so the file normally holds names, not values; `accounts.*.env` and an argv can hold a literal value | `def/user-config.ts:19-38`, `agents/launch.ts:7-21`, `:64-66` |
| Secret values, Claude and `pi` sign-ins | exclude; the owner signs in again | never in a factory file by design. Logs, transcripts and `mcp.json` in a run directory can still hold one, so **treat the archive as sensitive** (mode 0700, encrypt off the machine) | `agents/claude-code.ts:114-116`, `sf/start.ts:352-355` (secret names only) |
| Folder trust in `.claude.json` | recreate: the owner accepts it again | keyed by the checkout's real path | `agents/claude-code.ts:191-199`, `sf/start.ts:151-154` |
| Claude transcripts | exclude | only the next step's resume and the reading of an unended attempt need them. Without one a step starts cold. A restore at a new path starts cold anyway. The pointers (`attempts.session_id`, `transcriptPath`) stay in the included files | `sf/session.ts:40-60`, `sf/rejection.ts:25-34`; drill line "restore without transcripts" |
| ai-memory data | exclude; its owner backs it up | one server for the machine, which `sf` only writes pages to | `sf/memory.ts:28-52`, `docs/adr/0029-workers-get-project-memory-through-hooks.md:23` |
| Unpushed commits, `sf/*`, `sf-feature/*`, tags | include: `git bundle create --all` | local only; the factory never needs a push. Commits reachable from no ref are not in the bundle (only `sf timing`'s line counts were seen to depend on commits) | `sf/start.ts:269-279`, `sf/timing.ts:42-52`; drill control "missing-landed-commits" |
| Worktrees | recreate; the branch is in the bundle | `wt` makes one at the next start | `sf/start.ts:279`, `wt/index.ts:126` |
| Uncommitted, untracked and ignored files (main checkout and worktrees, such as `.env`) | **exclude**. The backup lists the dirty worktrees and their files | a worker's unfinished edits can be large and secret | Answer 1 inventory: "Uncommitted and untracked files", "Ignored files" |
| Git config, hooks, `info/exclude`, remotes, reflogs, older stashes | exclude; the owner sets them again | not carried by a bundle (Git behaviour, not tried) | Answer 1 inventory: "`.git/config` `worktrunk.default-branch`", "Git hooks", "Commit signing" |
| Node, `hc`, `wt`, `pi`, `claude`, `git`, `ai-memory`, the `sf` checkout | recreate; the manifest records versions | machine-local programs | `.nvmrc` (24.20.0), `sf/onboard-preflight.ts:96-99` |

### The one command, and the archive

```
sf backup <destination> [--repo <path>]
```

It writes a new directory `<destination>/<factory id>-<UTC time>/`, fails if it exists, and renames it into place only
after the manifest is written, so that a partial backup has no final name.

```
manifest.json
db/sf.sqlite            the online snapshot
state/{orders,requests,lead}/
code.bundle             git bundle create --all
declarations/           working copy of .factory/, guidance, .ai-memory.toml
home.bundle             only with a project home
config.redacted.yaml
```

| Manifest field | Content |
|---|---|
| `format`, `createdAt`, `factoryId` | archive format 1 |
| `schemaVersion` | the database's (33 at this commit, `migrations.length`) |
| `sf` | commit and dirty flag of the `sf` checkout. `package.json` says `0.0.0`, which identifies nothing |
| `tools` | `--version` of Node, `git`, `hc`, `wt`, `pi`, `claude`, `ai-memory` (flags not checked) |
| `paths` | state root, project directory, repository; restore rewrites these |
| `code`, `home` | `HEAD`, the default branch and every ref with its commit |
| `dirtyWorktrees` | path, branch and `git status --porcelain` of each |
| `secrets` | names only |
| `missing` | files that a row names and that are absent or have another hash |
| `files` | path, bytes, SHA-256 of every file |

Checksums find damage, not tampering. `git bundle verify` checks each bundle.

### Why an online snapshot, and no database on synced storage

- `openDb` puts each database in WAL mode (`sf/db.ts:404-417`), so committed rows can be in `sf.sqlite-wal` and not yet
  in `sf.sqlite`. In the drill a copy of the main file alone kept 1 of 7 orders and 0 of 8 attempts, and passed
  `integrity_check`.
- SQLite: "If a database file is separated from its WAL file, then transactions that were previously committed to the
  database might be lost, or the database file might become corrupted" ([wal.html](https://sqlite.org/wal.html)).
  Copying database, `-wal` and `-shm` one after another takes them at three moments.
- The [backup API](https://sqlite.org/backup.html) (`backup()` of `node:sqlite`) and `VACUUM INTO` give one consistent
  file of a live database. Prefer `backup()`: "The VACUUM command may change the ROWIDs" of tables without an explicit
  integer key ([lang_vacuum.html](https://sqlite.org/lang_vacuum.html)), and the factory orders events and attempts by
  rowid. In the drill's one case they were kept.
- Never keep the live database in a synced or network folder. "WAL does not work over a network filesystem"
  (wal.html), and SQLite says locking and sync there vary and a database can be corrupted
  ([useovernet.html](https://sqlite.org/useovernet.html)). A sync client that copies the three files separately is the
  case above (an inference; no sync client was tried). Copy **finished archives** to such storage.

### Consistency while the factory is active: hold it still

"Database first, files second" passed the synthetic activity test, where each file is complete before its row commits
and never changes afterwards. **Current `sf` does not keep that order**, so the test does not show that a backup of a
busy factory is consistent:

| Window (from the code, none reproduced) | Effect on a copy taken then |
|---|---|
| the attempt's row is claimed (`sf/start.ts:448`) before `attempt.json` is written (`:363`) | a row whose run directory is incomplete |
| `recordResult` (`sf/attempt.ts:377`) before `attempt-result.json` (`:385`) | a recorded result without its file |
| `settleNotStarted` commits `not_started` (`sf/attempt.ts:375`) before the file (`:385`) | a settled attempt without its result |
| `settleRejected` commits the result and the `ended:` event (`sf/db.ts:915-925`) before `settleRejection` writes the file (`sf/rejection.ts:61-64`) | a settled attempt without its result, for the wrapper and for a reconcile |
| a check log is truncated and rewritten in place (`sf/checks.ts:227`), then its row updated (`sf/db.ts:814-826`) | the old hash with a partial log |
| `sf move-state` moves folders inside a transaction (`sf/move.ts:45-69`) | files in neither place |

So the proposed `sf backup` takes no snapshot of a factory at work:

1. Take the project database's write lock (`BEGIN IMMEDIATE`) and keep it until the manifest is written.
2. Under it, **refuse and name the reason** if any of these holds, whether or not the process behind it is alive:
   a request in state `running`; an order with `lead_pid` set; any attempt without an end (no `ended:<attempt>` event
   and a result other than `not_started` or `stopped`), or a pending stop; a row in `merges` or `test_line`. Also
   refuse a live foreman run; a held `wake.lock`, `merge.lock`, `curate.lock`, `check.lock` or lead lock (`locked`,
   `sf/db.ts:1985`); and records of this repository in the shared database. Also refuse a **settled attempt whose
   `attempt-result.json` is owed and absent**: owed by every attempt that the allowance ended, and by every other whose
   result is not `running`, `lost` or `stopped`. The file is written by a rename (`journal/files.ts:10-15`), so one that
   is there is complete. Neither `unfinishedAttempts` nor
   `moveRefusal` (`sf/db.ts:3063`) is enough. The first leaves out an attempt that has no terminal and whose claiming
   event is unsettled (`sf/db.ts:1039-1041`), which a wake killed after `hc` made the terminal leaves behind
   (`sf/wake.ts:97-99`), with its `wake.lock` free and its worker perhaps still running. The second ignores a
   `running` request whose runner is dead. Queued starts, unsettled events with no such attempt, blocked and held
   orders are fine: they are durable work.

   `sf backup` refuses and does not reconcile, because reconciling can wake and start workers. The owner clears what
   is stale, then runs it again (from the code, not tried): `sf curate list` fails a request whose runner is dead
   (`sf/curate.ts:44-48`); `sf reconcile` ends a dead lead run and settles attempts whose wrapper is gone
   (`sf/reconcile.ts:29-31`, `:108-125`); an attempt left to its order's next wake is started by that wake, or stopped
   by `sf hold` or `sf cancel`. A reused process id still looks alive to these commands, so the backup stays refused
   until that process ends.

   The result-file refusal **needs two further changes, or it would refuse some factories for good**. Current `sf`
   settles `not_started` without ever writing the file when a launch fails (`sf/start.ts:399`, `sf/wake.ts:152`), when
   a start is refused or put back (`sf/wake.ts:140`, `sf/db.ts:2654`) and when a reconcile finds that no turn began
   (`sf/reconcile.ts:153`); its own comment says that such an attempt has none (`sf/memory.ts:18`). A writer killed
   between its commit and its write leaves none either. So the build must make each of these paths write the file, and
   make `sf reconcile` create a missing one from the row, only if it is still absent, so that a slower writer's fuller
   file is not replaced. A rebuilt file cannot hold the exit code or the refused calls; it should say that it was
   rebuilt and carry `denied: []`, which `sf/memory.ts:21` reads.
3. `backup()` from a second, read-only connection; then copy the files and make the bundles.

Steps 1 and 2 close each window above. The claimed row, the rewritten log and `move-state` are inside a running
attempt or merge, or need the write lock. The three commits that come before `attempt-result.json` can leave a row that
already reads as ended, so only the refusal of an absent result file closes them. The
drill's quiet-window line shows the mechanism: `backup()` worked under the held lock, while another connection's write
and `openDb` got `SQLITE_BUSY`. What it does not show, and what a build has to settle:

- Step 2 is not built into any command. `node spikes/project-home/restore-drill.ts preflight` tests only its queries
  for requests, lead runs and attempts, on the cases that the helpers miss, and its refusal of an absent result file,
  after `settleNotStarted` and after `settleRejected` (as the wrapper and as a reconcile end it). The other refusals are
  untested, and neither the further writes nor the rebuild of a missing file exists.
- Every `sf` command that opens this database fails after its 5 s timeout while the backup runs. A detached wake that
  starts then fails too, and waits for a later `sf` command. A wait-and-retry, or a `backup` flag that commands honour,
  would be kinder.
- `wake.log`, `curate.log` and `lead.log` are append-only and may gain lines. Allowance writes are outside the archive.
- A plain `git` command by the owner or another tool is not stopped; record the refs before and after the bundle and
  fail if they differ.
- A row left by an earlier kill may name a check log that never existed. List it in `missing` and continue. An owed
  result file is the exception: it is refused.

### What the first `sf roster` of a restored copy would do

`sf roster` and `sf reconcile` reconcile every database and also wake unhandled orders (`sf/main.ts:53-68`,
`:205-210`); `sf start` and each wake reconcile too (`sf/start.ts:419`, `sf/wake.ts:231`). A restored database holds
process ids and terminals of another place:

| Stored state | What reconcile does in the copy |
|---|---|
| attempt with a terminal | `hc.list` filters by `sf.state`, the **new** project path, so it finds nothing: the attempt is settled lost and the foreman woken (`sf/reconcile.ts:108-116`, `:150-160`, `:50`). The old one may still be running |
| attempt without a terminal, `starter_pid` | `alive()` is `kill(pid, 0)` and counts `EPERM` as alive (`sf/db.ts:2079-2086`). A reused id looks like the old starter and leaves the attempt stuck; a free id puts it back or settles it. If its claiming event is unsettled, `unfinishedAttempts` skips it and the order's next wake starts it again |
| curator request, lead run | the same `alive()` test: a free id fails the request (`sf/curate.ts:41-47`, at curator commands) or drops the lead's waits (`sf/reconcile.ts:29-32`); a reused id looks running |
| `merges` row | start times differ, so the merge counts as dead and is **started again**: a real merge into the restored default branch (`sf/db.ts:2166`, `:2297-2315`, `sf/reconcile.ts:35-37`) |
| `test_line` ticket | swept; a process group is killed only if its leader's start time matches (`sf/test-line.ts:28-52`, `sf/db.ts:2118-2124`) |
| queued starts, released orders, unsettled events | workers are started and the foreman woken, which spends allowance (`sf/reconcile.ts:48-51`) |

The backup's refusals keep the first five rows, stale or live, out of an archive made by `sf backup`. The last row is in every archive, and
a hand copy can hold all of them.

**Therefore restore into a paused state.** Proposed: a `paused` row for the whole project database, added by a
migration, which `reconcile`, `start`, wakes, merges, curator and lead runs refuse to act on; only the dashboard,
`timing` and a paused-safe roster read. It is not the contract's `ItemStatus` member `paused`: that names the state of
one work item and nothing stores or enforces it, while this row would leave every order's state as the backup found it.
Both the stored row and its enforcement are unbuilt. A row
rather than a marker file, so that an older `sf` refuses the newer schema (`sf/db.ts:397`) instead of ignoring the
pause. `sf hold` is per order and does not stop reconcile from settling.

**And fence the old installation before resuming.** Two state directories have their own locks and database, so nothing stops
both from running workers, merging and spending the same subscription. On the old machine, if it can still be reached:
pause it, stop its `hc` terminals and detached `sf` processes, and remove the repository from its `config.yaml`.
`sf restore` cannot do this remotely or prove it was done, so resuming should require the owner to say the old installation is
stopped or gone. A lost machine needs its sessions revoked (not verified how, for either provider).

### The one restore path

```
sf restore <archive> --repo <new checkout path>     # restores, paused
sf restore --resume --repo <new checkout path>      # after the checks and the owner's steps
```

1. Verify the manifest's checksums and the bundles. Refuse a `schemaVersion` newer than this `sf`; an older one is
   migrated by `openDb` (`sf/db.ts:390-401`; not tried).
2. Refuse if the checkout path or `<project>` already exists. Never merge into a live factory.
3. Clone from `code.bundle`, fetching every ref; restore the default branch. Lay the saved declarations over it and show
   the difference, without committing.
4. Copy `state/`, then `db/sf.sqlite`. Set `paused` **before anything else opens the database**.
5. Rewrite the old paths: the columns `orders.repo`, `requests.repo`, `features.repo`, `test_line.repo`,
   `attempts.run_dir`, `proofs.log_path`, `check_passes.log_path`, `events.payload`, `outbox.data`, and `attempt.json`.
   Leave briefs and logs as written. Scan for any other use of the old root and report it.
6. Run `PRAGMA integrity_check` and `foreign_key_check`, check each ref and each row's file, and stop.
7. The owner: installs Node, `git`, `hc`, `wt`, `pi` and `claude` at the recorded versions and the `sf` checkout; adds
   the repository, accounts, trees and secrets to `config.yaml` from `config.redacted.yaml`; signs in to `claude` and
   `pi`; accepts folder trust; restores Git config, hooks, `.env` and ai-memory from their own sources; runs `npm ci`.
8. Compare `sf timing --json`, which only reads (`sf/timing.ts:218`), and the dashboard with expectations. Not
   `sf roster`, which reconciles today.
9. Read what is queued, held and unsettled; stop the old installation; `sf restore --resume`.

### What a restore loses

- Every attempt that ran after the backup point, and its terminal. (The backup refuses while one runs.)
- Uncommitted, untracked and ignored files, in the main checkout and in every worktree, including a worker's edits left
  by a stopped or lost attempt. `dirtyWorktrees` names them; it does not hold them.
- **Everything after the backup point:** commits not pushed elsewhere, merges, orders, replies, decisions, logs,
  allowance holds and memory pages. A branch pushed after the backup is ahead of the restored records.
- Claude sessions: the next step starts cold.
- Git config, hooks, reflogs, secrets, sign-ins and trust, until the owner restores them.

**Recommendation (not adopted):** build `sf backup` with the refusals and the held write lock, and `sf restore` with the
pause, as one change; without the pause, a restore is not safe to run `sf roster` on. Schedule, retention and where
archives go are not decided here.

### Evidence: the restore drill

A seeded factory was backed up while a database connection was open, restored at another path with the original renamed
away, and gave the same `sf roster --json` and `sf timing --json`. This shows that **restoring the data works for this
synthetic fixture**. It does not test the proposed commands, speed or size: every timestamp is synthetic, the run
directories are small, and both places are on one machine, one disk and one user. The script's backup differs from the
proposal: it copies all of state, config and transcripts, takes no write lock first, redacts nothing, and its manifest
holds only the old root. It does not pause.

#### Method

| Step | What the script does |
|---|---|
| Isolation | Everything is under one temporary directory, removed at the end. Each `git` and `sf` child gets an environment built from nothing: `HOME`, `XDG_CONFIG_HOME`, `SF_STATE_DIR`, `SF_CONFIG_DIR`, `HC_SESSION`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`, and a `PATH` that holds only real `git` and stubs for `hc`, `wt`, `pi`, `claude` and `ai-memory`. A stub logs its call and exits 97; any logged call fails the drill |
| Seed (place A) | A repository with the starter `.factory/`, work-order trailer commits, `main`, an unmerged `sf/blocked` and `sf-feature/both`; `config.yaml`; a project database with a merged feature (two slices and a landing order), a merged standalone, a blocked, a cancelled and an idle open order, one request, gate runs, token counts, proofs, check passes and a `merge_failed` event; run directories; transcripts outside the state directory |
| No wake | Before `sf roster`, which reconciles: no unsettled event on an open order, no queued start, merge, test-line ticket, foreman run, running attempt, running request or unfinished attempt. The busy order of `timing.test.ts` is left out |
| Backup | With the seeding connection open and a WAL of 630392 bytes (`wal_autocheckpoint = 0`): first the database with `node:sqlite` `backup()`, then state, config and transcripts, without `sf.sqlite*`, `*.lock` and `*.tmp`, then `git bundle create --all`, and a manifest with A's root |
| Restore (place B) | A is renamed first. Fetch every ref of the bundle into a new repository, copy the files, rename transcript folders, rewrite the paths below |
| Without transcripts | A second restore with the transcript folder removed gives the same `roster` and `timing` |
| Quiet window | In a separate database: `backup()` while another connection holds `BEGIN IMMEDIATE`; a write and `openDb` must fail |

#### What was rewritten, and how it was compared

Rewritten, A's root to B's root:

- columns `orders.repo`, `requests.repo`, `features.repo`, `test_line.repo`, `attempts.run_dir`, `proofs.log_path`,
  `check_passes.log_path`, `events.payload`, `outbox.data`;
- every occurrence in `attempt.json` and `config.yaml`;
- Claude Code's transcript folder name, which encodes the worktree path (`agents/claude-code.ts`, `transcript`).

`brief.md`, `*.log` and transcript contents are history and stay as written (24 files still named A). Any other column or
file of the backup that names A's root fails the drill.

**Two fields are not in the obvious list** of repository, run directory, log and `attempt.json` paths:

- `events.payload` of a `merge_failed` event holds check log paths, which a wake reads (`sf/wake.ts:123-129`).
  `sf move-state` already rewrites them (`sf/db.ts` `movedRow`).
- `outbox.data` holds the repository path (`sf/db.ts:447-456`, `:2395`). `roster` and `timing` do not show a stale one;
  only the scan of columns found it. From the code, `sf outbox --repo` would no longer return those events; not run.

Normalization of the JSON: each place's root becomes `$ROOT`. In `timing`, for a feature or order that is neither
merged nor cancelled, `floorMinutes` and `handoffMinutes` may grow by at most the time between the two captures plus
0.1 (both are rounded to 0.1), and may not shrink. Everything else must be equal. Not normalized: nothing else.

Also checked: every database row with its rowid equal after the same path normalization; the ref list equal; a clean
`git status`; 41 files equal (history byte for byte); `PRAGMA integrity_check` `ok`; `PRAGMA foreign_key_check` empty.

#### Output

`node spikes/project-home/restore-drill.ts`, Node 26.14.0. It passed under it and under Node 24.20.0 (the `.nvmrc`
major), with the same lines apart from the elapsed floor minutes and the commit counts of the activity test. No
`restore-drill-*` directory was left in `TMPDIR`.

```
backup with an open connection, WAL 630392 bytes, main file 204800 bytes
columns naming the old root in the backup: attempts.run_dir check_passes.log_path events.payload features.repo orders.repo outbox.data proofs.log_path requests.repo
restore: roster and timing equal, 66 rows equal, 3 refs equal, 41 files equal, integrity_check ok, foreign_key_check empty
history files that still name the old root: 24
  req merged floor 40 handoff 23 changedLines 11
  t/solo merged floor 8 handoff 2 changedLines 7
  t/blocked blocked floor 518266.1 handoff 518264.1 changedLines null
  t/cancelled cancelled floor 3 handoff 2 changedLines null
  t/open open floor 518261.1 handoff 518260.1 changedLines null
restore without transcripts: roster and timing equal
rowids with a gap: source 2,3, after VACUUM INTO 2,3
stub calls (hc, wt, pi, claude, ai-memory): 0
PASS
```

`test_line` has no rows in the fixture, so its rewrite ran on nothing.

#### Failing controls

Each row but the first restores the same backup again, damages that copy and compares with "before".

| Control | Output |
|---|---|
| 10 minutes added to a blocked order's floor time | `detected` |
| a gate run deleted | `2 differences, first: $.timing.timings.0.handoffMinutes: 23 != 24` |
| a merged order deleted | `93 differences, first: $.roster.repos.0.orders.3.order: "t/solo" != "t/land"` |
| one output token count changed | `3 differences, first: $.timing.timings.1.roles.implementer.usage.tokens.output: 23 != 24` |
| landed commits removed (refs reset, `gc --prune=now`) | `2 differences, first: $.timing.timings.0.changedLines: 11 != null` |
| database restored from a copy of the main file alone | `36 differences, first: $.roster.repos.0.orders.0.order: "t/open" != "t/one"` |

**A copy of `sf.sqlite` alone is not a backup.** Taken beside the open connection, it restored without any error:

```
main-file-only copy, rows kept of rows in the source: attempts 0/8, check_passes 0/8, events 1/16, feature_slices 0/2, features 0/1, gate_runs 0/2, orders 1/7, outbox 1/4, proofs 0/8, tasks 0/8
its integrity_check is ok all the same
```

The amount lost depends on the last checkpoint; the drill forces one after the first order. So `integrity_check` cannot
show that a backup is complete.

#### Backup during activity, and under a held write lock

A second process wrote a log file (temporary name, then rename) and then committed one transaction with a row in
`gate_runs`, one in `check_passes` naming that log with its hash, and one in `outbox`, pausing between the inserts. The
parent took 20 snapshots, alternately `VACUUM INTO` and `backup()`, and copied the logs after each.

```
activity: 20 snapshots (20 to 82 commits), 0 half transactions, 0 missing or changed referenced files
control, files first then database: 10 of 96 referenced files missing
control, one row of a transaction deleted: detected
quiet window: backup() under a held write lock ok; a write and openDb got SQLITE_BUSY until release
```

So **database first, files second** was consistent **for this synthetic writer only**, which keeps both of these:

1. A file is complete before the transaction that names it commits.
2. A file that a row names is not rewritten, moved or removed while the backup runs.

`sf` keeps neither everywhere, which is why the proposal above holds the factory still
([consistency](#consistency-while-the-factory-is-active-hold-it-still)). The quiet-window line is a separate small case:
one database with one order, no files. A backup with `backup()`'s default rate under steady writes was not tried. In
Node 26.14.0, `backup()` refused `rate: -1` (`must be a positive integer`), so the script passes a large rate to copy in
one step.

#### Not verified

- Git was not tried on stashes, detached worktree heads or remotes in a bundle.
- No restore onto another machine, user or filesystem. No resumed Claude session, and no launch, merge, wake, lead or
  dashboard in B; the stubs forbid them. Trust in `.claude.json` is keyed by the path and is not restored.
- Linked worktrees and their uncommitted work are not backed up or recreated, and `attempt.json` in B names worktrees
  that do not exist. Uncommitted files of the main checkout, its Git config, hooks and `info/exclude` are not in a
  bundle.
- Only one project database. The shared top database, the token, secrets and the allowance cache were not seeded. A real
  backup of the state directory would contain secrets and needs the same protection.
- Free text (goals, reasons, summaries, briefs) may name the old path in real records; the scan would fail on a column,
  and whether to rewrite or allow it is open.
- Schema migration on restore, a corrupt or partial backup, and retention were not tried. The home repository of
  Answer 2 does not exist, so it was not part of the drill.
- No part of `sf backup`, `sf restore` or the pause exists. No refusal, redaction, checksum or first-reconcile
  behaviour was run; those claims are from the code. The SQLite quotes are from pages fetched with `curl` on
  2026-12-27.
- The script, which holds the default drill and the `schema`, `admission` and `preflight` modes, is well above the
  roughly 400 lines asked for.

#### The JSON, before and after

From one run with `--json`, roots already normalized. The synthetic orders show `unreadReply: true` because the seed
settles their input events at today's time, after their 2026 `updated_at`.

<details>
<summary>before roster</summary>

```json
{"repos":[{"repo":"$ROOT/repo","name":"repo","running":0,"orders":[{"order":"t/open","slug":"open","title":"The open","state":"open","reason":null,"ownerAction":null,"hold":null,"allowanceHold":null,"branch":"sf/open","mergeable":true,"queued":false,"waitsFor":[],"merge":null,"linePlace":null,"mergeFailure":null,"unreadReply":false,"foreman":null,"mergedCommit":null,"updatedAt":"2026-01-01T10:58:00.000Z","tasks":[{"n":1,"role":"planner","state":"passed","attempts":[{"attempt":"open/planner/1","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:56:00.000Z","endedAt":"2026-01-01T10:57:00.000Z","headCommit":"957e695"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"957e695","ranAt":"2026-01-01T10:57:00.000Z","logPath":"$ROOT/state/projects/t/orders/open/attempts/planner-1/test.log"}]}]},{"order":"t/cancelled","slug":"cancelled","title":"The cancelled","state":"cancelled","reason":null,"ownerAction":null,"hold":null,"allowanceHold":null,"branch":"sf/cancelled","mergeable":false,"queued":false,"waitsFor":[],"merge":null,"linePlace":null,"mergeFailure":null,"unreadReply":false,"foreman":null,"mergedCommit":null,"updatedAt":"2026-01-01T10:55:00.000Z","tasks":[{"n":1,"role":"planner","state":"passed","attempts":[{"attempt":"cancelled/planner/1","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:53:00.000Z","endedAt":"2026-01-01T10:54:00.000Z","headCommit":"957e695"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"957e695","ranAt":"2026-01-01T10:54:00.000Z","logPath":"$ROOT/state/projects/t/orders/cancelled/attempts/planner-1/test.log"}]}]},{"order":"t/blocked","slug":"blocked","title":"The blocked","state":"blocked","reason":"the test check failed","ownerAction":{"kind":"reply"},"hold":null,"allowanceHold":null,"branch":"sf/blocked","mergeable":true,"queued":false,"waitsFor":[],"merge":null,"linePlace":null,"mergeFailure":null,"unreadReply":false,"foreman":null,"mergedCommit":null,"updatedAt":"2026-01-01T10:53:00.000Z","tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[{"attempt":"blocked/implementer/1","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:51:00.000Z","endedAt":"2026-01-01T10:53:00.000Z","headCommit":"da29f1e"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"da29f1e","ranAt":"2026-01-01T10:53:00.000Z","logPath":"$ROOT/state/projects/t/orders/blocked/attempts/implementer-1/test.log"}]}]},{"order":"t/solo","slug":"solo","title":"The solo","state":"merged","reason":null,"ownerAction":null,"hold":null,"allowanceHold":null,"branch":"sf/solo","mergeable":false,"queued":false,"waitsFor":[],"merge":null,"linePlace":null,"mergeFailure":null,"unreadReply":true,"foreman":null,"mergedCommit":"14b2b2b","updatedAt":"2026-01-01T10:49:00.000Z","tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[{"attempt":"solo/implementer/1","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:42:00.000Z","endedAt":"2026-01-01T10:47:00.000Z","headCommit":"14b2b2b"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"14b2b2b","ranAt":"2026-01-01T10:47:00.000Z","logPath":"$ROOT/state/projects/t/orders/solo/attempts/implementer-1/test.log"}]}]},{"order":"t/land","slug":"land","title":"The land","state":"merged","reason":null,"ownerAction":null,"hold":null,"allowanceHold":null,"branch":"sf/land","mergeable":false,"queued":false,"waitsFor":[],"merge":null,"linePlace":null,"mergeFailure":null,"unreadReply":true,"foreman":null,"mergedCommit":"01504a9","updatedAt":"2026-01-01T10:40:00.000Z","tasks":[{"n":1,"role":"tester-fixer","state":"passed","attempts":[{"attempt":"land/tester-fixer/1","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:20:00.000Z","endedAt":"2026-01-01T10:28:00.000Z","headCommit":"01504a9"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"01504a9","ranAt":"2026-01-01T10:28:00.000Z","logPath":"$ROOT/state/projects/t/orders/land/attempts/tester-fixer-1/test.log"}]}]},{"order":"t/two","slug":"two","title":"The two","state":"merged","reason":null,"ownerAction":null,"hold":null,"allowanceHold":null,"branch":"sf/two","mergeable":false,"queued":false,"waitsFor":[],"merge":null,"linePlace":null,"mergeFailure":null,"unreadReply":true,"foreman":null,"mergedCommit":"6349700","updatedAt":"2026-01-01T10:14:00.000Z","tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[{"attempt":"two/implementer/1","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:04:00.000Z","endedAt":"2026-01-01T10:08:00.000Z","headCommit":"6349700"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"6349700","ranAt":"2026-01-01T10:08:00.000Z","logPath":"$ROOT/state/projects/t/orders/two/attempts/implementer-1/test.log"}]}]},{"order":"t/one","slug":"one","title":"The one","state":"merged","reason":null,"ownerAction":null,"hold":null,"allowanceHold":null,"branch":"sf/one","mergeable":false,"queued":false,"waitsFor":[],"merge":null,"linePlace":null,"mergeFailure":null,"unreadReply":true,"foreman":null,"mergedCommit":"b9d1127","updatedAt":"2026-01-01T10:12:00.000Z","tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[{"attempt":"one/implementer/1","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:02:00.000Z","endedAt":"2026-01-01T10:08:00.000Z","headCommit":"47bb143"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"47bb143","ranAt":"2026-01-01T10:08:00.000Z","logPath":"$ROOT/state/projects/t/orders/one/attempts/implementer-1/test.log"}]},{"n":2,"role":"implementer","state":"passed","attempts":[{"attempt":"one/implementer/2","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:08:00.000Z","endedAt":"2026-01-01T10:10:00.000Z","headCommit":"b9d1127"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"b9d1127","ranAt":"2026-01-01T10:10:00.000Z","logPath":"$ROOT/state/projects/t/orders/one/attempts/implementer-2/test.log"}]}]}],"features":[{"feature":"req","title":"Both things","order":"t/land","linePlace":null,"landed":"01504a9","task":{"n":1,"role":"tester-fixer","state":"passed"},"slices":[{"order":"t/one","landed":"b9d1127"},{"order":"t/two","landed":"6349700"}]}]}]}
```

</details>

<details>
<summary>after roster</summary>

```json
{"repos":[{"repo":"$ROOT/repo","name":"repo","running":0,"orders":[{"order":"t/open","slug":"open","title":"The open","state":"open","reason":null,"ownerAction":null,"hold":null,"allowanceHold":null,"branch":"sf/open","mergeable":true,"queued":false,"waitsFor":[],"merge":null,"linePlace":null,"mergeFailure":null,"unreadReply":false,"foreman":null,"mergedCommit":null,"updatedAt":"2026-01-01T10:58:00.000Z","tasks":[{"n":1,"role":"planner","state":"passed","attempts":[{"attempt":"open/planner/1","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:56:00.000Z","endedAt":"2026-01-01T10:57:00.000Z","headCommit":"957e695"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"957e695","ranAt":"2026-01-01T10:57:00.000Z","logPath":"$ROOT/state/projects/t/orders/open/attempts/planner-1/test.log"}]}]},{"order":"t/cancelled","slug":"cancelled","title":"The cancelled","state":"cancelled","reason":null,"ownerAction":null,"hold":null,"allowanceHold":null,"branch":"sf/cancelled","mergeable":false,"queued":false,"waitsFor":[],"merge":null,"linePlace":null,"mergeFailure":null,"unreadReply":false,"foreman":null,"mergedCommit":null,"updatedAt":"2026-01-01T10:55:00.000Z","tasks":[{"n":1,"role":"planner","state":"passed","attempts":[{"attempt":"cancelled/planner/1","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:53:00.000Z","endedAt":"2026-01-01T10:54:00.000Z","headCommit":"957e695"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"957e695","ranAt":"2026-01-01T10:54:00.000Z","logPath":"$ROOT/state/projects/t/orders/cancelled/attempts/planner-1/test.log"}]}]},{"order":"t/blocked","slug":"blocked","title":"The blocked","state":"blocked","reason":"the test check failed","ownerAction":{"kind":"reply"},"hold":null,"allowanceHold":null,"branch":"sf/blocked","mergeable":true,"queued":false,"waitsFor":[],"merge":null,"linePlace":null,"mergeFailure":null,"unreadReply":false,"foreman":null,"mergedCommit":null,"updatedAt":"2026-01-01T10:53:00.000Z","tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[{"attempt":"blocked/implementer/1","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:51:00.000Z","endedAt":"2026-01-01T10:53:00.000Z","headCommit":"da29f1e"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"da29f1e","ranAt":"2026-01-01T10:53:00.000Z","logPath":"$ROOT/state/projects/t/orders/blocked/attempts/implementer-1/test.log"}]}]},{"order":"t/solo","slug":"solo","title":"The solo","state":"merged","reason":null,"ownerAction":null,"hold":null,"allowanceHold":null,"branch":"sf/solo","mergeable":false,"queued":false,"waitsFor":[],"merge":null,"linePlace":null,"mergeFailure":null,"unreadReply":true,"foreman":null,"mergedCommit":"14b2b2b","updatedAt":"2026-01-01T10:49:00.000Z","tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[{"attempt":"solo/implementer/1","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:42:00.000Z","endedAt":"2026-01-01T10:47:00.000Z","headCommit":"14b2b2b"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"14b2b2b","ranAt":"2026-01-01T10:47:00.000Z","logPath":"$ROOT/state/projects/t/orders/solo/attempts/implementer-1/test.log"}]}]},{"order":"t/land","slug":"land","title":"The land","state":"merged","reason":null,"ownerAction":null,"hold":null,"allowanceHold":null,"branch":"sf/land","mergeable":false,"queued":false,"waitsFor":[],"merge":null,"linePlace":null,"mergeFailure":null,"unreadReply":true,"foreman":null,"mergedCommit":"01504a9","updatedAt":"2026-01-01T10:40:00.000Z","tasks":[{"n":1,"role":"tester-fixer","state":"passed","attempts":[{"attempt":"land/tester-fixer/1","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:20:00.000Z","endedAt":"2026-01-01T10:28:00.000Z","headCommit":"01504a9"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"01504a9","ranAt":"2026-01-01T10:28:00.000Z","logPath":"$ROOT/state/projects/t/orders/land/attempts/tester-fixer-1/test.log"}]}]},{"order":"t/two","slug":"two","title":"The two","state":"merged","reason":null,"ownerAction":null,"hold":null,"allowanceHold":null,"branch":"sf/two","mergeable":false,"queued":false,"waitsFor":[],"merge":null,"linePlace":null,"mergeFailure":null,"unreadReply":true,"foreman":null,"mergedCommit":"6349700","updatedAt":"2026-01-01T10:14:00.000Z","tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[{"attempt":"two/implementer/1","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:04:00.000Z","endedAt":"2026-01-01T10:08:00.000Z","headCommit":"6349700"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"6349700","ranAt":"2026-01-01T10:08:00.000Z","logPath":"$ROOT/state/projects/t/orders/two/attempts/implementer-1/test.log"}]}]},{"order":"t/one","slug":"one","title":"The one","state":"merged","reason":null,"ownerAction":null,"hold":null,"allowanceHold":null,"branch":"sf/one","mergeable":false,"queued":false,"waitsFor":[],"merge":null,"linePlace":null,"mergeFailure":null,"unreadReply":true,"foreman":null,"mergedCommit":"b9d1127","updatedAt":"2026-01-01T10:12:00.000Z","tasks":[{"n":1,"role":"implementer","state":"passed","attempts":[{"attempt":"one/implementer/1","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:02:00.000Z","endedAt":"2026-01-01T10:08:00.000Z","headCommit":"47bb143"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"47bb143","ranAt":"2026-01-01T10:08:00.000Z","logPath":"$ROOT/state/projects/t/orders/one/attempts/implementer-1/test.log"}]},{"n":2,"role":"implementer","state":"passed","attempts":[{"attempt":"one/implementer/2","terminal":null,"result":"reported","stoppedBy":null,"outcome":"done","summary":null,"changedLines":null,"minutes":30,"startedAt":"2026-01-01T10:08:00.000Z","endedAt":"2026-01-01T10:10:00.000Z","headCommit":"b9d1127"}],"proofs":[{"name":"test","passed":true,"timedOut":false,"commit":"b9d1127","ranAt":"2026-01-01T10:10:00.000Z","logPath":"$ROOT/state/projects/t/orders/one/attempts/implementer-2/test.log"}]}]}],"features":[{"feature":"req","title":"Both things","order":"t/land","linePlace":null,"landed":"01504a9","task":{"n":1,"role":"tester-fixer","state":"passed"},"slices":[{"order":"t/one","landed":"b9d1127"},{"order":"t/two","landed":"6349700"}]}]}]}
```

</details>

<details>
<summary>before timing</summary>

```json
{"timings":[{"id":"req","kind":"feature","title":"Both things","orders":["t/one","t/two","t/land"],"state":"merged","floorMinutes":40,"roles":{"implementer":{"runs":3,"minutes":12,"usage":{"tokens":{"input":121,"cacheRead":2601,"cacheCreation":181,"output":91},"refusedCalls":3,"missingTokenRuns":0,"missingRefusalRuns":0},"sessions":3,"running":0,"unmeasured":0,"cold":{"runs":3,"minutes":12,"usage":{"tokens":{"input":121,"cacheRead":2601,"cacheCreation":181,"output":91},"refusedCalls":3,"missingTokenRuns":0,"missingRefusalRuns":0}},"resumed":{"runs":0,"minutes":0,"usage":{"tokens":null,"refusedCalls":null,"missingTokenRuns":0,"missingRefusalRuns":0}}},"tester-fixer":{"runs":1,"minutes":8,"usage":{"tokens":{"input":12,"cacheRead":902,"cacheCreation":42,"output":22},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0},"sessions":1,"running":0,"unmeasured":0}},"handoffMinutes":23,"gateMinutes":1,"peakWorkers":2,"changedLines":11,"usage":{"tokens":{"input":133,"cacheRead":3503,"cacheCreation":223,"output":113},"refusedCalls":4,"missingTokenRuns":0,"missingRefusalRuns":0,"cacheReadShare":0.908}},{"id":"t/solo","kind":"order","title":"The solo","orders":["t/solo"],"state":"merged","floorMinutes":8,"roles":{"implementer":{"runs":1,"minutes":5,"usage":{"tokens":{"input":13,"cacheRead":903,"cacheCreation":43,"output":23},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0},"sessions":1,"running":0,"unmeasured":0,"cold":{"runs":1,"minutes":5,"usage":{"tokens":{"input":13,"cacheRead":903,"cacheCreation":43,"output":23},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0}},"resumed":{"runs":0,"minutes":0,"usage":{"tokens":null,"refusedCalls":null,"missingTokenRuns":0,"missingRefusalRuns":0}}}},"handoffMinutes":2,"gateMinutes":1,"peakWorkers":1,"changedLines":7,"usage":{"tokens":{"input":13,"cacheRead":903,"cacheCreation":43,"output":23},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0,"cacheReadShare":0.942}},{"id":"t/blocked","kind":"order","title":"The blocked","orders":["t/blocked"],"state":"blocked","floorMinutes":518262.8,"roles":{"implementer":{"runs":1,"minutes":2,"usage":{"tokens":{"input":14,"cacheRead":904,"cacheCreation":44,"output":24},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0},"sessions":1,"running":0,"unmeasured":0,"cold":{"runs":1,"minutes":2,"usage":{"tokens":{"input":14,"cacheRead":904,"cacheCreation":44,"output":24},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0}},"resumed":{"runs":0,"minutes":0,"usage":{"tokens":null,"refusedCalls":null,"missingTokenRuns":0,"missingRefusalRuns":0}}}},"handoffMinutes":518260.8,"gateMinutes":null,"peakWorkers":1,"changedLines":null,"usage":{"tokens":{"input":14,"cacheRead":904,"cacheCreation":44,"output":24},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0,"cacheReadShare":0.94}},{"id":"t/cancelled","kind":"order","title":"The cancelled","orders":["t/cancelled"],"state":"cancelled","floorMinutes":3,"roles":{"planner":{"runs":1,"minutes":1,"usage":{"tokens":{"input":15,"cacheRead":905,"cacheCreation":45,"output":25},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0},"sessions":1,"running":0,"unmeasured":0}},"handoffMinutes":2,"gateMinutes":null,"peakWorkers":1,"changedLines":null,"usage":{"tokens":{"input":15,"cacheRead":905,"cacheCreation":45,"output":25},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0,"cacheReadShare":0.938}},{"id":"t/open","kind":"order","title":"The open","orders":["t/open"],"state":"open","floorMinutes":518257.8,"roles":{"planner":{"runs":1,"minutes":1,"usage":{"tokens":{"input":16,"cacheRead":906,"cacheCreation":46,"output":26},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0},"sessions":1,"running":0,"unmeasured":0}},"handoffMinutes":518256.8,"gateMinutes":null,"peakWorkers":1,"changedLines":null,"usage":{"tokens":{"input":16,"cacheRead":906,"cacheCreation":46,"output":26},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0,"cacheReadShare":0.936}}]}
```

</details>

<details>
<summary>after timing</summary>

```json
{"timings":[{"id":"req","kind":"feature","title":"Both things","orders":["t/one","t/two","t/land"],"state":"merged","floorMinutes":40,"roles":{"implementer":{"runs":3,"minutes":12,"usage":{"tokens":{"input":121,"cacheRead":2601,"cacheCreation":181,"output":91},"refusedCalls":3,"missingTokenRuns":0,"missingRefusalRuns":0},"sessions":3,"running":0,"unmeasured":0,"cold":{"runs":3,"minutes":12,"usage":{"tokens":{"input":121,"cacheRead":2601,"cacheCreation":181,"output":91},"refusedCalls":3,"missingTokenRuns":0,"missingRefusalRuns":0}},"resumed":{"runs":0,"minutes":0,"usage":{"tokens":null,"refusedCalls":null,"missingTokenRuns":0,"missingRefusalRuns":0}}},"tester-fixer":{"runs":1,"minutes":8,"usage":{"tokens":{"input":12,"cacheRead":902,"cacheCreation":42,"output":22},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0},"sessions":1,"running":0,"unmeasured":0}},"handoffMinutes":23,"gateMinutes":1,"peakWorkers":2,"changedLines":11,"usage":{"tokens":{"input":133,"cacheRead":3503,"cacheCreation":223,"output":113},"refusedCalls":4,"missingTokenRuns":0,"missingRefusalRuns":0,"cacheReadShare":0.908}},{"id":"t/solo","kind":"order","title":"The solo","orders":["t/solo"],"state":"merged","floorMinutes":8,"roles":{"implementer":{"runs":1,"minutes":5,"usage":{"tokens":{"input":13,"cacheRead":903,"cacheCreation":43,"output":23},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0},"sessions":1,"running":0,"unmeasured":0,"cold":{"runs":1,"minutes":5,"usage":{"tokens":{"input":13,"cacheRead":903,"cacheCreation":43,"output":23},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0}},"resumed":{"runs":0,"minutes":0,"usage":{"tokens":null,"refusedCalls":null,"missingTokenRuns":0,"missingRefusalRuns":0}}}},"handoffMinutes":2,"gateMinutes":1,"peakWorkers":1,"changedLines":7,"usage":{"tokens":{"input":13,"cacheRead":903,"cacheCreation":43,"output":23},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0,"cacheReadShare":0.942}},{"id":"t/blocked","kind":"order","title":"The blocked","orders":["t/blocked"],"state":"blocked","floorMinutes":518262.8,"roles":{"implementer":{"runs":1,"minutes":2,"usage":{"tokens":{"input":14,"cacheRead":904,"cacheCreation":44,"output":24},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0},"sessions":1,"running":0,"unmeasured":0,"cold":{"runs":1,"minutes":2,"usage":{"tokens":{"input":14,"cacheRead":904,"cacheCreation":44,"output":24},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0}},"resumed":{"runs":0,"minutes":0,"usage":{"tokens":null,"refusedCalls":null,"missingTokenRuns":0,"missingRefusalRuns":0}}}},"handoffMinutes":518260.8,"gateMinutes":null,"peakWorkers":1,"changedLines":null,"usage":{"tokens":{"input":14,"cacheRead":904,"cacheCreation":44,"output":24},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0,"cacheReadShare":0.94}},{"id":"t/cancelled","kind":"order","title":"The cancelled","orders":["t/cancelled"],"state":"cancelled","floorMinutes":3,"roles":{"planner":{"runs":1,"minutes":1,"usage":{"tokens":{"input":15,"cacheRead":905,"cacheCreation":45,"output":25},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0},"sessions":1,"running":0,"unmeasured":0}},"handoffMinutes":2,"gateMinutes":null,"peakWorkers":1,"changedLines":null,"usage":{"tokens":{"input":15,"cacheRead":905,"cacheCreation":45,"output":25},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0,"cacheReadShare":0.938}},{"id":"t/open","kind":"order","title":"The open","orders":["t/open"],"state":"open","floorMinutes":518257.8,"roles":{"planner":{"runs":1,"minutes":1,"usage":{"tokens":{"input":16,"cacheRead":906,"cacheCreation":46,"output":26},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0},"sessions":1,"running":0,"unmeasured":0}},"handoffMinutes":518256.8,"gateMinutes":null,"peakWorkers":1,"changedLines":null,"usage":{"tokens":{"input":16,"cacheRead":906,"cacheCreation":46,"output":26},"refusedCalls":1,"missingTokenRuns":0,"missingRefusalRuns":0,"cacheReadShare":0.936}}]}
```

</details>

## Answer 4: remote compute

A recommendation, not a decision. **No second machine was available and no `hc`, `wt`, `ssh` or model command was
run**, so nothing here shows cross-machine behaviour. Read at commit `1aa6b65`. In this answer the **main machine** is the one that holds state and lands; it is not Answer 2's project home. Paths are as in Answer 1; `hc/` is
`packages/hc/src/`, `contracts/` is `packages/contracts/src/`.

### Recommendation

1. **Change nothing until the [experiment](#the-owners-experiment) has run.**
2. **If it passes its threshold, keep one state-owning main machine and add remote gates only:** the main machine sends the exact
   commit to one other machine, which runs the declared checks and returns their logs; the main machine records the proofs
   and does the fast-forward.
3. **Do not yet add remote workers. Do not run several `sf` machines on shared state.**

Why remote gates first: the database, the repository's refs, the landing authority and the model sign-ins stay on
one machine, and only the check run crosses the network. It is not free: it needs a new runner for checks, a clone
and toolchain on the other machine, and it runs order-written code there.

### The three shapes

| | One main machine, remote workers | One main machine, remote gates (**recommended**, conditional) | Several `sf` machines, shared state |
|---|---|---|---|
| Clones | one per worker machine, plus its worktrees | one bare or scratch clone on the gate machine | a clone and `.factory/` on each, kept equal |
| Toolchains | Node, `git`, `claude`, `hc`, `wt`, `sf`, the project's | Node 24.20.0 at `$HOME/.nvm/...` (hard-coded, `.factory/factory.yaml:47-61`), `git`, and here also real `hc` and `wt`, which the tests run (`packages/sf/test/env.ts:1`, `packages/hc/test/hc.test.ts:1`) | all of everything on each |
| Model sign-ins | on each worker machine | **none** | on each |
| Other secrets | role secrets and `config.yaml` resolved there (`agents/launch.ts:53-68`) | only what `npm ci` needs for its registry; none for this repository's checks was looked for | everything on each |
| Exact commit, outward | base commit to the worker: not built | commit to the gate: not built; `git bundle` works [locally](#transfer-check) | every commit between all clones |
| Results, back | commit(s), transcript, final message, denials, changed lines: all read locally today (`sf/attempt.ts:340-345`) | per check: commit, exit, timed out, log | rows, commits, logs |
| Database writer | the main machine only, so a remote wrapper needs a protocol: it writes the database itself today (`sf/attempt.ts:325-333`) | the main machine only; unchanged | several writers on one SQLite file. "WAL does not work over a network filesystem" (Answer 3) |
| Landing authority | the main machine | the main machine: fast-forward of the proved commit (`sf/merge.ts:283-294`, ADR 0028) | **none single**: each clone has its own `main`, and a fast-forward of one says nothing of the others |
| New work | large: remote runner, worktrees, transcripts, liveness, stop | smallest: replace the `runCheck` call of a merge (`sf/merge.ts:134`) | largest: replace PIDs, file locks, SQLite and local refs |

`sf` has no push, fetch or clone: `git grep -nE '"(fetch|push|clone)"' -- 'packages/*/src'` found nothing, and
`git grep -niwE 'ssh|remote|hostname' -- 'packages/*/src'` found nothing. Both "not built" cells rest on that.

### What assumes one machine

| Assumption | Where | With a second machine |
|---|---|---|
| Liveness by PID and `/bin/ps` start time | `sf/db.ts:2079-2124`; merges, test line, attempt starters, lead and foreman runs | another machine's live process reads as dead |
| Dead merges are restarted, lost attempts settled, from that test | `sf/reconcile.ts:30-37`, `:108-167` | inference: on shared state, machine B would restart A's running merge |
| Locks are SQLite files | `sf/db.ts:1972-1993`; `repoLockPath`, `sf/test-line.ts:12-14`; `wake.lock`, `merge.lock`, `check.lock` | they exclude nothing across machines that do not share the file system |
| A check is a local process group, signalled by id | `sf/checks.ts` (`runCheck`), `sf/test-line.ts:20-33`, `sf/reconcile.ts:59-67` | killing a local `ssh` client is not shown to end the remote group |
| The shim holds this machine's Node, `sf` and state paths | `sf/start.ts:74-96` | each machine needs its own |
| `hc` is asked to run `[<state>/bin/sf, "attempt", <runDir>]` in a local `cwd`; labels hold the state and repository paths | `sf/start.ts:367-390` | all paths must exist on the executing machine |
| `attempt.json` holds absolute `repo`, `worktree`, `argv` and `transcriptPath` | `sf/start.ts:340-364` | the wrapper and `sf check` read it locally (`sf/check.ts:16`) |
| The transcript is under this machine's Claude directory, named from the worktree's real path | `agents/claude-code.ts:150-159` | report, usage and resume read that file (`sf/attempt.ts:340`, `sf/session.ts:48-57`) |
| `proofs.logPath` is a local path | `sf/merge.ts:130-136` | a remote log must be copied home before the proof is recorded |

### `hc` across machines

Only `hc/index.ts`, `contracts/hc.ts` and `spikes/hc-driver/` were used. "Read" means the source says so; the
spike's tests were **not rerun**, and they are local.

| Interface | What is shown | Across machines |
|---|---|---|
| Default transport is the child process `hc connect`, JSON-RPC lines on stdio | read, `hc/index.ts:24` | **unverified** |
| `createHcDriver({ command, env })` can replace it | read, `hc/index.ts:17-26`. No `sf` call site passes either: all are `createHcDriver()` | **unverified**; an override such as `ssh host hc connect` is a guess, and `sf` could not select it without a change |
| `HC_SESSION` selects another session | a comment, `hc/index.ts:19`; the `sf` tests set it, `packages/sf/test/env.ts:22` | **unverified** |
| `terminal.run`, `list`, `get`, `read`, `kill`, `events.subscribe` | used by the driver; exercised by `spikes/hc-driver/test/` and `packages/hc/test/hc.test.ts` | **unverified** |
| A call is never retried; after `disconnected` the terminal may exist | read, `hc/index.ts:92`, `contracts/hc.ts:45` | link loss **unverified** |
| A subscription reconnects and starts with a snapshot | read, `hc/index.ts` `subscribe` | **unverified** over a lost link |
| Terminals outlive the client | a test kills a local client and expects `live` (`spikes/hc-driver/test/hc.test.ts:199-210`) | **unverified** for a dropped `ssh` |

Remote gates as recommended do not need remote `hc` for `sf` itself; only the tests on the gate machine use `hc`.

To resolve them, the owner can run this on a spare machine or scratch account (`owner@B`). None of it was run.

```
rpc() { (printf '%s\n' "$1"; sleep 5) | ssh -T owner@B 'HC_SESSION=sf-remote-test hc connect'; }
# 1 transport and session: the list is empty, and `HC_SESSION=sf-remote-other` does not show the terminal of 2
rpc '{"jsonrpc":"2.0","id":1,"method":"terminal.list","params":{"labels":{},"all":true}}'
# 2 run (the client leaves after 5 s), then 1 again: the terminal should still be live
rpc '{"jsonrpc":"2.0","id":2,"method":"terminal.run","params":{"name":"sf-remote-test","cwd":"/tmp","labels":{"t":"1"},"argv":["/bin/sleep","600"],"env":{},"no_parent":true,"no_notify":true}}'
# 3 events: a snapshot, then repeat while cutting the network of B
rpc '{"jsonrpc":"2.0","id":3,"method":"events.subscribe","params":{"labels":{"t":"1"}}}'
# 4 clean up with the address that 2 returned
rpc '{"jsonrpc":"2.0","id":4,"method":"terminal.kill","params":{"terminal":"<address>"}}'
# 5 does ending the ssh client end a remote command? Cut with ^C, and again by dropping the network
ssh -T owner@B 'sleep 600'      # then: ssh owner@B 'pgrep -fl "sleep 600"'
```

A non-login `ssh` shell may not have `hc` on `PATH`; use its absolute path then.

### Disconnects

"Today" is read from code. "Needed" is a design requirement, not tested behaviour.

| During | Remote workers | Remote gates | Shared state |
|---|---|---|---|
| **A worker** | Today, `reconcile` asks one `hc` for the live attempts (`sf/reconcile.ts:114-118`). If that call fails, it throws and settles nothing. If it succeeds without the remote terminal, the attempt is settled lost while the agent may still run (inference). A stop cannot end it (`sf/reconcile.ts:86-93` returns unsettled) and local PID signals miss it. Needed: a remote run id, a heartbeat, "unknown" distinct from "lost", and a fence that rejects a late result | unaffected: workers are local | another machine may settle or restart it (PID test above) |
| **A check** | `sf check` and the attempt-end checks run where the worktree is; their proofs must reach the main machine | Needed: a run id; the group and result kept on the gate machine; a proof only from a complete result naming the commit; the turn held until the remote group is confirmed ended, as ADR 0050 does locally. A broken link must not count as a failed check | same as a local check, but no other machine can see or stop it |
| **A merge** | unaffected if the main machine runs the gate | Today **any** error thrown in `mergeRun` blocks the order with a "fix" step (`sf/merge.ts:372-377`), so a network drop would. Nothing half-lands: the fast-forward is local and follows all checks (`sf/merge.ts:272-294`). If the merge process dies it is started once more (`sf/db.ts:2297-2312`). Needed: a retry or a distinct "gate unreachable" state, and re-attachment to the run by id | two targets can diverge, and proofs and `merged` rows can name commits another clone lacks |

### Less contention, a shorter gate and more throughput are different

- **Less contention:** the gate machine no longer competes with the workers. It may shorten workers' and gates'
  times. Fewer workers (`limits.workers: 4`, `.factory/factory.yaml:32-34`) is a way to get some of this with no
  second machine.
- **A shorter gate:** the time a merge holds its turn falls, counting transfer and log return.
- **Higher throughput:** a project's final landings and verifier checks take turns, one at a time
  (`sf/test-line.ts`, ADR 0050, `sf/merge.ts:319-323`, `sf/check.ts:40-43`). Moving a check does not change that.
  Landings per hour rise only if the turn gets shorter **and** landings were waiting for turns. A second gate
  machine does not let two commits of one project be proved at once: each lands on the one before. Two projects
  have separate lines and could use two machines.

### What the recorded numbers say, and do not

From `spikes/sf-tests/REPORT.md`, "Script output", "Runs (44)" (around line 712) and the four later runs in step 5's
"Model" (around line 570). They are `duration_ms` of merge `test.log` files, not measurements of this spike.

| Figure | Value | Caveat |
|---|---|---|
| Sum of package times, the four newest runs (`a2c9c5e`, `ff4d219`, `5c96a60`, `6432197`) | 312 to 366 s; `ff4d219` had 10 failures | tests only: no `npm ci`, typecheck, rebase or npm start-up |
| Same test count, different time | 394 tests: `@sf/sf` 209 to 399 s; 387 tests: 322 to 536 s (one run had a cancelled test) | different commits; load not recorded (step 1, finding 5) |
| Load on that Mac during the step 3 timing runs | 6 to 91 on 12 CPUs (line 244) | from other sessions, not from the merge runs above |

- These are **one Mac and an older tree**: `merge.test.ts` has since been split (`packages/sf/test/merge-2.test.ts`,
  `merge-3.test.ts`), so do not take 312 to 366 s as today's gate time.
- Inference only: at about 6 minutes a turn, one project's line could pass at most about 10 landings an hour. It
  says nothing on whether it ever had that many waiting.
- No `sf timing --json` records were given, and live state was not read. Nothing here estimates remote speed.

### The owner's experiment

Same commit, same commands, three conditions: **A-idle** (the main machine, no workers), **A-loaded** (the main machine at its
normal four workers), **B** (the other machine, idle). Run 10 of each, rotating the order. At the recorded 6 minutes
that is about 3 hours of checks; longer under load. These runs stay outside the test line, so they slow real merges
on A. The `git` round trip was tried locally; the rest was not run.

```
# on A, once
T=$(mktemp -d); C=<full commit id on main>
git clone -q --no-hardlinks <repo> $T/src && git -C $T/src checkout -q --detach $C
git -C $T/src bundle create $T/c.bundle HEAD
time scp $T/c.bundle owner@B:sf-exp.bundle                      # transfer, record it

# on A and on B, for each run; F=$HOME/sf-exp.bundle on B, F=$T/c.bundle on A; C as above
W=$(mktemp -d); git clone -q "$F" $W/r && cd $W/r && git checkout -q --detach "$C"
git rev-parse HEAD                                              # must equal $C
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH" SF_STATE_DIR=$W/s SF_CONFIG_DIR=$W/c HC_SESSION=sf-exp
unset SF_WORKER
for step in "npm ci" "npm run typecheck" "npm test"; do
  uptime; /usr/bin/time -p sh -c "$step" > "$W/${step// /-}.log" 2>&1; echo "$step exit=$?"; uptime
done
echo "$W"                                                       # then on A, for a B run: time scp 'owner@B:<W>/*.log' .
```

**Record** for each run: condition, commit, seconds for transfer, install, typecheck, test and log return, exit,
test/pass/fail/cancelled counts, load before and after, `sysctl -n hw.ncpu`, Node version. In normal use, also
record how long merges waited: `grep 'after waiting' <order>/merge.log` (`sf/merge.ts:332`), and the "final gate"
and "handoffs" lines of `sf timing`.

**Recommend remote gates only if all hold** (the thresholds are this report's proposal):

- median B total, with transfer and return, is at most 0.7 × median A-loaded;
- B passes all 10, or every failure also happens on A;
- merges do wait for turns, or the gate is a large share of orders' time.

**What would change the recommendation:**

| Result | Then |
|---|---|
| A-idle ≈ A-loaded | contention is not the problem; a second machine helps only if it is faster per run |
| A-loaded ≫ A-idle, but B ≈ A-loaded | B is too slow; try fewer workers |
| B fast, but merges never wait and the gate is a small share | keep one machine |
| Gates are fine and worker time or load dominates | look at remote workers, after the `hc` commands above pass; allowance limits (ADR 0059) are not lifted by more machines |
| Several owners or a main machine that cannot stay on | reopen multiple machines, as a service that owns the database, not as a shared file |

### Transfer check

In the scratch directory, a clone of this worktree at `1aa6b65` was bundled (`git bundle create c.bundle HEAD`,
2,141,896 bytes) and cloned again:

```
want 1aa6b65ee1f40153082a70684079f960e399131c
got  1aa6b65ee1f40153082a70684079f960e399131c
```

### Not verified

- Anything across two machines: `ssh`, `hc` over it, disconnects, remote process groups, clock differences.
- Whether the checks pass on a second machine; what `hc` and `wt` versions they need; any gate or worker speed there.
- Whether `hc` or `wt` has remote features of its own; their source and help were not read.
- The inferences marked above, and the experiment's commands other than the local bundle round trip.

## Answer 5: releases, upgrades and self-hosting

A recommendation, not adopted. No release, tag or upgrade was made, and nothing was published. Short paths are as above.

### What runs which code today

| Step | Evidence | Effect of changing the checkout's files |
|---|---|---|
| `<state>/bin/sf` is a shell script: `exec <node> <path of main.ts>`, the path taken from the running module | `writeShim`, `sf/start.ts:74-96` | the next call reads the files then on disk |
| It is written only when an attempt is launched (`sf start`, or a wake that starts a task) | `sf/start.ts:365`, `sf/wake.ts:147` | another checkout or release is not in use until a launch from it. Any process still on an older path can write the shim back |
| Detached `wake-run`, `merge-run`, `curate-run`, `lead-run` start `main.ts` next to the running `detach.ts`, not the shim | `sf/detach.ts:12-27` | a child of an old process reads the new files at the same path; at a new path it stays on the old release |
| `pi` extensions are loaded from disk at each `pi` run; dashboard pages are read at each request | `sf/pi.ts:14`, `sf/lead-pi.ts:15`, `sf/curator-pi.ts:16`, `sf/dashboard-server.ts:41-58` | an old `wake-run` or dashboard serves or loads new files beside its old code |
| All imports are static (`grep -rn "await import(" packages/*/src` found nothing) | | a running process keeps the modules it loaded |
| The roster mod calls `<state>/bin/sf roster --json` from a timer; `roster` opens every project's database for writing | `herdr-app/mods/sf-roster/main.js:9-12`, `:50-75`; `sf/main.ts:53-68` | new code can run within seconds of a change, with no owner command |
| The driver skill calls the `sf` on `PATH` | `skills/sf-driver/wait.mjs:29` | follows whatever `PATH` names |

A merge lands with `wt step push` (`wt/index.ts:253-255`). That the main checkout's files then change was **not verified
here** (`wt` was not run); the [worktrunk documentation](https://docs.rs/crate/worktrunk/0.57.0/source/docs/static/step.md)
says that it updates a checked-out target. Nothing in the landing path runs `npm ci` in the main checkout (the `install`
check runs in the order's worktree, `.factory/factory.yaml`, `sf/merge.ts:276-277`), so a landing with a new dependency
would leave the running `sf` unable to import it (an inference).

A path run through a symlink is recorded as its target, so a `current` link would give each process and shim a fixed
release (a synthetic script, not `sf`):

```
$ ln -s releases/a current; node current/main.ts     # prints its own import.meta.url path
releases/a/main.ts
```

### The schema: observed

`openDb` migrates in one transaction and refuses a newer version (`sf/db.ts:382-401`); `openDbForReading` refuses any
other version (`:3171-3182`). Both check **only when they open**.

`node spikes/project-home/restore-drill.ts schema` builds throwaway databases from the exported `migrations` and calls
the real `openDb` and `openDbForReading`. "Newer" and "older code" are **simulated** by raising the stored version, or by
adding to or cutting the exported list; no second release was run. Output under Node 24.20.0 (26.14.0 gave the same
lines apart from the version):

```
node v24.20.0; schema version of this code: 33
older, each of versions 1 to 32: read-only refused and left it as it was; writable upgraded it, kept the order and took a write
newer (simulated: stored version set to 34):
  openDb: $ROOT/newer.sqlite has schema version 34, newer than this sf
  openDbForReading: $ROOT/newer.sqlite has schema version 34, not 33; run `sf reconcile` with this sf first
failed migration (two real ones pending, then a bad one): no such table: no_such_table; version still 31, schema and rows unchanged
older connection held across a simulated upgrade: its write was ACCEPTED at stored version 34
the same code opening again: $ROOT/shared.sqlite has schema version 34, newer than this sf
rollback after new writes (upgrade simulated): older code on the live file: $ROOT/live.sqlite has schema version 34, newer than this sf
restoring the recovery point: older code opens it; equal to the snapshot; rows lost: 3 (events, orders, outbox), all written after it
PASS
```

Limits: the upgraded database held one order, so no migration was tried on real or large data; the failure was an
injected SQL error, not a kill or a full disk; `useWal` runs before the transaction (`sf/db.ts:390-391`), so a failed
upgrade of a non-WAL file would still change its journal mode (from the code). The read path's advice for a **newer**
database, "run `sf reconcile` with this sf first", cannot work.

### Upgrade risks while work runs

| Risk | Basis |
|---|---|
| **Any new-code command that opens a database for writing upgrades it at once.** Looking up an order does (`sf/state.ts:58-67`, `:77-84`); `roster` and `reconcile` open all of them. A read-only open never migrates: it requires the exact schema. No step drains work or saves a recovery point | code |
| **An attempt that ends after an upgrade cannot record its result.** The wrapper keeps its old code and opens the database again at the end (`sf/attempt.ts:364`), where old code refuses a newer one. Its report is then not recorded or committed by it; a later reconcile would settle it as lost (`sf/reconcile.ts:108-160`) | refusal observed (simulated); the rest inferred from code |
| **A merge or wake that was running keeps writing with old SQL.** `merge-run` holds one connection through the whole gate (`sf/merge.ts:311-386`), `wake-run` through the foreman run (`sf/wake.ts:224-308`), `sf check` through the checks (`sf/check.ts:28-72`) | accepted write observed (simulated, additive column). A migration that drops or changes a column was not tried |
| Mixed versions across one handover: an old process writes `attempt.json` and the shim, a new wrapper reads them; an old `wake-run` loads a new `foreman.ts` that may upgrade the database under it | table above; inferred |
| One upgrade does not cover every project: databases upgrade one by one, and reports name the ones left behind (`sf/state.ts:30-45`) | code |
| `sf onboard` already refuses a newer database (`sf/onboard.ts:140`) | code |

Schema changes are frequent now: `git log -G'^  `(CREATE|ALTER|DROP|UPDATE|INSERT)' -- packages/sf/src/db.ts` lists 33
commits, in a history of 467 commits dated 2026-12-25 to 2026-12-27.

### Source and artifact

| | Annotated Git tag, shipped as `git archive` | `npm pack` of the workspaces | Published packages |
|---|---|---|---|
| Runs under Node | yes by layout: `@sf/*` are links out of `node_modules` | **no**: Node refuses `.ts` under `node_modules` | no, the same |
| `sf` command | a launcher to write | none: no `bin`, `main.ts` has no `#!` | would need both |
| Pinned dependencies | the committed lockfile with `npm ci` | tarballs carry no lockfile; ranges are resolved at install | the same |
| `.nvmrc`, `skills/`, `herdr-app/` | included | **absent**; `onboard-preflight.ts:104` reads `../../../.nvmrc`, which resolves to `node_modules/.nvmrc` | absent |
| Versions | the tag | all seven are `0.0.0` and `private`; the root has no version and `npm pack` rejects it | a release process for seven, and control of the `@sf` scope (not checked) |

Commands and output, all in a scratch directory with a new `HOME`, cache and empty npm and Git user configuration,
lifecycle scripts off (`npm_config_ignore_scripts=true`), from commit `5121ddc` with Node 24.20.0:

```
$ git archive --format=tar -o src.tar HEAD        # 4,485,120 bytes, 521 files
    1 .ai-memory.toml   31 .factory/   1 .gitattributes   1 .gitignore   1 .nvmrc   1 AGENTS.md   77 docs/
   26 herdr-app/   1 package-lock.json   1 package.json   280 packages/   1 README.md   4 skills/   220 spikes/
    1 tsconfig.base.json
$ npm pack --workspaces --include-workspace-root --dry-run
npm error Invalid package, must have name and version
$ npm pack --workspaces --dry-run --json          # name, files, unpacked bytes, test files
@sf/agents 19 98700 10        @sf/contracts 10 19723 1     @sf/definition 51 191069 17 (with schemas/)
@sf/hc 7 24902 4              @sf/journal 9 11218 3        @sf/sf 126 1468488 63 (with assets/)     @sf/wt 4 30010 1
$ (unpacked archive) npm ci --omit=dev            # added 13 packages; node_modules 4124 KB
node_modules/@sf/sf -> ../../packages/sf          # and so for all seven
node_modules: @sf ajv fast-deep-equal fast-uri json-schema-traverse require-from-string yaml
$ npm install --offline sf-sf-0.0.0.tgz           # alone, empty cache
npm error request to https://registry.npmjs.org/@sf%2fagents failed: cache mode is 'only-if-cached' ...
$ npm install --omit=dev --@sf:registry=http://127.0.0.1:9 *.tgz     # all seven: added 13 packages
$ find node_modules/@sf -type l | wc -l           # 0: real folders under node_modules
$ ls -a node_modules/.bin                         # yaml only
# synthetic packages, not sf: the same kind of .ts file, linked from outside node_modules, then inside it
demo2 (link): 2
demo (inside): Error [ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING]
```

Do not install one `@sf/*` tarball by itself: npm asks the public registry for the other names, which this project does
not publish.

### Recommendation: an annotated tag, installed without a checkout

- **Source:** an annotated tag `vX.Y.Z` on a commit of the default branch that passed the full gate.
- **Artifact:** `git archive` of the tag, with its SHA-256 and a small release file: tag, commit, schema version, Node
  version, tool versions tested. Add `export-ignore` to `.gitattributes` so that it leaves out `.factory/`, `spikes/`,
  tests, `docs/adr`, `AGENTS.md` and `.ai-memory.toml` (proposed; today they are all in it).
- **Install:** unpack to a new `<install>/releases/vX.Y.Z/`, run `npm ci --omit=dev --ignore-scripts` there with the
  Node of `.nvmrc`, and never edit it. Whether all 13 packages work without their scripts was not smoke tested.

```
releases/vX.Y.Z/
  .nvmrc  package.json  package-lock.json  RELEASE.json
  node_modules/                 production only; @sf/* are links into packages/
  packages/*/package.json, src/
  packages/definition/schemas/  packages/sf/assets/
  herdr-app/  skills/  docs/ONBOARDING.md  README.md
current -> releases/vX.Y.Z      and a launcher `sf`: exec <node> <install>/current/packages/sf/src/main.ts "$@"
```

`herdr-app/install.sh` and the copy of `skills/sf-driver` into `~/.claude/skills` (`README.md:135-136`) **copy** files,
so both are repeated at each switch, up and down. One behaviour changes: the dashboard gives the key `sf` to the folder
it runs from (`sf/dashboard-data.ts:21`, `:38`), which would be the release and not the `sf` project's checkout.

**Not smoke tested:** any `sf` command, the dashboard, the `pi` extensions, the shim with `hc`, onboarding and the mods,
from an archive or an install. The rules of this spike allow only the worktree's CLI.

### Switching and rolling back

Observed safeguards, all of them: a migration is one transaction; code refuses a newer database when it opens it; a
report refuses an older one. **Everything below is proposed**, and `sf upgrade`, the pause and `sf backup` do not exist.

| Step | Proposed safeguard |
|---|---|
| Check | the new release's schema version against every database; its Node and tool versions; disk space |
| Stop writers | the pause of Answer 3; refuse while an attempt, merge, wake, foreman, curator or lead runs; stop the dashboard and the mods' polling. Waiting is better than stopping work |
| Exclude old code | a lock or stored minimum version that each **write** checks, not only the open: the drill's old connection wrote after the upgrade |
| Recovery point | an online snapshot of every database, verified by opening a copy with the old release, plus `config.yaml` and the Git ref of each repository (Answer 3). Refuse to upgrade without it |
| Switch | move `current`; `sf upgrade` migrates every database, **rewrites the shim** (today only a launch does) and reports each one; reinstall mods and skill |
| Failed upgrade | that database is unchanged (observed). Others may already be upgraded: restore them from the recovery point, move `current` back, rewrite the shim, stay paused |
| Verify, resume | versions of all databases, `sf timing --json`, then lift the pause |

**Moving `current` back restores no state.**

- No schema change and no new writes: moving the link back is enough for the database.
- Schema changed: the old release refuses (observed). Restore the recovery point.
- New writes since the upgrade: restoring **loses exactly those writes** (observed: the three rows of one new order).
  It also does not undo what the world did meanwhile: commits and merges stay on the default branch, branches,
  worktrees, `hc` terminals, transcripts and spent allowance remain, and the restored records may repeat work (Answer 3,
  "What the first `sf roster` of a restored copy would do"). Export the orders, replies and merges made since, pause, and
  reconcile them by hand. Prefer a fixed newer release where the state is sound.
- Same schema, new writes: the version check lets the old release open them. Whether it understands new kinds, states or
  JSON payloads is not checked anywhere; a release should say the oldest release that may read its writes.

### Self-hosting: a release, or `main`

| | Run a release; the checkout is only work | Run the `main` checkout (today's documented setup, `README.md`, `docs/ONBOARDING.md:29-32`) |
|---|---|---|
| A landed fix to `sf` | waits for a tag, an install and a drain | in effect at the next invocation |
| A landed bug | cannot touch the running factory until chosen; go back by the link | can stop the factory that would repair it; the merge gate's tests reduce, not remove, this |
| A landed migration | at a chosen, quiet moment, with a recovery point | on the next command, under running attempts, with no recovery point |
| A new dependency | installed with the release | needs a manual `npm ci` (inferred above) |
| Versions in one handover | each process tree stays on the release it started from, but see the shim above | old processes, new files at one path |
| Cost | the release tooling above, two copies, tags, and drain time for each upgrade | none to set up; the risk is paid when it goes wrong |

**Recommendation (not adopted):** self-host on a release, keep the checkout only as work, and make a release cheap (one
command that tags, installs and switches a drained factory, so that one release can carry several landings). It is worth it mainly because of the schema: it changes
often, and the version check guards the next open, not work already running. Until then, the cheap precaution is to
snapshot the databases and let a `db.ts` migration land only while nothing else runs (nothing enforces this today).

### Not verified

- A real upgrade between two releases; migrations on real data; destructive migrations under an old connection.
- The attempt-end, mixed-version and missing-dependency consequences marked as inferred; nothing was run with `hc` or `wt`.
- Any smoke test of an installed release; `npm ci` with lifecycle scripts on; how `pi` loads extensions under
  `node_modules` (not reached by the recommended layout).
- Whether `.factory/` or user-config schemas of a newer release stay readable by an older one.

## Answer 5: work and personal

A recommendation, not adopted. Taken as given: two installations of the same released code, likely on different
machines, sharing no project material. Short paths are as above. No owner config, sign-in, state, `hc` session or
memory was read, so nothing here says what is on this machine today. The probe calls exported functions with synthetic
accounts and paths:

```
node spikes/project-home/restore-drill.ts admission
```

### Recommendation

1. **One machine for each side.** Where one machine must serve both, one operating-system user for each side. Separate
   `sf` directories alone are not the boundary.
2. **In each installation, an admission guard:** only that side's accounts, and a tree `/` that allows nothing beside
   that side's trees. This needs no code. Put a parent folder of the repositories in the tree, so that sibling worktrees
   are inside it.
3. **Only a release artifact crosses, from personal to work:** signed, verified against a key the work side pinned once.
4. **A compute machine belongs to exactly one side,** by its sign-ins, keys and secrets.

### What each side holds

Each side has its own copy of every row. Nothing in a row is copied or synced to the other.

| | Work side | Personal side |
|---|---|---|
| Projects | work repositories, their `sf/*` branches and worktrees | personal repositories, `software-factories` among them |
| Declarations | work `.factory/` or project homes (Answer 2) | personal ones |
| Accounts | `config.yaml` with work accounts, trees, secret names | the same, personal |
| Sign-ins | work Claude folder, `pi` sign-in, secret values, Git and SSH identity | personal ones; the release signing key |
| State | `SF_STATE_DIR`: databases, orders, requests, shim, `pi-agent`, allowance records | its own |
| Memory and transcripts | its own `ai-memory` data, Claude `projects/` | its own |
| Terminals | its own `hc` sessions | its own |
| Backups and restores | work storage; restored and drilled on work machines only | personal storage |
| Compute | work machines | personal machines |
| Code from the other side | a verified release artifact and its public key | **none** |

A work backup holds work databases, `config.yaml` and repository bundles (Answer 3), so it is work material in full.

### One machine: where the two sides meet

| Place | Basis | What crosses |
|---|---|---|
| `~/.claude.json`, `~/.claude` | used unless the account sets `CLAUDE_CONFIG_DIR` (`agents/claude-code.ts:147`, `:192`) | the trust list is keyed by repository path, and transcripts are in `projects/`. Other contents of the file were not read |
| `pi` sign-in | `sf/pi.ts:49-58` links `$HOME/.pi/agent/auth.json`; no account enters. `spawnPi` passes only `HOME`, `USER`, `TMPDIR`, `LANG`, `PATH` and the run's context (`:76-83`), so no variable of the caller's moves the sign-in | one login for both sides' foreman, curator and lead. A link that exists is kept (`:54-55`) |
| `ai-memory` | `sf/memory.ts:29-50` sends the page of a merged order, with its goal, the owner's replies, attempt summaries and refused calls (`:53-105`), for a repository with `.ai-memory.toml`. Workers also send hook events (`.factory/hooks/memory/hooks.json`) | one server and data folder for the machine; only the repository's marker names the workspace (ADR 0029). A work repository whose marker says `personal` writes there |
| `hc` session | the shim exports `SF_STATE_DIR` and `SF_CONFIG_DIR`, **not** `HC_SESSION` (`sf/start.ts:74-96`); the driver uses the ambient environment (`hc/index.ts:20-25`) | terminal labels carry the repository path, order, branch and title (`sf/start.ts:373-385`) |
| State directory | default under `HOME` (`journal/paths.ts:9`); `roster` and `reconcile` open every database in it (`sf/main.ts:53-68`) | one roster and dashboard over both sides |
| Inherited environment | `launchEnvironment` removes only `ANTHROPIC_*` and `CLAUDE*` (`agents/launch.ts:39-68`) | probe: a worker kept `PI_CODING_AGENT_DIR`, `HC_SESSION`, `GH_TOKEN`, `SSH_AUTH_SOCK` |

### The account rule today, and the gap

`checkAccount` (`def/account.ts:16-29`) takes the longest tree that holds the resolved directory. ADR 0022: "Outside
all trees, any account may run", and "`sf` cannot tell whose login a directory really holds". Probe output:

```
two trees, two accounts (one config for both sides):
  acme-work    work/repo                ADMITTED
  me-personal  work/repo                refused: account "me-personal" may not run in $ROOT/work/repo; $ROOT/work allows: acme-work
  acme-work    personal/repo            refused: account "acme-work" may not run in $ROOT/personal/repo; $ROOT/personal allows: me-personal
  me-personal  work/link-to-personal    ADMITTED
  me-personal  elsewhere/repo           ADMITTED
  acme-work    elsewhere/repo           ADMITTED
work installation: only the work account, no trees:
  me-personal  personal/repo            refused: account "me-personal" is not in the user config
  acme-work    personal/repo            ADMITTED
work installation with a tree / that allows nothing, and the work tree:
  acme-work    work/repo                ADMITTED
  acme-work    work/repo.sf-order       ADMITTED
  acme-work    personal/repo            refused: account "acme-work" may not run in $ROOT/personal/repo; / allows: 
  acme-work    elsewhere/repo           refused: account "acme-work" may not run in $ROOT/elsewhere/repo; / allows: 
  acme-work    work/link-to-personal    refused: account "acme-work" may not run in $ROOT/personal/repo; / allows: 
  acme-work    work/copy-of-personal    ADMITTED
the same, with the tree set to the repository instead of its parent:
  acme-work    work/repo                ADMITTED
  acme-work    work/repo.sf-order       refused: account "acme-work" may not run in $ROOT/work/repo.sf-order; / allows: 
an account is a name: the work account pointed at the personal sign-in folder:
  acme-work    work/repo                ADMITTED
launchEnvironment, which every attempt calls again:
  in personal/repo: throws
  in work/repo, still the inherited value: PI_CODING_AGENT_DIR, HC_SESSION, GH_TOKEN, SSH_AUTH_SOCK
  CLAUDE_CONFIG_DIR: $ROOT/signin-a
where pi's sign-in and the default state come from:
  agentDir(state) links auth.json to $ROOT/home/.pi/agent/auth.json; it takes no account
  statePaths({ HOME }).top = $ROOT/home/.local/state/software-factories
```

- So the gap is real: an account is allowed anywhere outside every tree. Removing the other side's account is not enough,
  because the repository's own `factory.yaml` names the account and can name the one that is there.
- The `/` tree closes it with today's code and schema. `docs/ONBOARDING.md:15-23` shows the other direction only (a tree
  that keeps a personal sign-in out of a work folder).
- It was shown on the functions, not through an `sf` command: loading a definition from disk runs `wt`
  (`def/load.ts:56`, `def/sources.ts:19-26`), which this spike may not run.

### `pi` does not use the factory's account

Report B2 of `spikes/open-factory-spec/REPORT.md:274` says so, and `sf/pi.ts` confirms it. The account check still
gates the repository: the foreman, curator and lead load the factory first (`sf/wake.ts:37`, `sf/curate.ts:24`,
`sf/lead-run.ts:19`), so a repository that is not admitted gets no run. An admitted one is run on whatever
`$HOME/.pi/agent/auth.json` holds:

| Run | What goes to that sign-in's provider |
|---|---|
| curator | runs in the repository with read and search tools (`sf/curator-pi.ts:14`, `:64-70`): **source code**, the request, guidance |
| foreman | the order's goal and history (`sf/wake.ts:25-60`) |
| lead | the queue it orders (`sf/lead-pi.ts:40-70`) |

With one `HOME` for both sides, a work repository's code can go to a personal provider login, or the reverse, while
every account check passes. A separate OS user for each side avoids it today; a separate `HOME` would too, only if every
process, `hc` terminals included, had it (not verified). Proposed: let the account name the `pi`
sign-in folder, and refuse a `pi` run whose account names none.

### Full profiles, or an installation boundary with a guard

| | Own machine (**recommended**) | Own OS user on one machine | Own `HOME`, `SF_STATE_DIR`, `SF_CONFIG_DIR`, `HC_SESSION` in one user | Admission guard only |
|---|---|---|---|---|
| Claude, `pi`, Git, SSH, Keychain | separate | separate by the user's home and keychain (not tested) | `HOME` moves files; keychain and inherited variables stay | shared |
| `ai-memory`, `hc` | separate | separate data; a port clash between two servers was not checked | must be set for each; one forgotten variable joins them | shared |
| Process of one side reading the other's files | cannot | stopped by file permissions | can | can |
| Cost | a second machine, likely there already | two logins, two installs | a launcher | a few config lines |

The table is reasoning from the rows above; no profile was set up. The variables are a convenience that a shell without them undoes: every default falls back under `HOME`. Use the guard
**inside** a full profile, to catch a repository cloned on the wrong side.

### Where a wrong side is refused

| Command or step | Today | Proposed |
|---|---|---|
| `sf onboard` | refuses an account that may not run in the repository (`sf/onboard-preflight.ts:284-302`) | also refuse without the `/` tree once the installation declares a side |
| `order`, `curate new`, `curate hand-in`, `start`, `retire-task`, `merge`, `move-state`, `outbox --repo` | `loadFactory` checks the declared account on the main checkout (`sf/start.ts:124-136`), before `order` writes anything | also require the repository in `factories`, the list that onboarding already writes, so that a stray copy is refused |
| foreman, curator, lead | the same, before `pi` | also the account's `pi` sign-in |
| worker launch | checked again on the worktree (`sf/start.ts:280`), and by `launchEnvironment` in the terminal (`sf/attempt.ts:95-96`) with the config as it is then | the same guard in both |
| merge | checked again on the worktree (`sf/merge.ts:83`, `:274`) | unchanged |
| usage read | `agents/claude-usage.ts:30`, `sf/allowance.ts:59` | unchanged |
| `say`, `curate answer`, `hold`, `release`, `cancel` | no check of their own. `say` stores the text before any wake checks (`sf/order.ts:50-68`) | check before storing text |
| `roster`, `reconcile`, `timing`, dashboard | read every database; a factory that fails to load is skipped for allowance (`sf/roster.ts:19-23`) | warn about a repository that is no longer admitted |

A side is not inferred well from anything `sf` sees:

- **Remote address:** a repository may have none or several, anyone with the clone can change it, and `sf` reads none
  (Answer 4's search). A list of allowed hosts could add a warning, not proof.
- **Path:** symbolic links are resolved, but a copy or clone placed in the tree is admitted (probe,
  `copy-of-personal`).
- **Login folder:** the account is a name and a folder. Which person or organization is signed in there is unknown to
  `sf`, and the probe's relabelled folder was admitted. The owner has to check it at setup; how a harness reports its
  identity was not checked.

### How releases reach the work side

The artifact is the one recommended above: `git archive` of an annotated tag with `RELEASE.json`. The work side gets
**files, never the repository**: no checkout, no access to the personal Git host, account, state or memory.

| Step | Where | What |
|---|---|---|
| Build | personal | archive the tag, with the proposed `export-ignore`. It matters here: today's archive holds `.factory/`, `.ai-memory.toml` and `spikes/` |
| Approve and sign | personal | the owner signs `RELEASE.json`, which holds tag, commit, schema version and the archive's SHA-256, with a key used only for releases |
| Publish | neutral | a place that holds only artifacts and needs no access to the source, or a transfer the employer allows. Publishing anywhere public is the owner's decision |
| Pin, once | work | the public key in an allowed-signers file, carried separately from the artifacts |
| Verify | work | the signature, then the SHA-256. Refuse an older version than the installed one |
| Approve and install | work | whoever the employer lets install software, after seeing version, hash and signer. Then `npm ci` from the work side's registry, against the lockfile |

The probe signed a made-up file with throwaway keys and `ssh-keygen -Y`: exit 0 for the signed file, 255 for a changed
file and for another key. A hash carried beside the archive proves nothing about who made it, and a tag signature
cannot be checked without the repository. A signature proves the signer, not that the code is safe; the archive is
source, so the work side can review it. Signing, publishing and install commands do not exist.

Two questions belong to the owner and the employer, and were not checked: who on the work side approves, and whether
work policy allows running a tool authored on the personal side.

### A bug found at work

- The report is **written anew**, never exported: release version, command, the general form of the error, and steps on
  a made-up repository. No logs, databases, transcripts, prompts, screenshots, paths, or project, order or account names.
- What may leave work at all is the employer's rule. The owner reads the text as it leaves.
- Reproduce and fix on the personal side with synthetic material. The fix arrives as the next release.
- Meanwhile the work side holds, or goes back one release (with the limits of "Switching and rolling back"). It does
  not patch the installed release, and no work-made patch goes back.

### Compute machines

`sf` has no remote compute today (Answer 4), so nothing in `sf` enforces this.

- **Recommended:** a compute machine, or OS user on it, serves one side. It accepts only that side's SSH key, and holds
  only that side's clone, secrets and registry access. These are enforced by the machine, not by `sf`.
- **Proposed, with remote gates:** its address is in that side's user config, never in `.factory/`, so a repository
  cannot choose a machine. The machine names its side and refuses another's request. That name is self-declared: a
  guard against mistakes, while the key is the boundary.
- To move a machine to the other side, wipe it first.

### Not verified

- Any of this through an `sf` command, a second user or machine, or a real install; no `hc`, `wt`, `pi`, `claude` or
  `ai-memory` run was part of the probe.
- Where Claude Code and `pi` keep credentials besides the files the code names; what a second OS user shares with the
  first (ports, keychain, `hc`).
- The release transfer and approval, which depend on the employer's rules.

## Answer 6: build sequence, draft decision and what is not proven

A recommendation, not adopted. An **installation** is one copy of the `sf` code with its own user configuration and
state. A **side** is work or personal (Answer 5).

### The sequence

Each step is usable by itself. "Verify" says how the owner would check it once built; only step 0's functions have
been run.

| Step | What the owner can then do | Depends on | How to verify |
|---|---|---|---|
| 0. Guard each side (configuration, no code) | A repository of the other side, placed outside the side's trees, is refused | a machine or OS user for each side; a parent folder of the repositories as the tree, with `/` allowing nothing | `node spikes/project-home/restore-drill.ts admission` shows the rule. On each installation, `sf order` on a throwaway repository outside the tree must refuse (not run here) |
| 1. `sf backup`, the pause and `sf restore` | Recover a factory, or move it, without old records starting work by themselves | `sf move-state` for records still in the shared database; a migration for `paused`; every settling path writing `attempt-result.json`, and `sf reconcile` rebuilding a missing one | Extend the drill to the real commands: busy factory refused; a never-started and an allowance-ended attempt refused until their result file is there; restore elsewhere with equal `sf timing --json`; `sf reconcile` in a paused copy starts and merges nothing; a changed file fails its checksum |
| 2. Releases: tag, archive, install, `sf upgrade` | Land changes to `sf` without changing the running factory; choose when to upgrade; go back | step 1's pause and recovery point; a guard that each write checks | Smoke test an installed archive under a scratch `HOME`; upgrade from the previous release; an upgrade with a running attempt refused; an old connection's write refused; restore the recovery point |
| 3. Project home, then `sf onboard` without a committed factory file | Onboard a repository and leave its history and tree unchanged; change declarations by an owner command that shows the diff and proves changed checks | steps 1 and 2 (see below); a decision on pinning and on what replaces the `checksAt` comparison; the home bundle in backups | On a scratch repository `git log` is unchanged, `git status` is clean and `git ls-files .factory` is empty; an uncommitted home edit changes nothing; a changed command needs a new proof; a moved checkout is refused; backup and restore carry the home |
| 4. One extra machine: remote gates, only if Answer 4's experiment passes | Run a project's final gate away from the workers | the experiment (no code; it can run at any time); step 2, so that the main machine runs a fixed release while merge code changes | The experiment's thresholds; a cut link neither records a proof nor frees the turn while the remote group may run; a proof names the exact commit sent |

In step 3, the first usable slice is the smaller one of Answer 2: the owner or driver commits in the home, and one owner
command approves it. Homes as ordinary work orders come later.

**Without a committed factory file, project memory needs another opt-in.** A new worktree lacks an uncommitted
`.ai-memory.toml` (Answer 1, probe C), so worker capture would be off (from that file's comment, not verified). No
replacement is designed here.

### Where the work and personal parts go

| Part | Step | What it is |
|---|---|---|
| Installation boundary | 0 | two installations, on two machines or OS users |
| Admission guards | 0 by configuration; in code with step 3, which reworks onboarding | require the `/` tree and a registered repository. Naming the `pi` sign-in in the account matters only if one OS user serves both sides, which is not recommended |
| Work-only backups | 1 | each installation writes to its own side's storage and drills its restore there |
| Work-side releases and updates | 2 | signed `RELEASE.json`, a key pinned once, older versions refused, installed by whom the employer allows |
| Exclusive compute attachment | 4 | the machine's address is in one side's user configuration, with that side's SSH key only |

### Release-based operation comes before the project home

Not a technical dependency: a home can be built while self-hosting on `main`. It is recommended because the home needs
migrations on orders, attempts and proofs and changes most load sites, over several landings. On `main`, each landing
is in use at the next invocation, a migration runs under running attempts, and a bad landing can stop the factory that
would repair it (Answer 5). The cost is that the project home arrives later.

### ADRs

Status is from `docs/adr/README.md`. By its rule, an accepted ADR's decision changes only through a new ADR; a proposed
one can still be revised.

| ADR | Status | Step 1 (backup) | Step 2 (releases) | Step 3 (home, onboarding) | Step 4 (remote gates) |
|---|---|---|---|---|---|
| 0004 spec tree | accepted | | | kept: same tree, one code repository. Whether the spec allows the tree outside it is open | |
| 0022 account and trees | accepted | | | step 0 uses it unchanged. A `pi` sign-in in the account, or refusing outside all trees by default, needs a new ADR | |
| 0023 merge target | accepted | | | target rule kept for the code repository; the home needs its own landing rule | |
| 0024 declarations and pins | accepted | | | **superseded in part** by a new ADR: declarations are no longer in `<repo>/.factory/`, and orders pin a home commit. Its labels rule stands. Its `sf apply` pinning is not what the code does today | |
| 0028 proved commit | accepted | | | kept; a new ADR adds where required checks come from, and a change that lands in both repositories | kept: the proof still names the commit |
| 0035 per-project state | accepted | relied on: the backup is one project's directory | each database upgrades separately | kept: records stay under `<state>/projects/<id>/`; the home is per project | kept |
| 0046 outside words | accepted | | | unchanged, also for changes of declarations | |
| 0050 test line | proposed | | | | revise or extend: the turn lasts until the remote process group has ended |
| 0061 starter onboarding | proposed | | | revise or supersede: it writes and commits `.factory/` in the code repository | |
| 0062 changed checks | proposed | | | revise or supersede: the code commit no longer holds declarations | the remote run must prove the same set |

New ADRs would be needed for the archive format with the paused state (step 1), the release format and upgrade rule
(step 2), external declarations (step 3) and remote gates (step 4). Step 3 also changes the `factory` and `definition`
rows of the vocabulary, and "a rule lives in the repository" under `memory`.

**Protected paths and state.** `protectedPaths` keeps guarding the code repository. It cannot cover a home, whose guard
is owner-only approval and a deny rule for workers (Answer 2), a permission rule and not a sandbox. State, the token and
databases stay out of the home and any remote.

### Draft of the first decision

**Unadopted.** A draft for the owner, not a file under `docs/adr/`. It is step 1; step 0 is configuration that ADR 0022
already allows.

```markdown
# NNNN: A factory is backed up held still and restored paused

- Status: proposed (a spike's draft, not adopted)
- Date: 2026-12-27

## Context

A factory's records exist on one disk. No `sf` command backs them up or restores them. A copy of `sf.sqlite` alone can
open cleanly and hold almost nothing, since committed rows can be in the WAL, and `sf` does not write its files in an
order that makes a copy of a busy factory consistent. A restored database names processes, merges and queued work of
another place, and `sf roster`, `reconcile`, `start` or a wake acts on them
(`spikes/project-home/REPORT.md`, Answer 3).

## Decision

`sf backup <destination>` must hold the project database's write lock while it copies. It must refuse, whether or not
the process behind it is alive, while the database holds a running request, an order held for a lead run, an attempt
without an end (also one with no terminal that the order's next wake would start) or a pending stop, a merge or a
test-line ticket. It must also refuse while a wake, foreman, merge, check, curator or lead holds its lock or runs, or
while the shared database holds records of the repository. It must not reconcile or start anything itself.

It must also refuse while a settled attempt lacks an `attempt-result.json` that it owes: one that the allowance ended,
or any other that is not `lost` or `stopped`. This includes one that never started. Since a row is committed before its
file, every path that settles such an attempt must write the file, and `sf reconcile` must create a missing one from the
row without replacing one that is there.

The archive holds an online snapshot of the database, the project's order, request and lead folders, a bundle of the
code repository with every ref, the working copy of the factory files, a redacted copy of the user configuration, and a
manifest with the schema version, tool versions and the checksum of every file. It must not include sign-ins or secret
values from configuration.

`sf restore` must write only to a new checkout path and a project directory that does not exist, and must set the
project paused before anything else opens the database. While paused, `sf` must not reconcile, start, wake, merge, or
run the curator or lead. Only the owner resumes it, after stating that the old installation is stopped or gone.

## Consequences

A finished archive restores a factory's records on another path. A record left by a killed process also blocks a backup
until the owner clears it, and one whose process id was reused blocks until that process ends. A missing result file
blocks too, until `sf reconcile` rebuilds it with less than the writer knew. Costs: a backup waits for a quiet factory, and other
commands on the project fail or wait while it runs. Uncommitted and ignored files, sessions' transcripts, Git
configuration and everything after the backup are lost. Logs and run directories can hold secrets, so an archive is
sensitive. The pause is a new stored value, which an older `sf` refuses as a newer schema. The CLI cannot prove the old
installation is stopped.

## Alternatives considered

- **Copy the state directory by hand.** It takes database, WAL and files at different moments, and its restore acts at
  once.
- **Back up a busy factory, database first.** Consistent only if every named file is complete and unchanged, which `sf`
  does not ensure.
- **Keep the live database in synced storage.** SQLite's WAL does not work over a network file system, and a sync client
  copies its files separately.
- **A marker file for the pause.** An older `sf` would ignore it.
```

### What is not proven

| From | Not proven |
|---|---|
| All | No launch, merge, wake or onboarding ran end to end; no `hc`, `wt`, `pi`, `claude` or `ai-memory` behaviour was observed; the owner's state was not used. An earlier attempt of this spike accidentally read the owner's global Git configuration and looked up a shell function; no output of either is used here |
| Answer 1 | Rows without a probe letter are from reading code; `wt` hook sources and worktree paths; what a tree without `.ai-memory.toml` does; what Claude Code loads by itself |
| Answer 2 | No home, pin or approval exists; no run with two roots; the deny rules against Claude Code; spec conformance of a tree outside its repository; submodules, bare repositories, case-only paths |
| Answer 3 | No `sf backup`, `sf restore` or pause; no write or rebuild of result files; no refusal (the drill runs some as its own queries), redaction, checksum or first-reconcile behaviour; no other machine, user or file system; migration on restore; a corrupt archive; retention; the home in a backup |
| Answer 4 | Everything across two machines; whether checks pass there; any speed; whether merges wait for turns often enough to matter |
| Answer 5, releases | No real release, install or upgrade; migrations on real data; a destructive migration under an old connection; the mixed-version consequences |
| Answer 5, work and personal | No second user or machine; where credentials live besides the named files; the employer's rules for installing and reporting |
| Answer 6 | The sequence, dependencies and verification steps are judgment from the answers above; nothing sized or built |

After the second review, all four modes printed `PASS` under Node 24.20.0 and 26.14.0, each run under `env -i` with a
scratch `HOME`, `SF_STATE_DIR`, `SF_CONFIG_DIR`, `TMPDIR` and a test `HC_SESSION`, and no temporary directory was
left. `schema` and `admission` printed the lines quoted in Answer 5. The default mode matched Answer 3's apart from the
elapsed floor minutes and the activity test's counts (20 to 71 or 88 commits; 11 of 87 or 12 of 105 files missing in its
control). The `preflight` mode printed under both:

```
dead runner, dead lead, claimed attempt with no terminal and an unsettled event:
  unfinishedAttempts: 0 rows
  the proposed queries refuse: request req; lead run holds t/w; attempt w/implementer/1
never-started (not_started), settled and not yet written: rows alone pass; refused without the file and with a partial one; passes with the whole file
rejected-by-wrapper (no_report), settled and not yet written: rows alone pass; refused without the file and with a partial one; passes with the whole file
rejected-by-reconcile (lost), settled and not yet written: rows alone pass; refused without the file and with a partial one; passes with the whole file
PASS
```

No `sf backup`, `sf restore`, `sf upgrade` or pause command exists:
`grep -rnE 'sf (backup|restore|upgrade|pause)|"(backup|restore|upgrade|pause)"' packages/*/src` printed nothing (exit 1).

### Final rerun

Before review, all three modes then present printed `PASS` under Node 24.20.0 and 26.14.0, each run under `env -i` with a scratch `HOME`,
`SF_STATE_DIR`, `SF_CONFIG_DIR`, `TMPDIR` and a test `HC_SESSION`. `schema` and `admission` printed the lines quoted in
Answer 5. The default mode matched Answer 3's apart from the elapsed floor minutes and the activity test's counts
(20 to 76 or 78 commits; 11 of 92 or 93 files missing in its control). No temporary directory was left. API credit
spent: zero.
