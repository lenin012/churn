# 0066: Turborepo runs the root workspace tasks, uncached

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing
- Related: [0003](0003-typescript-node-npm-workspaces.md), [0028](0028-a-merge-lands-the-proved-commit.md), [0046](0046-external-requests-wait-for-hand-in.md), [0048](0048-named-tests-at-the-station-full-checks-at-merge.md), [0051](0051-an-implementer-runs-only-the-typecheck.md), [0062](0062-prove-check-changes-from-the-landing-commit.md)

## Context

The owner asked for a task runner before more projects are added. The root `typecheck` and `test` scripts ran `npm run --workspaces`. The [task cache spike](../../spikes/task-cache/REPORT.md) advised against reusing test results.

## Decision

- Turborepo, pinned to 2.11.17, runs the root `typecheck` and `test` over all npm workspaces.
- npm stays the only package manager. There is no build step or bundler, and `npm test -w @sf/wt` is unchanged.
- The root `package.json` declares `"packageManager": "npm@11.19.0"`, which is the field Turborepo reads. npm does not enforce it, so it adds no version rejection.
- Both scripts pass `--continue=always`, which keeps npm's behaviour of running every package after a failure, and `--concurrency=1`.
- `envMode: "loose"` lets the `SF_*` and `HC_*` variables reach the tests.

### No reuse of results

Both tasks set `cache: false`. By default, linked worktrees share the main worktree's cache. A merge that reuses a result needs a later ADR ([spike report](../../spikes/task-cache/REPORT.md)).

### Telemetry and remote cache

- `remoteCache.enabled: false` disables all remote operations, even with a valid token (documented).
- The scripts set `TURBO_TELEMETRY_DISABLED=1`, the documented opt-out. That it wins over a setting in the home directory is inferred from the docs' wording, not measured.
- No login, link or token is needed.

### Log format

The text readers are `spikes/sf-tests/merge-timings.mjs`, `spikes/task-cache/replay.mjs` and `packages/sf/src/check-log.ts`. They need unprefixed, contiguous npm blocks, which `--concurrency=1`, `--log-order=stream`, `--log-prefix=none` and `--output-logs=full` give. Turborepo adds a banner, one cache-bypass line per package and a footer. Package order is not fixed. `sf timing` and the dashboard read `gate_runs`, not log text. No reader, path or proof format changes.

### Concurrency 1

npm also ran one package at a time. [The backlog](../plan/BACKLOG.md) lists tests that have failed under load. Each package's own test concurrency is unchanged.

### Timing

- Baseline `test` gate runs on the owner's machine: 354 s (`0e37203`), 374 s (`246b0b9`), 365 s (`a09055c`).
- No after figure exists yet. The only one is `ended_at` minus `started_at` in the `gate_runs` row for order `sf/run-root-workspace-checks-with-turborepo`, check `test`, at its landing commit. The output is in that order's `merge/<short-commit>/test.log`.
- Above 411.4 s (110% of 374 s), the owner sends a concurrency follow-up. This is not a landing criterion.

### Layout for the first app

`apps/*` is for new runnable projects. `packages/*` is for shared code and the existing packages. Nothing moves now. The first app also changes:

- the workspace globs;
- the import table in `AGENTS.md`;
- the test file patterns in `AGENTS.md` and `.factory/factory.yaml`;
- the `for package in packages/*` loop of the selected-file runner;
- the protected paths.

## Consequences

One runner covers every workspace, with no result reused. The costs:

- **Cancellation, measured:** in the owner's macOS experiment with 2.11.17, tasks ran in a different process group from root npm and Turbo. SIGKILL to the root group left a task running. SIGTERM let Turbo clean up.
- **Cancellation, from the code:** the timeout in `packages/sf/src/checks.ts` sends SIGTERM first, which is the clean case. The same file sends SIGKILL to the group once the check's shell exits, so Turbo may get less than the 5 s grace; this was not measured. The direct SIGKILL paths in `checks.ts` (a signal to `sf`, a failed `onStart`) and in `test-line.ts` (`groupRuns`) can leave a task running.
- **Follow-up 1:** a separate `sf` order sends SIGTERM and waits before SIGKILL on every path.
- **Follow-up 2:** `turbo.json` is not a protected path yet. The owner protects it in a separate change after this lands.
- **Existing worktrees:** one with an older install needs `npm ci` before the root scripts work.

## Alternatives considered

- **Keep npm's workspace loop:** it works today, but the owner asked for a task runner as more projects are added.
- **Nx:** compared only on paper in the spike. It brings many more dependencies, a daemon and an analytics prompt, and its optional TypeScript peers stop below 7.
- **Turborepo with caching:** a cache hit is not a proof of the candidate commit, the spike did not show the saving safe, and workers can write to the shared cache.

## Sources

- [upgrading.mdx](https://github.com/vercel/turborepo/tree/main/apps/docs/content/docs/crafting-your-repository/upgrading.mdx)
- [run.mdx](https://github.com/vercel/turborepo/tree/main/apps/docs/content/docs/reference/run.mdx)
- [configuration.mdx](https://github.com/vercel/turborepo/tree/main/apps/docs/content/docs/reference/configuration.mdx)
- [telemetry.mdx](https://github.com/vercel/turborepo/tree/main/apps/docs/content/docs/telemetry.mdx)

The same pages ship with the pinned release in `node_modules/turbo/docs`.
