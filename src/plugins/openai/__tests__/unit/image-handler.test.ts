import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { APIConnectionTimeoutError, APIError, RateLimitError } from "openai";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ImageFile, ImageRequest } from "../../../image/contract";
import { FlaggedProviderError, RetryableProviderError, TerminalProviderError } from "../../errors";
import { createImageHandler } from "../../image/handler";
import type { Config } from "../../types";
import type { FakeOpenaiClientOverrides } from "./fixtures";
import {
  createFakeOpenaiClient,
  createFakeOpenaiContext,
  IMAGE_BYTES,
  imageAnswer,
  imageAnswerWithoutUsage
} from "./fixtures";

const UNRESOLVED_MESSAGE =
  "[ai] openai image got an unresolved reference.\n  Run the item through app.runner, or pass { path, mimeType, hash } files.";

let directory: string;
let face: ImageFile;
let plate: ImageFile;
let markup: ImageFile;

/**
 * A `$file` reference the runner has not resolved yet, typed as the file it
 * will become: the runner estimates this form.
 *
 * @returns The unresolved reference.
 */
function unresolved(): ImageFile {
  return { $file: "fix.png" } as unknown as ImageFile;
}

/**
 * A handler over a fake client, with the context and the recorded calls.
 *
 * @param overrides - Overrides of the fake client.
 * @param config - Config overrides of the context.
 * @returns The handler, the context and the client's recorded calls.
 */
function setup(overrides: FakeOpenaiClientOverrides = {}, config: Partial<Config> = {}) {
  const fake = createFakeOpenaiClient(overrides);
  const ctx = createFakeOpenaiContext({ state: { client: fake.client }, config });
  return { handler: createImageHandler(ctx), ctx, ...fake };
}

/**
 * Fake client overrides whose image endpoints throw `error`.
 *
 * @param error - What the SDK throws.
 * @returns The overrides.
 */
function sdkFailure(error: unknown): FakeOpenaiClientOverrides {
  return {
    imageImpl: async (): Promise<never> => {
      throw error;
    }
  };
}

/**
 * Runs `action` and returns what it rejected with.
 *
 * @param action - The call that must reject.
 * @returns The rejection.
 */
async function rejectionOf(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection, the call resolved");
}

beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), "moku-openai-image-"));
  const make = (name: string, content: string): ImageFile => {
    const file = path.join(directory, name);
    writeFileSync(file, content);
    return { path: file, mimeType: "image/png", hash: `sha256:${name}` };
  };
  face = make("face.png", "face-bytes");
  plate = make("plate.png", "plate-bytes");
  markup = make("fix.markup.png", "markup-bytes");
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("openai unit: image handler", () => {
  describe("execute: the call", () => {
    it("edits with the refs as image files named by basename and the markup as its own file", async () => {
      const { handler, imageEditCalls, imageGenerateCalls } = setup();

      await handler.execute({ prompt: "fix the hand", refs: [face, plate], markup }, {});

      const params = imageEditCalls[0]?.params;
      expect(imageGenerateCalls).toHaveLength(0);
      expect(params?.image.map(file => file.name)).toEqual(["face.png", "plate.png"]);
      expect(params?.markup?.name).toBe("fix.markup.png");
      expect(params).toMatchObject({
        model: "gpt-image-2.6-sunburst",
        prompt: "fix the hand",
        size: "1088x1920",
        quality: "medium",
        n: 1
      });
    });

    it("sends no markup key when the request has none", async () => {
      const { handler, imageEditCalls } = setup();

      await handler.execute({ prompt: "p", refs: [face] }, {});

      expect(Object.hasOwn(imageEditCalls[0]?.params ?? {}, "markup")).toBe(false);
    });

    it("generates without refs, never calling the edit endpoint", async () => {
      const { handler, imageEditCalls, imageGenerateCalls } = setup();

      const result = await handler.execute({ prompt: "a bar at night" }, {});

      expect(imageEditCalls).toHaveLength(0);
      expect(imageGenerateCalls[0]?.params).toMatchObject({ prompt: "a bar at night" });
      expect(Object.hasOwn(imageGenerateCalls[0]?.params ?? {}, "image")).toBe(false);
      expect([...result.image]).toEqual(IMAGE_BYTES);
    });

    it("carries the image timeout, not the 60 s one, and the caller's signal", async () => {
      const { handler, imageGenerateCalls } = setup();
      const controller = new AbortController();

      await handler.execute({ prompt: "p" }, { signal: controller.signal });

      expect(imageGenerateCalls[0]?.options).toEqual({
        signal: controller.signal,
        timeout: 300_000
      });
    });

    it("leaves the signal key out when the caller has none", async () => {
      const { handler, imageGenerateCalls } = setup({}, { imageTimeoutMs: 1234 });

      await handler.execute({ prompt: "p" }, {});

      expect(imageGenerateCalls[0]?.options).toEqual({ timeout: 1234 });
      expect(Object.hasOwn(imageGenerateCalls[0]?.options ?? {}, "signal")).toBe(false);
    });
  });

  describe("execute: refusals before any call", () => {
    it("refuses a mask, the client is never called", async () => {
      const { handler, imageEditCalls, imageGenerateCalls } = setup();

      const error = await rejectionOf(() =>
        handler.execute({ prompt: "p", refs: [face], mask: markup }, {})
      );

      expect(error).toBeInstanceOf(TerminalProviderError);
      expect((error as Error).message).toContain("does not take input.mask");
      expect(imageEditCalls).toHaveLength(0);
      expect(imageGenerateCalls).toHaveLength(0);
    });

    it.each([
      ["a ref", { prompt: "p", refs: [unresolved()] }],
      ["the markup", { prompt: "p", refs: [face], markup: unresolved() }]
    ] satisfies [
      string,
      ImageRequest
    ][])("refuses an unresolved %s, the client is never called", async (_name, request) => {
      const { handler, imageEditCalls } = setup();

      const error = await rejectionOf(() => handler.execute(request, {}));

      expect(error).toBeInstanceOf(TerminalProviderError);
      expect((error as TerminalProviderError).status).toBe(400);
      expect((error as Error).message).toBe(UNRESOLVED_MESSAGE);
      expect(imageEditCalls).toHaveLength(0);
    });
  });

  describe("estimate", () => {
    it("throws each edit-file refusal, so the budget gate stops a bad item", () => {
      const { handler } = setup();

      expect(() => handler.estimate({ prompt: "p", refs: [face], markup, mask: markup })).toThrow(
        "takes input.markup or input.mask, not both"
      );
      expect(() => handler.estimate({ prompt: "p", markup })).toThrow("but there are no refs");
      expect(() => handler.estimate({ prompt: "p", refs: [face], mask: markup })).toThrow(
        "does not take input.mask"
      );
    });

    it("prices an unresolved markup and refs, the runner plans the unresolved form", () => {
      const { handler } = setup();

      const estimate = handler.estimate({
        prompt: "p",
        refs: [unresolved()],
        markup: unresolved()
      });

      expect(estimate).toEqual({ usd: 0.15 });
    });

    it("returns the per-quality upper bound", () => {
      const { handler } = setup();

      expect(handler.estimate({ prompt: "p", params: { quality: "high" } })).toEqual({ usd: 0.35 });
    });

    it.each([
      ["xhigh", 0.5],
      ["max", 0.7]
    ])("returns an upper bound above high for quality %s", (quality, usd) => {
      const { handler } = setup();

      expect(handler.estimate({ prompt: "p", params: { quality } })).toEqual({ usd });
    });
  });

  describe("execute: the result", () => {
    it.each([
      ["jpeg", "image/jpeg"],
      ["webp", "image/webp"],
      [undefined, "image/png"]
    ])("answers the MIME type of output_format %s as %s", async (format, mimeType) => {
      const { handler } = setup();
      const params = format === undefined ? {} : { output_format: format };

      const result = await handler.execute({ prompt: "p", params }, {});

      expect(result.mimeType).toBe(mimeType);
    });

    it("costs the answer's usage and describes the call without the prompt", async () => {
      const { handler } = setup();

      const result = await handler.execute(
        { prompt: "SECRET_PROMPT_TEXT", refs: [face], markup },
        {}
      );

      expect(result.costUsd).toBeCloseTo(0.055_862, 9);
      expect(result.meta).toEqual({
        model: "gpt-image-2.6-sunburst",
        endpoint: "edits",
        size: "1088x1920",
        quality: "medium",
        usage: { textIn: 338, imageIn: 3044, textOut: 0, imageOut: 994 }
      });
      expect(JSON.stringify(result.meta)).not.toContain("SECRET_PROMPT_TEXT");
    });

    it("names the generations endpoint in meta for a call without refs", async () => {
      const { handler } = setup();

      const result = await handler.execute({ prompt: "p" }, {});

      expect(result.meta).toMatchObject({ endpoint: "generations" });
    });

    it.each([[{ data: [] }], [{}]])("refuses an answer with no image: %j", async answer => {
      const { handler } = setup({ imageResult: answer });

      const error = await rejectionOf(() => handler.execute({ prompt: "p" }, {}));

      expect((error as Error).message).toBe(
        "[ai] OpenAI returned no image.\n  Expected data[0].b64_json in the response."
      );
    });

    it("costs the estimate when the answer has no usage, logging it once per model", async () => {
      const { handler, ctx } = setup({ imageResult: imageAnswerWithoutUsage() });

      const first = await handler.execute({ prompt: "p" }, {});
      await handler.execute({ prompt: "p" }, {});

      expect(first.costUsd).toBe(0.15);
      expect(Object.hasOwn(first.meta ?? {}, "usage")).toBe(false);
      const noUsageLogs = vi
        .mocked(ctx.log.warn)
        .mock.calls.filter(call => call[0] === "openai:image:no-usage");
      expect(noUsageLogs).toEqual([["openai:image:no-usage", { model: "gpt-image-2.6-sunburst" }]]);
    });

    it("prices the answer at a price override", async () => {
      const { handler } = setup(
        { imageResult: imageAnswer() },
        { imagePriceOverrides: { "gpt-image-2.6-sunburst": { imageOutPerM: 60 } } }
      );

      const result = await handler.execute({ prompt: "p" }, {});

      // 338 text in at 5, 3044 image in at 8, 994 image out at 60.
      expect(result.costUsd).toBeCloseTo((338 * 5 + 3044 * 8 + 994 * 60) / 1_000_000, 9);
    });
  });

  describe("execute: provider errors", () => {
    it.each([
      ["401", new APIError(401, {}, "no", new Headers()), TerminalProviderError, 401],
      ["403", new APIError(403, {}, "no", new Headers()), TerminalProviderError, 403],
      ["429", new RateLimitError(429, {}, "slow", new Headers()), RetryableProviderError, 429]
    ])("maps an SDK %s to its provider error with the status", async (_name, error, Class, status) => {
      const { handler } = setup(sdkFailure(error));

      const caught = await rejectionOf(() => handler.execute({ prompt: "p" }, {}));

      expect(caught).toBeInstanceOf(Class);
      expect((caught as { status: number }).status).toBe(status);
    });

    it("maps moderation_blocked to a flagged error", async () => {
      const blocked = new APIError(400, { code: "moderation_blocked" }, "blocked", new Headers());
      const { handler } = setup(sdkFailure(blocked));

      const caught = await rejectionOf(() => handler.execute({ prompt: "p" }, {}));

      expect(caught).toBeInstanceOf(FlaggedProviderError);
    });

    it("turns a timeout into a terminal 408, a billed call is never retried", async () => {
      const { handler, ctx } = setup(sdkFailure(new APIConnectionTimeoutError()));

      const caught = await rejectionOf(() => handler.execute({ prompt: "p" }, {}));

      expect(caught).toBeInstanceOf(TerminalProviderError);
      expect((caught as TerminalProviderError).status).toBe(408);
      expect((caught as Error).message).toBe(
        "[ai] OpenAI image request timed out.\n  The call may be billed; it is not retried."
      );
      expect(ctx.log.warn).toHaveBeenCalledWith("openai:image:failed", {
        errorType: "terminal",
        status: 408
      });
    });
  });
});
