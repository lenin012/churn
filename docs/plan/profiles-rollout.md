# Rolling out installation sides

An installation now declares `side: work` or `side: personal` ([ADR 0068](../adr/0068-admit-repositories-by-installation-side.md), proposed). [Onboarding](../ONBOARDING.md#the-side-of-the-installation) shows the settings. This page says what that protects, what it does not, and how to turn it on.

## What is a guard

Each of these catches a mistake, such as a repository cloned on the wrong side.

| Guard | Does |
|---|---|
| Registration | Only a main checkout listed under `factories:` runs. |
| Trees | The repository's account must be allowed by a `trees:` entry. Everything outside all trees is denied. |
| `pi` sign-in | On a personal side the foreman, curator and lead use the sign-in in the account's `piSignInDir`, and none starts without one. On a work side they, and Claude workers, use only the [model gateway](../ONBOARDING.md#work-installations-the-model-gateway). |
| Worker environment | A worker does not inherit `GH_TOKEN`, `SSH_AUTH_SOCK` or `PI_CODING_AGENT_DIR`, unless its account sets them. |
| Session pin | The factory's `churn` command keeps the factory's `hc` session, also without a side. |

None of them is isolation.

## What one OS user still shares

- **Sign-ins under the home directory:** `claude` (unless the account sets `CLAUDE_CONFIG_DIR`), `pi` in `~/.pi/agent` for your own use, and tools such as `gh` that stay signed in without a variable.
- **The keychain.**
- **The GPG and SSH agents.** A worker loses the variable that names the SSH agent, not the agent or the key files. It can still reach the GPG agent.
- **Readable files.** A process of one side can read the other side's repositories, settings, records and transcripts.
- **The memory server.** One `ai-memory` server and data folder serve the machine, and a repository's `.ai-memory.toml` alone says where its memory goes.
- **`hc` defaults.** Installations that set no `HC_SESSION` use the same session.

## Recommendation

Run the two sides on **separate machines**, or else as **separate OS users**, as [the project home spike](../../spikes/project-home/REPORT.md) recommends in Answer 5. Declare the side on each as well, to catch a repository on the wrong one. A second `HOME` and state directory in one user is not enough: the keychain and inherited variables stay shared, and one forgotten variable joins the two. The spike did not set up a second user or machine, so what two users of one machine share is not tested.

## Turning it on for an existing installation

Do it in this order, because `side` refuses whatever is not ready.

1. **Add the trees and `piSignInDir`.** Each tree holds the parent folder of its repositories. On a personal installation, sign in to each folder, and check which login it holds.
2. **Check the registrations.** `churn factories --json` lists them. Every repository with open work, including Churn's own checkout if it runs a factory, needs a `factories:` entry with the path of its main checkout.
3. **For a work installation, set up the [gateway](../ONBOARDING.md#work-installations-the-model-gateway):** the address, the token's secret, `models.json` and `piModels`. It applies as soon as the side is `work`. A registered factory's `pi` roles must name `anthropic/<model>` in their `worker.md`.
4. **Set the side.** Add `side:` to `config.yaml`, or give `--side` when you next onboard. Then run `churn reconcile`, which names each repository that is refused, with the remedy.

A refused order cannot be held or cancelled, so finish or cancel the work of a repository that is leaving this side before step 4.

## Not covered

- **Checks at a merge** get a short environment and the names that they declare, whatever the side ([ADR 0095](../adr/0095-limit-check-environments-and-order-worktree-hooks.md), proposed). The side and `dropEnv` take nothing more out of it, and a check still runs as you, with your files and the network in reach.
- **A different clone placed at a registered path** is admitted, as is any registered copy inside a tree.
- **Releases, memory separation and proof of identity** are not part of this.
