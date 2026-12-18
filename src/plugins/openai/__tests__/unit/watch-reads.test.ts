import { describe, expect, it, vi } from "vitest";
import type { WatchMedia, WatchReader, WatchVideo } from "../../../watch/contract";
import type { ReadSession } from "../../watch/reads";
import { answerCalls } from "../../watch/reads";
import { readCall, TAKE, wavOf } from "./watch-fixtures";

const MIB = 1024 * 1024;

/** Two seconds of media: four frames at 2 a second, and the sound. */
const media: WatchMedia = {
  frames: { fps: 2, images: [1, 2, 3, 4].map(byte => new Uint8Array([byte])) },
  audio: wavOf(2)
};

/**
 * A session over one video.
 *
 * @param given - What the reader gives, or the reader itself.
 * @param video - Changes to the video.
 * @param overrides - Changes to the session.
 * @returns The session, with its reader as a mock.
 * @example
 * ```ts
 * const { session, read } = sessionOf(media);
 * ```
 */
function sessionOf(
  given: WatchMedia | WatchReader,
  video: Partial<WatchVideo> = {},
  overrides: Partial<ReadSession> = {}
) {
  const read = vi.fn<WatchReader>(typeof given === "function" ? given : async () => given);
  const onFailed = vi.fn<ReadSession["onFailed"]>();
  const session: ReadSession = {
    videos: new Map([["take", { ...TAKE, ...video }]]),
    read,
    onFailed,
    isOpen: true,
    reads: [],
    mediaChars: 0,
    audioBytes: 0,
    ...overrides
  };
  return { session, read, onFailed };
}

/**
 * The output of one read call.
 *
 * @param session - The session.
 * @param overrides - Changes to the call.
 * @returns Its `output`.
 * @example
 * ```ts
 * await outputOf(session, { end_seconds: 4 });
 * ```
 */
async function outputOf(session: ReadSession, overrides: Record<string, unknown> = {}) {
  const [answer] = await answerCalls(session, [readCall("c1", overrides)], undefined);
  return answer?.output;
}

/**
 * A JPEG frame as it is sent.
 *
 * @param second - Its second.
 * @param data - Its base64 bytes.
 * @returns The frame.
 * @example
 * ```ts
 * frameOf(1, "AQ==").timestamp_seconds; // => 1
 * ```
 */
function frameOf(second: number, data: string) {
  return { timestamp_seconds: second, image_url: `data:image/jpeg;base64,${data}` };
}

describe("openai unit: watch reads", () => {
  it("answers the calls in their order and skips every other item", async () => {
    const { session } = sessionOf(media);
    const items = [
      { type: "reasoning", id: "rs_1", summary: [] },
      { type: "video_metadata_call", call_id: "m1", video_id: "take" },
      readCall("c1"),
      { type: "video_metadata_call", call_id: "m2", video_id: "nope" }
    ];

    const outputs = await answerCalls(session, items, undefined);

    expect(outputs).toEqual([
      {
        type: "video_metadata_call_output",
        execution: "client",
        call_id: "m1",
        output: {
          duration_seconds: 4.5,
          width: 720,
          height: 1280,
          source_fps: 24,
          has_audio: true
        }
      },
      {
        type: "video_read_call_output",
        execution: "client",
        call_id: "c1",
        status: "completed",
        output: expect.any(Object)
      },
      {
        type: "video_metadata_call_output",
        execution: "client",
        call_id: "m2",
        output: "There is no such video_id."
      }
    ]);
  });

  it("sends each frame with its second and the sound with its start, and counts the read", async () => {
    const { session, read } = sessionOf(media);
    const crop = { x: 1, y: 2, width: 3, height: 4 };
    const size = { width: 360, height: 640 };

    const output = await outputOf(session, {
      start_seconds: 1,
      end_seconds: 3,
      frames: { fps: 2, crop, size }
    });

    expect(read).toHaveBeenCalledWith(
      { video: "take", fromSec: 1, toSec: 3, frames: { fps: 2, crop, size }, audio: true },
      undefined
    );
    expect(output).toEqual({
      frames: [frameOf(1, "AQ=="), frameOf(1.5, "Ag=="), frameOf(2, "Aw=="), frameOf(2.5, "BA==")],
      audio: {
        start_seconds: 1,
        audio_url: `data:audio/wav;base64,${Buffer.from(wavOf(2)).toString("base64")}`
      }
    });
    expect(session.reads).toEqual([
      { video: "take", fromSec: 1, toSec: 3, frames: 4, fps: 2, cropped: true, audioSec: 2 }
    ]);
  });

  it("holds the end inside the video and drops the frames at or past it", async () => {
    const { session, read } = sessionOf(media);
    const output = await outputOf(session, { start_seconds: 3.5, end_seconds: 99 });

    expect(read.mock.calls[0]?.[0]).toMatchObject({ fromSec: 3.5, toSec: 4.5 });
    expect(output).toMatchObject({
      frames: [{ timestamp_seconds: 3.5 }, { timestamp_seconds: 4 }]
    });
    expect(session.reads[0]?.frames).toBe(2);
  });

  it.each([
    ["starts before fromSec", { start_seconds: 1, end_seconds: 3 }],
    ["starts at the end", { start_seconds: 4.5, end_seconds: 5 }],
    ["ends before it starts", { start_seconds: 3, end_seconds: 2.5 }]
  ])("names the seconds there are when a read %s", async (_name, call) => {
    const { session, read } = sessionOf(media, { fromSec: 2 });
    expect(await outputOf(session, call)).toContain("Only 2 to 4.5 seconds");
    expect(read).not.toHaveBeenCalled();
  });

  it("never asks for the sound of a file without it", async () => {
    const { session, read } = sessionOf(media, { hasAudio: false });
    expect(await outputOf(session)).not.toHaveProperty("audio");
    expect(read.mock.calls[0]?.[0].audio).toBe(false);

    expect(await outputOf(session, { modalities: ["audio"] })).toContain("No audio was returned");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("sends only what was asked for", async () => {
    const { session } = sessionOf(media);
    expect(await outputOf(session, { modalities: ["audio"] })).not.toHaveProperty("frames");
    expect(await outputOf(session, { modalities: ["frames"] })).not.toHaveProperty("audio");
    expect(session.reads).toMatchObject([
      { frames: 0, fps: 0, audioSec: 2 },
      { frames: 4, audioSec: 0 }
    ]);
  });

  it("leaves a sound under 12.5 ms out, and a file with no samples", async () => {
    const short = sessionOf({ ...media, audio: wavOf(0.0124) });
    expect(await outputOf(short.session)).not.toHaveProperty("audio");
    const empty = sessionOf({ audio: new Uint8Array(44) });
    expect(await outputOf(empty.session, { modalities: ["audio"] })).toContain("No audio");
    const enough = sessionOf({ ...media, audio: wavOf(0.0125) });
    expect(await outputOf(enough.session)).toHaveProperty("audio");
  });

  it("says in words that no frame came, and counts nothing", async () => {
    const { session } = sessionOf({ audio: wavOf(2) });
    expect(await outputOf(session)).toContain("No frame was returned");
    expect(session.reads).toEqual([]);
  });

  it("answers a failed read in fixed words and tells the caller which video", async () => {
    const { session, onFailed } = sessionOf(async () => {
      throw new Error("/Users/secret/take.mp4");
    });
    const output = await outputOf(session);
    expect(output).toContain("This read failed.");
    expect(output).not.toContain("secret");
    expect(onFailed).toHaveBeenCalledWith("take");
  });

  it.each([0, Number.NaN])("takes frames at a rate of %d as a failed read", async fps => {
    const { session } = sessionOf({ frames: { fps, images: [new Uint8Array([1])] } });
    expect(await outputOf(session)).toContain("This read failed.");
  });

  it("takes an empty frame as a failed read: OpenAI refuses an empty data URL", async () => {
    const { session } = sessionOf({ frames: { fps: 2, images: [new Uint8Array(0)] } });
    expect(await outputOf(session)).toContain("This read failed.");
  });

  it.each([
    ["an unknown video", { video_id: "nope" }],
    ["no seconds", { start_seconds: undefined }]
  ])("answers a read with %s without asking the reader", async (_name, call) => {
    const { session, read } = sessionOf(media);
    expect(await outputOf(session, call)).toContain("This read failed.");
    expect(read).not.toHaveBeenCalled();
  });

  it("rethrows the abort reason", async () => {
    const controller = new AbortController();
    const { session, onFailed } = sessionOf(async () => {
      controller.abort(new Error("stopped"));
      throw new Error("killed");
    });
    await expect(answerCalls(session, [readCall("c1")], controller.signal)).rejects.toThrow(
      "stopped"
    );
    expect(onFailed).not.toHaveBeenCalled();
  });

  it("gives no more media once the budget is used", async () => {
    const { session, read } = sessionOf(media, {}, { isOpen: false });
    expect(await outputOf(session)).toContain("the budget is used");
    expect(read).not.toHaveBeenCalled();
  });

  it.each<[string, WatchMedia]>([
    [
      "more than 16,384 frames",
      { frames: { fps: 1e6, images: Array.from({ length: 16_385 }, () => new Uint8Array(1)) } }
    ],
    ["a frame over 50 MiB", { frames: { fps: 2, images: [new Uint8Array(50 * MIB + 1)] } }],
    ["a sound over 20 minutes", { ...media, audio: wavOf(1200.1) }],
    ["a sound over 50 MiB as a data URL", { ...media, audio: wavOf((38 * MIB) / 32_000) }]
  ])("refuses %s in words", async (_name, given) => {
    const { session } = sessionOf(given);
    expect(await outputOf(session)).toContain("too large");
    expect(session.reads).toEqual([]);
  });

  it.each([
    ["data URLs", { mediaChars: 400 * MIB }],
    ["sound", { audioBytes: 64 * MIB }]
  ])("refuses a read once the conversation is full of %s", async (_name, held) => {
    const { session } = sessionOf(media, {}, held);
    expect(await outputOf(session)).toContain("nearly full");
    expect(session).toMatchObject(held);
  });

  it("counts the sound and the data URLs of every read", async () => {
    const { session } = sessionOf(media);
    await outputOf(session);
    const once = session.mediaChars;
    await outputOf(session);
    expect(session.mediaChars).toBe(once * 2);
    expect(once).toBeGreaterThan(wavOf(2).length);
    expect(session.audioBytes).toBe(wavOf(2).length * 2);
  });
});
