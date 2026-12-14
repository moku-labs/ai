/**
 * @file openai image request mapping — checks an `ImageRequest` and plans the
 * call, without I/O: which endpoint, every body field except the files, and
 * the files to read. Every refusal is a terminal 400 thrown before a key or a
 * file is read, so `estimate` and `execute` refuse the same requests.
 */
import type { ImageFile, ImageRequest } from "../../image/contract";
import { TerminalProviderError } from "../errors";
import type { OpenaiImageGenerateBody } from "../types";
import {
  BAD_REQUEST,
  DEFAULT_IMAGE_ASPECT,
  IMAGE_SIZES_BY_RESOLUTION,
  resolveImageModel
} from "./models";

/**
 * The checked request, before any file is read. In `estimate` the files may
 * still be `$ref` / `$file` objects: only their count and presence are read.
 *
 */
export type ImageRequestPlan = {
  /** `edits` (multipart) with refs, `generations` (JSON) without. */
  endpoint: "edits" | "generations";
  /** Every body field except the files. */
  fields: OpenaiImageGenerateBody & { input_fidelity?: "high" | "low" };
  /** The refs, in order. Empty for `generations`. */
  refs: readonly ImageFile[];
  /** The markup file, edits only. */
  markup?: ImageFile;
};

/** The resolution used when `params.resolution` is absent. */
const DEFAULT_RESOLUTION = "1080";

/** OpenAI takes at most this many images in one edit. */
const MAX_REFS = 16;

/** Accepted values of the enumerated params, in the order the refusals list them. */
const QUALITIES = ["low", "medium", "high", "xhigh", "max", "auto"] as const;
const OUTPUT_FORMATS = ["png", "jpeg", "webp"] as const;
const COMPLEXITIES = ["low", "medium", "high"] as const;
const BACKGROUNDS = ["transparent", "opaque", "auto"] as const;
const MODERATIONS = ["low", "auto"] as const;
const INPUT_FIDELITIES = ["high", "low"] as const;

/**
 * Builds a refusal: a terminal 400.
 *
 * @param message - The two-line message.
 * @returns The error to throw.
 */
function refusal(message: string): TerminalProviderError {
  return new TerminalProviderError(message, BAD_REQUEST);
}

/**
 * A param value as the refusal message shows it.
 *
 * @param value - The value from the build file.
 * @returns The text.
 * @example
 * ```ts
 * shown("ultra"); // => "ultra"
 * ```
 */
function shown(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * Reads an enumerated param: absent stays absent, any value outside
 * `allowed` is refused.
 *
 * @param name - The param's name, as the build file writes it.
 * @param value - The param's value.
 * @param allowed - The accepted values.
 * @returns The accepted value, or undefined when absent.
 * @throws {TerminalProviderError} A 400 for a value outside `allowed`.
 * @example
 * ```ts
 * enumParameter("quality", "high", ["low", "high"]); // => "high"
 * ```
 */
function enumParameter<T extends string>(
  name: string,
  value: unknown,
  allowed: readonly T[]
): T | undefined {
  if (value === undefined) return undefined;
  const found = allowed.find(candidate => candidate === value);
  if (found === undefined) {
    throw refusal(
      `[ai] openai image does not support ${name} "${shown(value)}".\n  Use one of: ${allowed.join(", ")}.`
    );
  }
  return found;
}

/**
 * Refuses the edit-file combinations OpenAI cannot take: markup with mask,
 * either without a ref to edit, and any mask (OpenAI reads a mask by
 * transparency, the contract's mask is white and black).
 *
 * @param request - The image request.
 * @throws {TerminalProviderError} A 400, refusals 1 to 3 in this order.
 */
function checkEditFiles(request: ImageRequest): void {
  if (request.markup !== undefined && request.mask !== undefined) {
    throw refusal(
      "[ai] openai image takes input.markup or input.mask, not both.\n  Remove one of them."
    );
  }

  const kind = request.markup === undefined ? "mask" : "markup";
  const hasFile = request.markup !== undefined || request.mask !== undefined;
  const hasFileWithoutReference = hasFile && (request.refs?.length ?? 0) === 0;
  if (hasFileWithoutReference) {
    throw refusal(
      `[ai] openai image input.${kind} edits input.refs[0], but there are no refs.\n  Add the image to edit as the first ref.`
    );
  }

  if (request.mask !== undefined) {
    throw refusal(
      '[ai] openai image does not take input.mask.\n  Use input.markup, or provider "fal" with model "gpt-image-2.6" for a mask.'
    );
  }
}

/**
 * The size sent: the aspect's size in the table of the resolution. The
 * resolutions and sizes are fal's GPT Image 2.6 row, so a build file moves
 * from fal to openai without a change.
 *
 * @param aspect - The request's aspect, if any.
 * @param resolution - `params.resolution`: `"1080"` (or `1080`), `"2K"`, `"1K"`, `"4K"` or absent.
 * @returns `<width>x<height>`.
 * @throws {TerminalProviderError} A 400 for a resolution or an aspect outside the tables.
 * @example
 * ```ts
 * sizeOf("16:9", "1080"); // => "1920x1088"
 * sizeOf("9:16", "2K"); // => "1152x2048"
 * ```
 */
function sizeOf(aspect: string | undefined, resolution: unknown): string {
  const resolutionText = resolution === undefined ? DEFAULT_RESOLUTION : shown(resolution);
  const sizes = IMAGE_SIZES_BY_RESOLUTION.get(resolutionText);
  if (sizes === undefined) {
    const accepted = [...IMAGE_SIZES_BY_RESOLUTION.keys()].join(", ");
    throw refusal(
      `[ai] openai image does not support resolution "${resolutionText}".\n  Use one of: ${accepted}, or leave it out.`
    );
  }

  const size = sizes.get(aspect ?? DEFAULT_IMAGE_ASPECT);
  if (size === undefined) {
    throw refusal(
      `[ai] openai image does not support aspect "${aspect}".\n  Use one of: ${[...sizes.keys()].join(", ")}.`
    );
  }
  return size;
}

/**
 * The prompt as sent: the negative prompt appended as an `Avoid:` line (the
 * fal rule, copied: provider plugins never import each other).
 *
 * @param prompt - What to draw.
 * @param negative - What to avoid, if anything.
 * @returns The prompt text.
 * @example
 * ```ts
 * promptWithNegative("a bar", "blur"); // => "a bar\n\nAvoid: blur"
 * ```
 */
function promptWithNegative(prompt: string, negative: string | undefined): string {
  return negative === undefined || negative === "" ? prompt : `${prompt}\n\nAvoid: ${negative}`;
}

/**
 * Every body field except the files: the model, prompt, size and one image,
 * quality (medium unless set), and each optional param only when the build
 * file sets it. Params this plugin does not map are never sent.
 *
 * @param request - The image request.
 * @returns The fields.
 * @throws {TerminalProviderError} A 400 for a bad aspect, resolution, model or param value.
 */
function buildFields(request: ImageRequest): ImageRequestPlan["fields"] {
  const params = request.params ?? {};
  const model = resolveImageModel(request.model);
  const size = sizeOf(request.aspect, params.resolution);
  const quality = enumParameter("quality", params.quality, QUALITIES) ?? "medium";
  const outputFormat = enumParameter("output_format", params.output_format, OUTPUT_FORMATS);
  const complexity = enumParameter("complexity", params.complexity, COMPLEXITIES);
  const background = enumParameter("background", params.background, BACKGROUNDS);
  const moderation = enumParameter("moderation", params.moderation, MODERATIONS);
  const fidelity = enumParameter("input_fidelity", params.input_fidelity, INPUT_FIDELITIES);

  // A generation has no image to match, so input_fidelity is an edit field.
  const hasReferences = (request.refs?.length ?? 0) > 0;
  const sendsFidelity = fidelity !== undefined && hasReferences;
  return {
    model,
    prompt: promptWithNegative(request.prompt, request.negative),
    size,
    n: 1,
    quality,
    ...(outputFormat === undefined ? {} : { output_format: outputFormat }),
    ...(complexity === undefined ? {} : { complexity }),
    ...(background === undefined ? {} : { background }),
    ...(moderation === undefined ? {} : { moderation }),
    ...(sendsFidelity ? { input_fidelity: fidelity } : {})
  };
}

/**
 * Checks `request` and plans the call, without I/O: the model, the number of
 * refs, the edit files, the aspect, the resolution and every param. Refs and
 * markup may still be unresolved `$ref` / `$file` objects; only their count
 * and presence are read here.
 *
 * @param request - The image request.
 * @returns The plan.
 * @throws {TerminalProviderError} A 400 for a request OpenAI cannot take.
 */
export function buildImageRequest(request: ImageRequest): ImageRequestPlan {
  const references = request.refs ?? [];
  if (references.length > MAX_REFS) {
    throw refusal(
      `[ai] openai image takes at most ${MAX_REFS} refs, got ${references.length}.\n  Remove refs until ${MAX_REFS} are left.`
    );
  }

  checkEditFiles(request);
  return {
    endpoint: references.length > 0 ? "edits" : "generations",
    fields: buildFields(request),
    refs: references,
    ...(request.markup === undefined ? {} : { markup: request.markup })
  };
}

/**
 * Whether a value is a resolved local file rather than a `$ref` / `$file`.
 *
 * @param value - A ref or the markup of a request.
 * @returns True for `{ path, mimeType, hash }`.
 * @example
 * ```ts
 * isResolvedFile({ $file: "fix.png" }); // => false
 * ```
 */
function isResolvedFile(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  return ["path", "mimeType", "hash"].every(key => typeof Reflect.get(value, key) === "string");
}

/**
 * Refuses a plan whose refs or markup the runner has not resolved. `estimate`
 * accepts the unresolved form; `execute` cannot read it.
 *
 * @param plan - The plan of `execute`.
 * @throws {TerminalProviderError} A 400 for an unresolved ref or markup.
 */
export function assertResolvedFiles(plan: ImageRequestPlan): void {
  const files = plan.markup === undefined ? plan.refs : [...plan.refs, plan.markup];
  if (!files.every(file => isResolvedFile(file))) {
    throw refusal(
      "[ai] openai image got an unresolved reference.\n  Run the item through app.runner, or pass { path, mimeType, hash } files."
    );
  }
}
