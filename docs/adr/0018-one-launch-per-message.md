# 0018: Every message that starts a turn starts a terminal; hc types only into a working agent

- Status: superseded by [0025](0025-no-daemon-tables-events-herdr-app.md)
- Date: 2026-12-25
- Supersedes: [0008](0008-hc-starts-every-process.md)

## Context

ADR 0008 let the daemon type later messages into a live session, and took `idle` or `done` with a higher `turn` as the end of a turn. Spike S3 showed that both are unsafe with Claude Code 2.1.358:

- Some dialogs do not show as `blocked`. "Teach auto mode about your environment?" appears while hc says `done`. Text sent then goes into the dialog.
- `turn` also rises on `blocked`. A rejected prompt then gives `idle`: the turn was interrupted, not finished.
- `--keep` brings Claude Code back as a plain shell.
- `--resume <session-id>` with the same flags continues the conversation in a new terminal.

hc's `terminal.send` can refuse to type unless the program's status is `working`.

## Decision

**hc starts every worker and check,** through `terminal.run` on one `hc connect` child. A second child carries `events.subscribe`. Every terminal starts with `no_parent`, `no_notify`, a name, labels (ADR 0005), and an explicit `cwd` and `env`. It starts without `keep`. After that, the daemon uses only the terminal's address. It records how a terminal ended before removing it.

**One launch, one message.** Workers are interactive sessions, never print mode. The daemon passes each message that starts a turn as a launch argument: the first message, the feedback for another attempt, the reminder to report, and "continue" after a pause or a loss. For all but the first launch of a session, it adds the agent's resume flag. Each launch of a run has a number, kept in the label `sf.launch`; the daemon never starts the same number twice.

**The terminal ends with the run.** When a run ends, the daemon ends the worker's terminal and waits until it is gone. Only then does it commit and start checks.

**Typing.** The daemon types only a steering message, and only with hc's condition that the status is `working`. Otherwise the message is refused and the thread says so. Keys are sent only when the owner chose them after seeing the screen.

**A run is finished** when the status is `done`, `turn` is above 0, and the run's `result.json` exists. **A run needs the owner** when the status is `blocked` or `error`, when it is `idle` with `turn` above 0, or when no turn has started 30 seconds after launch. The room then shows the screen. The daemon does not interpret the screen. **A check has ended** at the `finished` event, and only exit code 0 passes.

## Consequences

- No message can answer a dialog, and a crash cannot deliver one twice. ADR 0016's case of a run delivered twice no longer arises.
- Nothing edits the worktree while checks run.
- Each new attempt costs a start of the agent. The conversation is kept.
- `hc attach` works while a run is in progress. Between runs, the last screen can only be read.
- An owner who presses esc in a worker's terminal and types there is not disturbed; the run finishes when the worker reports.

## Alternatives considered

- **Read the screen before typing.** It must know every dialog, and new versions add dialogs.
- **Keep the session open and type when `done`.** A dialog can hide behind `done` (S3).
- **`--keep`.** It gives a shell, and recovery would have two owners.
- **One `hc` CLI call per action.** It cannot pass `env`, and its list output has no labels (S2).
