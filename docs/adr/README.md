# Architecture decision records

An ADR records one decision that is costly to reverse, the constraint that forced it, and what it costs.

## Convention

- File name: `NNNN-short-title.md`. Numbers are four digits, increase by one, and are never reused.
- Copy `0000-adr-template.md`. Keep one decision per file and about one screen of text.
- Status is one of `proposed`, `accepted`, `superseded by NNNN`, `rejected`.
- Write an ADR when a change adds a dependency, moves a boundary between packages, changes a file format or stored shape, changes who may approve or merge, or drops something an ADR promises.
- Do not write one for a choice that one commit can undo.
- An accepted ADR's decision is not edited. To change it, write a new ADR, set the old one to `superseded by NNNN`, and link both ways. Fixing a typo or a broken link is allowed.
- Add a row to the index in the same commit.
- An idea that is not ready for a decision is an ADR with status `proposed`.

## Vocabulary

Code, docs, UI, and commit messages use these words, and only these, for these things.

| Word | Meaning |
|---|---|
| factory | One repository's declared team and workflow: the `.factory/` directory. Identified by `x-sf.id`. |
| definition | The parsed, validated content of `.factory/`. Its hash identifies one version. |
| role | What a worker is declared to be: the content of `workers/<name>/worker.md`. The spec calls the file a worker. |
| worker | A live agent session in an hc terminal, started from a role. |
| foreman | The role with `workerRole: foreman`. It talks in the room. It does not run in a terminal. |
| work item | One unit of requested work, with an id such as `sf-12`. |
| stage | One step of the blueprint. |
| attempt | One pass of a work item through a stage, counted from 1. |
| run | One attempt carried out by a worker. Id: `<item>/<stage>/<attempt>`. |
| check | A declared command judged only by its exit code. |
| gate | A point where the work item waits for the owner's answer. |
| outcome | The single word a run reports, used to choose the next stage. |
| room | The chat conversation of a factory. |
| thread | The chat conversation of one work item. |
| journal | The append-only `events.jsonl` of a work item. |
| daemon | The long-running local process that owns all of the above. |

## Index

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-one-local-daemon.md) | One local daemon owns all factories and is the only writer | accepted |
| [0002](0002-build-on-hc-wt-pi-durable.md) | Build on hc, wt, and pi-durable, not on OpenRig or Warp | accepted |
| [0003](0003-typescript-node-npm-workspaces.md) | TypeScript on Node 24 with npm workspaces | accepted |
| [0004](0004-open-factory-spec.md) | `.factory/` follows the Open Factory Spec; local settings live in `x-sf` | accepted |
| [0005](0005-desired-state-plan-apply.md) | Desired state is in the repository; plan and apply converge on stable ids | superseded by 0024 |
| [0006](0006-pi-durable-is-the-ledger.md) | pi-durable holds all orchestration state; there are no tables of our own | accepted |
| [0007](0007-checks-gates-transitions.md) | Checks and gates decide first; judgment only chooses among what is left | accepted |
| [0008](0008-hc-starts-every-process.md) | hc starts every worker and check, without `--keep` | superseded by 0018 |
| [0009](0009-wt-and-the-merge-rule.md) | wt owns worktrees, and only a checked commit merges | superseded by 0021 |
| [0010](0010-roles-render-to-launches.md) | A role renders to a full agent launch, so permissions are set once | superseded by 0019 |
| [0011](0011-accounts-and-secrets.md) | Accounts and secrets are references resolved at launch | superseded by 0020 |
| [0012](0012-journal-and-transcripts.md) | One journal per work item, plus pointers to agent transcripts | accepted |
| [0013](0013-chat-commands-and-foreman.md) | Chat works without a model; the foreman is optional and cannot answer gates | accepted |
| [0014](0014-local-web-app.md) | The interface is a web app on 127.0.0.1 with a token | accepted |
| [0015](0015-workerd-not-local.md) | workerd is not used on the local machine | accepted |
| [0016](0016-crash-recovery.md) | launchd restarts the daemon, and the daemon reconciles before it acts | accepted |
| [0017](0017-evals.md) | Benchmarks reuse the engine and are graded by checks first | accepted |
| [0018](0018-one-launch-per-message.md) | Every message that starts a turn starts a terminal; hc types only into a working agent | accepted |
| [0019](0019-roles-render-to-isolated-launches.md) | A role renders to a launch that loads nothing else, and denies what is not listed | accepted |
| [0020](0020-a-factory-names-its-account.md) | A factory names its account, and each directory tree limits which accounts may run | superseded by 0022 |
| [0021](0021-wt-hooks-and-the-merge-rule.md) | wt owns worktrees; its hooks run once, at creation; only a checked commit merges | superseded by 0023 |
| [0022](0022-launch-sets-the-login-and-marks-the-worker.md) | `sf launch` sets the factory's login, passes its secrets, and marks the process as a worker | accepted |
| [0023](0023-an-approval-covers-one-change.md) | An approval covers one change, and only the default branch is a merge target | accepted |
| [0024](0024-terminals-are-found-by-labels.md) | Desired state is in the repository; terminals are found by labels that name their ledger | accepted |
