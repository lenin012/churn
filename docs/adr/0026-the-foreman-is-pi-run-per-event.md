# 0026: The foreman is pi, run once per event, acting only through our tools

- Status: accepted
- Date: 2026-12-25
- Supersedes: nothing. It fills in [0025](0025-no-daemon-tables-events-herdr-app.md) and replaces the ids and labels of [0024](0024-terminals-are-found-by-labels.md).
- Affected by [0053](0053-a-tester-fixer-finishes-a-feature.md) (proposed).
- **Memory** superseded in part by [0135](0135-start-each-foreman-wake-with-a-fresh-session.md) (proposed).

## Context

ADR 0025 left the dispatcher as a function with no judgment. The owner wants a brain behind the dispatches and does not want to do them by hand. Three ways to give it one were tried, each with a spike in `spikes/`:

| Tried | Result |
|---|---|
| pi-durable, woken per event (`pi-durable-wake`) | Durable under kills and races. But a parked tool call keeps its conversation busy, so a foreman cannot hear the owner while an attempt runs. It also needs a host, a spool, and a lock of ours, and allows one writer. |
| agy in print mode (`agy-foreman`) | Returns a schema-checked decision from an agent whose only tool is `finish`. But a run can exit 0 with no decision, the owner's settings always load, and every run leaves files in the owner's home. |
| pi in print mode with our extension (`pi-foreman`) | The model had our three tools and nothing else; the tools wrote SQLite; a session file per work order kept memory in our folder. pi itself adds 0.2 seconds per run. |

The first two real workers (slice one) also showed that a worker cannot be relied on to run a command to report: its own permission rules refused it.

## Decision

**The foreman is the role with `workerRole: foreman`, run by pi in print mode, once per event.** An event is an owner's input or the end of an attempt. A run reads the event, lets the model act, and exits.

**The model acts only through tools in our pi extension.** Those tools are the only writers to the tables besides the wrapper. A tool checks its own rule in code: `merge` refuses unless every required proof holds for the head commit. The foreman has no file, shell, or network tool.

**pi loads only what the role declares.** The launch passes every flag that switches off discovery (extensions, built-in tools, MCP, skills, prompt templates, themes, context files, project files), names the extension and the tools, and passes a short list of environment variables. A test must plant canary files and fail if any of them reaches the model.

**What pi does not do, our code does.**

- Every event has an id. A tool's row is unique on the event id. Before the model is asked, an event whose row exists is settled from the row.
- One wake at a time per work order, by a lock that a killed process cannot leave behind.
- A run counts as failed unless its last message has a normal stop reason, whatever the exit code.
- A tool writes its row and commits. The worker is started from the row, never from inside the transaction.

**Memory.** Each work order has one pi session file under the state directory. The tables are the truth; a session and its compaction summaries are not.

**Workers report by stopping.** The wrapper ends an attempt when hc says the agent stopped working, when the agent exits, or at the minutes limit. The agent's last message is the report, and its last line `OUTCOME: <word>` is the outcome.

**Ids and labels.**

| Thing | Id |
|---|---|
| Work order | a slug the owner or foreman gives, unique per repository |
| Branch | `sf/<order>` |
| Attempt | `<order>/<role>/<n>` |
| Run directory | `<state>/orders/<order>/attempts/<role>-<n>/` |

Every terminal carries `sf.state`, `sf.factory`, `sf.repo`, `sf.order`, `sf.role`, `sf.attempt`, `sf.branch`, `sf.title`, `sf.started`, `sf.minutes`, and `sf.result`. Every lookup filters on `sf.state`.

**agy is the candidate for the reviewer**, as a second model family that returns one checked verdict. That is decided when the reviewer is built.

## Consequences

- The foreman's provider is a per-factory setting. The only sign-in on this machine is a Google AI Ultra plan, which ends after 7 days and whose terms let Google review prompts. An API key removes both limits and costs money per decision.
- Isolation depends on eleven pi flags. A new pi release can add a source no flag covers, so the canary test must run when pi is updated.
- A decision takes 2 to 5 seconds. Nothing in the funnel can assume it is instant.
- pi-durable is not used. `spikes/pi-durable` and `spikes/pi-durable-wake` stay as the evidence.
- The foreman can still ask a worker to do anything a worker's role allows. The limit is on the foreman, not on what it asks for.
