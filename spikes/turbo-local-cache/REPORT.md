# Turborepo's local cache across worktrees

Full-suite executions used: 0 of 2

**Status: step 1.** The script base, the cap guard and the historical hash replay. No test of this repository ran, no model or API credit was spent (cap: zero), and nothing was logged in to.

## Summary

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
$N spikes/turbo-local-cache/run.mjs verify-config
$N spikes/turbo-local-cache/run.mjs guard-test
$N spikes/turbo-local-cache/run.mjs replay           # prints the section below
$N spikes/turbo-local-cache/run.mjs replay --write   # puts it into this file
```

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

- No cache was written or read for this repository's tasks: every figure in the replay is from dry hashes. Restores across worktrees, saved time and test results are for later steps.
- Whether Node's version or the platform changes these hashes. Historical commits were hashed with the pin's installed Turbo and Node 24.20.0, not with what ran then.
- Whether the reflog is complete, and that every `wt step push` entry is a factory merge: the class comes from the entry's subject.
- The guard under two concurrent processes, and `SIGINT` cleanup of the temporary root.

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
