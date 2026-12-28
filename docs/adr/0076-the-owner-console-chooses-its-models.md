# 0076: The owner console has its own guarded models

- Status: proposed
- Date: 2026-12-27

## Context

The console of [0075](0075-a-pi-owner-console-is-a-client.md) ran the foreman role's model on a personal side, and allowed no other. The owner asked for an Astra-first console that can switch models, without changing what the factory's roles run.

## Decision

**The user config names the console's models:** `console.defaultModel` and `console.allowedModels`, each a `<provider>/<id>`. The factory's roles do not choose them.

**Defaults.** A personal console opens on `openai-codex/gpt-6.3-astra` and allows it and `openai-codex/gpt-6.2-sol`. A work console opens on `piModels.foreman` and allows the models in the account's `piModels`.

| Case | Rule |
|---|---|
| Personal, no `allowedModels` | The set is the built-in two plus `defaultModel`, if set. |
| Personal, any configured name not `openai-codex/…` | Refused, and the setting is named. |
| Work, any configured name outside `piModels` | Refused: `console` only narrows `piModels`. |
| The default is not in `allowedModels` | Refused: the owner sets `console.defaultModel` to a listed model. |

A refused config opens the console with inference off and the reason shown.

**The request guard stays the gate.** `--models` only scopes Pi's `/model` and Ctrl+P. Pi's model list is not filtered, so that Pi never restores a different model without saying so.

**There is no fallback.** A request that fails for sign-in, access or an unknown model is explained. It is never sent again, and no other model is selected.

**A model in Pi's catalog is not an entitlement.** Whether the account may use a model is known only when a message is sent.

## Consequences

The owner switches between allowed models inside one console. The costs:

- The built-in names go out of date with the providers, and then need a new Churn or a setting.
- An allowed model that the account may not use fails only at its first message.

## Alternatives considered

- **Keep the foreman's model:** the console could not differ from the factory's roles.
- **Filter the provider's model list:** Pi could restore another model without saying so.
- **Fall back to another allowed model:** the owner's words would go to a model that they did not choose.
