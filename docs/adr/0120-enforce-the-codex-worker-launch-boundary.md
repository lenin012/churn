# 0120: Enforce the Codex worker launch boundary

- Status: proposed
- Date: 2026-12-31

## Context

[ADR 0118](0118-stage-codex-worker-rollout.md) gives a Codex worker a sandbox profile and a `PreToolUse` hook. The profile denied the factory's state, configuration and `.env` files, but not the login file of the Codex home, `auth.json`. The hook compared protected paths as text, so a link, a second spelling of a path, a wildcard or a recursive read could reach them.

## Decision

**Login file.** The profile and the hook protect `auth.json` and `.env` of the Codex home and, if one is a link, its target. Codex itself runs outside that sandbox, so its login still works.

**Aliases.** A path is protected if its text, ignoring case, is in a protected entry, or if the path or one of its ancestors is the same file as an entry. For a path that does not exist, the nearest existing ancestor counts. A `..` is read both as text and as the system does, which leaves the folder that a link leads to.

**Wildcards.** The hook refuses an unquoted wildcard unless the part before it is in the worktree, no `..` follows it, and everything that it can reach is in the worktree and not protected. The hook expands it as a superset of the shell's expansion. It refuses `***`, an unclosed `[`, an unquoted `[` in a word that also has quotes, and more than 20,000 entries.

**Recursive reads.** `find`, `rg`, `grep`, `egrep`, `fgrep`, `diff`, `ls -R`, `git diff` and any `git` with `--no-index` are refused if a word or the working folder holds a protected entry. `git diff` implies `--no-index` for a path outside the working tree.

**Hook trust.** Codex skips a hook whose trusted hash is wrong, without a word. Before it starts an agent, the wrapper therefore asks the same binary, with the launch's environment and settings, for its `hooks/list` through `app-server`, with no login, thread or turn. The agent starts only if Codex lists exactly one hook of the launch, with our key and hash, trusted and enabled. Any other answer, or none within 20 seconds, ends the attempt `not_started`.

**Reuse.** A confirmation is cached, and a failure is not. Its key is the binary's path, size and modification time, its `--version` text, the Codex home, the disabled features and fixed settings, the hook's command and the hook script's content. The run folder is left out of the command: every attempt has its own, so the exact hash never repeats. A confirmation therefore proves that this binary hashes and trusts our hook as we compute it.

**Setup.** A Codex session has no network, so the wrapper runs the runner's `setupCommands` itself, after the hook is confirmed and before the agent starts. They run outside the sandbox with a check's short environment, with no login and no secret, and they spend the attempt's minutes. A failed command ends the attempt `not_started`. The session's network stays closed.

**Checks and deletion.** A runtime-owned MCP server, `churn`, gives a Codex worker `churn_check` and `churn_rm`, which run `churn check` and `churn rm` outside the sandbox. A reviewer has no `churn_check`, an implementer may name only the checks for which it may name test files, and only a role with write access has `churn_rm`. The hook allows exactly these tool names. The wrapper hands the check environment to the server in `codex-check-env.json` in the run folder, which the wrapper deletes when the agent ends and which the worker may not read, so the agent itself gets neither `CHURN_ATTEMPT` nor `CHURN_CHECK_ENV`.

This is the exception to [ADR 0118](0118-stage-codex-worker-rollout.md): these two tools and setup, and nothing else, run outside the sandbox for a worker.

## Consequences

- The login file cannot be read by name, through a link, also one followed by `..`, or through a pattern.
- The hook does not walk links below a folder that is read recursively. The sandbox profile denies those.
- Some harmless commands are refused, such as `rg / src`, where `/` is a pattern.
- A wide pattern, such as `**` over installed packages, can pass the limit and be refused.
- The probe loads the Codex home's `config.toml`, which `exec` ignores, so a broken or unusual one can refuse a start.
- No real `hooks/list` was run for this change. The answer's shape rests on the spike's live-trial code and its fake.
- A setup command can run code that a worker wrote, outside the sandbox, as a check does.
- The sandbox profile does not bound the `churn` server. Only its own code does, and the rules of the commands that it runs.
- A wrapper that is killed leaves `codex-check-env.json` in the run folder, with the values of the names in the checks' `inheritEnv`. Only the owner's account can read it (mode 0600), and that attempt's worker may not.
- `churn_rm` does not check a role's `apply_patch` deny rules, as `churn rm` does not ([ADR 0045](0045-a-worker-deletes-a-file-with-sf-rm.md)).
- Not observed on a real binary: the tools' names in code mode, and whether `tool_search` reaches the hook, which would refuse it.

## Alternatives considered

- **`fs.globSync` for wildcards.** Its handling of dotfiles and links differs from the shell's.
- **Refuse a start whose `auth.json` is a link.** A linked file is a normal way to log in.
- **Refuse every wildcard.** Workers use patterns inside their worktree all the time.
