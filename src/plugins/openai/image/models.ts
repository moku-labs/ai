/**
 * @file openai image models — the one GPT Image model the key sees, its
 * short alias, and the size each supported aspect ratio is sent as at each
 * resolution.
 */
import { TerminalProviderError } from "../errors";

/** HTTP status of a request this plugin refuses before any I/O. */
export const BAD_REQUEST = 400;

/** The id sent to OpenAI, and the default model. Checked 2026-12-09: the only GPT Image model the key sees. */
export const IMAGE_MODEL_ID = "gpt-image-2.6-sunburst";

/** The model names a request may carry, by the id each is sent as. */
const MODEL_IDS: ReadonlyMap<string, string> = new Map([
  ["gpt-image-2.6", IMAGE_MODEL_ID],
  [IMAGE_MODEL_ID, IMAGE_MODEL_ID]
]);

/**
 * Size sent per aspect ratio at resolution 1080, copied from fal's GPT Image
 * 2.6 table. The caller makes a markup the same size as `refs[0]`.
 */
export const IMAGE_SIZES: ReadonlyMap<string, string> = new Map([
  ["9:16", "1088x1920"],
  ["16:9", "1920x1088"],
  ["1:1", "1088x1088"],
  ["3:4", "1440x1920"],
  ["4:3", "1920x1440"]
]);

/**
 * Size sent per aspect ratio at resolution 2K, copied from fal's GPT Image
 * 2.6 table (`GPT_2K_SIZES`). Not verified by a paid call on the direct API.
 */
export const IMAGE_2K_SIZES: ReadonlyMap<string, string> = new Map([
  ["9:16", "1152x2048"],
  ["16:9", "2048x1152"],
  ["1:1", "2048x2048"],
  ["3:4", "1536x2048"],
  ["4:3", "2048x1536"]
]);

/**
 * The size table of each accepted `params.resolution`, as fal's GPT Image
 * 2.6 row maps it: `2K` has its own sizes; `1080`, `1K` and `4K` send the
 * 1080 sizes (fal ignores `1K` and `4K` for GPT Image). A number is read as
 * its text, so `1080` works too.
 */
export const IMAGE_SIZES_BY_RESOLUTION: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
  ["1080", IMAGE_SIZES],
  ["2K", IMAGE_2K_SIZES],
  ["1K", IMAGE_SIZES],
  ["4K", IMAGE_SIZES]
]);

/** The aspect used when a request has none (the image contract's rule). */
export const DEFAULT_IMAGE_ASPECT = "9:16";

/**
 * Resolves the model of a request to the id OpenAI is sent.
 *
 * @param model - The request's model, if any.
 * @returns The sent model id: `gpt-image-2.6-sunburst`.
 * @throws {TerminalProviderError} A 400 for a model this plugin does not send.
 * @example
 * ```ts
 * resolveImageModel("gpt-image-2.6"); // => "gpt-image-2.6-sunburst"
 * ```
 */
export function resolveImageModel(model: string | undefined): string {
  if (model === undefined) return IMAGE_MODEL_ID;
  const id = MODEL_IDS.get(model);
  if (id === undefined) {
    throw new TerminalProviderError(
      `[ai] openai image model "${model}" is not supported.\n  Use one of: gpt-image-2.6.`,
      BAD_REQUEST
    );
  }
  return id;
}
