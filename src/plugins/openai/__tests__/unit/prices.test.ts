import { describe, expect, it } from "vitest";
import {
  bundledImagePrices,
  bundledPrices,
  cacheAwareCostUsd,
  estimateChatCostUsd,
  estimateImageUsd,
  estimateTokenCount,
  estimateTtsCostUsd,
  getImagePrices,
  getPrices,
  imageCostUsd
} from "../../prices";
import { createFakeOpenaiContext } from "./fixtures";

describe("openai unit: prices", () => {
  describe("getPrices", () => {
    it("returns the bundled table merged with no overrides by default", () => {
      const ctx = createFakeOpenaiContext();

      const prices = getPrices(ctx);

      expect(prices["gpt-4o-mini"]).toEqual(bundledPrices["gpt-4o-mini"]);
    });

    it("merges config.priceOverrides field-by-field over the bundled entry", () => {
      const ctx = createFakeOpenaiContext({
        config: { priceOverrides: { "gpt-4o-mini": { inputPerM: 999 } } }
      });

      const prices = getPrices(ctx);

      expect(prices["gpt-4o-mini"]).toEqual({
        inputPerM: 999,
        cachedInputPerM: 0.075,
        outputPerM: 0.6
      });
    });

    it("adds a wholly new model entry from priceOverrides", () => {
      const ctx = createFakeOpenaiContext({
        config: { priceOverrides: { "custom-model": { ttsPerMChars: 42 } } }
      });

      const prices = getPrices(ctx);

      expect(prices["custom-model"]).toEqual({ ttsPerMChars: 42 });
    });

    it("caches the computed table on ctx.state.prices", () => {
      const ctx = createFakeOpenaiContext();

      const first = getPrices(ctx);
      const second = getPrices(ctx);

      expect(first).toBe(second);
      expect(ctx.state.prices).toBe(first);
    });
  });

  describe("estimateTokenCount", () => {
    it("estimates ~1 token per 4 characters, rounding up", () => {
      expect(estimateTokenCount("")).toBe(0);
      expect(estimateTokenCount("abc")).toBe(1);
      expect(estimateTokenCount("abcd")).toBe(1);
      expect(estimateTokenCount("abcde")).toBe(2);
    });
  });

  describe("estimateChatCostUsd", () => {
    it("computes input + output cost from per-million-token prices", () => {
      const prices = { "gpt-4o-mini": { inputPerM: 0.15, outputPerM: 0.6 } };

      const usd = estimateChatCostUsd(prices, "gpt-4o-mini", 1_000_000, 1_000_000);

      expect(usd).toBeCloseTo(0.75, 6);
    });

    it("prices an unlisted model as free (0 USD)", () => {
      const usd = estimateChatCostUsd({}, "unknown-model", 1000, 1000);

      expect(usd).toBe(0);
    });
  });

  describe("estimateTtsCostUsd", () => {
    it("computes cost from a per-million-character price", () => {
      const prices = { "gpt-4o-mini-tts": { ttsPerMChars: 15 } };

      const usd = estimateTtsCostUsd(prices, "gpt-4o-mini-tts", 1_000_000);

      expect(usd).toBeCloseTo(15, 6);
    });

    it("prices an unlisted model as free (0 USD)", () => {
      expect(estimateTtsCostUsd({}, "unknown-model", 1000)).toBe(0);
    });
  });

  describe("cacheAwareCostUsd — rate fallbacks", () => {
    const tokens = {
      uncached: 1_000_000,
      cacheReads: 1_000_000,
      cacheWrites30m: 1_000_000,
      cacheWrites12h: 1_000_000,
      output: 0
    };
    const standard = { input: 1, output: 1 };

    it("prices a missing cached or 30-minute write rate at the input rate", () => {
      expect(cacheAwareCostUsd({ inputPerM: 2 }, tokens, standard)).toBeCloseTo(8, 9);
    });

    it("prices a missing 12-hour write rate at the 30-minute write rate", () => {
      const entry = { inputPerM: 2, cachedInputPerM: 0.5, cacheWritePerM: 3 };

      expect(cacheAwareCostUsd(entry, tokens, standard)).toBeCloseTo(2 + 0.5 + 3 + 3, 9);
    });
  });

  describe("imageCostUsd", () => {
    const price = bundledImagePrices["gpt-image-2.6-sunburst"];

    it("prices the usage of research2 row F17 (D-low) at 0.055862", () => {
      const usd = imageCostUsd(price, {
        input_tokens_details: { text_tokens: 338, image_tokens: 3044 },
        output_tokens: 994,
        output_tokens_details: { image_tokens: 994 }
      });

      expect(usd).toBeCloseTo(0.055_862, 9);
    });

    it("prices all output tokens as image tokens when the answer has no output details", () => {
      expect(imageCostUsd(price, { output_tokens: 1000 })).toBeCloseTo(0.03, 9);
    });

    it("prices the text part of the output at the text-out rate", () => {
      const usd = imageCostUsd(price, {
        output_tokens: 1000,
        output_tokens_details: { text_tokens: 100, image_tokens: 900 }
      });

      expect(usd).toBeCloseTo((100 * 10 + 900 * 30) / 1_000_000, 9);
    });
  });

  describe("estimateImageUsd and getImagePrices", () => {
    it("replaces the whole per-quality estimate with an override", () => {
      const estimateUsd = { low: 0.2, medium: 0.2, high: 0.4, xhigh: 0.6, max: 0.8, auto: 0.4 };
      const ctx = createFakeOpenaiContext({
        config: { imagePriceOverrides: { "gpt-image-2.6-sunburst": { estimateUsd } } }
      });

      expect(estimateImageUsd(ctx, "gpt-image-2.6-sunburst", "medium")).toBe(0.2);
    });

    it("merges an override field by field, keeping the other rates", () => {
      const ctx = createFakeOpenaiContext({
        config: { imagePriceOverrides: { "gpt-image-2.6-sunburst": { imageOutPerM: 60 } } }
      });

      expect(getImagePrices(ctx)["gpt-image-2.6-sunburst"]).toEqual({
        ...bundledImagePrices["gpt-image-2.6-sunburst"],
        imageOutPerM: 60
      });
    });

    it("refuses a model with no price row instead of pricing it NaN", () => {
      const ctx = createFakeOpenaiContext();

      expect(() => estimateImageUsd(ctx, "gpt-image-9", "medium")).toThrow(
        '[ai] openai image model "gpt-image-9" has no price.\n  Add its row to bundledImagePrices.'
      );
    });
  });
});
