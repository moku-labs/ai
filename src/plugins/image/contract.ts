/**
 * @file image capability contract — task-owned; providers implement this.
 *
 * Self-contained by design (spec/07 — "small structural duplication across
 * task contracts is the ratified price of true task ownership"): no shared
 * base type is imported from elsewhere, so this file alone defines what an
 * "image provider" is. Provider plugins type-import these via
 * `import type { ImageHandler } from "../image/contract"`.
 */

/**
 * A resolved local file: what the runner hands a handler for `$ref` /
 * `$file` inputs (a character sheet, a location plate, an earlier keyframe).
 *
 * @example
 * ```ts
 * const file: ImageFile = { path: "out/hero.png", mimeType: "image/png", hash: "sha256:ab12" };
 * ```
 */
export type ImageFile = {
  /** Absolute or project-relative path of the file on disk. */
  path: string;
  /** MIME type of the file (e.g. "image/png"). */
  mimeType: string;
  /** Content hash, so artifact identity follows the bytes, not the path. */
  hash: string;
};

/**
 * A single still-image generation request: what to draw, what to avoid,
 * and optional model/aspect/reference/param hints.
 *
 * @example
 * ```ts
 * const request: ImageRequest = { prompt: "a patisserie at night", aspect: "9:16" };
 * ```
 */
export type ImageRequest = {
  /** What to draw. The caller already appended the series style. */
  prompt: string;
  /** Things to avoid. */
  negative?: string;
  /** Provider-scoped model id. */
  model?: string;
  /** Aspect ratio, e.g. "9:16". Providers default to "9:16" when omitted. */
  aspect?: string;
  /** Reference images (character sheet, location plate, earlier keyframe). */
  refs?: ImageFile[];
  /**
   * Markup overlay: a transparent PNG with annotations only (circles, arrows),
   * the same size as `refs[0]`. It guides the edit of `refs[0]`, so it needs
   * `refs[0]`. Never send it together with `mask`. Only some providers take
   * it: fal `gpt-image-2.6` and `openai`. Other providers refuse the request.
   *
   * @example
   * ```ts
   * const request: ImageRequest = {
   *   prompt: "The bartender looks down at the glass he is polishing.",
   *   model: "gpt-image-2.6",
   *   refs: [keyframe, bartenderFace],
   *   markup: { path: "fix/F04.markup.png", mimeType: "image/png", hash: "sha256:ab12" }
   * };
   * ```
   */
  markup?: ImageFile;
  /**
   * Edit mask, the same size as `refs[0]`: white marks what to edit, black
   * what to keep. It limits the edit of `refs[0]`, so it needs `refs[0]`.
   * Never send it together with `markup`. Only some providers take it: fal
   * `gpt-image-2.5`, `gpt-image-2.6` and `nano-banana-3`. Other providers
   * refuse the request.
   *
   * @example
   * ```ts
   * const request: ImageRequest = {
   *   prompt: "Replace the glass with a coffee cup.",
   *   model: "gpt-image-2.5",
   *   refs: [keyframe],
   *   mask: { path: "fix/F04.mask.png", mimeType: "image/png", hash: "sha256:cd34" }
   * };
   * ```
   */
  mask?: ImageFile;
  /** Pass-through provider params. */
  params?: Record<string, unknown>;
};

/**
 * One image of a group: its bytes and MIME type.
 *
 * @example
 * ```ts
 * const output: ImageOutput = { image: new Uint8Array(), mimeType: "image/jpeg" };
 * ```
 */
export type ImageOutput = {
  /** The image bytes. */
  image: Uint8Array;
  /** MIME type of `image` (e.g. "image/jpeg"). */
  mimeType: string;
};

/**
 * The result of one image generation: raw image bytes plus enough metadata
 * to journal cost and identity without ever re-deriving them. A group
 * (several consistent images from one call) also lists every image in
 * `images`; `image` stays the first.
 *
 * @example
 * ```ts
 * const result: ImageResult = { image: new Uint8Array(), mimeType: "image/png", costUsd: 0.04 };
 * ```
 */
export type ImageResult = {
  /** The generated image bytes. */
  image: Uint8Array;
  /** MIME type of `image` (e.g. "image/png", "image/webp"). */
  mimeType: string;
  /** Every image of a group, in order. `images[0]` is `image`. Absent for a single image. */
  images?: ImageOutput[];
  /** Actual cost of this generation, in US dollars. */
  costUsd: number;
  /** Metadata only, never a payload echo (e.g. model, seed, width, height). */
  meta?: Record<string, unknown>;
};

/**
 * The capability contract an image provider plugin implements and registers
 * with the registry under the "image" task. Owned by this plugin — see
 * spec/14 and `README.md`.
 *
 * @example
 * ```ts
 * const handler: ImageHandler = {
 *   estimate: () => ({ usd: 0.04 }),
 *   execute: async () => ({ image: new Uint8Array(), mimeType: "image/png", costUsd: 0.04 })
 * };
 * ```
 */
export type ImageHandler = {
  /**
   * Estimates the cost of `request` without executing it — used by the
   * runner's budget gate and by `app.image.estimate()`.
   *
   * @param request - The request to estimate.
   * @returns The estimated cost in US dollars.
   * @throws {TerminalProviderError} When `execute` would refuse the request before any I/O, such as a provider that does not take `input.markup` or `input.mask`.
   * @example
   * ```ts
   * handler.estimate({ prompt: "a cat" }); // => { usd: 0.04 }
   * ```
   */
  estimate(request: ImageRequest): { usd: number };
  /**
   * Executes `request`, returning the generated image and its actual cost.
   *
   * @param request - The request to execute.
   * @param opts - Execution options.
   * @param opts.signal - Abort signal for cancelling the in-flight request.
   * @returns The generation result.
   * @throws {TerminalProviderError} A request the provider refuses before any I/O (a provider that does not take `input.markup` or `input.mask` throws this or an `Error`), or a failure that retrying cannot fix.
   * @throws {Error} A failure the runner may retry, such as a rate limit or a server error.
   * @example
   * ```ts
   * await handler.execute({ prompt: "a cat" }, {});
   * ```
   */
  execute(request: ImageRequest, opts: { signal?: AbortSignal }): Promise<ImageResult>;
};
