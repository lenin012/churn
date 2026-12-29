// The model ID on the price card that a declared harness model stands for. Recorded IDs are priced as they are.
const claudeAliases: Record<string, string> = { opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-6" };
const piModels: Record<string, string> = {
  "openai-codex/gpt-6.2-sol": "gpt-6.2-sol",
  "openai-codex/gpt-6-luna": "gpt-6-luna",
};

export function pricingModel({ type, model }: { type: string; model: string }): string | undefined {
  if (type === "claude-code") {
    if (Object.hasOwn(claudeAliases, model)) return claudeAliases[model];
    return model.startsWith("claude-") ? model : undefined;
  }
  return type === "pi" && Object.hasOwn(piModels, model) ? piModels[model] : undefined;
}
