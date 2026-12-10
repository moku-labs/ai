import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { ImageFile, ImageHandler, ImageRequest } from "../../../image/contract";
import { encodeJobId } from "../../client/queue";
import { TerminalProviderError } from "../../errors";
import { createImageHandler } from "../../image/handler";
import type { TempFiles } from "./fixtures";
import {
  bytesResponse,
  callsOf,
  createFakeEnv,
  createTempFiles,
  createTestCtx,
  DEFAULT_CONFIG,
  jsonBodyOf,
  jsonResponse,
  okResponse,
  storageUrlOf,
  stubFetch,
  stubStorageFetch,
  submitResponse
} from "./fixtures";

// ─────────────────────────────────────────────────────────────────────────────
// ("image", "fal"): estimate, submit/poll job form, execute.
// ─────────────────────────────────────────────────────────────────────────────

const JPEG = new Uint8Array([255, 216, 255, 1]);
const JOB_ID = encodeJobId({
  endpoint: "openai/gpt-image-2.5/sunburst/text-to-image",
  requestId: "req-1",
  statusUrl: "https://queue.fal.run/custom/requests/req-1/status-x",
  responseUrl: "https://queue.fal.run/custom/requests/req-1/result-x"
});

let temp: TempFiles;
let face: ImageFile;
let plate: ImageFile;
let markup: ImageFile;
let mask: ImageFile;

beforeAll(() => {
  temp = createTempFiles();
  face = temp.file("face.png", new Uint8Array([1, 2]), "image/png", "a".repeat(64));
  plate = temp.file("plate.jpg", new Uint8Array([3, 4]), "image/jpeg", "b".repeat(64));
  markup = temp.file("fix.markup.png", new Uint8Array([5, 6]), "image/png", "c".repeat(64));
  mask = temp.file("fix.mask.png", new Uint8Array([7, 8]), "image/png", "d".repeat(64));
});

afterAll(() => {
  temp.cleanup();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The status + result + download responses of one finished image job. */
function finishedJob(image: Record<string, unknown>, download: Response): Response[] {
  return [
    jsonResponse(200, { status: "COMPLETED" }),
    jsonResponse(200, { images: [image] }),
    download
  ];
}

/** Captures what a promise rejects with. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

describe("estimate", () => {
  it("prices the default model without I/O", () => {
    const fetchMock = stubFetch();
    const handler = createImageHandler(createTestCtx({ env: createFakeEnv({}) }));
    expect(handler.estimate({ prompt: "p" })).toEqual({ usd: 0.05 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["high", 0.05],
    ["low", 0.05],
    ["xhigh", 0.089],
    ["max", 0.2]
  ])("prices gpt-image-2.5 at quality %s as %f", (quality, usd) => {
    const handler = createImageHandler(createTestCtx());

    expect(handler.estimate({ prompt: "p", params: { quality } })).toEqual({ usd });
  });

  it("prices gpt-image-2.5 at 2K and quality xhigh from the 2K row", () => {
    const handler = createImageHandler(createTestCtx());

    expect(
      handler.estimate({ prompt: "p", params: { quality: "xhigh", resolution: "2K" } })
    ).toEqual({
      usd: 0.1068
    });
  });

  it.each([
    ["gpt-image-2.6", undefined, 0.089],
    ["gpt-image-2.6", "2K", 0.1068]
  ])("prices %s at %s and quality xhigh with the GPT factor", (model, resolution, usd) => {
    const params =
      resolution === undefined ? { quality: "xhigh" } : { quality: "xhigh", resolution };
    expect(createImageHandler(createTestCtx()).estimate({ prompt: "p", model, params })).toEqual({
      usd
    });
  });

  it("keeps other models at their price whatever the quality", () => {
    const handler = createImageHandler(createTestCtx());

    expect(
      handler.estimate({ prompt: "p", model: "nano-banana-pro", params: { quality: "max" } })
    ).toEqual({ usd: 0.15 });
  });

  it.each([
    "constructor",
    "__proto__",
    "toString"
  ])("keeps the high price for the prototype key %s, never NaN", quality => {
    const handler = createImageHandler(createTestCtx());

    expect(handler.estimate({ prompt: "p", params: { quality } })).toEqual({ usd: 0.05 });
  });

  it("prices nano-banana-pro by resolution", () => {
    const handler = createImageHandler(createTestCtx());
    expect(handler.estimate({ prompt: "p", model: "nano-banana-pro" })).toEqual({ usd: 0.15 });
    const at4k = { prompt: "p", model: "nano-banana-pro", params: { resolution: "4K" } };
    expect(handler.estimate(at4k)).toEqual({ usd: 0.3 });
  });

  it.each([
    ["2K", 0.15],
    ["4K", 0.3]
  ])("prices nano-banana-2.1 at %s from its own row", (resolution, usd) => {
    const request = { prompt: "p", model: "nano-banana-2.1", params: { resolution } };
    expect(createImageHandler(createTestCtx()).estimate(request)).toEqual({ usd });
  });

  it("counts refs that are still $ref objects, without reading them", () => {
    const handler = createImageHandler(createTestCtx());
    const unresolved = { $ref: "s01.face" } as unknown as ImageFile;
    const refs = Array.from({ length: 11 }, () => unresolved);
    expect(() => handler.estimate({ prompt: "p", model: "seedream-4.5-edit", refs })).toThrow(
      '[ai] fal image model "seedream-4.5-edit" takes at most 10 reference images, got 11.\n  Remove refs from input.refs, or use a model that takes more.'
    );
  });

  it("refuses a model without a price as terminal", () => {
    const handler = createImageHandler(createTestCtx({ state: { prices: {} } }));
    expect(() => handler.estimate({ prompt: "p" })).toThrow(
      '[ai] No price for fal image model "gpt-image-2.5".'
    );
  });
});

describe("submit", () => {
  it.each<[string, ImageRequest]>([
    ["an unknown model", { prompt: "p", model: "dall-e" }],
    [
      "too many refs",
      {
        prompt: "p",
        model: "seedream-4.5-edit",
        refs: Array.from({ length: 11 }, () => ({ path: "x", mimeType: "image/png", hash: "h" }))
      }
    ],
    ["a bad resolution", { prompt: "p", params: { resolution: "8K" } }],
    ["a bad aspect", { prompt: "p", aspect: "21:9" }]
  ])("refuses %s with a terminal 400 before any fetch", async (_label, request) => {
    const fetchMock = stubFetch();
    const error = await rejectionOf(createImageHandler(createTestCtx()).submit(request, {}));
    expect(error).toBeInstanceOf(TerminalProviderError);
    expect(error).toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an unresolved reference before any fetch", async () => {
    const fetchMock = stubFetch();
    const unresolved = { $ref: "s01.face" } as unknown as ImageFile;
    const request = { prompt: "p", refs: [unresolved] };
    await expect(createImageHandler(createTestCtx()).submit(request, {})).rejects.toThrow(
      "[ai] fal image got an unresolved reference.\n  Run the item through app.runner, or pass { path, mimeType, hash } files."
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("needs the key before any upload", async () => {
    const fetchMock = stubFetch();
    const handler = createImageHandler(createTestCtx({ env: createFakeEnv({}) }));
    await expect(handler.submit({ prompt: "p", refs: [face] }, {})).rejects.toThrow(
      "[ai] FAL_KEY is not set."
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("queues a text-to-image job without refs, mapped fields over params", async () => {
    const fetchMock = stubFetch(submitResponse("req-1"));
    const ctx = createTestCtx();
    const request: ImageRequest = {
      prompt: "hero",
      negative: "blur",
      params: { seed: 3, num_images: 4, output_format: "png", quality: "low", resolution: "2K" }
    };

    const { jobId } = await createImageHandler(ctx).submit(request, {});

    const [post] = callsOf(fetchMock);
    expect(post?.url).toBe("https://queue.fal.run/openai/gpt-image-2.5/sunburst/text-to-image");
    expect(jsonBodyOf(post)).toEqual({
      seed: 3,
      prompt: "hero\n\nAvoid: blur",
      image_size: { width: 1152, height: 2048 },
      quality: "low",
      num_images: 1,
      output_format: "png"
    });
    expect(JSON.parse(jobId)).toMatchObject({ requestId: "req-1" });
    expect(ctx.log.info).toHaveBeenCalledWith("fal:image:submitted", {
      model: "gpt-image-2.5",
      endpoint: "openai/gpt-image-2.5/sunburst/text-to-image",
      requestId: "req-1"
    });
  });

  it("sends the caller's output_format png and quality xhigh to fal", async () => {
    const fetchMock = stubFetch(submitResponse("req-9"));
    const request: ImageRequest = {
      prompt: "face",
      params: { output_format: "png", quality: "xhigh" }
    };

    await createImageHandler(createTestCtx()).submit(request, {});

    expect(jsonBodyOf(callsOf(fetchMock)[0])).toMatchObject({
      output_format: "png",
      quality: "xhigh"
    });
  });

  it("sends a transparent background to gpt-image as png", async () => {
    const fetchMock = stubFetch(submitResponse("req-10"));
    const request: ImageRequest = { prompt: "logo", params: { background: "transparent" } };

    await createImageHandler(createTestCtx()).submit(request, {});

    expect(jsonBodyOf(callsOf(fetchMock)[0])).toEqual({
      prompt: "logo",
      image_size: "portrait_16_9",
      quality: "high",
      num_images: 1,
      output_format: "png",
      background: "transparent"
    });
  });

  it("refuses a transparent jpeg before the key read and any upload", async () => {
    const fetchMock = stubFetch();
    const handler = createImageHandler(createTestCtx({ env: createFakeEnv({}) }));
    const request: ImageRequest = {
      prompt: "logo",
      refs: [face],
      params: { background: "transparent", output_format: "jpeg" }
    };

    const error = await rejectionOf(handler.submit(request, {}));

    expect(error).toBeInstanceOf(TerminalProviderError);
    expect(error).toMatchObject({
      status: 400,
      message:
        '[ai] fal image model "gpt-image-2.5" cannot write a transparent jpeg.\n  Use output_format "png" or "webp".'
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    "nano-banana-pro",
    "seedream-4.5-edit"
  ])("never passes background through to %s", async model => {
    const fetchMock = stubFetch(submitResponse("req-11"));
    const request: ImageRequest = { prompt: "p", model, params: { background: "transparent" } };

    await createImageHandler(createTestCtx()).submit(request, {});

    expect(jsonBodyOf(callsOf(fetchMock)[0])).not.toHaveProperty("background");
  });

  it("uploads refs and queues the edit endpoint with their URLs in order", async () => {
    const fetchMock = stubStorageFetch(submitResponse("req-2"));
    const request: ImageRequest = { prompt: "p", model: "nano-banana-pro", refs: [face, plate] };

    await createImageHandler(createTestCtx()).submit(request, {});

    const post = callsOf(fetchMock).find(call => call.url.startsWith("https://queue.fal.run/"));
    expect(post?.url).toBe("https://queue.fal.run/fal-ai/nano-banana-pro/edit");
    expect(jsonBodyOf(post)).toEqual({
      prompt: "p",
      aspect_ratio: "9:16",
      resolution: "1K",
      num_images: 1,
      output_format: "png",
      enable_web_search: false,
      sync_mode: false,
      image_urls: [storageUrlOf(face), storageUrlOf(plate)]
    });
  });

  it("queues nano-banana-2.1 refs on its edit endpoint, thinking_level passed through", async () => {
    const fetchMock = stubStorageFetch(submitResponse("req-21"));
    const request: ImageRequest = {
      prompt: "p",
      model: "nano-banana-2.1",
      refs: [face],
      params: { resolution: "2K", thinking_level: "high" }
    };

    await createImageHandler(createTestCtx()).submit(request, {});

    const post = callsOf(fetchMock).find(call => call.url.startsWith("https://queue.fal.run/"));
    expect(post?.url).toBe("https://queue.fal.run/fal-ai/nano-banana-2.1/edit");
    expect(jsonBodyOf(post)).toMatchObject({
      aspect_ratio: "9:16",
      resolution: "2K",
      thinking_level: "high",
      image_urls: [storageUrlOf(face)]
    });
  });

  it("queues gpt-image-2.6 refs on Sunburst edit at 1088x1920, reasoning_effort passed through", async () => {
    const fetchMock = stubStorageFetch(submitResponse("req-26"));
    const request: ImageRequest = {
      prompt: "p",
      model: "gpt-image-2.6",
      refs: [face, plate],
      params: { resolution: "1080", reasoning_effort: "low" }
    };

    await createImageHandler(createTestCtx()).submit(request, {});

    const post = callsOf(fetchMock).find(call => call.url.startsWith("https://queue.fal.run/"));
    expect(post?.url).toBe("https://queue.fal.run/openai/gpt-image-2.6/sunburst/edit");
    expect(jsonBodyOf(post)).toEqual({
      reasoning_effort: "low",
      prompt: "p",
      image_size: { width: 1088, height: 1920 },
      quality: "high",
      num_images: 1,
      output_format: "jpeg",
      image_urls: [storageUrlOf(face), storageUrlOf(plate)]
    });
  });

  it("queues gpt-image-2.6 without refs on Sunburst text-to-image", async () => {
    const fetchMock = stubFetch(submitResponse("req-27"));

    await createImageHandler(createTestCtx()).submit({ prompt: "p", model: "gpt-image-2.6" }, {});

    expect(callsOf(fetchMock)[0]?.url).toBe(
      "https://queue.fal.run/openai/gpt-image-2.6/sunburst/text-to-image"
    );
  });

  it("stops before the queue POST when the caller aborts during the uploads", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async (url: string) => {
      if (url === DEFAULT_CONFIG.uploadUrl) {
        return jsonResponse(200, {
          upload_url: "https://upload.fal.test/put/1",
          file_url: "https://cdn.fal.test/1"
        });
      }
      controller.abort(new Error("paused"));
      return okResponse();
    });
    vi.stubGlobal("fetch", fetchMock);

    const submit = createImageHandler(createTestCtx()).submit(
      { prompt: "p", refs: [face] },
      { signal: controller.signal }
    );

    await expect(submit).rejects.toThrow("paused");
    expect(callsOf(fetchMock).some(call => call.url.startsWith("https://queue.fal.run/"))).toBe(
      false
    );
  });

  it("sends the queue POST without the caller's signal", async () => {
    const controller = new AbortController();
    let postSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        postSignal = init?.signal ?? undefined;
        controller.abort(new Error("late pause"));
        return submitResponse("req-3");
      })
    );

    const { jobId } = await createImageHandler(createTestCtx()).submit(
      { prompt: "p" },
      { signal: controller.signal }
    );

    expect(JSON.parse(jobId)).toMatchObject({ requestId: "req-3" });
    expect(postSignal?.aborted).toBe(false);
  });
});

describe("poll", () => {
  const request: ImageRequest = { prompt: "p" };

  it("is pending while fal works", async () => {
    stubFetch(jsonResponse(200, { status: "IN_PROGRESS" }));
    const poll = await createImageHandler(createTestCtx()).poll(JOB_ID, request, {});
    expect(poll).toEqual({ state: "pending" });
  });

  it("returns the downloaded image with fal's content type, cost and meta", async () => {
    const fetchMock = stubFetch(
      ...finishedJob(
        {
          url: "https://v3.fal.media/files/o.webp",
          content_type: "image/webp",
          width: 1152,
          height: 2048
        },
        bytesResponse(JPEG, "image/jpeg")
      )
    );
    const ctx = createTestCtx();

    const poll = await createImageHandler(ctx).poll(JOB_ID, request, {});

    expect(poll).toEqual({
      state: "done",
      image: JPEG,
      mimeType: "image/webp",
      costUsd: 0.05,
      meta: {
        model: "gpt-image-2.5",
        endpoint: "openai/gpt-image-2.5/sunburst/text-to-image",
        requestId: "req-1",
        width: 1152,
        height: 2048
      }
    });
    expect(callsOf(fetchMock)[2]?.headers.Authorization).toBeUndefined();
    expect(ctx.log.info).toHaveBeenCalledWith("fal:image:done", { requestId: "req-1", bytes: 4 });
  });

  it.each([
    [
      "the download header",
      { url: "https://v3.fal.media/files/o.webp" },
      bytesResponse(JPEG, "image/jpeg"),
      "image/jpeg"
    ],
    [
      "the URL extension",
      { url: "https://v3.fal.media/files/o.webp" },
      new Response(JPEG),
      "image/webp"
    ],
    ["image/png", { url: "https://v3.fal.media/files/o" }, new Response(JPEG), "image/png"]
  ])("falls back to %s for the MIME type", async (_label, image, download, mimeType) => {
    stubFetch(...finishedJob(image, download));
    const poll = await createImageHandler(createTestCtx()).poll(JOB_ID, request, {});
    expect(poll).toMatchObject({ state: "done", mimeType });
    expect(poll.state === "done" && poll.meta).not.toHaveProperty("width");
  });

  it("fails a job fal finished with an error, logged as fal:image:failed", async () => {
    stubFetch(jsonResponse(200, { status: "COMPLETED", error: "bad", error_type: "x" }));
    const ctx = createTestCtx();
    const poll = await createImageHandler(ctx).poll(JOB_ID, request, {});
    expect(poll.state).toBe("failed");
    expect(ctx.log.warn).toHaveBeenCalledWith("fal:image:failed", {
      requestId: "req-1",
      errorType: "terminal",
      status: 400
    });
  });

  it("throws a plain error for a result without images[0].url", async () => {
    stubFetch(jsonResponse(200, { status: "COMPLETED" }), jsonResponse(200, { images: [] }));
    await expect(createImageHandler(createTestCtx()).poll(JOB_ID, request, {})).rejects.toThrow(
      "[ai] fal returned an incomplete image result.\n  Expected images[0].url in the response."
    );
  });
});

describe("execute", () => {
  it("submits, waits in process and returns the image", async () => {
    stubFetch(
      submitResponse("req-1"),
      jsonResponse(200, { status: "IN_QUEUE" }),
      ...finishedJob({ url: "https://v3.fal.media/files/o.jpg" }, bytesResponse(JPEG, "image/jpeg"))
    );

    const result = await createImageHandler(createTestCtx()).execute({ prompt: "p" }, {});

    expect(result).toMatchObject({ image: JPEG, mimeType: "image/jpeg", costUsd: 0.05 });
  });

  it("satisfies the image contract", () => {
    expectTypeOf(createImageHandler(createTestCtx())).toMatchTypeOf<ImageHandler>();
  });
});

/** The queue POST among the recorded calls. */
function queuePost(fetchMock: ReturnType<typeof vi.fn>) {
  return callsOf(fetchMock).find(call => call.url.startsWith("https://queue.fal.run/"));
}

/** What a synchronous call throws. */
function thrownBy(call: () => unknown): unknown {
  try {
    call();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

/**
 * Both `estimate` and `submit` refuse `request` with a terminal 400 and this
 * message, and `submit` makes no fetch call at all (no key read, no upload).
 */
async function expectRefusal(request: ImageRequest, message: string): Promise<void> {
  const fetchMock = stubFetch();
  const handler = createImageHandler(createTestCtx());

  const estimated = thrownBy(() => handler.estimate(request));
  const submitted = await rejectionOf(handler.submit(request, {}));

  for (const error of [estimated, submitted]) {
    expect(error).toBeInstanceOf(TerminalProviderError);
    expect(error).toMatchObject({ status: 400, message });
  }
  expect(fetchMock).not.toHaveBeenCalled();
}

describe("markup and mask", () => {
  it("sends the markup as markup_image_url and keeps it out of image_urls", async () => {
    // Bug: the markup is uploaded as one more ref, or not sent at all.
    const fetchMock = stubStorageFetch(submitResponse("req-m1"));
    const request: ImageRequest = {
      prompt: "p",
      model: "gpt-image-2.6",
      refs: [face],
      markup
    };

    await createImageHandler(createTestCtx()).submit(request, {});

    const post = queuePost(fetchMock);
    expect(post?.url).toBe("https://queue.fal.run/openai/gpt-image-2.6/sunburst/edit");
    const body = jsonBodyOf(post);
    expect(body.image_urls).toEqual([storageUrlOf(face)]);
    expect(body.markup_image_url).toBe(storageUrlOf(markup));
    expect(body).not.toHaveProperty("mask_url");
  });

  it("sends the mask as mask_url on gpt-image-2.6, without markup_image_url", async () => {
    // Bug: the mask goes out under the markup field name.
    const fetchMock = stubStorageFetch(submitResponse("req-m2"));
    const request: ImageRequest = { prompt: "p", model: "gpt-image-2.6", refs: [face], mask };

    await createImageHandler(createTestCtx()).submit(request, {});

    const body = jsonBodyOf(queuePost(fetchMock));
    expect(body.mask_url).toBe(storageUrlOf(mask));
    expect(body.image_urls).toEqual([storageUrlOf(face)]);
    expect(body).not.toHaveProperty("markup_image_url");
  });

  it("sends the mask on gpt-image-2.5", async () => {
    // Bug: 2.5 is wrongly refused for a mask.
    const fetchMock = stubStorageFetch(submitResponse("req-m3"));
    const request: ImageRequest = { prompt: "p", model: "gpt-image-2.5", refs: [face], mask };

    await createImageHandler(createTestCtx()).submit(request, {});

    expect(jsonBodyOf(queuePost(fetchMock)).mask_url).toBe(storageUrlOf(mask));
  });

  it("sends the mask on nano-banana-3", async () => {
    // Bug: NB3 wrongly refuses a mask.
    const fetchMock = stubStorageFetch(submitResponse("req-m4"));
    const request: ImageRequest = { prompt: "p", model: "nano-banana-3", refs: [face], mask };

    await createImageHandler(createTestCtx()).submit(request, {});

    const body = jsonBodyOf(queuePost(fetchMock));
    expect(body.mask_url).toBe(storageUrlOf(mask));
    expect(body.image_urls).toEqual([storageUrlOf(face)]);
  });

  it("refuses a markup on gpt-image-2.5, which ignores the field", async () => {
    // Bug: 2.5 sends a field fal ignores.
    await expectRefusal(
      { prompt: "p", model: "gpt-image-2.5", refs: [face], markup },
      '[ai] fal image model "gpt-image-2.5" does not take input.markup.\n  Use one of: gpt-image-2.6.'
    );
  });

  it("refuses a markup on nano-banana-3, listing gpt-image-2.6", async () => {
    // Bug: a markup is sent to a model that ignores it.
    await expectRefusal(
      { prompt: "p", model: "nano-banana-3", refs: [face], markup },
      '[ai] fal image model "nano-banana-3" does not take input.markup.\n  Use one of: gpt-image-2.6.'
    );
  });

  it("refuses a mask on nano-banana-pro, listing the models that take it in catalog order", async () => {
    // Bug: a non-GPT model accepts the file; the catalog check is missing.
    await expectRefusal(
      { prompt: "p", model: "nano-banana-pro", refs: [face], mask },
      '[ai] fal image model "nano-banana-pro" does not take input.mask.\n  Use one of: gpt-image-2.5, gpt-image-2.6, nano-banana-3.'
    );
  });

  it("refuses markup and mask together", async () => {
    // Bug: both are sent and fal rejects after the upload.
    await expectRefusal(
      { prompt: "p", model: "gpt-image-2.6", refs: [face], markup, mask },
      "[ai] fal image takes input.markup or input.mask, not both.\n  Remove one of them."
    );
  });

  it("names the refusal 'both' before the model check", async () => {
    // Bug: the refusals run in another order than the spec's 1, 2, 3.
    await expectRefusal(
      { prompt: "p", model: "nano-banana-pro", markup, mask },
      "[ai] fal image takes input.markup or input.mask, not both.\n  Remove one of them."
    );
  });

  it("refuses a markup with no refs", async () => {
    // Bug: the text endpoint gets a markup.
    await expectRefusal(
      { prompt: "p", model: "gpt-image-2.6", markup },
      "[ai] fal image input.markup edits input.refs[0], but there are no refs.\n  Add the image to edit as the first ref."
    );
  });

  it("refuses a mask with an empty refs list, before the model check", async () => {
    // Bug: an empty list passes as "has refs", or the model check runs first.
    await expectRefusal(
      { prompt: "p", model: "nano-banana-pro", refs: [], mask },
      "[ai] fal image input.mask edits input.refs[0], but there are no refs.\n  Add the image to edit as the first ref."
    );
  });

  it("refuses an unresolved markup before any fetch", async () => {
    // Bug: an object reaches the upload.
    const fetchMock = stubFetch();
    const unresolved = { $ref: "x" } as unknown as ImageFile;
    const request: ImageRequest = {
      prompt: "p",
      model: "gpt-image-2.6",
      refs: [face],
      markup: unresolved
    };

    await expect(createImageHandler(createTestCtx()).submit(request, {})).rejects.toMatchObject({
      status: 400,
      message:
        "[ai] fal image got an unresolved reference.\n  Run the item through app.runner, or pass { path, mimeType, hash } files."
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("estimates an unresolved markup, as the runner plans the unresolved form", () => {
    // Bug: estimate breaks the runner's planning.
    const fetchMock = stubFetch();
    const unresolved = { $file: "fix.png" } as unknown as ImageFile;
    const request: ImageRequest = {
      prompt: "p",
      model: "gpt-image-2.6",
      refs: [face],
      markup: unresolved
    };

    expect(createImageHandler(createTestCtx()).estimate(request)).toEqual({ usd: 0.05 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("logs the refs in image_urls and the markup in markup_image_url by file name", async () => {
    // Bug: the log shows { count } or a raw URL.
    const file = path.join(temp.dir, "markup-log.jsonl");
    stubStorageFetch(submitResponse("req-m5"));
    const request: ImageRequest = {
      prompt: "p",
      model: "gpt-image-2.6",
      refs: [face, plate],
      markup
    };

    await createImageHandler(createTestCtx({ config: { requestLog: file } })).submit(request, {});

    const [line] = readFileSync(file, "utf8").trim().split("\n");
    const { body } = JSON.parse(line ?? "{}") as { body: Record<string, unknown> };
    expect(body.image_urls).toEqual(["face.png", "plate.jpg"]);
    expect(body.markup_image_url).toBe("fix.markup.png");
  });

  it("lets the uploaded markup win over params.markup_image_url", async () => {
    // Bug: the params URL overrides the file.
    const fetchMock = stubStorageFetch(submitResponse("req-m6"));
    const request: ImageRequest = {
      prompt: "p",
      model: "gpt-image-2.6",
      refs: [face],
      markup,
      params: { markup_image_url: "https://old" }
    };

    await createImageHandler(createTestCtx()).submit(request, {});

    expect(jsonBodyOf(queuePost(fetchMock)).markup_image_url).toBe(storageUrlOf(markup));
  });

  it("drops params.markup_image_url when a mask is sent", async () => {
    // Bug: both fields are posted and fal refuses.
    const fetchMock = stubStorageFetch(submitResponse("req-m7"));
    const request: ImageRequest = {
      prompt: "p",
      model: "gpt-image-2.6",
      refs: [face],
      mask,
      params: { markup_image_url: "https://old" }
    };

    await createImageHandler(createTestCtx()).submit(request, {});

    const body = jsonBodyOf(queuePost(fetchMock));
    expect(body.mask_url).toBe(storageUrlOf(mask));
    expect(body).not.toHaveProperty("markup_image_url");
  });

  it("drops params.mask_url when a markup is sent", async () => {
    // Bug: the mask pass-through survives next to the markup.
    const fetchMock = stubStorageFetch(submitResponse("req-m8"));
    const request: ImageRequest = {
      prompt: "p",
      model: "gpt-image-2.6",
      refs: [face],
      markup,
      params: { mask_url: "https://old" }
    };

    await createImageHandler(createTestCtx()).submit(request, {});

    const body = jsonBodyOf(queuePost(fetchMock));
    expect(body.markup_image_url).toBe(storageUrlOf(markup));
    expect(body).not.toHaveProperty("mask_url");
  });

  it("passes params.mask_url through when there is no edit file", async () => {
    // Bug: the pass-through is cut for every request, not only for an edit file.
    const fetchMock = stubFetch(submitResponse("req-m9"));
    const request: ImageRequest = {
      prompt: "p",
      model: "gpt-image-2.6",
      params: { mask_url: "https://kept" }
    };

    await createImageHandler(createTestCtx()).submit(request, {});

    expect(jsonBodyOf(callsOf(fetchMock)[0]).mask_url).toBe("https://kept");
  });
});

/** The status, result and download responses of a finished job whose result body is `result`. */
function finishedResult(result: Record<string, unknown>): Response[] {
  return [
    jsonResponse(200, { status: "COMPLETED" }),
    jsonResponse(200, result),
    bytesResponse(JPEG, "image/jpeg")
  ];
}

describe("nano-banana-3", () => {
  const IMAGE = { url: "https://v3.fal.media/files/o.jpg" };

  it("queues the edit endpoint with aspect, resolution and the caller's jpeg", async () => {
    // Bug: wrong endpoint, or jpeg forced to png.
    const fetchMock = stubStorageFetch(submitResponse("req-n1"));
    const request: ImageRequest = {
      prompt: "p",
      model: "nano-banana-3",
      refs: [face],
      aspect: "9:16",
      params: { resolution: "2K", output_format: "jpeg" }
    };

    await createImageHandler(createTestCtx()).submit(request, {});

    const post = queuePost(fetchMock);
    expect(post?.url).toBe("https://queue.fal.run/google/nano-banana-3/edit");
    expect(jsonBodyOf(post)).toMatchObject({
      aspect_ratio: "9:16",
      resolution: "2K",
      output_format: "jpeg",
      image_urls: [storageUrlOf(face)]
    });
  });

  it("queues the text endpoint without refs", async () => {
    // Bug: the edit endpoint is used with no images.
    const fetchMock = stubFetch(submitResponse("req-n2"));

    await createImageHandler(createTestCtx()).submit({ prompt: "p", model: "nano-banana-3" }, {});

    expect(callsOf(fetchMock)[0]?.url).toBe("https://queue.fal.run/google/nano-banana-3");
  });

  it("passes thinking_level and safety_tolerance through", async () => {
    // Bug: the studio settings are dropped.
    const fetchMock = stubFetch(submitResponse("req-n3"));
    const request: ImageRequest = {
      prompt: "p",
      model: "nano-banana-3",
      params: { thinking_level: "medium", safety_tolerance: "6" }
    };

    await createImageHandler(createTestCtx()).submit(request, {});

    expect(jsonBodyOf(callsOf(fetchMock)[0])).toMatchObject({
      thinking_level: "medium",
      safety_tolerance: "6"
    });
  });

  it("accepts aspect 8:1 and resolution 8K, and estimates every resolution", () => {
    // Bug: the new aspects or 8K are refused, or a price row is missing.
    const handler = createImageHandler(createTestCtx());
    const estimate = (resolution: string) =>
      handler.estimate({
        prompt: "p",
        model: "nano-banana-3",
        aspect: "8:1",
        params: { resolution }
      });

    expect(estimate("1K")).toEqual({ usd: 0.15 });
    expect(estimate("2K")).toEqual({ usd: 0.15 });
    expect(estimate("4K")).toEqual({ usd: 0.3 });
    expect(estimate("8K")).toEqual({ usd: 0.6 });
  });

  it.each([
    "nano-banana-pro",
    "nano-banana-2.1",
    "gpt-image-2.6"
  ])("keeps refusing resolution 8K on %s", model => {
    // Bug: 8K leaks to the other models.
    const handler = createImageHandler(createTestCtx());

    expect(() => handler.estimate({ prompt: "p", model, params: { resolution: "8K" } })).toThrow(
      '[ai] fal image resolution "8K" is not supported.\n  Use one of: 1K, 2K, 4K, 1080.'
    );
  });

  it("journals usage.cost and the token counts of the result", async () => {
    // Bug: the table price is journaled in place of the real one, or the usage is lost.
    stubFetch(
      ...finishedResult({
        images: [IMAGE],
        usage: {
          cost: 0.098,
          input_tokens: 1200,
          output_image_tokens: 900,
          output_text_tokens: 40
        }
      })
    );

    const poll = await createImageHandler(createTestCtx()).poll(
      JOB_ID,
      { prompt: "p", model: "nano-banana-3" },
      {}
    );

    expect(poll).toMatchObject({
      state: "done",
      costUsd: 0.098,
      meta: { usage: { inputTokens: 1200, outputImageTokens: 900, outputTextTokens: 40 } }
    });
  });

  it("falls back to the table price and no meta.usage without usage", async () => {
    // Bug: a result with no usage crashes or journals 0.
    stubFetch(...finishedResult({ images: [IMAGE] }));

    const poll = await createImageHandler(createTestCtx()).poll(
      JOB_ID,
      { prompt: "p", model: "nano-banana-3" },
      {}
    );

    expect(poll).toMatchObject({ state: "done", costUsd: 0.15 });
    expect(poll.state === "done" && poll.meta).not.toHaveProperty("usage");
  });

  it("keeps only the numeric usage fields, and the table price without usage.cost", async () => {
    // Bug: a non-number is copied into meta.usage, or a missing cost becomes 0.
    stubFetch(
      ...finishedResult({
        images: [IMAGE],
        usage: { input_tokens: 5, output_image_tokens: "7" }
      })
    );

    const poll = await createImageHandler(createTestCtx()).poll(
      JOB_ID,
      { prompt: "p", model: "nano-banana-3" },
      {}
    );

    expect(poll).toMatchObject({ costUsd: 0.15, meta: { usage: { inputTokens: 5 } } });
    expect(poll.state === "done" && poll.meta?.usage).toEqual({ inputTokens: 5 });
  });

  it("leaves meta.usage out when the usage object has no token count", async () => {
    // Bug: an empty usage object is journaled.
    stubFetch(...finishedResult({ images: [IMAGE], usage: { cost: 0.098 } }));

    const poll = await createImageHandler(createTestCtx()).poll(
      JOB_ID,
      { prompt: "p", model: "nano-banana-3" },
      {}
    );

    expect(poll).toMatchObject({ costUsd: 0.098 });
    expect(poll.state === "done" && poll.meta).not.toHaveProperty("usage");
  });

  it("keeps the table price for a model that does not read usage.cost", async () => {
    // Bug: the cost rule leaks to other models.
    stubFetch(...finishedResult({ images: [IMAGE], usage: { cost: 0.01, input_tokens: 3 } }));

    const poll = await createImageHandler(createTestCtx()).poll(
      JOB_ID,
      { prompt: "p", model: "nano-banana-pro" },
      {}
    );

    expect(poll).toMatchObject({ state: "done", costUsd: 0.15 });
    expect(poll.state === "done" && poll.meta).not.toHaveProperty("usage");
  });
});
