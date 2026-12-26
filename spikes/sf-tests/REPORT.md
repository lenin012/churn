# Spike: where the `@sf/sf` suite spends its time

The recommendation and work orders are in [step 5](#step-5-what-sets-the-package-time-and-what-to-change).

## Step 1: timings from the merge test logs

Rerun (read-only, prints to stdout):

```sh
node spikes/sf-tests/merge-timings.mjs ~/.local/state/software-factories > <file>
# one run: add --commit b68146f; longer list: add --top 50
```

The script reads only `projects/sf/orders/<slug>/merge/<commit>/test.log` under the state directory, and the test sources at each commit with `git ls-tree` and `git show`. Access was not refused. The output below is from one run on 2026-12-26. Later merges will add runs, and so can change which run is "newest".

API credit: cap zero, spent zero. No test, test script or whole suite was run.

`sf check` first failed in the typecheck (`TS2688: Cannot find type definition file for 'node'`) because the new worktree had no `node_modules`. After `npm ci`, `sf check` printed `typecheck passed` and `test passed: no files to run`. The script has no tests of its own.

### Findings

1. **The logs record no file durations.** In all 44 runs the "file durations" column is 0. "Summed test s" per file is the sum of its test durations. It is not the file's elapsed time: it leaves out imports, hooks outside a test and process start. Files run concurrently, so a run's summed test time (999 s at `b68146f`) is far above its package elapsed time (218 s). Neither figure says how many seconds a faster test or file saves from the package run.
2. **Rows match the recorded counts.** 13,799 recorded tests, 13,799 rows: 13,797 mapped to one file, 0 ambiguous, 2 unmapped. No commit was unavailable.
3. **The 2 unmapped rows** are one failure in each of `87a3f63` and `22636ac`, which Node names after `test/env.ts` and counts as a test (`tests 266, pass 265, fail 1`). `env.ts` is a shared helper, not a test file, so the row has no test file. The repeat under `✖ failing tests:` is not counted. In `run-the-lead-once-on-a-digest-with-the-s/merge/87a3f63/test.log`:

   ```
   401:✖ …/packages/sf/test/env.ts (154.581541ms)
   527-  Error: ENOTEMPTY, Directory not empty: /private/tmp/sfs-9CGuyu '/private/tmp/sfs-9CGuyu'
   529-      at TestContext.<anonymous> (…/packages/sf/test/env.ts:41:5)
   533-      at async after (node:internal/test_runner/test:1337:9)
   ```
4. **Closest run to the owner's 218 s / ~261 s: `b68146f`** (`make-sf-help-and-sf-h-print-usage-succes`, mtime 2026-12-26T16:04:30Z): `@sf/sf` 218.299 s, sum of the seven packages' `duration_ms` 259.935 s, so 41.6 s for the other six. This is a match of numbers, not proof that the owner read this log. The 261 s differs by 1.1 s. The sum leaves out npm and process start-up, and no log records the whole run's wall time. `92df62c` also has `@sf/sf` near 218 s (217.277), but its seven packages sum to 345.296 s.
5. **Runs are not directly comparable.** Each of the 44 is a different commit, with 66 to 439 `@sf/sf` tests, and `test.log` does not record the machine's load. Runs with the same test count still differ widely: 394 tests took 209 to 399 s (`07cba16`, `6432d20`), and 387 took 322 to 536 s (`e2bba8c`, `59dec1a`). `59dec1a` has one cancelled test.
6. **At `b68146f`** 76 tests take over 5 s, and the slowest 22 are 31.4 % of the summed test time. The roadmap (`sf-tests-102`) says 76 and 30 %. `merge.test.ts` has the largest sum, 216.5 of 999.2 s. At the newest run, `7f09347`, 96 tests take over 5 s and `merge.test.ts` sums to 264.2 of 1320.2 s.

### Hand-checked rows

`grep -nF '<test name>' <b68146f log>` and `git grep -nF '<test name>' b68146f -- packages/sf/test`:

| log line | log duration | table | source |
| --- | --- | --- | --- |
| 440 | 24521.495583 ms | 24.521 s | `memory.test.ts:120` |
| 550 | 20564.480792 ms | 20.564 s | `sf.test.ts:131` |
| 266 | 9603.954209 ms | 9.604 s | `conflict.test.ts:234` |

### Gaps and limits

- File elapsed time, hook time and the cause of the slowness are not measured.
- The run date is the log's mtime, a proxy. It changes if a log is copied or rewritten.
- Files are mapped by test name against the source, not by anything the log says. A name built from a table is matched to any string in a file that has such a table.
- A commit that was merged twice keeps one log per order directory. Logs that a later attempt overwrote cannot be recovered.
- While exploring, I also printed part of `take-tests-off-the-implementer-station/merge.log` in the state directory. The script does not read it, and no figure here comes from it.

## Step 2: profiler for one test file

This step builds and smoke-tests the tool. It profiles no slow file, so it says nothing yet about why the suite is slow.

Rerun, from the repository root, with Node 24 as `node` (the shell here had Node 26, so the runs below used `~/.nvm/versions/node/v24.20.0/bin/node`):

```sh
node spikes/sf-tests/profile-file.mjs baseline packages/sf/test/<name>.test.ts
node spikes/sf-tests/profile-file.mjs hooked   packages/sf/test/<name>.test.ts
```

### Method

- **One file.** Exactly a mode and one existing `*.test.ts` file under `packages/sf/test`. It runs `node --import tsx --test <file>` in `packages/sf`. It never runs the package or the suite.
- **One profile at a time.** `mkdir /tmp/sf-profile-file.lock`, shared by all worktrees. A lock left by a killed profiler is not taken over; remove it by hand. The lock does not stop other test runs on the machine.
- **Isolation.** `HC_*`, `SF_*` (so `SF_WORKER` too), `XDG_*`, `NODE_OPTIONS` and trace variables are cleared in the child. Each run gets a new `HOME`, `SF_STATE_DIR` and `SF_CONFIG_DIR` under `/tmp/sfp-*`, a new `HC_SESSION`, and a `PATH` without the installed `sf`. The script removes only its `/tmp/sfp-*` directory and its lock. `test/env.ts` makes and removes its own `/tmp/sfs-*` root.
- **Recorded in both modes:** elapsed (spawn to close of the child), exit code, load average before and after, test counts. The output and traces stay in a new directory under the system temporary directory.
- **Hooks** (`profile-hooks.cjs`, through `NODE_OPTIONS`, so child Node processes get them too): `child_process` calls, requests on `hc connect`, timers, `Atomics.wait`, `node:sqlite`, module loads, and in the test process the start and end of each test and the start of teardown. Each event is appended at once. `syncBuiltinESMExports` makes the patches reach named imports. Git also writes Trace2 events (`GIT_TRACE2_EVENT`), which covers Git that `wt` or a shell starts. The profiler's own variables start with `PROF_`, which `test/env.ts` does not delete.

| category | what is counted |
| --- | --- |
| worktree setup | `wt switch` and `git worktree add`, including the Git inside them |
| git | other Git processes seen from Node or in Trace2 |
| npm | `npm` and `npx` children |
| sqlite | `exec`, `prepare`, `run`, `get`, `all` |
| node startup | parent's spawn to preload, then preload to the last module load before the process first does anything traced |
| sleep/polling | timers that fired and were set in `packages/` or `spikes/`, `sleep` children, `Atomics.wait` |
| other | `hc`, `pi`, `lsof`, `wt` other than `switch`, `sf` children, timers of libraries |

- **Overlap.** `sum s` adds every span. `union s` counts overlap inside a category once. `counted s` gives each instant to the first category in the table's order, so `counted` plus `unattributed` equals elapsed. That is by construction, and it is no check of the hooks. The "two or more categories" line is the overlap between categories.
- **Coverage.** `zero`: the hooks ran and saw no span, and every Node child that was seen has a trace. `measured`: spans, all closed. `partial` or `unresolved`: a start without an end. `none seen, some unreached`: a Node child has no trace. `unreached`: no process was traced.

### Smoke runs

`start.test.ts` and `canary.test.ts`, one at a time. All four exited 0. The machine was busy with other work: load 47 to 50 on 12 CPUs. Earlier runs of the same commands, at load 61 to 66, took 6.5 s (baseline `canary`) and 4.8 s (hooked) against 2.7 and 2.8 s here. **These times are not a baseline, and they do not show the overhead of the hooks.**

```
$ node spikes/sf-tests/profile-file.mjs baseline packages/sf/test/start.test.ts
file test/start.test.ts  mode baseline  node 24.20.0
elapsed 0.288 s  exit 0  load before 50.04/26.60/14.21 after 50.04/26.60/14.21 (12 CPUs)
tests 7 pass 7 fail 0 cancelled 0 skipped 0
output kept in /var/folders/q5/jwy1zxvn3r7gyh7wsgtrbm3r0000gp/T/sf-profile-start-baseline-TbWKxb
rc=0

$ node spikes/sf-tests/profile-file.mjs hooked packages/sf/test/start.test.ts
file test/start.test.ts  mode hooked  node 24.20.0
elapsed 0.205 s  exit 0  load before 50.04/26.60/14.21 after 50.04/26.60/14.21 (12 CPUs)
tests 7 pass 7 fail 0 cancelled 0 skipped 0

traced Node processes 2, of which 0 recorded no exit
Git processes in Trace2 0; git spawns seen from Node 0
Node children with no trace: 0

category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        0           0    0.000    0.000      0.000  zero
git                   0           0    0.000    0.000      0.000  zero
npm                   0           0    0.000    0.000      0.000  zero
sqlite                0           0    0.000    0.000      0.000  zero
node startup          4           0    0.126    0.126      0.126  measured
sleep/polling         0           0    0.000    0.000      0.000  zero
other                 0           0    0.000    0.000      0.000  zero
covered by any span 0.126 s; in two or more categories (sum of unions - covered) 0.000 s
unattributed 0.079 s
reconciliation: counted 0.126 + unattributed 0.079 = elapsed 0.205 s

largest span names (n, union s)
      2    0.088  module load
      2    0.038  node boot

test boundaries: 7 tests seen, 0 unresolved
  before the first test 0.181 s; tests (union) 0.003 s; after the last test 0.018 s, of it teardown 0.008 s
     0.002 s  a short slug is unchanged in the terminal name
     0.000 s  a slug is cut only when it does not fit
     0.000 s  a long slug is cut and the role is whole
     0.000 s  two long slugs that start alike have different names
     0.000 s  two roles on the same long slug have different names
     0.000 s  with a state directory every slug ends in a hash of both
     0.000 s  a role that leaves no room for a slug stands alone
output kept in /var/folders/q5/jwy1zxvn3r7gyh7wsgtrbm3r0000gp/T/sf-profile-start-hooked-J49T9R
rc=0

$ node spikes/sf-tests/profile-file.mjs baseline packages/sf/test/canary.test.ts
file test/canary.test.ts  mode baseline  node 24.20.0
elapsed 2.712 s  exit 0  load before 50.04/26.60/14.21 after 50.04/26.60/14.21 (12 CPUs)
tests 2 pass 2 fail 0 cancelled 0 skipped 0
output kept in /var/folders/q5/jwy1zxvn3r7gyh7wsgtrbm3r0000gp/T/sf-profile-canary-baseline-Sjhjeo
rc=0

$ node spikes/sf-tests/profile-file.mjs hooked packages/sf/test/canary.test.ts
file test/canary.test.ts  mode hooked  node 24.20.0
elapsed 2.775 s  exit 0  load before 50.04/26.60/14.21 after 47.07/26.37/14.21 (12 CPUs)
tests 2 pass 2 fail 0 cancelled 0 skipped 0

traced Node processes 9, of which 0 recorded no exit
Git processes in Trace2 27; git spawns seen from Node 9
Node children with no trace: 0
unresolved: sf wake-run (other)

category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        0           0    0.000    0.000      0.000  zero
git                  36           0    0.233    0.197      0.197  measured
npm                   0           0    0.000    0.000      0.000  zero
sqlite              196           0    0.378    0.376      0.376  measured
node startup         18           0    0.976    0.825      0.825  measured
sleep/polling         0           0    0.000    0.000      0.000  zero
other                18           1    2.985    2.300      1.217  partial
covered by any span 2.615 s; in two or more categories (sum of unions - covered) 1.084 s
unattributed 0.160 s
reconciliation: counted 2.615 + unattributed 0.160 = elapsed 2.775 s

largest span names (n, union s)
      5    1.270  pi
      9    0.686  module load
      1    0.637  sf wake-run
     57    0.374  sqlite exec
      1    0.296  sf order
      5    0.157  wt config
      9    0.147  node boot
      1    0.130  lsof
      1    0.125  hc terminal.list
      3    0.051  git config
     27    0.038  git (trace2)
      1    0.037  git init
      2    0.034  node
      2    0.034  git ls-files
      1    0.032  git commit

test boundaries: 2 tests seen, 0 unresolved
  before the first test 0.533 s; tests (union) 1.926 s; after the last test 0.315 s, of it teardown 0.005 s
     1.272 s  nothing planted where pi looks reaches the foreman's model
     0.654 s  nothing planted or hidden reaches the curator's model
output kept in /var/folders/q5/jwy1zxvn3r7gyh7wsgtrbm3r0000gp/T/sf-profile-canary-hooked-KhkgBN
rc=0

```

- `sf wake-run (other)` is unresolved because one is started detached (`packages/sf/src/detach.ts`) and its parent ends without seeing it exit. The `sf wake-run` process has its own trace ("recorded no exit" is 0).
- "zero" for worktree setup, npm and sleeps holds for these two files only. Neither reaches `wt switch`.

### Checks of the tool

- **Nonzero sleeps, npm and worktree setup.** No smoke file reaches them, so a scratch script (not kept) under a `spikes/` path was run with the hooks: `await sleep(100)`, `setTimeout(…, 100)`, `Atomics.wait`, `spawnSync("sleep")`, `git worktree add`, `execFileSync("npm", ["--version"])`, SQLite. The trace held: `timer 100 spikes/probe.mjs:5`, `timer 100 spikes/probe.mjs:6`, both `fired`, `span atomics-wait`, `spawn sleep`, `spawn git worktree add`, `spawn npm`, `span sqlite exec|prepare|all`, and a second `start` for `npm --version`.
- **Refusals** (each exit 2): no arguments, a mode only, an unknown mode, `test/*.test.ts`, `test/st?rt.test.ts`, the `test` directory, a missing file, `env.ts`, a `packages/wt` test file, two files, a file and `--watch`.
- **Lock:** with `/tmp/sf-profile-file.lock` made by hand, a run printed `refused: another profile holds /tmp/sf-profile-file.lock (pid 12345)`. No second profile was started beside a running one.

### Not verified, and limits

- `wt switch` was not traced in any run. Trace2 of Git nested in `wt` is not shown either: the 27 Trace2 processes of `canary` were not checked for their parents.
- Node processes inside `hc` terminals (`sf attempt`, the stub agent) depend on the terminal inheriting `NODE_OPTIONS`. No smoke file starts a terminal.
- Signals to the profiler, and a test file that is killed, were not tried.
- Not timed: `statement.iterate`, shell built-ins and `sleep` inside `sh -c`, waits that are not timers (on a pipe or a process). The last show only as the process they wait for.
- Module load is an estimate: a module loaded after the first traced action is not in it.
- The hooks cost time (one synchronous append for each event, a stack for each timer). The cost was not measured.
- The tracer started from `spikes/sf-test-runtime/measure.mjs` in the worktree of `sf/profile-the-slow-sf-sf-test-suite`, which was read and not changed.

API credit for step 2: cap zero, spent zero. `canary.test.ts` uses the fake model on this machine.

## Step 3: three tests of about 10 s, and the shared costs

Rerun, from the repository root, with Node 24 as `node`. All of it runs serially; step 3 took about 25 minutes of runs here.

```sh
node spikes/sf-tests/profile-file.mjs pairs <dir>                  # 3 alternating pairs per file, one more if contaminated
node spikes/sf-tests/profile-file.mjs pairs <dir2> queue conflict  # the second set below
node spikes/sf-tests/profile-file.mjs windows <dir>                # per-test tables from the hooked runs
node spikes/sf-tests/profile-file.mjs costs 3                      # shared costs
```

The run lines are summarised in the elapsed-time table below. Every per-test table is in [Step 3 per-test tables](#step-3-per-test-tables), at the end. The kept traces are in temporary directories and will not last.

API credit: cap zero, spent zero. The only model was `test/fake.ts` on this machine. No package or suite run. Each `profile-file.mjs` run had one file and its own state, config and `HC_SESSION`.

### Changes to the profiler

The analysis, now part of `profile-file.mjs`, can cut the tables to one test's window (from the file's `beforeEach` to its `afterEach`). `profile-file.mjs` now writes `run.json`. Two categories changed: `sleep/polling` is split into **fixed wait** and **polling** (by the timer's source file: the loops in `test/env.ts`, `wake.ts`, `test-line.ts` and `hc` are polling), and `polling` is last in priority, so it counts only time that nothing else explains. A detached `sf` process now counts under `other` for the life of its own trace, and the lifetime of `hc connect` no longer counts. Step 2's smoke tables predate this.

### Selection

The three recorded at about 10 s, each in a different file and each doing different work. All three passed in both merge logs. `merge.test.ts` was left out: its summed tests are 216 s, too long to run six times or more.

| key | test | workload | recorded at `b68146f` / `7f09347` |
|---|---|---|---|
| state | a work order kept in a project directory runs to merged | a whole order: wake, fake model, stub attempt, check, merge | 10.831 / 11.449 s |
| queue | a wake that finds a worker free starts the queued task once | queued start, detached wakes, `pgrep` polling | 10.346 / 10.083 s |
| conflict | a rebase past its time limit leaves the attempt not started, and no rebase open | two `sf start`, a rebase that hangs on a signing program, no model | 9.604 / 11.633 s |

Here they take 4 to 6 s on a quiet enough machine. The recorded figures come from package runs, where files run side by side; that this is the difference is an inference that no command here tested.

### Elapsed time, baseline and hooked

A pair was marked contaminated when a run failed or the mean 1-minute load of one run was more than 25 % above the other's. No run failed. Other work on the machine moved the load between 6 and 91 on 12 CPUs.

Seconds; `B` baseline, `H` hooked, `load` is the mean of the two runs' means. File time is spawn to close; test time is Node's own figure.

| file | set, pair | load B / H | file B / H | test B / H | contaminated |
|---|---|---|---|---|---|
| state | 1, 1 | 7.9 / 7.3 | 17.876 / 18.300 | 5.168 / 5.282 | no |
| state | 1, 2 | 6.9 / 6.3 | 16.943 / 17.433 | 4.989 / 5.271 | no |
| state | 1, 3 | 6.2 / 6.3 | 17.725 / 17.512 | 5.345 / 5.051 | no |
| queue | 1, 1 | 5.9 / 30.5 | 29.902 / 61.397 | 4.124 / 11.767 | yes |
| queue | 1, 2 | 58.6 / 52.8 | 59.695 / 45.402 | 9.051 / 6.153 | no |
| queue | 1, 3 | 37.0 / 26.2 | 33.504 / 31.362 | 4.504 / 4.450 | yes |
| queue | 1, 4 | 20.5 / 16.4 | 30.414 / 30.807 | 4.207 / 4.383 | yes |
| conflict | 1, 1 | 12.3 / 10.0 | 32.273 / 32.315 | 5.369 / 5.489 | no |
| conflict | 1, 2 | 40.9 / 91.4 | 58.431 / 72.762 | 10.093 / 8.536 | yes |
| conflict | 1, 3 | 89.4 / 55.9 | 44.036 / 36.094 | 6.576 / 5.797 | yes |
| conflict | 1, 4 | 35.7 / 25.5 | 33.369 / 34.060 | 5.538 / 5.700 | yes |
| queue | 2, 1 | 16.3 / 12.6 | 29.367 / 29.872 | 4.122 / 4.055 | yes |
| queue | 2, 2 | 17.7 / 47.0 | 37.560 / 70.227 | 4.231 / 10.912 | yes |
| queue | 2, 3 | 62.9 / 47.2 | 57.288 / 40.144 | 12.308 / 5.965 | yes |
| queue | 2, 4 | 32.6 / 24.0 | 32.062 / 32.278 | 4.396 / 4.570 | yes |
| conflict | 2, 1 | 19.1 / 15.6 | 33.629 / 33.915 | 5.569 / 5.599 | no |
| conflict | 2, 2 | 14.1 / 12.2 | 32.993 / 33.430 | 5.449 / 5.582 | no |
| conflict | 2, 3 | 9.9 / 8.1 | 32.638 / 31.870 | 5.394 / 5.401 | no |

**Overhead of the hooks.** In the uncontaminated pairs the hooked run minus the baseline run was:

| file | pairs used | file s | test s |
|---|---|---|---|
| state | set 1, pairs 1–3 | +0.42, +0.49, −0.21 | +0.11, +0.28, −0.29 |
| conflict | set 2, pairs 1–3 | +0.29, +0.44, −0.77 | +0.03, +0.13, +0.01 |

The differences have both signs, so the overhead is below the noise of three pairs: not measured more closely than that.

**`queue` never got three clean pairs** in 8 tries. The one pair that passed the rule (set 1, pair 2) ran at load 55, and its two runs differ by 14 s. Four flagged pairs have close times (set 1 pairs 3 and 4, set 2 pairs 1 and 4: hooked − baseline from −2.1 to +0.5 s on the file, −0.07 to +0.18 s on the test). I chose those four after seeing the results, so treat them as a description, not as three clean pairs. No overhead figure is claimed for `queue`.

### Where each test's time goes

Profiled (hooked) seconds, **counted**: each instant goes to the first category from the top that covers it, so a column adds up to its window. `queue` uses its four lowest-load runs.

| category | state ×3 | queue ×4 | conflict ×3 |
|---|---|---|---|
| worktree setup (`wt switch`, with its Git) | 0.15, 0.14, 0.14 | 0.31, 0.27, 0.27, 0.34 | 0.19, 0.19, 0.17 |
| Git | 0.41, 0.35, 0.39 | 0.28, 0.28, 0.24, 0.26 | 0.61, 0.60, 0.52 (partial) |
| npm | 0 | 0 | 0 |
| SQLite | 0.03, 0.04, 0.04 | 0.02, 0.02, 0.02, 0.02 | 0.00, 0.00, 0.00 |
| Node startup | 0.66, 0.80, 0.64 | 0.65, 0.66, 0.64, 0.71 | 0.21, 0.21, 0.21 |
| fixed wait | 0 | 0 (see below) | 2.98, 2.99, 2.99 |
| other (child processes and `hc` requests) | 2.42, 2.38, 2.35 | 2.22, 2.26, 2.07, 2.27 | 0.93, 0.92, 0.88 |
| polling, nothing else running | 1.58, 1.51, 1.45 | 0.94, 0.87, 0.80, 0.95 | 0.66, 0.66, 0.61 |
| unattributed | 0.03, 0.04, 0.04 | 0.03, 0.03, 0.02, 0.02 | 0.01, 0.01, 0.01 |
| **window** | **5.28, 5.27, 5.05** | **4.45, 4.38, 4.06, 4.57** | **5.60, 5.58, 5.40** |

**Overlap** (time in two or more categories, so that union figures add to more than the window): state 3.7 to 3.8 s, queue 3.1 to 3.5 s, conflict 3.8 to 3.9 s. The unions, per category, are in the per-test tables at the end. Polling in particular is large before priority is applied: state 4.0 to 4.2 s, queue 2.7 to 3.1 s, conflict 0.6 to 0.7 s of `until()` timers in `test/env.ts:123`. That is the test waiting while other processes work, not time that a faster poll would save.

**conflict.** 3.0 s of 5.4 to 5.6 s is fixed wait: the 2 s limit the test sets (`SF_COMMIT_LIMIT_MS`, timer at `wt/src/index.ts:64`), then the 1 s kill grace (`wt/src/index.ts:50`). The second is waited in full after any limit, because `close` is ignored once the limit passed (`if (timedOut) return`). The rest is two `sf start` (their spans together 4.6 to 4.7 s, which includes the two waits). The killed `git rebase` has no end event, so Git is `partial`. The signing program's `sleep 3201` runs in `sh` and is not seen.

**state.** No fixed wait. Three detached or foreground `sf` runs and `pi` make up most of `other`: in set 1 pair 1, detached `sf wake-run` (2) 1.68 s, detached `sf merge-run` 1.35 s, `pi` (2) 0.42 s, `wt` `list`, `step`, `remove` and `config` 0.47, 0.47, 0.33 and 0.20 s (unions, overlapping one another and other categories).

**queue.** `detached sf wake-run` (3) covers 2.6 to 2.9 s in the quiet runs, `pi` (3) 0.6 to 0.8 s. The test's own `waking()` runs `pgrep` synchronously 44 to 48 times in the four lowest-load runs, 0.75 to 0.87 s (90 times and 3.5 s in one run at high load). Both `state` and `queue` poll with `pgrep`. The factory's check holds the worker with `while test -e hold; do sleep 0.1; done` inside `sh`: **that shell sleep is not measured**, and neither is how long the check waited after the file was removed.

**Coverage.** `npm` is `zero` in all three: no `npm` child was seen, and every Node child has a trace. `other` is `partial` for state and queue only because 3 detached `sf` spawns never report an end to their parent; their own traces cover them. Time inside `sh`, `wt` and `hc` that is not a Git process is not broken down further.

### Shared costs

`profile-file.mjs costs 3`, at load 6.5 to 7.2. It times `test/env.ts` and `fake.ts` inside a `node:test` process, with the repository of `foreman-factory.ts` and no hooks. The output below came from an earlier script that took neither the profiling lock nor checked the Node version; no record shows that nothing else was being profiled, or which Node it ran. `costs` now does both. All times in ms:

```
round 1 start=yes exit 0 elapsed 2397 ms load before 7.2 after 7.2
{"import env.ts":7,"pi --version":149,"makeRepo":87,"import fake.ts (runs pi --version)":130,"fakeModel":4,"sf --help (one sf CLI start)":125,"sf start with a new worktree":963,"the stub attempt to finish":633,"env.ts after cleanup":152}
round 1 start=no exit 0 elapsed 782 ms load before 7.2 after 7.2
{"import env.ts":5,"pi --version":127,"makeRepo":84,"import fake.ts (runs pi --version)":133,"fakeModel":4,"sf --help (one sf CLI start)":127,"env.ts after cleanup":219}
round 2 start=yes exit 0 elapsed 2251 ms load before 7.2 after 6.9
{"import env.ts":5,"pi --version":127,"makeRepo":84,"import fake.ts (runs pi --version)":131,"fakeModel":4,"sf --help (one sf CLI start)":128,"sf start with a new worktree":953,"the stub attempt to finish":584,"env.ts after cleanup":152}
round 2 start=no exit 0 elapsed 810 ms load before 6.9 after 6.9
{"import env.ts":6,"pi --version":129,"makeRepo":86,"import fake.ts (runs pi --version)":134,"fakeModel":4,"sf --help (one sf CLI start)":128,"env.ts after cleanup":237}
round 3 start=yes exit 0 elapsed 2250 ms load before 6.9 after 6.5
{"import env.ts":5,"pi --version":125,"makeRepo":83,"import fake.ts (runs pi --version)":134,"fakeModel":4,"sf --help (one sf CLI start)":128,"sf start with a new worktree":960,"the stub attempt to finish":589,"env.ts after cleanup":142}
round 3 start=no exit 0 elapsed 831 ms load before 6.5 after 6.5
{"import env.ts":7,"pi --version":129,"makeRepo":92,"import fake.ts (runs pi --version)":137,"fakeModel":4,"sf --help (one sf CLI start)":129,"env.ts after cleanup":244}
```

`sf --help` is the bare cost of starting the CLI; a command that loads a factory or opens a database costs more. `sf start` is for this small repository, with a new branch and worktree. Cleanup was slower without a terminal (219 to 244 ms against 142 to 152); why was not examined.

### Who pays them

Files and calls from `grep` in `packages/sf/test` (28 test files). Test counts are those of the `7f09347` log.

| cost | about | paid | files | tests in them | verified? |
|---|---|---|---|---|---|
| `env.ts` cleanup | 0.15–0.24 s | per file | 21 import `env.ts` | 308 of 439 | imports by grep |
| `makeRepo` | 0.09 s | per file | the same 21 | 308 | one top-level call each, by grep |
| `pi --version` | 0.13 s | per test process that imports `fake.ts` | 16 | 219 | imports by grep |
| `fakeModel` | 0.004 s | per file in 14; per test in `state` (5 call sites) and `move` (1) | 16 | 219 in those files; how many tests call it was not traced | call sites by grep |
| one `sf` CLI start | 0.13 s | per call | any that calls `sf()`, plus `sf` processes that `sf` starts | — | **unverified** outside the three files |
| `sf start` with a worktree | 0.96 s | per call of `start`/`started` or `sf start` | not counted | — | **unverified** outside the three files |

At these unit costs the per-file items come to about 0.4 to 0.5 s a file, 7 to 9 s of summed file time in a full run (21 × (0.15…0.24 + 0.09) + 16 × 0.13). That is arithmetic from one quiet measurement, not a measured suite saving.

Verified for the three files, from one hooked run of each (all processes):

| file | tests | `sf` processes started | `sf start` | `wt switch` | `pi` |
|---|---|---|---|---|---|
| `state.test.ts` | 18 | 46 | 0 | 3 | 14 |
| `queue.test.ts` | 6 | 38 | 1 | 9 | 18 |
| `conflict.test.ts` | 11 | 34 | 20 | 20 | 0 |

For the chosen tests:

| test | per file, shared by its tests | per test or call, inside the window |
|---|---|---|
| state | `makeRepo`, one `pi --version`, cleanup: about 0.4 s over 18 tests | 1 `fakeModel` (0.004 s), 6 `sf` processes (0.8 s of bare starts, some side by side), 1 `wt switch` |
| queue | the same plus `fakeModel`: about 0.4 s over 6 tests | 6 `sf` processes (0.8 s of bare starts), 2 `wt switch` |
| conflict | `makeRepo`, cleanup: about 0.25–0.3 s over 11 tests; no `pi` | 2 `sf start` (about 1.9 s at the bare rate; 4.6 s as measured, with the two fixed waits), 2 `wt switch` |

The totals are the `7f09347` per-file test counts (step 1 output), added over the files that import each helper.

### Checks on the kept runs

The attempt that made the step 3 runs was lost before it reported. A later attempt found no profile, test process or lock left running, and ran no profile of its own. From the kept traces, the window printer printed the window tables of both sets identical to those the first attempt saved (now at the end of this file) (`diff` found nothing). The elapsed-time rows match the two `runs.json` files, and every chosen test passed in every run. The `sf`, `sf start`, `wt switch` and `pi` counts above match a recount of the first hooked run of each file in set 1. The shared-cost output was not rerun or compared with a kept copy.

`sf check`, after the step 3 changes: `typecheck passed`, `test passed: no files to run`. It does not run the profiler scripts, which have no tests of their own.

### Not verified

- Why the recorded times are about twice these.
- Any test outside these three; in particular nothing in `merge.test.ts`.
- Sleeps inside `sh`, and waits inside `wt` and `hc` that are not Git.
- The hook overhead below about 0.5 s, and any overhead figure for `queue`.

## Step 4: timing inventory

Source reading only. No test ran, so no value here was measured in this step. API credit: cap zero, spent zero.

### Searches

From the repository root. The first three find the candidates; the others check how each is ended or how often it runs.

```sh
P='sleep|setTimeout|setInterval|setImmediate|delay\(|Atomics\.wait|[Tt]imeout|TIMEOUT|[Dd]eadline|_MS\b|Ms\b|Date\.now|performance\.now|hrtime|elapsed|AbortSignal|minutes|seconds|waitFor|[Pp]oll|retry|retries|[Ii]nterval'
rg -n "$P" packages/sf/test packages/sf/src
rg -n "$P" packages/agents/src packages/hc/src packages/wt/src
rg -n "$P" packages/agents/test packages/hc/test packages/wt/test      # all excluded, see below
rg -n 'sleep [0-9]' packages/sf/test
rg -n 'Date\.(now|parse)|new Date|performance|hrtime|time\(' packages/sf/test
rg -n 'status (done|idle)|signalled\(' packages/sf/test
rg -n '\bblock\(\)|assertPending\(' packages/sf/test/test-line.test.ts
rg -n 'withHungSigning|SF_COMMIT_LIMIT' packages/sf/test/proofs.test.ts
rg -n 'runLead|limitMs' packages/sf/test
rg -n 'timeoutMinutes|minutes:\s*0\.' packages/sf/test packages/sf/src
```

In the tables, paths without a package are under `packages/sf/`. **Paid** is what a passing run with `pi` installed does, as read from the source. Tests marked `skip: withoutPi` pay nothing without it. `×n` is the number of times.

### Fixed waits (a passing run waits them out)

| where | what | seconds | paid |
|---|---|---|---|
| `test/test-line.test.ts:40` (called at :48) | `block`, `Atomics.wait` | 0.5 | yes, ×1 |
| `test/test-line.test.ts:181` (called at :225, :266, :298, :307) | `assertPending` | 0.7 | yes, ×4 |
| `test/test-line.test.ts:194` | check `sleep 0.3` in three runners that take turns | 0.3 | yes, ×3 in series |
| `test/signals.test.ts:79` (tests at :95, :98) | time for a signalled wrapper to die, if it would | 0.3 | yes, ×2 |
| `test/curate.test.ts:279` | time for a second run to reach the lock | 1 | yes, ×1 |
| `test/merge.test.ts:22`, used at :271 | check `sleep 2` while `slow` exists, two merges | 2 | yes, by reading ×2 |
| `test/merge.test.ts:470`, used at :1084 | suite `sleep 2` while `slow` exists, two orders | 2 | yes, by reading ×2 |
| `test/wake.test.ts:206`, `:316` | stub `sleep 2` | 2 | yes, ×1 each |
| `test/proofs.test.ts:411` | stub `sleep 2`, two orders started together | 2 | yes, about once |
| `test/sf.test.ts:135`, `:137`, `:139` | stub `sleep 6`, `1`, `6` | 13 | yes, ×1 |
| `src/attempt.ts:19`, timer :66 | `STOPPED_GRACE_MS` after the agent stops working. The stubs at `test/sf.test.ts:110` (three outcomes), `:125` and `:135–142` wait to be ended | 5 | yes, ×5 (including `:125`, titled "ended at once") |
| `src/attempt.ts:20`, timer :48 | `KILL_GRACE_MS`, SIGTERM then SIGKILL; `test/sf.test.ts:245` ignores SIGTERM | 5 | yes, ×1 |

The stubs' sleeps are all carried out by `packages/agents/src/stub-agent.ts:31` (`Number(first) * 1000`).

### Time limits under test (a passing run waits for the limit to pass)

| where | limit | seconds | paid |
|---|---|---|---|
| `test/proofs.test.ts:16`, tests at :297 and :308 | `SF_COMMIT_LIMIT_MS=10000` on a commit whose signing hangs; timer `packages/wt/src/index.ts:64` | 10 | yes, ×2 |
| `packages/wt/src/index.ts:6`, timer :50 | `KILL_GRACE_MS` after any passed commit or rebase limit | 1 | yes, ×3 (the two above and `conflict`) |
| `test/conflict.test.ts:246` | `SF_COMMIT_LIMIT_MS=2000` on a rebase | 2 | yes, ×1 |
| `src/memory.ts:41`, test `test/memory.test.ts:120` | `ai-memory` write `timeout: 15_000` | 15 | yes, ×1 |
| `test/sf.test.ts:42`, test :177 | `minutes: 0.03` | 1.8 | yes, ×1 |
| `test/sf.test.ts:252` | `minutes: 0.03`, then the 5 s grace above | 1.8 | yes, ×1 |
| `test/proofs.test.ts:58`, case :240 | `minutes: 0.03` | 1.8 | yes, ×1 |
| `test/proofs.test.ts:45`, test :227 | `timeoutMinutes: 0.02` | 1.2 | yes, ×1 |
| `test/check.test.ts:168` | `timeoutMinutes: 0.01` | 0.6 | yes, ×1 |
| `test/curator.test.ts:355` | `limitMs` 1000 | 1 | yes, ×1 |

### Sum of the two tables above, by file

Arithmetic on the source values, one pass each: `sf` 46.6 s, `proofs` 27 s, `memory` 15 s, `merge` 8 s, `test-line` 4.2 s, `wake` 4 s, `conflict` 3 s, `curate` 1 s, `curator` 1 s, `check` 0.6 s, `signals` 0.6 s; together 111 s. A 0.03-minute limit counts 1.8 s. It is time the tests are written to wait, not a saving in package time: files run side by side, and no run here shows how much of it sets the package's elapsed time.

The step 1 durations are consistent with the largest: the `memory.test.ts:120` test 24.5 and 24.6 s, the permission test 20.6 and 20.8 s, the two hung-commit tests 12.7 to 14.5 s. Consistent is not attributed: none of these four was traced.

### Long sleeps ended early (the written value is not paid)

| where | written seconds | ended by |
|---|---|---|
| `test/check.test.ts:168` | 30 | the 0.6 s check limit |
| `test/curator.test.ts:355` (`:259` runs it) | 30 | the 1 s limit |
| `test/conflict.test.ts:239` | 3201 | the 2 s limit |
| `test/proofs.test.ts:45` | 3171, 3172 | the 1.2 s limit |
| `test/proofs.test.ts:284` | 3191, 3192 | the 10 s limit |
| `test/memory.test.ts:21` | 600 | the 15 s limit |
| `test/sf.test.ts:51`, `:83`, `:102` | 60 | `hc.kill` |
| `test/sf.test.ts:99` | 600 | `hc.kill` |
| `test/sf.test.ts:110`, `:125`, `:142` | 60 | the 5 s stopped grace |
| `test/sf.test.ts:178` | 60 | the 1.8 s limit |
| `test/sf.test.ts:249–250` | none (`setInterval`) | SIGKILL after 1.8 + 5 s |
| `test/proofs.test.ts:240` | 60 | the 1.8 s limit |
| `test/proofs.test.ts:337`, `:354`, `:381` | 60 | `hc.kill`, or `kill -9` |
| `test/queue.test.ts:157` | 60 | `kill -9` (:178) |
| `test/merge.test.ts:171`, `:364`, `:1102` | 30 | `hc.kill` |
| `test/wake.test.ts:276` | 600 | `hc.kill` |
| `test/tools.test.ts:206`, `:238` | 30 | `child.kill` (:222, :249) |
| `test/move.test.ts:447` | 100 | `check.kill` |
| `test/test-line.test.ts:147` | 100 | `kill` of the group member |
| `test/test-line.test.ts:245` | 100 | the next turn stops the killed runner's check |

### Polling cadence (cost depends on what is waited for)

| where | interval | note |
|---|---|---|
| `test/env.ts:123` (`until`) | 50 ms | used across the suite, and by the teardown at `:61–81` |
| `test/curate.test.ts:162` | 50 ms | stand-in `pi` waits for a file |
| `test/test-line.test.ts:24`, `test/queue.test.ts:20`, `test/state.test.ts:19`, `test/signals.test.ts:22` and `:27`, `test/merge.test.ts:22`, `test/feature-branch.test.ts:42`, `test/lead-store.test.ts:22`, `test/waits.test.ts:17` | `sleep 0.1` in `sh` | loops while a `hold` file exists; how long each is held is up to the test |
| `src/test-line.ts:10` (at :77, :94) | 200 ms | a runner waiting for its turn or for a group to end |
| `src/wake.ts:76` | 100 ms | only while an earlier terminal holds the worker's name |
| `packages/hc/src/index.ts:7` (at :68) | 50 ms | only after a kill that did not end the program at once |
| `src/db.ts:297` | 20 ms | only when the switch to WAL is busy |

### Timing assertions

No assertion on an elapsed duration was found in `packages/sf/test`. What depends on time:

- `test/test-line.test.ts:181–182`, `test/signals.test.ts:79–80`, `test/curate.test.ts:279–280`: "still not done after a fixed wait". On a slow machine each can pass without having shown anything.
- `test/merge.test.ts:284–286`: the order of log timestamps. `test/wake.test.ts:332`: one `askedAt` later than another.
- `Date.parse` validity checks (`test/sf.test.ts:58`, `test/proofs.test.ts:161`, `:168`, `:173`) and `waiting \d+ s` log patterns set no limit. `test/osc7577.test.ts:55` uses mocked timers.

### Hang-only deadlines (not paid unless something is stuck)

| where | seconds or expression |
|---|---|
| `test/env.ts:119–120` | `WAIT_LIMIT_MS` 180, `TEST_LIMIT_MS` 300 |
| `test/{conflict,queue,signals,merge,canary,release,lead-*}.test.ts`, per-test `timeout:` | 60 or 120 |
| `test/{conflict,queue,signals,merge,proofs,check}.test.ts`, SQLite `timeout: 5_000`; `test/{state,memory,wake}.test.ts`, `WAIT_LIMIT_MS`; `src/db.ts:269`, `:291` | busy waits, paid only up to the length of a real lock conflict |
| `src/db.ts:1137` (`lock`) | default `2 ** 31 - 1` ms; waits as long as the holder keeps the lock |
| `src/pi.ts:12`, `src/lead-pi.ts:12`, `src/curator-pi.ts:13` | 180, 180, 300 |
| `src/attempt.ts:50–56`, `src/checks.ts:235–241` | role or check minutes (60 minutes and 1 minute in the usual fixtures) |
| `packages/wt/src/index.ts:5` | `COMMIT_LIMIT_MS` 120, where no test sets `SF_COMMIT_LIMIT_MS` |
| `src/wake.ts:23` | `CLOSING_MS` 30. `test/wake.test.ts:276` holds the name, and the test kills the wake without waiting for this limit |
| `src/checks.ts:14`, timers :239 and :248 | `KILL_GRACE_MS` 5, only if a check ignores SIGTERM or something outside its group holds its pipes; no such case was found in the tests |

### Matches left out

- `packages/{agents,hc,wt}/test`: other packages' tests; `@sf/sf` does not run them. This includes their sleeps and `packages/hc/test/starter.ts`.
- `packages/agents/src/claude-code.ts:99–108`: values written into Claude Code's environment, not a wait here.
- `packages/hc/src/index.ts:6` `RESTART_MS` 250 (:111, :169): a delay before reconnecting after `hc connect` ends. No normal run was seen to need it; not verified.
- `test/proofs.test.ts:15`: a comment, not a timer. It says `finished` waits 30 seconds; `test/env.ts:119` says 180.
- `minutes: 1`, `minutes: 5`, `limits.minutes` assertions, `sf.minutes`, `timeoutMinutes = 1` in fixtures, database columns and roster fields: data, or limits no test reaches.
- `seconds` in `test/osc7577.test.ts` and `src/osc7577.ts:15`, `waited` in `src/merge.ts:199`: timestamps and log text.
- `waitFor` in `test/curate.test.ts` other than `:162`, and `slow`, `poll`, `retry` as names of orders, files or test cases: not timers.

### Not verified

- Every "paid" and "×n" entry comes from reading the source, not from a run. In particular the two `slow` uses in `merge.test.ts`.
- Timers built from names the search pattern does not match, and waits inside `hc`, `wt`, Git or `pi` themselves.
- What would break if any value were lowered.

`sf check`, after adding this section's text: `typecheck passed`, `test passed: no files to run`. Only this result line changed afterwards, so it was not run again.

## Step 5: what sets the package time, and what to change

Rerun, from the repository root:

```sh
node spikes/sf-tests/merge-timings.mjs ~/.local/state/software-factories --model \
  --commit b68146f --commit 7f09347 --commit 6432197
```

It reads the same merge logs and sources as step 1 and runs no test. Every "model" figure below is its output. Logs added after this step change the calibration table.

### Answer

- **`merge.test.ts` sets the `@sf/sf` time.** It is the file with the largest summed test time in 45 of 48 recorded runs, and its recorded tests sum to 216.5 s of the 218.3 s at `b68146f`.
- **Split it in three.** Modelled: 218 s to 133 s, 85 s saved, under both contention models. At `7f09347`: 266 s to 159–163 s. At `6432197`, the tree of this branch: 323 s to 234–246 s.
- **A target below 109 s is not supported** (see Target).

### How the merge runs the tests

| fact | evidence |
| --- | --- |
| The merge runs the whole `test` check, `npm test` with Node 24.20.0 on `PATH`, not `runFiles` | `.factory/factory.yaml`; `packages/sf/src/checks.ts:139`; the `b68146f` log begins `> test` / `> npm test --workspaces` |
| Packages run one after another: agents, contracts, definition, hc, journal, sf, wt | `package.json` `npm test --workspaces`; section order in the log |
| `@sf/sf` runs `node --import tsx --test "test/**/*.test.ts"`, with no concurrency flag | `packages/sf/package.json`; log |
| Node sorts the files, then runs at most `availableParallelism() - 1` at once | Node 24.20.0 `internal/test_runner/runner` lines 169 and 960–961, `utils` 329, `test` 963–971 |
| That is 11 here | `availableParallelism()` = 12 (`hw.ncpu` 12, 8 + 4 cores), and the run below |
| Only the selected-file check uses 3 | `.factory/factory.yaml`, `--test-concurrency=3` |

The source was printed with `node --expose-internals`, reading `internalBinding("builtins").natives`. One file, with throwaway `SF_STATE_DIR`, `SF_CONFIG_DIR` and `HC_SESSION` and no `SF_WORKER`:

```
$ cd packages/sf && NODE_DEBUG=test_runner ~/.nvm/versions/node/v24.20.0/bin/node --import tsx --test test/start.test.ts
TEST_RUNNER 62640: Created worker ID pool with max concurrency: 11, effectiveConcurrency: true, testFiles: 1
ℹ tests 7
ℹ pass 7
ℹ fail 0
ℹ duration_ms 270.309708
```

**Limits.** This shows the pool size on this machine today. No merge log records it, nor the merge's environment (`NODE_OPTIONS`, for one) or the machine's load. Summed test time over package time (999.2 / 218.3 = 4.6 at `b68146f`) shows that files overlapped. It is not a worker count: it leaves out each file's time outside its tests, and tests stretch under load.

### Model

- **Order.** Files start in name order as slots free, 11 at once.
- **Missing file durations.** A file takes its summed test seconds plus 0.7 s. In the single-file runs of step 3, elapsed minus summed tests was 0.4 to 1.0 s. Using 0 or 2 s moves the `b68146f` result from 216.6 to 220.6 s.
- **A: fixed durations.** A file takes its recorded time whatever runs beside it.
- **B: contention.** With `n` files running, each takes `1 + a(n−1)` times as long as alone. `a` is fitted so that `state`, `queue` and `conflict` together have their measured single-file time (quiet medians of step 3).
- A and B agree on the unchanged tree by construction. They differ on what a change does.

**Calibration** (A, all 48 runs): modelled minus recorded is at most 3.4 s, median absolute error 0.24 s, and under 1 s in 43 runs. This checks the order and the slot count against recorded package times. It is no check of the predicted savings: no split tree has run.

The four runs that step 1's table does not have (it lists the 44 that existed then), from the same script. The logs are `~/.local/state/software-factories/projects/sf/orders/<order>/merge/<commit>/test.log`, and the date is the log's mtime:

| commit | mtime (UTC) | order | tests | pass | fail | cancelled | skipped | todo | rows | mapped | ambiguous | unmapped | file durations | @sf/sf elapsed s | summed tests s | packages | sum of package s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a2c9c5e | 2026-12-26T21:33:25Z | keep-review-approvals-through-context-on | 441 | 441 | 0 | 0 | 0 | 0 | 441 | 441 | 0 | 0 | 0 | 272.709 | 1384.415 | 7 | 312.143 |
| ff4d219 | 2026-12-26T21:41:39Z | land-reviewed-slices-on-their-feature-br | 451 | 441 | 10 | 0 | 0 | 0 | 451 | 451 | 0 | 0 | 0 | 318.076 | 1662.377 | 7 | 359.543 |
| 5c96a60 | 2026-12-26T21:47:20Z | compare-the-runtime-and-factory-with-the | 441 | 441 | 0 | 0 | 0 | 0 | 441 | 441 | 0 | 0 | 0 | 297.603 | 1569.135 | 7 | 337.276 |
| 6432197 | 2026-12-26T21:53:53Z | land-reviewed-slices-on-their-feature-br | 451 | 451 | 0 | 0 | 0 | 0 | 451 | 451 | 0 | 0 | 0 | 323.869 | 1746.340 | 7 | 366.080 |

**Contention fit:**

| commit | `a` | slow-down at 11 | fitted / measured alone: state | queue | conflict |
| --- | --- | --- | --- | --- | --- |
| `b68146f` | 0.133 | 2.33× | 14.6 / 17.0 | 28.8 / 29.2 | 34.6 / 31.9 |
| `7f09347` | 0.141 | 2.41× | 14.6 / 17.0 | 27.5 / 29.2 | 36.0 / 31.9 |
| `6432197` | 0.201 | 3.01× | 14.2 / 17.0 | 27.4 / 29.2 | 36.4 / 31.9 |

The single-file figures are from a later tree than `b68146f` and from other load. B is a rough fit, not a measurement of contention.

**Longest-file floor.** The package cannot finish before its longest file. Unsplit, that is `merge.test.ts` at about 217 s, while all files together over 11 slots would need only about 92 s (A). So a saving in any other file saves next to nothing until `merge.test.ts` is split.

### Concurrency, files unchanged (`b68146f`)

| slots | 3 | 6 | 8 | 11 | 16 |
| --- | --- | --- | --- | --- | --- |
| A s | 357 | 240 | 225 | 218 | 217 |
| B s | 254 | 226 | 220 | 218 | 218 |

More slots save under 1 s. Fewer lose 2 to 139 s, so the selected-file value of 3 does not belong on the merge. After all the steps below, 16 slots model at 76 s (A) or 115 s (B) against 122 s at 11 under both. That is more files than cores, beyond anything fitted. No change to concurrency is recommended. It would edit `packages/sf/package.json`, which only the owner merges.

### Ranked fixes

Seconds of package time at `b68146f`, from 218. Each line is applied after the ones above it. "Recorded" inputs are from logs, "source" from reading code; every saving is modelled.

| # | fix | A saved / left | B saved / left | inputs |
| --- | --- | --- | --- | --- |
| 1 | split `merge.test.ts` in 3 | 84.8 / 133.2 | 85.1 / 132.9 | recorded test durations |
| 2 | make the longest files start first | 25.7 / 107.5 | 7.1 / 125.8 | recorded; assumes a perfect order |
| 3 | replace or shorten fixed waits (work orders 3 and 4) | 1.0 / 106.5 | 7.5 / 118.3 | source values, not measured |
| 4 | one CLI start fewer in each test | 2.3 / 104.2 | 3.3 / 115.0 | 0.13 s measured; that each test can lose one is **assumed** |
| 5 | cheaper shared setup (`pi --version` once) | 0.0 / 104.2 | 0.2 / 114.8 | 0.13 s measured |
| 6 | split the next long files (`proofs`, `sf`) | 15.4 / 88.8 | −0.1 / 114.9 | recorded |

**Reconciliation:** 218.0 − 84.8 − 25.7 − 1.0 − 2.3 − 0.0 − 15.4 = 88.8 (A). 218.0 − 85.1 − 7.1 − 7.5 − 3.3 − 0.2 + 0.1 = 114.9 (B). The model's baseline is 0.3 s under the recorded 218.3 s.

**The wait values in fix 3** (`WAITS` in `merge-timings.mjs`): written seconds removed from each file, taken as removed in full.

| file | change | written s | order |
| --- | --- | --- | --- |
| `proofs.test.ts` | `SF_COMMIT_LIMIT_MS` 10 s to 2 s in the two hung-signing tests | 2 × 8 = 16 | 3 |
| `merge.test.ts` | `sleep 2` in two checks, two merges each, replaced by a wait | 4 × 2 = 8 | 3 |
| `wake.test.ts` | stub `sleep 2` in two tests replaced by a wait | 2 × 2 = 4 | 3 |
| `sf.test.ts` | `STOPPED_GRACE_MS` 5 s to 1 s in four tests | 4 × 4 = 16 | 4 |

A wait on a file still takes as long as the state it waits for, so 8 and 4 are upper bounds. The `sleep 2` of `proofs.test.ts:411` is replaced too but not counted. `memory.test.ts` is not counted: its 15 s limit stays (see order 4).

**Without fix 2** (files keep name order), `wake.test.ts` ends last after the split, and the sequence is: split 133.2 / 132.9, waits 127.4 / 125.3, CLI starts 122.1 / 119.9, setup 122.0 / 119.7, more splits 122.0 / 122.0 (A / B). Splitting more files then saves nothing under A and **costs** 2.3 s under B, because the parts push later files back. Alone, on the unsplit tree, fixes 3, 4 and 5 save at most 8, 5 and 0.3 s, and 6 saves nothing.

**The newer trees** rank the same first fix. Later ones vary much more: fix 2 saves 28 / 10 s at `7f09347` and 65 / 22 s at `6432197`; fix 6 saves 8 / 0 and 11 / 4 s after the others, and 12 / 2 and 57 / 10 s in name order (A / B).

**Parts of the split.** Three is the choice. Two parts model at 118 (A) but 146 s (B), and four at 130 / 134 s at `b68146f`; at both newer trees three beats four.

**Signals.** Fix 3 replaces fixed sleeps by signals and shortens limits that a test waits out. A wait on something that never happens cannot become a signal: the three stub sleeps in `sf.test.ts:135–139` (13 s) must outlast the 5 s stopped grace to prove anything, and are not counted. The `merge` sleeps are shell commands in the test file. The stub sleeps of `wake` and `proofs` are carried out by `packages/agents/src/stub-agent.ts`, which has no command that waits on a file, so that needs a new command there. The lower `SF_COMMIT_LIMIT_MS` is test-only. A shorter stopped grace needs a new override in product code.

### Target

- **`@sf/sf` at most 135 s** at the `b68146f` size and load, from fix 1 alone (133 s under A and B).
- That absolute number does not carry to a later tree or a busier machine. A check that does: after the split, the package's `duration_ms` is **at most 0.8 × the summed seconds of the tests that were in `merge.test.ts`**, from the same log. Unsplit, it is at least 1.0 × by construction. Modelled after the split: 0.61 at `b68146f`, 0.60–0.62 at `7f09347`, 0.73–0.77 at `6432197`.
- **Below 109 s** (half of 218) appears only under A with fix 2 and more. B never goes under 114 s. Do not promise it.

### Work orders

In this order. Each keeps every test name and assertion. Timing proof is the `@sf/sf` section of the next merge's recorded `test.log`; run no extra suite for it. In each, `ℹ pass`, `ℹ fail 0` and `ℹ tests` must show the same count of tests as before, plus any the order itself adds.

**1. Split `packages/sf/test/merge.test.ts` into three files.** Saves about 85 s.
- Files: `merge.test.ts` and two new `merge-*.test.ts`; shared setup (lines 1–75 and the helpers that two parts use) in a helper that is not named `*.test.ts`, such as `test/merge-env.ts`.
- Cut in declaration order. At `7f09347` the balanced parts are tests 1–11, 12–26 and 27–43 (86 to 89 s each). Cutting by topic instead gives 116, 76 and 73 s, which is worse.
- Evidence: Answer and Model above.
- Accept: the three files' test names together equal the old file's, with no duplicate; test bodies unchanged; the 0.8 × check above.
- Risk: more files busy at once late in the run may expose timing failures that the lone tail hid. Not tested.

**2. Name files so that the longest start first.** Saves 7 to 26 s at `b68146f`, more on the newer trees.
- Files: names of files in `packages/sf/test` only, chosen from the log after order 1.
- Evidence: after order 1 the file that ends last starts late by name (`wake.test.ts` at `b68146f`, `review.test.ts` at `6432197`). Node 24 sorts by name.
- Accept: a rerun of the model on the post-split log names the files to move; after the merge, same test count and a lower `duration_ms` ÷ summed test seconds than the order 1 merge.
- This is the least certain saving: the model assumes perfect longest-first, and names go stale as tests grow. Skip it if a naming rule for ordering is unwanted.

**3. Waits on a signal, and a shorter commit limit for hung commits.** Part of fix 3. Not test-only: it adds a command to the stub agent.
- Files: `packages/agents/src/stub-agent.ts`, `packages/agents/test/stub.test.ts`, and `packages/sf/test/merge.test.ts` (or its parts after order 1), `wake.test.ts`, `proofs.test.ts`.
- Stub: add the line `wait <path>`, which returns once the path exists: `while (!existsSync(first!)) await setTimeout(50);`. Add one test of it to `stub.test.ts`.
- `wake.test.ts:206`: `sleep 2` becomes `wait <release>`; write the release file after `await wake("race")` (:209). `:316`: the same, written after the `until` for "the worker alone" (:328). In both, also write it in a `finally`.
- `proofs.test.ts:411`: `sleep 2` becomes `wait <release>`; write the file once both `sf start` processes have closed, then await `finished` for both.
- `merge.test.ts:271`: create `hold` in place of `slow`; remove it only once both merge logs contain the "waiting for the merges of" line, tolerating a log that does not exist yet, and also release it in the `finally`. A single log is not enough, because each merge logs the line before taking its turn. Both removals use `rmSync(hold, { force: true })`, so the second does not throw. Drop the `slow` clause of the check at :22 and fix the comment above it.
- `merge.test.ts:470` and `:1084`: the suite runs `while test -e ${slow}; do sleep 0.1; done`. Keep `slow` until the ledger shows the first order's `start` and both merge logs contain the "waiting for the merges of" line, tolerating a log that does not exist yet. A single log is not enough, because each merge logs the line before taking its turn. While `slow` is still held, assert that the other order's merge is still waiting and has written nothing to the ledger: exactly one of the two logs has its ` merge t/<slug> after waiting` line, and the ledger is exactly `setup`, `fixed` and `start` on one commit. Only then remove `slow`, and also release it in the `finally`; both removals use `rmSync(slow, { force: true })`.
- `proofs.test.ts`: in `withHungSigning` (:282), set `process.env.SF_COMMIT_LIMIT_MS = "2000"` and put `"10000"` back in its `finally`; the file-wide value at :16 stays. After the two `process.kill` calls (:315–316), add `assert.ok(signing())`, so that a limit that passed before the signals fails the test and does not pass unnoticed.
- Saves up to 28 s of written waits (8 + 4 + 16). The model's 1 to 8 s of package time for fix 3 includes order 4.
- Accept: no `sleep 2` remains at the places above; existing test names and assertions unchanged; `@sf/agents` has one more test, `@sf/sf` the same count; each of the two hung-signing tests is recorded under 10 s in the merge log, which the 10 s limit does not allow. The reviewer checks that each release comes after the state the old sleep was there to keep.
- Risk: 2 s also bounds the rebase and commit of `sf start` in those two tests, and the signalled test must see the signing and signal within it. Neither was run under load. Where each release belongs is read from the source, not run.

**4. A shorter stopped grace under test.** The rest of fix 3; optional.
- Files: `packages/sf/src/attempt.ts`, `packages/sf/src/start.ts`, `packages/sf/test/sf.test.ts`.
- `attempt.ts:19`: `const STOPPED_GRACE_MS = Number(process.env.SF_STOPPED_GRACE_MS) || 5_000;`.
- `start.ts:64`: add `SF_STOPPED_GRACE_MS` to the names that `writeShim` exports, and name it in the comment above. A terminal need not inherit the caller's environment, so without this the wrapper may not get the value.
- `sf.test.ts`: in the three tests of the loop at :108 and the test at :124, set `process.env.SF_STOPPED_GRACE_MS = "1000"` around `started` and delete it afterwards. In one of them, also assert that `<SF_STATE_DIR>/bin/sf` has the export. The test at :131 keeps the 5 s default, which its `sleep 1` between `done` and `working` needs.
- Saves up to 16 s of written waits (4 × 4).
- Accept: the default stays 5 s and the test at :131 still runs it; existing test names and assertions unchanged; the new assertion on the shim passes in the merge. The four tests' recorded seconds are expected to drop; load varies, so that is read and not gated.
- The `ai-memory` write limit (`memory.ts:41`, 15 s) gets no override. `memory.test.ts:120` is the only test that reaches it, so a shorter value there would leave the default untested. Its 13 s are not claimed.

Not proposed as orders: fewer CLI starts (no count outside three files, and no identified call to remove), shared setup (under 1 s), more splits (measure again after order 1), and concurrency.

**Owner-only and ADR.** Orders 1 to 4 touch no `package.json`, no `.factory/**` and no other protected path (`x-sf.merge.protectedPaths` in `.factory/factory.yaml`), and alter no ADR decision that I found (`docs/adr` mentions concurrency only in 0048, as a reason against one file at a time). A concurrency change, or a reporter that records file durations, would edit `packages/sf/package.json`: owner only. Recorded file durations would remove this model's largest gap.

### Audit

- **Review fixes (spiker attempt 8):** orders 3 and 4 and fix 3 were revised from source reading, and the model was rerun with the three `--commit` values above and the new `WAITS`. No test ran. API spend: cap zero, spent zero. `sf check` afterwards: `typecheck passed`, `test passed: no files to run`. Only this result line changed after it.
- **Invocations in this step:** the model script, the step 1 script, the Node source print, and the one `start.test.ts` run above. No multi-file benchmark, package run or suite run.
- **API spend:** cap zero, spent zero, in this step and in each earlier step as recorded.
- **Scope:** `spikes/sf-tests/` holds the four files of the work order: `REPORT.md`, `merge-timings.mjs`, `profile-file.mjs` and `profile-hooks.cjs`. No existing file of the repository changes.
- **`sf check`:** `typecheck passed`, `test passed: no files to run`, run after the last script change. Only report text changed afterwards, so it was not run again.
- **Checks of earlier steps:** recorded in their sections. The profiler and model scripts have no tests of their own.

### Checks after consolidating the scripts

`analysis.mjs`, `chosen.mjs`, `run-pairs.mjs`, `shared-costs.mjs`, `shared-costs.ts` and `windows.mjs` are now parts of `profile-file.mjs`, and the window tables of `step3-output.txt` are at the end of this file. Checked with Node 24.20.0, one test file at a time:

- `pairs <dir> state`: six runs, all passed, none contaminated. `windows <dir>` and the old `windows.mjs` printed identical output from those traces (`diff` found nothing). These times are not added to the tables above.
- `costs 1`: both rounds ran and printed their `COSTS` line, `sf start` 990 ms.
- `baseline` and `hooked` on `start.test.ts`: 7 of 7 passed in each.
- With `/tmp/sf-profile-file.lock` made by hand, `costs 1` was refused (exit 2). Under Node 26.14.0, `costs 1` and `pairs` were refused (exit 2).
- API spend: cap zero, spent zero.

### Gaps

- No file durations, so each file's time is inferred from its tests.
- No split or renamed tree has run; every saving is a prediction.
- Only five files were ever run alone (`state`, `queue`, `conflict`, `canary`, `start`); `merge.test.ts` never was, and it was not traced, so where its own time goes is unknown.
- Load during the recorded runs is unknown: the three trees used recorded 218 to 324 s, and size and load cannot be told apart.

## Script output

## Runs (44)

Logs are /Users/bpallam2/.local/state/software-factories/projects/sf/orders/<order>/merge/<commit>/test.log. The date is the log's mtime, a proxy for the run date.

| commit | mtime (UTC) | order | tests | pass | fail | cancelled | skipped | todo | rows | mapped | ambiguous | unmapped | file durations | @sf/sf elapsed s | summed tests s | packages | sum of package s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 5243c26 | 2026-12-25T12:37:11Z | remove-the-squash-merge-from-the-wt-driv | 66 | 66 | 0 | 0 | 0 | 0 | 66 | 66 | 0 | 0 | 0 | 65.039 | 164.487 | 7 | 91.977 |
| c1dc93c | 2026-12-25T15:41:46Z | a-lone-line-is-not-a-leftover-conflict-m | 83 | 83 | 0 | 0 | 0 | 0 | 83 | 83 | 0 | 0 | 0 | 66.129 | 232.522 | 7 | 101.662 |
| 9f27bcd | 2026-12-25T17:01:51Z | queue-a-start-when-every-worker-is-busy | 101 | 101 | 0 | 0 | 0 | 0 | 101 | 101 | 0 | 0 | 0 | 78.381 | 331.476 | 7 | 114.733 |
| 8f37cdb | 2026-12-25T19:07:40Z | tell-dontask-workers-up-front-not-to-wri | 154 | 154 | 0 | 0 | 0 | 0 | 154 | 154 | 0 | 0 | 0 | 101.994 | 406.634 | 7 | 139.955 |
| dc97a66 | 2026-12-25T20:17:24Z | add-sf-curate-new-and-sf-curate-list | 202 | 202 | 0 | 0 | 0 | 0 | 202 | 202 | 0 | 0 | 0 | 79.156 | 352.063 | 7 | 114.706 |
| 56c75c2 | 2026-12-25T21:21:32Z | hand-in-curator-drafts-as-work-orders | 228 | 228 | 0 | 0 | 0 | 0 | 228 | 228 | 0 | 0 | 0 | 92.888 | 507.841 | 7 | 130.224 |
| 6d4fae6 | 2026-12-25T21:49:01Z | record-that-a-worker-may-run-sf-check-an | 228 | 228 | 0 | 0 | 0 | 0 | 228 | 228 | 0 | 0 | 0 | 94.213 | 510.849 | 7 | 131.634 |
| 323fd3d | 2026-12-25T21:51:17Z | record-that-a-worker-may-run-sf-check-an | 228 | 228 | 0 | 0 | 0 | 0 | 228 | 228 | 0 | 0 | 0 | 95.600 | 520.157 | 7 | 133.279 |
| 553d31b | 2026-12-26T06:42:01Z | show-a-running-curator-request-in-the-ro | 241 | 241 | 0 | 0 | 0 | 0 | 241 | 241 | 0 | 0 | 0 | 109.838 | 537.547 | 7 | 147.045 |
| d5b4769 | 2026-12-26T09:54:34Z | run-the-lead-once-on-a-digest-with-the-s | 265 | 265 | 0 | 0 | 0 | 0 | 265 | 265 | 0 | 0 | 0 | 111.766 | 585.884 | 7 | 151.523 |
| 87a3f63 | 2026-12-26T09:57:02Z | run-the-lead-once-on-a-digest-with-the-s | 266 | 265 | 1 | 0 | 0 | 0 | 266 | 265 | 0 | 1 | 0 | 108.475 | 560.889 | 7 | 145.502 |
| 22636ac | 2026-12-26T10:02:42Z | run-the-lead-once-on-a-digest-with-the-s | 266 | 265 | 1 | 0 | 0 | 0 | 266 | 265 | 0 | 1 | 0 | 109.402 | 568.142 | 7 | 147.019 |
| d549b8f | 2026-12-26T10:43:48Z | ask-the-lead-again-when-an-order-merges | 291 | 291 | 0 | 0 | 0 | 0 | 291 | 291 | 0 | 0 | 0 | 117.664 | 703.042 | 7 | 155.574 |
| 5d541fa | 2026-12-26T11:00:00Z | tell-every-worker-that-ending-its-turn-e | 291 | 291 | 0 | 0 | 0 | 0 | 291 | 291 | 0 | 0 | 0 | 275.944 | 1151.798 | 7 | 347.627 |
| c62af69 | 2026-12-26T11:07:07Z | stop-three-sf-sf-test-files-from-failing | 291 | 291 | 0 | 0 | 0 | 0 | 291 | 291 | 0 | 0 | 0 | 329.396 | 1903.103 | 7 | 377.278 |
| deaeb00 | 2026-12-26T11:13:14Z | a-wrapper-finishes-its-work-when-signall | 295 | 295 | 0 | 0 | 0 | 0 | 295 | 295 | 0 | 0 | 0 | 302.631 | 1228.390 | 7 | 361.620 |
| 92df62c | 2026-12-26T11:19:05Z | background-wakes-run-as-sf-wake-run | 295 | 295 | 0 | 0 | 0 | 0 | 295 | 295 | 0 | 0 | 0 | 217.277 | 980.669 | 7 | 345.296 |
| c5e9bd6 | 2026-12-26T11:36:56Z | nine-sf-tests-name-the-project-s-state-d | 306 | 306 | 0 | 0 | 0 | 0 | 306 | 306 | 0 | 0 | 0 | 205.744 | 914.302 | 7 | 264.348 |
| 7976186 | 2026-12-26T12:21:17Z | a-repeated-command-with-the-same-key-doe | 319 | 319 | 0 | 0 | 0 | 0 | 319 | 319 | 0 | 0 | 0 | 236.025 | 1364.717 | 7 | 280.546 |
| 947a5d2 | 2026-12-26T12:25:09Z | a-repeated-command-with-the-same-key-doe | 319 | 319 | 0 | 0 | 0 | 0 | 319 | 319 | 0 | 0 | 0 | 179.904 | 861.904 | 7 | 228.820 |
| 2cab3a5 | 2026-12-26T12:28:18Z | sf-wake-starts-a-background-wake-and-re | 320 | 320 | 0 | 0 | 0 | 0 | 320 | 320 | 0 | 0 | 0 | 148.406 | 863.266 | 7 | 184.262 |
| 5956ea8 | 2026-12-26T12:31:21Z | the-curate-and-lead-tests-name-the-proje | 320 | 320 | 0 | 0 | 0 | 0 | 320 | 320 | 0 | 0 | 0 | 141.130 | 799.779 | 7 | 178.309 |
| e2acd00 | 2026-12-26T12:43:07Z | reconcile-wakes-lost-attempts-and-orders | 325 | 325 | 0 | 0 | 0 | 0 | 325 | 325 | 0 | 0 | 0 | 275.852 | 1205.545 | 7 | 319.447 |
| 959f822 | 2026-12-26T12:51:09Z | the-state-paths-know-a-project-s-directo | 325 | 325 | 0 | 0 | 0 | 0 | 325 | 325 | 0 | 0 | 0 | 142.460 | 829.018 | 7 | 178.529 |
| c944c9e | 2026-12-26T12:54:18Z | record-the-owner-s-merge-and-refuse-a-se | 330 | 330 | 0 | 0 | 0 | 0 | 330 | 330 | 0 | 0 | 0 | 149.045 | 805.967 | 7 | 184.852 |
| dffdeb0 | 2026-12-26T13:49:08Z | sf-warns-of-a-running-merge-and-reports | 342 | 342 | 0 | 0 | 0 | 0 | 342 | 342 | 0 | 0 | 0 | 198.677 | 912.911 | 7 | 236.179 |
| 2b5a93b | 2026-12-26T14:12:26Z | sf-runs-a-work-order-kept-in-a-project-d | 348 | 348 | 0 | 0 | 0 | 0 | 348 | 348 | 0 | 0 | 0 | 195.477 | 891.365 | 7 | 233.158 |
| 682eca2 | 2026-12-26T14:53:12Z | a-repository-without-shared-records-star | 361 | 361 | 0 | 0 | 0 | 0 | 361 | 361 | 0 | 0 | 0 | 207.378 | 992.469 | 7 | 245.296 |
| b68146f | 2026-12-26T16:04:30Z | make-sf-help-and-sf-h-print-usage-succes | 379 | 379 | 0 | 0 | 0 | 0 | 379 | 379 | 0 | 0 | 0 | 218.299 | 999.209 | 7 | 259.935 |
| 8b3a563 | 2026-12-26T16:23:22Z | record-the-driver-boundary-and-external | 382 | 382 | 0 | 0 | 0 | 0 | 382 | 382 | 0 | 0 | 0 | 230.886 | 1074.043 | 7 | 273.647 |
| 9d5a96a | 2026-12-26T16:49:58Z | validate-the-optional-project-driver-rol | 382 | 382 | 0 | 0 | 0 | 0 | 382 | 382 | 0 | 0 | 0 | 421.159 | 2015.445 | 7 | 469.014 |
| 4e11202 | 2026-12-26T16:59:41Z | make-external-drafts-wait-for-explicit-h | 387 | 387 | 0 | 0 | 0 | 0 | 387 | 387 | 0 | 0 | 0 | 525.882 | 2063.195 | 7 | 577.275 |
| e2bba8c | 2026-12-26T17:05:49Z | make-external-drafts-wait-for-explicit-h | 387 | 387 | 0 | 0 | 0 | 0 | 387 | 387 | 0 | 0 | 0 | 321.562 | 1484.210 | 7 | 363.852 |
| 59dec1a | 2026-12-26T17:15:32Z | make-external-drafts-wait-for-explicit-h | 387 | 386 | 0 | 1 | 0 | 0 | 387 | 387 | 0 | 0 | 0 | 535.635 | 3506.397 | 7 | 579.917 |
| 6432d20 | 2026-12-26T17:22:57Z | build-and-test-the-private-osc-7577-prot | 394 | 394 | 0 | 0 | 0 | 0 | 394 | 394 | 0 | 0 | 0 | 398.760 | 1994.189 | 7 | 441.923 |
| 5102b14 | 2026-12-26T17:27:24Z | build-and-test-the-private-osc-7577-prot | 394 | 394 | 0 | 0 | 0 | 0 | 394 | 394 | 0 | 0 | 0 | 225.688 | 1157.339 | 7 | 264.436 |
| 07cba16 | 2026-12-26T17:31:57Z | build-and-test-the-private-osc-7577-prot | 394 | 394 | 0 | 0 | 0 | 0 | 394 | 394 | 0 | 0 | 0 | 209.239 | 1029.437 | 7 | 269.230 |
| db643b0 | 2026-12-26T17:37:06Z | support-kept-hc-terminals-without-changi | 394 | 394 | 0 | 0 | 0 | 0 | 394 | 394 | 0 | 0 | 0 | 253.523 | 1427.080 | 7 | 297.024 |
| b90c619 | 2026-12-26T17:41:18Z | support-kept-hc-terminals-without-changi | 394 | 394 | 0 | 0 | 0 | 0 | 394 | 394 | 0 | 0 | 0 | 211.469 | 1042.778 | 7 | 248.694 |
| 3f69e86 | 2026-12-26T18:32:30Z | gate-landing-on-the-full-suite-and-enabl | 406 | 406 | 0 | 0 | 0 | 0 | 406 | 406 | 0 | 0 | 0 | 233.973 | 1041.045 | 7 | 270.553 |
| 31eb626 | 2026-12-26T19:23:07Z | require-a-read-only-review-before-an-ord | 419 | 419 | 0 | 0 | 0 | 0 | 419 | 419 | 0 | 0 | 0 | 248.622 | 1198.336 | 7 | 286.224 |
| 18c1b5f | 2026-12-26T19:28:15Z | require-a-read-only-review-before-an-ord | 419 | 419 | 0 | 0 | 0 | 0 | 419 | 419 | 0 | 0 | 0 | 264.743 | 1256.356 | 7 | 303.468 |
| ebd8984 | 2026-12-26T20:03:54Z | serialize-each-project-s-final-merges-on | 436 | 436 | 0 | 0 | 0 | 0 | 436 | 436 | 0 | 0 | 0 | 253.927 | 1247.756 | 7 | 290.921 |
| 7f09347 | 2026-12-26T21:10:11Z | take-tests-off-the-implementer-station | 439 | 439 | 0 | 0 | 0 | 0 | 439 | 439 | 0 | 0 | 0 | 266.070 | 1320.172 | 7 | 304.432 |

Unavailable commits: 0
Runs whose rows differ from the recorded test count: 0
All runs: recorded 13799, rows 13799 = mapped 13797 + ambiguous 0 + unmapped 2

- unmapped: 87a3f63 "/Users/bpallam2/Desktop/SocialSystemsLab/software-factories.sf-run-the-lead-once-on-a-digest-with-the-s/packages/sf/test/env.ts" 0.155 s 
- unmapped: 22636ac "/Users/bpallam2/Desktop/SocialSystemsLab/software-factories.sf-run-the-lead-once-on-a-digest-with-the-s/packages/sf/test/env.ts" 0.185 s 

## Run b68146f

Log: /Users/bpallam2/.local/state/software-factories/projects/sf/orders/make-sf-help-and-sf-h-print-usage-succes/merge/b68146f/test.log
mtime 2026-12-26T16:04:30Z; @sf/sf elapsed 218.299 s; summed tests 999.209 s; sum of 7 packages 259.935 s.

### Per file

| file | tests | summed test s | recorded file s | slowest test s | tests over 5 s |
| --- | --- | --- | --- | --- | --- |
| merge.test.ts | 37 | 216.530 | not recorded | 13.851 | 22 |
| proofs.test.ts | 26 | 106.797 | not recorded | 13.363 | 6 |
| sf.test.ts | 17 | 80.674 | not recorded | 20.564 | 6 |
| conflict.test.ts | 11 | 76.492 | not recorded | 10.614 | 9 |
| lead-rerun.test.ts | 5 | 76.058 | not recorded | 21.694 | 4 |
| curate.test.ts | 38 | 72.620 | not recorded | 5.510 | 1 |
| queue.test.ts | 6 | 64.338 | not recorded | 12.865 | 6 |
| wake.test.ts | 16 | 59.138 | not recorded | 8.786 | 6 |
| memory.test.ts | 4 | 53.944 | not recorded | 24.521 | 4 |
| waits.test.ts | 11 | 51.160 | not recorded | 19.162 | 3 |
| state.test.ts | 18 | 33.216 | not recorded | 10.831 | 2 |
| check.test.ts | 5 | 22.056 | not recorded | 6.311 | 2 |
| lead-hand-in.test.ts | 6 | 20.338 | not recorded | 5.690 | 1 |
| signals.test.ts | 4 | 15.657 | not recorded | 6.925 | 2 |
| lead-store.test.ts | 22 | 14.813 | not recorded | 13.385 | 1 |
| move.test.ts | 16 | 11.122 | not recorded | 2.045 | 0 |
| release.test.ts | 7 | 9.898 | not recorded | 5.561 | 1 |
| curator.test.ts | 33 | 6.723 | not recorded | 1.407 | 0 |
| canary.test.ts | 2 | 2.979 | not recorded | 1.848 | 0 |
| outbox.test.ts | 11 | 2.822 | not recorded | 1.383 | 0 |
| lead-run.test.ts | 9 | 1.548 | not recorded | 0.495 | 0 |
| tools.test.ts | 12 | 0.242 | not recorded | 0.171 | 0 |
| draft.test.ts | 54 | 0.028 | not recorded | 0.007 | 0 |
| memory-page.test.ts | 2 | 0.014 | not recorded | 0.013 | 0 |
| start.test.ts | 7 | 0.001 | not recorded | 0.000 | 0 |

### Slowest 25 tests

| # | s | file | test |
| --- | --- | --- | --- |
| 1 | 24.521 | memory.test.ts | a write that hangs is killed, and the order stays merged |
| 2 | 21.694 | lead-rerun.test.ts | with only started orders left, a merge and a block ask the lead nothing |
| 3 | 20.564 | sf.test.ts | a permission prompt, or work taken up again, does not end the attempt |
| 4 | 19.162 | waits.test.ts | an order with two dependencies starts once, after the second merge |
| 5 | 18.760 | lead-rerun.test.ts | a merge asks the lead once, and starts what it released before the lead answers |
| 6 | 18.549 | lead-rerun.test.ts | a block asks the lead once, and an order that waited for the blocked one starts |
| 7 | 13.851 | merge.test.ts | a passed order lands as the branch's own commits, and the worktree and branch go |
| 8 | 13.385 | lead-store.test.ts | a queued start of an order that was made to wait happens after the merge |
| 9 | 13.363 | proofs.test.ts | a commit that hangs is stopped, fails the task, and says why |
| 10 | 13.011 | memory.test.ts | a merged order's page is written from the order's repository |
| 11 | 12.865 | queue.test.ts | the start queued first happens first |
| 12 | 12.737 | proofs.test.ts | a signalled wrapper still stops a commit that hangs |
| 13 | 12.432 | queue.test.ts | a start that finds every worker busy happens when the attempt ends |
| 14 | 12.425 | waits.test.ts | an order starts by itself once the one it depends on has merged |
| 15 | 12.251 | lead-rerun.test.ts | a merge that fails asks the lead once, and not again for the order it left blocked |
| 16 | 11.764 | merge.test.ts | two orders of one repository merged at once both land, one after the other |
| 17 | 10.831 | state.test.ts | a work order kept in a project directory runs to merged |
| 18 | 10.614 | conflict.test.ts | after no report on a conflict the next brief has the section again, and the edits stay |
| 19 | 10.526 | merge.test.ts | sf merge killed after the fast-forward ends merged when run again |
| 20 | 10.346 | queue.test.ts | a wake that finds a worker free starts the queued task once |
| 21 | 10.212 | queue.test.ts | a queued start that fails does not keep the place from the next one |
| 22 | 9.604 | conflict.test.ts | a rebase past its time limit leaves the attempt not started, and no rebase open |
| 23 | 9.431 | proofs.test.ts | files that changed and changed back take the first pass again |
| 24 | 9.299 | queue.test.ts | an attempt settled as lost starts what is queued |
| 25 | 9.198 | merge.test.ts | a target that moves while the checks run is rebased onto again |

76 tests take over 5 s. The slowest 22 sum to 313.466 s, 31.4 % of the summed test time.

## Run 7f09347

Log: /Users/bpallam2/.local/state/software-factories/projects/sf/orders/take-tests-off-the-implementer-station/merge/7f09347/test.log
mtime 2026-12-26T21:10:11Z; @sf/sf elapsed 266.070 s; summed tests 1320.172 s; sum of 7 packages 304.432 s.

### Per file

| file | tests | summed test s | recorded file s | slowest test s | tests over 5 s |
| --- | --- | --- | --- | --- | --- |
| merge.test.ts | 43 | 264.169 | not recorded | 16.924 | 24 |
| proofs.test.ts | 26 | 117.505 | not recorded | 14.547 | 7 |
| review.test.ts | 11 | 117.202 | not recorded | 24.122 | 8 |
| check.test.ts | 14 | 91.429 | not recorded | 15.272 | 10 |
| sf.test.ts | 17 | 88.319 | not recorded | 20.817 | 6 |
| conflict.test.ts | 11 | 85.988 | not recorded | 11.633 | 10 |
| lead-rerun.test.ts | 5 | 85.162 | not recorded | 25.297 | 5 |
| curate.test.ts | 38 | 78.376 | not recorded | 5.084 | 1 |
| queue.test.ts | 6 | 65.662 | not recorded | 13.078 | 6 |
| memory.test.ts | 4 | 60.008 | not recorded | 24.640 | 4 |
| wake.test.ts | 16 | 50.267 | not recorded | 6.981 | 2 |
| test-line.test.ts | 16 | 44.789 | not recorded | 15.644 | 3 |
| waits.test.ts | 11 | 35.032 | not recorded | 12.466 | 3 |
| state.test.ts | 18 | 34.434 | not recorded | 11.449 | 2 |
| lead-hand-in.test.ts | 6 | 20.960 | not recorded | 5.918 | 1 |
| lead-store.test.ts | 22 | 18.087 | not recorded | 16.119 | 1 |
| signals.test.ts | 4 | 15.252 | not recorded | 6.986 | 2 |
| move.test.ts | 17 | 13.355 | not recorded | 2.527 | 0 |
| outbox.test.ts | 14 | 11.353 | not recorded | 4.003 | 0 |
| release.test.ts | 7 | 9.105 | not recorded | 5.268 | 1 |
| curator.test.ts | 33 | 8.126 | not recorded | 1.699 | 0 |
| canary.test.ts | 2 | 3.540 | not recorded | 2.248 | 0 |
| lead-run.test.ts | 9 | 1.892 | not recorded | 0.644 | 0 |
| tools.test.ts | 14 | 0.124 | not recorded | 0.054 | 0 |
| memory-page.test.ts | 2 | 0.015 | not recorded | 0.012 | 0 |
| draft.test.ts | 54 | 0.014 | not recorded | 0.001 | 0 |
| osc7577.test.ts | 12 | 0.003 | not recorded | 0.001 | 0 |
| start.test.ts | 7 | 0.002 | not recorded | 0.001 | 0 |

### Slowest 25 tests

| # | s | file | test |
| --- | --- | --- | --- |
| 1 | 25.297 | lead-rerun.test.ts | with only started orders left, a merge and a block ask the lead nothing |
| 2 | 24.640 | memory.test.ts | a write that hangs is killed, and the order stays merged |
| 3 | 24.122 | review.test.ts | only the approved change lands, through a clean rebase of it |
| 4 | 21.144 | review.test.ts | a review reads the goal, the plan, and the whole diff, and records its verdict |
| 5 | 20.817 | sf.test.ts | a permission prompt, or work taken up again, does not end the attempt |
| 6 | 19.670 | lead-rerun.test.ts | a merge asks the lead once, and starts what it released before the lead answers |
| 7 | 19.432 | lead-rerun.test.ts | a block asks the lead once, and an order that waited for the blocked one starts |
| 8 | 16.924 | merge.test.ts | a passed order lands as the branch's own commits, and the worktree and branch go |
| 9 | 16.884 | review.test.ts | the third rejection blocks without asking the model, and sf say counts anew |
| 10 | 16.119 | lead-store.test.ts | a queued start of an order that was made to wait happens after the merge |
| 11 | 15.644 | test-line.test.ts | landings of one project check and merge in the order they asked |
| 12 | 15.577 | review.test.ts | a resolved conflict needs a new approval, for the foreman's merge too |
| 13 | 15.272 | check.test.ts | a worker's picked files are proved step by step, and the merge runs the whole checks |
| 14 | 15.220 | memory.test.ts | a merged order's page is written from the order's repository |
| 15 | 14.749 | merge.test.ts | two orders of one repository merged at once both land, one after the other |
| 16 | 14.680 | lead-rerun.test.ts | a merge that fails asks the lead once, and not again for the order it left blocked |
| 17 | 14.672 | check.test.ts | an implementer runs and proves only the typecheck, and the merge still runs every check |
| 18 | 14.547 | proofs.test.ts | a commit that hangs is stopped, fails the task, and says why |
| 19 | 13.477 | proofs.test.ts | a signalled wrapper still stops a commit that hangs |
| 20 | 13.078 | queue.test.ts | the start queued first happens first |
| 21 | 12.789 | merge.test.ts | sf merge killed after the fast-forward ends merged when run again |
| 22 | 12.466 | waits.test.ts | an order with two dependencies starts once, after the second merge |
| 23 | 11.863 | queue.test.ts | a start that finds every worker busy happens when the attempt ends |
| 24 | 11.713 | queue.test.ts | a queued start that fails does not keep the place from the next one |
| 25 | 11.633 | conflict.test.ts | a rebase past its time limit leaves the attempt not started, and no rebase open |

96 tests take over 5 s. The slowest 22 sum to 377.219 s, 28.6 % of the summed test time.

## Step 3 per-test tables

The output of `windows` for both sets of step 3 runs.

```
===== windows, first set

## state pair 1: a work order kept in a project directory runs to merged
window 5.282 s of file 18.300 s; node reports 5.282 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        2           0    0.167    0.151      0.151  measured
git                 222           0    0.504    0.416      0.405  measured
npm                   0           0    0.000    0.000      0.000  zero
sqlite              583           0    0.034    0.034      0.033  measured
node startup         12           0    0.663    0.663      0.661  measured
fixed wait            0           0    0.000    0.000      0.000  zero
other                62           3    6.137    3.581      2.415  partial
polling              83           0    4.239    4.239      1.584  measured
covered by any span 5.248 s; in two or more categories (sum of unions - covered) 3.835 s
reconciliation: counted 5.248 + unattributed 0.034 = elapsed 5.282 s
started here: sf CLI 6, wt switch 1, pi 2, git from Node 14, npm 0, lsof 0
largest span names (n, union s)
     83    4.239  timer 50 ms at packages/sf/test/env.ts:123
      2    1.679  detached sf wake-run
      1    1.351  detached sf merge-run
      6    0.515  module load
      5    0.474  wt list
      3    0.468  wt step
      2    0.418  pi
     24    0.411  pgrep
      1    0.329  wt remove
    209    0.256  git (trace2)
      1    0.208  sf merge
      9    0.202  wt config

## state pair 2: a work order kept in a project directory runs to merged
window 5.271 s of file 17.433 s; node reports 5.271 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        2           0    0.159    0.144      0.144  measured
git                 222           0    0.436    0.362      0.351  measured
npm                   0           0    0.000    0.000      0.000  zero
sqlite              577           0    0.041    0.041      0.040  measured
node startup         12           0    0.806    0.806      0.804  measured
fixed wait            0           0    0.000    0.000      0.000  zero
other                61           3    6.058    3.641      2.382  partial
polling              79           0    4.033    4.033      1.512  measured
covered by any span 5.233 s; in two or more categories (sum of unions - covered) 3.794 s
reconciliation: counted 5.233 + unattributed 0.038 = elapsed 5.271 s
started here: sf CLI 6, wt switch 1, pi 2, git from Node 14, npm 0, lsof 0
largest span names (n, union s)
     79    4.033  timer 50 ms at packages/sf/test/env.ts:123
      2    1.627  detached sf wake-run
      1    1.250  detached sf merge-run
      6    0.651  module load
      5    0.432  wt list
      2    0.430  pi
     23    0.407  pgrep
      3    0.404  wt step
      1    0.340  sf say
      1    0.333  wt remove
    209    0.227  git (trace2)
      1    0.201  sf merge

## state pair 3: a work order kept in a project directory runs to merged
window 5.051 s of file 17.512 s; node reports 5.051 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        2           0    0.152    0.137      0.137  measured
git                 222           0    0.492    0.398      0.389  measured
npm                   0           0    0.000    0.000      0.000  zero
sqlite              577           0    0.043    0.043      0.042  measured
node startup         12           0    0.641    0.641      0.638  measured
fixed wait            0           0    0.000    0.000      0.000  zero
other                60           3    5.925    3.473      2.351  partial
polling              79           0    4.034    4.034      1.453  measured
covered by any span 5.010 s; in two or more categories (sum of unions - covered) 3.714 s
reconciliation: counted 5.010 + unattributed 0.041 = elapsed 5.051 s
started here: sf CLI 6, wt switch 1, pi 2, git from Node 14, npm 0, lsof 0
largest span names (n, union s)
     79    4.034  timer 50 ms at packages/sf/test/env.ts:123
      2    1.654  detached sf wake-run
      1    1.269  detached sf merge-run
      6    0.499  module load
      5    0.435  wt list
      2    0.431  pi
      3    0.426  wt step
     22    0.386  pgrep
      1    0.328  wt remove
    209    0.249  git (trace2)
      9    0.196  wt config
      1    0.195  sf merge

## queue pair 1: a wake that finds a worker free starts the queued task once
window 11.767 s of file 61.397 s; node reports 11.767 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        4           0    0.858    0.799      0.799  measured
git                 196           0    0.646    0.598      0.564  measured
npm                   0           0    0.000    0.000      0.000  zero
sqlite              578           0    0.071    0.071      0.071  measured
node startup         12           0    1.546    1.546      1.546  measured
fixed wait            0           0    0.000    0.000      0.000  zero
other               137           3   19.435   10.207      7.284  partial
polling             118           0    6.097    6.097      1.429  measured
covered by any span 11.694 s; in two or more categories (sum of unions - covered) 7.625 s
reconciliation: counted 11.694 + unattributed 0.073 = elapsed 11.767 s
started here: sf CLI 6, wt switch 2, pi 3, git from Node 12, npm 0, lsof 0
largest span names (n, union s)
      3    8.595  detached sf wake-run
    118    6.097  timer 50 ms at packages/sf/test/env.ts:123
     99    4.052  pgrep
      3    2.150  pi
      4    1.374  wt list
      6    1.296  module load
      2    1.175  sf order
      2    0.799  wt switch
     11    0.742  wt config
      2    0.645  wt step
      4    0.359  wt hook
    186    0.303  git (trace2)

## queue pair 2: a wake that finds a worker free starts the queued task once
window 6.153 s of file 45.402 s; node reports 6.153 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        4           0    0.478    0.432      0.432  measured
git                 196           0    0.500    0.469      0.437  measured
npm                   0           0    0.000    0.000      0.000  zero
sqlite              530           0    0.029    0.029      0.029  measured
node startup         12           0    0.802    0.802      0.802  measured
fixed wait            0           0    0.000    0.000      0.000  zero
other                96           3    9.231    5.006      3.323  partial
polling              72           0    3.685    3.685      1.096  measured
covered by any span 6.119 s; in two or more categories (sum of unions - covered) 4.304 s
reconciliation: counted 6.119 + unattributed 0.034 = elapsed 6.153 s
started here: sf CLI 6, wt switch 2, pi 3, git from Node 12, npm 0, lsof 0
largest span names (n, union s)
      3    4.089  detached sf wake-run
     72    3.685  timer 50 ms at packages/sf/test/env.ts:123
     58    1.615  pgrep
      4    0.948  wt list
      3    0.793  pi
      6    0.634  module load
      2    0.600  sf order
     11    0.457  wt config
      2    0.432  wt switch
    186    0.306  git (trace2)
      2    0.268  wt step
      4    0.218  wt hook

## queue pair 3: a wake that finds a worker free starts the queued task once
window 4.449 s of file 31.362 s; node reports 4.450 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        4           0    0.349    0.313      0.313  measured
git                 196           0    0.375    0.312      0.284  measured
npm                   0           0    0.000    0.000      0.000  zero
sqlite              516           0    0.021    0.021      0.021  measured
node startup         12           0    0.645    0.645      0.645  measured
fixed wait            0           0    0.000    0.000      0.000  zero
other                85           3    6.016    3.473      2.222  partial
polling              58           0    2.965    2.965      0.939  measured
covered by any span 4.424 s; in two or more categories (sum of unions - covered) 3.305 s
reconciliation: counted 4.424 + unattributed 0.025 = elapsed 4.449 s
started here: sf CLI 6, wt switch 2, pi 3, git from Node 12, npm 0, lsof 0
largest span names (n, union s)
     58    2.965  timer 50 ms at packages/sf/test/env.ts:123
      3    2.792  detached sf wake-run
     47    0.855  pgrep
      3    0.647  pi
      4    0.517  wt list
      6    0.502  module load
      2    0.432  sf order
      2    0.313  wt switch
     11    0.224  wt config
      2    0.205  wt step
    186    0.189  git (trace2)
      6    0.143  node boot

## queue pair 4: a wake that finds a worker free starts the queued task once
window 4.383 s of file 30.807 s; node reports 4.383 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        4           0    0.304    0.270      0.270  measured
git                 196           0    0.355    0.301      0.278  measured
npm                   0           0    0.000    0.000      0.000  zero
sqlite              512           0    0.020    0.020      0.020  measured
node startup         12           0    0.659    0.659      0.659  measured
fixed wait            0           0    0.000    0.000      0.000  zero
other                85           3    6.010    3.472      2.256  partial
polling              56           0    2.863    2.863      0.874  measured
covered by any span 4.357 s; in two or more categories (sum of unions - covered) 3.228 s
reconciliation: counted 4.357 + unattributed 0.026 = elapsed 4.383 s
started here: sf CLI 6, wt switch 2, pi 3, git from Node 12, npm 0, lsof 0
largest span names (n, union s)
     56    2.863  timer 50 ms at packages/sf/test/env.ts:123
      3    2.745  detached sf wake-run
     47    0.864  pgrep
      3    0.700  pi
      6    0.515  module load
      4    0.485  wt list
      2    0.450  sf order
      2    0.270  wt switch
     11    0.234  wt config
      2    0.197  wt step
    186    0.181  git (trace2)
      6    0.144  node boot

## conflict pair 1: a rebase past its time limit leaves the attempt not started, and no rebase open
window 5.489 s of file 32.315 s; node reports 5.489 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        3           0    0.201    0.180      0.180  measured
git                 282           1    0.767    0.569      0.550  partial
npm                   0           0    0.000    0.000      0.000  zero
sqlite              110           0    0.003    0.003      0.003  measured
node startup          4           0    0.208    0.208      0.208  measured
fixed wait            2           0    3.002    3.002      2.989  measured
other                30           0    7.612    4.664      0.888  measured
polling              13           0    0.664    0.664      0.664  measured
covered by any span 5.482 s; in two or more categories (sum of unions - covered) 3.807 s
reconciliation: counted 5.482 + unattributed 0.007 = elapsed 5.489 s
started here: sf CLI 2, wt switch 2, pi 0, git from Node 21, npm 0, lsof 0
largest span names (n, union s)
      2    4.651  sf start
      2    2.092  wt step
      1    2.001  timer 2000 ms at packages/wt/src/index.ts:64
      1    1.001  timer 1000 ms at packages/wt/src/index.ts:50
      4    0.711  wt list
     13    0.664  timer 50 ms at packages/sf/test/env.ts:123
    262    0.349  git (trace2)
      2    0.180  wt switch
      2    0.162  module load
     10    0.111  git rev-parse
      4    0.085  git config
      2    0.063  wt hook

## conflict pair 2: a rebase past its time limit leaves the attempt not started, and no rebase open
window 8.535 s of file 72.762 s; node reports 8.536 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        3           0    0.398    0.370      0.370  measured
git                 282           1    1.246    1.086      1.061  partial
npm                   0           0    0.000    0.000      0.000  zero
sqlite              110           0    0.008    0.008      0.008  measured
node startup          4           0    0.315    0.315      0.315  measured
fixed wait            2           0    3.002    3.002      2.979  measured
other                37           0   11.854    7.132      2.746  measured
polling              20           0    1.033    1.033      1.033  measured
covered by any span 8.511 s; in two or more categories (sum of unions - covered) 4.434 s
reconciliation: counted 8.511 + unattributed 0.024 = elapsed 8.535 s
started here: sf CLI 2, wt switch 2, pi 0, git from Node 21, npm 0, lsof 0
largest span names (n, union s)
      2    7.086  sf start
      2    2.214  wt step
      4    2.143  wt list
      1    2.001  timer 2000 ms at packages/wt/src/index.ts:64
     20    1.033  timer 50 ms at packages/sf/test/env.ts:123
      1    1.001  timer 1000 ms at packages/wt/src/index.ts:50
    262    0.602  git (trace2)
      2    0.370  wt switch
      2    0.259  module load
     10    0.223  git rev-parse
      2    0.184  wt hook
      4    0.176  git config

## conflict pair 3: a rebase past its time limit leaves the attempt not started, and no rebase open
window 5.796 s of file 36.094 s; node reports 5.797 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        3           0    0.226    0.204      0.204  measured
git                 282           1    0.761    0.602      0.581  partial
npm                   0           0    0.000    0.000      0.000  zero
sqlite              110           0    0.004    0.004      0.004  measured
node startup          4           0    0.220    0.220      0.220  measured
fixed wait            2           0    3.003    3.003      2.987  measured
other                31           0    8.125    4.953      1.077  measured
polling              14           0    0.715    0.715      0.715  measured
covered by any span 5.788 s; in two or more categories (sum of unions - covered) 3.913 s
reconciliation: counted 5.788 + unattributed 0.009 = elapsed 5.796 s
started here: sf CLI 2, wt switch 2, pi 0, git from Node 21, npm 0, lsof 0
largest span names (n, union s)
      2    4.945  sf start
      2    2.095  wt step
      1    2.001  timer 2000 ms at packages/wt/src/index.ts:64
      1    1.002  timer 1000 ms at packages/wt/src/index.ts:50
      4    0.927  wt list
     14    0.715  timer 50 ms at packages/sf/test/env.ts:123
    262    0.368  git (trace2)
      2    0.204  wt switch
      2    0.173  module load
     10    0.120  git rev-parse
      2    0.065  wt hook
      4    0.050  git config

## conflict pair 4: a rebase past its time limit leaves the attempt not started, and no rebase open
window 5.700 s of file 34.060 s; node reports 5.700 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        3           0    0.243    0.215      0.215  measured
git                 282           1    0.798    0.609      0.584  partial
npm                   0           0    0.000    0.000      0.000  zero
sqlite              110           0    0.003    0.003      0.003  measured
node startup          4           0    0.218    0.218      0.218  measured
fixed wait            2           0    3.002    3.002      2.986  measured
other                30           0    8.014    4.907      1.021  measured
polling              13           0    0.665    0.665      0.665  measured
covered by any span 5.693 s; in two or more categories (sum of unions - covered) 3.927 s
reconciliation: counted 5.693 + unattributed 0.008 = elapsed 5.700 s
started here: sf CLI 2, wt switch 2, pi 0, git from Node 21, npm 0, lsof 0
largest span names (n, union s)
      2    4.900  sf start
      2    2.133  wt step
      1    2.001  timer 2000 ms at packages/wt/src/index.ts:64
      1    1.001  timer 1000 ms at packages/wt/src/index.ts:50
      4    0.818  wt list
     13    0.665  timer 50 ms at packages/sf/test/env.ts:123
    262    0.373  git (trace2)
      2    0.215  wt switch
      2    0.170  module load
     10    0.130  git rev-parse
      2    0.072  wt hook
      4    0.050  git config
===== windows, second set

## queue pair 1: a wake that finds a worker free starts the queued task once
window 4.055 s of file 29.872 s; node reports 4.055 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        4           0    0.296    0.265      0.265  measured
git                 196           0    0.326    0.264      0.243  measured
npm                   0           0    0.000    0.000      0.000  zero
sqlite              506           0    0.019    0.019      0.019  measured
node startup         12           0    0.642    0.642      0.642  measured
fixed wait            0           0    0.000    0.000      0.000  zero
other                82           3    5.529    3.225      2.065  partial
polling              53           0    2.701    2.701      0.803  measured
covered by any span 4.037 s; in two or more categories (sum of unions - covered) 3.078 s
reconciliation: counted 4.037 + unattributed 0.018 = elapsed 4.055 s
started here: sf CLI 6, wt switch 2, pi 3, git from Node 12, npm 0, lsof 0
largest span names (n, union s)
     53    2.701  timer 50 ms at packages/sf/test/env.ts:123
      3    2.560  detached sf wake-run
     44    0.752  pgrep
      3    0.636  pi
      6    0.498  module load
      4    0.442  wt list
      2    0.424  sf order
      2    0.265  wt switch
     11    0.203  wt config
      2    0.184  wt step
    186    0.154  git (trace2)
      6    0.144  node boot

## queue pair 2: a wake that finds a worker free starts the queued task once
window 10.911 s of file 70.227 s; node reports 10.912 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        4           0    0.818    0.735      0.735  measured
git                 196           0    0.563    0.538      0.491  measured
npm                   0           0    0.000    0.000      0.000  zero
sqlite              524           0    0.034    0.034      0.034  measured
node startup         12           0    1.772    1.772      1.772  measured
fixed wait            0           0    0.000    0.000      0.000  zero
other               128           3   18.189    9.919      6.906  partial
polling             100           0    5.166    5.166      0.936  measured
covered by any span 10.874 s; in two or more categories (sum of unions - covered) 7.289 s
reconciliation: counted 10.874 + unattributed 0.038 = elapsed 10.911 s
started here: sf CLI 6, wt switch 2, pi 3, git from Node 12, npm 0, lsof 0
largest span names (n, union s)
      3    7.535  detached sf wake-run
    100    5.166  timer 50 ms at packages/sf/test/env.ts:123
     90    3.458  pgrep
      3    1.927  pi
      2    1.560  sf order
      6    1.540  module load
      4    1.390  wt list
      2    0.735  wt switch
     11    0.680  wt config
      1    0.592  sf say
      2    0.551  wt step
      4    0.398  wt hook

## queue pair 3: a wake that finds a worker free starts the queued task once
window 5.965 s of file 40.144 s; node reports 5.965 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        4           0    0.461    0.412      0.412  measured
git                 196           0    0.438    0.405      0.371  measured
npm                   0           0    0.000    0.000      0.000  zero
sqlite              546           0    0.032    0.032      0.032  measured
node startup         12           0    0.793    0.793      0.793  measured
fixed wait            0           0    0.000    0.000      0.000  zero
other                95           3    8.418    4.663      3.076  partial
polling              74           0    3.794    3.794      1.249  measured
covered by any span 5.934 s; in two or more categories (sum of unions - covered) 4.166 s
reconciliation: counted 5.934 + unattributed 0.030 = elapsed 5.965 s
started here: sf CLI 6, wt switch 2, pi 3, git from Node 12, npm 0, lsof 0
largest span names (n, union s)
      3    3.848  detached sf wake-run
     74    3.794  timer 50 ms at packages/sf/test/env.ts:123
     57    1.395  pgrep
      3    0.781  pi
      4    0.761  wt list
      6    0.633  module load
      2    0.537  sf order
      2    0.412  wt switch
     11    0.372  wt config
      2    0.270  wt step
    186    0.247  git (trace2)
      4    0.211  wt hook

## queue pair 4: a wake that finds a worker free starts the queued task once
window 4.570 s of file 32.278 s; node reports 4.570 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        4           0    0.377    0.338      0.338  measured
git                 196           0    0.358    0.289      0.260  measured
npm                   0           0    0.000    0.000      0.000  zero
sqlite              524           0    0.024    0.024      0.024  measured
node startup         12           0    0.706    0.706      0.706  measured
fixed wait            0           0    0.000    0.000      0.000  zero
other                86           3    6.155    3.589      2.273  partial
polling              60           0    3.058    3.058      0.951  measured
covered by any span 4.553 s; in two or more categories (sum of unions - covered) 3.452 s
reconciliation: counted 4.553 + unattributed 0.018 = elapsed 4.570 s
started here: sf CLI 6, wt switch 2, pi 3, git from Node 12, npm 0, lsof 0
largest span names (n, union s)
     60    3.058  timer 50 ms at packages/sf/test/env.ts:123
      3    2.859  detached sf wake-run
     48    0.870  pgrep
      3    0.697  pi
      6    0.538  module load
      4    0.504  wt list
      2    0.442  sf order
      2    0.338  wt switch
     11    0.220  wt config
      2    0.189  wt step
    186    0.177  git (trace2)
      6    0.168  node boot

## conflict pair 1: a rebase past its time limit leaves the attempt not started, and no rebase open
window 5.599 s of file 33.915 s; node reports 5.599 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        3           0    0.208    0.188      0.188  measured
git                 282           1    0.837    0.629      0.612  partial
npm                   0           0    0.000    0.000      0.000  zero
sqlite              110           0    0.003    0.003      0.003  measured
node startup          4           0    0.209    0.209      0.209  measured
fixed wait            2           0    3.002    3.002      2.984  measured
other                30           0    7.769    4.751      0.930  measured
polling              13           0    0.664    0.664      0.664  measured
covered by any span 5.590 s; in two or more categories (sum of unions - covered) 3.856 s
reconciliation: counted 5.590 + unattributed 0.009 = elapsed 5.599 s
started here: sf CLI 2, wt switch 2, pi 0, git from Node 21, npm 0, lsof 0
largest span names (n, union s)
      2    4.744  sf start
      2    2.092  wt step
      1    2.001  timer 2000 ms at packages/wt/src/index.ts:64
      1    1.001  timer 1000 ms at packages/wt/src/index.ts:50
      4    0.780  wt list
     13    0.664  timer 50 ms at packages/sf/test/env.ts:123
    262    0.378  git (trace2)
      2    0.188  wt switch
      2    0.163  module load
     10    0.134  git rev-parse
      4    0.087  git config
      2    0.065  wt hook

## conflict pair 2: a rebase past its time limit leaves the attempt not started, and no rebase open
window 5.582 s of file 33.430 s; node reports 5.582 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        3           0    0.203    0.185      0.185  measured
git                 282           1    0.853    0.618      0.601  partial
npm                   0           0    0.000    0.000      0.000  zero
sqlite              110           0    0.003    0.003      0.003  measured
node startup          4           0    0.212    0.212      0.212  measured
fixed wait            2           0    3.002    3.002      2.987  measured
other                30           0    7.686    4.721      0.920  measured
polling              13           0    0.663    0.663      0.663  measured
covered by any span 5.571 s; in two or more categories (sum of unions - covered) 3.834 s
reconciliation: counted 5.571 + unattributed 0.011 = elapsed 5.582 s
started here: sf CLI 2, wt switch 2, pi 0, git from Node 21, npm 0, lsof 0
largest span names (n, union s)
      2    4.713  sf start
      2    2.098  wt step
      1    2.001  timer 2000 ms at packages/wt/src/index.ts:64
      1    1.002  timer 1000 ms at packages/wt/src/index.ts:50
      4    0.707  wt list
     13    0.663  timer 50 ms at packages/sf/test/env.ts:123
    262    0.341  git (trace2)
     10    0.187  git rev-parse
      2    0.185  wt switch
      2    0.163  module load
      2    0.065  wt hook
      4    0.052  git config

## conflict pair 3: a rebase past its time limit leaves the attempt not started, and no rebase open
window 5.401 s of file 31.870 s; node reports 5.401 s
category          spans  unresolved    sum s  union s  counted s  coverage
worktree setup        3           0    0.190    0.173      0.173  measured
git                 282           1    0.730    0.539      0.522  partial
npm                   0           0    0.000    0.000      0.000  zero
sqlite              110           0    0.003    0.003      0.003  measured
node startup          4           0    0.207    0.207      0.207  measured
fixed wait            2           0    3.003    3.003      2.988  measured
other                29           0    7.563    4.642      0.884  measured
polling              12           0    0.614    0.614      0.614  measured
covered by any span 5.389 s; in two or more categories (sum of unions - covered) 3.790 s
reconciliation: counted 5.389 + unattributed 0.012 = elapsed 5.401 s
started here: sf CLI 2, wt switch 2, pi 0, git from Node 21, npm 0, lsof 0
largest span names (n, union s)
      2    4.630  sf start
      2    2.103  wt step
      1    2.001  timer 2000 ms at packages/wt/src/index.ts:64
      1    1.002  timer 1000 ms at packages/wt/src/index.ts:50
      4    0.675  wt list
     12    0.614  timer 50 ms at packages/sf/test/env.ts:123
    262    0.287  git (trace2)
      2    0.173  wt switch
      2    0.160  module load
     10    0.132  git rev-parse
      2    0.063  wt hook
      4    0.047  git config
```
