# Owner console: the real Pi load check

This records one run of `churn console` in the installed Pi. The owner's delegated driver ran it and reported the results; the author of this file did not run it or see the screens.

## Run

- **Date:** 27 December, 18:06 UTC. The report gave no year.
- **Pi:** the report gave the version as "Pi 1.11.0".
- **Where:** this order's worktree.
- **Command:**

  ```sh
  cd packages/cli && node --import tsx --test --test-name-pattern="the real pi shows" test/owner-console-launch.test.ts
  ```

- **Result:** exit 0, one pass, zero failures, zero skips. The test took 27083.845625 ms; the whole run took 28058.538041 ms.

## Setup

A throwaway project on the personal side, with throwaway Churn state, config, hc session and agent directory. There was no sign-in.

## Seen

- **Startup:** the real TUI listed `extension.ts` and showed the throwaway project's startup floor for the personal side, with `waiting 0 · running 0 · asked 0`. It said that inference was off because there was no usable sign-in.
- **`/churn`:** it opened the keyboard menu with Refresh and Close.
- **Typed input:** it produced the no-inference warning.

No model request was made.

## Not checked

- Signed-in routing: no request went to a model, so the guarded providers were not exercised with a usable sign-in.
- The work route and its gateway.
- Reload and compaction.
- `/new`, `/resume` and `/fork`.
- Choosing Refresh in the menu.
- Narrow widths, resizing, and herdr-app.
