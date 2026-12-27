# 0022: `sf launch` sets the factory's login, passes its secrets, and marks the process as a worker

- Status: accepted
- Date: 2026-12-25
- Supersedes: [0020](0020-a-factory-names-its-account.md)
- Changed in part by: [0068](0068-admit-repositories-by-installation-side.md) (proposed), [0071](0071-work-installations-use-the-model-gateway.md) (proposed)

## Context

The owner has a work login and a personal login, and a shell function decides which one may run in a directory tree. `hc run` does not go through that shell. A worker in a work tree could use the personal login, or the reverse. Factory files may hold only secret names, and hc stores the `env` it is given.

Building the adapter (WP-05) showed two gaps in ADR 0020:

- It said that MCP servers with secrets are wrapped in `sf launch`. Nothing in the definition says which secret belongs to which server. Claude Code's documentation says that local MCP servers inherit its environment, and that `${VAR}` is replaced in a server's `env`, `url`, and `headers`.
- Nothing stops a worker with `unlisted: auto` from running `sf answer` and approving its own work. ADR 0013 promises that an approval comes from the owner.

## Decision

**The factory names its account** in `factory.yaml`, as `x-sf.account`. It is required and has no default. All roles use it.

**User config defines accounts, trees, and secrets.**

- An account has plain environment values and a map from variables to secret names.
- A tree is a directory and the accounts that may run under it. The longest matching tree applies, after symbolic links are resolved. Outside all trees, any account may run.
- A secret is `env: NAME` or `command: [...]`, for example a macOS Keychain lookup.

**Every agent starts through `sf launch --account <name> [--secret <NAME>]... -- <command>`,** with one `--secret` for each of the role's secrets. At that moment it:

1. checks that the account may run in the current directory, and exits with an error if not;
2. removes every variable that starts with `ANTHROPIC_` or `CLAUDE` from the environment it inherited;
3. sets the account's values and the secrets, each under its own name;
4. sets `SF_WORKER=1`;
5. replaces itself with the agent (`process.execve`).

`sf validate` and `sf apply` make the same check on the checkout. `sf trust` starts Claude Code the same way. If the account is unknown or not allowed, nothing starts and the work item is `blocked`. The daemon never falls back to another login.

**A worker may only report.** When `SF_WORKER` is set, the CLI runs `sf report` and refuses every other command, including commands added later. Checks also run with `SF_WORKER=1`, because they run code the worker wrote. The adapter also denies `sf` by name in every permission mode.

**MCP servers get secrets from the agent's environment.** A local server inherits them. A remote one names them in the definition, as `Authorization: Bearer ${NAME}`. There is no wrapper for a server.

**`<state>/bin/sf` carries its own directories.** The daemon writes it with the state and config directories it runs with. A command started by hc or by an agent then finds the right ones, whatever environment it has.

## Consequences

- The account rule is checked in the process that becomes the agent, and does not depend on how the hc core was started.
- Only names reach hc, process arguments, state, and logs.
- There is no list of forbidden commands to keep in step with the CLI.
- The mark is a guard rail, like the permission rules (ADR 0019). A worker that removes the variable on purpose, or reads the API token with its own code, is not stopped.
- Every local MCP server of a role sees all of the role's secrets, and so does the agent. Give a role only what it needs.
- The trees repeat what the owner's shell guard says. A change must be made in both.
- `sf` cannot tell whose login a directory really holds.

## Alternatives considered

- **Deny each owner command in the adapter.** Two lists in two packages, and a new command would be open until someone adds it.
- **A secret per MCP server.** Narrower, but it needs a new field, and the agent holds the secret anyway.
- **An account per role.** No role needs it, and each one is a chance to pick the wrong login.
- **Start agents through the owner's login shell.** It depends on one person's shell files.
- **Pass the account through hc `env`.** hc cannot remove inherited variables, and it would store secrets.
- **A default account.** A forgotten setting would then choose a login silently.
