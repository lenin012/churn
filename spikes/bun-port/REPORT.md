# Spike: porting from Node to Bun

Evidence only. Nothing is ported.

## Status

The owner stopped this spike on 2026-12-26 after two of its six steps.

- Measured: the start of one `sf` command, and the tests of the six small packages.
- Partly measured: the tests of `packages/sf`.
- Not measured: the install, the typecheck, the places that name Node, the pi packages under Bun, and a partial port.

## Recommendation

Stay on Node. Port nothing now.

- **The gain is about 65 ms for each `sf` command.** One command starts in about 113 ms on Node and 49 ms on Bun, and the gap is the same in every case measured. A second run of 5 on `main` gave 116 ms and 51 ms.
- **That gain does not shorten a check.** The tests of `packages/sf` alone take about 102 s on Node.
- **Tests that pass on both are no faster.** `definition` takes 1000 ms on Node and 1043 ms under `bun test`; `wt` takes 26.3 s and 26.0 s. Only `contracts` and `journal` gain, and each takes under 100 ms on Node.
- **The cost seen so far is 32 failing tests and one source fault.** Under `bun test`, 5 tests fail in `agents` (snapshots), 1 in `hc`, and 26 in `packages/sf`, with 9 more errors there. With no `hc` program, a call of the hc driver never settles on Bun.
- **A port of only the `sf` runtime gains the same 65 ms** and adds a second runtime to keep working. Only commands that read were run under Bun, so the writing commands are unknown.

The install is the one step where a larger gain is still possible, and it is not measured. If the question comes back, measure `npm ci` against `bun install` first, with 5 runs and not 20.

Two findings hold on Node, whatever the runtime:

- `connect()` in `packages/hc/src/index.ts` ignores the child's `error`. With no `hc` program, `hc.events().next()` was still pending after 10 s on Node as well.
- The tests of `packages/sf` take about 102 s, which is most of a check. One of 7 timed runs failed "an order whose attempts run out is blocked" at a load average of 10.9.

## Two differences from the brief

- **Bun is 1.5.0, not 1.4.4.** `/Users/bpallam2/.bun/bin/bun --revision` prints `1.5.0+9749a871a`. Nothing was installed, so every Bun figure here is for 1.5.0.
- **The owner's database was not copied or read.** See [The owner's database](#the-owners-database). The "real size" figures come from synthetic databases.

## Versions and machine

`node v24.20.0`, `bun 1.5.0` (printed by `measure.sh`). Apple M4 Pro, 12 CPUs (`sysctl -n machdep.cpu.brand_string hw.ncpu`).

## Rerun

```sh
npm ci
sh spikes/bun-port/measure.sh start   # or no argument for every section
sh spikes/bun-port/measure.sh tests-small   # about half an hour; PACKAGES="hc wt" narrows it
```

`WARMUP` and `RUNS` override the 3 warm-up and 20 timed runs. Every run is appended to `results/start.tsv` or `results/tests-small.tsv`, so a rerun adds rows.

| File | Does |
|---|---|
| `measure.sh` | the safe environment and the sections |
| `time.mjs` | the timing loop, run by Node 24, alternating the runtimes |
| `lock.mjs` | lock handling in `packages/sf/src/db.ts` on each runtime |
| `synth.mjs` | a synthetic factory database of a given size |
| `tests.mjs` | runs each package's tests three ways, times them, stops what each run leaves |
| `children.mjs` | child process behaviour on each runtime |
| `readonly.mjs` | a read-only open of a WAL database on each runtime |

## Safe environment

- `T=$(mktemp -d /tmp/bp.XXXXXX)`, removed when the script exits.
- Every child starts from `env -i` with only `USER`, `LANG`, `HOME=$T/h`, `SF_STATE_DIR`, `SF_CONFIG_DIR` (both under `$T`), a random `HC_SESSION` and `PATH`, plus `WARMUP` and `RUNS` if set. Its directory is `$T`.
- `PATH` is `$T/bin`, the Node 24 directory, `~/.bun/bin`, git's directory, `/usr/bin`, `/bin`.
- `$T/bin` holds stand-ins for `hc`, `pi`, `claude`, `ai-memory`, which log the call and exit 1.
- `sf` is always the worktree's `packages/sf/src/main.ts`.

## Start of one `sf` command

Each state has a `config.yaml` with one entry under `factories`. 20 timed runs each, after 3 warm-ups.

| Case | Exit | Node median (min) ms | Bun median (min) ms | Node − Bun median |
|---|---|---|---|---|
| no arguments (usage) | 1 | 111.2 (109.7) | 46.2 (45.6) | 65.0 |
| `roster --json`, new database | 0 | 113.4 (112.0) | 49.0 (48.3) | 64.4 |
| `factories --json` | 0 | 116.5 (115.5) | 51.6 (50.3) | 64.9 |
| `curate list --json`, new database | 0 | 113.9 (112.4) | 49.1 (48.2) | 64.8 |
| `roster --json`, 1 MiB synthetic | 0 | 115.6 (113.5) | 51.1 (50.0) | 64.5 |
| `curate list --json`, 1 MiB synthetic | 0 | 114.1 (111.5) | 49.6 (49.2) | 64.5 |
| `roster --json`, 10 MiB synthetic | 0 | 149.0 (147.5) | 92.3 (91.5) | 56.7 |
| `curate list --json`, 10 MiB synthetic | 0 | 126.4 (125.4) | 64.1 (63.1) | 62.3 |

- In every set, exit code, stdout and stderr were byte-identical on every run of both runtimes, warm-ups included (`output same on every run`). The largest stdout was 1,188,764 B.
- No case failed under Bun, so no fix was needed.
- The 1-minute load average was between 3.4 and 3.9 across the sets. The machine was not idle.
- Bun wrote files under `$HOME/Library/Caches/bun` (seen with `find $T/h` after a first run). The timed runs follow warm-ups, so they had whatever Bun caches there.

## Lock handling

`db.ts` tests `errcode !== 5` in `useWal` and `locked`. Output of `lock.mjs`, with another process holding the lock:

| Case | Node | Bun |
|---|---|---|
| `BEGIN IMMEDIATE`, timeout 0 | throws, `errcode=5` (number), `ERR_SQLITE_ERROR`, 1 ms | same, 1 ms |
| `PRAGMA journal_mode=WAL`, timeout 5000, held 1000 ms | throws, `errcode=5`, 0 ms | same, 1 ms |
| `locked()` while held, then after release | `true`, `false` | `true`, `false` |
| `openDb()` of a new file, held 1000 ms | succeeds after 1038 ms | succeeds after 1026 ms |
| `openDb()` of a new file, held 7000 ms | throws `errcode=5` after 5014 ms | throws `errcode=5` after 5017 ms |

Bun's `node:sqlite` sets `errcode` to 5 on a busy database, and `useWal` and `locked` behaved the same on both. The second row shows that neither runtime waits out the busy timeout for that statement, so `useWal`'s own retry loop is needed on both.

## The owner's database

No copy was taken and no `stat` output exists.

- This session's permission rules deny reading `~/.local/state/software-factories/sf.sqlite*`. The `sqlite3 ... .backup` in the brief reads that file, so it was not run.
- One `stat` for the size alone was also denied. It was not retried another way, so the real database's size is unknown.
- No script here names the owner's database.

The stand-in is two synthetic databases, built by `synth.mjs` with the current schema, holding only merged or cancelled orders and handed-in requests, so there is nothing to wake or run:

| Size | orders | tasks | attempts | proofs | events | decisions | requests | request_entries |
|---|---|---|---|---|---|---|---|---|
| 1,077,248 B | 23 | 69 | 69 | 138 | 69 | 69 | 23 | 23 |
| 10,514,432 B | 247 | 741 | 741 | 1482 | 741 | 741 | 247 | 247 |

After all sets, `measure.sh` printed:

```
stand-ins: no call
processes naming /tmp/bp.YU3fot or this worktree's sf: none
order or request directories: none
```

## Tests of the six small packages

`sh spikes/bun-port/measure.sh tests-small`. Same safe environment, except that `$T/bin` links the real `hc` and `wt`. Each way is run from the package's directory:

- **Node:** `node --import tsx --test "test/**/*.test.ts"`
- **`bun test`** (Bun 1.5.0)
- **`bun <file>`** (Bun 1.5.0), once per test file, times added

20 timed runs each, after 3 warm-ups, alternating the three ways. Times are median (min) in ms. Counts were the same on every run, warm-ups included.

| Package | Test files | Node passed / failed, time | `bun test` passed / failed, time | `bun <file>` passed / failed, time | 1-min load |
|---|---|---|---|---|---|
| `agents` | 4 | 26 / 0, 1280 (1263) | 21 / 5, 1288 (1247) | 0 / 0, 252 (249) | 2.4–3.7 |
| `contracts` | 1 | 1 / 0, 79 (76) | 1 / 0, 14 (13) | 0 / 0, 13 (12) | 3.3–3.4 |
| `definition` | 4 | 117 / 0, 1000 (976) | 117 / 0, 1043 (1011) | 0 / 0, 192 (189) | 3.6–6.1 |
| `hc` | 2 | 22 / 0, 6505 (6461) | 21 / 1, 12904 (12794) | 0 / 0, 31 (30) | 2.4–7.9 |
| `journal` | 2 | 6 / 0, 82 (81) | 6 / 0, 17 (17) | 0 / 0, 25 (24) | 2.4 |
| `wt` | 1 | 26 / 0, 26289 (25545) | 26 / 0, 26027 (25440) | 0 / 0, 16 (14) | 2.0–4.8 |

- No run hit its time limit (three times Node's first run, at least 60 s).
- The `bun <file>` times are the time to fail, not to test.
- The `hc` times under `bun test` include one test that waits for Bun's 5000 ms test limit.
- After every `hc` run, on Node and on `bun test`, the script stopped 2 leftover processes. No other set left any.
- `wt` was timed in a later invocation (`PACKAGES=wt`) than the other five, because an earlier attempt ended while it was running. Its partial warm-up rows were removed from the `.tsv`.
- The first output of each distinct result is in `results/tests-small/<package>-<way>.txt`.

### Causes of failure

| Cause | Tests | Files a fix touches | Places |
|---|---|---|---|
| `bun <file>` cannot run `node:test` | all 198, in every package | none if `bun test` is used instead; then 6 `package.json` `test` scripts | 6 |
| Snapshots: `t.assert.snapshot` missing under `bun test` | 5, in `agents` | 2 test files, plus possibly their 2 `.snapshot` files (5 entries) | 2 calls |
| A failed spawn does not end the child's stdout | 1, in `hc` | 1 source file, `packages/hc/src/index.ts` | 2 readers of `connect()`'s lines |
| `node:sqlite` | 0 (no file in the six packages names it) | | |
| A child that names `node` or passes Node flags | 0 | | |

**`bun <file>`.** A missing `node:test` feature. Every file stops at its first `test` or `after`:

```
error: Cannot use test outside of the test runner. Run "bun test" to run tests.
```

**Snapshots.** `agents/test/claude-code.test.ts:31` (4 tests) and `agents/test/direction.test.ts:19` (1 test):

```
NotImplementedError: snapshot() is not yet implemented in Bun. Track the status & thumbs up the issue: https://github.com/oven-sh/bun/issues/5090. Use `bun:test` in the interim.
```

**Failed spawn.** `hc/test/fake.test.ts`, "a missing hc program rejects calls":

```
(fail) a missing hc program rejects calls [5001.06ms]
  ^ this test timed out after 5000ms, before its done callback was called.
```

It is not only slow: with `--timeout 30000` it still failed, after 30001 ms. `children.mjs` shows why:

| | Node | Bun |
|---|---|---|
| events after `spawn("/nonexistent/hc")` and one write | child error `ENOENT`, stdout end, readline close, child close | child error `ENOENT`, child close |
| driver `hc.list`, missing program | rejected, kind `disconnected` | still pending after 10000 ms |
| driver `hc.events().next()`, missing program | still pending after 10000 ms | still pending after 10000 ms |

`connect()` in `packages/hc/src/index.ts` ignores the child's `error` and relies on stdout ending. The call path waits for `lines.on("close")` (line 109) and the event path for `for await` over the same lines (line 146). This is a fault in the product under Bun, not only in the test: with no `hc` program, a call would hang instead of failing.

### Likely places that did not fail

- `matchesGlob` in `claude-code.test.ts`: the test that uses it passed under `bun test`.
- `--import tsx` passed to `process.execPath` (`agents/test/launch.test.ts:32`, `hc/test/hc.test.ts:94`): those tests passed under `bun test`, where `process.execPath` is Bun.
- A change to `process.env` reached a child given no `env` on both runtimes (`execFileSync`, `spawnSync`, `spawn`, `execFile`).

### Isolation

A run of the whole section with `WARMUP=0 RUNS=1` exited 0, printed all 18 sets with the same passed and failed counts as above, and ended:

```
stand-ins: no call
processes naming /tmp/bp.6Wot4L or this worktree's sf: none
order or request directories: none
```

That run's rows were not kept in `results/`. The script also fails if the tests change a file outside `spikes/bun-port/`; it did not. No model call was made.

### Project check

`sf check` passed: install, typecheck and test. On Node, the six packages passed all their tests, and `@sf/sf` had 242 passed, 0 failed and 0 skipped.

## Tests of `packages/sf`, not finished

`sh spikes/bun-port/measure.sh tests-sf`, stopped after 3 warm-ups and 7 timed runs of each way. The sections `tests-sf` and `tests-sf-causes` of `measure.sh` are unfinished and unreviewed. The 1-minute load average was between 9.4 and 18.9, so these times are high.

| Way | Passed / failed / errors | Median (min) ms |
|---|---|---|
| Node | 242 / 0 / 0 on six runs, 241 / 1 / 0 on one | 102574 (99795) |
| `bun test` | 108 / 26 / 9 on every run | 18026 (17833) |
| `bun <file>` | 0 / 0 / 0 | 399 (394) |

The `bun test` time cannot be compared with Node's: a test that fails ends early, and 134 of 242 tests ran to a result. The causes were not examined. The first output, `results/tests-sf/sf-bun-test.txt`, shows two kinds of error:

- `the hc driver is closed`, on 15 lines.
- `unable to open database file`, on 2 lines. `readonly.mjs` shows one cause: after the writer of a WAL database has closed, a read-only open reads the row on Node and fails with `errcode=14` on Bun. A rerun on `main` printed the same.

## Not verified

- Bun 1.4.4.
- The owner's database: its size, its row mix and any data in it that the synthetic rows do not resemble.
- Anything beyond these commands: writing commands, detached wakes, the curator, the foreman, the causes of the failures in the tests of `sf`, install and typecheck.
- A first run with an empty Bun cache, and timings on an idle machine.
- Why the start times differ. Nothing was profiled.
- Any fix. No test or source file was changed, so the file and place counts are read from the code, not tried. Other failures may sit behind the ones seen.
- The event path with a missing `hc` program: it does not settle on either runtime, so whether Bun's `for await` there ever ends, and restarts `hc`, was not shown.
- Why Bun does not end stdout after a failed spawn, and whether 1.4.4 does.
- What the 2 processes left by each `hc` run are.
