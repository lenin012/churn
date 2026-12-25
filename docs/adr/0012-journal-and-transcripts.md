# 0012: One journal per work item, plus pointers to agent transcripts

- Status: accepted
- Date: 2026-12-25

## Context

The owner wants "a local transcript logging mechanism that can showcase where the agents are driving toward". Claude Code already writes a full session file at `~/.claude/projects/<folder>/<session-id>.jsonl`, and `--session-id` makes its name known in advance. On this machine the folder is the working directory with `/` and `.` replaced by `-`.

## Decision

Each work item has a directory:

```text
items/<item>/events.jsonl                    the journal
items/<item>/runs/<stage>-<attempt>/         brief.md, result.json, rendered agent files
items/<item>/checks/<n>-<check>.log          check output
```

The daemon appends to the journal: status changes, run starts and ends, worker status, check results, gate questions and answers, messages, merges. Each event has a `key` built from stable ids. A replayed step may write an event twice, and readers drop repeated keys.

The agent's own transcript is not copied. The run stores its path. The adapter reads that file and returns the worker's **direction**: its latest todo list, its last message, and its recent tool calls. The UI shows this beside the timeline.

The journal is a record, not a source of state. If it is deleted, the work item still runs.

## Consequences

- One file tells the story of a work item, across all its runs.
- The transcript format is not documented. A parser failure must hide the direction panel, and nothing else.
- Claude Code removes old session files on its own schedule. Copying them at item close is a later option.
- Prompts and code are stored in plain text under the owner's state directory, with mode 0700.

## Alternatives considered

- **One journal per run.** A story split over many files, joined again by every reader.
- **Record the terminal screen, as OpenRig does.** Works for any agent, but gives screen text, not tool calls.
- **OpenTelemetry export.** Useful with a collector; one owner has none. Field names can be mapped later.
