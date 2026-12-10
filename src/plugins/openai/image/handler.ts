/**
 * @file openai image handler — implements the image task-owned contract over
 * the Images API: refs go to `images.edit` (multipart) with an optional
 * markup, a prompt alone to `images.generate`. The request is checked offline
 * (`request.ts`), files are read only after every refusal, and the journal
 * gets the real cost from the answer's `usage`.
 */
import type { ImageHandler, ImageRequest, ImageResult } from "../../image/contract";
import { redactedFailureOf, requestImage, toUploadable } from "../client";
import { estimateImageUsd, imageCostUsd, imagePriceOf, imageTokensOf } from "../prices";
import type { OpenaiContext, OpenaiImageCall, OpenaiImageResult } from "../types";
import type { ImageRequestPlan } from "./request";
import { assertResolvedFiles, buildImageRequest } from "./request";

/** The MIME type of each output format the request can name; png when it names none. */
const MIME_TYPES: ReadonlyMap<string, string> = new Map([
  ["jpeg", "image/jpeg"],
  ["webp", "image/webp"]
]);

/**
 * Reads the plan's files and builds the call: an edit with its `image` files
 * and optional markup, or a generation from the fields alone.
 *
 * @param plan - The plan, files resolved.
 * @returns The endpoint and its body.
 */
async function buildCall(plan: ImageRequestPlan): Promise<OpenaiImageCall> {
  if (plan.endpoint === "generations") return { endpoint: "generations", body: plan.fields };

  const image = await Promise.all(plan.refs.map(ref => toUploadable(ref)));
  return {
    endpoint: "edits",
    body: {
      ...plan.fields,
      image,
      ...(plan.markup === undefined ? {} : { markup: await toUploadable(plan.markup) })
    }
  };
}

/**
 * The bytes of the answer's first image.
 *
 * @param answer - The Images API answer.
 * @returns The decoded image.
 * @throws {Error} When the answer has no `data[0].b64_json`.
 */
function imageBytesOf(answer: OpenaiImageResult): Uint8Array {
  const encoded = answer.data?.[0]?.b64_json;
  if (encoded === undefined) {
    throw new Error("[ai] OpenAI returned no image.\n  Expected data[0].b64_json in the response.");
  }
  return Uint8Array.from(Buffer.from(encoded, "base64"));
}

/**
 * Creates the OpenAI image handler. `estimate` is a fixed upper bound by
 * quality, offline and without a key. `execute` checks the request before any
 * I/O, reads the files, calls `images.edit` or `images.generate` with
 * `config.imageTimeoutMs`, and costs the answer from its `usage` (the
 * estimate, with one `openai:image:no-usage` log per model, when it has none).
 *
 * @param ctx - Plugin context (config + state + env + log).
 * @returns The image handler for the "openai" provider.
 */
export function createImageHandler(ctx: OpenaiContext): ImageHandler {
  const reportedNoUsage = new Set<string>();

  // The real cost from usage; the estimate when the answer has none, logged once per model.
  const costOf = (fields: ImageRequestPlan["fields"], answer: OpenaiImageResult): number => {
    if (answer.usage !== undefined) {
      return imageCostUsd(imagePriceOf(ctx, fields.model), answer.usage);
    }
    if (!reportedNoUsage.has(fields.model)) {
      reportedNoUsage.add(fields.model);
      ctx.log.warn("openai:image:no-usage", { model: fields.model });
    }
    return estimateImageUsd(ctx, fields.model, fields.quality);
  };

  return {
    /**
     * Offline, no key; refs and markup may still be unresolved (the runner estimates that form).
     *
     * @param request - The image request.
     * @returns The upper-bound cost.
     */
    estimate(request: ImageRequest): { usd: number } {
      const { fields } = buildImageRequest(request);
      return { usd: estimateImageUsd(ctx, fields.model, fields.quality) };
    },
    /**
     * Terminal: 400, 401, 403, 408 (may be billed, not retried). Retryable: 429, 5xx, flagged moderation, no image.
     *
     * @param request - The image request.
     * @param opts - Execution options.
     * @param opts.signal - Optional abort signal.
     * @returns The image, its cost and redacted metadata.
     */
    async execute(request: ImageRequest, opts: { signal?: AbortSignal }): Promise<ImageResult> {
      // A bad request, then an unresolved file, are refused before the key or a file is read.
      const plan = buildImageRequest(request);
      assertResolvedFiles(plan);
      const { fields } = plan;

      try {
        const answer = await requestImage(ctx, await buildCall(plan), opts.signal);
        const image = imageBytesOf(answer);
        const costUsd = costOf(fields, answer);

        // Redacted diagnostics only: never the prompt.
        ctx.log.info("openai:image:done", {
          model: fields.model,
          endpoint: plan.endpoint,
          costUsd,
          bytes: image.length
        });
        return {
          image,
          mimeType: MIME_TYPES.get(fields.output_format ?? "") ?? "image/png",
          costUsd,
          meta: {
            model: fields.model,
            endpoint: plan.endpoint,
            size: fields.size,
            quality: fields.quality,
            ...(answer.usage === undefined ? {} : { usage: imageTokensOf(answer.usage) })
          }
        };
      } catch (error) {
        ctx.log.warn("openai:image:failed", redactedFailureOf(error));
        throw error;
      }
    }
  };
}
