/**
 * @file fal video input upload — the first file (the first frame, when there
 * is one) first and alone, then the image, audio and video refs and the end
 * frame (last) in parallel over the shared `../client/upload.ts` session, so a
 * failed first upload sends every later file of the request as a data URI.
 */

import type { VideoFile } from "../../video/contract";
import type { UploadOptions } from "../client/upload";
import { createUploadSession, uploadFiles, uploadOne } from "../client/upload";
import type { FalContext } from "../types";
import type { SplitReferences, UploadedUrls } from "./models";

/**
 * Makes a request's first frame, refs and end frame readable by fal: the
 * first file alone (the first frame, when there is one), then the image, audio
 * and video refs and the end frame (last) in parallel, at most 4 at a time. After an upload failure the
 * remaining files of this call go as data URIs.
 *
 * @param ctx - Plugin context (`config.upload`, `config.uploadUrl`, `config.timeoutMs`, `state.uploads`, `log`).
 * @param image - The first frame, if any.
 * @param references - Image, audio and video refs, already checked against the model's limits.
 * @param options - Key and caller signal.
 * @param endImage - The end frame, when the request has one (the model was checked to take it).
 * @returns URLs (or data URIs) for the image, for each image, audio and video ref in order, and for the end frame when there is one.
 * @throws {Error} When a file cannot be read, or the caller aborted.
 */
export async function uploadInputs(
  ctx: FalContext,
  image: VideoFile | undefined,
  references: SplitReferences,
  options: UploadOptions,
  endImage?: VideoFile
): Promise<UploadedUrls> {
  // Every input in body order: first frame, refs, end frame
  const files = [...references.images, ...references.audio, ...references.videos];
  if (image !== undefined) files.unshift(image);
  if (endImage !== undefined) files.push(endImage);
  const [first, ...rest] = files;
  if (first === undefined) return { refs: [], audioRefs: [], videoRefs: [] };

  // The first file goes alone; a failure here flips the session to data-uri
  const session = createUploadSession(ctx);
  const firstUrl = await uploadOne(ctx, session, first, options);
  const urls = [firstUrl, ...(await uploadFiles(ctx, rest, options, session))];

  // Slice the flat URL list back into the first frame, the three groups and the end frame
  const imageStart = image === undefined ? 0 : 1;
  const audioStart = imageStart + references.images.length;
  const videoStart = audioStart + references.audio.length;
  const endStart = videoStart + references.videos.length;
  const base: UploadedUrls = {
    refs: urls.slice(imageStart, audioStart),
    audioRefs: urls.slice(audioStart, videoStart),
    videoRefs: urls.slice(videoStart, endStart)
  };
  if (image !== undefined) base.image = firstUrl;
  const endUrl = urls[endStart];
  return endUrl === undefined ? base : { ...base, endImage: endUrl };
}
