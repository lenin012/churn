# software-factories

A local runtime for software factories. One daemon reads a repository's `.factory/` (Open Factory Spec) and runs coding agents through `hc` (terminals) and `wt` (git worktrees), with `pi-durable` as its ledger.

## Stack

TypeScript 7 on Node 24 (`.nvmrc`), npm workspaces, ES modules. Node runs the `.ts` files directly, so there is no build step except the web page (Preact and Vite). Tests use `node:test`.

## Layout

| Path | Holds | May import, besides `contracts` |
|---|---|---|
| `packages/contracts` | Shared types | nothing |
| `packages/definition` | Read, validate, hash, compare `.factory/` and user config | |
| `packages/hc` | Driver over `hc connect` | |
| `packages/wt` | Driver over the `wt` CLI | |
| `packages/agents` | Agent adapters, `sf report`, `sf launch` | `definition` |
| `packages/engine` | Work item task, commands, rooms; the only user of pi-durable | |
| `packages/journal` | State directory, journals, briefs | |
| `packages/daemon` | Effects, supervisor, recovery, HTTP and WebSocket server | `hc`, `wt`, `agents`, `engine`, `journal`, `definition` |
| `packages/web` | The web page | |
| `packages/cli` | The `sf` command and the LaunchAgent | `daemon`, `agents`, `definition`, `journal` |
| `e2e` | Whole-system tests | |
| `spikes` | Evidence for decisions; nothing imports it | |

A package imports another only as the table allows. Anything else needs an ADR.

## Commands

Run from the repository root.

```sh
npm ci              # install; a new worktree has no node_modules
npm run typecheck   # all packages and e2e
npm test            # all packages
npm test -w @sf/wt  # one package
```

A factory worker must run these exactly as written. A prefix such as `PATH=...` or `cd ...` is refused.

Tests must never touch the owner's daemon: set `SF_STATE_DIR`, `SF_CONFIG_DIR`, and `HC_SESSION` to test values. A test that starts `sf` as the owner removes `SF_WORKER` from that command's environment.

## Decisions

- `docs/adr/README.md`: the ADR index and the vocabulary. Use its words in code, docs, UI, and commits.
- `docs/plan/PLAN.md`: the v0.1 plan. If it and an accepted ADR disagree, the ADR wins.
- `packages/contracts` holds the types the packages share.

A change that alters an ADR's decision needs a new ADR that supersedes it. Do not edit the decision of an accepted ADR.

## Style

Small, direct code that looks like the code around it. No abstractions for later. Comments only for a reason that the code cannot show.
