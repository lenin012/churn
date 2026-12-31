# The bundled price card

`model_prices_and_context_window.json` holds API list prices in US dollars per token, in the format of the file of the same name in [LiteLLM](https://github.com/BerriAI/litellm) (BerriAI/litellm). Reports use it to price recorded usage ([ADR 0101](../../../../docs/adr/0101-report-local-list-price-equivalents.md)). The figures are list-price equivalents, not a bill.

- **Date:** 2026-12-31.
- **Source of the values:** LiteLLM's file as downloaded on that date, from its entries with the bare model ID (providers `anthropic` and `openai`). The card is not LiteLLM's whole file.
- **Covered:** `claude-opus-5-6`, `claude-sonnet-5-6`, `claude-fable-5-2`, `claude-haiku-5-5`, `gpt-5.6-luna`, `gpt-5.6-terra`, `gpt-5.6-sol`, `gpt-6-luna`, `gpt-6-sol`, `gpt-6-astra`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6.2-sol`, `gpt-6.2-astra` and `gpt-6.3-astra`.
- **No 1-hour creation rate:** every `gpt-` model.
- **Not covered:** every other model. Its runs show tokens, and no price.

## Another card

Download LiteLLM's whole file, or write one in the same format, and name it in `config.yaml`:

```yaml
reporting:
  priceCardPath: ~/.config/churn/model_prices_and_context_window.json
```

That file replaces this one; the two are not merged. The model ID must match exactly, and only these fields are read:

- `input_cost_per_token`
- `output_cost_per_token`
- `cache_creation_input_token_cost`, for 5 minutes
- `cache_creation_input_token_cost_above_1hr`
- `cache_read_input_token_cost`
