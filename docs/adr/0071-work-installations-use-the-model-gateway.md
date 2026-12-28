# 0071: A work installation starts models only through the account's gateway

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing; it replaces parts of [0022](0022-launch-sets-the-login-and-marks-the-worker.md) and [0068](0068-admit-repositories-by-installation-side.md), and the rest stays.
- Related: [0019](0019-roles-render-to-isolated-launches.md), [0059](0059-admit-workers-by-subscription-allowance.md), [0060](0060-allowance-ended-attempts-are-not-charged.md), [0061](0061-bootstrap-a-factory-from-a-static-starter.md), [0068](0068-admit-repositories-by-installation-side.md), [0069](0069-project-homes-pin-declarations.md)

## Context

A side (0068) says which repositories an installation runs, but not where their models are. A work account with no `env` would start a Claude worker on the personal subscription, and a `pi` run gets only a link to the account's `auth.json`, so a `models.json` there never reaches it (`docs/roadmap/roadmap.json`).

## Decision

**On `side: work`, Claude Code and `pi` start only through the account's gateway.** There is no fallback to a subscription or a sign-in. It takes effect at once, with no opt-in: a work account that lacks a setting starts nothing. Personal and unsided installations, and other harnesses, are unchanged.

**The account names the gateway:** `ANTHROPIC_BASE_URL` in `env`, a reference to a secret in `secretEnv`, `piSignInDir` with a `models.json`, and `piModels`. A plain credential, an address from a secret, `CLAUDE_CODE_OAUTH_TOKEN`, a `CLAUDE_CODE_USE_*` variable, and a role secret named like the model's variables are refused.

**The token is `ANTHROPIC_AUTH_TOKEN`, else `ANTHROPIC_API_KEY`,** and the other is never tried when the chosen one fails. Either reaches the agent as `ANTHROPIC_AUTH_TOKEN`, and `ANTHROPIC_API_KEY` stays unset, so that both harnesses send one bearer credential from one variable.

**The `pi` route is verified offline, before intake and before each run.** `providers.anthropic.baseUrl` in `models.json` must be the account's address, and `anthropic` must be the only provider there: another could offer the same model, listed or built into `pi`. Nothing in that entry or in `settings.json` may change the route or the credential, and each `pi` role's model must be an `anthropic/<id>`. The entry needs no `apiKey`. One that refers to `$ANTHROPIC_AUTH_TOKEN` is accepted only with `authHeader: true`, since `pi` sends no bearer credential without it. A run gets a new directory that holds links to `models.json` and `settings.json` only, never `auth.json`, and is removed afterwards.

**`piModels` is written into the static starter at work onboarding, and nowhere else.** A registered home keeps the models that its `worker.md` files name, and they are checked as they are.

**A work account has no subscription probe, verdict or hold.** A work Claude attempt is marked `gateway: true`, so that its error is never read as the allowance's.

## Consequences

- No missing setting sends work to a personal subscription.
- The check of `models.json` and `settings.json` goes by key names, so it can refuse a harmless setting.
- A gateway's limit is charged as an ordinary failure, and nothing holds back the next start.
- Claude workers keep the model names of their roles, which the gateway must serve. Churn does not check that.
- This guards against mistakes. It is not OS-level isolation: a process of the same user can still read the other side's sign-ins.
- A model that `models.json` does not list, and whose whole name a provider built into `pi` also has, passes the check and then fails in `pi`. It has no credential for that provider, so nothing is sent.
- The accepted shapes rest on how `pi` behaves. `packages/cli/test/integration/profile-pi.test.ts` runs the real `pi` on them against a local server, and checks that the bearer token arrives. It is skipped where `pi` is not installed, so a new `pi` needs that test.

## Alternatives considered

- **Fall back to the sign-in when the gateway is not set up:** one missing line would move work to a subscription without a word.
- **Ask the gateway to prove the route:** intake would need the network and the token, and an answer would not show which other settings `pi` has.
- **Link the whole `piSignInDir`:** it holds `auth.json`, and whatever else `pi` finds there.
- **A separate starter for work:** two starters to keep alike, for three model lines.
