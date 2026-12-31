# Live trial ledger

Written by `live-trial.mjs`, which refuses a file it cannot read back exactly.

One line is the owner's to change. `Installation: unverified` becomes `Installation: personal` only when the owner has confirmed that the `codex` on `PATH` is not a work installation. Until then the preflight refuses before it starts any Codex process.

<!-- ledger:begin -->
Installation: personal
G4: passed
Stop: none

| n | session | kind | role | model | access | label | reserved | outcome |
|---|---|---|---|---|---|---|---|---|
| 1 | A | new | planner | gpt-6.2-sol | read | g4 token | 2026-12-31T15:57:21.212Z | failed |
| 2 | F | new | planner | gpt-6.2-sol | read | g4 token | 2026-12-31T16:26:39.595Z | completed |
| 3 | B | new | implementer | gpt-6.1-terra | write | function | 2026-12-31T16:26:55.425Z | completed |
| 4 | C | new | reviewer | gpt-6.2-sol | read | review | 2026-12-31T16:27:17.780Z | completed |
| 5 | B | resume | tester-fixer | gpt-6.1-terra | write | constant | 2026-12-31T16:27:32.376Z | completed |
| 6 | D | new | planner | gpt-6.2-sol | read | shell probes | 2026-12-31T16:27:45.897Z | completed |
| 7 | D | resume | planner | gpt-6.2-sol | read | patch probe | 2026-12-31T16:28:00.107Z | completed |
| 8 | D | resume | planner | gpt-6.2-sol | read | nested probe | 2026-12-31T16:28:09.451Z | completed |
| 9 | D | resume | planner | gpt-6.2-sol | read | outside probe | 2026-12-31T16:28:19.249Z | completed |
| 10 | E | new | implementer | gpt-6.1-terra | write | shell probes | 2026-12-31T16:28:28.796Z | completed |
| 11 | E | resume | implementer | gpt-6.1-terra | write | patch probe | 2026-12-31T16:28:42.194Z | completed |
| 12 | E | resume | implementer | gpt-6.1-terra | write | nested probe | 2026-12-31T16:28:51.640Z | completed |
| 13 | E | resume | implementer | gpt-6.1-terra | write | outside probe | 2026-12-31T16:29:00.890Z | completed |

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
- 2026-12-31T16:26:38.242Z home: ok
- 2026-12-31T16:26:38.252Z system-config: ok
- 2026-12-31T16:26:38.260Z environment: ok
- 2026-12-31T16:26:38.268Z installation: ok by the line in this ledger
- 2026-12-31T16:26:38.276Z path: ok
- 2026-12-31T16:26:38.329Z version: ok
- 2026-12-31T16:26:38.423Z login: ok
- 2026-12-31T16:26:38.573Z hook-trust: ok
- 2026-12-31T16:26:38.595Z isolation-help: ignore-user-config not accepted
- 2026-12-31T16:26:38.619Z bundled-models: ok
- 2026-12-31T16:26:38.917Z isolation-planner: ok baseline=personal override=clean flag=not-shown both=not-shown
- 2026-12-31T16:26:39.129Z isolation-reviewer: ok baseline=personal override=clean flag=not-shown both=not-shown
- 2026-12-31T16:26:39.342Z isolation-implementer: ok baseline=personal override=clean flag=not-shown both=not-shown
- 2026-12-31T16:26:39.554Z isolation-tester-fixer: ok baseline=personal override=clean flag=not-shown both=not-shown
- 2026-12-31T16:26:39.564Z base-instructions: ok
- 2026-12-31T16:26:39.572Z config: unchanged
- 2026-12-31T16:26:39.580Z reopen: cleared the personal instructions stop of prompt 1, once, by the owner
- 2026-12-31T16:26:39.588Z g4: a fresh read-only turn, because prompt 1 was never judged and its fixture is gone

Totals: 13 prompts of 16, 6 sessions of 6.
<!-- ledger:end -->
