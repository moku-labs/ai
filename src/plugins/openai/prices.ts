/**
 * @file openai bundled price tables — data module (USD per M tokens / M
 * characters by model) + shared cost math: chat and tts cost, the
 * cache-aware cost of a prompt-gen answer, and the image cost from usage.
 */
import { TerminalProviderError } from "./errors";
import { BAD_REQUEST } from "./image/models";
import type {
  ImagePrice,
  ImagePriceTable,
  ModelPrice,
  OpenaiContext,
  OpenaiImageUsage,
  PriceTable
} from "./types";

/**
 * Token counts of one request, split by how each is priced.
 *
 * @example
 * ```ts
 * const tokens: TokenSplit = { uncached: 600, cacheReads: 1800, cacheWrites30m: 0, cacheWrites12h: 0, output: 120 };
 * ```
 */
export type TokenSplit = {
  /** Input tokens neither read from nor written to the cache. */
  uncached: number;
  /** Input tokens read from the cache. */
  cacheReads: number;
  /** Input tokens written to the cache for 30 minutes. */
  cacheWrites30m: number;
  /** Input tokens written to the cache for 12 hours. */
  cacheWrites12h: number;
  /** Output tokens. */
  output: number;
};

/**
 * Multipliers on a model's rates: 1 and 1 in the standard tier.
 *
 * @example
 * ```ts
 * const longContext: PriceTier = { input: 2, output: 1.5 };
 * ```
 */
export type PriceTier = {
  /** Multiplier on every input-side rate (input, cache read, cache writes). */
  input: number;
  /** Multiplier on the output rate. */
  output: number;
};

/** Characters-per-token heuristic used for the token-count estimate (fast, dependency-free — not a real tokenizer). */
const HEURISTIC_CHARS_PER_TOKEN = 4;

/** Prices in the bundled/override tables are quoted per one million tokens or characters. */
const PER_MILLION = 1_000_000;

/** Bundled prices by model; merged with `config.priceOverrides` at first use. */
export const bundledPrices: PriceTable = {
  "gpt-4o-mini-tts": { ttsPerMChars: 15 },
  "tts-1": { ttsPerMChars: 15 },
  "tts-1-hd": { ttsPerMChars: 30 },
  "gpt-4o-mini": { inputPerM: 0.15, cachedInputPerM: 0.075, outputPerM: 0.6 },
  "gpt-4o": { inputPerM: 2.5, cachedInputPerM: 1.25, outputPerM: 10 },
  "gpt-6.3-astra": {
    inputPerM: 8,
    cachedInputPerM: 0.4,
    cacheWritePerM: 10,
    cacheWrite12hPerM: 20,
    outputPerM: 40
  },
  "gpt-6-astra": {
    inputPerM: 10,
    cachedInputPerM: 1,
    cacheWritePerM: 12.5,
    cacheWrite12hPerM: 25,
    outputPerM: 50
  },
  "gpt-6.1-sol": {
    inputPerM: 2,
    cachedInputPerM: 0.1,
    cacheWritePerM: 2.5,
    cacheWrite12hPerM: 5,
    outputPerM: 10
  },
  "gpt-6-sol": {
    inputPerM: 2,
    cachedInputPerM: 0.2,
    cacheWritePerM: 2.5,
    cacheWrite12hPerM: 5,
    outputPerM: 10
  },
  "gpt-6-luna": {
    inputPerM: 0.1,
    cachedInputPerM: 0.01,
    cacheWritePerM: 0.125,
    cacheWrite12hPerM: 0.25,
    outputPerM: 0.5
  }
};

/**
 * Resolves the effective price table for `ctx`: the bundled table merged
 * with `config.priceOverrides` (an override replaces its model's whole
 * entry field-by-field), computed once and cached on `ctx.state.prices`.
 *
 * @param ctx - The openai plugin context.
 * @returns The effective price table.
 */
export function getPrices(ctx: OpenaiContext): PriceTable {
  if (ctx.state.prices !== null) return ctx.state.prices;
  const merged: PriceTable = { ...bundledPrices };
  for (const [model, override] of Object.entries(ctx.config.priceOverrides)) {
    merged[model] = { ...merged[model], ...override };
  }
  ctx.state.prices = merged;
  return merged;
}

/**
 * Estimates a token count from a character count using a fixed
 * chars-per-token heuristic (~4 characters per token for English text) — a
 * fast, dependency-free approximation, not a real tokenizer.
 *
 * @param text - The text to estimate.
 * @returns The estimated token count.
 * @example
 * ```ts
 * estimateTokenCount("Hello, world!"); // => 4
 * ```
 */
export function estimateTokenCount(text: string): number {
  return Math.ceil(text.length / HEURISTIC_CHARS_PER_TOKEN);
}

/**
 * Computes a chat-based cost from input/output token counts and a model's
 * per-million-token prices. A model missing from `prices` prices as free
 * (0 USD) — an unpriced/custom model should be added via `config.priceOverrides`.
 *
 * @param prices - The effective price table.
 * @param model - The chat model used.
 * @param inputTokens - Input (prompt) token count.
 * @param outputTokens - Output (completion) token count.
 * @returns The cost in US dollars.
 * @example
 * ```ts
 * estimateChatCostUsd({ "gpt-4o": { inputPerM: 2, outputPerM: 10 } }, "gpt-4o", 1_000_000, 500_000); // 7
 * ```
 */
export function estimateChatCostUsd(
  prices: PriceTable,
  model: string,
  inputTokens: number,
  outputTokens: number
): number {
  const entry = prices[model];
  const inputUsd = (inputTokens / PER_MILLION) * (entry?.inputPerM ?? 0);
  const outputUsd = (outputTokens / PER_MILLION) * (entry?.outputPerM ?? 0);
  return inputUsd + outputUsd;
}

/**
 * Computes a tts cost from a character count and a model's
 * per-million-character price. A model missing from `prices` prices as free
 * (0 USD) — an unpriced/custom model should be added via `config.priceOverrides`.
 *
 * @param prices - The effective price table.
 * @param model - The tts model used.
 * @param characters - The character count of the synthesized text.
 * @returns The cost in US dollars.
 * @example
 * ```ts
 * estimateTtsCostUsd({ "tts-1": { ttsPerMChars: 15 } }, "tts-1", 1_000_000); // 15
 * ```
 */
export function estimateTtsCostUsd(prices: PriceTable, model: string, characters: number): number {
  const entry = prices[model];
  return (characters / PER_MILLION) * (entry?.ttsPerMChars ?? 0);
}

/**
 * Computes the cost of one prompt-gen request from its token split: uncached
 * input at `inputPerM`, cache reads at `cachedInputPerM`, 30-minute writes at
 * `cacheWritePerM`, 12-hour writes at `cacheWrite12hPerM`, output at
 * `outputPerM`, each input-side rate times `tier.input` and the output rate
 * times `tier.output`. A missing cache rate falls back to the next one up
 * (12h → 30m → input; cached → input); a model without prices costs 0 USD.
 *
 * @param entry - The model's prices, if any.
 * @param tokens - The token split.
 * @param tier - Rate multipliers (long context).
 * @returns The cost in US dollars.
 * @example
 * ```ts
 * cacheAwareCostUsd({ inputPerM: 10, cachedInputPerM: 1, outputPerM: 50 }, { uncached: 1e6, cacheReads: 1e6, cacheWrites30m: 0, cacheWrites12h: 0, output: 0 }, { input: 1, output: 1 }); // => 11
 * ```
 */
export function cacheAwareCostUsd(
  entry: Partial<ModelPrice> | undefined,
  tokens: TokenSplit,
  tier: PriceTier
): number {
  // Each rate, with the fallback to the rate above it when the table has none.
  const input = entry?.inputPerM ?? 0;
  const cachedInput = entry?.cachedInputPerM ?? input;
  const write30m = entry?.cacheWritePerM ?? input;
  const write12h = entry?.cacheWrite12hPerM ?? write30m;
  const output = entry?.outputPerM ?? 0;

  // Input side and output side, each at its tier multiplier.
  const inputUsd =
    tokens.uncached * input +
    tokens.cacheReads * cachedInput +
    tokens.cacheWrites30m * write30m +
    tokens.cacheWrites12h * write12h;
  const outputUsd = tokens.output * output;
  return (inputUsd * tier.input + outputUsd * tier.output) / PER_MILLION;
}

/**
 * Token counts of one image answer, split by how each is priced.
 */
export type ImageTokens = {
  /** Input text tokens (the prompt). */
  textIn: number;
  /** Input image tokens (refs and markup). */
  imageIn: number;
  /** Output text tokens. */
  textOut: number;
  /** Output image tokens. */
  imageOut: number;
};

/**
 * Bundled image prices by the sent model id; merged with
 * `config.imagePriceOverrides` at first use. `gpt-image-2.6-sunburst` is the
 * only GPT Image model the key sees. The estimate is a budget upper bound per
 * image: medium (0.15) is above the highest of 41 measured medium calls
 * (0.133); high and auto are a guess (output about 4x medium). xhigh (0.5)
 * and max (0.7) are an upper bound above high, not measured: no paid call has
 * used them. The estimate does not grow with the resolution: 2K is not
 * measured either.
 */
export const bundledImagePrices = {
  "gpt-image-2.6-sunburst": {
    textInPerM: 5,
    imageInPerM: 8,
    textOutPerM: 10,
    imageOutPerM: 30,
    estimateUsd: { low: 0.15, medium: 0.15, high: 0.35, xhigh: 0.5, max: 0.7, auto: 0.35 }
  }
} satisfies ImagePriceTable;

/**
 * Resolves the effective image price table for `ctx`: the bundled table with
 * each row merged field by field with `config.imagePriceOverrides` (an
 * `estimateUsd` override replaces the whole estimate), computed once and
 * cached on `ctx.state.imagePrices`.
 *
 * @param ctx - The openai plugin context.
 * @returns The effective image price table.
 */
export function getImagePrices(ctx: OpenaiContext): ImagePriceTable {
  if (ctx.state.imagePrices !== null) return ctx.state.imagePrices;
  const merged: ImagePriceTable = {};
  for (const [model, price] of Object.entries(bundledImagePrices)) {
    merged[model] = { ...price, ...ctx.config.imagePriceOverrides[model] };
  }
  ctx.state.imagePrices = merged;
  return merged;
}

/**
 * Looks up the prices of an image model.
 *
 * @param ctx - The openai plugin context.
 * @param model - The sent model id.
 * @returns The model's prices.
 * @throws {TerminalProviderError} A 400 when the model has no price row.
 */
export function imagePriceOf(ctx: OpenaiContext, model: string): ImagePrice {
  const price = getImagePrices(ctx)[model];
  if (price === undefined) {
    throw new TerminalProviderError(
      `[ai] openai image model "${model}" has no price.\n  Add its row to bundledImagePrices.`,
      BAD_REQUEST
    );
  }
  return price;
}

/**
 * The budget upper bound of one image: a fixed amount by quality. A
 * token-based estimate would need the size of every ref in image tokens,
 * which is unknown before the call.
 *
 * @param ctx - The openai plugin context.
 * @param model - The sent model id.
 * @param quality - The quality sent.
 * @returns The estimate in US dollars.
 * @throws {TerminalProviderError} A 400 when the model has no price row.
 */
export function estimateImageUsd(
  ctx: OpenaiContext,
  model: string,
  quality: keyof ImagePrice["estimateUsd"]
): number {
  return imagePriceOf(ctx, model).estimateUsd[quality];
}

/**
 * Splits an answer's usage by price kind. A missing count is 0, and without
 * `output_tokens_details` every output token is an image token.
 *
 * @param usage - The answer's usage.
 * @returns The token counts by kind.
 * @example
 * ```ts
 * imageTokensOf({ output_tokens: 1000 }); // => { textIn: 0, imageIn: 0, textOut: 0, imageOut: 1000 }
 * ```
 */
export function imageTokensOf(usage: OpenaiImageUsage): ImageTokens {
  const textIn = usage.input_tokens_details?.text_tokens ?? 0;
  const imageIn = usage.input_tokens_details?.image_tokens ?? 0;
  const details = usage.output_tokens_details;
  if (details === undefined) {
    return { textIn, imageIn, textOut: 0, imageOut: usage.output_tokens ?? 0 };
  }
  return {
    textIn,
    imageIn,
    textOut: details.text_tokens ?? 0,
    imageOut: details.image_tokens ?? 0
  };
}

/**
 * The actual cost of an image answer: its tokens by kind at the model's
 * per-million rates. The formula research2 used on 41 real calls.
 *
 * @param price - The model's prices.
 * @param usage - The answer's usage.
 * @returns The cost in US dollars.
 * @example
 * ```ts
 * imageCostUsd(price, { output_tokens: 1000 }); // => 0.03
 * ```
 */
export function imageCostUsd(price: ImagePrice, usage: OpenaiImageUsage): number {
  const tokens = imageTokensOf(usage);
  return (
    (tokens.textIn * price.textInPerM +
      tokens.imageIn * price.imageInPerM +
      tokens.textOut * price.textOutPerM +
      tokens.imageOut * price.imageOutPerM) /
    PER_MILLION
  );
}
