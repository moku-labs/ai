/**
 * @file fal image prices — USD per image; root `prices.ts` adds the `image:` prefix.
 */
import { missingPriceError } from "../prices";
import type { ImageAlias } from "./models";

/**
 * Bundled USD-per-image prices by `<alias>` or `<alias>@<resolution>`, from the
 * fal model pages. Override with `image:<key>` in `config.priceOverrides`.
 *
 * @example
 * ```ts
 * imagePrices["nano-banana-pro@4K"]; // => 0.3
 * ```
 */
export const imagePrices: Readonly<Record<string, number>> = {
  "nano-banana-pro@1K": 0.15,
  "nano-banana-pro@2K": 0.15,
  "nano-banana-pro@4K": 0.3,
  // Not listed by fal (partner billing in units, checked 2026-10-26): Nano Banana Pro's prices, an upper bound.
  "nano-banana-2.1@1K": 0.15,
  "nano-banana-2.1@2K": 0.15,
  "nano-banana-2.1@4K": 0.3,
  "seedream-4.5-edit": 0.04,
  "gpt-image-2.5": 0.05,
  // Not listed by fal: its high-quality token table interpolated to 2048x2048 (the largest 2K size).
  "gpt-image-2.5@2K": 0.06,
  // fal 2.6 token table (2026-12-09): 1920x1072 high ≈ 0.039 of image output; refs and
  // reasoning tokens come on top, so the 2.5 prices are kept as the upper bound.
  "gpt-image-2.6": 0.05,
  "gpt-image-2.6@2K": 0.06,
  // Budget upper bounds above the measured 0.098 at 2K (fal bills the real cost, read from `usage.cost`).
  // 4K and 8K are a guess from fal's note that the cost grows with the resolution.
  "nano-banana-3@1K": 0.15,
  "nano-banana-3@2K": 0.15,
  "nano-banana-3@4K": 0.3,
  "nano-banana-3@8K": 0.6
};

/**
 * GPT Image price factor by quality, over the bundled `high` price. fal's
 * table (2026-09-30) is the same ratio at every size: xhigh ≈ 1.78 × high,
 * max = 4 × high. Lower qualities keep the `high` price, an upper bound.
 */
const GPT_QUALITY_FACTORS: Readonly<Record<string, number>> = { xhigh: 1.78, max: 4 };

/** Micro-dollars per dollar: image prices are rounded to whole micro-dollars. */
const MICRO_DOLLARS = 1_000_000;

/** The aliases whose price scales by `params.quality`: 2.6 keeps 2.5's ratios (fal table, 2026-12-09). */
const GPT_ALIASES: ReadonlySet<string> = new Set<ImageAlias>(["gpt-image-2.5", "gpt-image-2.6"]);

/**
 * Price factor of `params.quality` for a model: {@link GPT_QUALITY_FACTORS}
 * for GPT Image, else 1.
 *
 * @param alias - The image model alias.
 * @param quality - `params.quality` when it is a string.
 * @returns The factor applied to the table price.
 * @example
 * ```ts
 * imageQualityFactor("gpt-image-2.5", "xhigh"); // => 1.78
 * ```
 */
export function imageQualityFactor(alias: string, quality: string | undefined): number {
  // Own keys only: "constructor" or "__proto__" must not reach the prototype.
  if (!GPT_ALIASES.has(alias) || quality === undefined) return 1;
  if (!Object.hasOwn(GPT_QUALITY_FACTORS, quality)) return 1;
  return GPT_QUALITY_FACTORS[quality] ?? 1;
}

/**
 * USD for one image: `image:<alias>@<resolution>` when a resolution is
 * planned, then `image:<alias>`.
 *
 * @param prices - The merged price table (prefixed keys).
 * @param alias - The image model alias.
 * @param resolution - The planned resolution, if any.
 * @returns USD per image.
 * @throws {TerminalProviderError} When no key matches.
 * @example
 * ```ts
 * imagePriceOf({ "image:gpt-image-2.5": 0.05 }, "gpt-image-2.5", "2K"); // => 0.05 (no @2K row in this table)
 * ```
 */
export function imagePriceOf(
  prices: Readonly<Record<string, number>>,
  alias: string,
  resolution: string | undefined
): number {
  const keys = resolution === undefined ? [alias] : [`${alias}@${resolution}`, alias];
  for (const key of keys) {
    const price = prices[`image:${key}`];
    if (price !== undefined) return price;
  }
  throw missingPriceError("image", alias);
}

/**
 * USD for one image of a request: the table price by alias and resolution,
 * times the quality factor, rounded to whole micro-dollars.
 *
 * @param prices - The merged price table (prefixed keys).
 * @param alias - The image model alias.
 * @param resolution - The planned resolution, if any.
 * @param quality - `params.quality` when it is a string.
 * @returns USD per image.
 * @throws {TerminalProviderError} When no price key matches.
 * @example
 * ```ts
 * imageCostUsd({ "image:gpt-image-2.5": 0.05 }, "gpt-image-2.5", undefined, "xhigh"); // => 0.089
 * ```
 */
export function imageCostUsd(
  prices: Readonly<Record<string, number>>,
  alias: string,
  resolution: string | undefined,
  quality: string | undefined
): number {
  const usd = imagePriceOf(prices, alias, resolution) * imageQualityFactor(alias, quality);
  return Math.round(usd * MICRO_DOLLARS) / MICRO_DOLLARS;
}
