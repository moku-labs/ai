/**
 * @file openai watch reads — answers the calls of the model: the facts of a
 * video, or the frames and the sound of a stretch from the caller's reader.
 * What cannot be given is answered in words that name it, so the model asks
 * again and a paid conversation never dies on one read.
 */
import { z } from "zod";
import type {
  WatchMedia,
  WatchRead,
  WatchReader,
  WatchReadRequest,
  WatchVideo
} from "../../watch/contract";
import type { OpenaiVideoMedia, OpenaiVideoOutput } from "../types";

/** Bytes in a MiB. */
const MIB = 1024 * 1024;

/** Most frames of one read (OpenAI's limit). */
const MAX_FRAMES = 16_384;

/** Largest frame before base64, and largest sound as a data URL (OpenAI's limits). */
const MAX_FILE = 50 * MIB;

/** Most decoded sound of one request, earlier reads included (OpenAI's limit). */
const MAX_AUDIO_BYTES = 64 * MIB;

/**
 * Most data-URL characters of one request, earlier reads included. OpenAI
 * takes 512 MiB, but a JavaScript string ends just below that and the body is one string.
 */
const MAX_MEDIA_CHARS = 400 * MIB;

/** Shortest sound OpenAI takes, seconds. */
const MIN_AUDIO_SEC = 0.0125;

/** Longest sound OpenAI takes in one piece, seconds. */
const MAX_AUDIO_SEC = 20 * 60;

/** Rounding slack when seconds are compared. */
const SLACK_SEC = 1e-6;

/** Size of a WAV header, bytes. */
const WAV_HEADER = 44;

/** Where a WAV header keeps its bytes per second. */
const WAV_BYTE_RATE_AT = 28;

/** Said once the cost limit is reached. */
const NO_MORE = "No more reads: the budget is used. Answer from what you have seen.";

/** Said when the reader threw or gave something that is not media. */
const FAILED = "This read failed. Ask for a shorter stretch or fewer frames, inside the video.";

/** Said when the stretch does not fit OpenAI's limits. */
const TOO_LARGE = "This read is too large. Ask for a shorter stretch, or fewer or smaller frames.";

/** Said when the conversation holds no more media. */
const FULL =
  "This read does not fit: the conversation is nearly full. Ask for much less, or answer from what you have seen.";

/** Said when frames were asked for and none came. */
const NO_FRAMES =
  "No frame was returned for this stretch. Ask for another stretch, or the audio alone.";

/** Said when only the sound was asked for and none came. */
const NO_AUDIO = "No audio was returned for this stretch. Ask for frames, or another stretch.";

/** The two calls the model makes. */
const CallSchema = z.object({
  type: z.enum(["video_metadata_call", "video_read_call"]),
  call_id: z.string(),
  video_id: z.string().nullish()
});

/** What a read call asks for, in the video's own seconds. */
const ReadCallSchema = z.object({
  start_seconds: z.number(),
  end_seconds: z.number(),
  modalities: z.array(z.string()),
  frames: z
    .object({
      fps: z.number().nullish(),
      size: z.object({ width: z.number(), height: z.number() }).nullish(),
      crop: z
        .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
        .nullish()
    })
    .nullish()
});

/** What the model asks for in one read call. */
type ReadCall = z.infer<typeof ReadCallSchema>;

/**
 * The reads of one watch: the videos, the reader, what was read so far and
 * how much media the conversation holds.
 *
 * @example
 * ```ts
 * const session: ReadSession = { videos: new Map([["take", take]]), read, onFailed: () => undefined, isOpen: true, reads: [], mediaChars: 0, audioBytes: 0 };
 * ```
 */
export type ReadSession = {
  /** The videos by id. */
  videos: ReadonlyMap<string, WatchVideo>;
  /** The caller's reader. */
  read: WatchReader;
  /** Told when the reader failed, with the video; its error stays with the caller. */
  onFailed: (video: string) => void;
  /** Reads are still answered; false once the cost limit is reached. */
  isOpen: boolean;
  /** The reads the model got. */
  reads: WatchRead[];
  /** Data-URL characters in the conversation. */
  mediaChars: number;
  /** Decoded sound in the conversation, bytes. */
  audioBytes: number;
};

/**
 * Bytes as a data URL.
 *
 * @param mimeType - Their type.
 * @param bytes - The bytes.
 * @returns The URL.
 * @example
 * ```ts
 * dataUrl("image/jpeg", new Uint8Array([255])); // => "data:image/jpeg;base64,/w=="
 * ```
 */
function dataUrl(mimeType: string, bytes: Uint8Array): string {
  return `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}`;
}

/**
 * The length of a WAV file in seconds, from its header.
 *
 * @param wav - The file.
 * @returns The seconds; 0 for a file with no samples.
 * @example
 * ```ts
 * wavSeconds(oneSecondWav); // => 1
 * ```
 */
function wavSeconds(wav: Uint8Array): number {
  if (wav.length <= WAV_HEADER) return 0;
  const header = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  return (wav.length - WAV_HEADER) / header.getUint32(WAV_BYTE_RATE_AT, true);
}

/**
 * The stretch to ask the reader for: the end held inside the video, the sound
 * left out for a file without it.
 *
 * @param video - The video.
 * @param call - What the model asks for.
 * @returns The stretch, or the words that say why there is none.
 */
function stretchOf(video: WatchVideo, call: ReadCall): WatchReadRequest | string {
  const firstSec = video.fromSec ?? 0;
  const toSec = Math.min(call.end_seconds, video.durationSec);

  // The sound must start where the model asked, so an early start cannot be moved.
  if (call.start_seconds < firstSec - SLACK_SEC || call.start_seconds >= toSec) {
    return `Only ${firstSec} to ${video.durationSec} seconds of this video can be read. Ask for a stretch inside them.`;
  }

  const { fps, size, crop } = call.frames ?? {};
  const frames = { ...(fps && { fps }), ...(size && { size }), ...(crop && { crop }) };
  return {
    video: video.id,
    fromSec: call.start_seconds,
    toSec,
    ...(call.modalities.includes("frames") ? { frames } : {}),
    audio: call.modalities.includes("audio") && video.hasAudio
  };
}

/**
 * The frames of a read: each with its second, the ones past the end left out.
 *
 * @param ask - The stretch.
 * @param given - What the reader gave.
 * @returns The frames as they are sent.
 * @throws {RangeError} When the reader gave no usable rate, or an empty frame.
 */
function framesOf(
  ask: WatchReadRequest,
  given: NonNullable<WatchMedia["frames"]>
): NonNullable<OpenaiVideoMedia["frames"]> {
  const hasRate = Number.isFinite(given.fps) && given.fps > 0;
  if (!hasRate) throw new RangeError("[ai] The reader gave frames without a rate.");
  if (given.images.some(image => image.length === 0)) {
    throw new RangeError("[ai] The reader gave an empty frame.");
  }
  return given.images
    .map((image, index) => ({ image, second: ask.fromSec + index / given.fps }))
    .filter(({ second }) => second < ask.toSec - SLACK_SEC)
    .map(({ image, second }) => ({
      timestamp_seconds: second,
      image_url: dataUrl(given.mimeType ?? "image/jpeg", image)
    }));
}

/**
 * The sound of a read, when it is long enough for OpenAI.
 *
 * @param given - What the reader gave.
 * @returns The WAV file, or undefined.
 */
function soundOf(given: WatchMedia): Uint8Array | undefined {
  const { audio } = given;
  return audio !== undefined && wavSeconds(audio) >= MIN_AUDIO_SEC ? audio : undefined;
}

/**
 * Why a read cannot be sent, by OpenAI's limits.
 *
 * @param session - What the conversation holds.
 * @param media - The read.
 * @param given - What the reader gave.
 * @param audioSec - Seconds of sound that are sent.
 * @returns The words for the model, or undefined when it fits.
 */
function limitHit(
  session: ReadSession,
  media: OpenaiVideoMedia,
  given: WatchMedia,
  audioSec: number
): string | undefined {
  const images = given.frames?.images ?? [];
  const isTooLarge =
    audioSec > MAX_AUDIO_SEC ||
    images.length > MAX_FRAMES ||
    images.some(image => image.length > MAX_FILE) ||
    (media.audio?.audio_url.length ?? 0) > MAX_FILE;
  if (isTooLarge) return TOO_LARGE;

  const isFull =
    session.mediaChars + charsOf(media) > MAX_MEDIA_CHARS ||
    session.audioBytes + audioBytesOf(media, given) > MAX_AUDIO_BYTES;
  return isFull ? FULL : undefined;
}

/**
 * Data-URL characters of a read.
 *
 * @param media - The read.
 * @returns The count.
 */
function charsOf(media: OpenaiVideoMedia): number {
  const frames = media.frames ?? [];
  return frames.reduce(
    (sum, frame) => sum + frame.image_url.length,
    media.audio?.audio_url.length ?? 0
  );
}

/**
 * Decoded sound of a read, bytes.
 *
 * @param media - The read as it is sent.
 * @param given - What the reader gave.
 * @returns The bytes; 0 when no sound is sent.
 */
function audioBytesOf(media: OpenaiVideoMedia, given: WatchMedia): number {
  return media.audio === undefined ? 0 : (given.audio?.length ?? 0);
}

/**
 * Reads one stretch: asks the reader, checks what came and counts it.
 *
 * @param session - The reads so far; a read that is sent is added.
 * @param ask - The stretch.
 * @param signal - The caller's abort signal.
 * @returns The media, or the words that name what was not returned.
 * @throws {unknown} The reader's error.
 */
async function readStretch(
  session: ReadSession,
  ask: WatchReadRequest,
  signal: AbortSignal | undefined
): Promise<OpenaiVideoMedia | string> {
  // Only the sound of a file without it: there is nothing to ask the reader for.
  if (ask.frames === undefined && !ask.audio) return NO_AUDIO;
  const given = await session.read(ask, signal);

  // Only what was asked for is sent; a sound too short for OpenAI is none.
  const frames = ask.frames && given.frames ? framesOf(ask, given.frames) : [];
  const sound = ask.audio ? soundOf(given) : undefined;
  const audioSec = sound === undefined ? 0 : wavSeconds(sound);
  if (ask.frames !== undefined && frames.length === 0) return NO_FRAMES;
  if (ask.frames === undefined && sound === undefined) return NO_AUDIO;

  const media: OpenaiVideoMedia = {
    ...(frames.length > 0 ? { frames } : {}),
    ...(sound && {
      audio: { start_seconds: ask.fromSec, audio_url: dataUrl("audio/wav", sound) }
    })
  };
  const hit = limitHit(session, media, given, audioSec);
  if (hit !== undefined) return hit;

  // Sent: it stays in the conversation and counts as read.
  session.mediaChars += charsOf(media);
  session.audioBytes += audioBytesOf(media, given);
  session.reads.push({
    video: ask.video,
    fromSec: ask.fromSec,
    toSec: ask.toSec,
    frames: frames.length,
    fps: frames.length > 0 ? (given.frames?.fps ?? 0) : 0,
    cropped: ask.frames?.crop !== undefined,
    audioSec
  });
  return media;
}

/**
 * The output of one read call.
 *
 * @param session - The reads so far.
 * @param item - The call as it came.
 * @param video - The video it names, if there is one.
 * @param signal - The caller's abort signal.
 * @returns The media, or words.
 * @throws {unknown} The abort reason.
 */
async function readOutput(
  session: ReadSession,
  item: unknown,
  video: WatchVideo | undefined,
  signal: AbortSignal | undefined
): Promise<OpenaiVideoMedia | string> {
  if (!session.isOpen) return NO_MORE;
  const call = ReadCallSchema.safeParse(item);
  if (video === undefined || !call.success) return FAILED;

  const ask = stretchOf(video, call.data);
  if (typeof ask === "string") return ask;
  try {
    return await readStretch(session, ask, signal);
  } catch {
    // Only an abort ends the watch; the reader's own error never reaches the model.
    signal?.throwIfAborted();
    session.onFailed(video.id);
    return FAILED;
  }
}

/**
 * Answers the calls of one model answer, in their order.
 *
 * @param session - The videos, the reader and the reads so far.
 * @param items - The output items of the answer.
 * @param signal - The caller's abort signal.
 * @returns One output per call; `[]` when the model made none and has answered.
 * @throws {unknown} The abort reason.
 * @example
 * ```ts
 * const outputs = await answerCalls(session, response.output, signal);
 * ```
 */
export async function answerCalls(
  session: ReadSession,
  items: readonly unknown[],
  signal: AbortSignal | undefined
): Promise<OpenaiVideoOutput[]> {
  const outputs: OpenaiVideoOutput[] = [];
  for (const item of items) {
    const call = CallSchema.safeParse(item);
    if (!call.success) continue;

    const { type, call_id } = call.data;
    const video = session.videos.get(call.data.video_id ?? "");
    const head = { execution: "client", call_id } as const;
    if (type === "video_metadata_call") {
      const output = video === undefined ? "There is no such video_id." : metadataOf(video);
      outputs.push({ type: "video_metadata_call_output", ...head, output });
      continue;
    }
    const output = await readOutput(session, item, video, signal);
    outputs.push({ type: "video_read_call_output", ...head, status: "completed", output });
  }
  return outputs;
}

/**
 * The facts of a video as OpenAI takes them.
 *
 * @param video - The video.
 * @returns The facts.
 * @example
 * ```ts
 * metadataOf(take).duration_seconds; // => 4.5
 * ```
 */
function metadataOf(video: WatchVideo) {
  return {
    duration_seconds: video.durationSec,
    width: video.width,
    height: video.height,
    source_fps: video.fps,
    has_audio: video.hasAudio
  };
}
