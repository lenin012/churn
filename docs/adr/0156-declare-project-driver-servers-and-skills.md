# 0156: A project may declare MCP servers and skills for its driver session

- Status: proposed
- Date: 2027-01-02
- Supersedes: nothing. It adds to [0072](0072-start-a-claude-code-driver-session.md), [0130](0130-driver-mcp.md) and [0136](0136-start-a-codex-driver-session.md).
- Related: [0074](0074-account-mcp-servers-for-claude-code-workers.md), [0155](0155-add-the-driver-guide-to-mcp.md)

## Context

The owner wants one project's driver session to use MCP servers and skills of its own. A Claude Code driver is registered with Churn's server alone (`--strict-mcp-config`, 0130), and an account's servers reach only its workers (0074).

## Decision

**A factory entry of the user config may declare `driver.mcpServers` and `driver.skills`.** `mcpServers` has the shape of `accounts.<account>.mcpServers` (0074). `skills` are folders, each with a readable `SKILL.md` and, within a project, a folder name of its own. A relative path starts from the folder of `config.yaml`. The server name `churn` is reserved. A checkout that declares these must have one entry.

**Only the driver session of that project gets them.** Workers, checks, the owner console, other projects and `.factory/` do not. The account's servers of 0074 stay apart.

**They are for the session only.** Churn installs and fetches nothing, and writes nothing to harness or repository settings.

**Claude Code gets the servers beside `churn` in the launch's MCP configuration, an exact `mcp__<server>__<tool>` allow rule for each listed tool, and copies of the skills in a plugin outside the checkout.** `--strict-mcp-config` stays.

**Codex gets each server as a session setting, under Codex's normal permissions.** The owner allows exact approval of the listed tools only where it is verified for the supported Codex. It is not: `spikes/codex-workers/REPORT.md` section 4 lists per-tool approval as unverified on 0.180.0, and a version that ignored the setting would say nothing. So Churn sets no approval and no tool list. Codex cannot load extra skills for one session, so they are left out. One notice of names only gives the omitted skill folders and the servers whose listed tools are not pre-approved. Codex merges a server recursively with one of the same name in the Codex home.

**The guide's `project` page (0155) lists names only.** Grants and the relay do not change.

**Values are plain text in `config.yaml` and in the harness's process arguments, which other local processes can see.** They never appear in an error, notice, record or guide page. A config that does not load is described by position, project, entry and field, without its text and without `env` or `headers` keys or unknown keys.

## Consequences

- A project's driver can use its own tools without changing any other session.
- A credential in a declaration is visible to other local processes while the session runs.
- A missing `SKILL.md` stops the whole config from loading, so the commands of every project refuse until it is fixed.
- Skills are copied at launch, so a change applies from the next launch, and a second launch of the same project replaces the copy.

## Alternatives considered

- **Pass the declarations in a private file:** it leaves a second copy of the values on disk, and Codex cannot take a URL's settings from one.
