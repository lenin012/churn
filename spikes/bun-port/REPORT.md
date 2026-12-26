# Spike: porting from Node to Bun

Evidence only. Nothing is ported.

## Two differences from the brief

- **Bun is 1.5.0, not 1.4.4.** `/Users/bpallam2/.bun/bin/bun --revision` prints `1.5.0+9749a871a`. Nothing was installed, so every Bun figure here is for 1.5.0.
- **The owner's database was not copied or read.** See [The owner's database](#the-owners-database). The "real size" figures come from synthetic databases.

## Versions and machine

`node v24.20.0`, `bun 1.5.0` (printed by `measure.sh`). Apple M4 Pro, 12 CPUs (`sysctl -n machdep.cpu.brand_string hw.ncpu`).

## Rerun

```sh
npm ci
sh spikes/bun-port/measure.sh start   # or no argument for every section
```

`WARMUP` and `RUNS` override the 3 warm-up and 20 timed runs. Every run is appended to `results/start.tsv`, so a rerun adds rows.

| File | Does |
|---|---|
| `measure.sh` | the safe environment and the sections |
| `time.mjs` | the timing loop, run by Node 24, alternating the runtimes |
| `lock.mjs` | lock handling in `packages/sf/src/db.ts` on each runtime |
| `synth.mjs` | a synthetic factory database of a given size |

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

## Not verified

- Bun 1.4.4.
- The owner's database: its size, its row mix and any data in it that the synthetic rows do not resemble.
- Anything beyond these commands: writing commands, detached wakes, `hc`, `wt`, the curator, the foreman, tests, install and typecheck.
- A first run with an empty Bun cache, and timings on an idle machine.
- Why the start times differ. Nothing was profiled.
