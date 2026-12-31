// The model ID on the price card that a declared harness model stands for. Recorded IDs are priced as they are.
const claudeAliases: Record<string, string> = { opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-6" };
const piModels: Record<string, string> = {
  "openai-codex/gpt-5.6-luna": "gpt-5.6-luna",
  "openai-codex/gpt-5.6-terra": "gpt-5.6-terra",
  "openai-codex/gpt-5.6-sol": "gpt-5.6-sol",
  "openai-codex/gpt-6-luna": "gpt-6-luna",
  "openai-codex/gpt-6-sol": "gpt-6-sol",
  "openai-codex/gpt-6-astra": "gpt-6-astra",
  "openai-codex/gpt-6.1-terra": "gpt-6.1-terra",
  "openai-codex/gpt-6.1-sol": "gpt-6.1-sol",
  "openai-codex/gpt-6.2-sol": "gpt-6.2-sol",
  "openai-codex/gpt-6.2-astra": "gpt-6.2-astra",
  "openai-codex/gpt-6.3-astra": "gpt-6.3-astra",
};

export function pricingModel({ type, model }: { type: string; model: string }): string | undefined {
  if (type === "claude-code") {
    if (Object.hasOwn(claudeAliases, model)) return claudeAliases[model];
    return model.startsWith("claude-") ? model : undefined;
  }
  return type === "pi" && Object.hasOwn(piModels, model) ? piModels[model] : undefined;
}
