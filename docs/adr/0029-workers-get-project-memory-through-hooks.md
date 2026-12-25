# 0029: Workers get project memory from ai-memory, wired through the spec's hooks, and it only advises

- Status: accepted
- Date: 2026-12-25
- Supersedes: nothing. It turns on one feature that [0004](0004-open-factory-spec.md) left unsupported: `hooks`, for the `claude-code` format.

## Context

Every worker starts knowing nothing of earlier work orders. In the fifth real order the planner made 25 reads and the two implementers 14 and 12 before working, and each session loaded about 110,000 tokens. All but one of the calls the permission rules refused were a worker reading several files at once to learn the repository.

The owner wants a project memory, and wants it on factory workers only: no hook in their own agent configuration.

A spike ran ai-memory 3.8.2 against Claude Code started with the flags the factory uses:

- A worker already ignores the user's configuration (`--setting-sources ""`, `--strict-mcp-config`), so the wiring must come from the files the factory writes for each attempt.
- Hooks in the attempt's settings file captured the session. A session in the same folder without them was not captured.
- In allowlist mode a repository without `.ai-memory.toml` sent nothing.
- Without a model provider the capture records prompts and tool names, not what was learned. A page written on purpose was recalled by a later session.
- The wiring cost about 2,400 tokens a session and 0.07 seconds a tool call. Twenty parallel sessions sent 800 events in 7 seconds and all were stored.

## Decision

**The memory is ai-memory, one server for the machine, run by the owner as a login service.** The factory neither starts nor stops it. If the server is down, a worker runs without memory.

**A repository opts in with a committed `.ai-memory.toml`.** The machine runs in allowlist mode, so a repository without the file is never captured. The file names the workspace and the project, turns off session handoffs and the cross-project profile, and turns on the brief at session start.

**Workers are wired through `.factory/`, and through nothing else:**

- a hook source in the spec's `hooks` field, whose folder holds the hook commands;
- an MCP server entry for the bridge;
- permission rules that allow three tools: `memory_query`, `memory_read_page`, `memory_recent`.

**The runtime supports `hooks` for one format.** A hook source names a format and a folder under the repository root. For `claude-code` the folder holds `hooks.json`, in the form Claude Code reads. The file's content is read into the definition, so it is hashed with the rest. The adapter writes each role's hook sources, in order, into the attempt's settings file. These are errors: another format, a hook source on a role whose harness is not Claude Code, `strict: true`, `onAsk: fail_run`, `repository`, and `allowDeferred`.

**Workers read the memory. Only the factory and the owner write it.**

**The memory advises.** A rule lives in the repository: `AGENTS.md`, an ADR, or `.factory/`. A page grants no permission and changes no check.

## Consequences

- Two attempts from the same commit can start with different briefs, because the memory changes between them.
- Until the factory writes pages, the memory holds session records only, and those say little. Writing the record of each work order is the next slice.
- The foreman is not wired. ai-memory's integrations for pi and Antigravity write to the user's configuration, which the owner ruled out.
- A machine needs `ai-memory` on the path of its hc terminals. What a worker does when the command is missing is not verified.
- The hook mechanism is general. A later limit that a permission rule cannot express can be a hook source.
- Every factory on the machine shares one data folder. The workspace name keeps personal and work projects apart; no work repository has a marker.
- `.ai-memory.toml` is a protected path.

## Alternatives considered

- **`ai-memory setup`.** It writes hooks into the user's agent configuration, so every session on the machine is captured, the owner's work sessions among them.
- **Hook commands written by the adapter.** It lost because the commands would be invisible in `.factory/`, and a second hook would need a second code change.
- **Notes in the repository only.** They stay, for rules. For what a run learned they lost: each lesson would need a commit and a merge.
- **A server started on demand.** ai-memory allows one server for a data folder, and several factories would race to start it.
