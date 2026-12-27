# 0068: An installation with a side admits only registered repositories in its trees

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing; it replaces parts of [0022](0022-launch-sets-the-login-and-marks-the-worker.md), and the rest stays.
- Related: [0044](0044-a-key-makes-a-command-run-once.md), [0061](0061-bootstrap-a-factory-from-a-static-starter.md)
- Changed in part by: [0071](0071-work-installations-use-the-model-gateway.md) (proposed)

## Context

The owner may run one personal and one work installation of the same code. Under ADR 0022, outside all trees any account may run, and a repository's own `factory.yaml` names the account. pi uses whatever sign-in is under `$HOME`, and a worker inherits variables that reach the other side (`spikes/project-home/REPORT.md`, Answer 5).

## Decision

**An installation declares its side only in user config,** as `side: work` or `side: personal`. A repository cannot declare or infer it. Without a side, nothing below applies, except the pinned `HC_SESSION`.

**A repository is admitted only when it is registered and its account may run in it.** Registration is by the canonical main checkout, in `factories`. On a declared side, everything outside all trees is denied; no `/` entry is stored for it. Onboarding is the one exception to prior registration.

**The account selects the pi sign-in,** as `piSignInDir`. A pi run whose account names none does not start.

**An agent does not inherit `PI_CODING_AGENT_DIR`, `GH_TOKEN`, or `SSH_AUTH_SOCK`.** The installed `churn` command pins `HC_SESSION`, on every installation.

**Admission comes before new effects.** It reads only the account from `factory.yaml`, because loading the definition runs `wt`, which may write to the repository's git config. A keyed repeat is judged by the repository of its saved result; the matching and transactions of ADR 0044 stay.

- If `config.yaml` cannot be read, the side is unknown and nothing is admitted.
- A refusal is one line.
- The warning that no side is declared prints after a command succeeds.
- What has ended is still settled for a refused repository, so that a dead attempt does not keep a worker's place. Only starts and wakes are withheld.
- A refused order cannot be held or cancelled. The owner registers the checkout again, or ends the terminal with `hc kill`.

## Consequences

- A repository cloned or copied outside the side's trees, or never registered, gets no run.
- A tree must hold the parent folder of its repositories, because worktrees are made beside the checkout.
- The owner cannot stop a refused order through `churn`.
- This guards against mistakes and is not isolation. A copy placed in a tree is admitted, a sign-in folder can hold either side's login, and a process can read the owner's files. Separate machines or users give isolation.

## Alternatives considered

- **A `/` tree that allows nothing.** It needs no code, but nothing shows that an installation forgot it.
- **Infer the side from the remote address or the path.** Anyone with the clone can change the first, and a copy defeats the second.
- **Declare the side in `.factory/`.** The repository would then choose its own guard.
