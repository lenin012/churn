// API list-price equivalents of recorded usage, from a local card in LiteLLM's format (ADR 0101). Not a bill.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ModelPart } from "@churn/contracts";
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
  /** What each model used of the tokens above (ADR 0103), priced part by part. */
  modelParts?: ModelPart[] | null;
  harness?: string | null;
  /** How a model that was not read at settlement was found (ADR 0104). */
  modelSource?: "restored" | "inferred" | null;
}

/** A run that is split by model as one run for each part, and any other as it is. */
export function partRuns<T extends RunTokens>(run: T): T[] {
  return run.modelParts?.map(({ model, tokens, cacheLifetimes }) => ({
    ...run,
    model,
    modelParts: null,
    inputTokens: tokens.input,
    cacheReadTokens: tokens.cacheRead,
    cacheCreationTokens: tokens.cacheCreation,
    outputTokens: tokens.output,
    cacheCreation5mTokens: cacheLifetimes?.fiveMinutes ?? null,
    cacheCreation1hTokens: cacheLifetimes?.oneHour ?? null,
  })) ?? [run];
}

export type Price =
  | {
    usd: { input: number; cacheRead: number; cacheCreation: number; output: number };
    /** Some cache creation had no recorded lifetime, and was priced at the 5-minute rate. */
    fiveMinuteRate: boolean;
    /** The same, of Claude Code, whose unrecorded lifetime is taken to be 1 hour (ADR 0105). */
    oneHourRate: boolean;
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

/** A rate of the card that is not a price. */
export class RateError extends Error {}

/** A split run has no price unless every part has one. */
export function priceOf(run: RunTokens, card: PriceCard): Price {
  if (!run.modelParts) return priceOfModel(run, card);
  const usd = { input: 0, cacheRead: 0, cacheCreation: 0, output: 0 };
  let fiveMinuteRate = false;
  let oneHourRate = false;
  for (const part of partRuns(run)) {
    const price = priceOfModel(part, card);
    if ("unpriced" in price) return price;
    usd.input += price.usd.input;
    usd.cacheRead += price.usd.cacheRead;
    usd.cacheCreation += price.usd.cacheCreation;
    usd.output += price.usd.output;
    fiveMinuteRate ||= price.fiveMinuteRate;
    oneHourRate ||= price.oneHourRate;
  }
  return { usd, fiveMinuteRate, oneHourRate };
}

/** The price of a run's tokens at the rates of its one model. */
function priceOfModel(run: RunTokens, { path, models }: PriceCard): Price {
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
      throw new RateError(`${path}: ${model} ${field} is not a price`);
    }
    return tokens * rate;
  };
  const fiveMinutes = run.cacheCreation5mTokens ?? 0;
  const oneHour = run.cacheCreation1hTokens ?? 0;
  const unsplit = cacheCreationTokens - fiveMinutes - oneHour;
  const oneHourRate = run.harness === "claude-code" && unsplit > 0;
  const usd = {
    input: cost(inputTokens, "input_cost_per_token"),
    cacheRead: cost(cacheReadTokens, "cache_read_input_token_cost"),
    cacheCreation:
      cost(fiveMinutes + (oneHourRate ? 0 : unsplit), "cache_creation_input_token_cost") +
      cost(oneHour + (oneHourRate ? unsplit : 0), "cache_creation_input_token_cost_above_1hr"),
    output: cost(outputTokens, "output_cost_per_token"),
  };
  return missing ? { unpriced: "no rate" } : { usd, fiveMinuteRate: unsplit > 0 && !oneHourRate, oneHourRate };
}
