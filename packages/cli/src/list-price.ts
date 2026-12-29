// API list-price equivalents of recorded usage, from a local card in LiteLLM's format (ADR 0101). Not a bill.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadUserConfig } from "@churn/definition";

export interface PriceCard {
  path: string;
  models: Record<string, Record<string, unknown>>;
}

/** The recorded usage of one run; NULL is unknown. */
export interface RunTokens {
  model: string | null;
  inputTokens: number | null;
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
  outputTokens: number | null;
  cacheCreation5mTokens: number | null;
  cacheCreation1hTokens: number | null;
}

export type Price =
  | {
    usd: { input: number; cacheRead: number; cacheCreation: number; output: number };
    /** Some cache creation had no recorded lifetime, and was priced at the 5-minute rate. */
    fiveMinuteRate: boolean;
  }
  | { unpriced: "no tokens" | "no model" | "model not on the card" | "no rate" };

const isObject = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value);

export function loadPriceCard(path: string): PriceCard {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`${path}: the price card cannot be read: ${(error as Error).message}`);
  }
  let models;
  try {
    models = JSON.parse(text);
  } catch {
    throw new Error(`${path}: the price card is not valid JSON`);
  }
  if (!isObject(models) || !Object.values(models).every(isObject)) {
    throw new Error(`${path}: the price card is not an object of objects`);
  }
  return { path, models };
}

let bundled: PriceCard | undefined;

export function bundledCard(): PriceCard {
  const asset = new URL("../assets/pricing/model_prices_and_context_window.json", import.meta.url);
  return (bundled ??= loadPriceCard(fileURLToPath(asset)));
}

/** The card that the user config names, or else the bundled one. */
export async function configuredCard(dir = process.env.CHURN_CONFIG_DIR!): Promise<PriceCard> {
  const path = (await loadUserConfig(dir)).reporting?.priceCardPath;
  return path === undefined ? bundledCard() : loadPriceCard(path);
}

export function priceOf(run: RunTokens, { path, models }: PriceCard): Price {
  const { model, inputTokens, cacheReadTokens, cacheCreationTokens, outputTokens } = run;
  if (inputTokens === null || cacheReadTokens === null || cacheCreationTokens === null || outputTokens === null) {
    return { unpriced: "no tokens" };
  }
  if (model === null) return { unpriced: "no model" };
  if (!Object.hasOwn(models, model)) return { unpriced: "model not on the card" };

  let missing = false;
  const cost = (tokens: number, field: string) => {
    const rate = models[model]![field] ?? undefined;
    if (rate === undefined) {
      missing ||= tokens > 0;
      return 0;
    }
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0) {
      throw new Error(`${path}: ${model} ${field} is not a price`);
    }
    return tokens * rate;
  };
  const fiveMinutes = run.cacheCreation5mTokens ?? 0;
  const oneHour = run.cacheCreation1hTokens ?? 0;
  const unsplit = cacheCreationTokens - fiveMinutes - oneHour;
  const usd = {
    input: cost(inputTokens, "input_cost_per_token"),
    cacheRead: cost(cacheReadTokens, "cache_read_input_token_cost"),
    cacheCreation:
      cost(fiveMinutes + unsplit, "cache_creation_input_token_cost") +
      cost(oneHour, "cache_creation_input_token_cost_above_1hr"),
    output: cost(outputTokens, "output_cost_per_token"),
  };
  return missing ? { unpriced: "no rate" } : { usd, fiveMinuteRate: unsplit > 0 };
}
