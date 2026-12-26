# 0047: The project driver runs in a kept hc terminal

- Status: accepted
- Date: 2026-12-26
- Supersedes: decision 7 of [0035](0035-one-long-lived-driver-per-project.md), and nothing else in it. It settles follow-up (f). The other decisions stand, including that every `sf` command works when no driver runs.

## Context

[ADR 0035](0035-one-long-lived-driver-per-project.md) allows one driver per project but chooses nothing to keep it running, and limits its model to two Anthropic models. The driver is long-lived and reads the owner's words. `spikes/pi-driver` shows the parts on pi 1.11.0.

## Decision

**Lifecycle.** `sf driver start`, `sf driver stop` and `sf driver status` act on one repository's project.

- `start` must run the driver in an hc terminal started with `--keep`, visible in herdr-app, so it comes back after a crash or reboot. `stop` also ends that recovery until the owner starts the driver again.
- There must be one writer per project state directory, held by a lock. Its durable database lives there, beside the factory's records.
- The terminal is found by its labels ([0024](0024-terminals-are-found-by-labels.md)). Workers and checks still start without `--keep`.
- [0008](0008-hc-starts-every-process.md) and [0018](0018-one-launch-per-message.md) record that a kept Claude Code terminal came back as a plain shell. The lifecycle change must prove that a restored terminal runs the driver. `status` must go by the driver's lock, not by the terminal being there.
- The hc driver's contract may later need an option to keep a terminal, for the driver only.

**Model.** `.factory/workers/driver/worker.md` must name it. Code has no default, and a start that needs the model must report a missing one. The choice is not limited to Anthropic. This repository uses `openai-codex/gpt-6.3-astra` on the Codex login: the long-lived driver reads the owner's words, so it must not use a quick model. The driver is not a worker or a blueprint stage.

**Model turns.** Only these inputs start one:

| Input | The turn |
|---|---|
| The owner's chat | Replies. Its only action is a keyed `sf curate new`, with the origin of [0046](0046-external-requests-wait-for-hand-in.md). |
| Work newly blocked | Judges what to do. |
| Work newly found stuck | Judges what to do. Code guards the wake and bounds the retries. |

Each new blockage or stuck finding gets one turn. Finishing an interrupted turn, or compacting within a turn, is not a new input. Everything else bypasses the model, including attempts starting and ending, merges, questions and drafts, which are relayed word for word as factory text.

**Approvals.** Answer, "Hand in" and merge belong to the owner. An explicit Answer or "Hand in" goes to `sf` without a model. The model has no tool for these, for merging, for `sf say` or for `sf release`. The driver never merges.

**Packages.** The driver and its private bridge endpoint live in `packages/sf`. That package alone may import `@earendil-works/pi-durable` and what hosts it: `@earendil-works/chord`, `@earendil-works/pi-ai`, `@earendil-works/pi-schema`, and `@earendil-works/pi-coding-agent` for sign-in, pinned as [0003](0003-typescript-node-npm-workspaces.md) requires. This adds no import between workspace packages. Production code must not import `spikes/pi-driver`. Carbon desk is a client on the user's machine: it must not read the database or host the model.

## Consequences

The owner sees the driver in herdr-app and needs no second supervisor. The costs:

- Recovery depends on how hc restores a kept terminal.
- Adding or upgrading the dependencies, and adding the role file, change protected paths. The dependency manifests must change in one later slice that the owner merges.
- pi upgrades now reach a shipped package, not only spikes.
- A repository with no driver role gets no model until the owner names one.

## Alternatives considered

- **A launchd LaunchAgent.** It runs outside herdr-app, where the owner cannot see it, and is a second thing that starts processes.
- **A short driver on each event.** It keeps no live conversation for the owner's chat, and needs wakes to run the idle check.
- **A model turn on every event.** It costs a call for events that need no judgment, and lets a model reword what must be relayed exactly.
- **A separate driver package.** It needs new import edges to `sf`'s commands and records, with nothing else using it.
- **A default model in code.** The repository would not say which model reads the owner's words.
