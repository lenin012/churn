# Turborepo's local cache across worktrees

## Recommendation: leave caching off

**Keep `cache: false` for both `test` and `typecheck`, as the tracked `turbo.json` has it. No role and no merge should read a cached result, and nothing should populate a cache that a merge trusts.** The chosen saving is **0 s a day**.

Why:

- **The inputs are not complete (measured).** With the baseline configuration, a test file went from pass to fail while every package hash stayed the same, for three outside files and for the repository's default branch ([step 3](#step-3-soundness)). A dependency's change does not miss its consumers: a break in `contracts` that fails `sf`'s typecheck leaves `sf`'s hash unchanged. Declared inputs fix some of this. They do not cover Git, `wt` and `hc` state, tool versions or undeclared variables.
- **No cache is shown to be out of a worker's reach.** See [who could write a cache](#who-could-write-a-cache).
- **Reuse changes what a merge proof says**, and no accepted decision allows it ([below](#what-merge-reuse-would-have-to-change)).

Look again only when all of these hold, each shown by evidence: the keys hold dependencies, outside files and the ambient state that tests read (or those tests stay uncached); only merge runs can write the cache, and something enforces it; and a new ADR allows a merge to reuse a result.

### Savings by role

| role | checks it runs | what a cache could save |
|---|---|---|
| implementer | the typecheck only ([ADR 0051](../../docs/adr/0051-an-implementer-runs-only-the-typecheck.md)) | typecheck only |
| reviewer | none (0051) | nothing |
| tester-fixer, spiker | typecheck; picked and named test files | typecheck only. Picked files run through `runFiles`, which calls `node --test` directly and bypasses Turbo (`.factory/factory.yaml`) |
| merge | install, typecheck, full `npm test` ([ADR 0048](../../docs/adr/0048-named-tests-at-the-station-full-checks-at-merge.md)) | typecheck and test. The only place a test cache would act |

**Typecheck.** The root `npm run typecheck` took **1.461 s** uncached (measured, one sample, 1 min load 2.17). No cached typecheck was timed. With `R` typecheck runs a day, a hit fraction `h` and a replay cost `c`:

`saving per day = R × h × (1.461 − c)`, at most `1.461 × R` s.

`R` and `h` are not measured, and `c` is not either. For scale only: the all-hit `test` replay took 1.037 s. If a typecheck replay cost the same, a hit would save about 0.4 s (**estimated** from a different task). The implementer also edits code, so its own package misses. And the typecheck hashes have the same missing dependency edges, so a hit there can hide a type error.

### Seconds per day

| choice | s/day | arithmetic |
|---|---|---|
| **caching off (chosen)** | **0** | nothing is reused |
| foregone: factory reflog tips (**estimated**) | 6945 gross, 6885 net | 9622.0 s gross over 80 entries, ÷ 1.385 days; net also takes off 80 × 1.037 s |
| all reflog tips (**estimated**) | 11058 gross | 15320.0 s ÷ 1.385 days |
| first-parent landings (**estimated**) | 33345 gross | 46197.7 s ÷ 1.385 days. Counts each commit, so it overstates the number of gates |

Each figure is measured cold package seconds times computed baseline hits. None is a measured saving. The factory-tip row is the closest to one gate per landing, which is an assumption: a gate can run more than once for a commit. All rows are **unsound baseline** hits, seeded also by entries that may never have run a test. A sound configuration would hit less often; no rate for one was measured here.

```sh
node spikes/turbo-local-cache/run.mjs totals
```

```
first-parent landings: entries=299 sf hits=110 sf reruns=189 (63.2%) gross=46197.7 s gross/day=33345 s net/day=33121 s
all reflog tips: entries=98 sf hits=37 sf reruns=61 (62.2%) gross=15320.0 s gross/day=11058 s net/day=10984 s
factory reflog tips: entries=80 sf hits=21 sf reruns=59 (73.8%) gross=9622.0 s gross/day=6945 s net/day=6885 s
window days=1.385
measured root typecheck=1.461 s: with R runs/day the saving is at most 1.461 x R s/day
chosen recommendation (caching off): saving = 0 s/day
```

### Against the earlier recommendation

The [task cache spike](../task-cache/REPORT.md) said not to build a package test cache. This spike agrees. Its rerun figures and these are **not the same measure**:

| | task cache spike (modeled) | this spike (computed from dry hashes) |
|---|---|---|
| `@sf/sf` reruns | 57/72 baseline, 62/72 with the outside-file inventory | 189/299 commits, 61/98 reflog tips, 59/80 factory tips |
| sample | 72 recorded landings, to 2026-12-27T04:00Z | commits and reflog tips to the pin, 09:15Z the same day |
| key | the package, the packages it may import, root files | Turborepo 2.11.17's task hash, with no task edges |
| hit when | equal to the prior landing, which passed | equal to any earlier entry of the sample; no pass is checked |

- The old model misses a consumer when an import changes. The real hashes here do not: at `361d9ca` (`contracts` changed) and `26ed1c1` (`hc` changed), `@sf/sf` is a hit, though it imports both. So a lower rerun share here is not a better cache.
- The old spike saw no extra baseline `@sf/sf` hit from matching earlier landings of its window instead of only the prior one.
- A commit is not a gate run, and a feature lands several commits at one gate.
- **The workflow has changed.** [ADR 0063](../../docs/adr/0063-one-plan-and-warm-implementers-for-a-feature.md) (proposed) makes a new feature one order, without slice orders. Most of both windows is older work. How this moves hit rates, gates a day or typecheck runs was not measured.

### Who could write a cache

- **Observed:** with no cache directory set, a linked worktree replayed what another had written, from the main worktree's cache (step 2). That cache is inside the source checkout, outside every state directory that the deny rules name.
- Workers, merges and the candidate's tests run as one OS user. The deny rules hold a worker's own tool calls, not what a script or a test does ([ADR 0036](../../docs/adr/0036-a-spiker-runs-spikes.md), "Rules are not a sandbox").
- **From the configuration, not tried:** a worker's worktree can set `cache: true` in its own `turbo.json` without committing it. `turbo.json` is protected only at landing, so its typecheck would then write the shared cache.
- A `--cache-dir` for merges alone would avoid accidental sharing. It would not stop a write by the same user. No tampering test was run, and no check of artifact integrity.

So there is no writer to name: **no one should populate a merge-trusted cache**, because no location is shown that only a merge can write.

### What merge reuse would have to change

- **[ADR 0066](../../docs/adr/0066-run-workspace-tasks-with-turborepo.md) (proposed), "No reuse of results":** both tasks set `cache: false`, and "a merge that reuses a result needs a later ADR".
- **[ADR 0048](../../docs/adr/0048-named-tests-at-the-station-full-checks-at-merge.md):** a new commit needs a proof that a merge made for that commit. With a cache hit, `npm test` exits 0 and `sf` would record a pass for a commit whose tests did not run. So `cache: true` alone would change what the gate means, with no change to `sf`.
- **[ADR 0062](../../docs/adr/0062-prove-check-changes-from-the-landing-commit.md) (proposed):** when check declarations change, the owner's merge runs every check and no earlier proof counts. A Turbo hit inside `npm test` could still replay an old run, and 0062 compares declarations, not `turbo.json`. Such a merge would have to force execution (`turbo --force`, documented, not tried), and so would a change of cache configuration or of tools.

No ADR was written here.

## Status

Full-suite executions used: 1 of 2

**Step 4: final.** Steps 1 to 3 measured; step 4 recommends and ran no test. No model or API credit was spent (cap: zero), and nothing was logged in to.

## Summary of the measurements

**Step 3: a baseline hit is not safe to reuse as a pass.** In each of these cases a test file passed before and failed after, while the baseline hash of every package stayed the same:

| change | failing reader | declaring it as a file input |
|---|---|---|
| a phrase in the implementer's `worker.md` | `agents` `claude-code.test.ts` | misses `agents`, `definition`, `sf` |
| a default in `skills/sf-driver/SKILL.md` | `sf` `driver-skill.test.ts` | misses `sf` |
| `docs/adr/README.md` removed | `definition` `load.test.ts` | misses `agents`, `definition`, `sf` |
| the configured default branch | `definition` `load.test.ts` | **cannot be declared as a file** |

- `HC_SESSION` is not in a hash in loose mode until `env` names it.
- A break in `contracts` that fails `sf`'s typecheck leaves `sf`'s typecheck hash unchanged: there are no task edges.

| step 2, one sample each (measured) | wall | packages executed / replayed |
|---|---|---|
| Uncached `npm run typecheck` | 1.461 s | 7 / 0 |
| Cold `npm test` in worktree A | 354.191 s | 7 / 0 |
| Same commit, `npm test` in worktree B | 1.037 s | 0 / 7 |
| B with one comment added to `contracts` | 0.508 s | 1 / 6 |

- **The cache crossed linked worktrees** with no cache directory set: B replayed all seven results that A wrote.
- **`@sf/sf` is 314.5 s of the 354.0 s** of package time (computed, 88.9%), and it hits on only 36.8% of landings.
- **The one-line `contracts` change reran no consumer.** All six other packages depend on `contracts` and were replayed.
- **Estimated, not measured:** applying the cold times to the step 1 hits gives the figures under [Estimate](#estimate-of-time-avoided).

The step 1 hit rates:

| sample (computed from measured hashes) | all packages | `@sf/sf` | `@sf/sf`, package-touching | `@sf/sf`, other |
|---|---|---|---|---|
| 299 first-parent landings | 1846/2093 (88.2%) | 110/299 (36.8%) | 14/201 (7.0%) | 96/98 (98.0%) |
| 98 main reflog tips | 578/686 (84.3%) | 37/98 (37.8%) | 6/66 (9.1%) | 31/32 (96.9%) |

A hit here means: Turborepo 2.11.17 gave this package's `test` task a hash that an earlier entry of the sample already had. **It does not mean a skip would be safe**, and it assumes every earlier entry ran, passed and stayed cached.

- **A dependency's change does not miss its dependents.** The baseline adds no task edges, and no dry result has one. At `9a61bf5`, `contracts` changed and `agents` is a computed hit, although `agents` depends on `contracts`. So these rates are an upper bound for a sound configuration.
- **Outside inputs are not in the key.** `.factory/`, `docs/`, `skills/` and others that tests read ([task cache spike](../task-cache/REPORT.md), step 2) do not change these hashes: `0001d6b` changed `.factory/factory.yaml` and all seven are hits.
- These figures are not comparable with that spike's 15 of 72: the sample, the keys and the unit differ, and no durations are used here.

## Commands

```sh
N=~/.nvm/versions/node/v24.20.0/bin/node
$N spikes/turbo-local-cache/run.mjs totals           # the recommendation's figures, from this file; runs no task
$N spikes/turbo-local-cache/run.mjs verify-config
$N spikes/turbo-local-cache/run.mjs guard-test
$N spikes/turbo-local-cache/run.mjs sound --write    # step 3; no full-suite slot
$N spikes/turbo-local-cache/run.mjs replay           # prints the section below
$N spikes/turbo-local-cache/run.mjs replay --write   # puts it into this file
$N spikes/turbo-local-cache/run.mjs estimate --write # reprices the stored hits; runs no task
$N spikes/turbo-local-cache/run.mjs time --out <dir> --preflight-only   # no full-suite slot
$N spikes/turbo-local-cache/run.mjs time --out <dir>                    # takes a slot
```

One slot is left. A rerun of `time` would use it for its cold run, and the guard would then refuse both replays. `<dir>` receives `data.json` and every log; step 2's went to the session's scratchpad and are not committed.

Run with Node 24.20.0. Each phase makes a fresh temporary root, clones the git common directory (`--no-hardlinks --single-branch --branch main`), sets the clone's `main` to the pin, removes the remote, runs `npm ci --prefer-offline` there (reading the usual npm cache in the home directory), and removes the root at the end. It strips inherited `SF_*`, `HC_*`, `TURBO_*`, `npm_*` and `NODE_TEST_CONTEXT`, and sets a throwaway `HOME`, `SF_STATE_DIR`, `SF_CONFIG_DIR`, a test `HC_SESSION` and `TURBO_TELEMETRY_DISABLED=1`. Turbo is the platform binary of that install, with `--skip-infer`, also for the replay's worktree, which has no install. The source repository is only read.

## Baseline configuration

An external file in the temporary root: `test` cached, `typecheck` not, `envMode` loose, remote cache off, stream UI, no update notifier, no task edges, no declared inputs. The tracked `turbo.json` is unchanged, because `packages/sf/test/root-test-runner.test.ts` copies it and expects caching off. Output of `verify-config`, shortened to two of the seven packages:

```
tracked turbo.json:     @sf/agents=034ac2018f23e42e cache=false deps=0, ..., @sf/sf=7c2115120fb682f0 cache=false deps=0
--root-turbo-json:      @sf/agents=034ac2018f23e42e cache=true deps=0,  ..., @sf/sf=7c2115120fb682f0 cache=true deps=0
TURBO_ROOT_TURBO_JSON:  @sf/agents=034ac2018f23e42e cache=true deps=0,  ..., @sf/sf=7c2115120fb682f0 cache=true deps=0
typecheck cache values: false
tracked turbo.json unchanged, clone status clean
```

Both ways of naming the file work on 2.11.17, so the package-configuration fallback was not needed. All seven hashes are equal across the three rows.

## Cap guard

At most two executions of the whole suite, failed and interrupted ones included. `guardedRun` in `run.mjs` is the only code that executes a task.

- The count is the higher of a ledger (`sf-spike-turbo-local-cache-ledger.json` in macOS's per-user temporary directory, which does not follow `TMPDIR`) and the line at the top of this report. A slot is written to both before launch. An unreadable count, or a lock left behind, refuses.
- It is returned only if the run exited 0 without a signal, its `--summarize` file lists every task in scope as passed or cached, and fewer than all tasks executed.
- Before launch it dry-runs. With no slot left it runs only when `--filter` leaves at least one task out of scope. A predicted cache hit does not count as such a bound.

`guard-test` exercises it on temporary ledgers and reports, with real Turbo on a synthetic two-package repository whose only task is `probe`, and a fake binary for the killed run:

```
counter: higher of both sources; refuses at 2, on unreadable count, after ledger loss
failed run: {"status":1,...,"reliable":false,"executed":2,"tasks":2,"all":2} used=1
cold run, all executed: {"status":0,...,"reliable":true,"executed":2,"tasks":2,"all":2} used=2
no slot, unfiltered run predicted all-hit: refused
no slot, bounded by filter: {...,"bounded":true,"executed":0,"tasks":1,"all":2} used=2
all hits: {...,"executed":0,"tasks":2,"all":2} used=0          (counter reset first)
partial run: {...,"executed":1,"tasks":2,"all":2} used=0
killed run: {"status":null,"signal":"SIGKILL",...,"reliable":false} used=1
guard-test passed
```

Limits: it guards only runs made through this script. It was not exercised with the `test` task. Filtered runs take no slot, so several of them could together execute every package.

## Replay method

- Entries are eligible by UTC committer time >= 2026-12-26T00:00:00Z and a changed path outside `docs/roadmap/`. There is no `--since` and no preseeding, so the first entry misses everywhere.
- Each entry is checked out in one linked worktree of the clone. `packageManager` is added as `npm@11.19.0` only when absent and restored afterwards. Then `turbo run test --dry=json` with the baseline file. A package without a `test` script, or absent, counts as missing.
- Two full `replay` runs, in different temporary roots, printed identical sections (`cmp`). The script asserts that hits, misses and missing add up to entries × packages.
- By hand, with `git rev-parse <commit>:packages/<name>` and `git diff`:
  - `774f720` → `ac4704f` changes two files under `packages/sf`. The `sf` tree differs (`fd642ba`, `80130d1`), `agents` and `contracts` do not. The table has `HHHHHmH`.
  - `19130c6` → `9a61bf5`: the `agents` tree is `c5dd18a` in both and `contracts` differs (`60a33cb`, `058b6a2`), with equal root `package.json`, lockfile and `.gitattributes`. The table has `agents` as a hit and `contracts` as a miss.
- `78ce700` misses everywhere with one changed path, `.gitattributes`: the dry output lists it under `globalCacheInputs.files`.

## Not verified

Of the recommendation:

- That a safe key can be built at all: no configuration with both dependencies and outside inputs was made, and no skip was compared with a test result across history.
- Cache trust: whether a permission rule would stop a worker's write to the shared cache, whether Turborepo detects a changed artifact, and `cache: true` set in a worker's worktree.
- Use across machines or separate clones, including a remote cache.
- Hit rates, gates and typecheck runs a day after the pin, and under ADR 0063.
- Timings under other load or on another machine, and the time of a cached typecheck.

Of the measurements:

- The step 1 replay wrote and read no cache: its figures are from dry hashes. Step 2 observed restores for one commit and one changed commit only.
- Timings are one sample each, on one machine (12 CPUs), with whatever else was running. No repeat gives a spread. The run order was not varied.
- The load averages rose from 2.23 (1 min) before the cold run to 11.40 after it. How much came from the suite and how much from other work was not measured.
- The sandbox differs from a gate run: a short throwaway `HOME`, a `.gitconfig` with only `init.defaultBranch` and a name and email, no `XDG_*` or `CLAUDE*` variables.
- Whether a replayed result is correct when an outside input changed, and any behavior across different Node versions, machines or clones.
- Cache size, growth and eviction, and concurrent use of the shared cache.
- Whether Node's version or the platform changes these hashes. Historical commits were hashed with the pin's installed Turbo and Node 24.20.0, not with what ran then.
- Whether the reflog is complete, and that every `wt step push` entry is a factory merge: the class comes from the entry's subject.
- The guard under two concurrent processes, and `SIGINT` cleanup of the temporary root.

## Step 2: timings

Phase `time`, Node 24.20.0, 12 CPUs, started 2026-12-27T09:39:33Z. One temporary clone of the pin; two detached linked worktrees, A and B, each with its own `npm ci --prefer-offline`; `TURBO_ROOT_TURBO_JSON` set to the baseline file; no `TURBO_CACHE_DIR`. Before anything ran, none of the clone, A and B had a `.turbo/cache`. After the typecheck the clone's was empty.

<!-- times {"packages":{"@sf/agents":2.323,"@sf/contracts":0.182,"@sf/definition":1.278,"@sf/hc":6.477,"@sf/journal":0.216,"@sf/sf":314.548,"@sf/wt":29.011},"overhead":1.037} -->

### Preflight

Four selections run with `node --import tsx --test` in A, each from its package directory, on the clone's default branch `main`: `definition` `load.test.ts`, `agents` `claude-code.test.ts`, all of `hc`, and `sf` `root-test-runner.test.ts`.

The first attempt failed in `hc`, before any slot was taken (`tests 19`, `fail 8`, stopped at the 600 s limit):

```
{"error":{"hint":"use a shorter HC_SESSION (or socket in the config)","kind":"usage","message":"the socket path for session \"sf-spike-turbo-cache\" is too long here (170 bytes; this system allows 103)"}}
```

The cause was the throwaway `HOME` under the long per-user temporary directory. The `time` phase now makes `HOME` as `/tmp/sfh-*` and uses the session `sf-tc`. The next preflight, and the one in the measured run:

```
preflight definition: status=0 tests=124 fail=0 skipped=0 wall=0.543s
preflight agents: status=0 tests=22 fail=0 skipped=0 wall=0.923s
preflight hc: status=0 tests=23 fail=0 skipped=0 wall=6.535s
preflight sf: status=0 tests=2 fail=0 skipped=0 wall=2.077s
```

### Typecheck

`npm run typecheck`: exit 0, **1.461 s** (measured). Its summary file lists seven tasks, each `status: MISS`, `exitCode: 0`, `resolvedTaskDefinition.cache: false`. This also showed, before the first slot, that a summary written through the npm script carries the fields the guard reads. `guard-test` passed again with the changed guard.

### Cold run, A

`npm test` with `TURBO_RUN_SUMMARY=true`, through `guardedRun`. Exit 0, **354.191 s** (measured). Load (1, 5, 15 min): 2.23 3.50 13.76 before, 11.40 25.76 23.38 after.

```
   • Remote caching disabled, using shared worktree cache
  Tasks:    7 successful, 7 total
 Cached:    0 cached, 7 total
   Time:    5m54.041s
```

| package | status | elapsed s (summary) | `ℹ duration_ms` (log) | tests / fail / skipped |
|---|---|---|---|---|
| @sf/agents | MISS | 2.323 | 2209.6 | 53 / 0 / 0 |
| @sf/contracts | MISS | 0.182 | 58.2 | 1 / 0 / 0 |
| @sf/definition | MISS | 1.278 | 1128.1 | 138 / 0 / 0 |
| @sf/hc | MISS | 6.477 | 6344.6 | 23 / 0 / 0 |
| @sf/journal | MISS | 0.216 | 86.4 | 8 / 0 / 0 |
| @sf/sf | MISS | 314.548 | 314420.8 | 791 / 0 / 0 |
| @sf/wt | MISS | 29.011 | 28892.4 | 26 / 0 / 0 |

The package times sum to 354.035 s (computed), 0.156 s under the wall time. Each summary time is 0.11 to 0.15 s over the test runner's own duration (computed). The supplied gate figures, for scale only and not measured here, are `0e37203` 354 s, `246b0b9` 374 s, `a09055c` 365 s, `3f0a407` 398 s and `6ac3bcb` 380 s.

After it, the clone's `.turbo/cache` held seven `<hash>.tar.zst` entries, each with a manifest and a meta file, and neither A nor B had a cache directory.

### Same commit, B

The dry run predicted seven `HIT`. `npm test`: exit 0, **1.037 s** (measured), run once.

```
   • Remote caching disabled, using shared worktree cache
cache hit, replaying logs 7c2115120fb682f0
  Tasks:    7 successful, 7 total
 Cached:    7 cached, 7 total
   Time:    19ms >>> FULL TURBO
```

All seven tasks report `status: HIT`, `source: LOCAL`, `local: true`, `remote: false`. Their `timeSaved` values are the cold elapsed times to within 1 ms. The log holds A's `ℹ` lines, `duration_ms` included, so apart from the `cache hit` lines a replayed section reads like a run.

### One comment in `contracts`, B

`// spike: one comment, never committed` appended to `packages/contracts/src/index.ts` (`1 file changed, 1 insertion(+)`). The dry run predicted one `MISS`. `npm test`: exit 0, **0.508 s** (measured).

| package | status | hash | elapsed s |
|---|---|---|---|
| @sf/contracts | MISS, executed | `8629259be59c5a58` → `6865877b4feb5360` | 0.357 |
| @sf/agents, definition, hc, journal, sf, wt | HIT, replayed | unchanged | 0 |

Each of the six replayed packages lists `@sf/contracts` as a manifest dependency, directly. The baseline has no task edges, so their old passes were reported for a tree they never ran on. A comment cannot change their results; a real change to `contracts` would be replayed over in the same way.

### Hashes against the replay

The replay's report stores hit cells, not hashes, so `time` took dry hashes again, without an install, at the pin and at `8d3c590`, the replay's last landing. Those two sets are equal to each other and to the seven hashes of the cold run. The pin is not a row of the replay: it changes only `docs/roadmap/`, which the eligibility rule drops. No discrepancy was found.

### Guard and cleanup

- Full-suite executions: **one**, the cold run. The same-commit replay took the second slot before launch and returned it (0 executed); the changed run did too (1 of 7 executed). Ledger and report both read 1.
- Each phase removed its temporary root and printed `exists=false`. The measured run then crashed removing the short `HOME` (`ENOTEMPTY`, after all four results were saved), because a just-stopped server was still writing; the exit handler removed it. The list of processes stopped in that run was lost with the crash. The removal now retries, and a later preflight-only run ended cleanly after stopping its own `hc` server and holder. Afterwards there was no `/tmp/sfh-*`, no temporary root and no process naming them.

## Estimate of time avoided

<!-- estimate:start -->
Computed from measured cold package times and computed replay hits. Nothing here is a measured saving.

- Gross for a sample = Σ over its entries and packages of (hit ? the package's cold elapsed time : 0).
- Full window: 2026-12-26T00:00:00Z to the pin's committer time 2026-12-27T09:15:04.000Z = 1.385 days.
- Span: the sample's earliest to latest committer time.
- Qualified net = gross − entries × 1.037 s, the measured wall time of the all-hit replay run.

### First-parent landings

| package | hits | cold s | gross s |
|---|---|---|---|
| @sf/agents | 280 | 2.323 | 650.4 |
| @sf/contracts | 285 | 0.182 | 51.9 |
| @sf/definition | 289 | 1.278 | 369.3 |
| @sf/hc | 294 | 6.477 | 1904.2 |
| @sf/journal | 293 | 0.216 | 63.3 |
| @sf/sf | 110 | 314.548 | 34600.3 |
| @sf/wt | 295 | 29.011 | 8558.2 |

- Entries: 299. Gross: 46197.7 s = 12.8 h; 154.5 s per entry.
- Full window: 9.3 h/day, 215.8 entries/day.
- Span (1.201 days): 10.7 h/day, 248.9 entries/day.
- Qualified net: 45887.6 s = 12.7 h; 153.5 s per entry; 9.2 h/day over the full window, 10.6 over the span.

| UTC day | entries | gross s | gross h | qualified net h |
|---|---|---|---|---|
| 2026-12-26 | 169 | 27284.7 | 7.6 | 7.5 |
| 2026-12-27 | 130 | 18913.0 | 5.3 | 5.2 |

### Main reflog tips

| package | hits | cold s | gross s |
|---|---|---|---|
| @sf/agents | 85 | 2.323 | 197.5 |
| @sf/contracts | 88 | 0.182 | 16.0 |
| @sf/definition | 88 | 1.278 | 112.5 |
| @sf/hc | 94 | 6.477 | 608.8 |
| @sf/journal | 92 | 0.216 | 19.9 |
| @sf/sf | 37 | 314.548 | 11638.3 |
| @sf/wt | 94 | 29.011 | 2727.0 |

- Entries: 98. Gross: 15320.0 s = 4.3 h; 156.3 s per entry.
- Full window: 3.1 h/day, 70.7 entries/day.
- Span (1.201 days): 3.5 h/day, 81.6 entries/day.
- Qualified net: 15218.3 s = 4.2 h; 155.3 s per entry; 3.1 h/day over the full window, 3.5 over the span.

| UTC day | entries | gross s | gross h | qualified net h |
|---|---|---|---|---|
| 2026-12-26 | 79 | 12733.0 | 3.5 | 3.5 |
| 2026-12-27 | 19 | 2586.9 | 0.7 | 0.7 |
<!-- estimate:end -->

Read these figures with their limits:

- **One cold sample prices everything.** Package times at the pin are applied to every earlier tree, where the suites were smaller or larger and the machine load differed. `@sf/sf` dominates, so the totals follow its one figure.
- **A landing or a reflog tip is not a gate run.** A gate can run more than once for a commit, or not at all (a direct commit), and the two samples overlap: they must not be added.
- **Hits are computed** from dry hashes and assume that every earlier entry ran, passed and stayed cached. A hit does not mean the skip was safe.
- **The overhead is from the all-hit run**, which includes npm and Turbo start-up and seven restores. It is charged once per entry, also to entries with no hit, and nothing was subtracted for writing the cache on a miss.

<!-- sound:start -->
## Step 3: soundness

Pin `36b8608b0f3ba3f2eed74c62f64695e40b232442`, one temporary clone, Node v24.20.0, Turborepo 2.11.17. Hashes are **measured** dry-run hashes; test results are **measured** direct runs of one file (`node --import tsx --test`). No `turbo run` executed a task.

### Configurations

- `baseline`: the external file of step 1.
- `inputs`: baseline plus `tsconfig.base.json` as an input of every `test` task, and package tasks whose `inputs` are `$TURBO_DEFAULT$` and `$TURBO_ROOT$/<path>`: `@sf/definition#test`: `tsconfig.base.json`, `.factory/**`, `AGENTS.md`, `docs/adr/README.md`, `.config/wt.toml`, `CLAUDE.md`; `@sf/agents#test`: `tsconfig.base.json`, `.factory/**`, `AGENTS.md`, `docs/adr/README.md`, `.config/wt.toml`, `CLAUDE.md`, `packages/journal/package.json`, `packages/journal/tsconfig.json`, `packages/journal/src/**`, `packages/journal/test/brief.test.ts`, `packages/journal/test/state.ts`; `@sf/sf#test`: `tsconfig.base.json`, `.factory/**`, `AGENTS.md`, `docs/adr/README.md`, `.config/wt.toml`, `CLAUDE.md`, `skills/sf-driver/**`, `docs/ONBOARDING.md`, `docs/roadmap/roadmap.json`, `package.json`, `package-lock.json`, `turbo.json`, `.gitignore`, `.nvmrc`.
- `global`: baseline plus `globalDependencies` with the union of those paths.

### Three outside files

#### `.factory/workers/implementer/worker.md`: `without running any test` → `without running tests`

| package | baseline before | baseline after | inputs before | inputs after |
|---|---|---|---|---|
| @sf/agents | 034ac2018f23e42e | 034ac2018f23e42e | c3fd0fc23266a31d | 4955607d49f85520 |
| @sf/contracts | 8629259be59c5a58 | 8629259be59c5a58 | 3568cad09d5828a6 | 3568cad09d5828a6 |
| @sf/definition | 43fb098290693d78 | 43fb098290693d78 | 01ddc53d041c8e3c | 50e07398bd38e24f |
| @sf/hc | 79fbfb9c0c402fe1 | 79fbfb9c0c402fe1 | c609c227a4f031fe | c609c227a4f031fe |
| @sf/journal | 7c2cbbdd96f7b3d3 | 7c2cbbdd96f7b3d3 | 9ee5d7e5b066167f | 9ee5d7e5b066167f |
| @sf/sf | 7c2115120fb682f0 | 7c2115120fb682f0 | 14741a79df6cc941 | 5dbaf257e130e1f6 |
| @sf/wt | 94431ea6bbf7260a | 94431ea6bbf7260a | c7009e0793080fb1 | c7009e0793080fb1 |

- Changed hashes: baseline: none; inputs: agents definition sf; global: agents contracts definition hc journal sf wt.
- After restoring the file, all hashes of all three configurations equal the ones before.
- `packages/agents/test/claude-code.test.ts` before: exit 0, tests 22, fail 0, skipped 0.
- The same file after: exit 1, tests 22, fail 1, skipped 0; failing: lets the live implementer run setup and the bare check, and no named check or test command.

#### `skills/sf-driver/SKILL.md`: heartbeat default `1800` → `1801`

| package | baseline before | baseline after | inputs before | inputs after |
|---|---|---|---|---|
| @sf/agents | 034ac2018f23e42e | 034ac2018f23e42e | c3fd0fc23266a31d | c3fd0fc23266a31d |
| @sf/contracts | 8629259be59c5a58 | 8629259be59c5a58 | 3568cad09d5828a6 | 3568cad09d5828a6 |
| @sf/definition | 43fb098290693d78 | 43fb098290693d78 | 01ddc53d041c8e3c | 01ddc53d041c8e3c |
| @sf/hc | 79fbfb9c0c402fe1 | 79fbfb9c0c402fe1 | c609c227a4f031fe | c609c227a4f031fe |
| @sf/journal | 7c2cbbdd96f7b3d3 | 7c2cbbdd96f7b3d3 | 9ee5d7e5b066167f | 9ee5d7e5b066167f |
| @sf/sf | 7c2115120fb682f0 | 7c2115120fb682f0 | 14741a79df6cc941 | 63d4b42cef8fd39b |
| @sf/wt | 94431ea6bbf7260a | 94431ea6bbf7260a | c7009e0793080fb1 | c7009e0793080fb1 |

- Changed hashes: baseline: none; inputs: sf; global: agents contracts definition hc journal sf wt.
- After restoring the file, all hashes of all three configurations equal the ones before.
- `packages/sf/test/driver-skill.test.ts` before: exit 0, tests 27, fail 0, skipped 0.
- The same file after: exit 1, tests 27, fail 1, skipped 0; failing: by default a heartbeat ends the wait at 30 minutes, and an attempt is long at 30 minutes.

#### `docs/adr/README.md`: one comment line appended

| package | baseline before | baseline after | inputs before | inputs after |
|---|---|---|---|---|
| @sf/agents | 034ac2018f23e42e | 034ac2018f23e42e | c3fd0fc23266a31d | dccbc3a5b730bbf2 |
| @sf/contracts | 8629259be59c5a58 | 8629259be59c5a58 | 3568cad09d5828a6 | 3568cad09d5828a6 |
| @sf/definition | 43fb098290693d78 | 43fb098290693d78 | 01ddc53d041c8e3c | 5ce0d932cc3f9522 |
| @sf/hc | 79fbfb9c0c402fe1 | 79fbfb9c0c402fe1 | c609c227a4f031fe | c609c227a4f031fe |
| @sf/journal | 7c2cbbdd96f7b3d3 | 7c2cbbdd96f7b3d3 | 9ee5d7e5b066167f | 9ee5d7e5b066167f |
| @sf/sf | 7c2115120fb682f0 | 7c2115120fb682f0 | 14741a79df6cc941 | bcad8abfefd565e3 |
| @sf/wt | 94431ea6bbf7260a | 94431ea6bbf7260a | c7009e0793080fb1 | c7009e0793080fb1 |

- Changed hashes: baseline: none; inputs: agents definition sf; global: agents contracts definition hc journal sf wt.
- After restoring the file, all hashes of all three configurations equal the ones before.
- `packages/definition/test/load.test.ts` before: exit 0, tests 124, fail 0, skipped 0.
- The same file after: exit 0, tests 124, fail 0, skipped 0.

#### `docs/adr/README.md`: file removed

| package | baseline before | baseline after | inputs before | inputs after |
|---|---|---|---|---|
| @sf/agents | 034ac2018f23e42e | 034ac2018f23e42e | c3fd0fc23266a31d | db7a130e1c18b171 |
| @sf/contracts | 8629259be59c5a58 | 8629259be59c5a58 | 3568cad09d5828a6 | 3568cad09d5828a6 |
| @sf/definition | 43fb098290693d78 | 43fb098290693d78 | 01ddc53d041c8e3c | ffd124ddec12b711 |
| @sf/hc | 79fbfb9c0c402fe1 | 79fbfb9c0c402fe1 | c609c227a4f031fe | c609c227a4f031fe |
| @sf/journal | 7c2cbbdd96f7b3d3 | 7c2cbbdd96f7b3d3 | 9ee5d7e5b066167f | 9ee5d7e5b066167f |
| @sf/sf | 7c2115120fb682f0 | 7c2115120fb682f0 | 14741a79df6cc941 | c00c91d5c7a383bb |
| @sf/wt | 94431ea6bbf7260a | 94431ea6bbf7260a | c7009e0793080fb1 | c7009e0793080fb1 |

- Changed hashes: baseline: none; inputs: agents definition sf; global: agents contracts definition hc journal sf wt.
- After restoring the file, all hashes of all three configurations equal the ones before.
- `packages/definition/test/load.test.ts` before: exit 0, tests 124, fail 0, skipped 0.
- The same file after: exit 1, tests 124, fail 3, skipped 0; failing: this repository's definition declares the curator; this repository's definition declares the lead; this repository's definition declares the spiker.

### State that is no file: the default branch

In the clone, `git branch other` and `git config worktrunk.default-branch other`.

- Changed hashes: baseline: none; inputs: none.
- `packages/definition/test/load.test.ts` before: exit 0, tests 124, fail 0, skipped 0.
- After: exit 1, tests 124, fail 4, skipped 0; failing: the PLAN section 3 example loads with no problems; this repository's definition declares the curator; this repository's definition declares the lead; this repository's definition declares the spiker.

### HC_SESSION in loose mode

Reader: `createHcDriver` of `packages/hc/src/index.ts` with no `env` option, its command replaced by the repository's `fake-hc.mjs`. The child recorded `sf-spike-a` then `sf-spike-b` (measured). The real `hc` was not run.

| package | undeclared, a | undeclared, b | `env: ["HC_SESSION"]`, a | declared, b |
|---|---|---|---|---|
| @sf/agents | 034ac2018f23e42e | 034ac2018f23e42e | 8665fd4aecf9c0cb | d1bdf249f34ba965 |
| @sf/contracts | 8629259be59c5a58 | 8629259be59c5a58 | ad30d08a768be5ab | 1db52edbf944e33c |
| @sf/definition | 43fb098290693d78 | 43fb098290693d78 | 09f8db2f7d98c64c | 8760a470b4051deb |
| @sf/hc | 79fbfb9c0c402fe1 | 79fbfb9c0c402fe1 | 85559d9cea3dd8fa | f119a74dd9ae46a5 |
| @sf/journal | 7c2cbbdd96f7b3d3 | 7c2cbbdd96f7b3d3 | 7f12eb3838166cba | 6fbdfe3871354a91 |
| @sf/sf | 7c2115120fb682f0 | 7c2115120fb682f0 | 97b1e150743f75dd | ebfa81642c7b534d |
| @sf/wt | 94431ea6bbf7260a | 94431ea6bbf7260a | 6b3020f630f2b1c8 | 3cc2062d5faedf79 |

- Changed between a and b: undeclared: none; declared: agents contracts definition hc journal sf wt.

### Typecheck hashes across `contracts`

Configuration `typecheck`: baseline with `typecheck` cached, no task edges.

| package | before | comment added to `packages/contracts/src/index.ts` | `export * from "./wt.ts"` removed |
|---|---|---|---|
| @sf/agents | 04093112c3d81357 | 04093112c3d81357 | 04093112c3d81357 |
| @sf/contracts | 93f282e38d9abe95 | 804e0e2b0222c524 | 43efb66a8942adbf |
| @sf/definition | 24e62f2bb37a774a | 24e62f2bb37a774a | 24e62f2bb37a774a |
| @sf/hc | 08264b4fd8b0b4ff | 08264b4fd8b0b4ff | 08264b4fd8b0b4ff |
| @sf/journal | 852848f4d274190a | 852848f4d274190a | 852848f4d274190a |
| @sf/sf | 2ba16f777862d68e | 2ba16f777862d68e | 2ba16f777862d68e |
| @sf/wt | b3ed401ea986e050 | b3ed401ea986e050 | b3ed401ea986e050 |

- Changed by the comment: contracts. Unchanged consumers: @sf/agents, @sf/definition, @sf/hc, @sf/journal, @sf/sf, @sf/wt.
- `tsc --listFilesOnly` in `packages/sf` (measured) lists: `packages/contracts/src/definition.ts`, `packages/contracts/src/hc.ts`, `packages/contracts/src/wt.ts`, `packages/contracts/src/work.ts`, `packages/contracts/src/agent.ts`, `packages/contracts/src/allowance.ts`, `packages/contracts/src/index.ts`.
- `tsc` in `packages/sf`: exit 0 before, exit 2 with the export removed, 22 errors, first: `src/merge.ts(199,66): error TS7006: Parameter 'path' implicitly has an 'any' type.`. The `@sf/sf` hash is the same in both.
- After restoring, the typecheck hashes equal the ones before.

### Newer outside reads

One change at a time, restored after each; which test hashes changed (measured):

| file | change | baseline | inputs |
|---|---|---|---|
| `tsconfig.base.json` | newline appended | none | agents contracts definition hc journal sf wt |
| `package.json` | `description` added | none | sf |
| `package-lock.json` | `license` of `node_modules/tsx` changed | none | sf |
| `turbo.json` | newline appended | none | sf |
| `.gitignore` | newline appended | none | sf |
| `.nvmrc` | newline appended | none | sf |
| `docs/ONBOARDING.md` | newline appended | none | sf |
| `docs/roadmap/roadmap.json` | newline appended | none | sf |

Runtime trace of the newer `sf` test files, each run alone with a preload. Paths read in the clone outside `packages/` and `node_modules/`:

| test file | without preload | with preload | outside paths |
|---|---|---|---|
| dashboard-cli | exit 0, 11 tests, 0 fail, 0 skipped | exit 0, 11 tests, 0 fail, 0 skipped | `docs/ONBOARDING.md` `docs/roadmap/roadmap.json` `tsconfig.base.json` |
| dashboard-data | exit 0, 19 tests, 0 fail, 0 skipped | exit 0, 19 tests, 0 fail, 0 skipped | `tsconfig.base.json` |
| dashboard-http | exit 0, 6 tests, 0 fail, 0 skipped | exit 0, 6 tests, 0 fail, 0 skipped | `tsconfig.base.json` |
| dashboard-read | exit 0, 7 tests, 0 fail, 0 skipped | exit 0, 7 tests, 0 fail, 0 skipped | `tsconfig.base.json` |
| dashboard-terminals-view | exit 0, 2 tests, 0 fail, 0 skipped | exit 0, 2 tests, 0 fail, 0 skipped | `tsconfig.base.json` |
| merge-candidate-checks | exit 0, 10 tests, 0 fail, 0 skipped | exit 0, 10 tests, 0 fail, 0 skipped | `tsconfig.base.json` |
| onboard | exit 0, 21 tests, 0 fail, 0 skipped | exit 0, 21 tests, 0 fail, 0 skipped | `.nvmrc` `tsconfig.base.json` |
| onboard-preflight | exit 0, 29 tests, 0 fail, 0 skipped | exit 0, 29 tests, 0 fail, 0 skipped | `.nvmrc` `tsconfig.base.json` |
| onboard-starter | exit 0, 2 tests, 0 fail, 0 skipped | exit 0, 2 tests, 0 fail, 0 skipped | `tsconfig.base.json` |
| timing | exit 0, 5 tests, 0 fail, 0 skipped | exit 0, 5 tests, 0 fail, 0 skipped | `tsconfig.base.json` |

### Cleanup

- Processes of this run stopped at the end: 0.
- New `sf*` entries left in `/tmp` and the temporary directory: none.
- `git status` of this worktree shows nothing outside `spikes/turbo-local-cache/`.
<!-- sound:end -->

## Step 3: reading the results

### Scope of invalidation

- **`inputs` misses the packages that declare the path**, and no others. Declaring one too few leaves that package hitting.
- **`globalDependencies` misses all seven** for any of its paths, also `contracts`, `hc`, `journal` and `wt`, for which the inventory lists no read of them (`tsconfig.base.json` aside). It needs one list and no mapping to packages, and it gives up those hits.
- **Neither configuration declares dependencies.** A change in an imported package still does not miss its importers, except `journal` for `agents`, which is listed as a path. A sound configuration needs that as well (task edges or inputs); it was not built here.
- A configuration change changes hashes by itself, so compare a column with its own "before", not across columns.

### Inventory at the pin

It starts from [the task cache spike](../task-cache/REPORT.md), step 2. "Newer" rows are reads that its table does not have.

| read | by | evidence here |
|---|---|---|
| `.factory/**` | `agents`, `definition`, `sf` | mutation above (`agents`); hashes |
| `AGENTS.md`, `docs/adr/README.md` | `agents`, `definition`, `sf` (guidance) | removal above (`definition`) |
| `CLAUDE.md`, `.config/wt.toml` (absent; presence is read) | the same three | the older inventory only |
| `packages/journal/` files | `agents` | the older inventory only |
| `skills/sf-driver/**` | `sf` | mutation above |
| newer: `docs/ONBOARDING.md`, `docs/roadmap/roadmap.json` | `sf` `dashboard-cli.test.ts` | trace |
| newer: `package.json`, `package-lock.json`, `turbo.json`, `.gitignore`, `node_modules/turbo`, `node_modules/@turbo` | `sf` `root-test-runner.test.ts` (copies, reads and links them) | read in the code only; the file was not run, because it runs `turbo run test` in a fixture |
| newer: `.nvmrc` | `sf` `onboard.test.ts`, `onboard-preflight.test.ts`, through `src/onboard-preflight.ts` | trace |
| `tsconfig.base.json` | every traced test file | trace; its change misses nothing in the baseline |

- The `dashboard-cli` test compares what the server returns with its own read of the same file. From the code, an edit of the text cannot fail it, and a removal or a move can. Neither was run.
- The root runner test also depends on the installed Turbo, which it links from `node_modules`.

### Maintenance, and what an omission hides

A list of paths has to change with every new read, in the same commit as the test or source that reads. Nothing in Turborepo reports a missing entry: the result is a hit that replays an old pass. The reads are often indirect (guidance named in `.factory/`, `.nvmrc` read by a source file), so searching test files is not enough. A trace like this one sees only what the run reaches, and JavaScript reads and imports only, not what `git`, `wt`, `hc` or `pi` read.

What no path list covers:

- **Tools and runtime:** Node, npm, `git`, `wt`, `hc`, `pi`, `gpg`, the platform, and installed `node_modules` that differ from the lockfile. A replay keeps a pass that an older tool gave.
- **`git`, `wt` and `hc` state:** shown for the default branch above. Global git config, a running `hc` server and its config are of the same kind.
- **Environment:** each variable has to be named in `env` or `globalEnv`. In loose mode an unnamed one reaches the test and not the hash.
- **Intermittent results:** one pass of a flaky or load-dependent test is replayed until an input changes, and a later failure is never seen.

Ways to limit this (not built): run the tests that read the live repository or tool state uncached; put a digest of tool versions into `globalEnv`; force a full run at some interval.

### Not verified in step 3

- Dry hashes only: no cache was written or restored in this step.
- A passing result turning into a failing one for the newer reads, `.nvmrc`, `tsconfig.base.json`, the `journal` files, `CLAUDE.md` and `.config/wt.toml`. The hash effect of the last three kinds was not measured either.
- Tool version, platform, `PATH` and other variables than `HC_SESSION`.
- The other `sf` test files: they were not traced again. The older inventory classified them from their text.
- `root-test-runner.test.ts` was not run or traced.
- Test files that load `sf/test/env.ts` use the real `hc`, `wt` and `git` in a throwaway session and roots of their own. What those read was not traced.
- One exploratory run of `sound`, before it gave test runs their own `TMPDIR`, left test sandboxes in the per-user temporary directory: `sfo-boLY1o`, `sfob-80e0DB`, and up to 58 `sf-agents-*` among about 11,000 of that name. They were not removed, because ownership of each could not be shown. The final run left no new `sf*` entry.

`sf check` (spiker attempt 3): `typecheck passed`, `test passed: no files to run`. Its typecheck does not cover `spikes/`; the spike has no test files. No API credit was spent.

## Step 4: closing checks

### Stored data

- `run.mjs estimate` printed a block equal (`diff`) to the one in this file.
- `run.mjs totals` recomputed the hit and rerun counts from the replay cells. They equal the summary lines of the replay.
- The step 2 wall times, package times and loads equal those in its `data.json`, which was still in that session's scratchpad: `/private/tmp/claude-502/s/336166145728/scratchpad/run1/data.json`. It is temporary and not committed.
- `guard-test`, `verify-config`, `replay`, `sound` and `time` were not run again. Step 4 added the `totals` phase to `run.mjs` and changed no other phase.

### Cap and ledger

The count under [Status](#status) is **1 of 2**, one slot unused. The guard takes the higher of that line and its ledger, so the report alone keeps the count.
The ledger, `sf-spike-turbo-local-cache-ledger.json` in the per-user temporary directory, is **left in place**: `sf rm` refused it ("it is outside the worktree"), and it was not deleted another way. It holds `{"used":1}`.

`sf check` (spiker attempt 4): `typecheck passed`, `test passed: no files to run`. The typecheck does not cover `spikes/`, and the spike has no test files.

### Cleanup

- No `sf-turbo-cache-*` root and no `/tmp/sfh-*` home was left, no process named one, and `git worktree list` showed no worktree of the spike.
- Source checkout, read only: `git status --porcelain` empty, `turbo.json` unchanged, and `.turbo/cache` empty (0 files; directory time 27 Dec 03:46 local), also after this attempt's `sf check`.
- **Not removed, because ownership cannot be shown:**
  - `sfo-boLY1o` and `sfob-80e0DB` in the per-user temporary directory. Both are empty and were created in the same second, 04:50:46. The prefixes are those of `onboard-preflight.test.ts` and `onboard.test.ts`, which `sound` runs, but any run of those tests on this machine uses them, and `sound` runs one file at a time, which does not explain the shared second.
  - `sf-agents-*` directories created at 04:39, 04:46 and 04:50. Three `agents` test files use that name, and so does every other run of them on this machine. Step 2's cold run also used the user's temporary directory.

<!-- replay:start -->
## First-parent landings

Pin `36b8608b0f3ba3f2eed74c62f64695e40b232442`. 483 first-parent commits walked, 346 with UTC committer time >= 2026-12-26T00:00:00Z, 47 dropped (no path outside docs/roadmap/), 299 replayed, oldest first. First 5cca6b3, last 8d3c590.

| package | hits / dry results | missing |
|---|---|---|
| @sf/agents | 280/299 (93.6%) | 0 |
| @sf/contracts | 285/299 (95.3%) | 0 |
| @sf/definition | 289/299 (96.7%) | 0 |
| @sf/hc | 294/299 (98.3%) | 0 |
| @sf/journal | 293/299 (98.0%) | 0 |
| @sf/sf | 110/299 (36.8%) | 0 |
| @sf/wt | 295/299 (98.7%) | 0 |

- All packages (computed): 1846/2093 (88.2%); 1846 hits + 247 misses + 0 missing = 299 × 7.
- @sf/sf share of all hits (computed): 110/1846 (6.0%).
- Package-touching (computed): 201 entries; all packages 1174/1407 (83.4%); @sf/sf 14/201 (7.0%).
- Other (computed): 98 entries; all packages 672/686 (98.0%); @sf/sf 96/98 (98.0%).
- Dry failures: none.

- Task edges in all dry results (measured): none.
- Manifest dependencies at the pin, which are not task edges here: @sf/agents → @sf/contracts, @sf/definition; @sf/contracts → none; @sf/definition → @sf/contracts; @sf/hc → @sf/contracts; @sf/journal → @sf/contracts; @sf/sf → @sf/agents, @sf/contracts, @sf/definition, @sf/hc, @sf/journal, @sf/wt; @sf/wt → @sf/contracts.

Cells, in column order: `H` computed hit, `m` computed miss, `-` missing. Paths are listed for entries with a hit.

| commit | committed (UTC) | agents contracts definition hc journal sf wt | changed paths |
|---|---|---|---|
| 5cca6b3 | 12-26T04:18:21 | `mmmmmmm` | 10 paths, packages |
| 03215ec | 12-26T04:18:42 | `HHHHHHH` | docs/plan/BACKLOG.md |
| 0001d6b | 12-26T05:29:29 | `HHHHHHH` | .factory/factory.yaml docs/plan/BACKLOG.md |
| 609cdd2 | 12-26T05:55:16 | `HHHHHHH` | spikes/mcp-events/{emit.ts,outbox.ts,package-lock.json,package.json,server.ts,tsconfig.json} spikes/mcp-events/test/events.test.ts |
| 3888361 | 12-26T06:26:18 | `HHHHHHH` | spikes/pi-driver/{.gitignore,driver.ts,fake-sf.ts,package-lock.json,package.json,say.ts,tsconfig.json} spikes/pi-driver/test/{child.ts,driver.test.ts} |
| 6bc30bb | 12-26T06:36:05 | `HHHHHHH` | docs/adr/{0035-one-long-lived-driver-per-project.md,README.md} |
| 553d31b | 12-26T06:39:32 | `HHHHHHH` | herdr-app/mods/sf-roster/{main.js,rows.js} herdr-app/test/sf.sh |
| 194bb06 | 12-26T06:45:54 | `HHHHHHH` | herdr-app/install.sh herdr-app/layouts/{factory-carbon.json,factory-carbon.svg} herdr-app/mods/sf-carbon-bar/{main.js,mod.json} herdr-app/mods/sf-carbon-desk/{main.js,mod.json,rows.js} |
| 9d2fe26 | 12-26T06:52:22 | `HHHHHHH` | herdr-app/mods/sf-carbon-desk/{main.js,rows.js} herdr-app/test/sf.sh |
| 9889f6c | 12-26T07:22:22 | `HHHHHHH` | AGENTS.md docs/adr/{0036-a-spiker-runs-spikes.md,README.md} |
| 774f720 | 12-26T07:25:38 | `HHmHHHH` | .factory/factory.yaml .factory/workers/spiker/worker.md packages/definition/test/load.test.ts |
| ac4704f | 12-26T07:28:28 | `HHHHHmH` | packages/sf/src/draft.ts packages/sf/test/draft.test.ts |
| 8846af2 | 12-26T07:31:21 | `HHHHHHH` | .factory/workers/curator/worker.md .factory/workers/foreman/worker.md |
| e5478fe | 12-26T09:13:31 | `HHHHHHH` | spikes/bun-port/{REPORT.md,lock.mjs,measure.sh,synth.mjs,time.mjs} spikes/bun-port/results/start.tsv |
| 2d88749 | 12-26T09:13:32 | `HHHHHHH` | spikes/bun-port/{REPORT.md,children.mjs,measure.sh,tests.mjs} spikes/bun-port/results/tests-small.tsv spikes/bun-port/results/tests-small/{agents-bun-file.txt,agents-bun-test.txt,agents-node.txt,contracts-bun-file.txt,contracts-bun-test.txt,contracts-node.txt,definition-bun-file.txt,definition-bun-test.txt,definition-node.txt,hc-bun-file.txt,hc-bun-test.txt,hc-node.txt,journal-bun-file.txt,journal-bun-test.txt,journal-node.txt,wt-bun-file.txt,wt-bun-test.txt,wt-node.txt} |
| 11a0a96 | 12-26T09:15:24 | `HHHHHHH` | docs/plan/BACKLOG.md spikes/bun-port/{REPORT.md,measure.sh,readonly.mjs,tests.mjs} spikes/bun-port/results/tests-sf.tsv spikes/bun-port/results/tests-sf/{sf-bun-file.txt,sf-bun-test.txt,sf-node-2.txt,sf-node.txt} |
| 19130c6 | 12-26T09:28:00 | `HHHHHHH` | docs/adr/{0037-a-lead-orders-the-queue.md,README.md} |
| 9a61bf5 | 12-26T09:32:24 | `HmmHHmH` | packages/contracts/src/definition.ts packages/definition/src/{blueprint.ts,roles.ts} packages/definition/test/load.test.ts packages/sf/src/{start.ts,wake.ts} packages/sf/test/wake.test.ts |
| 79197ad | 12-26T09:38:06 | `HHHHHmH` | packages/sf/src/{curate.ts,db.ts} packages/sf/test/{curate.test.ts,lead-store.test.ts,proofs.test.ts,waits.test.ts} |
| 72e7aef | 12-26T09:41:31 | `HHHHHmH` | packages/sf/src/db.ts packages/sf/test/lead-store.test.ts |
| 9b161c7 | 12-26T09:45:24 | `HHHHHmH` | packages/sf/src/{db.ts,detach.ts} packages/sf/test/lead-store.test.ts |
| f3765d9 | 12-26T09:50:40 | `HHHHHHH` | herdr-app/mods/sf-carbon-desk/rows.js herdr-app/mods/sf-roster/rows.js herdr-app/test/sf.sh |
| c184473 | 12-26T10:00:49 | `HHHHHHH` | docs/roadmap/{index.html,serve.ts} package.json |
| adbc3eb | 12-26T10:04:08 | `HHHHHmH` | packages/sf/src/{db.ts,lead-pi.ts,lead.ts} packages/sf/test/{lead-run.test.ts,lead-store.test.ts} |
| a14e162 | 12-26T10:07:44 | `HHHHHmH` | packages/sf/test/env.ts |
| 158df6a | 12-26T10:13:27 | `HHHHHHH` | docs/brand/churn.md docs/roadmap/roadmap.json |
| 36caf7f | 12-26T10:15:24 | `HHHHHmH` | docs/adr/{0038-a-new-order-waits-for-the-leads-run.md,README.md} packages/sf/src/{db.ts,wake.ts} packages/sf/test/{lead-store.test.ts,proofs.test.ts,waits.test.ts} |
| 55cc895 | 12-26T10:27:45 | `HHHHHmH` | packages/sf/src/{curate.ts,detach.ts,lead-run.ts,main.ts,order.ts,reconcile.ts} packages/sf/test/{env.ts,lead-hand-in.test.ts,lead-store.test.ts,wake.test.ts} |
| cbf987b | 12-26T10:36:40 | `HHHHHmH` | packages/sf/src/{db.ts,main.ts,order.ts} packages/sf/test/release.test.ts |
| 4bab1c9 | 12-26T10:41:10 | `HHHHHmH` | packages/sf/src/{db.ts,detach.ts,lead-pi.ts,lead-run.ts,main.ts,reconcile.ts} packages/sf/test/{lead-run.test.ts,lead-store.test.ts} |
| d549b8f | 12-26T10:41:10 | `HHHHHmH` | packages/sf/src/{merge.ts,wake.ts} packages/sf/test/{lead-hand-in.test.ts,lead-rerun.test.ts} |
| 023a211 | 12-26T10:47:58 | `HHmHHHH` | .factory/workers/lead/worker.md packages/definition/test/load.test.ts |
| 5d541fa | 12-26T10:54:10 | `HHHHmHH` | docs/plan/BACKLOG.md packages/journal/src/brief.ts packages/journal/test/brief.test.ts |
| c62af69 | 12-26T11:00:47 | `HHHHHmH` | packages/sf/test/{env.ts,memory.test.ts,waits.test.ts,wake.test.ts} |
| deaeb00 | 12-26T11:07:10 | `HHHHHmm` | packages/sf/src/{attempt.ts,checks.ts} packages/sf/test/{proofs.test.ts,signals.test.ts} packages/wt/src/index.ts |
| 92df62c | 12-26T11:13:17 | `HHHHHmH` | packages/sf/src/{detach.ts,main.ts,wake.ts} packages/sf/test/{canary.test.ts,curate.test.ts,env.ts,lead-hand-in.test.ts,lead-rerun.test.ts,lead-store.test.ts,memory.test.ts,merge.test.ts,queue.test.ts,release.test.ts,waits.test.ts,wake.test.ts} |
| 8b9a659 | 12-26T11:20:26 | `HHHHHmH` | packages/sf/src/db.ts packages/sf/test/{outbox.test.ts,proofs.test.ts} |
| cff48a5 | 12-26T11:20:26 | `HHHHHmH` | packages/sf/src/db.ts packages/sf/test/outbox.test.ts |
| 6541309 | 12-26T11:26:04 | `HHHHHmH` | docs/adr/{0043-the-outbox-holds-outward-events.md,README.md} packages/sf/src/{db.ts,main.ts} packages/sf/test/outbox.test.ts |
| c5e9bd6 | 12-26T11:32:29 | `HHHHHmH` | packages/sf/test/{check.test.ts,conflict.test.ts,env.ts,memory.test.ts,merge.test.ts,proofs.test.ts,queue.test.ts,sf.test.ts,waits.test.ts,wake.test.ts} |
| 0ac2870 | 12-26T12:02:03 | `HHHHHmH` | docs/adr/{0041-an-unchecked-order-is-proved-by-every-check.md,README.md} docs/plan/BACKLOG.md packages/sf/src/{db.ts,merge.ts} packages/sf/test/merge.test.ts |
| 78ce700 | 12-26T12:16:36 | `mmmmmmm` | 1 paths |
| c16ef98 | 12-26T12:21:18 | `HHHHHmH` | docs/adr/{0044-a-key-makes-a-command-run-once.md,README.md} packages/sf/src/{db.ts,main.ts,order.ts} packages/sf/test/{curate.test.ts,proofs.test.ts} |
| 947a5d2 | 12-26T12:21:18 | `HHHHHmH` | packages/sf/src/{curate.ts,main.ts} packages/sf/test/curate.test.ts |
| 2cab3a5 | 12-26T12:25:11 | `HHHHHmH` | packages/sf/src/{main.ts,wake.ts} packages/sf/test/wake.test.ts |
| 5956ea8 | 12-26T12:28:20 | `HHHHHmH` | packages/sf/test/{curate.test.ts,lead-store.test.ts} |
| 8c8c892 | 12-26T12:37:07 | `mHHHHmH` | docs/adr/{0033-a-worker-runs-checks-and-a-pass-is-proof.md,0036-a-spiker-runs-spikes.md,0045-a-worker-deletes-a-file-with-sf-rm.md,README.md} docs/plan/BACKLOG.md packages/agents/src/claude-code.ts packages/agents/test/{claude-code.test.ts,claude-code.test.ts.snapshot} packages/sf/src/{main.ts,rm.ts,start.ts} packages/sf/test/conflict.test.ts |
| e2acd00 | 12-26T12:37:46 | `HHHHHmH` | docs/plan/BACKLOG.md packages/sf/src/{db.ts,detach.ts,main.ts,reconcile.ts} packages/sf/test/{lead-hand-in.test.ts,lead-store.test.ts,proofs.test.ts,queue.test.ts,waits.test.ts} |
| 959f822 | 12-26T12:48:08 | `mHHHmHH` | packages/agents/src/claude-code.ts packages/agents/test/claude-code.test.ts.snapshot packages/journal/src/paths.ts packages/journal/test/files.test.ts |
| c944c9e | 12-26T12:51:11 | `HHHHHmH` | docs/adr/{0034-the-roster-shows-a-foremans-merge.md,0039-the-roster-shows-every-merge.md,README.md} packages/sf/src/{curate.ts,db.ts,merge.ts,reconcile.ts,roster.ts,wake.ts} packages/sf/test/{merge.test.ts,proofs.test.ts,tools.test.ts} |
| 47bb466 | 12-26T13:02:56 | `HHHHHmH` | docs/adr/{0042-the-roster-shows-a-running-foreman.md,README.md} packages/sf/src/{db.ts,roster.ts,wake.ts} packages/sf/test/{proofs.test.ts,wake.test.ts} |
| 5a6b2a0 | 12-26T13:13:10 | `HHHHHmH` | docs/plan/BACKLOG.md herdr-app/mods/sf-carbon-desk/{main.js,rows.js} herdr-app/mods/sf-roster/{main.js,rows.js} herdr-app/test/sf.sh packages/sf/src/roster.ts packages/sf/test/{merge.test.ts,proofs.test.ts} |
| 9285db8 | 12-26T13:21:56 | `HHHHHmH` | docs/adr/{0040-a-dead-merge-is-started-again.md,README.md} docs/plan/BACKLOG.md packages/sf/src/{db.ts,reconcile.ts} packages/sf/test/{merge.test.ts,proofs.test.ts,tools.test.ts} |
| 4c4b372 | 12-26T13:28:27 | `HHHHHmH` | packages/sf/src/{db.ts,roster.ts} packages/sf/test/{merge.test.ts,proofs.test.ts} |
| 810b7e3 | 12-26T13:32:39 | `HHHHHHH` | herdr-app/mods/sf-roster/rows.js herdr-app/test/sf.sh |
| 8b603de | 12-26T13:36:49 | `HHHHHHH` | herdr-app/mods/sf-carbon-desk/{main.js,rows.js} |
| f394da7 | 12-26T13:44:35 | `HHHHHHH` | docs/plan/BACKLOG.md herdr-app/mods/sf-carbon-desk/{main.js,rows.js} herdr-app/mods/sf-roster/{main.js,rows.js} herdr-app/test/sf.sh |
| dffdeb0 | 12-26T13:45:10 | `HHHHHmH` | packages/sf/src/{db.ts,merge.ts,order.ts,roster.ts} packages/sf/test/{merge.test.ts,proofs.test.ts} |
| 974acf5 | 12-26T13:56:00 | `HHHHHHH` | herdr-app/mods/sf-carbon-desk/{main.js,rows.js} herdr-app/mods/sf-roster/rows.js herdr-app/test/sf.sh |
| fe8ea21 | 12-26T14:03:23 | `HHHHHHH` | docs/plan/BACKLOG.md herdr-app/mods/sf-carbon-desk/{main.js,rows.js} herdr-app/mods/sf-intake/main.js |
| 0056729 | 12-26T14:08:31 | `HHHHHmH` | packages/sf/src/{attempt.ts,check.ts,db.ts,merge.ts,order.ts,pi.ts,state.ts,wake.ts} packages/sf/test/state.test.ts |
| 2b5a93b | 12-26T14:08:31 | `HHHHHmH` | packages/sf/test/state.test.ts |
| 1d09c93 | 12-26T14:19:30 | `HHHHHmH` | packages/sf/src/{db.ts,main.ts,roster.ts,state.ts} packages/sf/test/{state.test.ts,wake.test.ts} |
| 6550334 | 12-26T14:24:39 | `HHHHHmH` | packages/sf/src/{curate.ts,curator-pi.ts,db.ts,state.ts} packages/sf/test/{canary.test.ts,curator.test.ts,state.test.ts} |
| b309c5a | 12-26T14:49:04 | `HHHHHmH` | packages/sf/src/{db.ts,lead-pi.ts,lead-run.ts,order.ts,state.ts} packages/sf/test/{lead-rerun.test.ts,lead-run.test.ts,release.test.ts,state.test.ts} |
| 1a570f0 | 12-26T14:49:04 | `HHHHHmH` | packages/sf/src/{start.ts,wake.ts} packages/sf/test/{sf.test.ts,start.test.ts} |
| 682eca2 | 12-26T14:49:04 | `HHHHHmH` | README.md docs/plan/BACKLOG.md packages/sf/src/{curate.ts,order.ts,start.ts,state.ts} packages/sf/test/{curate.test.ts,env.ts,lead-hand-in.test.ts,signals.test.ts,state.test.ts} |
| 15b6a77 | 12-26T15:24:38 | `HHHHHmH` | packages/sf/src/{curate.ts,db.ts,main.ts,state.ts} packages/sf/test/{move.test.ts,state.test.ts} |
| eb80096 | 12-26T15:34:48 | `HHHHHmH` | docs/plan/BACKLOG.md packages/sf/src/{main.ts,move.ts} packages/sf/test/{move.test.ts,sf.test.ts} |
| eb8acd0 | 12-26T15:35:58 | `HHHHHHH` | docs/plan/BACKLOG.md docs/roadmap/roadmap.json |
| 13d830c | 12-26T15:46:53 | `HHmHHHH` | .factory/workers/curator/worker.md .factory/workers/foreman/worker.md .factory/workers/lead/worker.md packages/definition/test/load.test.ts |
| 46f366b | 12-26T15:54:46 | `HHHHHHH` | docs/plan/BACKLOG.md |
| b68146f | 12-26T16:00:07 | `HHHHHmH` | packages/sf/src/main.ts packages/sf/test/sf.test.ts |
| 1403c01 | 12-26T16:18:08 | `HHHHHmH` | docs/plan/BACKLOG.md packages/sf/src/{db.ts,main.ts} packages/sf/test/outbox.test.ts |
| 8b3a563 | 12-26T16:18:46 | `HHHHHHH` | docs/adr/{0032-the-curator-turns-a-request-into-work-orders.md,0035-one-long-lived-driver-per-project.md,0046-external-requests-wait-for-hand-in.md,0047-the-project-driver-runs-in-hc.md,README.md} |
| 83de8a4 | 12-26T16:30:22 | `HHHHHHH` | docs/plan/BACKLOG.md |
| 9d5a96a | 12-26T16:42:06 | `HmmHHmH` | packages/contracts/src/definition.ts packages/definition/src/{blueprint.ts,roles.ts} packages/definition/test/load.test.ts packages/sf/src/{start.ts,wake.ts} packages/sf/test/wake.test.ts |
| c22a1c8 | 12-26T17:21:17 | `HHHHHHH` | .factory/factory.yaml |
| 07cba16 | 12-26T17:27:25 | `HHHHHmH` | packages/sf/src/osc7577.ts packages/sf/test/osc7577.test.ts |
| 361d9ca | 12-26T17:37:06 | `HmHHHHH` | packages/contracts/src/hc.ts |
| 26ed1c1 | 12-26T17:37:06 | `HHHmHHH` | packages/hc/src/index.ts |
| b90c619 | 12-26T17:37:07 | `HHHmHHH` | packages/hc/test/fake.test.ts |
| 8a44a4a | 12-26T17:50:21 | `HmmHHmH` | packages/contracts/src/definition.ts packages/definition/schemas/x-sf.schema.json packages/definition/src/benchmarks.ts packages/definition/test/load.test.ts packages/sf/src/{attempt.ts,check.ts,checks.ts,db.ts} |
| e080231 | 12-26T17:55:47 | `HHHHHmH` | packages/sf/src/{check.ts,checks.ts,db.ts} packages/sf/test/check.test.ts |
| d931eaf | 12-26T18:02:44 | `HmHHHmH` | packages/contracts/src/definition.ts packages/sf/src/{attempt.ts,check.ts,checks.ts,main.ts} packages/sf/test/check.test.ts |
| 6d87201 | 12-26T18:27:56 | `HHHHHmH` | packages/sf/src/merge.ts packages/sf/test/{check.test.ts,merge.test.ts} |
| 3f69e86 | 12-26T18:27:56 | `mHHHHHH` | .factory/factory.yaml .factory/workers/implementer/worker.md AGENTS.md docs/adr/{0033-a-worker-runs-checks-and-a-pass-is-proof.md,0041-an-unchecked-order-is-proved-by-every-check.md,0048-named-tests-at-the-station-full-checks-at-merge.md,README.md} packages/agents/test/claude-code.test.ts |
| 08e945d | 12-26T19:23:08 | `HHHHHHH` | docs/adr/{0049-a-review-approves-each-change.md,README.md} |
| 709b9aa | 12-26T19:23:08 | `HHHHmmH` | packages/journal/src/brief.ts packages/journal/test/brief.test.ts packages/sf/src/{attempt.ts,db.ts,review.ts,start.ts} packages/sf/test/{outbox.test.ts,proofs.test.ts,review.test.ts} |
| c3a3bc6 | 12-26T19:23:08 | `HHHHHmH` | herdr-app/mods/sf-carbon-desk/rows.js herdr-app/mods/sf-roster/rows.js packages/sf/src/{db.ts,foreman.ts,memory.ts,merge.ts,prompt.ts,wake.ts} packages/sf/test/{memory-page.test.ts,review.test.ts,tools.test.ts} |
| debe7f9 | 12-26T19:23:08 | `HHHHHmH` | packages/sf/src/{db.ts,foreman.ts,prompt.ts,wake.ts} packages/sf/test/{review.test.ts,tools.test.ts} |
| 3deb27b | 12-26T19:23:08 | `HHHHHmH` | packages/sf/src/{db.ts,prompt.ts,wake.ts} packages/sf/test/{fake.ts,review.test.ts} |
| 18c1b5f | 12-26T19:23:09 | `HHHHHmH` | .factory/workers/foreman/worker.md .factory/workers/reviewer/worker.md packages/sf/test/review.test.ts |
| de4acc0 | 12-26T19:33:45 | `HHHHHHH` | docs/adr/{0050-each-project-has-one-test-line.md,README.md} |
| 23d8853 | 12-26T19:37:27 | `HHHHHmH` | packages/sf/src/checks.ts packages/sf/test/test-line.test.ts |
| 1cdab3d | 12-26T19:42:22 | `HHHHHmH` | packages/sf/src/{checks.ts,db.ts,test-line.ts} packages/sf/test/{move.test.ts,test-line.test.ts} |
| d4ab5d1 | 12-26T19:47:51 | `HHHHHmH` | packages/sf/src/{db.ts,merge.ts,reconcile.ts,test-line.ts} packages/sf/test/test-line.test.ts |
| bb2ef28 | 12-26T19:52:15 | `HHHHHmH` | packages/sf/src/{db.ts,roster.ts} packages/sf/test/{proofs.test.ts,test-line.test.ts} |
| ebd8984 | 12-26T19:57:31 | `HHHHHmH` | docs/adr/0050-each-project-has-one-test-line.md packages/sf/src/{db.ts,test-line.ts} packages/sf/test/{move.test.ts,test-line.test.ts} |
| 91b7e28 | 12-26T21:03:05 | `HHHHHmH` | packages/sf/src/start.ts packages/sf/test/{check.test.ts,conflict.test.ts,foreman-factory.ts,proofs.test.ts,review.test.ts} |
| ae585cf | 12-26T21:03:05 | `mHHHHHH` | packages/agents/src/claude-code.ts packages/agents/test/{claude-code.test.ts,claude-code.test.ts.snapshot} |
| 8b5d21e | 12-26T21:03:05 | `mHHHHHH` | .factory/factory.yaml .factory/stages/implement.md .factory/workers/implementer/worker.md packages/agents/test/claude-code.test.ts |
| 7f09347 | 12-26T21:03:05 | `mHHHHmH` | .factory/factory.yaml .factory/workers/implementer/worker.md AGENTS.md docs/adr/{0033-a-worker-runs-checks-and-a-pass-is-proof.md,0048-named-tests-at-the-station-full-checks-at-merge.md,0051-an-implementer-runs-only-the-typecheck.md,README.md} packages/agents/test/claude-code.test.ts packages/sf/src/start.ts packages/sf/test/{check.test.ts,conflict.test.ts,review.test.ts} |
| 3aa6228 | 12-26T21:26:37 | `HHHHHmH` | packages/sf/src/review.ts packages/sf/test/review.test.ts |
| a2c9c5e | 12-26T21:27:04 | `HHHHHHH` | docs/adr/0049-a-review-approves-each-change.md |
| 2d1dbae | 12-26T21:34:17 | `HHHHHHH` | spikes/open-factory-spec/{REPORT.md,inspect-upstream.sh} |
| f9b2762 | 12-26T21:34:17 | `HHHHHHH` | spikes/open-factory-spec/REPORT.md |
| d7a2694 | 12-26T21:34:17 | `HHHHHHH` | spikes/open-factory-spec/{REPORT.md,inspect-upstream.sh} |
| 7fff3d1 | 12-26T21:35:02 | `HHHHHHH` | spikes/open-factory-spec/REPORT.md |
| 5c96a60 | 12-26T21:37:58 | `HHHHHHH` | spikes/open-factory-spec/REPORT.md |
| 22f0119 | 12-26T21:47:22 | `HHHHHHH` | .factory/workers/curator/worker.md |
| c51ceac | 12-26T21:47:22 | `HHHHHmH` | packages/sf/src/db.ts packages/sf/test/move.test.ts |
| f0e66f9 | 12-26T21:47:23 | `HHHHHmH` | packages/sf/src/{curate.ts,db.ts} packages/sf/test/{feature-branch.test.ts,move.test.ts} |
| 09e556b | 12-26T21:47:23 | `HHHHHmH` | packages/sf/src/start.ts packages/sf/test/feature-branch.test.ts |
| 0dce106 | 12-26T21:47:23 | `HHHHHmH` | packages/sf/src/merge.ts packages/sf/test/feature-branch.test.ts |
| f3dd43e | 12-26T21:47:23 | `HHHHHmH` | packages/sf/test/feature-branch.test.ts |
| d130450 | 12-26T21:47:23 | `HHHHHHH` | docs/adr/{0052-slices-land-on-a-feature-branch.md,README.md} |
| 6432197 | 12-26T21:47:23 | `HHHHHmH` | packages/sf/test/{feature-branch.test.ts,move.test.ts} |
| 8f42174 | 12-26T21:58:58 | `HHHHHHH` | spikes/sf-tests/{REPORT.md,merge-timings.mjs} |
| f2b10a5 | 12-26T21:58:58 | `HHHHHHH` | spikes/sf-tests/{REPORT.md,profile-file.mjs,profile-hooks.cjs} |
| f98ab17 | 12-26T21:58:58 | `HHHHHHH` | spikes/sf-tests/{REPORT.md,analysis.mjs,chosen.mjs,profile-file.mjs,run-pairs.mjs,shared-costs.mjs,shared-costs.ts,step3-output.txt,windows.mjs} |
| f3d869a | 12-26T22:01:13 | `HHHHHHH` | spikes/sf-tests/REPORT.md |
| 9a13754 | 12-26T22:06:47 | `HHHHHHH` | spikes/sf-tests/{REPORT.md,merge-timings.mjs} |
| 10aa1a1 | 12-26T22:13:10 | `HHHHHHH` | spikes/sf-tests/{REPORT.md,analysis.mjs,chosen.mjs,profile-file.mjs,run-pairs.mjs,shared-costs.mjs,shared-costs.ts,step3-output.txt,windows.mjs} |
| aa723ad | 12-26T22:18:15 | `HHHHHHH` | spikes/sf-tests/{REPORT.md,merge-timings.mjs} |
| a101858 | 12-26T22:20:51 | `HHHHHHH` | spikes/sf-tests/REPORT.md |
| a16393a | 12-26T22:23:09 | `HHHHHHH` | spikes/sf-tests/REPORT.md |
| 63a31ab | 12-26T22:31:08 | `HHHHHmH` | packages/sf/src/{curate.ts,db.ts,review.ts} packages/sf/test/{feature-branch.test.ts,lead-store.test.ts,move.test.ts} |
| 34ca86e | 12-26T22:31:09 | `HHHHHmH` | packages/sf/src/{db.ts,review.ts,start.ts,wake.ts} packages/sf/test/{feature-sections.test.ts,merge.test.ts} |
| 63a337f | 12-26T22:31:09 | `HHHHHmH` | packages/sf/src/{attempt.ts,check.ts,start.ts} packages/sf/test/check.test.ts |
| 33a5f87 | 12-26T22:31:09 | `HHHHHmH` | packages/sf/src/{db.ts,merge.ts,prompt.ts,wake.ts} packages/sf/test/tools.test.ts |
| 927dd6c | 12-26T22:31:09 | `HHHHHmH` | packages/sf/src/{db.ts,foreman.ts,wake.ts} packages/sf/test/tools.test.ts |
| 0756f62 | 12-26T22:31:09 | `mHHHHmH` | .factory/factory.yaml .factory/workers/foreman/worker.md .factory/workers/tester-fixer/worker.md packages/agents/test/claude-code.test.ts packages/sf/test/review.test.ts |
| 5c63657 | 12-26T22:31:09 | `HHHHHmH` | packages/sf/test/feature-landing.test.ts |
| 8c91b5d | 12-26T22:31:09 | `HHHHHmH` | packages/sf/test/feature-landing.test.ts |
| f5ca404 | 12-26T22:31:10 | `HHHHHHH` | docs/adr/{0026-the-foreman-is-pi-run-per-event.md,0027-intake-wakes-and-the-foremans-three-tools.md,0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md,0033-a-worker-runs-checks-and-a-pass-is-proof.md,0048-named-tests-at-the-station-full-checks-at-merge.md,0049-a-review-approves-each-change.md,0050-each-project-has-one-test-line.md,0052-slices-land-on-a-feature-branch.md,0053-a-tester-fixer-finishes-a-feature.md,README.md} |
| 0323807 | 12-26T22:31:10 | `HHHHHmH` | packages/sf/test/check.test.ts |
| 5a98d8f | 12-26T22:40:41 | `HHHHHmH` | .factory/workers/foreman/worker.md packages/sf/test/{feature-landing.test.ts,tools.test.ts} |
| 368077c | 12-26T22:53:22 | `HHHHHmH` | packages/sf/src/{check-log.ts,check.ts,wake.ts} packages/sf/test/{check.test.ts,merge.test.ts,wake.test.ts} |
| 822e3ec | 12-26T22:59:11 | `HHHHHmH` | packages/sf/src/{db.ts,roster.ts} packages/sf/test/feature-landing.test.ts |
| b01bb8d | 12-26T22:59:11 | `HHHHHHH` | herdr-app/mods/sf-roster/{main.js,rows.js} herdr-app/test/sf.sh |
| 5093089 | 12-26T22:59:53 | `HHHHHHH` | AGENTS.md docs/roadmap/roadmap.json |
| a0e201e | 12-26T23:01:49 | `HHHHHHH` | herdr-app/mods/sf-roster/rows.js herdr-app/test/sf.sh |
| 4f318d4 | 12-26T23:04:17 | `HHHHHHH` | AGENTS.md docs/adr/{0023-an-approval-covers-one-change.md,0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md,0032-the-curator-turns-a-request-into-work-orders.md,0048-named-tests-at-the-station-full-checks-at-merge.md,0054-the-roster-groups-a-features-orders.md,README.md} docs/roadmap/roadmap.json herdr-app/test/sf.sh |
| 633b42d | 12-26T23:06:55 | `HHHHHHH` | docs/adr/0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md herdr-app/mods/sf-roster/rows.js herdr-app/test/sf.sh |
| a61b9f5 | 12-26T23:23:18 | `HHHHHmH` | packages/sf/test/{merge-env.ts,merge.test.ts} |
| 186e613 | 12-26T23:23:18 | `HHHHHmH` | packages/sf/test/{merge-env.ts,merge.test.ts} |
| 9d57753 | 12-26T23:23:18 | `HHHHHmH` | packages/sf/test/{merge-2.test.ts,merge.test.ts} |
| c537422 | 12-26T23:23:19 | `HHHHHmH` | packages/sf/test/{merge-2.test.ts,merge.test.ts} |
| 1ae9584 | 12-26T23:23:19 | `HHHHHmH` | packages/sf/test/{merge-3.test.ts,merge.test.ts} |
| dd07ee5 | 12-26T23:23:19 | `HHHHHmH` | packages/sf/test/{merge-3.test.ts,merge.test.ts} |
| 7395422 | 12-26T23:23:19 | `HHHHHmH` | packages/sf/test/{merge-3.test.ts,merge-env.ts,merge.test.ts} |
| 472e09f | 12-26T23:23:19 | `mHHHHmH` | packages/agents/src/stub-agent.ts packages/agents/test/stub.test.ts packages/sf/test/{proofs.test.ts,wake.test.ts} |
| 6bc9077 | 12-26T23:23:19 | `HHHHHmH` | packages/sf/test/{merge-2.test.ts,merge-3.test.ts,merge-env.ts} |
| f564712 | 12-26T23:23:20 | `HHHHHmH` | packages/sf/src/attempt.ts |
| ca848e2 | 12-26T23:23:20 | `HHHHHmH` | packages/sf/src/start.ts |
| 77624a3 | 12-26T23:23:20 | `HHHHHmH` | packages/sf/test/sf.test.ts |
| 3e137e1 | 12-26T23:26:26 | `HHHHHmH` | packages/sf/test/merge-env.ts |
| 2c314f8 | 12-26T23:31:16 | `HHHHHmH` | packages/sf/test/{feature-landing-env.ts,feature-landing.test.ts} |
| 2a0d910 | 12-26T23:31:16 | `HHHHHmH` | packages/sf/test/{feature-landing-2.test.ts,feature-landing-env.ts,feature-landing.test.ts} |
| fbddb1a | 12-26T23:31:16 | `HHHHHmH` | packages/sf/test/{feature-landing-3.test.ts,feature-landing.test.ts} |
| 658c147 | 12-26T23:35:44 | `HHHHHmH` | docs/adr/{0027-intake-wakes-and-the-foremans-three-tools.md,0055-blocked-orders-name-the-owner-action.md,README.md} packages/sf/src/{db.ts,merge.ts,roster.ts,start.ts} packages/sf/test/proofs.test.ts |
| 79dd446 | 12-26T23:35:44 | `HHHHHmH` | docs/adr/0055-blocked-orders-name-the-owner-action.md packages/sf/src/{merge.ts,start.ts} packages/sf/test/owner-action.test.ts |
| f3cfb98 | 12-26T23:42:27 | `HHHHHmH` | packages/sf/test/{outbox.test.ts,review.test.ts,waits.test.ts} |
| 9f97b4b | 12-26T23:51:34 | `HHHHHHH` | herdr-app/mods/sf-carbon-desk/rows.js |
| 8eaa844 | 12-26T23:52:13 | `HHHHHHH` | herdr-app/mods/sf-roster/rows.js |
| b11f3a7 | 12-26T23:52:59 | `HHHHHHH` | herdr-app/test/sf.sh |
| 7f0e688 | 12-26T23:59:20 | `HHHHHmH` | packages/sf/src/{db.ts,foreman.ts,wake.ts} |
| 7c719af | 12-26T23:59:20 | `HHHHHmH` | packages/sf/test/{queue.test.ts,release.test.ts,state.test.ts,tools.test.ts,wake.test.ts} |
| 6be3d45 | 12-27T00:06:25 | `HHHHHHH` | spikes/usage-allowance/{REPORT.md,measure.sh} |
| 17c2bb1 | 12-27T00:06:26 | `HHHHHHH` | spikes/usage-allowance/REPORT.md |
| 980af35 | 12-27T00:06:26 | `HHHHHHH` | spikes/usage-allowance/{REPORT.md,measure.sh} |
| b2b2a67 | 12-27T00:06:26 | `HHHHHHH` | spikes/usage-allowance/{REPORT.md,measure.sh} |
| fcf5b66 | 12-27T00:06:26 | `HHHHHHH` | spikes/usage-allowance/REPORT.md |
| 432e637 | 12-27T00:06:26 | `HHHHHHH` | spikes/usage-allowance/{REPORT.md,measure.sh} |
| ac39f05 | 12-27T00:08:09 | `HHHHHHH` | spikes/usage-allowance/REPORT.md |
| bce151e | 12-27T00:16:44 | `HHHHHmH` | packages/sf/src/{attempt.ts,db.ts,reconcile.ts} packages/sf/test/{conflict.test.ts,outbox.test.ts,proofs.test.ts,sf.test.ts} |
| 8d11664 | 12-27T00:16:45 | `HHHHHmH` | packages/sf/test/{proofs.test.ts,queue.test.ts,wake.test.ts} |
| b4afde3 | 12-27T00:20:14 | `HHHHHmH` | packages/sf/src/{attempt.ts,db.ts,reconcile.ts} packages/sf/test/{outbox.test.ts,proofs.test.ts,queue.test.ts,sf.test.ts} |
| 3af4084 | 12-27T00:21:43 | `HHHHHmH` | packages/sf/test/merge.test.ts |
| cf7832a | 12-27T00:24:43 | `HHHHHmH` | packages/sf/src/attempt.ts packages/sf/test/{proofs.test.ts,sf.test.ts,wake.test.ts} |
| 15b7c44 | 12-27T00:38:51 | `HHHHHmH` | packages/sf/src/db.ts packages/sf/test/{outbox.test.ts,owner-stop.test.ts,proofs.test.ts} |
| 0a4853c | 12-27T00:40:46 | `HHHHHmH` | packages/sf/src/{reconcile.ts,start.ts,test-line.ts} packages/sf/test/owner-stop.test.ts |
| 7b1b510 | 12-27T00:42:18 | `HHHHHmH` | packages/sf/src/attempt.ts packages/sf/test/owner-stop.test.ts |
| f6f74d1 | 12-27T00:43:03 | `HHHHHHH` | docs/adr/{0056-owner-holds-and-uncounted-stops.md,README.md} |
| acb19ad | 12-27T00:54:43 | `HHHHHmH` | packages/sf/src/{db.ts,order.ts} packages/sf/test/release.test.ts |
| 130f12a | 12-27T00:57:10 | `HHHHHmH` | packages/sf/src/db.ts packages/sf/test/release.test.ts |
| b80850c | 12-27T01:00:46 | `HHHHHmH` | packages/sf/src/{db.ts,main.ts,order.ts,wake.ts} packages/sf/test/release.test.ts |
| 8b05f0f | 12-27T01:04:09 | `HHHHHmH` | docs/adr/0056-owner-holds-and-uncounted-stops.md packages/sf/src/{db.ts,detach.ts,order.ts,wake.ts} packages/sf/test/{move.test.ts,release.test.ts} |
| 308dcb2 | 12-27T01:11:51 | `HHHHHmH` | packages/sf/src/{db.ts,wake.ts} packages/sf/test/cancel.test.ts |
| 3632713 | 12-27T01:13:35 | `HHHHHmH` | packages/sf/src/db.ts packages/sf/test/cancel.test.ts |
| 827b090 | 12-27T01:14:58 | `HHHHHmH` | packages/sf/src/{main.ts,order.ts} packages/sf/test/cancel.test.ts |
| aa3f49d | 12-27T01:15:59 | `HHHHHHH` | docs/adr/{0032-the-curator-turns-a-request-into-work-orders.md,0057-cancellation-releases-lead-waits.md,README.md} |
| 78b2043 | 12-27T01:18:20 | `HHHHHmH` | docs/adr/0057-cancellation-releases-lead-waits.md packages/sf/src/db.ts packages/sf/test/cancel.test.ts |
| c278f78 | 12-27T01:24:24 | `HHHHHmH` | packages/sf/src/{db.ts,roster.ts} packages/sf/test/{hold-roster.test.ts,proofs.test.ts} |
| 353752a | 12-27T01:25:40 | `HHHHHHH` | herdr-app/mods/sf-roster/{main.js,rows.js} herdr-app/test/sf.sh |
| 9436b3d | 12-27T01:26:52 | `HHHHHHH` | herdr-app/mods/sf-carbon-desk/{main.js,rows.js} |
| beb26b7 | 12-27T01:28:30 | `HHHHHHH` | docs/adr/{0055-blocked-orders-name-the-owner-action.md,0056-owner-holds-and-uncounted-stops.md} herdr-app/mods/sf-carbon-desk/rows.js herdr-app/mods/sf-roster/rows.js |
| 2707861 | 12-27T01:35:57 | `HHHHHmH` | packages/sf/src/{db.ts,prompt.ts} packages/sf/test/retire-task.test.ts |
| a557b69 | 12-27T01:37:52 | `HHHHHmH` | packages/sf/src/{main.ts,order.ts} packages/sf/test/retire-task.test.ts |
| bfbab36 | 12-27T01:38:38 | `HHHHHHH` | docs/adr/{0028-a-merge-lands-the-proved-commit.md,0058-retired-failures-count-as-settled.md,README.md} |
| 8363613 | 12-27T02:03:09 | `HHHHHmH` | packages/sf/src/{db.ts,wake.ts} packages/sf/test/{cancel.test.ts,outbox.test.ts,owner-stop.test.ts,proofs.test.ts,retire-task.test.ts,waits.test.ts} |
| 1cfbba1 | 12-27T02:23:18 | `HHHHHHH` | skills/sf-driver/wait.mjs |
| 6a55729 | 12-27T02:24:58 | `HHHHHmH` | packages/sf/test/driver-skill.test.ts |
| d01c823 | 12-27T02:27:08 | `HHHHHHH` | README.md skills/sf-driver/SKILL.md |
| 1702837 | 12-27T02:30:26 | `HHHHHmH` | packages/sf/test/driver-skill.test.ts |
| c7bfe01 | 12-27T03:20:53 | `mmmHHHH` | packages/agents/test/launch.test.ts packages/contracts/src/definition.ts packages/definition/schemas/user-config.schema.json packages/definition/src/user-config.ts packages/definition/test/user-config.test.ts |
| c58e741 | 12-27T03:20:53 | `HHHHHHH` | docs/adr/{0031-a-work-order-waits-for-a-free-worker.md,0035-one-long-lived-driver-per-project.md,0059-admit-workers-by-subscription-allowance.md,0060-allowance-ended-attempts-are-not-charged.md,README.md} |
| 9cb5ac2 | 12-27T03:20:53 | `mmHHHHH` | packages/agents/src/{claude-usage.ts,index.ts,launch.ts} packages/agents/test/claude-usage.test.ts packages/contracts/src/{allowance.ts,index.ts} |
| b08a1c0 | 12-27T03:20:53 | `HHHHHmH` | packages/sf/src/allowance.ts packages/sf/test/allowance.test.ts |
| 8a1eb29 | 12-27T03:20:53 | `HHHHHmH` | packages/sf/src/allowance.ts packages/sf/test/allowance.test.ts |
| 1dc2acd | 12-27T03:20:54 | `HHHHHmH` | packages/sf/src/db.ts packages/sf/test/{allowance-admission.test.ts,outbox.test.ts,owner-stop.test.ts,proofs.test.ts} |
| 075cbfe | 12-27T03:20:54 | `HHHHHmH` | packages/sf/src/{foreman.ts,start.ts,wake.ts,worker-allowance.ts} packages/sf/test/allowance-admission.test.ts |
| 5cb4ba5 | 12-27T03:20:54 | `HHHHHmH` | packages/sf/src/{attempt.ts,db.ts,detach.ts,lead-run.ts,main.ts,merge.ts,order.ts,reconcile.ts,wake.ts,worker-allowance.ts} packages/sf/test/{cancel.test.ts,lead-store.test.ts,release.test.ts,tools.test.ts} |
| 922bc60 | 12-27T03:20:54 | `HHHHHmH` | docs/adr/0059-admit-workers-by-subscription-allowance.md packages/sf/test/allowance-admission.test.ts |
| 952eb35 | 12-27T03:20:54 | `HHHHHmH` | packages/sf/src/{foreman.ts,order.ts,reconcile.ts,wake.ts,worker-allowance.ts} packages/sf/test/allowance-admission.test.ts |
| 12f7ffd | 12-27T03:20:54 | `HHHHHHH` | docs/adr/0060-allowance-ended-attempts-are-not-charged.md |
| a8c6574 | 12-27T03:20:54 | `mmHHHmH` | packages/agents/src/direction.ts packages/agents/test/direction.test.ts packages/contracts/src/agent.ts packages/sf/src/attempt.ts |
| 2a6f547 | 12-27T03:20:55 | `HHHHHmH` | packages/sf/src/db.ts packages/sf/test/{allowance-rejection.test.ts,outbox.test.ts,owner-stop.test.ts,proofs.test.ts} |
| 376d7d0 | 12-27T03:20:55 | `HHHHHmH` | packages/sf/src/{attempt.ts,db.ts,rejection.ts,start.ts} packages/sf/test/{allowance-rejection-wrapper.test.ts,allowance-rejection.test.ts,outbox.test.ts,owner-stop.test.ts,proofs.test.ts} |
| 505e17b | 12-27T03:20:55 | `HHHHHmH` | packages/sf/src/{db.ts,reconcile.ts,rejection.ts} packages/sf/test/allowance-rejection-reconcile.test.ts |
| 8488d95 | 12-27T03:20:55 | `HHHHHmH` | packages/sf/src/{db.ts,start.ts,wake.ts} packages/sf/test/allowance-rejection.test.ts |
| d214aea | 12-27T03:20:55 | `HHHHHmH` | packages/sf/src/{db.ts,main.ts,roster.ts} packages/sf/test/{allowance-roster.test.ts,proofs.test.ts} |
| 01b8dcc | 12-27T03:20:55 | `HHHHHmH` | packages/sf/test/{allowance-roster.test.ts,hold-roster.test.ts} |
| 68b285a | 12-27T03:20:55 | `HHHHHHH` | herdr-app/mods/sf-roster/{main.js,rows.js} herdr-app/test/sf.sh |
| 212ec89 | 12-27T03:28:23 | `HHHHHmH` | docs/adr/0060-allowance-ended-attempts-are-not-charged.md herdr-app/mods/sf-roster/rows.js packages/sf/src/allowance.ts packages/sf/test/{allowance-admission.test.ts,allowance-rejection.test.ts,allowance.test.ts,env.ts} |
| 573d75f | 12-27T03:40:57 | `HHHHHmH` | packages/sf/src/{curate.ts,db.ts,main.ts} packages/sf/test/curate.test.ts |
| 400f0c4 | 12-27T03:41:48 | `HHHHHmH` | packages/sf/src/curate.ts packages/sf/test/curate.test.ts |
| e6aaa2b | 12-27T03:42:23 | `HHHHHmH` | packages/sf/test/move.test.ts |
| 5b991ed | 12-27T03:43:08 | `HHHHHmH` | packages/sf/test/driver-skill.test.ts skills/sf-driver/SKILL.md |
| 77372fd | 12-27T03:51:21 | `HHHHHmH` | packages/sf/src/checks.ts packages/sf/test/{outbox.test.ts,waits.test.ts} |
| 2e67808 | 12-27T04:07:14 | `HHHHHmH` | packages/sf/src/roster.ts packages/sf/test/hold-roster.test.ts |
| a7129bf | 12-27T04:08:28 | `HHHHHmH` | packages/sf/test/driver-skill.test.ts skills/sf-driver/wait.mjs |
| db3e07d | 12-27T04:09:14 | `HHHHHmH` | packages/sf/test/driver-skill.test.ts skills/sf-driver/wait.mjs |
| 5cfc626 | 12-27T04:09:57 | `HHHHHmH` | packages/sf/test/driver-skill.test.ts skills/sf-driver/SKILL.md |
| 9d0ca4a | 12-27T04:11:23 | `HHHHHmH` | packages/sf/test/driver-skill.test.ts |
| 2e237e8 | 12-27T04:28:17 | `HHHHHHH` | README.md docs/ONBOARDING.md |
| 7c953d1 | 12-27T04:30:46 | `HHHHHHH` | spikes/task-cache/{REPORT.md,replay.mjs} |
| 963dbf5 | 12-27T04:30:46 | `HHHHHHH` | spikes/task-cache/{REPORT.md,replay.mjs} |
| 3ad2cc4 | 12-27T04:30:46 | `HHHHHHH` | spikes/task-cache/REPORT.md |
| b13eb98 | 12-27T04:42:50 | `HHHHHHH` | spikes/task-cache/{REPORT.md,replay.mjs} |
| f8299c4 | 12-27T05:02:03 | `HHHHHHH` | AGENTS.md docs/adr/{0061-bootstrap-a-factory-from-a-static-starter.md,0062-prove-check-changes-from-the-landing-commit.md,README.md} |
| 691be27 | 12-27T05:06:34 | `HHHHHmH` | packages/sf/assets/starter-factory/workers/curator/worker.md packages/sf/assets/starter-factory/workers/foreman/worker.md packages/sf/assets/starter-factory/workers/implementer/worker.md packages/sf/assets/starter-factory/workers/lead/worker.md packages/sf/assets/starter-factory/workers/planner/worker.md packages/sf/assets/starter-factory/workers/reviewer/worker.md packages/sf/assets/starter-factory/workers/spiker/worker.md packages/sf/assets/starter-factory/workers/tester-fixer/worker.md |
| 3751e09 | 12-27T05:11:45 | `HHHHHmH` | packages/sf/assets/starter-factory/factory.yaml packages/sf/assets/starter-factory/runners/mac.yaml packages/sf/assets/starter-factory/stages/{implement.md,plan.md,review.md} packages/sf/src/onboard-starter.ts packages/sf/test/onboard-starter.test.ts |
| 2a41f34 | 12-27T05:12:43 | `HHHHHmH` | packages/sf/assets/adapt-factory.md packages/sf/src/onboard-starter.ts packages/sf/test/onboard-starter.test.ts |
| 959969e | 12-27T05:14:37 | `HHHHHmH` | packages/sf/src/onboard-preflight.ts packages/sf/test/onboard-preflight.test.ts |
| eb4d22c | 12-27T05:14:38 | `HHHHHmH` | packages/sf/src/onboard-preflight.ts packages/sf/test/onboard-preflight.test.ts |
| 0443204 | 12-27T05:14:38 | `HHHHHmH` | packages/sf/src/onboard-preflight.ts packages/sf/test/onboard-preflight.test.ts |
| 125bd77 | 12-27T05:15:27 | `HHHHHmH` | docs/adr/0062-prove-check-changes-from-the-landing-commit.md packages/sf/src/{checks.ts,merge.ts} |
| ad5ee2d | 12-27T05:15:27 | `HHHHHmH` | packages/sf/test/merge-candidate-checks.test.ts |
| 2cc7d53 | 12-27T05:16:07 | `HHHHHmH` | packages/sf/src/{checks.ts,merge.ts} packages/sf/test/merge-candidate-checks.test.ts |
| 0bc68bc | 12-27T05:25:49 | `HHHHHmH` | packages/sf/src/onboard.ts packages/sf/test/onboard.test.ts |
| cae4bc9 | 12-27T05:27:57 | `HHHHHmH` | packages/sf/src/{main.ts,onboard.ts} packages/sf/test/onboard.test.ts |
| 29ac295 | 12-27T05:29:44 | `HHHHHmH` | packages/sf/test/onboard.test.ts |
| fc78273 | 12-27T05:32:44 | `HHHHHmH` | packages/sf/test/onboard.test.ts |
| 7c90580 | 12-27T05:39:00 | `HHHHHHH` | docs/ONBOARDING.md |
| b50dc56 | 12-27T05:40:18 | `HHHHHHH` | docs/ONBOARDING.md |
| 3d4c96b | 12-27T05:41:22 | `HHHHHHH` | README.md docs/ONBOARDING.md |
| eaf1037 | 12-27T06:01:39 | `HHHHHmH` | docs/adr/0061-bootstrap-a-factory-from-a-static-starter.md packages/sf/src/onboard.ts packages/sf/test/onboard.test.ts |
| 03574fb | 12-27T06:24:19 | `HHHHHmH` | docs/adr/{0063-one-plan-and-warm-implementers-for-a-feature.md,README.md} packages/sf/src/{db.ts,main.ts,merge.ts,timing.ts} packages/sf/test/{move.test.ts,timing.test.ts} |
| 299ff31 | 12-27T06:24:20 | `mmHHHmH` | packages/agents/src/{claude-code.ts,direction.ts} packages/agents/test/{claude-code.test.ts,direction.test.ts} packages/contracts/src/{agent.ts,work.ts} packages/sf/src/{attempt.ts,rejection.ts,start.ts} |
| 97961b6 | 12-27T06:24:20 | `mHHHHmH` | docs/adr/README.md packages/agents/src/{stub-agent.ts,stub.ts} packages/sf/src/{db.ts,session.ts,start.ts} packages/sf/test/{implementer-session.test.ts,owner-stop.test.ts,proofs.test.ts} |
| d53dddf | 12-27T06:24:28 | `mmHHHmH` | .factory/workers/foreman/worker.md .factory/workers/reviewer/worker.md .factory/workers/tester-fixer/worker.md packages/agents/src/claude-code.ts packages/agents/test/claude-code.test.ts packages/contracts/src/agent.ts packages/sf/src/{attempt.ts,db.ts,merge.ts,prompt.ts,review.ts,session.ts,start.ts,wake.ts} packages/sf/test/{feature-whole-review.test.ts,move.test.ts} |
| 8e22610 | 12-27T06:24:28 | `HHHHHmH` | .factory/workers/curator/worker.md .factory/workers/foreman/worker.md .factory/workers/implementer/worker.md .factory/workers/planner/worker.md AGENTS.md docs/adr/0063-one-plan-and-warm-implementers-for-a-feature.md packages/sf/src/{curate.ts,db.ts,start.ts,timing.ts} packages/sf/test/{feature-branch.test.ts,feature-landing-env.ts,feature-single-order.test.ts,timing.test.ts} |
| 05712ba | 12-27T06:24:28 | `HHHHHmH` | AGENTS.md docs/adr/{0063-one-plan-and-warm-implementers-for-a-feature.md,README.md} packages/sf/test/outbox.test.ts |
| b9e0522 | 12-27T06:42:04 | `mmHHHmH` | packages/agents/src/{direction.ts,stub-agent.ts} packages/agents/test/{direction.test.ts,direction.test.ts.snapshot,stub.test.ts} packages/contracts/src/agent.ts packages/sf/test/allowance-rejection-wrapper.test.ts |
| a9cda6f | 12-27T06:43:51 | `HHHHHmH` | docs/adr/{0064-record-attempt-usage-for-timing.md,README.md} packages/sf/src/{attempt.ts,db.ts,reconcile.ts,rejection.ts,start.ts} packages/sf/test/{allowance-rejection-reconcile.test.ts,allowance-rejection.test.ts,implementer-session.test.ts,outbox.test.ts,owner-stop.test.ts,proofs.test.ts} |
| cba4c24 | 12-27T06:44:59 | `HHHHHmH` | packages/sf/src/timing.ts packages/sf/test/timing.test.ts |
| 0e37203 | 12-27T06:47:51 | `HHHHHmH` | docs/adr/0064-record-attempt-usage-for-timing.md packages/sf/src/timing.ts packages/sf/test/outbox.test.ts |
| 2c48f81 | 12-27T06:55:39 | `mHHHHHH` | packages/agents/src/direction.ts packages/agents/test/direction.test.ts |
| a1b728e | 12-27T07:24:01 | `HHHHHHH` | docs/onboarding/index.html docs/roadmap/index.html |
| 642d36f | 12-27T07:37:38 | `HHHHHHH` | docs/adr/{0065-a-read-only-local-dashboard.md,README.md} |
| 1afe046 | 12-27T07:39:12 | `HHHHHmH` | packages/sf/src/{curate.ts,db.ts,main.ts,roster.ts,state.ts,timing.ts} packages/sf/test/dashboard-read.test.ts |
| 1ecad78 | 12-27T07:40:34 | `HHHHHmH` | packages/sf/src/dashboard-line.ts packages/sf/test/dashboard-data.test.ts |
| 9f2b43f | 12-27T07:42:54 | `HHHHHmH` | packages/sf/src/dashboard-data.ts packages/sf/test/dashboard-data.test.ts |
| d009e27 | 12-27T07:43:55 | `HHHHHmH` | packages/sf/src/dashboard-server.ts packages/sf/test/dashboard-http.test.ts |
| bb51121 | 12-27T07:45:20 | `HHHHHmH` | packages/sf/assets/dashboard/{dashboard.css,dashboard.js,index.html} packages/sf/src/{dashboard-server.ts,main.ts} packages/sf/test/dashboard-http.test.ts |
| d9d0333 | 12-27T07:46:33 | `HHHHHmH` | docs/roadmap/index.html packages/sf/assets/dashboard/roadmap.html |
| c33b019 | 12-27T07:47:44 | `HHHHHmH` | docs/onboarding/index.html docs/roadmap/serve.ts package.json packages/sf/assets/dashboard/onboarding.html |
| 1de52e5 | 12-27T07:48:45 | `HHHHHmH` | README.md docs/ONBOARDING.md packages/sf/test/dashboard-cli.test.ts |
| 246b0b9 | 12-27T07:54:01 | `HHHHHmH` | packages/sf/assets/dashboard/dashboard.js packages/sf/src/dashboard-data.ts packages/sf/test/dashboard-data.test.ts |
| a09055c | 12-27T08:12:50 | `HHHHHmH` | packages/sf/assets/dashboard/{dashboard.js,index.html,onboarding.html,roadmap.html} packages/sf/src/{dashboard-data.ts,dashboard-server.ts} packages/sf/test/dashboard-cli.test.ts |
| bef8294 | 12-27T08:50:05 | `mmmmmmm` | 2 paths |
| 237916d | 12-27T08:50:05 | `HHHHHHH` | {.gitignore,package.json,turbo.json} |
| 778cf20 | 12-27T08:50:05 | `HHHHHmH` | packages/sf/test/root-test-runner.test.ts |
| 3f0a407 | 12-27T08:50:05 | `HHHHHHH` | {AGENTS.md,README.md} docs/adr/{0066-run-workspace-tasks-with-turborepo.md,README.md} |
| dc5f314 | 12-27T08:58:10 | `HHHHHmH` | packages/sf/src/{dashboard-line.ts,dashboard-server.ts,dashboard-terminals.ts} packages/sf/test/{dashboard-data.test.ts,dashboard-http.test.ts} |
| fef0e39 | 12-27T08:59:18 | `HHHHHmH` | docs/ONBOARDING.md packages/sf/assets/dashboard/dashboard.js packages/sf/test/dashboard-terminals-view.test.ts |
| 6ac3bcb | 12-27T09:00:15 | `HHHHHmH` | packages/sf/test/dashboard-cli.test.ts |
| 032afcb | 12-27T09:08:18 | `HHHHHHH` | spikes/project-home/REPORT.md |
| 23e9e4c | 12-27T09:08:18 | `HHHHHHH` | spikes/project-home/REPORT.md |
| b649a4d | 12-27T09:08:18 | `HHHHHHH` | spikes/project-home/{REPORT.md,restore-drill.ts} |
| a8d6c0f | 12-27T09:08:18 | `HHHHHHH` | spikes/project-home/{REPORT.md,restore-drill.ts} |
| 346afee | 12-27T09:08:19 | `HHHHHHH` | spikes/project-home/REPORT.md |
| d1a9dbd | 12-27T09:08:19 | `HHHHHHH` | spikes/project-home/{REPORT.md,restore-drill.ts} |
| 81c946a | 12-27T09:08:19 | `HHHHHHH` | spikes/project-home/{REPORT.md,restore-drill.ts} |
| a8c9c7a | 12-27T09:08:19 | `HHHHHHH` | spikes/project-home/REPORT.md |
| 727fe4b | 12-27T09:08:19 | `HHHHHHH` | spikes/project-home/{REPORT.md,restore-drill.ts} |
| 8d3c590 | 12-27T09:08:19 | `HHHHHHH` | spikes/project-home/{REPORT.md,restore-drill.ts} |

## Main reflog tips

255 local reflog entries read up to the pin (entries not reachable from it, or after it, left out), 98 eligible, seeded only from each other. The reflog is local and may be incomplete or pruned. Changed paths are against the previous reflog tip. `factory` is a `wt step push` entry, `direct` a `commit` entry, `other` anything else.

| package | hits / dry results | missing |
|---|---|---|
| @sf/agents | 85/98 (86.7%) | 0 |
| @sf/contracts | 88/98 (89.8%) | 0 |
| @sf/definition | 88/98 (89.8%) | 0 |
| @sf/hc | 94/98 (95.9%) | 0 |
| @sf/journal | 92/98 (93.9%) | 0 |
| @sf/sf | 37/98 (37.8%) | 0 |
| @sf/wt | 94/98 (95.9%) | 0 |

- All packages (computed): 578/686 (84.3%); 578 hits + 108 misses + 0 missing = 98 × 7.
- @sf/sf share of all hits (computed): 37/578 (6.4%).
- Package-touching (computed): 66 entries; all packages 361/462 (78.1%); @sf/sf 6/66 (9.1%).
- Other (computed): 32 entries; all packages 217/224 (96.9%); @sf/sf 31/32 (96.9%).
- Dry failures: none.

| class | entries | all packages | @sf/sf |
|---|---|---|---|
| factory | 80 | 464/560 (82.9%) | 21/80 (26.3%) |
| direct | 11 | 68/77 (88.3%) | 10/11 (90.9%) |
| other | 7 | 46/49 (93.9%) | 6/7 (85.7%) |

| commit | committed (UTC) | class | agents contracts definition hc journal sf wt | changed paths |
|---|---|---|---|---|
| 5cca6b3 | 12-26T04:18:21 | factory | `mmmmmmm` | 10 paths, packages |
| 03215ec | 12-26T04:18:42 | other | `HHHHHHH` | docs/plan/BACKLOG.md |
| 0001d6b | 12-26T05:29:29 | factory | `HHHHHHH` | .factory/factory.yaml docs/plan/BACKLOG.md |
| 609cdd2 | 12-26T05:55:16 | other | `HHHHHHH` | spikes/mcp-events/{emit.ts,outbox.ts,package-lock.json,package.json,server.ts,tsconfig.json} spikes/mcp-events/test/events.test.ts |
| 3888361 | 12-26T06:26:18 | other | `HHHHHHH` | spikes/pi-driver/{.gitignore,driver.ts,fake-sf.ts,package-lock.json,package.json,say.ts,tsconfig.json} spikes/pi-driver/test/{child.ts,driver.test.ts} |
| 6bc30bb | 12-26T06:36:05 | factory | `HHHHHHH` | docs/adr/{0035-one-long-lived-driver-per-project.md,README.md} |
| 553d31b | 12-26T06:39:32 | factory | `HHHHHHH` | herdr-app/mods/sf-roster/{main.js,rows.js} herdr-app/test/sf.sh |
| 194bb06 | 12-26T06:45:54 | other | `HHHHHHH` | herdr-app/install.sh herdr-app/layouts/{factory-carbon.json,factory-carbon.svg} herdr-app/mods/sf-carbon-bar/{main.js,mod.json} herdr-app/mods/sf-carbon-desk/{main.js,mod.json,rows.js} |
| 9d2fe26 | 12-26T06:52:22 | factory | `HHHHHHH` | herdr-app/mods/sf-carbon-desk/{main.js,rows.js} herdr-app/test/sf.sh |
| 8846af2 | 12-26T07:31:21 | factory | `HHmHHmH` | .factory/factory.yaml .factory/workers/curator/worker.md .factory/workers/foreman/worker.md .factory/workers/spiker/worker.md AGENTS.md docs/adr/{0036-a-spiker-runs-spikes.md,README.md} packages/definition/test/load.test.ts packages/sf/src/draft.ts packages/sf/test/draft.test.ts |
| e5478fe | 12-26T09:13:31 | other | `HHHHHHH` | spikes/bun-port/{REPORT.md,lock.mjs,measure.sh,synth.mjs,time.mjs} spikes/bun-port/results/start.tsv |
| 2d88749 | 12-26T09:13:32 | other | `HHHHHHH` | spikes/bun-port/{REPORT.md,children.mjs,measure.sh,tests.mjs} spikes/bun-port/results/tests-small.tsv spikes/bun-port/results/tests-small/{agents-bun-file.txt,agents-bun-test.txt,agents-node.txt,contracts-bun-file.txt,contracts-bun-test.txt,contracts-node.txt,definition-bun-file.txt,definition-bun-test.txt,definition-node.txt,hc-bun-file.txt,hc-bun-test.txt,hc-node.txt,journal-bun-file.txt,journal-bun-test.txt,journal-node.txt,wt-bun-file.txt,wt-bun-test.txt,wt-node.txt} |
| 11a0a96 | 12-26T09:15:24 | direct | `HHHHHHH` | docs/plan/BACKLOG.md spikes/bun-port/{REPORT.md,measure.sh,readonly.mjs,tests.mjs} spikes/bun-port/results/tests-sf.tsv spikes/bun-port/results/tests-sf/{sf-bun-file.txt,sf-bun-test.txt,sf-node-2.txt,sf-node.txt} |
| 19130c6 | 12-26T09:28:00 | factory | `HHHHHHH` | docs/adr/{0037-a-lead-orders-the-queue.md,README.md} |
| 9a61bf5 | 12-26T09:32:24 | factory | `HmmHHmH` | packages/contracts/src/definition.ts packages/definition/src/{blueprint.ts,roles.ts} packages/definition/test/load.test.ts packages/sf/src/{start.ts,wake.ts} packages/sf/test/wake.test.ts |
| 9b161c7 | 12-26T09:45:24 | factory | `HHHHHmH` | packages/sf/src/{curate.ts,db.ts,detach.ts} packages/sf/test/{curate.test.ts,lead-store.test.ts,proofs.test.ts,waits.test.ts} |
| f3765d9 | 12-26T09:50:40 | factory | `HHHHHHH` | herdr-app/mods/sf-carbon-desk/rows.js herdr-app/mods/sf-roster/rows.js herdr-app/test/sf.sh |
| c184473 | 12-26T10:00:49 | direct | `HHHHHHH` | docs/roadmap/{index.html,serve.ts} package.json |
| a14e162 | 12-26T10:07:44 | factory | `HHHHHmH` | packages/sf/src/{db.ts,lead-pi.ts,lead.ts} packages/sf/test/{env.ts,lead-run.test.ts,lead-store.test.ts} |
| 158df6a | 12-26T10:13:27 | direct | `HHHHHHH` | docs/brand/churn.md docs/roadmap/roadmap.json |
| 55cc895 | 12-26T10:27:45 | factory | `HHHHHmH` | docs/adr/{0038-a-new-order-waits-for-the-leads-run.md,README.md} packages/sf/src/{curate.ts,db.ts,detach.ts,lead-run.ts,main.ts,order.ts,reconcile.ts,wake.ts} packages/sf/test/{env.ts,lead-hand-in.test.ts,lead-store.test.ts,proofs.test.ts,waits.test.ts,wake.test.ts} |
| cbf987b | 12-26T10:36:40 | factory | `HHHHHmH` | packages/sf/src/{db.ts,main.ts,order.ts} packages/sf/test/release.test.ts |
| d549b8f | 12-26T10:41:10 | factory | `HHHHHmH` | packages/sf/src/{db.ts,detach.ts,lead-pi.ts,lead-run.ts,main.ts,merge.ts,reconcile.ts,wake.ts} packages/sf/test/{lead-hand-in.test.ts,lead-rerun.test.ts,lead-run.test.ts,lead-store.test.ts} |
| 023a211 | 12-26T10:47:58 | factory | `HHmHHHH` | .factory/workers/lead/worker.md packages/definition/test/load.test.ts |
| 5d541fa | 12-26T10:54:10 | factory | `HHHHmHH` | docs/plan/BACKLOG.md packages/journal/src/brief.ts packages/journal/test/brief.test.ts |
| c62af69 | 12-26T11:00:47 | factory | `HHHHHmH` | packages/sf/test/{env.ts,memory.test.ts,waits.test.ts,wake.test.ts} |
| deaeb00 | 12-26T11:07:10 | factory | `HHHHHmm` | packages/sf/src/{attempt.ts,checks.ts} packages/sf/test/{proofs.test.ts,signals.test.ts} packages/wt/src/index.ts |
| 92df62c | 12-26T11:13:17 | factory | `HHHHHmH` | packages/sf/src/{detach.ts,main.ts,wake.ts} packages/sf/test/{canary.test.ts,curate.test.ts,env.ts,lead-hand-in.test.ts,lead-rerun.test.ts,lead-store.test.ts,memory.test.ts,merge.test.ts,queue.test.ts,release.test.ts,waits.test.ts,wake.test.ts} |
| 6541309 | 12-26T11:26:04 | factory | `HHHHHmH` | docs/adr/{0043-the-outbox-holds-outward-events.md,README.md} packages/sf/src/{db.ts,main.ts} packages/sf/test/{outbox.test.ts,proofs.test.ts} |
| c5e9bd6 | 12-26T11:32:29 | factory | `HHHHHmH` | packages/sf/test/{check.test.ts,conflict.test.ts,env.ts,memory.test.ts,merge.test.ts,proofs.test.ts,queue.test.ts,sf.test.ts,waits.test.ts,wake.test.ts} |
| 0ac2870 | 12-26T12:02:03 | factory | `HHHHHmH` | docs/adr/{0041-an-unchecked-order-is-proved-by-every-check.md,README.md} docs/plan/BACKLOG.md packages/sf/src/{db.ts,merge.ts} packages/sf/test/merge.test.ts |
| 78ce700 | 12-26T12:16:36 | direct | `mmmmmmm` | 1 paths |
| 947a5d2 | 12-26T12:21:18 | factory | `HHHHHmH` | docs/adr/{0044-a-key-makes-a-command-run-once.md,README.md} packages/sf/src/{curate.ts,db.ts,main.ts,order.ts} packages/sf/test/{curate.test.ts,proofs.test.ts} |
| 2cab3a5 | 12-26T12:25:11 | factory | `HHHHHmH` | packages/sf/src/{main.ts,wake.ts} packages/sf/test/wake.test.ts |
| 5956ea8 | 12-26T12:28:20 | factory | `HHHHHmH` | packages/sf/test/{curate.test.ts,lead-store.test.ts} |
| 8c8c892 | 12-26T12:37:07 | factory | `mHHHHmH` | docs/adr/{0033-a-worker-runs-checks-and-a-pass-is-proof.md,0036-a-spiker-runs-spikes.md,0045-a-worker-deletes-a-file-with-sf-rm.md,README.md} docs/plan/BACKLOG.md packages/agents/src/claude-code.ts packages/agents/test/{claude-code.test.ts,claude-code.test.ts.snapshot} packages/sf/src/{main.ts,rm.ts,start.ts} packages/sf/test/conflict.test.ts |
| e2acd00 | 12-26T12:37:46 | factory | `HHHHHmH` | docs/plan/BACKLOG.md packages/sf/src/{db.ts,detach.ts,main.ts,reconcile.ts} packages/sf/test/{lead-hand-in.test.ts,lead-store.test.ts,proofs.test.ts,queue.test.ts,waits.test.ts} |
| 959f822 | 12-26T12:48:08 | factory | `mHHHmHH` | packages/agents/src/claude-code.ts packages/agents/test/claude-code.test.ts.snapshot packages/journal/src/paths.ts packages/journal/test/files.test.ts |
| c944c9e | 12-26T12:51:11 | factory | `HHHHHmH` | docs/adr/{0034-the-roster-shows-a-foremans-merge.md,0039-the-roster-shows-every-merge.md,README.md} packages/sf/src/{curate.ts,db.ts,merge.ts,reconcile.ts,roster.ts,wake.ts} packages/sf/test/{merge.test.ts,proofs.test.ts,tools.test.ts} |
| 47bb466 | 12-26T13:02:56 | factory | `HHHHHmH` | docs/adr/{0042-the-roster-shows-a-running-foreman.md,README.md} packages/sf/src/{db.ts,roster.ts,wake.ts} packages/sf/test/{proofs.test.ts,wake.test.ts} |
| 5a6b2a0 | 12-26T13:13:10 | factory | `HHHHHmH` | docs/plan/BACKLOG.md herdr-app/mods/sf-carbon-desk/{main.js,rows.js} herdr-app/mods/sf-roster/{main.js,rows.js} herdr-app/test/sf.sh packages/sf/src/roster.ts packages/sf/test/{merge.test.ts,proofs.test.ts} |
| 9285db8 | 12-26T13:21:56 | factory | `HHHHHmH` | docs/adr/{0040-a-dead-merge-is-started-again.md,README.md} docs/plan/BACKLOG.md packages/sf/src/{db.ts,reconcile.ts} packages/sf/test/{merge.test.ts,proofs.test.ts,tools.test.ts} |
| 8b603de | 12-26T13:36:49 | factory | `HHHHHmH` | herdr-app/mods/sf-carbon-desk/{main.js,rows.js} herdr-app/mods/sf-roster/rows.js herdr-app/test/sf.sh packages/sf/src/{db.ts,roster.ts} packages/sf/test/{merge.test.ts,proofs.test.ts} |
| f394da7 | 12-26T13:44:35 | factory | `HHHHHHH` | docs/plan/BACKLOG.md herdr-app/mods/sf-carbon-desk/{main.js,rows.js} herdr-app/mods/sf-roster/{main.js,rows.js} herdr-app/test/sf.sh |
| dffdeb0 | 12-26T13:45:10 | factory | `HHHHHmH` | packages/sf/src/{db.ts,merge.ts,order.ts,roster.ts} packages/sf/test/{merge.test.ts,proofs.test.ts} |
| 974acf5 | 12-26T13:56:00 | factory | `HHHHHHH` | herdr-app/mods/sf-carbon-desk/{main.js,rows.js} herdr-app/mods/sf-roster/rows.js herdr-app/test/sf.sh |
| fe8ea21 | 12-26T14:03:23 | factory | `HHHHHHH` | docs/plan/BACKLOG.md herdr-app/mods/sf-carbon-desk/{main.js,rows.js} herdr-app/mods/sf-intake/main.js |
| 2b5a93b | 12-26T14:08:31 | factory | `HHHHHmH` | packages/sf/src/{attempt.ts,check.ts,db.ts,merge.ts,order.ts,pi.ts,state.ts,wake.ts} packages/sf/test/state.test.ts |
| 6550334 | 12-26T14:24:39 | factory | `HHHHHmH` | packages/sf/src/{curate.ts,curator-pi.ts,db.ts,main.ts,roster.ts,state.ts} packages/sf/test/{canary.test.ts,curator.test.ts,state.test.ts,wake.test.ts} |
| 682eca2 | 12-26T14:49:04 | factory | `HHHHHmH` | README.md docs/plan/BACKLOG.md packages/sf/src/{curate.ts,db.ts,lead-pi.ts,lead-run.ts,order.ts,start.ts,state.ts,wake.ts} packages/sf/test/{curate.test.ts,env.ts,lead-hand-in.test.ts,lead-rerun.test.ts,lead-run.test.ts,release.test.ts,sf.test.ts,signals.test.ts,start.test.ts,state.test.ts} |
| eb80096 | 12-26T15:34:48 | factory | `HHHHHmH` | docs/plan/BACKLOG.md packages/sf/src/{curate.ts,db.ts,main.ts,move.ts,state.ts} packages/sf/test/{move.test.ts,sf.test.ts,state.test.ts} |
| eb8acd0 | 12-26T15:35:58 | direct | `HHHHHHH` | docs/plan/BACKLOG.md docs/roadmap/roadmap.json |
| 13d830c | 12-26T15:46:53 | direct | `HHmHHHH` | .factory/workers/curator/worker.md .factory/workers/foreman/worker.md .factory/workers/lead/worker.md packages/definition/test/load.test.ts |
| 46f366b | 12-26T15:54:46 | factory | `HHHHHHH` | docs/plan/BACKLOG.md |
| b68146f | 12-26T16:00:07 | factory | `HHHHHmH` | packages/sf/src/main.ts packages/sf/test/sf.test.ts |
| 1403c01 | 12-26T16:18:08 | factory | `HHHHHmH` | docs/plan/BACKLOG.md packages/sf/src/{db.ts,main.ts} packages/sf/test/outbox.test.ts |
| 8b3a563 | 12-26T16:18:46 | factory | `HHHHHHH` | docs/adr/{0032-the-curator-turns-a-request-into-work-orders.md,0035-one-long-lived-driver-per-project.md,0046-external-requests-wait-for-hand-in.md,0047-the-project-driver-runs-in-hc.md,README.md} |
| 83de8a4 | 12-26T16:30:22 | direct | `HHHHHHH` | docs/plan/BACKLOG.md |
| 9d5a96a | 12-26T16:42:06 | factory | `HmmHHmH` | packages/contracts/src/definition.ts packages/definition/src/{blueprint.ts,roles.ts} packages/definition/test/load.test.ts packages/sf/src/{start.ts,wake.ts} packages/sf/test/wake.test.ts |
| c22a1c8 | 12-26T17:21:17 | direct | `HHHHHHH` | .factory/factory.yaml |
| 07cba16 | 12-26T17:27:25 | factory | `HHHHHmH` | packages/sf/src/osc7577.ts packages/sf/test/osc7577.test.ts |
| b90c619 | 12-26T17:37:07 | factory | `HmHmHHH` | packages/contracts/src/hc.ts packages/hc/src/index.ts packages/hc/test/fake.test.ts |
| d931eaf | 12-26T18:02:44 | factory | `HmmHHmH` | packages/contracts/src/definition.ts packages/definition/schemas/x-sf.schema.json packages/definition/src/benchmarks.ts packages/definition/test/load.test.ts packages/sf/src/{attempt.ts,check.ts,checks.ts,db.ts,main.ts} packages/sf/test/check.test.ts |
| 3f69e86 | 12-26T18:27:56 | factory | `mHHHHmH` | .factory/factory.yaml .factory/workers/implementer/worker.md AGENTS.md docs/adr/{0033-a-worker-runs-checks-and-a-pass-is-proof.md,0041-an-unchecked-order-is-proved-by-every-check.md,0048-named-tests-at-the-station-full-checks-at-merge.md,README.md} packages/agents/test/claude-code.test.ts packages/sf/src/merge.ts packages/sf/test/{check.test.ts,merge.test.ts} |
| 18c1b5f | 12-26T19:23:09 | factory | `HHHHmmH` | .factory/workers/foreman/worker.md .factory/workers/reviewer/worker.md docs/adr/{0049-a-review-approves-each-change.md,README.md} herdr-app/mods/sf-carbon-desk/rows.js herdr-app/mods/sf-roster/rows.js packages/journal/src/brief.ts packages/journal/test/brief.test.ts packages/sf/src/{attempt.ts,db.ts,foreman.ts,memory.ts,merge.ts,prompt.ts,review.ts,start.ts,wake.ts} packages/sf/test/{fake.ts,memory-page.test.ts,outbox.test.ts,proofs.test.ts,review.test.ts,tools.test.ts} |
| ebd8984 | 12-26T19:57:31 | factory | `HHHHHmH` | docs/adr/{0050-each-project-has-one-test-line.md,README.md} packages/sf/src/{checks.ts,db.ts,merge.ts,reconcile.ts,roster.ts,test-line.ts} packages/sf/test/{move.test.ts,proofs.test.ts,test-line.test.ts} |
| 7f09347 | 12-26T21:03:05 | factory | `mHHHHmH` | .factory/factory.yaml .factory/stages/implement.md .factory/workers/implementer/worker.md AGENTS.md docs/adr/{0033-a-worker-runs-checks-and-a-pass-is-proof.md,0048-named-tests-at-the-station-full-checks-at-merge.md,0051-an-implementer-runs-only-the-typecheck.md,README.md} packages/agents/src/claude-code.ts packages/agents/test/{claude-code.test.ts,claude-code.test.ts.snapshot} packages/sf/src/start.ts packages/sf/test/{check.test.ts,conflict.test.ts,foreman-factory.ts,proofs.test.ts,review.test.ts} |
| a2c9c5e | 12-26T21:27:04 | factory | `HHHHHmH` | docs/adr/0049-a-review-approves-each-change.md packages/sf/src/review.ts packages/sf/test/review.test.ts |
| 5c96a60 | 12-26T21:37:58 | factory | `HHHHHHH` | spikes/open-factory-spec/{REPORT.md,inspect-upstream.sh} |
| 6432197 | 12-26T21:47:23 | factory | `HHHHHmH` | .factory/workers/curator/worker.md docs/adr/{0052-slices-land-on-a-feature-branch.md,README.md} packages/sf/src/{curate.ts,db.ts,merge.ts,start.ts} packages/sf/test/{feature-branch.test.ts,move.test.ts} |
| a16393a | 12-26T22:23:09 | factory | `HHHHHHH` | spikes/sf-tests/{REPORT.md,merge-timings.mjs,profile-file.mjs,profile-hooks.cjs} |
| 5a98d8f | 12-26T22:40:41 | factory | `mHHHHmH` | .factory/factory.yaml .factory/workers/foreman/worker.md .factory/workers/tester-fixer/worker.md docs/adr/{0026-the-foreman-is-pi-run-per-event.md,0027-intake-wakes-and-the-foremans-three-tools.md,0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md,0033-a-worker-runs-checks-and-a-pass-is-proof.md,0048-named-tests-at-the-station-full-checks-at-merge.md,0049-a-review-approves-each-change.md,0050-each-project-has-one-test-line.md,0052-slices-land-on-a-feature-branch.md,0053-a-tester-fixer-finishes-a-feature.md,README.md} packages/agents/test/claude-code.test.ts packages/sf/src/{attempt.ts,check.ts,curate.ts,db.ts,foreman.ts,merge.ts,prompt.ts,review.ts,start.ts,wake.ts} packages/sf/test/{check.test.ts,feature-branch.test.ts,feature-landing.test.ts,feature-sections.test.ts,lead-store.test.ts,merge.test.ts,move.test.ts,review.test.ts,tools.test.ts} |
| 368077c | 12-26T22:53:22 | factory | `HHHHHmH` | packages/sf/src/{check-log.ts,check.ts,wake.ts} packages/sf/test/{check.test.ts,merge.test.ts,wake.test.ts} |
| 633b42d | 12-26T23:06:55 | factory | `HHHHHmH` | AGENTS.md docs/adr/{0023-an-approval-covers-one-change.md,0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md,0032-the-curator-turns-a-request-into-work-orders.md,0048-named-tests-at-the-station-full-checks-at-merge.md,0054-the-roster-groups-a-features-orders.md,README.md} docs/roadmap/roadmap.json herdr-app/mods/sf-roster/{main.js,rows.js} herdr-app/test/sf.sh packages/sf/src/{db.ts,roster.ts} packages/sf/test/feature-landing.test.ts |
| 3e137e1 | 12-26T23:26:26 | factory | `mHHHHmH` | packages/agents/src/stub-agent.ts packages/agents/test/stub.test.ts packages/sf/src/{attempt.ts,start.ts} packages/sf/test/{merge-2.test.ts,merge-3.test.ts,merge-env.ts,merge.test.ts,proofs.test.ts,sf.test.ts,wake.test.ts} |
| fbddb1a | 12-26T23:31:16 | factory | `HHHHHmH` | packages/sf/test/{feature-landing-2.test.ts,feature-landing-3.test.ts,feature-landing-env.ts,feature-landing.test.ts} |
| f3cfb98 | 12-26T23:42:27 | factory | `HHHHHmH` | docs/adr/{0027-intake-wakes-and-the-foremans-three-tools.md,0055-blocked-orders-name-the-owner-action.md,README.md} packages/sf/src/{db.ts,merge.ts,roster.ts} packages/sf/test/{outbox.test.ts,owner-action.test.ts,proofs.test.ts,review.test.ts,waits.test.ts} |
| b11f3a7 | 12-26T23:52:59 | factory | `HHHHHHH` | herdr-app/mods/sf-carbon-desk/rows.js herdr-app/mods/sf-roster/rows.js herdr-app/test/sf.sh |
| 7c719af | 12-26T23:59:20 | factory | `HHHHHmH` | packages/sf/src/{db.ts,foreman.ts,wake.ts} packages/sf/test/{queue.test.ts,release.test.ts,state.test.ts,tools.test.ts,wake.test.ts} |
| ac39f05 | 12-27T00:08:09 | factory | `HHHHHHH` | spikes/usage-allowance/{REPORT.md,measure.sh} |
| cf7832a | 12-27T00:24:43 | factory | `HHHHHmH` | packages/sf/src/{attempt.ts,db.ts,reconcile.ts} packages/sf/test/{conflict.test.ts,merge.test.ts,outbox.test.ts,proofs.test.ts,queue.test.ts,sf.test.ts,wake.test.ts} |
| 8363613 | 12-27T02:03:09 | factory | `HHHHHmH` | docs/adr/{0028-a-merge-lands-the-proved-commit.md,0032-the-curator-turns-a-request-into-work-orders.md,0055-blocked-orders-name-the-owner-action.md,0056-owner-holds-and-uncounted-stops.md,0057-cancellation-releases-lead-waits.md,0058-retired-failures-count-as-settled.md,README.md} herdr-app/mods/sf-carbon-desk/{main.js,rows.js} herdr-app/mods/sf-roster/{main.js,rows.js} herdr-app/test/sf.sh packages/sf/src/{attempt.ts,db.ts,detach.ts,main.ts,order.ts,prompt.ts,reconcile.ts,roster.ts,start.ts,test-line.ts,wake.ts} packages/sf/test/{cancel.test.ts,hold-roster.test.ts,move.test.ts,outbox.test.ts,owner-stop.test.ts,proofs.test.ts,release.test.ts,retire-task.test.ts,waits.test.ts} |
| 1702837 | 12-27T02:30:26 | factory | `HHHHHmH` | README.md packages/sf/test/driver-skill.test.ts skills/sf-driver/{SKILL.md,wait.mjs} |
| 212ec89 | 12-27T03:28:23 | factory | `mmmHHmH` | docs/adr/{0031-a-work-order-waits-for-a-free-worker.md,0035-one-long-lived-driver-per-project.md,0059-admit-workers-by-subscription-allowance.md,0060-allowance-ended-attempts-are-not-charged.md,README.md} herdr-app/mods/sf-roster/{main.js,rows.js} herdr-app/test/sf.sh packages/agents/src/{claude-usage.ts,direction.ts,index.ts,launch.ts} packages/agents/test/{claude-usage.test.ts,direction.test.ts,launch.test.ts} packages/contracts/src/{agent.ts,allowance.ts,definition.ts,index.ts} packages/definition/schemas/user-config.schema.json packages/definition/src/user-config.ts packages/definition/test/user-config.test.ts packages/sf/src/{allowance.ts,attempt.ts,db.ts,detach.ts,foreman.ts,lead-run.ts,main.ts,merge.ts,order.ts,reconcile.ts,rejection.ts,roster.ts,start.ts,wake.ts,worker-allowance.ts} packages/sf/test/{allowance-admission.test.ts,allowance-rejection-reconcile.test.ts,allowance-rejection-wrapper.test.ts,allowance-rejection.test.ts,allowance.test.ts,cancel.test.ts,env.ts,hold-roster.test.ts,lead-store.test.ts,outbox.test.ts,owner-stop.test.ts,proofs.test.ts,release.test.ts,tools.test.ts} |
| 77372fd | 12-27T03:51:21 | factory | `HHHHHmH` | packages/sf/src/{checks.ts,curate.ts,db.ts,main.ts} packages/sf/test/{curate.test.ts,driver-skill.test.ts,move.test.ts,outbox.test.ts,waits.test.ts} skills/sf-driver/SKILL.md |
| 9d0ca4a | 12-27T04:11:23 | factory | `HHHHHmH` | packages/sf/src/roster.ts packages/sf/test/{driver-skill.test.ts,hold-roster.test.ts} skills/sf-driver/{SKILL.md,wait.mjs} |
| 2e237e8 | 12-27T04:28:17 | direct | `HHHHHHH` | README.md docs/ONBOARDING.md |
| b13eb98 | 12-27T04:42:50 | factory | `HHHHHHH` | spikes/task-cache/{REPORT.md,replay.mjs} |
| eaf1037 | 12-27T06:01:39 | factory | `HHHHHmH` | {AGENTS.md,README.md} docs/ONBOARDING.md docs/adr/{0061-bootstrap-a-factory-from-a-static-starter.md,0062-prove-check-changes-from-the-landing-commit.md,README.md} packages/sf/assets/adapt-factory.md packages/sf/assets/starter-factory/factory.yaml packages/sf/assets/starter-factory/runners/mac.yaml packages/sf/assets/starter-factory/stages/{implement.md,plan.md,review.md} packages/sf/assets/starter-factory/workers/curator/worker.md packages/sf/assets/starter-factory/workers/foreman/worker.md packages/sf/assets/starter-factory/workers/implementer/worker.md packages/sf/assets/starter-factory/workers/lead/worker.md packages/sf/assets/starter-factory/workers/planner/worker.md packages/sf/assets/starter-factory/workers/reviewer/worker.md packages/sf/assets/starter-factory/workers/spiker/worker.md packages/sf/assets/starter-factory/workers/tester-fixer/worker.md packages/sf/src/{checks.ts,main.ts,merge.ts,onboard-preflight.ts,onboard-starter.ts,onboard.ts} packages/sf/test/{merge-candidate-checks.test.ts,onboard-preflight.test.ts,onboard-starter.test.ts,onboard.test.ts} |
| 05712ba | 12-27T06:24:28 | other | `mmHHHmH` | .factory/workers/curator/worker.md .factory/workers/foreman/worker.md .factory/workers/implementer/worker.md .factory/workers/planner/worker.md .factory/workers/reviewer/worker.md .factory/workers/tester-fixer/worker.md AGENTS.md docs/adr/{0063-one-plan-and-warm-implementers-for-a-feature.md,README.md} packages/agents/src/{claude-code.ts,direction.ts,stub-agent.ts,stub.ts} packages/agents/test/{claude-code.test.ts,direction.test.ts} packages/contracts/src/{agent.ts,work.ts} packages/sf/src/{attempt.ts,curate.ts,db.ts,main.ts,merge.ts,prompt.ts,rejection.ts,review.ts,session.ts,start.ts,timing.ts,wake.ts} packages/sf/test/{feature-branch.test.ts,feature-landing-env.ts,feature-single-order.test.ts,feature-whole-review.test.ts,implementer-session.test.ts,move.test.ts,outbox.test.ts,owner-stop.test.ts,proofs.test.ts,timing.test.ts} |
| 0e37203 | 12-27T06:47:51 | factory | `mmHHHmH` | docs/adr/{0064-record-attempt-usage-for-timing.md,README.md} packages/agents/src/{direction.ts,stub-agent.ts} packages/agents/test/{direction.test.ts,direction.test.ts.snapshot,stub.test.ts} packages/contracts/src/agent.ts packages/sf/src/{attempt.ts,db.ts,reconcile.ts,rejection.ts,start.ts,timing.ts} packages/sf/test/{allowance-rejection-reconcile.test.ts,allowance-rejection-wrapper.test.ts,allowance-rejection.test.ts,implementer-session.test.ts,outbox.test.ts,owner-stop.test.ts,proofs.test.ts,timing.test.ts} |
| 2c48f81 | 12-27T06:55:39 | direct | `mHHHHHH` | packages/agents/src/direction.ts packages/agents/test/direction.test.ts |
| a1b728e | 12-27T07:24:01 | direct | `HHHHHHH` | docs/onboarding/index.html docs/roadmap/index.html |
| 246b0b9 | 12-27T07:54:01 | factory | `HHHHHmH` | {README.md,package.json} docs/ONBOARDING.md docs/adr/{0065-a-read-only-local-dashboard.md,README.md} docs/onboarding/index.html docs/roadmap/{index.html,serve.ts} packages/sf/assets/dashboard/{dashboard.css,dashboard.js,index.html,onboarding.html,roadmap.html} packages/sf/src/{curate.ts,dashboard-data.ts,dashboard-line.ts,dashboard-server.ts,db.ts,main.ts,roster.ts,state.ts,timing.ts} packages/sf/test/{dashboard-cli.test.ts,dashboard-data.test.ts,dashboard-http.test.ts,dashboard-read.test.ts} |
| a09055c | 12-27T08:12:50 | factory | `HHHHHmH` | packages/sf/assets/dashboard/{dashboard.js,index.html,onboarding.html,roadmap.html} packages/sf/src/{dashboard-data.ts,dashboard-server.ts} packages/sf/test/dashboard-cli.test.ts |
| 3f0a407 | 12-27T08:50:05 | factory | `mmmmmmm` | 9 paths, packages |
| 6ac3bcb | 12-27T09:00:15 | factory | `HHHHHmH` | docs/ONBOARDING.md packages/sf/assets/dashboard/dashboard.js packages/sf/src/{dashboard-line.ts,dashboard-server.ts,dashboard-terminals.ts} packages/sf/test/{dashboard-cli.test.ts,dashboard-data.test.ts,dashboard-http.test.ts,dashboard-terminals-view.test.ts} |
| 8d3c590 | 12-27T09:08:19 | factory | `HHHHHHH` | spikes/project-home/{REPORT.md,restore-drill.ts} |
<!-- replay:end -->
