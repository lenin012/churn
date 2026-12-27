# Owner console: verification

How to check `churn console` by hand, and what has been seen so far. A cell is filled only from a recorded observation. Everything else is **not verified**. No latency target is set.

## What has been observed

One run, recorded in [the real Pi load check](owner-console-pi-load.md): the installed Pi 1.11.0, on the personal side, in throwaway directories and an hc session, with no sign-in. The owner's delegated driver ran it and reported it.

- The TUI listed `extension.ts` and showed the startup floor, `waiting 0 · running 0 · asked 0`, and that inference was off.
- `/churn` opened the keyboard menu with Refresh and Close.
- Typed input gave the no-inference warning.
- No model request was made.

**That run was of an early version** (slice s3). The requests menu, notices, widget re-wrapping, briefing, `churn_evidence` and History did not exist yet. It was not an end-to-end walkthrough. The test's duration is not a startup time.

## Procedure

Use only throwaway projects and synthetic text. Put no real request, credential or private path in this file.

1. **Make throwaway places.** Set these in every terminal that you use, the console's included:
   ```sh
   export VERIFY="$(mktemp -d)"
   export CHURN_STATE_DIR="$VERIFY/state"
   export CHURN_CONFIG_DIR="$VERIFY/config"
   export HC_SESSION=churn-console-verify
   export CHURN_HOME=~/path/to/this/checkout
   churn() { node "$CHURN_HOME/packages/cli/src/main.ts" "$@"; }
   ```
2. **Run a controlled provider.** Use a local server that speaks the Anthropic Messages API, answers with synthetic text and logs each request. This repository ships none. A work route can point at it: a personal route cannot.
3. **Write the config** in `$CHURN_CONFIG_DIR/config.yaml`, as in [the gateway example](ONBOARDING.md#work-installations-the-model-gateway), with the local server's address, a made-up token from a secret, a `trees:` entry for `$VERIFY` and a `factories:` entry for the project. Put the matching `models.json` in a `piSignInDir` under `$VERIFY`.
4. **Make a project** under `$VERIFY`: a git repository with a `.factory/` of its own, copied from the [starter](../packages/cli/assets/starter-factory/), with its own `x-churn.id` and `x-churn.account` and `anthropic/<model>` for the curator, foreman and lead. Commit it. `churn driver-floor --repo <project> --json` must succeed.
5. **Open the console** with `churn console <project>` in a terminal of the test hc session, and go through the table. Repeat in herdr-app. If herdr-app cannot be pointed at the test session, leave its column not verified.
6. **Count model calls** from the provider's log. Keep the console's own turns apart from the curator's and the workers' calls.
7. **Clean up:** quit Pi, end the test session's terminals and delete `$VERIFY`.

For each result, record the date, the Pi version, the Churn commit and what was seen.

## Walkthrough

| Check | How | Real hc | herdr-app |
|---|---|---|---|
| Narrow split | At about 40 columns, open the console and `/churn`. No line overflows. | not verified | not verified |
| Resize | Widen and narrow the terminal. The widget wraps again. | not verified | not verified |
| Keyboard intake | Submit a request with New request, answer a question and hand in, with the keyboard only. | not verified | not verified |
| Long draft | Open a long draft. Scroll to the end and back. | not verified | not verified |
| Detach and reattach | Detach, cause an event, reattach. The floor is current and no notice repeats. | not verified | not verified |
| Fresh terminal | Open a second console. It shows the same open items. | not verified | not verified |
| Clean exit | Quit Pi. The terminal is restored and no console process is left. | not verified | not verified |

## Timings and calls

Measure the console's part apart from Churn's own time and from the calls that happen downstream.

| Measure | Console, in real hc | Console, in herdr-app | Churn's own time | Downstream model calls |
|---|---|---|---|---|
| Startup to usable floor | not verified | not verified | not verified: time `churn driver-floor --details` | not verified |
| Submit to request id | not verified | not verified | not verified: time `churn curate new` | not verified: the curator's |
| Event to visible update | not verified | not verified | not verified | not verified |
| Driver inference count | none in [the load check](owner-console-pi-load.md), with inference off and the early version; not verified signed in or now | not verified | not applicable | not verified: count curator and workers apart |

## Also not verified

As [the load check](owner-console-pi-load.md#not-checked) lists: signed-in routing, the work route, reload and compaction, `/new`, `/resume` and `/fork`, and narrow widths. Of the later additions, nothing has been loaded in real Pi: the requests menu, notices, briefing, `churn_evidence` and History.
