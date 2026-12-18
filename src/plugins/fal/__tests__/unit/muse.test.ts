import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EstimateRequest, VideoFile, VideoRequest } from "../../../video/contract";
import { createFalApi } from "../../api";
import { createVideoHandler } from "../../video/handler";
import { buildFalBody, resolveFalModel } from "../../video/models";
import { museMode } from "../../video/muse";
import { videoCostUsd } from "../../video/prices";
import type { TempFiles } from "./fixtures";
import {
  callsOf,
  createTempFiles,
  createTestCtx,
  jsonBodyOf,
  mp4OfSeconds,
  storageUrlOf,
  stubFetch,
  stubStorageFetch,
  submitResponse
} from "./fixtures";

// ---------------------------------------------------------------------------
// Muse Video 2 on fal: one alias, the endpoint follows the inputs; limits before
// any upload; a dated price that counts the input video seconds.
// ---------------------------------------------------------------------------

const MODEL = "muse-video-2";
const CONTINUE = "muse-video-2-continue";
const QUEUE = "https://queue.fal.run/meta/muse-video-2";

/** The last millisecond of the discount, and the first one after it (midnight Pacific). */
const PROMO_LAST = new Date("2027-01-01T07:59:59.999Z");
const PROMO_OVER = new Date("2027-01-01T08:00:00.000Z");

let temp: TempFiles;
let frame: VideoFile;
let face: VideoFile;
let voice: VideoFile;
let pencil: VideoFile;
let broken: VideoFile;
let fileCount = 0;

/** A video file of `seconds`. */
function clip(seconds: number): VideoFile {
  fileCount += 1;
  const hash = fileCount.toString(16).padStart(16, "0").repeat(4);
  return temp.file(`clip-${fileCount}.mp4`, mp4OfSeconds(seconds), "video/mp4", hash);
}

beforeAll(() => {
  temp = createTempFiles();
  frame = temp.file("frame.png", new Uint8Array([1]), "image/png", "a".repeat(64));
  face = temp.file("face.png", new Uint8Array([2]), "image/png", "b".repeat(64));
  voice = temp.file("voice.mp3", new Uint8Array([3]), "audio/mpeg", "c".repeat(64));
  broken = temp.file("broken.mp4", new Uint8Array([4]), "video/mp4", "d".repeat(64));
  pencil = clip(8.46);
});

afterAll(() => {
  temp.cleanup();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: PROMO_LAST });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Submits `request` against a fake storage and queue; returns the POSTed URL and body. */
async function submitted(
  request: VideoRequest
): Promise<{ url: string; body: Record<string, unknown> }> {
  const fetchMock = stubStorageFetch(submitResponse());
  await createVideoHandler(createTestCtx()).submit(request, {});
  const call = callsOf(fetchMock).find(({ url }) => url.startsWith("https://queue.fal.run/"));
  return { url: call?.url ?? "", body: jsonBodyOf(call) };
}

/** The message `request` is refused with; fails when anything was sent before. */
async function refusal(request: VideoRequest): Promise<string> {
  const fetchMock = stubFetch();
  const error = await createVideoHandler(createTestCtx())
    .submit(request, {})
    .catch((error_: unknown) => error_);
  expect(fetchMock).not.toHaveBeenCalled();
  return (error as Error).message;
}

/** `count` copies of a ref. */
function copies(file: VideoFile, count: number): VideoFile[] {
  return Array.from({ length: count }, () => file);
}

/** Cost of `request` under the given overrides. */
function cost(request: Partial<EstimateRequest>, priceOverrides: Record<string, number> = {}) {
  const ctx = createTestCtx({ config: { priceOverrides } });
  return videoCostUsd(ctx, { model: MODEL, prompt: "p", ...request });
}

describe("muse-video-2 endpoint and body", () => {
  it("a video ref makes it a guided clip on video-to-video", async () => {
    const { url, body } = await submitted({
      model: MODEL,
      prompt: "@Video1 is a guide",
      image: frame,
      refs: [face, pencil],
      seconds: 9
    });

    expect(url).toBe(`${QUEUE}/video-to-video`);
    expect(body).toEqual({
      prompt: "@Video1 is a guide",
      duration: 9,
      resolution: "720p",
      aspect_ratio: "9:16",
      reference_image_urls: [storageUrlOf(frame), storageUrlOf(face)],
      video_urls: [storageUrlOf(pencil)]
    });
  });

  it("without a video ref it goes to reference-to-video with no video_urls", async () => {
    const { url, body } = await submitted({
      model: MODEL,
      prompt: "p",
      image: frame,
      refs: [face, voice],
      seconds: 7,
      audio: true
    });

    expect(url).toBe(`${QUEUE}/reference-to-video`);
    expect(body).toEqual({
      prompt: "p",
      duration: 7,
      resolution: "720p",
      aspect_ratio: "9:16",
      reference_image_urls: [storageUrlOf(frame), storageUrlOf(face)],
      reference_audio_urls: [storageUrlOf(voice)]
    });
  });

  it("goes without a first frame: the refs keep their order and their groups", async () => {
    const { url, body } = await submitted({ model: MODEL, prompt: "p", refs: [face, pencil] });

    expect(url).toBe(`${QUEUE}/video-to-video`);
    expect(body.reference_image_urls).toEqual([storageUrlOf(face)]);
    expect(body.video_urls).toEqual([storageUrlOf(pencil)]);
  });

  it("goes with the prompt alone, sending no empty list", async () => {
    const { url, body } = await submitted({ model: MODEL, prompt: "p", aspect: "16:9" });

    expect(url).toBe(`${QUEUE}/reference-to-video`);
    expect(body).toEqual({
      prompt: "p",
      duration: 5,
      resolution: "720p",
      aspect_ratio: "16:9"
    });
  });

  it("muse-video-2-continue sends the source as video_url and the refs as images", async () => {
    const { url, body } = await submitted({
      model: CONTINUE,
      prompt: "he turns around",
      image: pencil,
      refs: [face],
      seconds: 5
    });

    expect(url).toBe(`${QUEUE}/continue-video`);
    expect(body).toEqual({
      prompt: "he turns around",
      duration: 5,
      resolution: "720p",
      aspect_ratio: "9:16",
      reference_image_urls: [storageUrlOf(face)],
      video_url: storageUrlOf(pencil)
    });
  });

  it("picks the mode from the inputs, a source clip first", () => {
    expect(museMode({ videoRefs: [] })).toBe("reference");
    expect(museMode({ videoRefs: ["v"] })).toBe("guided");
    expect(museMode({ source: "s", videoRefs: ["v"] })).toBe("continue");
  });

  it("a model that needs its first frame builds no body without it", () => {
    const urls = { refs: [], audioRefs: [], videoRefs: [] };
    expect(() =>
      buildFalBody(resolveFalModel("minimax-h3"), { model: "minimax-h3", prompt: "p" }, urls)
    ).toThrow('[ai] fal model "minimax-h3" needs an image.');
  });
});

describe("muse-video-2 limits, before any upload", () => {
  it.each([3, 31, 7.5])("refuses %d s", async seconds => {
    expect(await refusal({ model: MODEL, prompt: "p", image: frame, seconds })).toBe(
      `[ai] fal model "${MODEL}" takes a whole number of seconds from 4 to 30, got ${seconds}.\n  Change input.seconds.`
    );
  });

  it.each([4, 30])("takes %d s", async seconds => {
    const { body } = await submitted({ model: MODEL, prompt: "p", image: frame, seconds });
    expect(body.duration).toBe(seconds);
  });

  it("takes 20 images with the first frame and refuses 21", async () => {
    const request = { model: MODEL, prompt: "p", image: frame };
    const { body } = await submitted({ ...request, refs: copies(face, 19) });
    expect(body.reference_image_urls).toHaveLength(20);
    expect(await refusal({ ...request, refs: copies(face, 20) })).toContain(
      "takes at most 19 reference images, got 20."
    );
  });

  it("without a first frame takes 20 image refs and refuses 21", async () => {
    const { body } = await submitted({ model: MODEL, prompt: "p", refs: copies(face, 20) });
    expect(body.reference_image_urls).toHaveLength(20);
    expect(await refusal({ model: MODEL, prompt: "p", refs: copies(face, 21) })).toContain(
      "takes at most 20 reference images, got 21."
    );
  });

  it("refuses a 6th video and a 6th audio ref", async () => {
    const request = { model: MODEL, prompt: "p", image: frame };
    expect(await refusal({ ...request, refs: copies(pencil, 6) })).toContain(
      "takes at most 5 video references, got 6."
    );
    expect(await refusal({ ...request, refs: copies(voice, 6) })).toContain(
      "takes at most 5 reference audio files, got 6."
    );
  });

  it("takes a guide of exactly 4 s and refuses a shorter one", async () => {
    const request = { model: MODEL, prompt: "p", image: frame };
    const { body } = await submitted({ ...request, refs: [clip(4)] });
    expect(body.video_urls).toHaveLength(1);
    expect(await refusal({ ...request, refs: [clip(3.96)] })).toBe(
      `[ai] fal model "${MODEL}" takes input videos of at least 4 s, got 3.96 s.\n  Hold the last frame of the video, or use a longer one.`
    );
  });

  it("takes 30 s of guides together and refuses more", async () => {
    const request = { model: MODEL, prompt: "p", image: frame };
    const { body } = await submitted({ ...request, refs: [clip(14.9), clip(15.1)] });
    expect(body.video_urls).toHaveLength(2);
    expect(await refusal({ ...request, refs: [clip(15), clip(15.1)] })).toBe(
      `[ai] fal model "${MODEL}" takes at most 30 s of input video together, got 30.10 s.\n  Cut the videos, or remove one from input.refs.`
    );
  });

  it("leaves a guide of unknown length to fal", async () => {
    const { url } = await submitted({ model: MODEL, prompt: "p", image: frame, refs: [broken] });
    expect(url).toBe(`${QUEUE}/video-to-video`);
  });

  it("refuses another resolution than 720p", async () => {
    expect(await refusal({ model: MODEL, prompt: "p", image: frame, resolution: "480p" })).toBe(
      `[ai] fal model "${MODEL}" renders 720p only, got 480p.\n  Change or remove input.resolution.`
    );
  });

  it("counts the prompt in characters, not UTF-16 units", async () => {
    const { body } = await submitted({ model: MODEL, prompt: "𠮷".repeat(10_000), image: frame });
    expect(body.prompt).toHaveLength(20_000);
    expect(await refusal({ model: MODEL, prompt: "あ".repeat(10_001), image: frame })).toContain(
      "takes a prompt of at most 10000 characters, got 10001."
    );
  });

  it("refuses a video as the first frame, and an image as the clip to continue", async () => {
    expect(await refusal({ model: MODEL, prompt: "p", image: pencil })).toContain(
      "takes an image as the first frame, got video/mp4."
    );
    expect(await refusal({ model: CONTINUE, prompt: "p", image: frame })).toContain(
      "continues a video, got image/png."
    );
  });

  it("muse-video-2-continue needs a source of 4 s, with no upper limit", async () => {
    expect(await refusal({ model: CONTINUE, prompt: "p" })).toContain("needs an image.");
    expect(await refusal({ model: CONTINUE, prompt: "p", image: clip(3) })).toContain(
      "takes input videos of at least 4 s, got 3.00 s."
    );
    const { body } = await submitted({ model: CONTINUE, prompt: "p", image: clip(45) });
    expect(body).toHaveProperty("video_url");
  });
});

describe("muse-video-2 price", () => {
  it("bills output and guide seconds, half price until midnight Pacific", () => {
    const ctx = createTestCtx();
    const request = { model: MODEL, prompt: "p", image: frame, refs: [face, pencil], seconds: 9 };
    expect(videoCostUsd(ctx, request)).toBe(0.6984);

    // The same process runs over the date: the clock is read at each call.
    vi.setSystemTime(PROMO_OVER);
    expect(videoCostUsd(ctx, request)).toBe(1.3968);
  });

  it("bills output only without a guide", () => {
    expect(cost({ image: frame, refs: [face, voice], seconds: 7 })).toBe(0.28);
  });

  it("counts an unresolved or unreadable guide as 30 s", () => {
    // (5 s of output + 30 s of guide) x 0.04
    const worst = 1.4;
    expect(cost({ refs: [broken] })).toBe(worst);
    expect(cost({ refs: [{ $ref: "pencil" }] })).toBe(worst);
    expect(cost({ refs: [{ $file: "guide.mp4" }] })).toBe(worst);
    expect(cost({ refs: [pencil, { $ref: "world" }] })).toBe(worst);
  });

  it("an image or audio $file is no guide", () => {
    expect(cost({ refs: [{ $file: "cast/anna.PNG" }, { $file: "voice.mp3" }] })).toBe(0.2);
  });

  it("bills a continuation for its source, 30 s at most", () => {
    expect(cost({ model: CONTINUE, image: clip(5) })).toBe(0.4);
    expect(cost({ model: CONTINUE, image: clip(45) })).toBe(1.4);
    expect(cost({ model: CONTINUE, image: { $ref: "s01.clip" } })).toBe(1.4);
    expect(cost({ model: CONTINUE })).toBe(1.4);
  });

  it("an overridden list price wins over the discount, on both aliases", () => {
    const request = { refs: [clip(10)], seconds: 10 };
    expect(cost(request, { [MODEL]: 0.08 })).toBe(1.2);
    expect(cost(request, { [`${MODEL}#videoRefUsdPerSec`]: 0.1 })).toBe(1.4);
    expect(cost(request, { [`${MODEL}#promoUsd`]: 0.05 })).toBe(0.9);
    expect(cost({ model: CONTINUE, image: clip(5) }, { [MODEL]: 0.08 })).toBe(0.6);
  });

  it("app.fal.models lists both aliases at the price of the day", () => {
    const api = createFalApi(createTestCtx());
    /** The listed price of the two aliases. */
    const listed = () =>
      api
        .models("video")
        .filter(model => model.id.startsWith(MODEL))
        .map(model => model.price);
    expect(listed()).toEqual([
      { usd: 0.04, per: "second" },
      { usd: 0.04, per: "second" }
    ]);
    vi.setSystemTime(PROMO_OVER);
    expect(listed()).toEqual([
      { usd: 0.08, per: "second" },
      { usd: 0.08, per: "second" }
    ]);
  });
});
