/**
 * @file fal image catalog — data module. Maps each accepted model alias to its
 * text and edit endpoints, reference limit, aspects, resolution mapping, size
 * tables and body builder. A request with refs goes to the edit endpoint.
 */
import type { ImageRequest } from "../../image/contract";
import { TerminalProviderError } from "../errors";

/**
 * Image model aliases this plugin accepts in `ImageRequest.model`.
 *
 * @example
 * ```ts
 * const alias: ImageAlias = "nano-banana-pro";
 * ```
 */
export type ImageAlias =
  | "nano-banana-pro"
  | "nano-banana-2.1"
  | "seedream-4.5-edit"
  | "gpt-image-2.5"
  | "gpt-image-2.6"
  | "nano-banana-3";

/**
 * The two files of an image edit: a markup overlay and a mask. They name the
 * file in the catalog and in refusal messages.
 *
 * @example
 * ```ts
 * const kind: EditFileKind = "markup";
 * ```
 */
export type EditFileKind = "markup" | "mask";

/**
 * Pixel size of an output image, as fal's `image_size` object.
 *
 * @example
 * ```ts
 * const size: ImageSize = { width: 1152, height: 2048 };
 * ```
 */
export type ImageSize = {
  /** Width in pixels. */
  width: number;
  /** Height in pixels. */
  height: number;
};

/**
 * Everything a body builder needs, already planned: prompt with the
 * negative appended, aspect, resolution, uploaded ref URLs, quality,
 * output format and background.
 *
 * @example
 * ```ts
 * const input: ImageBodyInput = { prompt: "hero", aspect: "9:16", resolution: "2K", imageUrls: [], quality: undefined, outputFormat: undefined, background: "transparent" };
 * ```
 */
export type ImageBodyInput = {
  /** Prompt as sent. */
  prompt: string;
  /** Aspect ratio, checked against the model. */
  aspect: string;
  /** Planned resolution (`1K`/`2K`/`4K`/`8K` native, `2K`/`1080` sized), or undefined. */
  resolution: string | undefined;
  /** Uploaded ref URLs (or data URIs), in request order. */
  imageUrls: readonly string[];
  /** `params.quality` when it is a string (gpt-image only). */
  quality: string | undefined;
  /** `params.output_format` when it is a string: gpt-image maps it, nano-banana-3 keeps jpeg and webp (else png), the other nano rows keep png, seedream gets it as a pass-through param. */
  outputFormat: string | undefined;
  /** `params.background` when it is a string: gpt-image sends a known value, nano and seedream never send it. */
  background: string | undefined;
};

/**
 * One catalog row.
 *
 * @example
 * ```ts
 * resolveImageModel("gpt-image-2.5").maxRefs; // => 16
 * ```
 */
export type ImageModel = {
  /** Endpoint without refs. */
  textEndpoint: string;
  /** Endpoint with refs. */
  editEndpoint: string;
  /** Most reference images one request takes. */
  maxRefs: number;
  /** Aspect ratios the model takes without a size table. */
  aspects: readonly string[];
  /** Planned resolution by asked `params.resolution`; an asked value missing here is ignored. */
  resolutions: Readonly<Record<string, string>>;
  /** Planned resolution when `params.resolution` is not set. */
  defaultResolution: string | undefined;
  /** Size tables by planned resolution; they limit the aspects at that resolution. */
  sizeTables: Readonly<Record<string, Readonly<Record<string, ImageSize | string>>>>;
  /** Which edit files the model's edit endpoint takes. */
  editFiles: readonly EditFileKind[];
  /** True when the result's `usage.cost` is the real cost of the image. */
  costFromUsage?: true;
  /** Builds the mapped body fields. */
  body: (input: ImageBodyInput) => Record<string, unknown>;
};

/**
 * A catalog row with its alias.
 *
 * @example
 * ```ts
 * resolveImageModel("seedream-4.5-edit").alias; // => "seedream-4.5-edit"
 * ```
 */
export type ResolvedImageModel = ImageModel & { alias: ImageAlias };

/**
 * Default aspect when `ImageRequest.aspect` is omitted.
 *
 * @example
 * ```ts
 * DEFAULT_IMAGE_ASPECT; // => "9:16"
 * ```
 */
export const DEFAULT_IMAGE_ASPECT = "9:16";

/**
 * Every `params.resolution` value a model accepts; each model maps or ignores it.
 *
 * @example
 * ```ts
 * IMAGE_RESOLUTIONS.includes("1080"); // => true
 * ```
 */
export const IMAGE_RESOLUTIONS: readonly string[] = ["1K", "2K", "4K", "1080"];

/** Status of a request refused before any upload or charge. */
const BAD_REQUEST = 400;

/** Nano Banana Pro aspect ratios. */
const NANO_ASPECTS: readonly string[] = [
  "21:9",
  "16:9",
  "3:2",
  "4:3",
  "5:4",
  "1:1",
  "4:5",
  "3:4",
  "2:3",
  "9:16"
];

/** Nano Banana 2.1 aspect ratios: Pro's plus the extreme ones (fal schema, checked 2026-10-26). */
const NANO_21_ASPECTS: readonly string[] = [
  "21:9",
  "16:9",
  "3:2",
  "4:3",
  "5:4",
  "1:1",
  "4:5",
  "3:4",
  "2:3",
  "9:16",
  "4:1",
  "1:4",
  "8:1",
  "1:8"
];

/** Nano Banana resolution mapping: native `1K` / `2K` / `4K`; `1080` → `1K`. */
const NANO_RESOLUTIONS: Readonly<Record<string, string>> = {
  "1K": "1K",
  "2K": "2K",
  "4K": "4K",
  "1080": "1K"
};

/** Nano Banana 3 resolution mapping: native `1K` / `2K` / `4K` / `8K`; `1080` → `1K`. */
const NANO_3_RESOLUTIONS: Readonly<Record<string, string>> = {
  "1K": "1K",
  "2K": "2K",
  "4K": "4K",
  "8K": "8K",
  "1080": "1K"
};

/** Output formats Nano Banana 3 accepts (fal schema, checked 2026-12-10). */
const NANO_3_OUTPUT_FORMATS: ReadonlySet<string> = new Set(["png", "jpeg", "webp"]);

/** Nano Banana 3 output format when `params.output_format` is not one of {@link NANO_3_OUTPUT_FORMATS}. */
const DEFAULT_NANO_3_OUTPUT_FORMAT = "png";

/** The body field that carries each edit file's uploaded URL. */
export const EDIT_FILE_FIELDS: Readonly<Record<EditFileKind, string>> = {
  markup: "markup_image_url",
  mask: "mask_url"
};

/** Seedream 4.5 default output size by aspect. */
const SEEDREAM_SIZES: Readonly<Record<string, ImageSize>> = {
  "9:16": { width: 1440, height: 2560 },
  "16:9": { width: 2560, height: 1440 },
  "1:1": { width: 1920, height: 1920 },
  "3:4": { width: 1920, height: 2560 },
  "4:3": { width: 2560, height: 1920 }
};

/** fal's named size presets, used by Seedream and GPT Image at `1080`. */
const PRESET_SIZES: Readonly<Record<string, string>> = {
  "9:16": "portrait_16_9",
  "16:9": "landscape_16_9",
  "1:1": "square_hd",
  "3:4": "portrait_4_3",
  "4:3": "landscape_4_3"
};

/** GPT Image 2.5 output size by aspect at `2K`. */
const GPT_2K_SIZES: Readonly<Record<string, ImageSize>> = {
  "9:16": { width: 1152, height: 2048 },
  "16:9": { width: 2048, height: 1152 },
  "1:1": { width: 2048, height: 2048 },
  "3:4": { width: 1536, height: 2048 },
  "4:3": { width: 2048, height: 1536 }
};

/**
 * GPT Image 2.6 output size by aspect at `1080` and without a resolution:
 * 1080p class, sides a multiple of 16, so a 1080x1920 crop fits (fal schema, checked 2026-12-09).
 */
const GPT_26_1080_SIZES: Readonly<Record<string, ImageSize>> = {
  "9:16": { width: 1088, height: 1920 },
  "16:9": { width: 1920, height: 1088 },
  "1:1": { width: 1088, height: 1088 },
  "3:4": { width: 1440, height: 1920 },
  "4:3": { width: 1920, height: 1440 }
};

/** Seedream's own size for `2K`: fal picks the 2K size of the aspect. */
const SEEDREAM_2K_SIZE = "auto_2K";

/** GPT Image qualities fal accepts (fal schema, checked 2026-09-30). */
const GPT_QUALITIES: ReadonlySet<string> = new Set([
  "auto",
  "low",
  "medium",
  "high",
  "xhigh",
  "max"
]);

/** GPT Image output formats fal accepts (fal schema, checked 2026-09-30). */
const GPT_OUTPUT_FORMATS: ReadonlySet<string> = new Set(["jpeg", "png", "webp"]);

/** GPT Image output format when `params.output_format` is not one of {@link GPT_OUTPUT_FORMATS}. */
const DEFAULT_GPT_OUTPUT_FORMAT = "jpeg";

/** GPT Image backgrounds fal accepts (fal schema, checked 2026-10-04). */
const GPT_BACKGROUNDS: ReadonlySet<string> = new Set(["auto", "transparent", "opaque"]);

/** GPT Image output format for a transparent background when no known format is asked. */
const TRANSPARENT_OUTPUT_FORMAT = "png";

/** The GPT Image models: their body sends `background`. */
const BACKGROUND_MODELS: ReadonlySet<ImageAlias> = new Set<ImageAlias>([
  "gpt-image-2.5",
  "gpt-image-2.6"
]);

/** GPT Image quality when `params.quality` is not one of {@link GPT_QUALITIES}. */
const DEFAULT_GPT_QUALITY = "high";

/** Resolutions sized by Seedream and GPT Image; `1K` and `4K` are ignored. */
const SIZED_RESOLUTIONS: Readonly<Record<string, string>> = { "2K": "2K", "1080": "1080" };

/**
 * `image_urls` when the request has refs, else nothing.
 *
 * @param imageUrls - Uploaded ref URLs.
 * @returns The field, or an empty object.
 * @example
 * ```ts
 * imageUrlsField(["u"]); // => { image_urls: ["u"] }
 * ```
 */
function imageUrlsField(imageUrls: readonly string[]): { image_urls?: readonly string[] } {
  return imageUrls.length > 0 ? { image_urls: imageUrls } : {};
}

/**
 * Nano Banana body (Pro and 2.1): aspect ratio and native resolution, one PNG.
 *
 * @param input - Planned fields.
 * @returns The mapped body.
 * @example
 * ```ts
 * nanoBananaBody({ prompt: "p", aspect: "9:16", resolution: "1K", imageUrls: [], quality: undefined, outputFormat: undefined, background: undefined }).resolution; // => "1K"
 * ```
 */
function nanoBananaBody(input: ImageBodyInput): Record<string, unknown> {
  return {
    prompt: input.prompt,
    aspect_ratio: input.aspect,
    resolution: input.resolution,
    num_images: 1,
    output_format: "png",
    enable_web_search: false,
    sync_mode: false,
    ...imageUrlsField(input.imageUrls)
  };
}

/**
 * Nano Banana 3 body: the Nano body, but `output_format` is the caller's
 * `png`, `jpeg` or `webp`, else `png`.
 *
 * @param input - Planned fields.
 * @returns The mapped body.
 * @example
 * ```ts
 * nanoBanana3Body({ prompt: "p", aspect: "9:16", resolution: "1K", imageUrls: [], quality: undefined, outputFormat: "jpeg", background: undefined }).output_format; // => "jpeg"
 * ```
 */
function nanoBanana3Body(input: ImageBodyInput): Record<string, unknown> {
  const { outputFormat } = input;
  const isKnownFormat = outputFormat !== undefined && NANO_3_OUTPUT_FORMATS.has(outputFormat);
  return {
    ...nanoBananaBody(input),
    output_format: isKnownFormat ? outputFormat : DEFAULT_NANO_3_OUTPUT_FORMAT
  };
}

/**
 * Seedream `image_size`: `auto_2K` at 2K, the preset name at 1080, else the default size.
 *
 * @param aspect - Checked aspect ratio.
 * @param resolution - Planned resolution.
 * @returns The size object or preset name.
 * @example
 * ```ts
 * seedreamSize("9:16", "1080"); // => "portrait_16_9"
 * ```
 */
function seedreamSize(
  aspect: string,
  resolution: string | undefined
): ImageSize | string | undefined {
  if (resolution === "2K") return SEEDREAM_2K_SIZE;
  if (resolution === "1080") return PRESET_SIZES[aspect];
  return SEEDREAM_SIZES[aspect];
}

/**
 * Seedream 4.5 body: `image_size` from the resolution, one image.
 *
 * @param input - Planned fields.
 * @returns The mapped body.
 * @example
 * ```ts
 * seedreamBody({ prompt: "p", aspect: "1:1", resolution: "2K", imageUrls: [], quality: undefined, outputFormat: undefined, background: undefined }).image_size; // => "auto_2K"
 * ```
 */
function seedreamBody(input: ImageBodyInput): Record<string, unknown> {
  return {
    prompt: input.prompt,
    image_size: seedreamSize(input.aspect, input.resolution),
    num_images: 1,
    max_images: 1,
    sync_mode: false,
    ...imageUrlsField(input.imageUrls)
  };
}

/**
 * `background` when it is one of {@link GPT_BACKGROUNDS}, else nothing.
 *
 * @param background - `params.background`, if a string.
 * @returns The field, or an empty object.
 * @example
 * ```ts
 * gptBackgroundField("clear"); // => {}
 * ```
 */
function gptBackgroundField(background: string | undefined): { background?: string } {
  return background !== undefined && GPT_BACKGROUNDS.has(background) ? { background } : {};
}

/**
 * GPT Image output format: the caller's known format; else PNG for a
 * transparent background, else JPEG.
 *
 * @param input - Planned fields.
 * @returns The format sent as `output_format`.
 * @example
 * ```ts
 * gptOutputFormat({ prompt: "p", aspect: "1:1", resolution: undefined, imageUrls: [], quality: undefined, outputFormat: undefined, background: "transparent" }); // => "png"
 * ```
 */
function gptOutputFormat(input: ImageBodyInput): string {
  const { outputFormat } = input;
  if (outputFormat !== undefined && GPT_OUTPUT_FORMATS.has(outputFormat)) return outputFormat;

  return input.background === "transparent" ? TRANSPARENT_OUTPUT_FORMAT : DEFAULT_GPT_OUTPUT_FORMAT;
}

/**
 * GPT Image 2.5 body: the 2K size object or the preset name, quality, one
 * image in the caller's `output_format` (PNG for a transparent background,
 * JPEG otherwise), and a known `background`.
 *
 * @param input - Planned fields.
 * @returns The mapped body.
 * @example
 * ```ts
 * gptImageBody({ prompt: "p", aspect: "9:16", resolution: undefined, imageUrls: [], quality: "ultra", outputFormat: "png", background: undefined }).output_format; // => "png"
 * ```
 */
function gptImageBody(input: ImageBodyInput): Record<string, unknown> {
  const sizes = input.resolution === "2K" ? GPT_2K_SIZES : PRESET_SIZES;
  return gptBodyWithSize(input, sizes[input.aspect]);
}

/**
 * GPT Image 2.6 body: as {@link gptImageBody}, but `1080` and no resolution
 * send an explicit 1080p-class size instead of a preset name.
 *
 * @param input - Planned fields.
 * @returns The mapped body.
 * @example
 * ```ts
 * gptImage26Body({ prompt: "p", aspect: "9:16", resolution: "1080", imageUrls: [], quality: undefined, outputFormat: undefined, background: undefined }).image_size; // => { width: 1088, height: 1920 }
 * ```
 */
function gptImage26Body(input: ImageBodyInput): Record<string, unknown> {
  const sizes = input.resolution === "2K" ? GPT_2K_SIZES : GPT_26_1080_SIZES;
  return gptBodyWithSize(input, sizes[input.aspect]);
}

/**
 * The GPT Image body around a chosen `image_size`: known quality (else high),
 * one image, the output format, a known background and the refs.
 *
 * @param input - Planned fields.
 * @param imageSize - The size object or preset name.
 * @returns The mapped body.
 * @example
 * ```ts
 * gptBodyWithSize({ prompt: "p", aspect: "1:1", resolution: undefined, imageUrls: [], quality: "low", outputFormat: undefined, background: undefined }, "square_hd").quality; // => "low"
 * ```
 */
function gptBodyWithSize(
  input: ImageBodyInput,
  imageSize: ImageSize | string | undefined
): Record<string, unknown> {
  const hasKnownQuality = input.quality !== undefined && GPT_QUALITIES.has(input.quality);
  const quality = hasKnownQuality ? input.quality : DEFAULT_GPT_QUALITY;
  return {
    prompt: input.prompt,
    image_size: imageSize,
    quality,
    num_images: 1,
    output_format: gptOutputFormat(input),
    ...gptBackgroundField(input.background),
    ...imageUrlsField(input.imageUrls)
  };
}

/**
 * The fal image catalog, in the order `models("image")` lists it.
 *
 * @example
 * ```ts
 * imageModels["nano-banana-pro"].editEndpoint; // => "fal-ai/nano-banana-pro/edit"
 * ```
 */
export const imageModels: Readonly<Record<ImageAlias, ImageModel>> = {
  "nano-banana-pro": {
    textEndpoint: "fal-ai/nano-banana-pro",
    editEndpoint: "fal-ai/nano-banana-pro/edit",
    maxRefs: 14,
    aspects: NANO_ASPECTS,
    resolutions: NANO_RESOLUTIONS,
    defaultResolution: "1K",
    sizeTables: {},
    editFiles: [],
    body: nanoBananaBody
  },
  "nano-banana-2.1": {
    textEndpoint: "fal-ai/nano-banana-2.1",
    editEndpoint: "fal-ai/nano-banana-2.1/edit",
    maxRefs: 14,
    aspects: NANO_21_ASPECTS,
    resolutions: NANO_RESOLUTIONS,
    defaultResolution: "1K",
    sizeTables: {},
    editFiles: [],
    body: nanoBananaBody
  },
  "seedream-4.5-edit": {
    textEndpoint: "fal-ai/bytedance/seedream/v4.5/text-to-image",
    editEndpoint: "fal-ai/bytedance/seedream/v4.5/edit",
    maxRefs: 10,
    aspects: Object.keys(SEEDREAM_SIZES),
    resolutions: SIZED_RESOLUTIONS,
    defaultResolution: undefined,
    sizeTables: { "1080": PRESET_SIZES },
    editFiles: [],
    body: seedreamBody
  },
  "gpt-image-2.5": {
    textEndpoint: "openai/gpt-image-2.5/sunburst/text-to-image",
    editEndpoint: "openai/gpt-image-2.5/sunburst/edit",
    maxRefs: 16,
    aspects: Object.keys(PRESET_SIZES),
    resolutions: SIZED_RESOLUTIONS,
    defaultResolution: undefined,
    sizeTables: { "2K": GPT_2K_SIZES, "1080": PRESET_SIZES },
    editFiles: ["mask"],
    body: gptImageBody
  },
  "gpt-image-2.6": {
    textEndpoint: "openai/gpt-image-2.6/sunburst/text-to-image",
    editEndpoint: "openai/gpt-image-2.6/sunburst/edit",
    maxRefs: 16,
    aspects: Object.keys(GPT_26_1080_SIZES),
    resolutions: SIZED_RESOLUTIONS,
    defaultResolution: undefined,
    sizeTables: { "2K": GPT_2K_SIZES, "1080": GPT_26_1080_SIZES },
    editFiles: ["markup", "mask"],
    body: gptImage26Body
  },
  "nano-banana-3": {
    textEndpoint: "google/nano-banana-3",
    editEndpoint: "google/nano-banana-3/edit",
    // fal states no limit; Nano Banana Pro's limit, kept until fal states one.
    maxRefs: 14,
    aspects: NANO_21_ASPECTS,
    resolutions: NANO_3_RESOLUTIONS,
    defaultResolution: "1K",
    sizeTables: {},
    editFiles: ["mask"],
    costFromUsage: true,
    body: nanoBanana3Body
  }
};

/**
 * The accepted aliases, in catalog order.
 *
 * @returns Alias list.
 * @example
 * ```ts
 * imageAliases(); // => ["nano-banana-pro", "nano-banana-2.1", "seedream-4.5-edit", "gpt-image-2.5", "gpt-image-2.6", "nano-banana-3"]
 * ```
 */
export function imageAliases(): ImageAlias[] {
  return Object.keys(imageModels).filter(alias => isImageAlias(alias));
}

/**
 * Whether `model` is one of the catalog's own aliases.
 *
 * @param model - The requested model string.
 * @returns True for a known alias.
 * @example
 * ```ts
 * isImageAlias("gpt-image-2.5"); // => true
 * ```
 */
function isImageAlias(model: string): model is ImageAlias {
  return Object.hasOwn(imageModels, model);
}

/**
 * Looks up the catalog row for `model`.
 *
 * @param model - The requested model string.
 * @returns The row and its alias.
 * @throws {TerminalProviderError} A 400 listing the aliases for an unknown model.
 * @example
 * ```ts
 * resolveImageModel("nano-banana-pro").textEndpoint; // => "fal-ai/nano-banana-pro"
 * ```
 */
export function resolveImageModel(model: string): ResolvedImageModel {
  if (!isImageAlias(model)) {
    throw new TerminalProviderError(
      `[ai] Unknown fal image model "${model}".\n  Use one of: ${imageAliases().join(", ")}.`,
      BAD_REQUEST
    );
  }
  return { ...imageModels[model], alias: model };
}

/**
 * The planned resolution: the model's default without `params.resolution`;
 * otherwise one of {@link IMAGE_RESOLUTIONS} or a resolution the model maps on
 * its own (`8K` on Nano Banana 3), mapped by the model (a value the model does
 * not map is ignored).
 *
 * @param model - The resolved row.
 * @param asked - `params.resolution`, untrusted.
 * @returns The planned resolution, or undefined.
 * @throws {TerminalProviderError} A 400 for a value outside {@link IMAGE_RESOLUTIONS} that the model does not map either.
 * @example
 * ```ts
 * imageResolution(resolveImageModel("nano-banana-pro"), "1080"); // => "1K"
 * ```
 */
export function imageResolution(model: ImageModel, asked: unknown): string | undefined {
  if (asked === undefined) return model.defaultResolution;

  const resolution = typeof asked === "string" ? asked : JSON.stringify(asked);
  const isKnown =
    IMAGE_RESOLUTIONS.includes(resolution) || Object.hasOwn(model.resolutions, resolution);
  if (!isKnown) {
    throw new TerminalProviderError(
      `[ai] fal image resolution "${resolution}" is not supported.\n  Use one of: ${IMAGE_RESOLUTIONS.join(", ")}.`,
      BAD_REQUEST
    );
  }
  return Object.hasOwn(model.resolutions, resolution) ? model.resolutions[resolution] : undefined;
}

/**
 * Checks the aspect against the size table of the planned resolution when
 * the model has one, else against the model's aspects.
 *
 * @param model - The resolved row.
 * @param aspect - The requested aspect.
 * @param resolution - The planned resolution.
 * @returns {void} Nothing; an aspect the model takes passes.
 * @throws {TerminalProviderError} A 400 listing the aspects the model takes.
 * @example
 * ```ts
 * checkImageAspect(resolveImageModel("gpt-image-2.5"), "21:9", "2K"); // throws: '[ai] fal image model "gpt-image-2.5" does not support aspect "21:9".\n  Use one of: 9:16, 16:9, 1:1, 3:4, 4:3.'
 * ```
 */
export function checkImageAspect(
  model: ResolvedImageModel,
  aspect: string,
  resolution: string | undefined
): void {
  const table = resolution === undefined ? undefined : model.sizeTables[resolution];
  const aspects = table === undefined ? model.aspects : Object.keys(table);
  if (aspects.includes(aspect)) return;

  throw new TerminalProviderError(
    `[ai] fal image model "${model.alias}" does not support aspect "${aspect}".\n  Use one of: ${aspects.join(", ")}.`,
    BAD_REQUEST
  );
}

/**
 * Refuses a transparent background in JPEG, which has no alpha channel. Only
 * {@link BACKGROUND_MODELS} send `background`; other models pass.
 *
 * @param model - The resolved row.
 * @param background - `params.background`, if a string.
 * @param outputFormat - `params.output_format`, if a string.
 * @returns {void} Nothing; a format that keeps the background passes.
 * @throws {TerminalProviderError} A 400 for a transparent JPEG on gpt-image.
 * @example
 * ```ts
 * checkImageBackground(resolveImageModel("gpt-image-2.5"), "transparent", "jpeg"); // throws: '[ai] fal image model "gpt-image-2.5" cannot write a transparent jpeg.\n  Use output_format "png" or "webp".'
 * ```
 */
export function checkImageBackground(
  model: ResolvedImageModel,
  background: string | undefined,
  outputFormat: string | undefined
): void {
  const sendsBackground = BACKGROUND_MODELS.has(model.alias);
  const isTransparentJpeg = background === "transparent" && outputFormat === "jpeg";
  if (!sendsBackground || !isTransparentJpeg) return;

  throw new TerminalProviderError(
    `[ai] fal image model "${model.alias}" cannot write a transparent jpeg.\n  Use output_format "png" or "webp".`,
    BAD_REQUEST
  );
}

/**
 * The prompt as sent: the negative prompt appended as an `Avoid:` line.
 *
 * @param prompt - What to draw.
 * @param negative - What to avoid, if any.
 * @returns The prompt.
 * @example
 * ```ts
 * promptWithNegative("hero", "blur"); // => "hero\n\nAvoid: blur"
 * ```
 */
export function promptWithNegative(prompt: string, negative: string | undefined): string {
  return negative === undefined || negative === "" ? prompt : `${prompt}\n\nAvoid: ${negative}`;
}

/**
 * Which edit file a request carries: `markup`, else `mask`, else none. A
 * request with both is refused by {@link checkImageEditFiles} before this is read.
 *
 * @param request - The image request.
 * @returns The kind, or undefined for a plain request.
 * @example
 * ```ts
 * editFileKind({ prompt: "p", mask: { path: "m.png", mimeType: "image/png", hash: "h" } }); // => "mask"
 * ```
 */
export function editFileKind(request: ImageRequest): EditFileKind | undefined {
  if (request.markup !== undefined) return "markup";
  return request.mask === undefined ? undefined : "mask";
}

/**
 * Refuses an edit file the request cannot use, in this order: markup and mask
 * together, a file with no `refs[0]` to edit, a model whose edit endpoint does
 * not take the kind. Pure; the files may still be unresolved.
 *
 * @param model - The resolved row.
 * @param request - The image request.
 * @returns {void} Nothing; a request without an edit file, or one the model takes, passes.
 * @throws {TerminalProviderError} A 400 for each of the three refusals.
 * @example
 * ```ts
 * checkImageEditFiles(resolveImageModel("gpt-image-2.6"), { prompt: "p", markup: { path: "m.png", mimeType: "image/png", hash: "h" } }); // throws: '[ai] fal image input.markup edits input.refs[0], but there are no refs.\n  Add the image to edit as the first ref.'
 * ```
 */
export function checkImageEditFiles(model: ResolvedImageModel, request: ImageRequest): void {
  const kind = editFileKind(request);
  if (kind === undefined) return;

  if (request.markup !== undefined && request.mask !== undefined) {
    throw new TerminalProviderError(
      "[ai] fal image takes input.markup or input.mask, not both.\n  Remove one of them.",
      BAD_REQUEST
    );
  }
  if ((request.refs?.length ?? 0) === 0) {
    throw new TerminalProviderError(
      `[ai] fal image input.${kind} edits input.refs[0], but there are no refs.\n  Add the image to edit as the first ref.`,
      BAD_REQUEST
    );
  }
  if (model.editFiles.includes(kind)) return;

  const takers = imageAliases().filter(alias => imageModels[alias].editFiles.includes(kind));
  throw new TerminalProviderError(
    `[ai] fal image model "${model.alias}" does not take input.${kind}.\n  Use one of: ${takers.join(", ")}.`,
    BAD_REQUEST
  );
}
