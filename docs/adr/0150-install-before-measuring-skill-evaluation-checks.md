# 0150: A skill evaluation installs before it measures checks, and records why a check did not run

- Status: proposed
- Date: 2027-01-01

## Context

An evaluation runs the scenario's checks in each trial's checkout after the worker ends ([ADR 0141](0141-skill-evaluation.md)). The checkout is fresh, so it has no installed dependencies unless the worker installed them. A check that needs them then fails or passes by what the worker happened to do, and the difference between the two arms measures that instead of the work.

## Decision

Where the factory declares a factory-wide check `install`, an evaluation runs it once in each measured checkout before any other check of the scenario, also when the worker has already installed. The declaration is taken from the trusted factory before the first trial. It runs with the environment that its own `inheritEnv` allows. A scenario that names `install` takes that run as its verdict. A scenario with no checks installs nothing.

If the run does not pass, no other check runs. Each of the scenario's checks is `unknown`, and an optional field `reason` beside the verdict in the trial ledger holds one of these fixed texts, never command output: "install failed", "install timed out", "install changed tracked files", "install could not start". The assessment shows such a check as not run, with the reason.

Without a declared `install`, an evaluation behaves as before. Records without `reason` stay valid, and scoring does not change.

This supplements ADR 0141, whose safeguards stay as they are.

## Consequences

The arms are measured on the same prepared checkout, and a failure to prepare it is not taken for a result of the work. It costs one install for each measured checkout.

## Alternatives considered

- A new verdict value for a check that did not run: existing readers of the ledger and the assessment would have to learn it, while `unknown` already means that nothing was measured.
- Trusting the worker's own install: the worker may not install, or may install something else, so the arms would not be comparable.
