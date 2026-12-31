# Live trial ledger

Written by `live-trial.mjs`, which refuses a file it cannot read back exactly.

One line is the owner's to change. `Installation: unverified` becomes `Installation: personal` only when the owner has confirmed that the `codex` on `PATH` is not a work installation. Until then the preflight refuses before it starts any Codex process.

<!-- ledger:begin -->
Installation: personal
G4: pending
Stop: personal instructions

| n | session | kind | role | model | access | label | reserved | outcome |
|---|---|---|---|---|---|---|---|---|
| 1 | A | new | planner | gpt-6.2-sol | read | g4 token | 2026-12-31T15:57:21.212Z | failed |

Preflight:
- 2026-12-31T15:39:46.664Z home: ok
- 2026-12-31T15:39:46.675Z system-config: ok
- 2026-12-31T15:39:46.684Z environment: ok
- 2026-12-31T15:39:46.691Z installation: not established
- 2026-12-31T15:57:19.803Z home: ok
- 2026-12-31T15:57:19.813Z system-config: ok
- 2026-12-31T15:57:19.820Z environment: ok
- 2026-12-31T15:57:19.828Z installation: ok by the line in this ledger
- 2026-12-31T15:57:19.835Z path: ok
- 2026-12-31T15:57:19.891Z version: ok
- 2026-12-31T15:57:19.993Z login: ok
- 2026-12-31T15:57:20.158Z hook-trust: ok
- 2026-12-31T15:57:20.179Z isolation-help: ignore-user-config not accepted
- 2026-12-31T15:57:20.205Z bundled-models: ok
- 2026-12-31T15:57:20.533Z isolation-planner: ok baseline=personal override=clean flag=not-shown both=not-shown
- 2026-12-31T15:57:20.751Z isolation-reviewer: ok baseline=personal override=clean flag=not-shown both=not-shown
- 2026-12-31T15:57:20.977Z isolation-implementer: ok baseline=personal override=clean flag=not-shown both=not-shown
- 2026-12-31T15:57:21.196Z isolation-tester-fixer: ok baseline=personal override=clean flag=not-shown both=not-shown
- 2026-12-31T15:57:21.203Z config: unchanged

Totals: 1 prompts of 16, 1 sessions of 6.
<!-- ledger:end -->
