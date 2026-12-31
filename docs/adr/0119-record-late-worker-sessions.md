# 0119: A late-bound start records the session that its agent announces

- Status: proposed
- Date: 2026-12-31
- Supersedes: nothing. It supplements [0012](0012-journal-and-transcripts.md), [0063](0063-one-plan-and-warm-implementers-for-a-feature.md), [0090](0090-end-reported-attempts-without-hc-status.md) and [0118](0118-stage-codex-worker-rollout.md).

## Context

A launch chooses the session ID today, and the adapter knows the transcript path before the agent starts. A Codex worker's session ID and transcript path are known only after the start ([ADR 0118](0118-stage-codex-worker-rollout.md), "Future boundary"). The attempt must still keep the exact session, so that usage, timing and recovery read the right transcript.

## Decision

**Opt-in.** An adapter that has `announcedSession(line)` is late-bound. Its `prepare` gets no session ID. Its wrapper pipes the agent's stdout and echoes it; stdin and stderr stay inherited. Other adapters are unchanged.

**Announcement.** Only a whole line ended by a newline can announce. The first valid one wins, and later ones are ignored.

**Shape.** The attempt row gets a nullable `transcript_path`. `attempt.json` gets `lateSession: true` at the launch, and `sessionId` and `transcriptPath` once announced. All of these are written only for a late-bound start. Nothing is backfilled, and other records do not change.

**Write order.** `attempt.json` must be replaced atomically first, then one guarded update sets the row's pair, and only then is the line forwarded.

**Recovery.** `attempt.json` is the recovery record. Reconcile must complete the row from exactly that pair before it settles the attempt. Nothing searches by worktree or guesses a path.

**No announcement.** There is no pair, and the attempt ends as not started, as today. If the wrapper dies before any announcement, the attempt is `lost`, as today. An attempt that the owner stopped, and whose wrapper died between the two writes, keeps the pair only in its file.

**Deferred.** A late-bound start is never resumed. The Codex adapter, its path rule, closed stdin and the replacement of [ADR 0019](0019-roles-render-to-isolated-launches.md) stay deferred, as ADR 0118 says.

## Consequences

- A session that is known only after the start is recorded exactly, also after a crash between the two writes.
- The agent's stdout is no longer a terminal.
- A line without a newline is held back until the announcement.
- The schema version rises, so a rollback needs its backup ([ADR 0082](0082-installations-run-owner-selected-releases.md)).

## Alternatives considered

- **Finding the file by folder after the exit.** It can take another session in the worktree.
- **Writing the row first.** A crash would leave the readers of `attempt.json` without the path.
