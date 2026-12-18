import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { APIConnectionTimeoutError, APIError, RateLimitError } from "openai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WatchReader, WatchStep, WatchTurn } from "../../../watch/contract";
import { FlaggedProviderError, RetryableProviderError, TerminalProviderError } from "../../errors";
import type { OpenaiClient, OpenaiResponse, OpenaiWatchRequestBody } from "../../types";
import { createWatchHandler } from "../../watch/handler";
import { createFakeOpenaiClient, createFakeOpenaiContext, textResponse } from "./fixtures";
import { callsResponse, REQUEST, readCall, wavOf } from "./watch-fixtures";

const media = { frames: { fps: 2, images: [new Uint8Array([1])] }, audio: wavOf(1) };

/** An answer, or an error to throw. */
type Reply = OpenaiResponse | Error;

/**
 * A handler whose model gives the replies in order; the last one repeats.
 *
 * @param replies - The replies.
 * @returns The handler, the bodies it sent and the context.
 * @example
 * ```ts
 * const { handler, bodies } = setup(callsResponse([readCall("c1")]), textResponse("fine"));
 * ```
 */
function setup(...replies: Reply[]) {
  let sent = 0;
  const responsesImpl: OpenaiClient["responses"]["create"] = async () => {
    const reply = replies[Math.min(sent, replies.length - 1)];
    sent += 1;
    if (reply === undefined || reply instanceof Error) throw reply;
    return reply;
  };
  const { client, responsesCalls } = createFakeOpenaiClient({ responsesImpl });
  const ctx = createFakeOpenaiContext({ apiKey: "sk-test", state: { client } });
  const read = vi.fn<WatchReader>(async () => media);
  return {
    handler: createWatchHandler(ctx),
    ctx,
    read,
    calls: responsesCalls,
    bodyOf: (index: number) => responsesCalls[index]?.params as OpenaiWatchRequestBody
  };
}

/** The cost of the default usage of `callsResponse`: 1000 in at 8, 100 out at 40. */
const TURN_USD = 0.012;

const reads = callsResponse([
  { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "ENC" },
  readCall("c1")
]);

describe("openai unit: watch handler", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("the conversation", () => {
    it("sends the whole answer back, reasoning first, then the read", async () => {
      const { handler, read, bodyOf, calls } = setup(reads, textResponse("fine"));

      const result = await handler.execute(REQUEST, { read });

      expect(calls).toHaveLength(2);
      expect(bodyOf(0).input).toHaveLength(1);
      expect(bodyOf(1).input.slice(0, 1)).toEqual(bodyOf(0).input);
      expect(bodyOf(1).input.slice(1)).toMatchObject([
        { type: "reasoning", encrypted_content: "ENC" },
        { type: "video_read_call", call_id: "c1" },
        { type: "video_read_call_output", call_id: "c1", output: { frames: [{}], audio: {} } }
      ]);
      expect(result).toMatchObject({
        text: "fine",
        finishReason: "stop",
        turns: 2,
        reads: [{ video: "take", frames: 1, audioSec: 1 }],
        meta: { model: "gpt-6.3-astra" }
      });
    });

    it("adds up the cost and the tokens of every call, cached input at its own rate", async () => {
      const usage = {
        input_tokens: 10_000,
        output_tokens: 200,
        input_tokens_details: { cached_tokens: 9000, cache_write_tokens: 500 }
      };
      const { handler, read } = setup(reads, textResponse("fine", usage));

      const result = await handler.execute(REQUEST, { read });

      // 500 new at 8, 9000 cached at 0.4, 500 written at 10, 200 out at 40, per 1M.
      expect(result.costUsd).toBeCloseTo(TURN_USD + 0.004 + 0.0036 + 0.005 + 0.008, 10);
      expect(result.usage).toEqual({
        promptTokens: 11_000,
        completionTokens: 300,
        cachedTokens: 9000,
        cacheWriteTokens: 500
      });
    });

    it("pays the long-context price above 272K input tokens", async () => {
      const usage = { input_tokens: 300_000, output_tokens: 1000 };
      const { handler, read } = setup(textResponse("fine", usage));
      const { costUsd } = await handler.execute({ ...REQUEST, maxCostUsd: 9 }, { read });
      expect(costUsd).toBeCloseTo(0.3 * 16 + 0.001 * 60, 10);
    });

    it("makes the model answer after the call that reached the cost limit", async () => {
      const { handler, read, bodyOf } = setup(reads, reads, textResponse("seen enough"));

      const result = await handler.execute({ ...REQUEST, maxCostUsd: TURN_USD * 2 }, { read });

      expect(bodyOf(1)).not.toHaveProperty("tool_choice");
      expect(bodyOf(2).tool_choice).toBe("none");
      expect(bodyOf(2).input.at(-1)).toMatchObject({
        output: expect.stringContaining("the budget is used")
      });
      expect(read).toHaveBeenCalledTimes(1);
      expect(result.text).toBe("seen enough");
    });

    it("makes the last turn answer and never sends one more", async () => {
      const { handler, read, bodyOf, calls } = setup(reads);
      const result = await handler.execute({ ...REQUEST, maxTurns: 2 }, { read });
      expect(calls).toHaveLength(2);
      expect(bodyOf(1).tool_choice).toBe("none");
      expect(result).toMatchObject({ text: "", turns: 2 });
    });

    it("ends on a cut answer, whose calls cannot be sent back", async () => {
      const cut: OpenaiResponse = {
        ...reads,
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" }
      };
      const { handler, read, calls } = setup(cut);
      const result = await handler.execute(REQUEST, { read });
      expect(calls).toHaveLength(1);
      expect(read).not.toHaveBeenCalled();
      expect(result.finishReason).toBe("length");
    });

    it("never reports a function call it did not offer as the reason", async () => {
      const call = { type: "function_call", call_id: "f1", name: "x", arguments: "{}" };
      const { handler, read } = setup(callsResponse([call]));
      const result = await handler.execute(REQUEST, { read });
      expect(result.finishReason).toBe("other");
    });

    it("sends the pictures as data URLs", async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "openai-watch-"));
      try {
        const file = path.join(dir, "hero.jpg");
        writeFileSync(file, new Uint8Array([1]));
        const { handler, read, bodyOf } = setup(textResponse("fine"));
        const pictures = [{ path: file, mimeType: "image/jpeg", label: "Hero" }];
        await handler.execute({ ...REQUEST, pictures }, { read });
        expect(bodyOf(0).input[0]).toMatchObject({
          content: [{ text: "Hero:" }, { image_url: "data:image/jpeg;base64,AQ==" }, {}, {}]
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("the step", () => {
    it("replays recorded turns without a call, counts their cost and goes on live", async () => {
      const journal = new Map<string, string>();
      const record: WatchStep = async (key, work) => {
        const saved = journal.get(key);
        if (saved !== undefined) return JSON.parse(saved) as WatchTurn;
        const turn = await work();
        journal.set(key, JSON.stringify(turn));
        return turn;
      };
      const first = setup(reads, new APIError(400, {}, "bad", new Headers()));
      await expect(
        first.handler.execute(REQUEST, { read: first.read, step: record })
      ).rejects.toThrow();
      expect([...journal.keys()]).toEqual(["model:1"]);

      const second = setup(textResponse("fine"));
      const result = await second.handler.execute(REQUEST, { read: second.read, step: record });

      expect(second.calls).toHaveLength(1);
      expect(second.bodyOf(0)).toEqual(first.bodyOf(1));
      expect(result.turns).toBe(2);
      expect(result.costUsd).toBeGreaterThan(TURN_USD);
    });

    it("shows the cost of a refused answer before the refusal is thrown", async () => {
      const refused = callsResponse([
        { type: "message", content: [{ type: "refusal", refusal: "no" }] }
      ]);
      const costs: number[] = [];
      const { handler, read } = setup(refused);
      const step: WatchStep = async (_key, work) => {
        const turn = await work();
        costs.push(turn.costUsd);
        return turn;
      };
      await expect(handler.execute(REQUEST, { read, step })).rejects.toThrow(FlaggedProviderError);
      expect(costs).toEqual([TURN_USD]);
    });

    it("gives the step's own signal to the call", async () => {
      const { handler, read, calls } = setup(textResponse("fine"));
      const { signal } = new AbortController();
      await handler.execute(REQUEST, { read, step: (_key, work) => work(signal) });
      expect(calls[0]?.options).toMatchObject({ signal, timeout: 600_000 });
    });
  });

  describe("failures", () => {
    it("sends a 429 and a 500 again after 8 and 16 seconds, as one turn", async () => {
      vi.useFakeTimers();
      const { handler, read, calls } = setup(
        new RateLimitError(429, {}, "slow", new Headers()),
        new APIError(500, {}, "down", new Headers()),
        textResponse("fine")
      );
      const running = handler.execute(REQUEST, { read });

      await vi.advanceTimersByTimeAsync(7999);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(15_999);
      expect(calls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);

      expect(await running).toMatchObject({ text: "fine", turns: 1 });
    });

    it("waits as long as Retry-After says", async () => {
      vi.useFakeTimers();
      const headers = new Headers({ "retry-after": "30" });
      const { handler, read, calls } = setup(
        new RateLimitError(429, {}, "slow", headers),
        textResponse("fine")
      );
      const running = handler.execute(REQUEST, { read });
      await vi.advanceTimersByTimeAsync(29_999);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await running;
      expect(calls).toHaveLength(2);
    });

    it("waits as long as Retry-After says on a 503 too", async () => {
      vi.useFakeTimers();
      const headers = new Headers({ "retry-after": "60" });
      const { handler, read, calls } = setup(
        new APIError(503, {}, "busy", headers),
        textResponse("fine")
      );
      const running = handler.execute(REQUEST, { read });
      await vi.advanceTimersByTimeAsync(59_999);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await running;
      expect(calls).toHaveLength(2);
    });

    it("cancels the call on the caller's abort when the step has its own signal", async () => {
      const caller = new AbortController();
      const { handler, read, calls } = setup(textResponse("fine"));
      const { signal } = new AbortController();
      const step: WatchStep = (_key, work) => work(signal);
      await handler.execute(REQUEST, { read, step, signal: caller.signal });
      caller.abort();
      expect(calls[0]?.options?.signal?.aborted).toBe(true);
    });

    it("gives up after the third send", async () => {
      vi.useFakeTimers();
      const { handler, read, calls } = setup(new APIError(500, {}, "down", new Headers()));
      const failed = expect(handler.execute(REQUEST, { read })).rejects.toThrow(
        RetryableProviderError
      );
      await vi.advanceTimersByTimeAsync(60_000);
      await failed;
      expect(calls).toHaveLength(3);
    });

    it("ends the wait at once on an abort", async () => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const { handler, read, calls } = setup(new APIError(500, {}, "down", new Headers()));
      const failed = expect(
        handler.execute(REQUEST, { read, signal: controller.signal })
      ).rejects.toThrow("stopped");
      await vi.advanceTimersByTimeAsync(1000);
      controller.abort(new Error("stopped"));
      await failed;
      expect(calls).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("makes no call once aborted between two turns", async () => {
      const controller = new AbortController();
      const { handler, calls } = setup(reads);
      const read: WatchReader = async () => {
        controller.abort(new Error("stopped"));
        return media;
      };
      await expect(handler.execute(REQUEST, { read, signal: controller.signal })).rejects.toThrow(
        "stopped"
      );
      expect(calls).toHaveLength(1);
    });

    it("never sends a timed out call again: it may be billed", async () => {
      const { handler, read, calls } = setup(new APIConnectionTimeoutError());
      const failure: unknown = await handler.execute(REQUEST, { read }).catch(error => error);
      expect(failure).toBeInstanceOf(TerminalProviderError);
      expect(failure).toMatchObject({ status: 408 });
      expect(calls).toHaveLength(1);
    });

    it.each([
      ["code", { code: "project_spend_limit_exceeded" }, "project_spend_limit_exceeded"],
      ["type", { type: "insufficient_quota" }, "insufficient_quota"]
    ])("never sends a 429 for money again, known by its %s", async (_name, body, code) => {
      const { handler, read, calls } = setup(new RateLimitError(429, body, "no", new Headers()));
      await expect(handler.execute(REQUEST, { read })).rejects.toMatchObject({
        status: 402,
        message: expect.stringContaining(`insufficient quota (${code})`)
      });
      expect(calls).toHaveLength(1);
    });

    it.each<[string, unknown]>([
      ["no usage", { status: "completed", output: [] }],
      ["half a usage", { status: "completed", output: [], usage: { input_tokens: 5 } }],
      ["no output", { status: "completed", usage: { input_tokens: 5, output_tokens: 5 } }]
    ])("stops on an answer with %s: the limit could not hold", async (_name, answer) => {
      const { handler, read, calls } = setup(answer as OpenaiResponse);
      await expect(handler.execute(REQUEST, { read })).rejects.toThrow("Its cost is not known.");
      expect(calls).toHaveLength(1);
    });

    it("names the code of a failed answer without counts", async () => {
      const failed = { status: "failed", error: { code: "server_error" }, output: [] };
      const { handler, read } = setup(failed as unknown as OpenaiResponse);
      await expect(handler.execute(REQUEST, { read })).rejects.toThrow("(server_error)");
    });

    it("logs what was spent before a failure, without the answer or the error text", async () => {
      const { handler, read, ctx } = setup(reads, new APIError(400, {}, "SECRET", new Headers()));
      await expect(handler.execute(REQUEST, { read })).rejects.toThrow(TerminalProviderError);
      expect(ctx.log.warn).toHaveBeenCalledWith("openai:watch:failed", {
        errorType: "terminal",
        status: 400,
        turns: 1,
        costUsd: TURN_USD
      });
      expect(JSON.stringify(vi.mocked(ctx.log.warn).mock.calls)).not.toContain("SECRET");
    });

    it("goes on after a failed read and logs the video", async () => {
      const { handler, ctx } = setup(reads, textResponse("partly"));
      const read = vi.fn<WatchReader>().mockRejectedValue(new Error("ffmpeg"));
      const result = await handler.execute(REQUEST, { read });
      expect(result).toMatchObject({ text: "partly", reads: [] });
      expect(ctx.log.warn).toHaveBeenCalledWith("openai:watch:read-failed", { video: "take" });
    });

    it("refuses a bad request before any call", async () => {
      const { handler, read, calls } = setup(textResponse("fine"));
      await expect(handler.execute({ ...REQUEST, videos: [] }, { read })).rejects.toThrow(
        "needs a video"
      );
      expect(calls).toHaveLength(0);
    });
  });

  it("estimates the cost limit, and refuses a model that cannot watch", () => {
    const { handler } = setup();
    expect(handler.estimate({ model: "gpt-6.3-astra", maxCostUsd: 0.7 })).toEqual({ usd: 0.7 });
    expect(() => handler.estimate({ model: "gpt-6-sol", maxCostUsd: 0.7 })).toThrow("cannot watch");
  });
});
