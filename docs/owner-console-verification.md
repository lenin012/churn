# Owner console: verification

How to check `churn console` by hand, and what has been seen so far. A cell is filled only from a recorded observation. Everything else is **not verified**. No latency target is set.

## What has been observed

Two runs of one test, recorded in [the real Pi load check](owner-console-pi-load.md): the installed Pi 1.11.0, on the personal side, in throwaway directories and an hc session, with no sign-in. The first was of an early version (slice s3), and the second of the finished console.

- The TUI listed `extension.ts` and showed the startup floor, `waiting 0 · running 0 · asked 0`, and that inference was off.
- `/churn` opened the keyboard menu with Refresh and Close, and in the second run also with History and New request.
- Typed input gave the no-inference warning.
- No answer of a model was seen.

**The floor was empty and no menu entry was chosen.** It was not an end-to-end walkthrough. The test's duration is not a startup time.

## Smoke test with the real Pi

Three tests in `packages/cli/test/integration/owner-console-launch.test.ts`, whose names start with `the real pi opens a personal console`, `the real pi reads, and applies` and `the real pi sends nothing to an unapproved model`, launch `churn console` in a test hc session and press keys in it. They need `hc` and `pi` on the `PATH`, and a `pi` whose catalog has `openai-codex/gpt-6.3-astra`, `gpt-6.2-sol` and `gpt-6-luna`. **Without `pi` they are skipped, and a skipped test proves nothing:** check that `pi --version` works where they run.

- **Personal**, with a made-up sign-in and no prompt: the console opens on Astra, `/model` selects Sol, and an unapproved model gives the refusal.
- **Work, direct edit**, against a local Anthropic server with scripted replies: the tools of the request, a scripted read, scripted `bash` and `write` calls that change nothing, a direct edit that Cancel drops and one that is applied, and a New request that is left.
- **Work, route**, against the same kind of server: no request on an unapproved model. Then, after `--continue`: the default model, again no request on an unapproved model, and no request to either server once the console's `models.json` leads to a second one.

**They cannot show** live access to Astra or Sol, or that your account may use them, a real sign-in or its refresh, a real gateway, a real model's use of the tools, or herdr-app.

| Result | Real hc |
|---|---|
| Personal smoke test | passed on 2026-12-27, Pi 1.11.0, Git tree `e06ca4e` |
| Work smoke tests, direct edit and route | both passed in the same run |
| Live Astra access | not verified |
| Live Sol access | not verified |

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
| Driver inference count | none seen in [the load check](owner-console-pi-load.md), with inference off; not verified signed in | not verified | not applicable | not verified: count curator and workers apart |

## Also not verified

As [the load check](owner-console-pi-load.md#not-checked) lists, beyond what the smoke tests show: signed-in routing, the work route with a real gateway, reload and compaction, `/new`, `/resume` and `/fork`, and narrow widths. The finished extension loads in real Pi, but these have not been seen at work there: the menu's requests and orders, submitting, answering and handing in, notices, the briefing, `churn_evidence` and the History view. Tests with a stand-in for Pi cover them.
