# Backlog

The design is in ADRs [0025](../adr/0025-no-daemon-tables-events-herdr-app.md) to [0032](../adr/0032-the-curator-turns-a-request-into-work-orders.md). Each slice must be used on real work before the next one starts. Remove an entry when it is done.

## Slices

1. **A reviewer.** A second model family reads the change and returns one checked verdict; agy is the candidate (ADR 0026). Until then the checks are the only sign-off of a merge under `merge.policy: auto` (ADR 0030). On the fastify trial the checks passed a fix that fails one case of the maintainers' test, and a change that no test needs.
2. **Other sources of work.** A backlog file in the repository, then GitHub issues.
3. **The push is the owner's gate.** `sf push <repo>` is the only command that pushes, and the roster shows how many commits the target is ahead of the remote and which work orders they are. It needs a remote first.
4. **Work and personal profiles.** One machine holds both, and the factories share one memory server, one state directory and the model sign-ins. The owner deferred the design until the foundation is in use. Until then no work repository gets a factory or a memory marker.
5. **Tests on a remote machine.** Parked by the owner on 2026-12-28, after the first two of seven slices. The request and ADR 0081 (proposed) are on the branch `churn-feature/run-factory-tests-on-a-registered-hc-mac-01c8cf53`; the six open orders are held. To take it up again, release `churn/add-isolated-hc-background-runs-for-comm` and answer its question. What is known:
   - A runner definition for Linux loads (`aa12b20`). The spike's report is `spikes/hc-remote-tests/REPORT.md` on that branch.
   - The remote machine does not shorten a run. The cli package took 509 s there with 19 test files at once, against 438 s at the Mac's gate. The gain is a free Mac and several runs at once.
   - Still to prove before a remote run may count as a landing proof: the full suite on the landing commit, a timed-out run labelled as such, and a log that is final when it is hashed. In the probe, systemd runs `ExecStopPost` before it kills the rest of the unit, so the finalizer must end those processes itself; and a run's time limit must be enforced by the unit's main process, because `SERVICE_RESULT=timeout` also means a slow stop.
   - ADR 0081 on that branch takes its number again from `main` when the feature is rebased, if another ADR has taken it.

## Known gaps

- **A factory worker cannot reach another machine.** `Bash(hc *)` is denied to every role (ADR 0019), and a spiker's session refuses a script that calls `hc` too. A measurement on a remote machine has to be run from the owner's session and handed to the order as files.

- **A kept hc terminal comes back as a shell unless its program reported a resume command.** hc follows the Program Resume Protocol (OSC 7577): it gives each terminal `OSC7577_TOKEN`, and a program reports the command and folder that bring it back, signed with that token, and clears the report on a normal quit. The driver does not report yet, so after a loss `sf driver start` must be run again. The npm package `osc7577` implements the report; it is three weeks old with one maintainer. The token must not reach child processes.
- **Six of 86 attempts in the 26-order queue ended `lost`**, one ended `no_report` and one `over_minutes`. Each was retried and passed. Why they were lost was not examined.
- **The spiker's role file predates `sf rm`.** It names `sf check` as the one `sf` command to run outside throwaway state.
- **A waiting draft can be revised only from the command line**, with `sf curate answer`.
- **Checks run the worker's code with the owner's environment.** A check is `sh -c` in the worktree, outside the worker's permission rules.
- **Git's own hooks run at the wrapper's commit.** `wt step commit --no-hooks` skips only wt's hooks. If `core.hooksPath` points into the worktree, the worker can edit what runs.
- **Two repositories with the same factory id and order slug collide** on `order_id`.
- **`sf outbox` reads one stream at a time.** With `--repo` it reads the project's, which has no shared records until `sf move-state`; without it, the shared one. A cursor does not carry across streams: start without `--after` when switching.
- **A check that edits tracked files** changes the tree for the checks after it, while their proofs name the commit.
- **The owner hears of a blocked order only while the roster is open.** The roster is an overlay, so nothing runs after it closes.
- **A signing key that asks for a passphrase or a touch** stops a merge or an attempt's start at the 2 minute limit.
- **Nothing holds a worker to the files an order names.** On fastify a worker changed `lib/reply.js`, outside the order's scope. The foreman said so and merged. No test needs the change.
- **No command registers a factory.** `registerFactory` has no caller, so the second repository was added to the user config by hand. Folder trust is checked at an order's first start and not when the factory is added.
- **A factory worker does not show under its space in herdr-app.** The hc driver starts it with no parent and with `sf.*` labels only. A terminal started by hand with a `herdr.space` label and no parent is placed in that space by `hc ls`; the agents pane was not checked.
- **The hc driver ignores a failed start of `hc`.** `connect()` in `packages/hc/src/index.ts` ignores the child's `error` and waits for its stdout to end. With no `hc` program, `hc.events().next()` never settles on Node, and under Bun no call does ([report](../../spikes/bun-port/REPORT.md)).
- **The tests of `packages/sf` take about 102 s on Node**, which is most of every check: in the worker's `sf check` and again at the merge. Why was not examined.
- **No command stops a work order.** The Bun spike was stopped by a reply that told the foreman to block it, and by ending the worker's terminal by hand. The order stays `blocked` in the roster under "Needs you", its worktree and branch stay, and the test processes its worker had started had to be ended by hand.
- **Every step of a spike ends with the full check.** The planner cut the Bun spike into six steps, each a new session that ends with the install, the typecheck and all tests, though a spike adds files only under `spikes/`. The spike ran 96 minutes for two finished steps; 50 of them went to two attempts that ended their turn while a measurement ran.

## Cleanup

- `packages/journal` is now three small functions. Fold it into `packages/sf`.
- The layout the owner uses, `factory-carbon`, is installed in herdr-app and is not in this repository. Its files, and the `factory-opus` design, sit uncommitted in the worktrees of `design/layout-carbon` and `design/layout-opus`.

## To evaluate

- **`bun install` in place of `npm ci`.** The Bun spike recommends staying on Node: one `sf` command starts about 65 ms sooner on Bun, the tests are no faster, and 32 tests fail under `bun test` ([report](../../spikes/bun-port/REPORT.md)). It was stopped before it measured the install, the one step where a larger gain is still possible. Measure that first, with 5 runs.
- **pstack, and baking it into the factory.** [pstack](https://github.com/cursor/plugins/blob/main/pstack/README.md) is a plugin of skills for Cursor and Claude Code: one entry skill, `poteto-mode`, that picks from 22 playbooks (bug fix, feature, refactoring, perf, investigation and others), with skills such as `tdd`, `blast-radius`, `architect` and `interrogate`, where several models try to break a diff. To find out: which playbooks improve a worker's result on real work orders, and at what cost in time and tokens; whether a work order's `kind` can choose the playbook for its implementer; whether `interrogate` can be the reviewer of slice 1; and how a worker's isolated launch (ADR 0019) loads a plugin, since pstack's setup writes its model choices to `~/.claude/rules/`, and the owner's global config must stay untouched.
- **Proof-driven work.** Today a proof is a check's exit code, recorded after the work. Proof-driven work writes the proof first: an order's acceptance becomes a command that fails before the change and passes after it. To find out: who writes the failing proof, the planner or a task of its own; whether the wrapper records the failing run and then the passing one; and what replaces an acceptance that only says "inspect". The repository's constitution and conventions drive which proofs an order gets: the curator derives an order's proofs from them, so a rule the repository states becomes a proof the work must pass.
- **Conventions and a constitution for a repository at onboarding.** A repository gets a factory by hand today, and nothing asks what its rules are. To find out: what an onboarding step can draft by reading the repository (its conventions, checks, protected paths and must-ask rules), with the curator asking the owner the rest; what a constitution holds, such as principles, what the factory may decide alone, and what only the owner decides; where it lives in `.factory/`; and which roles must read it. It is the source the curator writes an order's proofs from, so each rule in it must be stated in a way a proof can test.
- **Architecture and reliability: reviews, evals and checks.** The checks prove that tests pass, and nothing judges structure or how the change fails. To find out: which rules become checks that a command decides, such as the import table in `AGENTS.md`; which become a reviewer's questions, such as failure modes, time limits and recovery after a crash; and which become evals of the agents themselves, run when a role file or a model changes. The curator spike's requests with a known result are a first set.
- **JSONL files with a strict schema in place of the ai-memory tool.** The factory would write its own records as JSONL lines, each checked against a schema when written, and convert them to Parquet for queries. Reasons to look: no worker has yet asked ai-memory anything (ADR 0029), a search there for a fixed bug returned nothing about it, and it needs a server running. To find out: which records are kept (merged orders, decisions, attempts and proofs, questions and answers, transcripts); whether the files live in the state directory or in the repository; which questions the curator, the planner and the workers would ask, and with what tool over Parquet; and what replaces ai-memory's search by meaning and its capture of sessions.
- **pi durable as the chat that drives `sf`, in herdr-app.** The curator and the foreman are the factory floor: pi runs each once per request or event (ADRs 0026 and 0032). A long-lived pi durable session sits above the floor, behind a chat in herdr-app, in place of the separate agent session the owner steers from today. It takes in work, dispatches it to the curator, relays the curator's questions to the owner and the owner's answers back, and learns about the project across requests in order to improve it. At the start it answers no question itself. Answering some alone, from what it has learned and from the owner's earlier decisions, is considered later, as trust in the system grows. To find out: which `sf` commands it may call alone and which stay the owner's, such as a merge of a protected path; what its memory holds, and how that sits beside the JSONL records above; how it proposes improvements to the project, as requests of its own or as suggestions to the owner; what a session that never ends costs on the API as its context grows; and how a process that stays up fits ADR 0025, which has no daemon.
- **Node's compile cache for every `churn` start.** Parked by the owner on 2026-12-28; request `e466795f` was stopped at a question and has no order. Measured on the Mac with Node 24.20.0, 20 starts of `churn factories --json` each: 166 ms plain, 98 ms with a warm `NODE_COMPILE_CACHE`. A floor test starts `churn` about ten times, and the cli package takes 438 s at the gate with eleven test files competing for twelve processors. To decide first: whether production `churn` honours an inherited cache location, since `churn attempt` and `churn check` run in a worker's terminal.
- **Rules and decisions as typed data, with the documents generated from it.** Parked by the owner on 2026-12-28, to be taken up as one piece of work: the rules registry and a new decision practice together. The request for the registry alone was removed before Hand in. Why: 85 ADRs of about 48,000 words, 35 still `proposed` while the code follows them, and 20 that replace another only in part. The catalogue took five reviews, because a model typed every entry, count and line citation by hand, and a landing in the middle moved the cited lines by up to 280.
  - What exists: `docs/rules-catalogue.md` with 185 rules and the defects D-01 to D-11, landed in `86280bf`. The request text for the registry is `.hc-reports/request-5-rules-registry.md`, and the curator's draft of it, in three slices, is `.hc-reports/draft-5-rules-registry.json`. Neither file is in Git.
  - Decided by the owner for the registry: the data in `docs/rules-registry/` as one JSON Lines file for each area, with JSON Schema files in `docs/rules-registry/schema/`; the fields `enforcingExport`, `provingTests`, `appliesWhen`, `replacesRuleIds` and `ownerAccepted`, with `layer` and `ruleIds`; the ADR index generated inside `docs/adr/README.md`. The data comes from the catalogue and the ADRs' header lines by a script; no model reads the ADR prose again.
  - To decide first. Each line gives the driver's proposal, which the owner has not answered:
    1. Record types: a rule and a decision. An old ADR becomes a decision record, computed from its header lines, with a pointer to its prose.
    2. The 85 old ADR files: move them to an archive folder marked as history, or delete them, since Git keeps them.
    3. The reasons of a new decision: three short fields in the record (the constraint that forced it, what was rejected, what it costs), and no prose file.
    4. Acceptance: the owner's merge is the acceptance, and `proposed` and `accepted` end for new decisions.
    5. The 35 old `proposed` ADRs: landing this work accepts the rules as they stand, with the open defects as exceptions.
    6. When a decision is required: a change to a rule record without a decision record fails the check.
    7. Rules that the catalogue lacks, such as package boundaries, naming and file formats: reported as a list now, and extracted later, one area at a time.
    8. How far the wording change reaches: the prompts under `.factory/`, `AGENTS.md` and `docs/ONBOARDING.md` now; the 96 comments in source files that name an ADR later. The curator's draft field `needs_adr` is the one place where it changes a stored shape.
  - Until it lands, a test order of the lane `rules-testing` puts its map from each entry to its test only in the worker's report.

## Not verified yet

These paths have run only in tests, or not at all. They are not a test plan: the owner does not try them one by one. Real work reaches each of them in time, and it is handled then.

If a work order blocks or behaves oddly, look here first. If the cause is one of these paths, fix what it shows and remove the entry. If the path simply worked, remove the entry. The evidence is the order's reason in the roster, and `wake.log` and `merge.log` under `<state>/orders/<slug>/`. `<state>` is the project's directory, or the top one for a repository that has not been moved.

- `sf move-state` has run only in tests.
- The tests in `memory.test.ts`, `wake.test.ts` and `waits.test.ts` of `@sf/sf` on a loaded machine. They used to fail there now and then. Their waits now end when the condition they wait for is met, but the files have not been run under load since that rework.
- A worker that calls a memory tool. Nine real work orders ran with the memory wired (ADR 0029), their sessions were captured, and no worker asked the memory anything.
- A worker when `ai-memory` is not on the path, or when the server is down for a whole attempt. A hook with the server down returned in 0.06 seconds in a test.
- The Reply button. A reply sent with `sf say` reopened a blocked order and the foreman acted on it.
- The "Direct (skip plan)" switch of the composer. Nine orders handed in from it were all recorded as not direct. The code passes `--direct` when the switch is on and turns it off after each hand-in. `sf order --direct` from the command line works: five orders skipped the plan.
- The dialog opening the roster after "Hand in", with the roster open and with it closed.
- The foreman with the real model on a failed check, on a task out of attempts, and on a worker's question. It has handled a reply to a blocked order and a failed merge.
- A second `merge_failed` event on one order, the cause `check`, and the cap. One real order met a conflict at its merge; a worker resolved the conflict commit and the order merged.
- A foreman's merge stopped by a protected path, and the owner's merge of that blocked order from the roster.
- Whether hc can show a real agent as stopped while it is only between two tool calls. Eight attempts ended correctly.
- A wrapper killed during a check, and a check that starts its own session and so escapes the group kill.
- pi with a real model error or a used-up allowance. A missing sign-in blocked the order with the reason `foreman failed: No API key found`, and a reply reopened it.
- R10: where Claude Code records folder trust when an account sets `CLAUDE_CONFIG_DIR`.
- R12: whether `${NAME}` is replaced in a file given by `--mcp-config`.
- The repository owner `SocialSystemsLabs` in `.factory/factory.yaml` is an assumption; there is no remote.
