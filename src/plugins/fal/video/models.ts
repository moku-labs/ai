/**
 * @file fal model catalog — data module. Maps each accepted model alias to
 * its fal endpoint, default resolution, audio and end-frame capability,
 * reference limits (images, audio, videos) and request-body builder.
 * `request.params` is merged last, so a build file can pass any extra fal
 * field through.
 */
import type { EstimateRequest, VideoFile, VideoRequest } from "../../video/contract";
import type { MuseBody } from "./muse";
import { museContinueBody, museEndpoint, museLimits, museReferenceBody } from "./muse";

/**
 * A model alias this plugin accepts in `request.model`.
 *
 * @example
 * ```ts
 * const alias: FalAlias = "minimax-h3";
 * ```
 */
export type FalAlias =
  | "seedance-2.5"
  | "seedance-2.5-ref"
  | "minimax-h3"
  | "minimax-h3-max-ref"
  | "minimax-h3-max-i2v"
  | "minimax-h3-ref"
  | "minimax-h3-max-extend"
  | "kling-3-pro"
  | "kling-o3-ref"
  | "kling-o3-v2v-ref"
  | "seedance-2.0-mini"
  | "seedance-2.0-mini-ref"
  | "seedance-2.0-ref"
  | "wan-3.0-ref"
  | "veo-3.1-fast"
  | "vidu-q3"
  | "vidu-q3-ref"
  | "gemini-omni-1.1-flash"
  | "gemini-omni-1.1-flash-ref"
  | "gemini-omni-1.2-flash-ref"
  | "muse-video-2"
  | "muse-video-2-continue";

/**
 * Everything a body builder needs, already resolved: uploaded URLs,
 * defaulted seconds/aspect, the effective resolution and audio flag.
 *
 * @example
 * ```ts
 * const input: BodyInput = {
 *   prompt: "push-in", imageUrl: "https://cdn/a.png", endImageUrl: undefined, refUrls: [], audioRefUrls: [],
 *   videoRefUrls: [], seconds: 5, resolution: "768P", aspect: "9:16", audio: false, negative: undefined
 * };
 * ```
 */
export type BodyInput = {
  /** Motion and scene prompt. */
  prompt: string;
  /** URL (or data URI) of the first frame. */
  imageUrl: string;
  /** URL (or data URI) of the end frame, undefined when the request has none. */
  endImageUrl: string | undefined;
  /** URLs (or data URIs) of the reference images, already checked against the model's limit. */
  refUrls: string[];
  /** URLs (or data URIs) of the reference audio files, already checked against the model's limit. */
  audioRefUrls: string[];
  /** URLs (or data URIs) of the reference videos, already checked against the model's limit. */
  videoRefUrls: string[];
  /** Clip length in seconds. */
  seconds: number;
  /** Effective resolution, or undefined when the model takes none. */
  resolution: string | undefined;
  /** Aspect ratio. */
  aspect: string;
  /** Whether to generate native audio. */
  audio: boolean;
  /** Negative prompt, when given. */
  negative: string | undefined;
};

/**
 * The body input of a model whose first frame is optional.
 *
 * @example
 * ```ts
 * const input: OptionalImageBodyInput = {
 *   prompt: "push-in", imageUrl: undefined, endImageUrl: undefined, refUrls: [], audioRefUrls: [],
 *   videoRefUrls: [], seconds: 5, resolution: "720p", aspect: "9:16", audio: false, negative: undefined
 * };
 * ```
 */
export type OptionalImageBodyInput = Omit<BodyInput, "imageUrl"> & {
  /** URL (or data URI) of the first frame, undefined when the request has none. */
  imageUrl: string | undefined;
};

/**
 * Request body of `bytedance/seedance-2.5/image-to-video`.
 *
 * @example
 * ```ts
 * const body: SeedanceImageBody = { prompt: "p", image_url: "u", duration: "5", resolution: "720p", generate_audio: false };
 * ```
 */
export type SeedanceImageBody = {
  prompt: string;
  image_url: string;
  end_image_url?: string;
  duration: string;
  resolution: string;
  generate_audio: boolean;
};

/**
 * Request body of `bytedance/seedance-2.5/reference-to-video`, also sent to
 * the Seedance 2.0 and 2.0 Mini reference-to-video endpoints.
 *
 * @example
 * ```ts
 * const body: SeedanceReferenceBody = {
 *   prompt: "p", image_urls: ["u"], duration: "5", resolution: "720p", aspect_ratio: "9:16", generate_audio: false
 * };
 * ```
 */
export type SeedanceReferenceBody = {
  prompt: string;
  image_urls: string[];
  audio_urls?: string[];
  video_urls?: string[];
  duration: string;
  resolution: string;
  aspect_ratio: string;
  generate_audio: boolean;
};

/**
 * Request body of `minimax/h3/image-to-video` (native audio is always on: no audio flag).
 *
 * @example
 * ```ts
 * const body: MinimaxImageBody = { prompt: "p", image_url: "u", duration: 5, resolution: "768P" };
 * ```
 */
export type MinimaxImageBody = {
  prompt: string;
  image_url: string;
  end_image_url?: string;
  duration: number;
  resolution: string;
};

/**
 * Request body of `minimax/h3-max/image-to-video`: `prompt_expansion_mode` is
 * required by fal; native audio is always on, so there is no audio flag.
 *
 * @example
 * ```ts
 * const body: MinimaxMaxImageBody = {
 *   prompt: "p", prompt_expansion_mode: "disabled", image_url: "u", end_image_url: "e", duration: 5, resolution: "768P"
 * };
 * ```
 */
export type MinimaxMaxImageBody = {
  prompt: string;
  prompt_expansion_mode: string;
  image_url: string;
  end_image_url?: string;
  duration: number;
  resolution: string;
};

/**
 * Request body of `minimax/h3-max/reference-to-video` and `minimax/h3/reference-to-video`:
 * no first-frame field, so the first frame leads `reference_image_urls`; native audio is always on.
 *
 * @example
 * ```ts
 * const body: MinimaxMaxReferenceBody = {
 *   prompt: "p", prompt_expansion_mode: "balanced", reference_image_urls: ["u"], duration: 5, resolution: "768P", aspect_ratio: "9:16"
 * };
 * ```
 */
export type MinimaxMaxReferenceBody = {
  prompt: string;
  prompt_expansion_mode: string;
  reference_image_urls: string[];
  reference_audio_urls?: string[];
  reference_video_urls?: string[];
  duration: number;
  resolution: string;
  aspect_ratio: string;
};

/**
 * Request body of `minimax/h3-max/extend-video`: the source clip is
 * `video_url`; only the new footage comes back (`output: "continuation"`).
 *
 * @example
 * ```ts
 * const body: MinimaxMaxExtendBody = {
 *   prompt: "p", video_url: "u", output: "continuation", enable_prompt_expansion: false, duration: 5, resolution: "768P"
 * };
 * ```
 */
export type MinimaxMaxExtendBody = {
  prompt: string;
  video_url: string;
  output: "extended" | "continuation";
  enable_prompt_expansion: boolean;
  duration: number;
  resolution: string;
};

/**
 * Request body of `fal-ai/kling-video/v3/pro/image-to-video`.
 *
 * @example
 * ```ts
 * const body: KlingImageBody = { prompt: "p", start_image_url: "u", duration: "5", generate_audio: false };
 * ```
 */
export type KlingImageBody = {
  prompt: string;
  start_image_url: string;
  end_image_url?: string;
  duration: string;
  generate_audio: boolean;
  negative_prompt?: string;
};

/**
 * Request body of `fal-ai/kling-video/o3/pro/reference-to-video`.
 *
 * @example
 * ```ts
 * const body: KlingReferenceBody = {
 *   prompt: "p", start_image_url: "u", image_urls: [], duration: "5", aspect_ratio: "9:16", generate_audio: false
 * };
 * ```
 */
export type KlingReferenceBody = {
  prompt: string;
  start_image_url: string;
  image_urls: string[];
  duration: string;
  aspect_ratio: string;
  generate_audio: boolean;
};

/**
 * Request body of `fal-ai/kling-video/o3/pro/video-to-video/reference`: the
 * motion reference video as `video_url` (`@Video1` in the prompt), the first
 * frame leading `image_urls` (`@Image1`). No `video_url` without a video ref
 * (fal then answers 422: the field is required).
 *
 * @example
 * ```ts
 * const body: KlingVideoReferenceBody = {
 *   prompt: "@Image1 moves like @Video1", video_url: "v", image_urls: ["u"], duration: "5", aspect_ratio: "9:16", keep_audio: false
 * };
 * ```
 */
export type KlingVideoReferenceBody = {
  prompt: string;
  video_url?: string;
  image_urls: string[];
  duration: string;
  aspect_ratio: string;
  keep_audio: boolean;
};

/**
 * Request body of `bytedance/seedance-2.0/image-to-video` and its Mini variant:
 * like Seedance 2.5 plus `aspect_ratio`.
 *
 * @example
 * ```ts
 * const body: Seedance20ImageBody = {
 *   prompt: "p", image_url: "u", duration: "5", resolution: "720p", aspect_ratio: "9:16", generate_audio: false
 * };
 * ```
 */
export type Seedance20ImageBody = {
  prompt: string;
  image_url: string;
  end_image_url?: string;
  duration: string;
  resolution: string;
  aspect_ratio: string;
  generate_audio: boolean;
};

/**
 * Request body of `alibaba/wan-3.0/reference-to-video`: no first-frame field,
 * so the first frame leads `reference_image_urls` (`Image 1` in the prompt);
 * video refs are `Video 1`, `Video 2`… in `reference_video_urls`.
 *
 * @example
 * ```ts
 * const body: WanReferenceBody = {
 *   prompt: "p", reference_image_urls: ["u"], duration: 5, resolution: "720p", aspect_ratio: "9:16", audio: false
 * };
 * ```
 */
export type WanReferenceBody = {
  prompt: string;
  reference_image_urls: string[];
  reference_audio_urls?: string[];
  reference_video_urls?: string[];
  duration: number;
  resolution: string;
  aspect_ratio: string;
  audio: boolean;
};

/**
 * Request body of `fal-ai/veo3.1/fast/image-to-video`: duration in the form "8s".
 *
 * @example
 * ```ts
 * const body: VeoImageBody = {
 *   prompt: "p", image_url: "u", duration: "8s", resolution: "720p", aspect_ratio: "9:16", generate_audio: false
 * };
 * ```
 */
export type VeoImageBody = {
  prompt: string;
  image_url: string;
  duration: `${number}s`;
  resolution: string;
  aspect_ratio: string;
  generate_audio: boolean;
  negative_prompt?: string;
};

/**
 * Request body of `fal-ai/vidu/q3/image-to-video`: no aspect field, the clip
 * takes the first frame's aspect.
 *
 * @example
 * ```ts
 * const body: ViduImageBody = { prompt: "p", image_url: "u", duration: 5, resolution: "720p", audio: false };
 * ```
 */
export type ViduImageBody = {
  prompt: string;
  image_url: string;
  end_image_url?: string;
  duration: number;
  resolution: string;
  audio: boolean;
};

/**
 * Request body of `fal-ai/vidu/q3/reference-to-video/mix`: the first frame
 * leads `reference_image_urls`.
 *
 * @example
 * ```ts
 * const body: ViduReferenceBody = {
 *   prompt: "p", reference_image_urls: ["u"], duration: 5, resolution: "720p", aspect_ratio: "9:16", audio: false
 * };
 * ```
 */
export type ViduReferenceBody = {
  prompt: string;
  reference_image_urls: string[];
  duration: number;
  resolution: string;
  aspect_ratio: string;
  audio: boolean;
};

/**
 * Request body of `google/gemini-omni-flash/v1.1/image-to-video`: integer
 * duration, no audio flag; `end_image_url` when the request has an end frame.
 *
 * @example
 * ```ts
 * const body: GeminiOmniImageBody = { prompt: "p", image_url: "u", duration: 5, resolution: "720p", aspect_ratio: "9:16" };
 * ```
 */
export type GeminiOmniImageBody = {
  prompt: string;
  image_url: string;
  end_image_url?: string;
  duration: number;
  resolution: string;
  aspect_ratio: string;
};

/**
 * Request body of `google/gemini-omni-flash/v1.1/reference-to-video` and
 * `…/v1.2/reference-to-video`: no
 * first-frame field, so the first frame leads `image_urls` (`<IMAGE_REF_0>`
 * in the prompt); no audio refs.
 *
 * @example
 * ```ts
 * const body: GeminiOmniReferenceBody = {
 *   prompt: "p", image_urls: ["u"], duration: 5, resolution: "720p", aspect_ratio: "9:16"
 * };
 * ```
 */
export type GeminiOmniReferenceBody = {
  prompt: string;
  image_urls: string[];
  reference_video_urls?: string[];
  duration: number;
  resolution: string;
  aspect_ratio: string;
};

/**
 * Any model's typed request body, before `request.params` is merged in.
 *
 * @example
 * ```ts
 * const body: FalBody = { prompt: "push-in", image_url: "https://fal.media/files/a.png", duration: 5, resolution: "768P" };
 * ```
 */
export type FalBody =
  | SeedanceImageBody
  | SeedanceReferenceBody
  | MinimaxImageBody
  | MinimaxMaxImageBody
  | MinimaxMaxReferenceBody
  | MinimaxMaxExtendBody
  | KlingImageBody
  | KlingReferenceBody
  | KlingVideoReferenceBody
  | Seedance20ImageBody
  | WanReferenceBody
  | VeoImageBody
  | ViduImageBody
  | ViduReferenceBody
  | GeminiOmniImageBody
  | GeminiOmniReferenceBody
  | MuseBody;

/**
 * Limits the plugin checks before any upload, for a row that states them.
 *
 * @example
 * ```ts
 * const limits: ClipLimits = {
 *   minSeconds: 4, maxSeconds: 30, resolutions: ["720p"], maxPromptChars: 10_000, minVideoSec: 4, maxVideoSec: 30
 * };
 * ```
 */
export type ClipLimits = {
  /** Shortest clip, whole seconds. */
  minSeconds: number;
  /** Longest clip, whole seconds. */
  maxSeconds: number;
  /** The resolutions the model renders. */
  resolutions: readonly string[];
  /** Longest prompt, characters. */
  maxPromptChars: number;
  /** Shortest input video, seconds. */
  minVideoSec: number;
  /** Longest input video the model reads, all guide videos together, seconds. */
  maxVideoSec: number;
};

/**
 * One catalog row: fal endpoint, default resolution, audio and end-frame
 * capability, reference-image, reference-audio and reference-video limits
 * (0 = none taken) and body builder.
 *
 * @example
 * ```ts
 * const row: FalModel = {
 *   endpoint: "minimax/h3/image-to-video", resolution: "768P", audio: true, endFrame: false,
 *   maxRefs: 0, maxAudioRefs: 0, maxVideoRefs: 0, maxVideoRefSec: 0,
 *   body: input => ({ prompt: input.prompt, image_url: input.imageUrl, duration: input.seconds, resolution: "768P" })
 * };
 * ```
 */
export type FalModel = {
  /** fal endpoint id, appended to `config.queueUrl`, or a function that picks it from the uploaded inputs. */
  endpoint: string | ((urls: UploadedUrls) => string);
  /** Default resolution; absent when the model takes none. */
  resolution?: string;
  /** Whether the model can generate native audio. */
  audio: boolean;
  /** Whether the model takes an end frame (`request.endImage`). */
  endFrame: boolean;
  /** How many reference images the model accepts besides the first frame. */
  maxRefs: number;
  /** How many reference audio files (refs with an `audio/*` MIME type) the model accepts. */
  maxAudioRefs: number;
  /** How many reference videos (refs with a `video/*` MIME type) the model accepts. */
  maxVideoRefs: number;
  /**
   * Longest combined length of the reference videos fal accepts, seconds (0 = none taken).
   * Data for the caller: the plugin reads video lengths only for a row with `limits`.
   */
  maxVideoRefSec: number;
  /** Limits checked before any upload; absent when only fal checks them. */
  limits?: ClipLimits;
  /** True when `request.image` holds the video to continue, not a first frame. */
  sourceVideo?: boolean;
  /** The alias whose price rows this row uses; absent means its own. */
  priceAlias?: FalAlias;
} & (
  | {
      /** The first frame is required. */
      imageOptional?: false;
      /** Builds the typed request body. */
      body: (input: BodyInput) => FalBody;
    }
  | {
      /** The request may have no first frame; its slot then goes to one more reference image. */
      imageOptional: true;
      /** Builds the typed request body. */
      body: (input: OptionalImageBodyInput) => FalBody;
    }
);

/**
 * A catalog row together with the alias it was found under.
 *
 * @example
 * ```ts
 * const model: ResolvedFalModel = resolveFalModel("minimax-h3");
 * ```
 */
export type ResolvedFalModel = FalModel & { alias: FalAlias };

/**
 * A request's refs, split by MIME type: `audio/*` refs are audio refs,
 * `video/*` refs are video refs, every other ref is an image ref.
 *
 * @example
 * ```ts
 * const split: SplitReferences = { images: [{ path: "face.png", mimeType: "image/png", hash: "h" }], audio: [], videos: [] };
 * ```
 */
export type SplitReferences = {
  /** Reference images (every ref that is neither audio nor video). */
  images: readonly VideoFile[];
  /** Reference audio files. */
  audio: readonly VideoFile[];
  /** Reference videos. */
  videos: readonly VideoFile[];
};

/**
 * URLs (or data URIs) of the uploaded input files.
 *
 * @example
 * ```ts
 * const urls: UploadedUrls = { image: "https://cdn/a.png", refs: [], audioRefs: [], videoRefs: [] };
 * ```
 */
export type UploadedUrls = {
  /** First frame; undefined when the request has none. */
  image?: string | undefined;
  /** End frame; present only when the request has one. */
  endImage?: string;
  /** Reference images, already checked against the model's limit. */
  refs: string[];
  /** Reference audio files, already checked against the model's limit. */
  audioRefs: string[];
  /** Reference videos, already checked against the model's limit. */
  videoRefs: string[];
};

/** Seedance default resolution. */
const SEEDANCE_RESOLUTION = "720p";

/** MiniMax H3 default resolution (fal's own default is the pricier 2K). */
const MINIMAX_RESOLUTION = "768P";

/** MiniMax H3 Max prompt rewriting mode: required by the schema; fal's documented default. */
const MINIMAX_PROMPT_EXPANSION = "balanced";

/**
 * H3 Max image-to-video prompt rewriting: required by the schema (a free
 * string, fal's default "balanced"); off, so a start + end frame clip follows
 * the prompt as written.
 */
const MINIMAX_I2V_PROMPT_EXPANSION = "disabled";

/** H3 Max extend-video output mode: only the new footage, not the source followed by it. */
const MINIMAX_EXTEND_OUTPUT = "continuation";

/** H3 Max extend-video prompt rewriting: off, so the continuation follows the prompt as written. */
const MINIMAX_EXTEND_PROMPT_EXPANSION = false;

/** Wan 3.0 default resolution (fal's own default is the pricier 1080p). */
const WAN_RESOLUTION = "720p";

/** Veo 3.1 Fast default resolution. */
const VEO_RESOLUTION = "720p";

/** Vidu Q3 default resolution. */
const VIDU_RESOLUTION = "720p";

/** Gemini Omni Flash default resolution (fal's own default). */
const GEMINI_OMNI_RESOLUTION = "720p";

/**
 * Kling O3 video-to-video reference: the reference video's own sound stays
 * out of the clip (fal's default `true` would keep it). Kling's API docs say a
 * feature reference video gives no native audio. `params.keep_audio` overrides.
 */
const KLING_V2V_KEEP_AUDIO = false;

/** Aspect ratio used when the request names none. */
const DEFAULT_ASPECT = "9:16";

/** Clip length used when the request names none, seconds. */
const DEFAULT_SECONDS = 5;

/**
 * Seedance 2.5 image-to-video body: `end_image_url` only when there is an end frame.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function seedanceImageBody(input: BodyInput): SeedanceImageBody {
  const body: SeedanceImageBody = {
    prompt: input.prompt,
    image_url: input.imageUrl,
    duration: String(input.seconds),
    resolution: input.resolution ?? SEEDANCE_RESOLUTION,
    generate_audio: input.audio
  };
  if (input.endImageUrl !== undefined) body.end_image_url = input.endImageUrl;
  return body;
}

/**
 * Seedance reference-to-video body (2.5, 2.0 and 2.0 Mini): the first frame
 * leads `image_urls`; `audio_urls` and `video_urls` only when there are
 * audio refs and video refs.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function seedanceReferenceBody(input: BodyInput): SeedanceReferenceBody {
  const body: SeedanceReferenceBody = {
    prompt: input.prompt,
    image_urls: [input.imageUrl, ...input.refUrls],
    duration: String(input.seconds),
    resolution: input.resolution ?? SEEDANCE_RESOLUTION,
    aspect_ratio: input.aspect,
    generate_audio: input.audio
  };
  if (input.audioRefUrls.length > 0) body.audio_urls = input.audioRefUrls;
  if (input.videoRefUrls.length > 0) body.video_urls = input.videoRefUrls;
  return body;
}

/**
 * MiniMax H3 image-to-video body: integer duration, no audio flag,
 * `end_image_url` only when there is an end frame.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function minimaxImageBody(input: BodyInput): MinimaxImageBody {
  const body: MinimaxImageBody = {
    prompt: input.prompt,
    image_url: input.imageUrl,
    duration: input.seconds,
    resolution: input.resolution ?? MINIMAX_RESOLUTION
  };
  if (input.endImageUrl !== undefined) body.end_image_url = input.endImageUrl;
  return body;
}

/**
 * MiniMax H3 Max image-to-video body: prompt expansion off, integer duration,
 * no audio flag, `end_image_url` only when there is an end frame.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function minimaxMaxImageBody(input: BodyInput): MinimaxMaxImageBody {
  const body: MinimaxMaxImageBody = {
    prompt: input.prompt,
    prompt_expansion_mode: MINIMAX_I2V_PROMPT_EXPANSION,
    image_url: input.imageUrl,
    duration: input.seconds,
    resolution: input.resolution ?? MINIMAX_RESOLUTION
  };
  if (input.endImageUrl !== undefined) body.end_image_url = input.endImageUrl;
  return body;
}

/**
 * MiniMax H3 and H3 Max reference-to-video body: the first frame is Image 1 of
 * `reference_image_urls`; `reference_audio_urls` and `reference_video_urls`
 * only when there are audio refs and video refs.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function minimaxMaxReferenceBody(input: BodyInput): MinimaxMaxReferenceBody {
  const body: MinimaxMaxReferenceBody = {
    prompt: input.prompt,
    prompt_expansion_mode: MINIMAX_PROMPT_EXPANSION,
    reference_image_urls: [input.imageUrl, ...input.refUrls],
    duration: input.seconds,
    resolution: input.resolution ?? MINIMAX_RESOLUTION,
    aspect_ratio: input.aspect
  };
  if (input.audioRefUrls.length > 0) body.reference_audio_urls = input.audioRefUrls;
  if (input.videoRefUrls.length > 0) body.reference_video_urls = input.videoRefUrls;
  return body;
}

/**
 * MiniMax H3 Max extend-video body: the request's `image` holds the source
 * clip and goes out as `video_url`; no `aspect_ratio`, so the clip keeps the
 * source's aspect (fal's `auto`).
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function minimaxMaxExtendBody(input: BodyInput): MinimaxMaxExtendBody {
  return {
    prompt: input.prompt,
    video_url: input.imageUrl,
    output: MINIMAX_EXTEND_OUTPUT,
    enable_prompt_expansion: MINIMAX_EXTEND_PROMPT_EXPANSION,
    duration: input.seconds,
    resolution: input.resolution ?? MINIMAX_RESOLUTION
  };
}

/**
 * Kling v3 pro image-to-video body: `negative_prompt` only when given,
 * `end_image_url` only when there is an end frame.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function klingImageBody(input: BodyInput): KlingImageBody {
  const body: KlingImageBody = {
    prompt: input.prompt,
    start_image_url: input.imageUrl,
    duration: String(input.seconds),
    generate_audio: input.audio
  };
  if (input.negative !== undefined) body.negative_prompt = input.negative;
  if (input.endImageUrl !== undefined) body.end_image_url = input.endImageUrl;
  return body;
}

/**
 * Kling O3 pro reference-to-video body: refs go to `image_urls`. `elements`
 * (one may carry a `video_url`), `end_image_url`, `multi_prompt` and
 * `shot_type` are not built here: set them with `request.params`.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function klingReferenceBody(input: BodyInput): KlingReferenceBody {
  return {
    prompt: input.prompt,
    start_image_url: input.imageUrl,
    image_urls: input.refUrls,
    duration: String(input.seconds),
    aspect_ratio: input.aspect,
    generate_audio: input.audio
  };
}

/**
 * Kling O3 pro video-to-video reference body: the one video ref goes out as
 * `video_url`, the first frame leads `image_urls`, string duration,
 * `keep_audio` off.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function klingVideoReferenceBody(input: BodyInput): KlingVideoReferenceBody {
  const body: KlingVideoReferenceBody = {
    prompt: input.prompt,
    image_urls: [input.imageUrl, ...input.refUrls],
    duration: String(input.seconds),
    aspect_ratio: input.aspect,
    keep_audio: KLING_V2V_KEEP_AUDIO
  };
  const [videoUrl] = input.videoRefUrls;
  if (videoUrl !== undefined) body.video_url = videoUrl;
  return body;
}

/**
 * Seedance 2.0 (and 2.0 Mini) image-to-video body: string duration,
 * `aspect_ratio` sent, `end_image_url` only when there is an end frame.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function seedance20ImageBody(input: BodyInput): Seedance20ImageBody {
  const body: Seedance20ImageBody = {
    prompt: input.prompt,
    image_url: input.imageUrl,
    duration: String(input.seconds),
    resolution: input.resolution ?? SEEDANCE_RESOLUTION,
    aspect_ratio: input.aspect,
    generate_audio: input.audio
  };
  if (input.endImageUrl !== undefined) body.end_image_url = input.endImageUrl;
  return body;
}

/**
 * Wan 3.0 reference-to-video body: the first frame leads `reference_image_urls`,
 * integer duration, `reference_audio_urls` and `reference_video_urls` only
 * when there are audio refs and video refs.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function wanReferenceBody(input: BodyInput): WanReferenceBody {
  const body: WanReferenceBody = {
    prompt: input.prompt,
    reference_image_urls: [input.imageUrl, ...input.refUrls],
    duration: input.seconds,
    resolution: input.resolution ?? WAN_RESOLUTION,
    aspect_ratio: input.aspect,
    audio: input.audio
  };
  if (input.audioRefUrls.length > 0) body.reference_audio_urls = input.audioRefUrls;
  if (input.videoRefUrls.length > 0) body.reference_video_urls = input.videoRefUrls;
  return body;
}

/**
 * Veo 3.1 Fast image-to-video body: duration as "4s" | "6s" | "8s",
 * `negative_prompt` only when given.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function veoImageBody(input: BodyInput): VeoImageBody {
  const body: VeoImageBody = {
    prompt: input.prompt,
    image_url: input.imageUrl,
    duration: `${input.seconds}s`,
    resolution: input.resolution ?? VEO_RESOLUTION,
    aspect_ratio: input.aspect,
    generate_audio: input.audio
  };
  if (input.negative !== undefined) body.negative_prompt = input.negative;
  return body;
}

/**
 * Vidu Q3 image-to-video body: integer duration, the aspect follows the
 * image, `end_image_url` only when there is an end frame.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function viduImageBody(input: BodyInput): ViduImageBody {
  const body: ViduImageBody = {
    prompt: input.prompt,
    image_url: input.imageUrl,
    duration: input.seconds,
    resolution: input.resolution ?? VIDU_RESOLUTION,
    audio: input.audio
  };
  if (input.endImageUrl !== undefined) body.end_image_url = input.endImageUrl;
  return body;
}

/**
 * Vidu Q3 mix reference-to-video body: the first frame leads `reference_image_urls`.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function viduReferenceBody(input: BodyInput): ViduReferenceBody {
  return {
    prompt: input.prompt,
    reference_image_urls: [input.imageUrl, ...input.refUrls],
    duration: input.seconds,
    resolution: input.resolution ?? VIDU_RESOLUTION,
    aspect_ratio: input.aspect,
    audio: input.audio
  };
}

/**
 * Gemini Omni Flash 1.1 image-to-video body: integer duration,
 * `aspect_ratio` sent, `end_image_url` only when there is an end frame.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function geminiOmniImageBody(input: BodyInput): GeminiOmniImageBody {
  const body: GeminiOmniImageBody = {
    prompt: input.prompt,
    image_url: input.imageUrl,
    duration: input.seconds,
    resolution: input.resolution ?? GEMINI_OMNI_RESOLUTION,
    aspect_ratio: input.aspect
  };
  if (input.endImageUrl !== undefined) body.end_image_url = input.endImageUrl;
  return body;
}

/**
 * Gemini Omni Flash 1.1 reference-to-video body: the first frame leads
 * `image_urls`; `reference_video_urls` only when there are video refs.
 *
 * @param input - Resolved body input.
 * @returns The request body.
 */
function geminiOmniReferenceBody(input: BodyInput): GeminiOmniReferenceBody {
  const body: GeminiOmniReferenceBody = {
    prompt: input.prompt,
    image_urls: [input.imageUrl, ...input.refUrls],
    duration: input.seconds,
    resolution: input.resolution ?? GEMINI_OMNI_RESOLUTION,
    aspect_ratio: input.aspect
  };
  if (input.videoRefUrls.length > 0) body.reference_video_urls = input.videoRefUrls;
  return body;
}

/**
 * The model catalog, in the order `info().models` and error messages list it.
 * Video-ref limits follow the fal docs of 2026-09-25: H3 Max takes 3 clips
 * of 2–15 s, 15 s combined; Seedance 2.5 takes 10 clips of 1.8–30.2 s,
 * 30.2 s combined. H3 and Gemini Omni Flash 1.1 follow the fal schemas of
 * 2026-09-26: H3 as H3 Max; Gemini takes 3 clips of at most 3 s each.
 * Gemini Omni Flash 1.2 ref takes one clip of at most 3 s (Google's rule for
 * an 11–15 s clip, measured on fal 2026-11-20: a 4.88 s clip refused, 3 s
 * passed), so one clip of 3 s fits every length. Muse Video 2 follows the fal
 * schemas of 2026-12-18 (`./muse.ts`). End
 * frames follow the fal schemas of 2026-09-29: `end_image_url` on the seven
 * image-to-video rows with `endFrame: true`; Veo 3.1 Fast has none.
 * Wan 3.0 ref and both Kling O3 rows follow three sources of 2026-10-02, the
 * strictest value winning: the fal OpenAPI schema and llms.txt, the vendor
 * docs (Alibaba Model Studio "Wan3.0 Video Generation API Reference", Kling
 * AI API "Omni Video Generation"), and fal 422 texts (none published for
 * these limits). Limits without a catalog field (seconds, fps, prompt length)
 * are in the fal README; fal enforces them with a 422.
 *
 * @example
 * ```ts
 * falModels["minimax-h3"].endpoint; // => "minimax/h3/image-to-video"
 * ```
 */
export const falModels: Readonly<Record<FalAlias, FalModel>> = {
  "seedance-2.5": {
    endpoint: "bytedance/seedance-2.5/image-to-video",
    resolution: SEEDANCE_RESOLUTION,
    audio: true,
    endFrame: true,
    maxRefs: 0,
    maxAudioRefs: 0,
    maxVideoRefs: 0,
    maxVideoRefSec: 0,
    body: seedanceImageBody
  },
  "seedance-2.5-ref": {
    endpoint: "bytedance/seedance-2.5/reference-to-video",
    resolution: SEEDANCE_RESOLUTION,
    audio: true,
    endFrame: false,
    maxRefs: 29,
    maxAudioRefs: 10,
    maxVideoRefs: 10,
    maxVideoRefSec: 30.2,
    body: seedanceReferenceBody
  },
  "minimax-h3": {
    endpoint: "minimax/h3/image-to-video",
    resolution: MINIMAX_RESOLUTION,
    audio: true,
    endFrame: true,
    maxRefs: 0,
    maxAudioRefs: 0,
    maxVideoRefs: 0,
    maxVideoRefSec: 0,
    body: minimaxImageBody
  },
  "minimax-h3-max-ref": {
    endpoint: "minimax/h3-max/reference-to-video",
    resolution: MINIMAX_RESOLUTION,
    audio: true,
    endFrame: false,
    maxRefs: 8,
    maxAudioRefs: 3,
    maxVideoRefs: 3,
    maxVideoRefSec: 15,
    body: minimaxMaxReferenceBody
  },
  "minimax-h3-max-i2v": {
    endpoint: "minimax/h3-max/image-to-video",
    resolution: MINIMAX_RESOLUTION,
    audio: true,
    endFrame: true,
    maxRefs: 0,
    maxAudioRefs: 0,
    maxVideoRefs: 0,
    maxVideoRefSec: 0,
    body: minimaxMaxImageBody
  },
  "minimax-h3-ref": {
    endpoint: "minimax/h3/reference-to-video",
    resolution: MINIMAX_RESOLUTION,
    audio: true,
    endFrame: false,
    maxRefs: 8,
    maxAudioRefs: 3,
    maxVideoRefs: 3,
    maxVideoRefSec: 15,
    body: minimaxMaxReferenceBody
  },
  "minimax-h3-max-extend": {
    endpoint: "minimax/h3-max/extend-video",
    resolution: MINIMAX_RESOLUTION,
    audio: true,
    endFrame: false,
    maxRefs: 0,
    maxAudioRefs: 0,
    maxVideoRefs: 0,
    maxVideoRefSec: 0,
    body: minimaxMaxExtendBody
  },
  "kling-3-pro": {
    endpoint: "fal-ai/kling-video/v3/pro/image-to-video",
    audio: true,
    endFrame: true,
    maxRefs: 0,
    maxAudioRefs: 0,
    maxVideoRefs: 0,
    maxVideoRefSec: 0,
    body: klingImageBody
  },
  "kling-o3-ref": {
    endpoint: "fal-ai/kling-video/o3/pro/reference-to-video",
    audio: true,
    endFrame: false,
    // fal: image_urls + elements ≤ 4 "when using video"; Kling: ≤ 7 without a video. Strictest: 4.
    maxRefs: 4,
    maxAudioRefs: 0,
    // No top-level video field; one element may carry video_url (via params).
    maxVideoRefs: 0,
    maxVideoRefSec: 0,
    body: klingReferenceBody
  },
  "kling-o3-v2v-ref": {
    endpoint: "fal-ai/kling-video/o3/pro/video-to-video/reference",
    // No native audio: a feature reference video takes audio "off" (Kling docs); keep_audio is off.
    audio: false,
    endFrame: false,
    // image_urls + elements ≤ 4 with a video (fal and Kling); the first frame takes @Image1.
    maxRefs: 3,
    maxAudioRefs: 0,
    // One video_url (fal); "Maximum 1 reference video" (Kling).
    maxVideoRefs: 1,
    // fal 3-15 s, Kling 3-15.5 s. Strictest: 15.
    maxVideoRefSec: 15,
    body: klingVideoReferenceBody
  },
  "seedance-2.0-mini": {
    endpoint: "bytedance/seedance-2.0/mini/image-to-video",
    resolution: SEEDANCE_RESOLUTION,
    audio: true,
    endFrame: true,
    maxRefs: 0,
    maxAudioRefs: 0,
    maxVideoRefs: 0,
    maxVideoRefSec: 0,
    body: seedance20ImageBody
  },
  "seedance-2.0-mini-ref": {
    endpoint: "bytedance/seedance-2.0/mini/reference-to-video",
    resolution: SEEDANCE_RESOLUTION,
    audio: true,
    endFrame: false,
    maxRefs: 8,
    maxAudioRefs: 3,
    maxVideoRefs: 3,
    maxVideoRefSec: 15,
    body: seedanceReferenceBody
  },
  "seedance-2.0-ref": {
    endpoint: "bytedance/seedance-2.0/reference-to-video",
    resolution: SEEDANCE_RESOLUTION,
    audio: true,
    endFrame: false,
    maxRefs: 8,
    maxAudioRefs: 3,
    maxVideoRefs: 3,
    maxVideoRefSec: 15,
    body: seedanceReferenceBody
  },
  "wan-3.0-ref": {
    endpoint: "alibaba/wan-3.0/reference-to-video",
    resolution: WAN_RESOLUTION,
    audio: true,
    endFrame: false,
    // 10 reference images (fal maxItems, Alibaba); the first frame takes Image 1.
    maxRefs: 9,
    // 5 clips, 15 s combined, 1-15 s each (fal, Alibaba).
    maxAudioRefs: 5,
    // 5 clips (fal maxItems, Alibaba).
    maxVideoRefs: 5,
    // 15 s combined, 1-15 s each, ≥ 16 fps (fal, Alibaba); input video + output ≤ 30 s (Alibaba).
    maxVideoRefSec: 15,
    body: wanReferenceBody
  },
  "veo-3.1-fast": {
    endpoint: "fal-ai/veo3.1/fast/image-to-video",
    resolution: VEO_RESOLUTION,
    audio: true,
    endFrame: false,
    maxRefs: 0,
    maxAudioRefs: 0,
    maxVideoRefs: 0,
    maxVideoRefSec: 0,
    body: veoImageBody
  },
  "vidu-q3": {
    endpoint: "fal-ai/vidu/q3/image-to-video",
    resolution: VIDU_RESOLUTION,
    audio: true,
    endFrame: true,
    maxRefs: 0,
    maxAudioRefs: 0,
    maxVideoRefs: 0,
    maxVideoRefSec: 0,
    body: viduImageBody
  },
  "vidu-q3-ref": {
    endpoint: "fal-ai/vidu/q3/reference-to-video/mix",
    resolution: VIDU_RESOLUTION,
    audio: true,
    endFrame: false,
    maxRefs: 3,
    maxAudioRefs: 0,
    maxVideoRefs: 0,
    maxVideoRefSec: 0,
    body: viduReferenceBody
  },
  "gemini-omni-1.1-flash": {
    endpoint: "google/gemini-omni-flash/v1.1/image-to-video",
    resolution: GEMINI_OMNI_RESOLUTION,
    audio: false,
    endFrame: true,
    maxRefs: 0,
    maxAudioRefs: 0,
    maxVideoRefs: 0,
    maxVideoRefSec: 0,
    body: geminiOmniImageBody
  },
  "gemini-omni-1.1-flash-ref": {
    endpoint: "google/gemini-omni-flash/v1.1/reference-to-video",
    resolution: GEMINI_OMNI_RESOLUTION,
    audio: false,
    endFrame: false,
    maxRefs: 9,
    maxAudioRefs: 0,
    maxVideoRefs: 3,
    maxVideoRefSec: 9,
    body: geminiOmniReferenceBody
  },
  "gemini-omni-1.2-flash-ref": {
    endpoint: "google/gemini-omni-flash/v1.2/reference-to-video",
    resolution: GEMINI_OMNI_RESOLUTION,
    audio: false,
    endFrame: false,
    maxRefs: 9,
    maxAudioRefs: 0,
    maxVideoRefs: 1,
    maxVideoRefSec: 3,
    body: geminiOmniReferenceBody
  },
  "muse-video-2": {
    // reference-to-video, or video-to-video when there are video refs.
    endpoint: urls => museEndpoint({ videoRefs: urls.videoRefs }),
    resolution: museLimits.resolutions[0],
    audio: true,
    endFrame: false,
    // The first frame takes @Image1.
    maxRefs: museLimits.maxImages - 1,
    maxAudioRefs: museLimits.maxAudios,
    maxVideoRefs: museLimits.maxVideos,
    maxVideoRefSec: museLimits.maxVideoSec,
    limits: museLimits,
    imageOptional: true,
    body: museReferenceBody
  },
  "muse-video-2-continue": {
    endpoint: urls => museEndpoint({ source: urls.image, videoRefs: urls.videoRefs }),
    resolution: museLimits.resolutions[0],
    audio: true,
    endFrame: false,
    // The source clip takes no image slot.
    maxRefs: museLimits.maxImages,
    maxAudioRefs: museLimits.maxAudios,
    maxVideoRefs: 0,
    maxVideoRefSec: 0,
    limits: museLimits,
    sourceVideo: true,
    priceAlias: "muse-video-2",
    body: museContinueBody
  }
};

/**
 * The accepted model aliases, in catalog order.
 *
 * @returns Alias list.
 * @example
 * ```ts
 * falAliases(); // => ["seedance-2.5", "seedance-2.5-ref", "minimax-h3", "minimax-h3-max-ref", "minimax-h3-max-i2v", "minimax-h3-ref", "minimax-h3-max-extend", "kling-3-pro", "kling-o3-ref",
 * //   "kling-o3-v2v-ref", "seedance-2.0-mini", "seedance-2.0-mini-ref", "seedance-2.0-ref", "wan-3.0-ref", "veo-3.1-fast", "vidu-q3", "vidu-q3-ref", "gemini-omni-1.1-flash", "gemini-omni-1.1-flash-ref", "gemini-omni-1.2-flash-ref", "muse-video-2", "muse-video-2-continue"]
 * ```
 */
export function falAliases(): string[] {
  return Object.keys(falModels);
}

/**
 * The aliases whose model takes an end frame (`request.endImage`), in catalog order.
 *
 * @returns Alias list.
 * @example
 * ```ts
 * endFrameAliases(); // => ["seedance-2.5", "minimax-h3", "minimax-h3-max-i2v", "kling-3-pro", "seedance-2.0-mini", "vidu-q3", "gemini-omni-1.1-flash"]
 * ```
 */
export function endFrameAliases(): string[] {
  return Object.entries(falModels)
    .filter(([, model]) => model.endFrame)
    .map(([alias]) => alias);
}

/**
 * Whether `model` is one of the catalog's own aliases (inherited keys excluded).
 *
 * @param model - The requested model string.
 * @returns True for a known alias.
 * @example
 * ```ts
 * isFalAlias("minimax-h3"); // => true
 * ```
 */
function isFalAlias(model: string): model is FalAlias {
  return Object.hasOwn(falModels, model);
}

/**
 * Looks up the catalog row for `model`.
 *
 * @param model - The requested model string (`request.model`).
 * @returns The catalog row and its alias.
 * @throws {Error} The pinned two-line "unknown model" error listing the aliases.
 * @example
 * ```ts
 * resolveFalModel("minimax-h3").endpoint; // => "minimax/h3/image-to-video"
 * ```
 */
export function resolveFalModel(model: string): ResolvedFalModel {
  if (!isFalAlias(model)) {
    throw new Error(
      `[ai] Unknown fal video model "${model}".\n  Use one of: ${falAliases().join(", ")}.`
    );
  }
  return { ...falModels[model], alias: model };
}

/**
 * The clip length a request asks for, defaulting to 5 seconds.
 *
 * @param request - The video request.
 * @returns Seconds.
 * @example
 * ```ts
 * requestSeconds({ model: "minimax-h3", prompt: "p" }); // => 5
 * ```
 */
export function requestSeconds(request: EstimateRequest): number {
  return request.seconds ?? DEFAULT_SECONDS;
}

/**
 * The effective resolution: the request's own, else the model default
 * (undefined for a model that takes none).
 *
 * @param model - The resolved catalog row.
 * @param request - The video request.
 * @returns The resolution, or undefined.
 * @example
 * ```ts
 * modelResolution(resolveFalModel("minimax-h3"), { model: "minimax-h3", prompt: "p" }); // => "768P"
 * ```
 */
export function modelResolution(model: FalModel, request: EstimateRequest): string | undefined {
  return request.resolution ?? model.resolution;
}

/**
 * Whether audio is on: requested with `audio: true` and the model can make it.
 *
 * @param model - The resolved catalog row.
 * @param request - The video request.
 * @returns True when the clip gets native audio.
 * @example
 * ```ts
 * modelAudio(resolveFalModel("kling-o3-ref"), { model: "kling-o3-ref", prompt: "p", audio: true }); // => true
 * ```
 */
export function modelAudio(model: FalModel, request: EstimateRequest): boolean {
  return request.audio === true && model.audio;
}

/**
 * The fal endpoint a request goes to.
 *
 * @param model - The catalog row.
 * @param urls - The uploaded inputs.
 * @returns The endpoint id.
 * @example
 * ```ts
 * modelEndpoint(resolveFalModel("muse-video-2"), { refs: [], audioRefs: [], videoRefs: ["https://cdn/pencil.mp4"] });
 * // => "meta/muse-video-2/video-to-video"
 * ```
 */
export function modelEndpoint(model: FalModel, urls: UploadedUrls): string {
  return typeof model.endpoint === "string" ? model.endpoint : model.endpoint(urls);
}

/**
 * The two-line error for a request without the `image` its model needs.
 *
 * @param alias - The model alias.
 * @returns A plain (terminal) error.
 * @example
 * ```ts
 * missingImageError("minimax-h3").message;
 * // => '[ai] fal model "minimax-h3" needs an image.\n  Set input.image to a $ref or $file.'
 * ```
 */
export function missingImageError(alias: string): Error {
  return new Error(
    `[ai] fal model "${alias}" needs an image.\n  Set input.image to a $ref or $file.`
  );
}

/**
 * Builds the JSON body POSTed to the model's endpoint: the typed model body
 * with `request.params` merged last. The result is the wire payload, open by
 * contract because `params` is arbitrary pass-through.
 *
 * @param model - The resolved catalog row.
 * @param request - The video request.
 * @param urls - Uploaded URLs (or data URIs) of the first frame, end frame, image refs, audio refs and video refs.
 * @returns The request body.
 * @throws {Error} A plain (terminal) error when the model needs a first frame and there is none.
 * @example
 * ```ts
 * buildFalBody(resolveFalModel("minimax-h3"), { model: "minimax-h3", prompt: "push-in", seconds: 5 }, { image: "https://cdn/a.png", refs: [], audioRefs: [], videoRefs: [] });
 * // => { prompt: "push-in", image_url: "https://cdn/a.png", duration: 5, resolution: "768P" }
 * ```
 */
export function buildFalBody(
  model: FalModel,
  request: VideoRequest,
  urls: UploadedUrls
): Record<string, unknown> {
  const input: OptionalImageBodyInput = {
    prompt: request.prompt,
    imageUrl: urls.image,
    endImageUrl: urls.endImage,
    refUrls: urls.refs,
    audioRefUrls: urls.audioRefs,
    videoRefUrls: urls.videoRefs,
    seconds: requestSeconds(request),
    resolution: modelResolution(model, request),
    aspect: request.aspect ?? DEFAULT_ASPECT,
    audio: modelAudio(model, request),
    negative: request.negative
  };
  if (model.imageOptional === true) return { ...model.body(input), ...request.params };

  // Every other model needs its first frame.
  if (input.imageUrl === undefined) throw missingImageError(request.model);
  return { ...model.body({ ...input, imageUrl: input.imageUrl }), ...request.params };
}
