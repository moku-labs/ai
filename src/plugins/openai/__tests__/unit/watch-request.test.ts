import { describe, expect, it } from "vitest";
import type { WatchReader, WatchRequest } from "../../../watch/contract";
import { TerminalProviderError } from "../../errors";
import { buildWatchBody, firstMessage, planWatch, watchModelOf } from "../../watch/request";
import { REQUEST, TAKE } from "./watch-fixtures";

const read: WatchReader = async () => ({});

/**
 * The error a bad request is refused with.
 *
 * @param overrides - The bad fields.
 * @returns What was thrown.
 * @example
 * ```ts
 * refusalOf({ videos: [] });
 * ```
 */
function refusalOf(overrides: Partial<WatchRequest>): unknown {
  try {
    return planWatch({ ...REQUEST, ...overrides }, read);
  } catch (error) {
    return error;
  }
}

describe("openai unit: watch request", () => {
  it("fills the defaults, and takes the openai/ alias", () => {
    expect(planWatch({ ...REQUEST, model: "openai/gpt-6.3-astra" }, read)).toEqual({
      model: "gpt-6.3-astra",
      effort: "medium",
      maxTokens: 12_000,
      maxTurns: 30
    });
  });

  it("takes the effort, the output limit and the turns of the request", () => {
    const params = { reasoning: "xhigh", max_tokens: 500 };
    expect(planWatch({ ...REQUEST, params, maxTurns: 2 }, read)).toMatchObject({
      effort: "xhigh",
      maxTokens: 500,
      maxTurns: 2
    });
  });

  it.each<[string, Partial<WatchRequest>, string]>([
    ["a model without video", { model: "gpt-6-astra" }, "Use gpt-6.3-astra."],
    ["no cost limit", { maxCostUsd: 0 }, "cost limit"],
    ["a cost limit that is not a number", { maxCostUsd: Number.NaN }, "cost limit"],
    ["an empty prompt", { prompt: "  " }, "needs a prompt"],
    ["no video", { videos: [] }, "needs a video"],
    ["one id twice", { videos: [TAKE, TAKE] }, "video id twice"],
    ["an empty id", { videos: [{ ...TAKE, id: "" }] }, "1 to 64 bytes"],
    ["an id of 65 bytes", { videos: [{ ...TAKE, id: `a${"é".repeat(32)}` }] }, "1 to 64 bytes"],
    ["fromSec at the end", { videos: [{ ...TAKE, fromSec: 4.5 }] }, "no seconds to watch"],
    ["a negative fromSec", { videos: [{ ...TAKE, fromSec: -1 }] }, "no seconds to watch"],
    [
      "a length that is not a number",
      { videos: [{ ...TAKE, durationSec: Number.NaN }] },
      "seconds"
    ],
    ["no width", { videos: [{ ...TAKE, width: 0 }] }, "size or frame rate"],
    ["half a pixel of height", { videos: [{ ...TAKE, height: 1.5 }] }, "size or frame rate"],
    ["no frame rate", { videos: [{ ...TAKE, fps: 0 }] }, "size or frame rate"],
    ["an unknown effort", { params: { reasoning: "off" } }, "params.reasoning"],
    ["fewer output tokens than OpenAI takes", { params: { max_tokens: 15 } }, "params.max_tokens"],
    ["no turns", { maxTurns: 0 }, "maxTurns"]
  ])("refuses %s with a terminal 400", (_name, overrides, words) => {
    const error = refusalOf(overrides);
    expect(error).toBeInstanceOf(TerminalProviderError);
    expect(error).toMatchObject({ status: 400, message: expect.stringContaining(words) });
  });

  it("takes an id of exactly 64 bytes", () => {
    expect(refusalOf({ videos: [{ ...TAKE, id: "é".repeat(32) }] })).toMatchObject({
      maxTurns: 30
    });
  });

  it("refuses a watch without a reader, as a build file would make", () => {
    expect(() => planWatch(REQUEST, undefined)).toThrow("needs a reader");
  });

  it("checks the model for an estimate too", () => {
    expect(() => watchModelOf({ model: "gpt-4o", maxCostUsd: 1 })).toThrow("cannot watch a video");
  });

  it("sends each picture after its label, then the videos, then the prompt", () => {
    const pictures = [
      { path: "a.jpg", mimeType: "image/jpeg", label: "The hero" },
      { path: "b.jpg", mimeType: "image/jpeg" }
    ];
    expect(firstMessage({ ...REQUEST, pictures }, ["data:a", "data:b"]).content).toEqual([
      { type: "input_text", text: "The hero:" },
      { type: "input_image", image_url: "data:a", detail: "high" },
      { type: "input_image", image_url: "data:b", detail: "high" },
      { type: "input_video_reference", execution: "client", video_id: "take" },
      { type: "input_text", text: "Watch take." }
    ]);
  });

  it("stores nothing, asks for the encrypted reasoning and offers the client-side tool", () => {
    const body = buildWatchBody(planWatch(REQUEST, read), [], false);
    expect(body).toEqual({
      model: "gpt-6.3-astra",
      input: [],
      store: false,
      include: ["reasoning.encrypted_content"],
      reasoning: { effort: "medium" },
      max_output_tokens: 12_000,
      tools: [{ type: "video_read", execution: "client" }]
    });
  });
});
