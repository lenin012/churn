# Driver stand-in contracts

The case lists in `packages/wt/test/support/driver-contract.ts` and `packages/hc/test/support/driver-contract.ts` run against fresh stand-ins and the real drivers. The names below are the registered case names; a member can also be exercised in another case.

| WtDriver member | Contract case |
| --- | --- |
| ensure, find | Create, adopt, and find a worktree |
| commit | Commit edits and commit a clean tree; Leave, inspect, and resolve a conflict |
| rebase | Rebase an up-to-date branch, a behind branch, and a conflicting branch |
| leaveConflict, unresolved | Leave, inspect, and resolve a conflict |
| fastForward | Fast-forward or refuse the target |
| remove | Remove merged, unmerged, dirty, and absent worktrees |
| resolve, isAncestor, changedPaths, diff | Resolve refs, ancestry, and committed changes |

| HcDriver member | Contract case |
| --- | --- |
| run, get, read | Run, get, and read a terminal |
| list | List by labels, including finished terminals |
| label | Merge labels |
| sendWhileWorking | Send only while working |
| keys, interrupt | Send keys and interrupt |
| kill, rm | Kill twice and remove |
| events, close | Follow events, abort, and close |

## CLI fixture seams

All paths below are under `packages/cli/test/rules/`.

| File | Migrated or retained seam |
| --- | --- |
| project.ts | `hcWith` uses a fresh HC stand-in, retaining list and kill overrides. |
| allowance-11-20-fixtures.ts | A station uses a seeded worktree stand-in, local directory creation and dirty and rebase observations; scripted HC RPC replies retain `world.listed`. |
| allowance-11-20.test.ts | Launch reservations wrap the HC stand-in's run boundary. |
| retries-13-23-fixtures.ts | HC launches use a fresh stand-in with a cwd observation. Worktree overrides retain inherited synthetic refs, conflict metadata, moves and comparisons. |
| landing-16-30-fixtures.ts | The launch helper uses an HC stand-in; the local worktree adapter shares `Repository` state, Git answers and push callbacks. |
| landing-01-15.test.ts | `Repository`, `landing`, `moving` and the local worktree adapter share commit IDs, check copies and ref changes at landing boundaries. |
| landing-31-43-fixtures.ts | The captured production removal method and scripted `wtAnswer` preserve the decoder seam; `made` and `homed` share home and landing state. |
| landing-31-43.test.ts | `removing` observes the inherited repository after a possible post-push commit; the real removal decoder rejects `unexpected wt branch_outcome forced`. |

`retries-01-12-fixtures.ts` supplies the inherited retry state and `no-process.ts` intercepts processes and exposes observations.

## Coverage outside the shared cases

`packages/wt/test/integration/wt.test.ts` covers creation hooks (including failed pre-start), signing failures, commit and rebase time limits, rebase recovery and retries, and Git's rename and submodule diff rendering. In particular see `creation hooks come from the base`, `a signing failure in commit or rebase is a WtError that says so`, `a commit past its time limit is stopped with everything it started`, `a rebase that the driver aborts is logged with its changes first, and tried once more`, `a moved file is one rename in the diff and two changed paths`, and `a submodule has its own header in the diff, whatever diff.submodule says`.

`packages/hc/test/integration/hc.test.ts` covers `env reaches the program`, `a terminal outlives the Node process that started it`, `kill waits for a program that ignores hangup and terminate, and may be repeated`, and `killing the event child loses no final state`. `packages/hc/test/integration/fake.test.ts` covers no-parent and no-notify requests, the complete driver environment, lost call connection recovery and event gaps followed by a new snapshot.

## Landing verification

The owner's merge must run the whole unit and rules layers and record proofs for both changed integration contract files on the exact landing commit. Compare the `packages/cli` rules elapsed time in that landing's rules log with the supplied 16.3 s baseline and record whether the difference is noticeable. AGENTS.md and the package manifests are protected, so only the owner's merge can land them.
