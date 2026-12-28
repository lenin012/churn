# Owner console: the real Pi load check

This records two runs of `churn console` in the installed Pi, both by the test `the real pi shows the floor and /churn`. The first was of an early version, the second of the finished one.

## Second run: the finished console

- **When and what:** 27 December 2026, Pi 1.11.0 (Pi's own header shows `v1.11.0`), in this order's worktree with the review's fixes. The tester-fixer ran it with `churn check test` and read the screens.
- **Proof that it was not skipped:** the check's log does not tell a skipped test from a passed one. So the test passed once as it is, and was then run once more with a temporary failure as its last step, which printed the screens below. That failure was the only one, and it was removed.
- **Setup:** as for the first run, below.
- **Startup:** the TUI listed `extension.ts`, and the widget showed the project, the personal side, that inference was off with the reason, and `waiting 0 · running 0 · asked 0`.
- **`/churn`:** the menu had `History`, `New request`, `Refresh` and `Close`. Escape closed it.
- **Typed input:** it gave the no-inference warning, and no session file held a message of an assistant.

The floor was empty, so no request, order or notice was shown, and no menu entry was chosen.

## First run: an early version

The owner's delegated driver ran it and reported the results; the author of this section did not run it or see the screens.

- **Date:** 27 December, 18:06 UTC. The report gave no year.
- **Pi:** the report gave the version as "Pi 1.11.0".
- **Where:** this order's worktree.
- **Command:**

  ```sh
  cd packages/cli && node --import tsx --test --test-name-pattern="the real pi shows" test/integration/owner-console-launch.test.ts
  ```

- **Result:** exit 0, one pass, zero failures, zero skips. The test took 27083.845625 ms; the whole run took 28058.538041 ms.

### Setup

A throwaway project on the personal side, with throwaway Churn state, config, hc session and agent directory. There was no sign-in.

### Seen

- **Startup:** the real TUI listed `extension.ts` and showed the throwaway project's startup floor for the personal side, with `waiting 0 · running 0 · asked 0`. It said that inference was off because there was no usable sign-in.
- **`/churn`:** it opened the keyboard menu with Refresh and Close.
- **Typed input:** it produced the no-inference warning.

No model request was made.

## Not checked

By neither run:

- Signed-in routing: no request went to a model, so the guarded providers were not exercised with a usable sign-in.
- The work route and its gateway.
- Reload and compaction.
- `/new`, `/resume` and `/fork`.
- Choosing any entry of the menu, `History` and `New request` included.
- Requests, orders and notices on the screen, the briefing and `churn_evidence`.
- Narrow widths, resizing, and herdr-app.
