import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { coreConfig, createCore, createPlugin } from "../../../../config";
import { registryPlugin } from "../../../registry";
import type { WatchHandler, WatchOptions, WatchRequest, WatchResult } from "../../contract";
import { watchPlugin } from "../../index";

const request: WatchRequest = {
  model: "fake-1",
  prompt: "Watch take.",
  videos: [{ id: "take", durationSec: 4, width: 720, height: 1280, fps: 24, hasAudio: true }],
  maxCostUsd: 1
};

const answer: Omit<WatchResult, "notWatched"> = {
  text: "fine",
  finishReason: "stop",
  costUsd: 0.1,
  usage: { promptTokens: 1, completionTokens: 1, cachedTokens: 0, cacheWriteTokens: 0 },
  turns: 1,
  reads: [
    { video: "take", fromSec: 0, toSec: 4, frames: 16, fps: 4, cropped: false, audio: false }
  ],
  meta: { model: "fake-1" }
};

const opts: WatchOptions = { read: async () => ({}) };

/**
 * An app with the watch facade, one video lane and a fake provider.
 *
 * @param handler - What is registered under "watch"/"openai".
 * @returns The app.
 * @example
 * ```ts
 * createTestApp({}).watch.providers(); // => ["openai"]
 * ```
 */
function createTestApp(handler: unknown) {
  const provider = createPlugin("fake-watch", {
    depends: [registryPlugin],
    onInit: ctx => ctx.require(registryPlugin).register("watch", "openai", handler)
  });
  return createCore(coreConfig, { plugins: [registryPlugin, watchPlugin, provider] }).createApp({
    pluginConfigs: { limits: { lanes: { "watch/openai/default": { concurrency: 1 } } } }
  });
}

describe("watch integration", () => {
  it("adds what was not watched and the provider to the handler's result", async () => {
    const execute = vi.fn<WatchHandler["execute"]>(async () => answer);
    const app = createTestApp({ estimate: () => ({ usd: 1 }), execute });

    const result = await app.watch.generate(request, opts);

    expect(result).toEqual({
      ...answer,
      notWatched: [{ video: "take", picture: [], audio: [{ fromSec: 0, toSec: 4 }] }],
      meta: { model: "fake-1", provider: "openai" }
    });
    expect(execute).toHaveBeenCalledWith(request, opts);
    expectTypeOf(result).toEqualTypeOf<WatchResult>();
  });

  it("holds one lane place for the whole watch and gives it back after a failure", async () => {
    const order: string[] = [];
    const gate = Promise.withResolvers<void>();
    const execute = vi
      .fn<WatchHandler["execute"]>()
      .mockImplementationOnce(async () => {
        order.push("first starts");
        await gate.promise;
        order.push("first fails");
        throw new Error("boom");
      })
      .mockImplementationOnce(async () => {
        order.push("second starts");
        return answer;
      });
    const app = createTestApp({ estimate: () => ({ usd: 1 }), execute });

    const first = app.watch.generate(request, opts);
    const second = app.watch.generate(request, opts);
    const failed = expect(first).rejects.toThrow("boom");
    await vi.waitFor(() => expect(order).toEqual(["first starts"]));
    gate.resolve();
    await failed;
    await second;

    expect(order).toEqual(["first starts", "first fails", "second starts"]);
  });

  it("leaves the queue on an abort, before the handler runs", async () => {
    const gate = Promise.withResolvers<typeof answer>();
    const execute = vi.fn<WatchHandler["execute"]>(() => gate.promise);
    const app = createTestApp({ estimate: () => ({ usd: 1 }), execute });
    const controller = new AbortController();

    const first = app.watch.generate(request, opts);
    const waiting = app.watch.generate(request, { ...opts, signal: controller.signal });
    const aborted = expect(waiting).rejects.toThrow();
    controller.abort();
    await aborted;
    gate.resolve(answer);
    await first;

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("estimates through the provider and lists the providers", () => {
    const app = createTestApp({ estimate: () => ({ usd: 0.5 }), execute: async () => answer });
    expect(app.watch.estimate({ model: "fake-1", maxCostUsd: 0.5 })).toEqual({ usd: 0.5 });
    expect(app.watch.providers()).toEqual(["openai"]);
  });

  it.each([
    ["has no execute", { estimate: () => ({ usd: 0 }) }],
    ["is no object", "handler"]
  ])("refuses a registered handler that %s", async (_name, handler) => {
    const app = createTestApp(handler);
    await expect(app.watch.generate(request, opts)).rejects.toThrow(
      '[ai] No watch provider named "openai" is registered.'
    );
  });

  it("names the providers there are for an unknown one", async () => {
    const app = createTestApp({ estimate: () => ({ usd: 0 }), execute: async () => answer });
    await expect(app.watch.generate(request, { ...opts, provider: "nope" })).rejects.toThrow(
      "Available: openai."
    );
  });
});
