/**
 * @file Muse Video 2 — the model's limits as data, the mode its inputs ask
 * for, the fal endpoint of each mode and the two request bodies. The limits
 * and the mode say nothing about fal: they belong to the model. The catalog
 * rows that use them are in `./models.ts`.
 */
import type { BodyInput, ClipLimits, OptionalImageBodyInput } from "./models";

/**
 * Limits of Muse Video 2, from the fal schemas of 2026-12-18. `maxImages`
 * counts the first frame; `maxVideoSec` is the length of all guide videos
 * together, and the part of a source clip a continuation reads.
 *
 * @example
 * ```ts
 * museLimits.maxSeconds; // => 30
 * ```
 */
export const museLimits = {
  minSeconds: 4,
  maxSeconds: 30,
  resolutions: ["720p"],
  maxPromptChars: 10_000,
  minVideoSec: 4,
  maxVideoSec: 30,
  maxImages: 20,
  maxVideos: 5,
  maxAudios: 5
} as const satisfies ClipLimits & { maxImages: number; maxVideos: number; maxAudios: number };

/** The one resolution Muse Video 2 renders. */
const MUSE_RESOLUTION = museLimits.resolutions[0];

/**
 * What a Muse request does: follow references only, follow a guide video, or
 * continue a source clip.
 *
 * @example
 * ```ts
 * const mode: MuseMode = "guided";
 * ```
 */
export type MuseMode = "reference" | "guided" | "continue";

/**
 * The inputs that decide the mode.
 *
 * @example
 * ```ts
 * const inputs: MuseInputs = { videoRefs: ["https://cdn/pencil.mp4"] };
 * ```
 */
export type MuseInputs = {
  /** The clip to continue, when there is one. */
  source?: string | undefined;
  /** The guide videos. */
  videoRefs: readonly string[];
};

/**
 * Request body of the three `meta/muse-video-2` endpoints: `video_urls` only
 * on video-to-video, `video_url` only on continue-video. Integer duration; no
 * seed and no audio flag (sound is always on).
 *
 * @example
 * ```ts
 * const body: MuseBody = {
 *   prompt: "p", duration: 9, resolution: "720p", aspect_ratio: "9:16", reference_image_urls: ["u"], video_urls: ["v"]
 * };
 * ```
 */
export type MuseBody = {
  prompt: string;
  duration: number;
  resolution: string;
  aspect_ratio: string;
  reference_image_urls?: string[];
  reference_audio_urls?: string[];
  video_urls?: string[];
  video_url?: string;
};

/** fal endpoint of each mode. */
const MUSE_ENDPOINTS: Readonly<Record<MuseMode, string>> = {
  reference: "meta/muse-video-2/reference-to-video",
  guided: "meta/muse-video-2/video-to-video",
  continue: "meta/muse-video-2/continue-video"
};

/**
 * The mode a request's inputs ask for. A source clip wins over guide videos.
 *
 * @param inputs - The source clip and the guide videos.
 * @returns The mode.
 * @example
 * ```ts
 * museMode({ videoRefs: [] }); // => "reference"
 * museMode({ videoRefs: ["https://cdn/pencil.mp4"] }); // => "guided"
 * ```
 */
export function museMode(inputs: MuseInputs): MuseMode {
  if (inputs.source !== undefined) return "continue";
  return inputs.videoRefs.length > 0 ? "guided" : "reference";
}

/**
 * The fal endpoint for a request's inputs.
 *
 * @param inputs - The source clip and the guide videos.
 * @returns The endpoint id.
 * @example
 * ```ts
 * museEndpoint({ videoRefs: [] }); // => "meta/muse-video-2/reference-to-video"
 * ```
 */
export function museEndpoint(inputs: MuseInputs): string {
  return MUSE_ENDPOINTS[museMode(inputs)];
}

/**
 * The fields every mode sends. An empty image or audio list is left out.
 *
 * @param input - Resolved body input.
 * @param images - Reference image URLs, in `@Image1`… order.
 * @returns The shared part of the body.
 */
function museCommonBody(input: OptionalImageBodyInput, images: string[]): MuseBody {
  const body: MuseBody = {
    prompt: input.prompt,
    duration: input.seconds,
    resolution: MUSE_RESOLUTION,
    aspect_ratio: input.aspect
  };
  if (images.length > 0) body.reference_image_urls = images;
  if (input.audioRefUrls.length > 0) body.reference_audio_urls = input.audioRefUrls;
  return body;
}

/**
 * Body of a reference or guided clip: the first frame, when there is one,
 * leads `reference_image_urls`; `video_urls` only when there are guides (fal
 * answers 422 to an empty list).
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
export function museReferenceBody(input: OptionalImageBodyInput): MuseBody {
  const firstFrame = input.imageUrl === undefined ? [] : [input.imageUrl];
  const body = museCommonBody(input, [...firstFrame, ...input.refUrls]);
  if (input.videoRefUrls.length > 0) body.video_urls = input.videoRefUrls;
  return body;
}

/**
 * Body of a continuation: the request's `image` holds the source clip and
 * goes out as `video_url`; only the new footage comes back.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
export function museContinueBody(input: BodyInput): MuseBody {
  return { ...museCommonBody(input, input.refUrls), video_url: input.imageUrl };
}
