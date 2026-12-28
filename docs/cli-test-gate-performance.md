# CLI test gate: audit and comparison

This records how the tests in `packages/cli/test` wait, inspect processes, and use Pi and terminals, and how to compare the gate before and after the work to make it faster. It was made by reading and searching the sources, not by running tests. Paths without a directory are in `packages/cli/test`, and `name` stands for `name.test.ts`. Line numbers are those of the commit that adds this file.

## 1. Waits

Every wait that polls goes through `until` in `env.ts`, which calls its predicate every 50 ms. No predicate starts a `churn` command. What a predicate reads is one of:

| Code | Source | A poll of it |
|---|---|---|
| R | The records: the SQLite database of a state directory | opens and reads a file |
| L | A lock file, such as an order's `wake.lock` | tries the lock |
| F | A file that a product or a test writes: a log, ledger, marker or ref | reads a file |
| M | Memory of the test process: model prompts, captured output, console calls | reads nothing outside |
| T | A terminal's state, status or screen, over the driver's open `hc connect` | asks hc, and starts no command |
| P | A process by its id, with signal 0 | one system call |
| S | The process table | starts `pgrep` or `lsof` |

### Shared helpers

| Helper | Defined in | Reads |
|---|---|---|
| `finished` | `env.ts` | T |
| `agentRunning` | `env.ts` | R, P |
| `stopStragglers` | `env.ts` | S, then P |
| `exited` | `wait-state.ts` | P |
| `drained` | `wait-state.ts` | S, then P through `exited`, then S once more |
| `pending`, `orderState`, `landed` | `wait-state.ts` | R |
| `waking` | `wait-state.ts` | L |
| `merging`, `requestEnded` | `wait-state.ts` | R, P |
| `idle` | `wait-state.ts` | R, P, L |

### By file

| File | Lines of the `until` calls, by what they read |
|---|---|
| `env` | S 108; P 124; T 195 |
| `wait-state` | P 79; S 91 |
| `merge-env` | F 42; R+P 77, 175; R+L+P 123, 165 |
| `curate-env` | R+P 79; R+L 156; R 164 |
| `curate-requests` | F 74 |
| `feature-landing-env` | R 231, 233, 237 |
| `allowance-admission` | R+L 344, 355 |
| `allowance-rejection` | R 316; L 321; R+L 348 |
| `allowance-rejection-reconcile` | F+L 123; M+L 144; P 192 |
| `allowance-rejection-wrapper` | R+L 143 |
| `autopilot-lifecycle` | R 223, 295, 300, 305 |
| `cancel` | R+L 299, 413; F+L 315; R 324; T 325; M+L 366, 387 |
| `check` | R 336, 460, 500 |
| `delegated-hand-in` | R 243 |
| `driver-skill` | R+L 636, 693 |
| `env-cleanup` | R+P 69 (in a child process) |
| `feature-branch` | R 212, 231, 243, 255, 278, 281, 283, 319, 357, 362, 390, 404, 411, 427, 453, 472, 477; F+R+P 440 |
| `feature-landing` | R 22, 77; F 85; R+M 120 |
| `feature-landing-2` | R 19 |
| `feature-landing-3` | R 26, 38, 99, 111, 122; P 41 |
| `feature-whole-review` | R 114 |
| `foreman-stand-in` | R+L 29 |
| `lead-hand-in` | M 79, 138, 157, 182 |
| `lead-rerun` | R+L 92; R+P 102, 202; M 154 |
| `lead-store` | R+L 57; R+P 98 |
| `memory` | R+P 58; R+L 83 |
| `merge` | T 107; R+L+P 153 |
| `merge-2` | R+L+P 22, 97, 122, 137, 148, 183, 308, 326; R+P 44, 134; R 182 |
| `merge-3` | F 41, 117, 193, 317, 484; L 69, 86; R+L+P 72, 91, 290, 320, 325, 371, 383, 512, 529; R+P 126, 139, 163, 180, 217, 243, 265, 490, 526; R+L 283 |
| `merge-candidate-checks` | R 90 |
| `move` | R+L 423 |
| `onboard-landing` | R+L 93; R 104 |
| `owner-action` | R 52 |
| `owner-console-intake` | R+P 130; M 399; R+L+P 575 |
| `owner-console-launch` | T 672, 709 |
| `owner-console-recovery` | M 251 |
| `owner-stop` | R+P 217, 268; R 269; F 288 |
| `profile-actions` | R 200 |
| `profile-visibility` | F 149, 150 |
| `project-home-adaptation` | R+L 96, 145, 164, 182; R 189 |
| `project-home-approval` | R+L 138; R 151; M 602 |
| `project-home-landing` | R+L 244; R 259 |
| `project-home-migrate` | none of its own; `drained` at 210, S+P |
| `project-home-permissions` | R+L 67 |
| `proofs` | F 319; R+P 365, 451, 491; R 404, 456, 475, 477 |
| `queue` | R+L 63, 67; R 165, 233; F 244 |
| `release` | M+L 68, 679, 694, 698, 752; R+L 90, 561, 661, 709, 731, 757; F+L 621; R 623, 655, 726; F 645 |
| `retire-task` | R+L 290; R 373 |
| `review` | R 174, 437; R+M 274; R+L 322 |
| `sf` | R+P 124, 244, 297; R 318, 329, 331; T 367, 381 |
| `signals` | R+L 58; F 73, 119, 145, 191 |
| `state` | R+L 140, 175, 187, 257, 328, 372, 411, 465; R 205, 445; R+P 324 |
| `test-line` | P 124, 145; F 238, 293, 318, 479; R 492, 603, 611 |
| `wake` | R+L 75, 247; S 258; M 309, 368; F 335; R 385 |
| `waits` | R+L 138, 144; R+P 155; M 224 |

### The four places the plan had not read

| Place | Waits for | Reads |
|---|---|---|
| `profile-actions:200` | the order to be blocked with a reason | R |
| `profile-visibility:149` and `:150` | the wake and merge logs of the admitted orders | F |
| `project-home-approval:602` (line 604 in the plan) | the prompt in the child's captured output | M |
| `owner-console-recovery:251` | the new monitor's call, after a mocked timer tick | M |

None polls a command, so none changed.

### Command polls

The two waits in `sf` that started `pgrep` every 50 ms until a run's processes were gone now use `drained`, which waits on the ids it found. No record says that a process has ended, so the table is still read.

`wake:258` still counts `wake-run` processes every 50 ms. It waits for a second wake that only waits for the order's lock, and that leaves no record.

Two waits are a fixed time and not a poll, because nothing tells that the awaited state is reached: `curate-requests`, "a second run of a request waits for the first and does not run pi again", and `signals`, where the wrapper is given time to get its signals.

## 2. Process exceptions

In each of these the process is what the test is about: whether it runs, which one it is, or that none was started. The records hold no answer, or are what the test checks against it.

| File | Test or helper | Command | Why |
|---|---|---|---|
| `env` | `processes` | `pgrep` | gives the wrapper and agent of a run to the tests below |
| `env` | teardown, `stopStragglers` | `lsof` | a detached run that the test did not record must not outlive the root |
| `wait-state` | `drained` | `pgrep` | a command that must start nothing leaves a free lock either way |
| `allowance-rejection-reconcile` | `lostWrapper` | `pgrep` | kills the wrapper |
| `cancel` | "cancelling a running order ends its terminal…" | `pgrep` | the wrapper and agent must end |
| `curate-env`, `curate-requests` | "a killed run is shown as failed", "a killed run can be answered before the list shows it" | `pgrep` | the run has one process, which is then killed |
| `env-cleanup` | "a terminal started only through the CLI ends with its server" | `pgrep`, `ps` | the teardown under test must end these processes |
| `feature-branch` | "a merge killed after the feature branch moves…" | `ps` in a git hook | kills the merge at one exact step; `pkill` would skip its own ancestor |
| `feature-branch`, `merge` | the same kind of test | `drained` | the killed merge's push must be gone |
| `merge` | the killed merge | `ps` in a git hook | as above |
| `merge-3` | `mergePids`, used by `killTwice` and the killed-merge tests | `pgrep` | which merge process runs, or that none was started again |
| `owner-action` | `assertNotWoken` | `pgrep` | a refused command must start no wake or merge |
| `owner-stop` | the three "a stop … ends" tests | `pgrep` | the agent's group and wrapper must be gone before the task is free |
| `proofs` | "a check past its limit is stopped…", "a commit that hangs…", "a signalled wrapper…" | `pgrep` | what a check or a signing started must be stopped |
| `proofs` | the reconcile, lost and closure tests | `pgrep` | kills or stops the wrapper or the agent alone |
| `queue` | "an attempt settled as lost…", "the lead is asked again…" | `pgrep` | kills the wrapper and agent apart |
| `sf` | the ending, stopping and SIGTERM tests | `pgrep` | the agent and its children must be gone |
| `signals` | `signalled` | `pgrep` | the signalled wrapper must still be the same process |
| `wake` | `wakes` and `killWakes`: "two wakes at once…", "churn wake starts a background wake…", and the killed-wake tests | `pgrep` | how many wakes run, and which to kill |
| `waits` | "churn reconcile does not wake an order that a wake is at work on" | `pgrep` | reconcile must start no second wake |
| `curate-env`, `curate-replay`, `lead-hand-in`, `lead-rerun`, `lead-store`, `project-home-migrate`, `queue`, `release`, `waits`, `allowance-rejection`, `allowance-rejection-reconcile` | uses of `drained` | `pgrep` | as for `drained` |

## 3. Real Pi

Every other case that wakes a foreman uses the stand-in of `foreman-stand-in.ts`. These run the real `pi` against the fake model. All but the one of `foreman-stand-in` are skipped where `pi` is not on the `PATH`.

| File | Cases |
|---|---|
| `canary` | "nothing planted where pi looks reaches the foreman's model"; "nothing planted or hidden reaches the curator's model" |
| `profile-pi` | "the real pi sends the gateway's token to the gateway" |
| `owner-console-launch` | "the real pi shows the floor and /churn"; "…opens a personal console on Astra and switches to Sol"; "…reads, and applies only the chosen patch"; "…sends nothing to an unapproved model or another address, also on resume" |
| `lead-run` | "the lead's waits are stored, from one request"; "a cycle is refused and changes nothing"; "a model error rejects" |
| `lead-hand-in` | "handed-in orders start only after the lead has answered…"; "orders handed in during a run of the lead share one further run"; "a run of the lead that fails holds nothing back"; "the orders of a killed run of the lead start at the next reconcile" |
| `lead-rerun` | "a merge asks the lead once…"; "a block asks the lead once…"; "a merge that fails asks the lead once…"; "a lead that fails drops its own waits and keeps the slice waits" |
| `queue` | "the lead is asked again when … blocks an order that did not start", run for the wrapper and for reconcile |
| `foreman-stand-in` | "a wake outside a test ignores the stand-in variable" |

The case of `foreman-stand-in` drops `NODE_TEST_CONTEXT`, so its wake starts the real `pi`. Without `pi` it still runs and asserts that the stand-in was not used; only the assertion that the model was asked needs `pi`. `driver` has one case that needs the real `claude`, not `pi`.

## 4. Terminals

"Direct" means the test process asks hc itself. "CLI" means only a `churn` command that the test runs, or a wake that it starts, opens terminals.

| Use | Files |
|---|---|
| Direct, real hc | `allowance-admission`, `allowance-rejection`, `allowance-rejection-reconcile`, `allowance-rejection-wrapper`, `cancel`, `check`, `conflict`, `implementer-session`, `memory`, `merge`, `merge-2`, `merge-3` (all three through `merge-env`), `merge-candidate-checks`, `owner-action`, `owner-console-launch`, `owner-stop`, `profile-admission`, `project-home-migrate`, `project-home-permissions`, `project-home-pins`, `proofs`, `queue`, `release`, `retire-task`, `review`, `sf`, `state`, `wake` |
| CLI, real hc | `autopilot-lifecycle`, `delegated-hand-in`, `env-cleanup`, `feature-branch`, `feature-landing`, `feature-landing-2`, `feature-landing-3`, `feature-single-order`, `feature-whole-review`, `lead-hand-in`, `lead-rerun`, `lead-store`, `onboard-landing`, `project-home-adaptation`, `project-home-approval`, `project-home-landing`, `signals`, `waits` |
| A stand-in for hc | `dashboard-cli`, `dashboard-terminals-view`, `delegated-spend`, `driver`, `driver-floor`, `owner-console-evidence`, `onboard`, `onboard-preflight`, `onboard-starter`, `profile-worker`, and single cases of `env-cleanup` and `sf` |
| None | every other test file |

This comes from text searches for the driver, the stand-ins and the models that start a worker. It was not observed in a run.

## 5. Comparison procedure

Compare two gate logs of the merge's `test` check on the normal machine: one of a commit before this work, and one of the commit that lands it. The machine, its load and whether `pi` is installed must be alike.

1. **Wall time.** Take the `duration_ms` that the `@churn/cli` package's own run prints, after its `> @churn/cli@… test` header. It is the wall time of the package. Report it apart from the summed test durations, which exceed it because files run at once.
2. **Time by file.** A log holds names and durations of tests, but no durations of files. At each log's commit, map every test name to its file from the sources at that commit (`git show`), and sum by file. Names that are built in loops must be expanded. Leave out the repeats after `✖ failing tests:`. List the names that match no file, and those that match more than one; do not assign them by guess.
3. **Sums to give.** All curate files together (`curate`, `curate-hand-in`, `curate-requests`, `curate-replay`, and `curate` alone at the earlier commit), `merge-2`, `merge-3`, and the feature-landing files together. Then rank the longest of the remaining files.
4. **Counts.** For both logs, show tests, pass, fail, skipped and total. No test of the earlier log may be missing or newly skipped, and the total may not fall. Name the added tests, and give their time, so that the comparison shows what they cost.

`spikes/sf-tests/merge-timings.mjs` still expects the old `@sf` package names and project directory, so it cannot be used as it is.

## 6. Result

The tester-fixer or the landing operator collects the gate result and attaches it to the landing report, not to a later commit. The target is at least one third less wall time. A shortfall is explained in that report. This file records no timing.
