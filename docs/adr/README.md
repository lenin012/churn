# Architecture decision records

An ADR records one decision that is costly to reverse, the constraint that forced it, and what it costs.

## Convention

- File name: `NNNN-short-title.md`. Numbers are four digits, increase by one, and are never reused. A project with `adrNumbering` can have gaps: cancelled work keeps the numbers it was given ([ADR 0098](0098-reserve-adr-numbers-at-hand-in.md)).
- Copy `0000-adr-template.md`. Keep one decision per file and about one screen of text.
- Status is one of `proposed`, `accepted`, `superseded by NNNN`, `rejected`.
- Write an ADR when a change adds a dependency, moves a boundary between packages, changes a file format or stored shape, changes who may approve or merge, or drops something an ADR promises.
- Do not write one for a choice that one commit can undo.
- An accepted ADR's decision is not edited. To change it, write a new ADR, set the old one to `superseded by NNNN`, and link both ways. Fixing a typo or a broken link is allowed.
- Add a row to the index in the same commit.
- An idea that is not ready for a decision is an ADR with status `proposed`.

## Vocabulary

Code, docs, UI, and commit messages use these words, and only these, for these things. [The ontology](../ontology.md) maps how they relate, their states, and what each surface calls them.

The project is Churn and its command is `churn` ([ADR 0067](0067-the-factory-is-named-churn.md)). Earlier ADRs, the plan and the spike reports say software-factories and `sf`, the former names.

| Word | Meaning |
|---|---|
| factory | One code repository's declared team and workflow: a `.factory/` directory, in its project home, or in the repository when it has none. Identified by `x-churn.id`. |
| definition | The parsed, validated content of `.factory/` and the files that it names, read from a checkout or a commit. Its hash identifies one version. |
| project home | A Git repository outside the code repository that holds one factory, registered in the user config (ADR 0069). |
| approved commit | The commit of a project home that the user config names, as the owner approved it (ADR 0070). |
| home pin | The approved commit that a work order was made with, which its workers read (ADR 0069). |
| role | What a worker is declared to be: the content of `workers/<name>/worker.md`. The spec calls the file a worker. |
| alternate harness | The harness, model and effort that a role declares beside its own, which the owner can switch a project to (ADR 0122). |
| worker | A live agent session in an hc terminal, started from a role. |
| foreman | The role with `workerRole: foreman`. pi runs it once per event, and it acts only through our tools. |
| event | An owner's input, the end of an attempt, or a failed merge that a worker can fix. Each has an id, and each starts one run of the foreman. |
| outbox | The table of the factory's outward events, in order, which other programs read with `churn outbox`. An outward event tells what the factory did and starts no foreman, unlike an `event`. |
| work order | What the owner asks for: the goal and how to know it is done. |
| task | One piece of a work order, small enough for one session: a role, a brief, limits, and required proofs. |
| attempt | One run of a task in one hc terminal, counted from 1. It runs in a new session, or resumes that of the step before it (ADR 0063). |
| check | A declared command judged only by its exit code. |
| check level | With layered checks, the earliest gate that runs the whole check: `station`, `merge` or `full` (ADR 0084). |
| proof | A record the factory writes of what ran, its result, and the commit it ran against. |
| full run | One run of every declared check, of every level, on one commit of the default branch (ADR 0085). |
| failing period | The time from the first full run that failed to the next that passes. It has one repair draft (ADR 0085). |
| integration worker | The role `integration` in the lane `integration`, which writes and repairs integration tests (ADR 0085). |
| one-order feature | A feature handed in as one work order, with one plan and one review (ADR 0063). It has no slices that land, no feature target and no landing order. |
| feature target | The branch that a feature's slices land on before the feature reaches the default branch. |
| landing order | The work order that lands a whole feature target on the default branch, made with the feature's slices. |
| tester-fixer | The role of the blueprint's verify stage. It tests a whole change and fixes what fails. |
| test line | A project's one queue for the turns to run tests before a final landing. One has the turn, and the rest wait in the order they joined, but with layered checks up to two merges go ahead of the oldest waiting diagnostic (ADR 0099). |
| check turn | The turn that the declared checks of a `churn update` and a periodic full run of one project take, one at a time (ADR 0109). It is not a turn in the test line. |
| review | One attempt of the reviewer that reads an order's whole change and reports `approve` or `changes_requested`. It changes nothing. |
| approval | A completed review with the outcome `approve`. It covers only the change that was read. |
| fix diff | The diff from the commit that the previous review read to the one that the next review reads (ADR 0086). |
| changed files list | What a brief gives in place of the whole diff: each changed file with its line counts, and the one command that shows one file's diff (ADR 0115), or the file's lines in a patch file (ADR 0151). |
| brief reference | A file in `references/` of a run folder that a brief names and the launch may read (ADR 0151). |
| generated file | A lock file, or a file that `x-churn.generatedPaths` matches. A first review lists it in place of its patch (ADR 0117). |
| finding kind | What a reviewer records about a required finding: `wrong-behavior`, `missing-test`, `weakened-check`, `outside-plan` or `other` (ADR 0096). |
| finding record | One finding of a review as stored: its stable id, file, lines, kind, whether it is required, its text, and `open` or `fixed` (ADR 0114). |
| revision | The owner's directions that send a change back, at an owner-merge stop (ADR 0091) or an owner gate (ADR 0083). It approves nothing. |
| limit | A declared bound on an attempt, such as minutes or changed lines. Over it, the attempt fails. |
| allowance | A provider subscription's usage windows: how much of each is used, and when it resets. |
| allowance hold | The factory's stop on new starts because the allowance is used up to `holdPercent`, or rejected an attempt. It is distinct from the owner's hold of an order. |
| dispatcher | The function that starts what is due. It runs on an event and exits. |
| driver | The long-lived process of ours, one per project, that takes in the owner's words and drives the factory through `churn`. |
| driver session | The owner's Claude Code or Codex session that `churn driver` starts in a project's main checkout (ADRs 0072, 0136). It is neither the driver nor a worker. |
| driver mark | `CHURN_DRIVER`, set in a driver session's shell. It is not authentication (ADR 0157). |
| carrier | What a record names as having passed the owner's words on: `"carriedBy": "driver"` (ADR 0157). |
| feedback note | A role's optional short note on friction that cost real time, on `BLOCKED_BY:`, `WORKED_AROUND:` and `WISH:` lines. It decides nothing (ADRs 0128, 0158). |
| owner console | The owner's Pi client that `churn console` starts in a project's main checkout (ADR 0075). It is not the driver, a driver session or a worker. |
| direct edit | One exact displayed patch that the owner applies from the owner console to the main checkout, uncommitted, with no proof, review or landing (ADR 0077). |
| driver guide | The text on how Churn works that the running release ships, by topic, and the live `project` page: `churn guide` and the driver MCP tool `guide` (ADR 0155). |
| driver resources | The MCP servers and skills that a factory entry of the user config declares for that project's driver session, and for nothing else (ADR 0156). |
| relay follow-up | What a committed driver action still has to start or end (ADR 0145). |
| roster | The list of work orders and tasks, running and next, across repositories. |
| mod | A herdr-app panel kept in this repository. |
| memory | The project's pages in ai-memory: what earlier work orders learned. It advises; a rule lives in the repository. |
| hook source | A folder under `.factory/` that holds hook commands for one harness, named in `hooks`. |
| side | `work` or `personal`: whose work an installation does, declared only as `side` in its user config (ADR 0068). |
| admission | The check, before any new effect on an installation with a side, that a repository is registered and that its factory's account may run in it (ADR 0068). |
| protected path | A path matching a pattern of `x-churn.protectedPaths`. Only the owner's merge lands a change to one. |
| conflict commit | The one unsigned commit, `churn: unresolved`, that holds an order's whole change on the target with conflict markers, until a worker resolves it. |
| queued start | A task that `start_attempt` could not start because every worker was busy. It starts when an attempt ends. |
| curator | The role in `workers/curator`. pi runs it on a request. It reads the repository, then proposes a draft or asks the owner. It is never a worker. |
| lead | The role in `workers/lead`. pi runs it when the queue of work orders changes. From a digest of the open orders, it decides which unstarted orders wait for which. It is never a worker. |
| request | What the owner types in rough words for the curator, with the questions, answers, and drafts that follow from it. |
| external request | A request whose words are not exactly what the owner typed: a model wrote or changed them, or they come from another source. |
| draft | What the curator proposes for a request: one work order, or a feature whose slices each become a work order. It is not a work order until it is handed in. |
| spike | Work whose result is evidence for a decision, not a change to the product: a directory under `spikes/` with its code and a `REPORT.md`. A work order of kind `spike` goes to the role `spiker`. |
| dashboard | The read-only local pages of `churn dashboard`. |
| station | One of request, plan, build, review, test, gate: where a work order stands, read from its tasks and its merge. A work order's row of them is its stations. |
| grant | The owner's outcome grant: the outcome, criteria, paths, actions, limits and expiry that alone authorize delegated work (ADR 0078). |
| confirmation | The owner's one-time yes to one exact action, target, revision and input (ADR 0078). |
| delegated operation | One action on the factory that Churn takes for the owner under a grant or a confirmation. |
| supervision | Moving delegated work on, by a one-shot run that reads where each request and order stands (ADR 0079). |
| intent | The stored next delegated operation that supervision is about to perform. |
| decision packet | What the owner is given to decide something that a grant does not cover. |
| monetary ceiling | A grant's optional limit on the money that its paid launches may cost (ADR 0080). |
| reservation | The worst-case cost of one paid launch, held against a monetary ceiling until its usage is known (ADR 0080). |
| milestone | A point in delegated work that is reported to the owner. |
| ADR reservation | An ADR number that Hand in gives one work order and never gives again (ADR 0098). |
| usage restore | The owner's `churn restore-usage`, which fills the model of earlier attempts from their transcripts or declarations (ADR 0104). |
| landing restore | The owner's `churn restore-landings`, which records the committer time of earlier default-branch landings that have no observed one (ADR 0110). |
| Autopilot | The owner console's delegated work. Its modes are Read-only, where the assistant changes nothing in the factory; Assisted, where the owner confirms each delegated operation; and Autopilot, where the operations that a live grant allows need no confirmation. |
| project | One registered code repository with its factory: what the owner picks and sees. It is not a workspace or a machine. |
| repository | A Git repository alone. The code repository holds the product; a project home holds a factory. |
| main checkout | The owner's own working copy of a project's code repository, on the merge target. |
| installation | One user config and its state directory, with at most one side. |
| user config | The owner's settings outside every repository: the registered projects, their homes and the accounts. |
| blueprint | The stages that a work order passes through and the role of each, as `.factory/` declares them. |
| stage | One step of the blueprint: a role, what it produces and its checks. |
| lane | A named blueprint of `x-churn.lanes`, with its goal and the checks it adds (ADR 0081). |
| owner gate | A blueprint gate at which an order waits for the owner's exact reply before it lands (ADR 0083). "Gate" alone means the checks of a merge. |
| runner | A declared place where commands run: `.factory/runners/<name>.yaml`. |
| machine | A computer. A runner names one; `local` is the owner's own. |
| feature | A handed-in draft of more than one slice, which land together. |
| slice | One work order of a feature. |
| standalone order | A work order that is not part of a feature. |
| hand in | The step that turns a draft into work orders. Nothing starts before it. |
| discard | The owner's end of a request that is not handed in. Work orders are cancelled, not discarded. |
| hold | The owner's stop on one work order: no attempt starts until it is released. The stop on all new starts is the allowance hold. |
| release | The owner's end of a hold, or of the lead's waits. A runtime release is another thing. |
| runtime release | The checked copy of one Churn commit that an installation runs, taken by `churn update` (ADR 0082). Never just "release". |
| wait | One work order waiting for another: required when the draft says so, else the lead's. |
| merge | The run that lands a work order: its turn in the test line, every declared check on the commit, then the merge target moves to exactly that commit. |
| landing | A change reaching its target branch. A final landing reaches the merge target. |
| gate | The checks of a merge. A change lands only if all pass on the commit that lands. |
| merge target | The branch that final landings reach: the default branch. |
| floor | One project's work in motion: its open requests and work orders and the workers on them. |
| session | One conversation of an agent program. An attempt starts one or resumes one. |
| late-bound start | A start whose session ID and transcript path are known only once its agent announces them (ADR 0119). |
| terminal | An hc terminal: where a worker or the owner's program runs. |
| worktree | A separate checkout for one work order's branch, made by `wt`. |
| brief | The instructions that a task gives its worker. |
| brief section | One part of a brief with a fixed id, heading and place, which the brief's contents list names (ADR 0117). |
| workspace | A group of terminals in Herdr. It is not a project. |
| Studio | The herdr-app layout and mods for the owner: Churn Studio. |
| onboarding | Giving a repository a factory and registering it as a project: `churn onboard`. |
| recap | One project's account of what needs the owner and of what happened in a window of time, read from the records and stored nowhere (ADR 0154). |

## Index

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-one-local-daemon.md) | One local daemon owns all factories and is the only writer | superseded by 0025 |
| [0002](0002-build-on-hc-wt-pi-durable.md) | Build on hc, wt, and pi-durable, not on OpenRig or Warp | superseded by 0025 |
| [0003](0003-typescript-node-npm-workspaces.md) | TypeScript on Node 24 with npm workspaces | accepted |
| [0004](0004-open-factory-spec.md) | `.factory/` follows the Open Factory Spec; local settings live in `x-churn` | accepted |
| [0005](0005-desired-state-plan-apply.md) | Desired state is in the repository; plan and apply converge on stable ids | superseded by 0024 |
| [0006](0006-pi-durable-is-the-ledger.md) | pi-durable holds all orchestration state; there are no tables of our own | superseded by 0025 |
| [0007](0007-checks-gates-transitions.md) | Checks and gates decide first; judgment only chooses among what is left | accepted |
| [0008](0008-hc-starts-every-process.md) | hc starts every worker and check, without `--keep` | superseded by 0018 |
| [0009](0009-wt-and-the-merge-rule.md) | wt owns worktrees, and only a checked commit merges | superseded by 0021 |
| [0010](0010-roles-render-to-launches.md) | A role renders to a full agent launch, so permissions are set once | superseded by 0019 |
| [0011](0011-accounts-and-secrets.md) | Accounts and secrets are references resolved at launch | superseded by 0020 |
| [0012](0012-journal-and-transcripts.md) | One journal per work item, plus pointers to agent transcripts | accepted |
| [0013](0013-chat-commands-and-foreman.md) | Chat works without a model; the foreman is optional and cannot answer gates | superseded by 0025 |
| [0014](0014-local-web-app.md) | The interface is a web app on 127.0.0.1 with a token | superseded by 0025 |
| [0015](0015-workerd-not-local.md) | workerd is not used on the local machine | accepted |
| [0016](0016-crash-recovery.md) | launchd restarts the daemon, and the daemon reconciles before it acts | superseded by 0025 |
| [0017](0017-evals.md) | Benchmarks reuse the engine and are graded by checks first | superseded by 0025 |
| [0018](0018-one-launch-per-message.md) | Every message that starts a turn starts a terminal; hc types only into a working agent | superseded by 0025 |
| [0019](0019-roles-render-to-isolated-launches.md) | A role renders to a launch that loads nothing else, and denies what is not listed | accepted |
| [0020](0020-a-factory-names-its-account.md) | A factory names its account, and each directory tree limits which accounts may run | superseded by 0022 |
| [0021](0021-wt-hooks-and-the-merge-rule.md) | wt owns worktrees; its hooks run once, at creation; only a checked commit merges | superseded by 0023 |
| [0022](0022-launch-sets-the-login-and-marks-the-worker.md) | `churn launch` sets the factory's login, passes its secrets, and marks the process as a worker | accepted |
| [0023](0023-an-approval-covers-one-change.md) | An approval covers one change, and only the default branch is a merge target | accepted |
| [0024](0024-terminals-are-found-by-labels.md) | Desired state is in the repository; terminals are found by labels that name their ledger | accepted |
| [0025](0025-no-daemon-tables-events-herdr-app.md) | No daemon: plain tables, a dispatcher run by events, and herdr-app as the interface | accepted |
| [0026](0026-the-foreman-is-pi-run-per-event.md) | The foreman is pi, run once per event, acting only through our tools | accepted; Memory superseded in part by [0135](0135-start-each-foreman-wake-with-a-fresh-session.md) (proposed) |
| [0027](0027-intake-wakes-and-the-foremans-three-tools.md) | The owner hands in work with one command, and the foreman has three tools | accepted |
| [0028](0028-a-merge-lands-the-proved-commit.md) | A merge lands the proved commit by fast-forward, and the factory declares who gives the command | accepted |
| [0029](0029-workers-get-project-memory-through-hooks.md) | Workers get project memory from ai-memory, wired through the spec's hooks, and it only advises | accepted |
| [0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md) | Merges wait in line for each repository, and a merge a worker can fix goes back to the foreman | accepted |
| [0031](0031-a-work-order-waits-for-a-free-worker.md) | A work order waits for a free worker | accepted |
| [0032](0032-the-curator-turns-a-request-into-work-orders.md) | The curator turns a request into work orders | accepted |
| [0033](0033-a-worker-runs-checks-and-a-pass-is-proof.md) | A worker runs checks with `churn check`, and a pass on the same files is the proof | accepted |
| [0034](0034-the-roster-shows-a-foremans-merge.md) | The roster shows a foreman's merge from when it is asked for until it ends | superseded by 0039 |
| [0035](0035-one-long-lived-driver-per-project.md) | One long-lived driver may run for each project, with its own state | accepted |
| [0036](0036-a-spiker-runs-spikes.md) | A spiker runs spikes, with commands nobody listed | accepted |
| [0037](0037-a-lead-orders-the-queue.md) | A lead orders the queue of work orders | accepted |
| [0038](0038-a-new-order-waits-for-the-leads-run.md) | A new order waits for the lead's run | accepted |
| [0039](0039-the-roster-shows-every-merge.md) | The roster shows every merge, and a second one is refused | accepted |
| [0040](0040-a-dead-merge-is-started-again.md) | A dead merge is started again | accepted |
| [0041](0041-an-unchecked-order-is-proved-by-every-check.md) | An order whose tasks name no check is proved by every check before the foreman merges it | accepted |
| [0042](0042-the-roster-shows-a-running-foreman.md) | The roster shows when an order's foreman is running | accepted |
| [0043](0043-the-outbox-holds-outward-events.md) | The outbox holds the factory's outward events | accepted |
| [0044](0044-a-key-makes-a-command-run-once.md) | A key makes a command run once | accepted |
| [0045](0045-a-worker-deletes-a-file-with-sf-rm.md) | A worker with write access deletes a file with `churn rm` | accepted |
| [0046](0046-external-requests-wait-for-hand-in.md) | An external request waits for Hand in | accepted; CLI entry point changed in part by [0131](0131-import-requests-from-committed-backlogs.md) (proposed) |
| [0047](0047-the-project-driver-runs-in-hc.md) | The project driver runs in a kept hc terminal | accepted |
| [0048](0048-named-tests-at-the-station-full-checks-at-merge.md) | A worker runs its own test files, and the merge runs every check | accepted |
| [0049](0049-a-review-approves-each-change.md) | A change lands only after a review approves it | proposed |
| [0050](0050-each-project-has-one-test-line.md) | Each project has one test line | proposed |
| [0051](0051-an-implementer-runs-only-the-typecheck.md) | An implementer runs only the typecheck, and a reviewer runs no check | accepted |
| [0052](0052-slices-land-on-a-feature-branch.md) | A feature's slices land on a feature branch | proposed |
| [0053](0053-a-tester-fixer-finishes-a-feature.md) | A tester-fixer finishes a feature | proposed |
| [0054](0054-the-roster-groups-a-features-orders.md) | The roster groups a feature's orders | proposed |
| [0055](0055-blocked-orders-name-the-owner-action.md) | A blocked order names the owner's action | superseded by 0091 |
| [0056](0056-owner-holds-and-uncounted-stops.md) | An owner's stop ends an attempt without spending a retry | proposed |
| [0057](0057-cancellation-releases-lead-waits.md) | Cancelling a standalone order releases the lead's waits and keeps the others | superseded by 0093 |
| [0058](0058-retired-failures-count-as-settled.md) | A failed task that the owner retired counts as settled | proposed; superseded in part by [0137](0137-resume-orders-after-an-owner-reply.md) (proposed) |
| [0059](0059-admit-workers-by-subscription-allowance.md) | Claude workers start according to the subscription's allowance (0121 supersedes in part, for Codex workers) | proposed |
| [0060](0060-allowance-ended-attempts-are-not-charged.md) | An attempt that the allowance ended is not charged | proposed |
| [0061](0061-bootstrap-a-factory-from-a-static-starter.md) | `churn onboard` bootstraps a factory in a project home from a static starter | proposed |
| [0062](0062-prove-check-changes-from-the-landing-commit.md) | The owner's merge proves changed checks from the commit that lands | proposed |
| [0063](0063-one-plan-and-warm-implementers-for-a-feature.md) | A feature is one work order with one plan and a warm implementer (0113 supersedes in part that the tester-fixer resumes the implementer's session; 0137 qualifies the single tester-fixer task rule; 0152 supersedes in part when an implementer step resumes) | proposed; superseded in part by [0137](0137-resume-orders-after-an-owner-reply.md) (proposed) and [0152](0152-cap-implementer-resume-context.md) (proposed) |
| [0064](0064-record-attempt-usage-for-timing.md) | An attempt's usage is recorded for timing | proposed |
| [0065](0065-a-read-only-local-dashboard.md) | A read-only local dashboard shows the floor | proposed |
| [0066](0066-run-workspace-tasks-with-turborepo.md) | Turborepo runs the root workspace tasks, uncached | proposed |
| [0067](0067-the-factory-is-named-churn.md) | The factory is named Churn, and `churn` is its command | proposed |
| [0068](0068-admit-repositories-by-installation-side.md) | An installation with a side admits only registered repositories in its trees | proposed |
| [0069](0069-project-homes-pin-declarations.md) | A factory may live in a project home, and work pins its commit | proposed |
| [0070](0070-home-approval-and-landing-proofs.md) | The owner approves a home's commit, and landing proofs name it | proposed |
| [0071](0071-work-installations-use-the-model-gateway.md) | A work installation starts models only through the account's gateway | proposed |
| [0072](0072-start-a-claude-code-driver-session.md) | `churn driver` starts the owner's Claude Code session in a project (0136 supersedes the Claude-only choice) | proposed |
| [0073](0073-interactive-approval-of-home-patches.md) | The owner takes a home patch with one yes | proposed |
| [0074](0074-account-mcp-servers-for-claude-code-workers.md) | An account may give its Claude Code workers MCP servers | proposed |
| [0075](0075-a-pi-owner-console-is-a-client.md) | A Pi owner console is a client of the factory | proposed |
| [0076](0076-the-owner-console-chooses-its-models.md) | The [owner console](0075-a-pi-owner-console-is-a-client.md) has its own guarded models | proposed |
| [0077](0077-the-owner-console-reviews-exact-patches.md) | The [owner console](0075-a-pi-owner-console-is-a-client.md) only reads, and the owner applies exact patches | proposed |
| [0078](0078-delegated-factory-authority.md) | Only an outcome grant authorizes delegated work | proposed |
| [0079](0079-supervise-delegated-work.md) | A one-shot run supervises delegated work | proposed |
| [0080](0080-bound-delegated-spending.md) | A monetary ceiling reserves the worst case before each paid launch | proposed |
| [0081](0081-one-factory-can-declare-lanes.md) | One factory can declare lanes | proposed |
| [0082](0082-installations-run-owner-selected-releases.md) | An installation runs the Churn release that its owner selects (0133 supersedes the default update target; [0142](0142-guard-driver-mcp-relays.md) qualifies driver MCP guard duration) | proposed |
| [0083](0083-owner-gates-for-reviewed-changes.md) | An owner gate guards a named lane's merge | proposed |
| [0084](0084-layered-checks.md) | With layered checks, an ordinary merge leaves out the `full` checks | proposed |
| [0085](0085-periodic-full-checks-and-integration-repairs.md) | Full checks run after every N landings, and a failure drafts one integration repair (0109 supersedes in part that `churn update` does not wait for a periodic run) | proposed |
| [0086](0086-follow-up-reviews-check-findings-and-fixes.md) | A repeat review checks the earlier findings and the fix (0114 supersedes in part that Churn parses no label and accepts every report; 0115 that a repeat review's brief holds the whole diff; [0138](0138-limit-repeat-review-findings.md) finding weight on repeat reviews; [0151](0151-bound-review-and-tester-fixer-briefs.md) that the previous report is pasted word for word and the fix diff always) | proposed |
| [0087](0087-author-lane-definitions-through-intake.md) | The owner authors lane definitions through intake | proposed |
| [0088](0088-record-hand-in-provenance.md) | Each new work order records how it was handed in | proposed |
| [0089](0089-record-default-branch-merge-recovery.md) | A merge records its default-branch landing, so that a killed one is finished | proposed |
| [0090](0090-end-reported-attempts-without-hc-status.md) | A reported agent without an hc status is ended after 60 quiet seconds | proposed |
| [0091](0091-send-back-an-order-waiting-for-the-owners-merge.md) | A reply to an order that waits for the owner's merge sends it back | proposed |
| [0092](0092-the-owner-can-discard-an-unhanded-request.md) | The owner can discard a request that is not handed in | proposed |
| [0093](0093-the-owner-confirms-feature-cancellation.md) | The owner cancels a whole feature after confirming it | proposed |
| [0094](0094-run-changed-full-check-files-before-landing.md) | A merge runs the changed files of each `full` check | proposed |
| [0095](0095-limit-check-environments-and-order-worktree-hooks.md) | A check gets a short environment, and Churn's Git runs no hooks in order worktrees | proposed |
| [0096](0096-count-recorded-review-finding-kinds.md) | The production report counts the kinds that reviewers record (0114 supersedes in part, for reviews with finding records, that the kinds come from the summary) | proposed |
| [0097](0097-opt-in-to-curator-defaults.md) | The owner may opt a request in to the curator's defaults | proposed |
| [0098](0098-reserve-adr-numbers-at-hand-in.md) | Hand in reserves a work order's ADR numbers | proposed |
| [0099](0099-bounded-merge-priority-in-the-test-line.md) | With layered checks, merges get bounded priority in the test line | proposed |
| [0100](0100-record-factory-run-usage-and-landed-lines.md) | Churn records what a factory run used and how many lines an order landed | proposed |
| [0101](0101-report-local-list-price-equivalents.md) | Reports price recorded usage from a local card at API list prices | proposed |
| [0102](0102-role-prompt-cache-lifetime.md) | A factory sets the prompt cache lifetime, and a role may override it | superseded by 0107 |
| [0103](0103-record-attempt-usage-from-session-totals.md) | An attempt's usage comes from the session's totals, split by model | proposed |
| [0104](0104-restore-historical-usage.md) | The owner may restore the model of earlier attempts | proposed |
| [0105](0105-disclose-usage-pricing-assumptions.md) | Reports price unrecorded Claude Code cache creation at the 1-hour rate and say what they assume | proposed |
| [0106](0106-pause-starts-until-a-compatible-runtime-is-selected.md) | A landing that needs a newer Churn release pauses its project until one is selected | proposed |
| [0107](0107-share-claude-code-worker-cache-lifetime.md) | A role's prompt cache lifetime covers the whole Claude Code session | superseded by 0108 |
| [0108](0108-set-worker-cache-lifetime-at-launch.md) | A Claude Code worker's launch sets and records its role's cache lifetime | proposed |
| [0109](0109-serialize-release-and-periodic-checks.md) | The checks of an update and a periodic full run of one project take turns | proposed |
| [0110](0110-restore-historical-landing-times.md) | The owner may restore the time of earlier landings | proposed |
| [0111](0111-studio-owner-looks-without-automated-capture.md) | The Studio owner gate relies on the owner's own look | proposed |
| [0112](0112-record-and-restore-landing-metrics.md) | Store default-branch landing metrics and allow an explicit owner restore of missing historical values | proposed |
| [0113](0113-start-the-tester-fixer-cold.md) | The tester-fixer of a one-order feature starts cold | proposed |
| [0114](0114-store-typed-review-findings.md) | A review's findings are stored as checked records with stable ids ([0138](0138-limit-repeat-review-findings.md) supersedes in part the exception that prevents finding carry-forward after approval) | proposed |
| [0115](0115-scope-review-brief-diffs.md) | A repeat review and the tester-fixer get the changed files, and one-file diffs on demand (0117 supersedes in part that a first review of a work order's code keeps the whole diff; [0151](0151-bound-review-and-tester-fixer-briefs.md) the inline diff of a path that no command can name, above the limit) | proposed |
| [0116](0116-ship-line-assembly.md) | Ship `line-assembly`, a lane for changes to a factory, with a runtime-supplied reference and definition check | proposed |
| [0117](0117-unify-worker-briefs.md) | Every worker brief has one schema, and a first review lists generated and deleted files ([0151](0151-bound-review-and-tester-fixer-briefs.md) supersedes in part that 0086's sections keep their content, and what stays inline above the limit) | proposed |
| [0118](0118-stage-codex-worker-rollout.md) | Codex workers arrive in stages, by the owner's switch: a role can declare the adapter, with its sandbox, fail-closed hook and new session each time; workers stop inheriting OpenAI and Codex variables, and each attempt records its launch settings (0122 supersedes in part, shipping the switch and the declared alternates) | proposed |
| [0119](0119-record-late-worker-sessions.md) | A late-bound start records the session that its agent announces, in `attempt.json` and then in the attempt row | proposed |
| [0120](0120-enforce-the-codex-worker-launch-boundary.md) | A Codex worker starts only with a hook that Codex trusts and after the runner's setup, cannot reach the login file or another protected path through a link, a wildcard or a recursive read, and has only `churn_check` and `churn_rm` outside the sandbox | proposed |
| [0121](0121-gate-codex-workers-on-recorded-allowance.md) | Codex workers start according to the allowance that their sessions recorded, with a hold at 95 % (0122 supersedes in part, that the roster and dashboard show no Codex hold; 0126 supersedes the five-minute Codex freshness duration) | proposed |
| [0122](0122-switch-project-worker-harness.md) | Only the owner switches a whole project's future worker starts between each role's declared harness and its alternate harness on Codex | proposed |
| [0123](0123-worker-command-check-ins.md) | Workers get an optional check-in when a check command runs long (0125 supersedes in part the retrieval of stale Codex verdicts; 0134 supersedes the Codex check-in timing and delivery) | proposed |
| [0124](0124-record-codex-reasoning-output.md) | Record optional Codex reasoning output as a subset of output tokens | proposed |
| [0125](0125-codex-check-verdict-freshness.md) | Bind Codex check verdicts to the checked tree | proposed |
| [0126](0126-keep-codex-allowance-readings-fresh-for-one-hour.md) | Codex allowance readings stay fresh for one hour | proposed |
| [0127](0127-role-subagent-model.md) | A role may declare a default model for Claude Code sub-agents | proposed |
| [0129](0129-record-driver-session-usage.md) | Record Claude Code driver sessions and report their usage separately | proposed |
| [0130](0130-driver-mcp.md) | Bind the driver MCP server to one project | proposed |
| [0131](0131-import-requests-from-committed-backlogs.md) | Import requests from committed backlogs | proposed |
| [0132](0132-project-wide-driver-delegation.md) | Project-wide driver delegation | proposed; direct shell authority and attribution superseded in part by [0157](0157-limit-and-attribute-marked-driver-shell-commands.md) (proposed) |
| [0128](0128-store-agent-feedback-with-attempts.md) | Store optional agent feedback separately and show it in the production report | proposed |
| [0134](0134-codex-check-progress.md) | Codex check calls return bounded progress and collect one verdict | proposed |
| [0133](0133-version-runtime-releases.md) | Version runtime releases and carry their notes in tags (0144 changes the default target rule for selected installations) | proposed |
| [0144](0144-keep-plain-runtime-updates-forward-only.md) | Keep plain runtime updates forward-only and record a copy's first version once | proposed |
| [0135](0135-start-each-foreman-wake-with-a-fresh-session.md) | Start each foreman wake with a fresh session | proposed |
| [0138](0138-limit-repeat-review-findings.md) | Limit what a repeat review can require | proposed |
| [0137](0137-resume-orders-after-an-owner-reply.md) | Resume orders after a qualifying reply | proposed |
| [0136](0136-start-a-codex-driver-session.md) | The owner may select Codex for a driver session | proposed |
| [0142](0142-guard-driver-mcp-relays.md) | Guard driver MCP relays against runtime switches | proposed |
| [0143](0143-record-task-replacement-replays.md) | Record successful task replacement replays | proposed |
| [0145](0145-recover-driver-relay-follow-up.md) | A replay of a driver relay starts or ends what its committed action left, from a follow-up stored with the audit row | proposed |
| [0147](0147-preserve-owner-hold-intervals.md) | Preserve owner-hold intervals and their coverage for reporting | proposed |
| [0141](0141-skill-evaluation.md) | The owner compares a skill with paired isolated worker trials | proposed |
| [0150](0150-install-before-measuring-skill-evaluation-checks.md) | A skill evaluation installs before it measures checks, and records why a check did not run | proposed |
| [0151](0151-bound-review-and-tester-fixer-briefs.md) | A reviewer's or tester-fixer's brief pastes a bounded amount of patch, and gives the rest as readable run files | proposed |
| [0152](0152-cap-implementer-resume-context.md) | A Claude Code implementer starts cold when the step before it ended at 120,000 context tokens | proposed |
| [0153](0153-record-order-release-results.md) | Record what an order release lifted and what remains in the driver operation's result | proposed |
| [0154](0154-show-a-read-only-project-recap.md) | A project recap is read from the records and stored nowhere | proposed |
| [0155](0155-add-the-driver-guide-to-mcp.md) | The driver MCP server serves the guide as plain text | proposed |
| [0156](0156-declare-project-driver-servers-and-skills.md) | A project may declare MCP servers and skills for its driver session | proposed |
| [0157](0157-limit-and-attribute-marked-driver-shell-commands.md) | A marked driver shell may not administer grants or answer a public name, and its intake and replies name it as carrier | proposed |
| [0158](0158-record-feedback-from-every-agent-role.md) | The driver, curator, foreman and lead may record feedback notes per project, shown read-only in the report and recap | proposed |
