# 0101: Reports price recorded usage from a local card at API list prices

- Status: proposed
- Date: 2026-12-28
- Supersedes: nothing. It changes no decision of [0080](0080-bound-delegated-spending.md).
- Related: [0100](0100-record-factory-run-usage-and-landed-lines.md)
- Changed in part by [0105](0105-disclose-usage-pricing-assumptions.md) (proposed): unrecorded cache creation of Claude Code is priced at the 1-hour rate.

## Context

The owner asked what the factory's token use would cost. Churn records usage ([0100](0100-record-factory-run-usage-and-landed-lines.md)) and holds no price. A run on a subscription has no bill for each run to read.

## Decision

**`churn report` and `churn timing` price recorded usage from a local card in LiteLLM's format:** the bundled, dated card, or the file at `reporting.priceCardPath` in the user config, which replaces it.

**The model ID must match exactly.** Only five rate fields are read: `input_cost_per_token`, `output_cost_per_token`, `cache_creation_input_token_cost`, `cache_creation_input_token_cost_above_1hr` and `cache_read_input_token_cost`. Tiered rates, such as those ending in `_above_200k_tokens`, are ignored.

**Cache creation with no recorded lifetime is priced at the 5-minute rate,** and the output says so.

**Nothing is fetched and no report writes.** The figures are API list-price equivalents, not a bill.

**[0080](0080-bound-delegated-spending.md) is untouched:** `boundOf` still returns undefined, and the card authorizes no launch.

## Consequences

The owner sees what recorded usage is worth, offline and repeatably. The costs:

- The card goes out of date until a new release or the owner's own file replaces it, and past runs are then priced at the newer rates.
- A model that is not on the card has tokens and no price.
- A long request that a provider bills at a tier is priced at the base rate.
- Unsplit cache creation that was in fact for 1 hour is priced too low.

## Alternatives considered

- **Fetch current prices.** A report would need the network, and its figures could change between two runs.
- **Store dollars when a run ends.** A card added later could not price earlier runs, and a wrong rate would stay.
- **Match a model ID by prefix or alias.** It could price a model at another model's rate without saying so.
- **Merge the owner's file over the bundled card.** It would be unclear which rate a figure came from.
