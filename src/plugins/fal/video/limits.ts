/**
 * @file Checks of a request against its catalog row's `limits`, before any
 * upload. Only rows with `limits` are checked; for the others fal answers 422.
 */
import type { VideoFile, VideoRequest } from "../../video/contract";
import type { ClipLimits, ResolvedFalModel, SplitReferences } from "./models";
import { requestSeconds } from "./models";
import { videoFileSeconds } from "./mp4-duration";

/** Lengths are compared in whole milliseconds, so a float sum of 30 s stays 30 s. */
const MILLISECONDS = 1000;

/**
 * Refuses a first frame that is not an image, or a source clip that is not a video.
 *
 * @param model - The resolved catalog row.
 * @param image - The request's `image`, if any.
 * @throws {Error} A plain (terminal) two-line error.
 */
function checkImageKind(model: ResolvedFalModel, image: VideoFile | undefined): void {
  if (image === undefined) return;

  const isVideo = image.mimeType.startsWith("video/");
  if (model.sourceVideo === true && !isVideo) {
    throw new Error(
      `[ai] fal model "${model.alias}" continues a video, got ${image.mimeType}.\n  Set input.image to the clip to continue.`
    );
  }
  if (model.sourceVideo !== true && !image.mimeType.startsWith("image/")) {
    throw new Error(
      `[ai] fal model "${model.alias}" takes an image as the first frame, got ${image.mimeType}.\n  Put a guide video in input.refs.`
    );
  }
}

/**
 * Refuses input videos that are too short, or too long together. A video
 * whose length cannot be read passes: fal checks it.
 *
 * @param model - The resolved catalog row.
 * @param limits - Its limits.
 * @param videos - The guide videos, or the one source clip.
 * @throws {Error} A plain (terminal) two-line error.
 */
function checkVideoLengths(
  model: ResolvedFalModel,
  limits: ClipLimits,
  videos: readonly VideoFile[]
): void {
  const lengths = videos
    .map(file => videoFileSeconds(file.path))
    .filter(seconds => seconds !== undefined);

  const tooShort = lengths.find(seconds => seconds < limits.minVideoSec);
  if (tooShort !== undefined) {
    throw new Error(
      `[ai] fal model "${model.alias}" takes input videos of at least ${limits.minVideoSec} s, got ${tooShort.toFixed(2)} s.\n  Hold the last frame of the video, or use a longer one.`
    );
  }

  // Only the end of a long source clip is read, so it has no upper limit.
  if (model.sourceVideo === true) return;
  const total = lengths.reduce((sum, seconds) => sum + seconds, 0);
  if (Math.round(total * MILLISECONDS) > limits.maxVideoSec * MILLISECONDS) {
    throw new Error(
      `[ai] fal model "${model.alias}" takes at most ${limits.maxVideoSec} s of input video together, got ${total.toFixed(2)} s.\n  Cut the videos, or remove one from input.refs.`
    );
  }
}

/**
 * Checks clip length, resolution, prompt length, the kind of `image` and the
 * lengths of the input videos against the row's `limits`.
 *
 * @param model - The resolved catalog row.
 * @param request - The video request.
 * @param references - The request's refs, split and counted.
 * @throws {Error} A plain (terminal) two-line error for the first broken limit.
 * @example
 * ```ts
 * checkClipLimits(resolveFalModel("muse-video-2"), { model: "muse-video-2", prompt: "p", seconds: 3 }, { images: [], audio: [], videos: [] });
 * // throws: '[ai] fal model "muse-video-2" takes a whole number of seconds from 4 to 30, got 3.\n  Change input.seconds.'
 * ```
 */
export function checkClipLimits(
  model: ResolvedFalModel,
  request: VideoRequest,
  references: SplitReferences
): void {
  const { limits } = model;
  if (limits === undefined) return;

  // The clip: length, size, prompt
  const seconds = requestSeconds(request);
  const isInRange = seconds >= limits.minSeconds && seconds <= limits.maxSeconds;
  if (!Number.isInteger(seconds) || !isInRange) {
    throw new Error(
      `[ai] fal model "${model.alias}" takes a whole number of seconds from ${limits.minSeconds} to ${limits.maxSeconds}, got ${seconds}.\n  Change input.seconds.`
    );
  }
  if (request.resolution !== undefined && !limits.resolutions.includes(request.resolution)) {
    throw new Error(
      `[ai] fal model "${model.alias}" renders ${limits.resolutions.join(", ")} only, got ${request.resolution}.\n  Change or remove input.resolution.`
    );
  }
  const promptChars = [...request.prompt].length;
  if (promptChars > limits.maxPromptChars) {
    throw new Error(
      `[ai] fal model "${model.alias}" takes a prompt of at most ${limits.maxPromptChars} characters, got ${promptChars}.\n  Shorten input.prompt.`
    );
  }

  // The input files: kind, then length
  checkImageKind(model, request.image);
  const isSource = model.sourceVideo === true && request.image !== undefined;
  checkVideoLengths(model, limits, isSource ? [request.image as VideoFile] : references.videos);
}
