# 0020: A factory names its account, and each directory tree limits which accounts may run

- Status: superseded by [0022](0022-launch-sets-the-login-and-marks-the-worker.md)
- Date: 2026-12-25
- Supersedes: [0011](0011-accounts-and-secrets.md)

## Context

The owner has a work login and a personal login. A shell function decides which one may run in a directory tree. `hc run` does not go through that shell, so the guard does not apply: spike S3's sessions ran on whatever login the hc core's environment gave them. A worker in a work tree could use the personal login, or the reverse.

Factory files may hold only secret names. hc stores the `env` it is given, so a secret passed that way would be written to its state.

## Decision

**The factory names its account** in `factory.yaml`, as `x-sf.account`. It is required and has no default. All roles use it.

**User config defines accounts, trees, and secrets.**

- An account has plain environment values and a map from variables to secret names.
- A tree is a directory and the accounts that may run under it. The longest matching tree applies, after symbolic links are resolved. Outside all trees, any account may run.
- A secret is `env: NAME` or `command: [...]`, for example a macOS Keychain lookup.

**Every agent starts through `sf launch --account <name> -- <command>`.** At that moment it:

1. checks that the account may run in the current directory, and exits with an error if not;
2. removes every variable that starts with `ANTHROPIC_` or `CLAUDE` from the environment it inherited;
3. sets the account's values and resolves the secrets it was given by name;
4. replaces itself with the agent (`process.execve`).

`sf validate` and `sf apply` make the same check on the checkout, so a mistake is seen early. `sf trust` starts Claude Code the same way. MCP servers that need secrets are wrapped with `sf launch` without an account.

If the account is unknown or not allowed, nothing starts and the work item is `blocked`. The daemon never falls back to another login.

## Consequences

- The rule is checked in the process that becomes the agent, so no path through the daemon avoids it.
- The login does not depend on how or where the hc core was started.
- Only names reach hc, process arguments, state, and logs.
- The trees repeat what the owner's shell guard says. A change must be made in both.
- `sf` cannot tell whose login a directory really holds. The owner must log in to the right one.
- The agent can read its own environment. Give a role only the secrets it needs.

## Alternatives considered

- **An account per role, as before.** No role needs it, and each one is a chance to pick the wrong login.
- **Start agents through the owner's login shell.** It would apply the guard, and also every alias and hook, and depend on one person's shell files.
- **Pass the account through hc `env`.** hc can add variables but not remove inherited ones, and it would store secrets.
- **A default account.** A forgotten setting would then choose a login silently.
