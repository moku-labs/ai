/**
 * @file fal video price table — data module (USD per second of video, plus
 * reference-token rates), and the one lookup that estimate and actual cost
 * share. An alias or resolution without a price throws: a paid job never runs
 * at an unknown price (D13). The root `../prices.ts` merges this table,
 * unprefixed, with the other tasks' tables and `config.priceOverrides`.
 */
import { readFileSync } from "node:fs";
import type { EstimateInput, EstimateRequest, VideoFile } from "../../video/contract";
import { resolvePrices } from "../prices";
import type { FalContext } from "../types";
import { imageSize } from "./image-size";
import type { ResolvedFalModel } from "./models";
import { modelAudio, modelResolution, requestSeconds, resolveFalModel } from "./models";
import { videoFileSeconds } from "./mp4-duration";

/**
 * Bundled USD-per-second prices from the fal model pages. Keys are
 * `<alias>@<resolution>`, `<alias>+audio` or `<alias>`. A model billed for
 * reference tokens also has `<alias>#refTokensIncluded` (tokens free per
 * request) and `<alias>#refTokenUsdPer1k`. A model billed per reference image
 * has `<alias>#refImagesIncluded` (images free per request) and
 * `<alias>#refImageUsd`. A model billed for the seconds of its input videos has
 * `<alias>#videoRefUsdPerSec`. A dated discount is `<key>#promoUsd` (and
 * `<alias>#promoVideoRefUsdPerSec`) until `<key>#promoEndsMs`, epoch
 * milliseconds. Override via `config.priceOverrides`.
 *
 * @example
 * ```ts
 * videoPrices["minimax-h3@768P"]; // => 0.06
 * ```
 */
export const videoPrices: Readonly<Record<string, number>> = {
  "seedance-2.5@480p": 0.2205,
  "seedance-2.5@720p": 0.473,
  "seedance-2.5-ref@480p": 0.2205,
  "seedance-2.5-ref@720p": 0.473,
  "minimax-h3@480P": 0.05,
  "minimax-h3@768P": 0.06,
  "minimax-h3@2K": 0.13,
  "minimax-h3@4K": 0.16,
  "minimax-h3-max-ref@480P": 0.05,
  "minimax-h3-max-ref@768P": 0.08,
  "minimax-h3-max-ref@1080P": 0.16,
  "minimax-h3-max-ref#refTokensIncluded": 4096,
  "minimax-h3-max-ref#refTokenUsdPer1k": 0.02,
  // H3 Max image-to-video: the list rate after the promo ends on 2026-09-30, so the estimate stays an upper bound.
  "minimax-h3-max-i2v@480P": 0.05,
  "minimax-h3-max-i2v@768P": 0.08,
  "minimax-h3-max-i2v@1080P": 0.16,
  "minimax-h3-ref@480P": 0.05,
  "minimax-h3-ref@768P": 0.06,
  "minimax-h3-ref@2K": 0.13,
  "minimax-h3-ref@4K": 0.16,
  "minimax-h3-ref#refImagesIncluded": 5,
  "minimax-h3-ref#refImageUsd": 0.08,
  "minimax-h3-max-extend@480P": 0.05,
  "minimax-h3-max-extend@768P": 0.08,
  "minimax-h3-max-extend@1080P": 0.16,
  "minimax-h3-max-extend@2K": 0.32,
  "minimax-h3-max-extend#refTokensIncluded": 4096,
  "minimax-h3-max-extend#refTokenUsdPer1k": 0.02,
  "kling-3-pro": 0.112,
  "kling-3-pro+audio": 0.168,
  "kling-o3-ref": 0.112,
  "kling-o3-ref+audio": 0.14,
  // fal llms.txt (2026-10-02): $0.168 per generated second, one rate (no audio flag)
  "kling-o3-v2v-ref": 0.168,
  "seedance-2.0-mini@480p": 0.0721,
  "seedance-2.0-mini@720p": 0.1547,
  "seedance-2.0-mini-ref@480p": 0.0721,
  "seedance-2.0-mini-ref@720p": 0.1547,
  "seedance-2.0-ref@720p": 0.3034,
  "seedance-2.0-ref@1080p": 0.682,
  "wan-3.0-ref@480p": 0.05,
  "wan-3.0-ref@720p": 0.1,
  "wan-3.0-ref@1080p": 0.2,
  "veo-3.1-fast@4k": 0.35,
  "veo-3.1-fast+audio": 0.15,
  "veo-3.1-fast": 0.1,
  "vidu-q3@360p": 0.07,
  "vidu-q3@540p": 0.07,
  "vidu-q3@720p": 0.154,
  "vidu-q3@1080p": 0.154,
  "vidu-q3-ref@360p": 0.07,
  "vidu-q3-ref@540p": 0.07,
  "vidu-q3-ref@720p": 0.154,
  "vidu-q3-ref@1080p": 0.154,
  "gemini-omni-1.1-flash@360p": 0.03,
  "gemini-omni-1.1-flash@720p": 0.1,
  "gemini-omni-1.1-flash@1080p": 0.15,
  "gemini-omni-1.1-flash@4k": 0.3,
  "gemini-omni-1.1-flash-ref@360p": 0.03,
  "gemini-omni-1.1-flash-ref@720p": 0.1,
  "gemini-omni-1.1-flash-ref@1080p": 0.15,
  "gemini-omni-1.1-flash-ref@4k": 0.3,
  "gemini-omni-1.2-flash-ref@360p": 0.0273,
  "gemini-omni-1.2-flash-ref@720p": 0.0819,
  "gemini-omni-1.2-flash-ref@1080p": 0.1229,
  "gemini-omni-1.2-flash-ref@4k": 0.2457,
  // fal pages (2026-12-18): $0.08 per output second and per input video second, every size and endpoint;
  // half of both "until midnight Pacific on January 1, 2027". Read as the start of that day, the earlier one.
  "muse-video-2": 0.08,
  "muse-video-2#videoRefUsdPerSec": 0.08,
  "muse-video-2#promoUsd": 0.04,
  "muse-video-2#promoVideoRefUsdPerSec": 0.04,
  "muse-video-2#promoEndsMs": Date.UTC(2027, 0, 1, 8)
};

/** Key suffix of the list price per input video second. */
const VIDEO_REF_SUFFIX = "#videoRefUsdPerSec";

/** Key suffix of the discounted price per input video second. */
const PROMO_VIDEO_REF_SUFFIX = "#promoVideoRefUsdPerSec";

/** Extensions of a `$file` that is no video, so it has no billed seconds. */
const NOT_VIDEO_FILE = /\.(?:png|jpe?g|webp|gif|mp3|wav|m4a|ogg)$/i;

/** Cost precision: results are rounded to micro-dollars so 5 x 0.06 is 0.3, not 0.30000000000000004. */
const MICRO_DOLLARS = 1_000_000;

/**
 * Reference-image tokens by aspect ratio (long side / short side), from the
 * fal MiniMax H3 Max pricing table. An image takes the first row whose ratio
 * is at least its own (within {@link RATIO_TOLERANCE}).
 */
const IMAGE_TOKENS_BY_RATIO: readonly (readonly [ratio: number, tokens: number])[] = [
  [1, 1024],
  [4 / 3, 1376],
  [16 / 9, 1824],
  [5 / 2, 2560]
];

/** Rounding slack when matching an image's ratio to a table row (1366 x 768 is 16:9). */
const RATIO_TOLERANCE = 0.01;

/** Tokens for an image whose ratio is unknown: the most a fal-accepted image costs (5:2). */
const WORST_CASE_IMAGE_TOKENS = 2560;

/** Tokens for the audio refs of one request: fal's 15 s combined maximum at ~80 tokens per second. */
const AUDIO_REF_TOKENS = 1200;

/**
 * The price keys to try, in order: `<alias>@<resolution>`, then
 * `<alias>+audio` when audio is on, then `<alias>`.
 *
 * @param alias - The model alias.
 * @param resolution - The effective resolution, if any.
 * @param audio - Whether audio is on.
 * @returns Keys in lookup order.
 * @example
 * ```ts
 * priceKeys("kling-3-pro", undefined, true); // => ["kling-3-pro+audio", "kling-3-pro"]
 * ```
 */
function priceKeys(alias: string, resolution: string | undefined, audio: boolean): string[] {
  const keys: string[] = [];
  if (resolution !== undefined) keys.push(`${alias}@${resolution}`);
  if (audio) keys.push(`${alias}+audio`);
  keys.push(alias);
  return keys;
}

/**
 * The key of the discount that belongs to a list price key.
 *
 * @param key - A list price key.
 * @returns The discount's key, in the table or not.
 * @example
 * ```ts
 * promoKeyOf("muse-video-2"); // => "muse-video-2#promoUsd"
 * promoKeyOf("muse-video-2#videoRefUsdPerSec"); // => "muse-video-2#promoVideoRefUsdPerSec"
 * ```
 */
function promoKeyOf(key: string): string {
  if (!key.endsWith(VIDEO_REF_SUFFIX)) return `${key}#promoUsd`;
  return key.slice(0, -VIDEO_REF_SUFFIX.length) + PROMO_VIDEO_REF_SUFFIX;
}

/**
 * Drops the bundled discount of every list price the config overrides, so an
 * override wins on both sides of the discount's end date.
 *
 * @param prices - The merged price table.
 * @param overrides - `config.priceOverrides`.
 * @returns The table without those discounts.
 * @example
 * ```ts
 * dropOverriddenPromos({ a: 1, "a#promoUsd": 0.5 }, { a: 1 }); // => { a: 1 }
 * ```
 */
export function dropOverriddenPromos(
  prices: Readonly<Record<string, number>>,
  overrides: Readonly<Record<string, number>>
): Record<string, number> {
  const promoKeys = Object.keys(overrides).map(key => promoKeyOf(key));
  const dropped = new Set(promoKeys.filter(key => !Object.hasOwn(overrides, key)));
  return Object.fromEntries(Object.entries(prices).filter(([key]) => !dropped.has(key)));
}

/**
 * The price under `key` right now: its discount while that runs, else the
 * list price. The clock is read at each call.
 *
 * @param prices - The effective price table.
 * @param key - The list price key.
 * @param promoEndsKey - The key of the discount's end.
 * @returns USD, or undefined when the table has no list price.
 * @example
 * ```ts
 * currentPrice({ a: 1, "a#promoUsd": 0.5, "a#promoEndsMs": 0 }, "a", "a#promoEndsMs"); // => 1
 * ```
 */
function currentPrice(
  prices: Readonly<Record<string, number>>,
  key: string,
  promoEndsKey: string
): number | undefined {
  const isPromo = Date.now() < (prices[promoEndsKey] ?? 0);
  const promo = isPromo ? prices[promoKeyOf(key)] : undefined;
  return promo ?? prices[key];
}

/**
 * Finds the USD-per-second price for a model variant, at its discount while one runs.
 *
 * @param prices - The effective price table.
 * @param alias - The model alias.
 * @param resolution - The effective resolution, if any.
 * @param audio - Whether audio is on.
 * @returns USD per second.
 * @throws {Error} The pinned two-line "no price" error when no key matches.
 * @example
 * ```ts
 * lookupPrice(videoPrices, "minimax-h3", "768P", false); // => 0.06
 * ```
 */
export function lookupPrice(
  prices: Readonly<Record<string, number>>,
  alias: string,
  resolution: string | undefined,
  audio: boolean
): number {
  for (const key of priceKeys(alias, resolution, audio)) {
    const price = currentPrice(prices, key, `${key}#promoEndsMs`);
    if (price !== undefined) return price;
  }
  throw new Error(
    `[ai] No price for fal model "${alias}" (${resolution ?? "default"}, audio ${audio ? "on" : "off"}).\n  Add it to fal priceOverrides.`
  );
}

/**
 * Whether a request input is a resolved file rather than a `$ref` / `$file`.
 *
 * @param value - A request image or ref.
 * @returns True for a resolved `VideoFile`.
 * @example
 * ```ts
 * isResolvedFile({ path: "a.png", mimeType: "image/png", hash: "h" }); // => true
 * ```
 */
function isResolvedFile(value: EstimateInput): value is VideoFile {
  return "path" in value && "mimeType" in value && "hash" in value;
}

/**
 * Reference tokens of one image, from the aspect ratio in its header.
 *
 * @param file - The image, resolved or not.
 * @returns Tokens; the worst case when the file is unresolved or unreadable.
 * @example
 * ```ts
 * imageTokens({ path: "missing.png", mimeType: "image/png", hash: "h" }); // => 2560
 * ```
 */
function imageTokens(file: EstimateInput): number {
  // A `$ref` / `$file` not resolved yet is priced at the worst case.
  if (!isResolvedFile(file)) return WORST_CASE_IMAGE_TOKENS;

  // Read the header; an unreadable file or unknown format also takes the worst case.
  let size: ReturnType<typeof imageSize>;
  try {
    size = imageSize(new Uint8Array(readFileSync(file.path)));
  } catch {
    return WORST_CASE_IMAGE_TOKENS;
  }
  if (size === undefined) return WORST_CASE_IMAGE_TOKENS;

  // Match the aspect ratio to the fal token table.
  const ratio = Math.max(size.width, size.height) / Math.min(size.width, size.height);
  const row = IMAGE_TOKENS_BY_RATIO.find(([rowRatio]) => ratio <= rowRatio + RATIO_TOLERANCE);
  return row === undefined ? WORST_CASE_IMAGE_TOKENS : row[1];
}

/**
 * Whether a ref is a resolved audio ref.
 *
 * @param file - A request ref.
 * @returns True for a resolved file with an `audio/*` MIME type.
 * @example
 * ```ts
 * isAudioFile({ path: "v.mp3", mimeType: "audio/mpeg", hash: "h" }); // => true
 * ```
 */
function isAudioFile(file: EstimateInput): boolean {
  return isResolvedFile(file) && file.mimeType.startsWith("audio/");
}

/**
 * Whether a ref is a resolved video ref.
 *
 * @param file - A request ref.
 * @returns True for a resolved file with a `video/*` MIME type.
 * @example
 * ```ts
 * isVideoFile({ path: "tail.mp4", mimeType: "video/mp4", hash: "h" }); // => true
 * ```
 */
function isVideoFile(file: EstimateInput): boolean {
  return isResolvedFile(file) && file.mimeType.startsWith("video/");
}

/**
 * Whether a ref counts as a reference image: neither a resolved audio nor a
 * resolved video file.
 *
 * @param file - A request ref.
 * @returns True for an image ref, or a ref not resolved yet.
 * @example
 * ```ts
 * isReferenceImage({ $ref: "face" }); // => true
 * ```
 */
function isReferenceImage(file: EstimateInput): boolean {
  return !isAudioFile(file) && !isVideoFile(file);
}

/**
 * Reference images of a request: the first frame plus each ref that is
 * neither a resolved audio nor a resolved video file (unresolved refs count
 * as images, so the estimate is never low).
 *
 * @param request - The video request.
 * @returns Number of reference images.
 * @example
 * ```ts
 * referenceImageCount({ model: "minimax-h3-ref", prompt: "p", image: { $ref: "face" }, refs: [{ path: "v.mp3", mimeType: "audio/mpeg", hash: "h" }] }); // => 1
 * ```
 */
function referenceImageCount(request: EstimateRequest): number {
  const references: readonly EstimateInput[] = request.refs ?? [];
  const refImages = references.filter(file => isReferenceImage(file)).length;
  return refImages + (request.image === undefined ? 0 : 1);
}

/**
 * USD for reference images above the included count, for a model with a
 * `<alias>#refImageUsd` price; 0 for every other model.
 *
 * @param prices - The effective price table.
 * @param alias - The model alias.
 * @param request - The video request.
 * @returns Surcharge in USD (unrounded).
 * @example
 * ```ts
 * refImageCostUsd(videoPrices, "minimax-h3-ref", { model: "minimax-h3-ref", prompt: "p", refs: Array.from({ length: 6 }, () => ({ $ref: "face" })) }); // => 0.08
 * ```
 */
function refImageCostUsd(
  prices: Readonly<Record<string, number>>,
  alias: string,
  request: EstimateRequest
): number {
  const usdPerImage = prices[`${alias}#refImageUsd`];
  if (usdPerImage === undefined) return 0;

  const included = prices[`${alias}#refImagesIncluded`] ?? 0;
  return Math.max(0, referenceImageCount(request) - included) * usdPerImage;
}

/**
 * Reference tokens of a request: every image (the first frame and each
 * non-audio ref, unresolved refs counted as images) plus a flat audio amount
 * when any audio ref is present.
 *
 * @param request - The video request.
 * @returns Total reference tokens.
 * @example
 * ```ts
 * referenceTokens({ model: "minimax-h3-max-ref", prompt: "p", image: { $ref: "face" } }); // => 2560
 * ```
 */
function referenceTokens(request: EstimateRequest): number {
  const references: readonly EstimateInput[] = request.refs ?? [];
  const images: EstimateInput[] = references.filter(file => !isAudioFile(file));
  if (request.image !== undefined) images.unshift(request.image);

  const imageTotal = images.reduce<number>((total, file) => total + imageTokens(file), 0);
  const audioTotal = references.some(file => isAudioFile(file)) ? AUDIO_REF_TOKENS : 0;
  return imageTotal + audioTotal;
}

/**
 * USD for reference tokens above the included allowance, for a model with a
 * `<alias>#refTokenUsdPer1k` price; 0 for every other model.
 *
 * @param prices - The effective price table.
 * @param alias - The model alias.
 * @param request - The video request.
 * @returns Surcharge in USD (unrounded).
 * @example
 * ```ts
 * refTokenCostUsd(videoPrices, "minimax-h3-max-ref", { model: "minimax-h3-max-ref", prompt: "p", image: { $ref: "a" }, refs: [{ $ref: "b" }] }); // => 0.02048
 * ```
 */
function refTokenCostUsd(
  prices: Readonly<Record<string, number>>,
  alias: string,
  request: EstimateRequest
): number {
  const usdPer1k = prices[`${alias}#refTokenUsdPer1k`];
  if (usdPer1k === undefined) return 0;

  const included = prices[`${alias}#refTokensIncluded`] ?? 0;
  const billable = Math.max(0, referenceTokens(request) - included);
  return (billable * usdPer1k) / 1000;
}

/**
 * Billed seconds of one input video.
 *
 * @param file - A request ref or source clip, resolved or not.
 * @returns Seconds, 0 for a file that is no video, undefined when the length is not known.
 * @example
 * ```ts
 * inputVideoSeconds({ $file: "cast/anna.png" }); // => 0
 * inputVideoSeconds({ $ref: "s01.pencil" }); // => undefined
 * ```
 */
function inputVideoSeconds(file: EstimateInput): number | undefined {
  if (isResolvedFile(file)) return isVideoFile(file) ? videoFileSeconds(file.path) : 0;

  // A `$file` shows its kind by extension; a `$ref` can be a video.
  return "$file" in file && NOT_VIDEO_FILE.test(file.$file) ? 0 : undefined;
}

/**
 * Billed seconds of a request's input videos. One unknown length makes the
 * total at least the longest the model takes, so an estimate is never low.
 * A source clip counts at most that much: the model reads only its end.
 *
 * @param model - The resolved catalog row.
 * @param request - The video request.
 * @returns Seconds.
 * @example
 * ```ts
 * billedVideoSeconds(resolveFalModel("muse-video-2"), { model: "muse-video-2", prompt: "p", refs: [{ $ref: "pencil" }] }); // => 30
 * ```
 */
function billedVideoSeconds(model: ResolvedFalModel, request: EstimateRequest): number {
  const longest = model.limits?.maxVideoSec ?? model.maxVideoRefSec;
  if (model.sourceVideo === true) {
    const seconds = request.image === undefined ? undefined : inputVideoSeconds(request.image);
    return Math.min(seconds ?? longest, longest);
  }

  const references: readonly EstimateInput[] = request.refs ?? [];
  const lengths = references.map(file => inputVideoSeconds(file));
  const known = lengths.reduce<number>((total, seconds) => total + (seconds ?? 0), 0);
  return lengths.includes(undefined) ? Math.max(known, longest) : known;
}

/**
 * USD for the seconds of the input videos, for a model with a
 * `<alias>#videoRefUsdPerSec` price; 0 for every other model.
 *
 * @param prices - The effective price table.
 * @param model - The resolved catalog row.
 * @param alias - The alias its price rows are under.
 * @param request - The video request.
 * @returns Surcharge in USD (unrounded).
 */
function inputVideoCostUsd(
  prices: Readonly<Record<string, number>>,
  model: ResolvedFalModel,
  alias: string,
  request: EstimateRequest
): number {
  const usdPerSec = currentPrice(prices, `${alias}${VIDEO_REF_SUFFIX}`, `${alias}#promoEndsMs`);
  return usdPerSec === undefined ? 0 : billedVideoSeconds(model, request) * usdPerSec;
}

/**
 * Cost of a video request: seconds x USD per second of its model variant,
 * plus the input-video, reference-token or reference-image surcharge for
 * models billed that way. Estimate and actual cost both come from here; reference images
 * are sized from their file headers once resolved, and priced at the worst
 * case before.
 *
 * @param ctx - Plugin context (effective price table).
 * @param request - The video request.
 * @returns Cost in USD, rounded to micro-dollars.
 * @throws {Error} For an unknown alias or a variant without a price.
 */
export function videoCostUsd(ctx: FalContext, request: EstimateRequest): number {
  const model = resolveFalModel(request.model);
  const alias = model.priceAlias ?? model.alias;
  const prices = resolvePrices(ctx);
  const perSecond = lookupPrice(
    prices,
    alias,
    modelResolution(model, request),
    modelAudio(model, request)
  );

  // Reference surcharges: tokens (H3 Max), images beyond the free count (H3), input video seconds (Muse).
  const surcharge =
    refTokenCostUsd(prices, alias, request) +
    refImageCostUsd(prices, alias, request) +
    inputVideoCostUsd(prices, model, alias, request);

  const usd = requestSeconds(request) * perSecond + surcharge;
  return Math.round(usd * MICRO_DOLLARS) / MICRO_DOLLARS;
}
