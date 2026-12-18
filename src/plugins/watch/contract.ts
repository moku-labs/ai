/**
 * @file watch capability contract — task-owned; providers implement this.
 *
 * A model watches videos with their sound and answers a prompt. It asks for
 * the stretches it wants and the caller's reader gives them: the package never
 * opens a video file. Self-contained: it imports no plugin module.
 */

/**
 * One video the model may watch: its id and the facts of the file the model
 * asks for. Seconds are the video's own, from 0.
 *
 * @example
 * ```ts
 * const take: WatchVideo = { id: "take", durationSec: 4.5, width: 720, height: 1280, fps: 24, hasAudio: true };
 * ```
 */
export type WatchVideo = {
  /** The id the model and the reader use, 1 to 64 bytes. */
  id: string;
  /** Length in seconds; nothing at or after it is read. */
  durationSec: number;
  /** First second that may be read. Default 0. */
  fromSec?: number;
  /** Width of the picture, px. */
  width: number;
  /** Height of the picture, px. */
  height: number;
  /** Frame rate of the file. */
  fps: number;
  /** Whether the file has sound. */
  hasAudio: boolean;
};

/**
 * A picture sent beside the videos, such as a reference face.
 *
 * @example
 * ```ts
 * const face: WatchPicture = { path: "refs/hero.jpg", mimeType: "image/jpeg", label: "the hero" };
 * ```
 */
export type WatchPicture = {
  /** Path of the file on disk. */
  path: string;
  /** MIME type, e.g. `"image/jpeg"`. */
  mimeType: string;
  /** What the picture shows; sent as text before it. */
  label?: string;
};

/**
 * One request to watch videos. Plain data: the reader goes in {@link WatchOptions}.
 *
 * @example
 * ```ts
 * const request: WatchRequest = { model: "gpt-6.3-astra", prompt: "Watch video take. What looks wrong?", videos: [take], maxCostUsd: 0.6 };
 * ```
 */
export type WatchRequest = {
  /** Provider model id. */
  model: string;
  /** What to watch for; name the video ids in it. */
  prompt: string;
  /** The videos, at least one. */
  videos: WatchVideo[];
  /** Pictures sent before the videos. */
  pictures?: WatchPicture[];
  /**
   * Once the model calls cost this much, no more reads are answered and the
   * next call must answer. The call that crosses it and that last call are paid too.
   */
  maxCostUsd: number;
  /** Most model calls; the last one must answer. Default 30. */
  maxTurns?: number;
  /** Provider params; each provider documents which keys it reads. */
  params?: Record<string, unknown>;
};

/**
 * What `estimate` needs of a request: no video has to be opened for it.
 *
 * @example
 * ```ts
 * const ask: WatchEstimateRequest = { model: "gpt-6.3-astra", maxCostUsd: 0.6 };
 * ```
 */
export type WatchEstimateRequest = Pick<WatchRequest, "model" | "maxCostUsd">;

/**
 * A stretch of one video the model wants, already held inside the video.
 *
 * @example
 * ```ts
 * const ask: WatchReadRequest = { video: "take", fromSec: 1, toSec: 3, frames: { fps: 2, size: { width: 432, height: 768 } }, audio: true };
 * ```
 */
export type WatchReadRequest = {
  /** Id of the video. */
  video: string;
  /** First second, inclusive. */
  fromSec: number;
  /** Last second, exclusive. */
  toSec: number;
  /** The frames wanted; absent when only the sound is. */
  frames?: {
    /** Frames per second. */
    fps?: number;
    /** Part of the picture in source pixels from the top left; cut before the resize. */
    crop?: { x: number; y: number; width: number; height: number };
    /** Size of the frames, px. */
    size?: { width: number; height: number };
  };
  /** Whether the sound is wanted; false for a file without sound. */
  audio: boolean;
};

/**
 * What the reader gives back for a stretch.
 *
 * @example
 * ```ts
 * const media: WatchMedia = { frames: { fps: 2, images: [jpeg0, jpeg1, jpeg2, jpeg3] }, audio: wav };
 * ```
 */
export type WatchMedia = {
  /** The frames in order, evenly spaced from `fromSec`. */
  frames?: {
    /** The rate they were really taken at. */
    fps: number;
    /** The encoded images. */
    images: Uint8Array[];
    /** Their type. Default `"image/jpeg"`. */
    mimeType?: "image/jpeg" | "image/png";
  };
  /** The sound as a WAV file that starts at `fromSec`. */
  audio?: Uint8Array;
};

/**
 * The caller's reader. When it throws, the model is told the read failed and
 * may ask again; the error text is never sent.
 *
 * @example
 * ```ts
 * const read: WatchReader = (ask, signal) => cutWithFfmpeg(files[ask.video], ask, signal);
 * ```
 */
export type WatchReader = (read: WatchReadRequest, signal?: AbortSignal) => Promise<WatchMedia>;

/**
 * Token usage of one model call, or of all of them.
 *
 * @example
 * ```ts
 * const usage: WatchUsage = { promptTokens: 12_000, completionTokens: 300, cachedTokens: 9000, cacheWriteTokens: 2500 };
 * ```
 */
export type WatchUsage = {
  /** All input tokens: text, frames and sound, cached ones included. */
  promptTokens: number;
  /** Output tokens, reasoning included. */
  completionTokens: number;
  /** Input tokens read from the cache. */
  cachedTokens: number;
  /** Input tokens written to the cache. */
  cacheWriteTokens: number;
};

/**
 * One paid model call, JSON-safe.
 *
 * @example
 * ```ts
 * const turn: WatchTurn = { costUsd: 0.013, usage, answer: { status: "completed", output: [] } };
 * ```
 */
export type WatchTurn = {
  /** What the call cost, USD. */
  costUsd: number;
  /** Its tokens. */
  usage: WatchUsage;
  /** The provider's answer as it came; only the provider reads it. */
  answer: unknown;
};

/**
 * Runs one model call; keys are `model:1`, `model:2`, … It sees the cost of
 * each call as soon as it is paid, also when the watch fails later. A journal
 * returns the stored turn instead of running `work`, and that call is not paid again.
 *
 * @example
 * ```ts
 * // Book every call as it happens.
 * const step: WatchStep = async (key, work) => {
 *   const turn = await work();
 *   book(key, turn.costUsd);
 *   return turn;
 * };
 * ```
 */
export type WatchStep = (
  key: string,
  work: (signal?: AbortSignal) => Promise<WatchTurn>
) => Promise<WatchTurn>;

/**
 * One read the model got.
 *
 * @example
 * ```ts
 * const read: WatchRead = { video: "take", fromSec: 0, toSec: 4.5, frames: 36, fps: 8, cropped: false, audioSec: 4.5 };
 * ```
 */
export type WatchRead = {
  /** Id of the video. */
  video: string;
  /** First second, inclusive. */
  fromSec: number;
  /** Last second, exclusive. */
  toSec: number;
  /** Frames sent; 0 for a read of the sound alone. */
  frames: number;
  /** Their rate; 0 without frames. */
  fps: number;
  /** The frames show a part of the picture only. */
  cropped: boolean;
  /** Seconds of sound sent, from `fromSec`; 0 without sound. */
  audioSec: number;
};

/**
 * A stretch of a video, seconds.
 *
 * @example
 * ```ts
 * const stretch: WatchStretch = { fromSec: 2, toSec: 3.5 };
 * ```
 */
export type WatchStretch = { fromSec: number; toSec: number };

/**
 * What the model did not get of one video.
 *
 * @example
 * ```ts
 * const gap: WatchGap = { video: "take", picture: [], audio: [{ fromSec: 2, toSec: 3.5 }] };
 * ```
 */
export type WatchGap = {
  /** Id of the video. */
  video: string;
  /** Stretches no whole-picture read at 4 frames a second or more covered. */
  picture: WatchStretch[];
  /** Stretches of sound no read covered; `[]` for a file without sound. */
  audio: WatchStretch[];
};

/**
 * What a watch gives back.
 *
 * @example
 * ```ts
 * const result: WatchResult = { text: "She glides.", finishReason: "stop", costUsd: 0.12, usage, turns: 4, reads, notWatched: [] };
 * ```
 */
export type WatchResult = {
  /** The model's answer. */
  text: string;
  /** Why it ended: `"length"` is an answer cut by the output limit. */
  finishReason: "stop" | "length" | "other";
  /** Cost of all model calls, replayed ones included, USD. */
  costUsd: number;
  /** Tokens of all model calls. */
  usage: WatchUsage;
  /** Model calls made. */
  turns: number;
  /** The reads the model got, in order. */
  reads: WatchRead[];
  /** What it did not get, one entry per video with a gap; counted from `reads`. */
  notWatched: WatchGap[];
  /** Model and provider; metadata only. */
  meta?: Record<string, unknown>;
};

/**
 * Options of one watch.
 *
 * @example
 * ```ts
 * const opts: WatchOptions = { read, step, signal };
 * ```
 */
export type WatchOptions = {
  /** Gives the frames and the sound the model asks for. */
  read: WatchReader;
  /** Runs each model call: a journal, or a cost report. */
  step?: WatchStep;
  /** Cancels the model call, the reader and the waits. */
  signal?: AbortSignal;
};

/**
 * The handler a provider registers under the "watch" task. The facade adds
 * `notWatched` to its result.
 *
 * @example
 * ```ts
 * const handler: WatchHandler = {
 *   estimate: request => ({ usd: request.maxCostUsd }),
 *   execute: (request, opts) => runLoop(request, opts)
 * };
 * ```
 */
export type WatchHandler = {
  /**
   * The budget of a watch, offline.
   *
   * @param request - The model and the limit.
   * @returns The cost in USD.
   */
  estimate(request: WatchEstimateRequest): { usd: number };
  /**
   * Runs the whole conversation.
   *
   * @param request - The request.
   * @param opts - The reader, the step, the signal.
   * @returns The answer, its cost and the reads.
   */
  execute(request: WatchRequest, opts: WatchOptions): Promise<Omit<WatchResult, "notWatched">>;
};
