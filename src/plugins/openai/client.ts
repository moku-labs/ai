/**
 * @file openai lazy SDK client factory + SDK request/error boundary. Owns
 * client construction/caching, the missing-key error, per-request signal
 * passthrough, and mapping caught SDK errors onto this plugin's
 * `RetryableProviderError` / `TerminalProviderError` / `FlaggedProviderError`
 * taxonomy (`src/plugins/runner/retry.ts` `classifyError` reads the hint
 * fields those classes carry).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import OpenAI, {
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
  RateLimitError,
  toFile
} from "openai";
import { PromptGenUnavailableError } from "../promptGen/contract";
import { FlaggedProviderError, RetryableProviderError, TerminalProviderError } from "./errors";
import type {
  OpenaiCallOptions,
  OpenaiChatCompletion,
  OpenaiChatRequestBody,
  OpenaiClient,
  OpenaiContext,
  OpenaiImageCall,
  OpenaiImageEditBody,
  OpenaiImageGenerateBody,
  OpenaiImageResult,
  OpenaiResponse,
  OpenaiResponsesRequestBody,
  OpenaiSpeechRequestBody,
  OpenaiSpeechResult,
  OpenaiUploadable,
  OpenaiWatchRequestBody
} from "./types";

/**
 * The SDK retries 5xx/429/timeout requests internally by default. This
 * plugin surfaces those failures to the runner instead, which owns retry
 * timing/backoff/jitter (`src/plugins/runner/retry.ts`) — so the SDK's own
 * retry loop is disabled to avoid double-retrying the same failure.
 */
const SDK_MAX_RETRIES = 0;

/**
 * fetch options that turn off Bun's socket idle timer
 * (`BUN_CONFIG_HTTP_IDLE_TIMEOUT`, about 5 min): a model that reasons for
 * minutes sends no byte, and only the configured timeout or the caller may
 * end the call. Node ignores the field.
 */
const BUN_NO_IDLE_TIMEOUT: { timeout: false } = { timeout: false };

/** Lowest HTTP status that counts as a server error. */
const MIN_SERVER_ERROR = 500;

/** HTTP status of a request timeout, the status of an image or watch call that timed out. */
const REQUEST_TIMEOUT = 408;

/** HTTP status of a missing payment, the status of a watch call refused for credit or a spend limit. */
const PAYMENT_REQUIRED = 402;

/** Codes of a 429 that stays: no credit, or a spend or usage limit. Sent again it fails again. */
const BILLING_CODES: ReadonlySet<string> = new Set([
  "insufficient_quota",
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "api_key_spend_limit_exceeded",
  "organization_usage_limit_exceeded"
]);

/** Milliseconds per second, for a Retry-After in seconds. */
const MS_PER_SECOND = 1000;

/** The image quality the SDK's types name; they stop at `high`. */
type SdkImageQuality = "low" | "medium" | "high" | "auto";

/**
 * The image body as the SDK's types take it. `xhigh` and `max` (fal's names)
 * are not in the SDK's quality enum; the SDK sends the value as it is, so
 * only the type is widened here.
 *
 * @param body - The generate or edit body.
 * @returns The same body, typed for the SDK.
 * @example
 * ```ts
 * sdkImageBody({ model: "m", prompt: "p", size: "1152x2048", n: 1, quality: "xhigh" }).quality; // => "xhigh"
 * ```
 */
function sdkImageBody<T extends OpenaiImageGenerateBody>(
  body: T
): Omit<T, "quality"> & { quality: SdkImageQuality } {
  return { ...body, quality: body.quality as SdkImageQuality };
}

/**
 * Creates the OpenAI SDK client lazily (constructed on first use, not at
 * init). A thin, structurally-typed wrapper around the real SDK client: each
 * method forwards to the real SDK call with our own request/response types,
 * so overload resolution on the real client picks the correct (non-streaming)
 * signature and the return value structurally satisfies {@link OpenaiClient}.
 *
 * @param options - API key, optional base URL, and request timeout.
 * @param options.apiKey - API key read via ctx.env.
 * @param options.baseUrl - Optional API base URL override.
 * @param options.timeoutMs - Request timeout, ms.
 * @returns The structurally-typed OpenAI client.
 * @example
 * ```ts
 * const client = createOpenaiClient({ apiKey, timeoutMs: 60_000 });
 * ```
 */
export function createOpenaiClient(options: {
  apiKey: string;
  baseUrl?: string;
  timeoutMs: number;
}): OpenaiClient {
  const raw = new OpenAI({
    apiKey: options.apiKey,
    timeout: options.timeoutMs,
    maxRetries: SDK_MAX_RETRIES,
    fetchOptions: BUN_NO_IDLE_TIMEOUT,
    ...(options.baseUrl === undefined ? {} : { baseURL: options.baseUrl })
  });
  return {
    audio: {
      speech: {
        /**
         * Synthesizes speech via the real SDK client, forwarding our own
         * request/options types so overload resolution on the real client
         * picks the non-streaming signature.
         *
         * @param params - The tts request body.
         * @param callOptions - Per-request options (abort signal).
         * @returns The synthesized audio response.
         */
        create: (
          params: OpenaiSpeechRequestBody,
          callOptions?: OpenaiCallOptions
        ): Promise<OpenaiSpeechResult> => raw.audio.speech.create(params, callOptions)
      }
    },
    chat: {
      completions: {
        /**
         * Generates a chat completion via the real SDK client, forwarding
         * our own request/options types so overload resolution on the real
         * client picks the non-streaming signature.
         *
         * @param params - The chat completion request body.
         * @param callOptions - Per-request options (abort signal).
         * @returns The generated completion.
         */
        create: (
          params: OpenaiChatRequestBody,
          callOptions?: OpenaiCallOptions
        ): Promise<OpenaiChatCompletion> => raw.chat.completions.create(params, callOptions)
      }
    },
    responses: {
      /**
       * Generates a model response via the real SDK client (Responses API),
       * forwarding our own request/options types so overload resolution on
       * the real client picks the non-streaming signature. A watch body is
       * sent as it is: the SDK's types have no `video_read` yet.
       *
       * @param params - The Responses request body.
       * @param callOptions - Per-request options (abort signal, timeout).
       * @returns The answer.
       */
      create: (
        params: OpenaiResponsesRequestBody | OpenaiWatchRequestBody,
        callOptions?: OpenaiCallOptions
      ): Promise<OpenaiResponse> =>
        raw.responses.create(params as OpenaiResponsesRequestBody, callOptions)
    },
    images: {
      /**
       * Edits an image via the real SDK client (multipart). The body's extra
       * keys (`markup`, `complexity`) are forwarded: the SDK sends every key.
       *
       * @param params - The edit body, files included.
       * @param callOptions - Per-request options (abort signal, timeout).
       * @returns The answer.
       */
      edit: (
        params: OpenaiImageEditBody,
        callOptions?: OpenaiCallOptions
      ): Promise<OpenaiImageResult> => raw.images.edit(sdkImageBody(params), callOptions),
      /**
       * Generates an image via the real SDK client (JSON).
       *
       * @param params - The generate body.
       * @param callOptions - Per-request options (abort signal, timeout).
       * @returns The answer.
       */
      generate: (
        params: OpenaiImageGenerateBody,
        callOptions?: OpenaiCallOptions
      ): Promise<OpenaiImageResult> => raw.images.generate(sdkImageBody(params), callOptions)
    }
  };
}

/**
 * Builds the pinned two-line "API key not set" error.
 *
 * @param envKey - The configured env var name that holds the API key.
 * @returns A two-line `Error` in the exact `[ai] <VAR> is not set.` format.
 * @example
 * ```ts
 * throw missingApiKeyError("OPENAI_API_KEY");
 * ```
 */
export function missingApiKeyError(envKey: string): Error {
  return new Error(
    `[ai] ${envKey} is not set.\n  Export it or set config.apiKeyEnv to the variable that holds your key.`
  );
}

/**
 * Resolves the SDK client for `ctx`: returns the cached client when already
 * constructed, otherwise reads the API key via `ctx.env` (throwing the
 * pinned missing-key error when absent) and lazily constructs + caches one.
 * No key is required until this is called — `info()`/`estimate()` never call it.
 *
 * @param ctx - The openai plugin context.
 * @returns The resolved SDK client.
 * @throws {Error} When `config.apiKeyEnv` is unset in the environment.
 */
export function getOpenaiClient(ctx: OpenaiContext): OpenaiClient {
  if (ctx.state.client !== null) return ctx.state.client;
  const apiKey = ctx.env.get(ctx.config.apiKeyEnv);
  if (apiKey === undefined) throw missingApiKeyError(ctx.config.apiKeyEnv);
  const client = createOpenaiClient({
    apiKey,
    timeoutMs: ctx.config.timeoutMs,
    ...(ctx.config.baseUrl === undefined ? {} : { baseUrl: ctx.config.baseUrl })
  });
  ctx.state.client = client;
  return client;
}

/**
 * Builds the per-request call options forwarded to the SDK, omitting
 * `signal` entirely rather than setting it to `undefined` (required under
 * `exactOptionalPropertyTypes`).
 *
 * @param signal - The caller-supplied abort signal, if any.
 * @returns The options object to forward to an {@link OpenaiClient} call.
 * @example
 * ```ts
 * toOpenaiCallOptions(undefined); // {}
 * ```
 */
export function toOpenaiCallOptions(signal: AbortSignal | undefined): OpenaiCallOptions {
  return signal === undefined ? {} : { signal };
}

/**
 * Whether a caught SDK error represents a content-policy rejection/refusal
 * — detected from the OpenAI error body's `code`/`type` fields (e.g.
 * `content_policy_violation`).
 *
 * @param error - The caught error.
 * @returns True when `error` is an `APIError` carrying a content-policy marker.
 */
function isContentPolicyError(error: unknown): boolean {
  if (!(error instanceof APIError)) return false;
  const marker = `${error.code ?? ""} ${error.type ?? ""}`.toLowerCase();
  return (
    marker.includes("content_policy") ||
    marker.includes("content_filter") ||
    marker.includes("moderation")
  );
}

/**
 * Reads a provider `Retry-After` header off a rate-limit error's headers
 * and converts it to milliseconds. Handles both header forms: a delay in
 * seconds, or an HTTP-date (converted to a delay from now) — proxies and
 * OpenAI-compatible endpoints (`config.baseUrl`) may emit either.
 *
 * @param headers - The response headers from a `RateLimitError`.
 * @returns The delay in ms, or undefined when no valid header is present.
 * @example
 * ```ts
 * retryAfterMsFromHeaders(new Headers({ "retry-after": "2" })); // 2000
 * ```
 */
function retryAfterMsFromHeaders(headers: Headers): number | undefined {
  const raw = headers.get("retry-after");
  if (raw === null) return undefined;

  // Numeric form: a delay in seconds.
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return seconds * MS_PER_SECOND;

  // HTTP-date form: an absolute time — convert to a delay from now.
  const dateMs = Date.parse(raw);
  return Number.isNaN(dateMs) ? undefined : Math.max(0, dateMs - Date.now());
}

/**
 * Classifies a caught OpenAI SDK error into this plugin's provider error
 * taxonomy — `RetryableProviderError` (5xx/429/timeout/network),
 * `TerminalProviderError` (other 4xx), or `FlaggedProviderError`
 * (content-policy) — with the runner's `ProviderErrorHint` fields set so
 * `src/plugins/runner/retry.ts` `classifyError` lands each throw in the
 * right taxonomy row. Never echoes the caught error's own message (which
 * may embed request/response text) — every returned message is a fixed,
 * redacted string.
 *
 * @param error - The error caught from an {@link OpenaiClient} call.
 * @returns The classified provider error to throw.
 * @example
 * ```ts
 * classifyOpenaiError(new APIConnectionTimeoutError()); // RetryableProviderError { kind: "timeout" }
 * ```
 */
export function classifyOpenaiError(error: unknown): Error {
  const status = error instanceof APIError ? error.status : undefined;

  // A caller-initiated abort is the runner's deliberate clean pause, not a
  // provider failure — return it unchanged so it is never classified as
  // retryable (which would penalize the circuit breaker and burn an attempt).
  if (error instanceof APIUserAbortError) return error;

  // A request timeout is retryable.
  if (error instanceof APIConnectionTimeoutError) {
    return new RetryableProviderError("[ai] OpenAI request timed out.", { kind: "timeout" });
  }

  // A content-policy rejection is flagged, never retried.
  if (isContentPolicyError(error)) {
    return new FlaggedProviderError("[ai] OpenAI declined the request (content policy).");
  }

  // A rate limit is retryable, with the provider's Retry-After when present.
  if (error instanceof RateLimitError) {
    const retryAfterMs = retryAfterMsFromHeaders(error.headers);
    return new RetryableProviderError(
      "[ai] OpenAI rate limited the request.",
      retryAfterMs === undefined ? { status: 429 } : { status: 429, retryAfterMs }
    );
  }

  // A server error is retryable.
  if (typeof status === "number" && status >= MIN_SERVER_ERROR) {
    return new RetryableProviderError(`[ai] OpenAI returned a server error (${status}).`, {
      status
    });
  }

  // Any other HTTP status is a terminal rejection.
  if (typeof status === "number") {
    return new TerminalProviderError(`[ai] OpenAI rejected the request (${status}).`, status);
  }

  // No status at all: a network failure, retryable.
  return new RetryableProviderError("[ai] OpenAI request failed (network error).", {
    kind: "network"
  });
}

/**
 * Redacted, loggable fields of a thrown provider error: error class plus
 * status/kind only — never the original error message (which may embed
 * request/response text). The redaction rule (spec/11).
 *
 * @example
 * ```ts
 * const failure: RedactedFailure = { errorType: "retryable", status: 503 };
 * ```
 */
export type RedactedFailure = {
  /** The error class: "retryable", "terminal", "flagged", "unavailable" or "unknown". */
  errorType: string;
  /** The HTTP status, when the error carries one. */
  status?: number | undefined;
  /** The failure kind (e.g. "timeout", "network") or the unavailable reason, when the error has one. */
  kind?: string | undefined;
};

/**
 * Extracts redacted fields from a thrown error for `ctx.log` — shared by
 * all three handler submodules through the plugin root.
 *
 * @param error - The thrown error.
 * @returns The redacted fields to pass to `ctx.log`.
 * @example
 * ```ts
 * redactedFailureOf(new TerminalProviderError("[ai] x.", 400)); // { errorType: "terminal", status: 400 }
 * ```
 */
export function redactedFailureOf(error: unknown): RedactedFailure {
  if (error instanceof RetryableProviderError) {
    return { errorType: "retryable", status: error.status, kind: error.kind };
  }
  if (error instanceof TerminalProviderError) {
    return { errorType: "terminal", status: error.status };
  }
  if (error instanceof FlaggedProviderError) {
    return { errorType: "flagged", kind: error.kind };
  }
  if (error instanceof PromptGenUnavailableError) {
    return { errorType: "unavailable", kind: error.reason };
  }
  return { errorType: "unknown" };
}

/**
 * Resolves the SDK client and requests a chat completion, mapping any
 * thrown SDK error onto this plugin's provider error taxonomy. In-band
 * outcomes (missing choices, model refusal) are the caller's concern — this
 * only handles the SDK request/transport boundary.
 *
 * @param ctx - The openai plugin context.
 * @param params - The chat completion request body.
 * @param signal - The caller-supplied abort signal, if any.
 * @returns The chat completion response.
 * @throws {Error} When the API key is unset, or the request fails.
 */
export async function requestChatCompletion(
  ctx: OpenaiContext,
  params: OpenaiChatRequestBody,
  signal: AbortSignal | undefined
): Promise<OpenaiChatCompletion> {
  const client = getOpenaiClient(ctx);
  try {
    return await client.chat.completions.create(params, toOpenaiCallOptions(signal));
  } catch (error) {
    // Caller-initiated abort propagates unchanged (clean-pause contract).
    if (signal?.aborted) throw error;
    throw classifyOpenaiError(error);
  }
}

/**
 * Resolves the SDK client and requests speech synthesis, mapping any
 * thrown SDK error onto this plugin's provider error taxonomy.
 *
 * @param ctx - The openai plugin context.
 * @param params - The tts request body.
 * @param signal - The caller-supplied abort signal, if any.
 * @returns The synthesized speech response.
 * @throws {Error} When the API key is unset, or the request fails.
 */
export async function requestSpeech(
  ctx: OpenaiContext,
  params: OpenaiSpeechRequestBody,
  signal: AbortSignal | undefined
): Promise<OpenaiSpeechResult> {
  const client = getOpenaiClient(ctx);
  try {
    return await client.audio.speech.create(params, toOpenaiCallOptions(signal));
  } catch (error) {
    // Caller-initiated abort propagates unchanged (clean-pause contract).
    if (signal?.aborted) throw error;
    throw classifyOpenaiError(error);
  }
}

/**
 * Resolves the SDK client and requests a model response (Responses API) with
 * the prompt-gen timeout, `config.promptGenTimeoutMs`, on this one request:
 * the cached client keeps `timeoutMs` for tts and translate. Any thrown SDK
 * error is mapped onto this plugin's provider error taxonomy.
 *
 * @param ctx - The openai plugin context.
 * @param params - The Responses request body.
 * @param signal - The caller-supplied abort signal, if any.
 * @returns The answer.
 * @throws {Error} When the API key is unset, or the request fails.
 */
export async function requestResponse(
  ctx: OpenaiContext,
  params: OpenaiResponsesRequestBody,
  signal: AbortSignal | undefined
): Promise<OpenaiResponse> {
  const client = getOpenaiClient(ctx);
  const options = { ...toOpenaiCallOptions(signal), timeout: ctx.config.promptGenTimeoutMs };
  try {
    return await client.responses.create(params, options);
  } catch (error) {
    // Caller-initiated abort propagates unchanged (clean-pause contract).
    if (signal?.aborted) throw error;
    throw classifyOpenaiError(error);
  }
}

/**
 * The billing code of a refused call, read from the error's `code` and `type`.
 *
 * @param error - The caught error.
 * @returns The code, or undefined for any other error.
 */
function billingCodeOf(error: unknown): string | undefined {
  if (!(error instanceof RateLimitError)) return undefined;
  return (
    [error.code, error.type].find(code => typeof code === "string" && BILLING_CODES.has(code)) ??
    undefined
  );
}

/**
 * Resolves the SDK client and sends one model call of a watch with
 * `config.watchTimeoutMs`. Terminal, never sent again: a timeout (408, the
 * call may be billed) and a missing credit or a spend limit (402; OpenAI
 * answers it with a 429). Any other SDK error is mapped onto this plugin's
 * provider error taxonomy.
 *
 * @param ctx - The openai plugin context.
 * @param params - The request body.
 * @param signal - The caller-supplied abort signal, if any.
 * @returns The answer.
 * @throws {Error} When the API key is unset, or the request fails.
 */
export async function requestWatch(
  ctx: OpenaiContext,
  params: OpenaiWatchRequestBody,
  signal: AbortSignal | undefined
): Promise<OpenaiResponse> {
  const client = getOpenaiClient(ctx);
  const options = { ...toOpenaiCallOptions(signal), timeout: ctx.config.watchTimeoutMs };
  try {
    return await client.responses.create(params, options);
  } catch (error) {
    // Caller-initiated abort propagates unchanged (clean-pause contract).
    if (signal?.aborted) throw error;

    if (error instanceof APIConnectionTimeoutError) {
      throw new TerminalProviderError(
        "[ai] OpenAI watch request timed out.\n  The call may be billed; it is not retried.",
        REQUEST_TIMEOUT
      );
    }
    const billingCode = billingCodeOf(error);
    if (billingCode !== undefined) {
      throw new TerminalProviderError(
        `[ai] OpenAI has insufficient quota (${billingCode}).\n  Add credit or raise the limit; it is not retried.`,
        PAYMENT_REQUIRED
      );
    }

    // OpenAI's Retry-After counts for a 5xx too; the shared mapping reads it on a 429 only.
    const failure = classifyOpenaiError(error);
    const headers: Headers | undefined = error instanceof APIError ? error.headers : undefined;
    const retryAfterMs = headers && retryAfterMsFromHeaders(headers);
    if (
      failure instanceof RetryableProviderError &&
      failure.status !== undefined &&
      retryAfterMs !== undefined
    ) {
      throw new RetryableProviderError(failure.message, { status: failure.status, retryAfterMs });
    }
    throw failure;
  }
}

/**
 * Reads a local image file as an SDK upload named by its basename. The only
 * place this plugin turns a path into SDK input; called from `execute` only,
 * after every refusal.
 *
 * @param file - The file: path and MIME type.
 * @param file.path - Path of the file on disk.
 * @param file.mimeType - MIME type, e.g. `"image/png"`.
 * @returns The upload.
 * @example
 * ```ts
 * const upload = await toUploadable({ path: "frames/s3-012.png", mimeType: "image/png" });
 * upload.name; // => "s3-012.png"
 * ```
 */
export async function toUploadable(file: {
  path: string;
  mimeType: string;
}): Promise<OpenaiUploadable> {
  const bytes = await readFile(file.path);
  return toFile(bytes, path.basename(file.path), { type: file.mimeType });
}

/**
 * Resolves the SDK client and requests an image edit or generation with the
 * image timeout, `config.imageTimeoutMs`, on this one request. A timeout is a
 * terminal 408, never retried: the call may already be billed. Any other SDK
 * error is mapped onto this plugin's provider error taxonomy.
 *
 * @param ctx - The openai plugin context.
 * @param call - The endpoint and its body.
 * @param signal - The caller-supplied abort signal, if any.
 * @returns The answer.
 * @throws {Error} When the API key is unset, or the request fails.
 */
export async function requestImage(
  ctx: OpenaiContext,
  call: OpenaiImageCall,
  signal: AbortSignal | undefined
): Promise<OpenaiImageResult> {
  const client = getOpenaiClient(ctx);
  const options = { ...toOpenaiCallOptions(signal), timeout: ctx.config.imageTimeoutMs };
  try {
    return call.endpoint === "edits"
      ? await client.images.edit(call.body, options)
      : await client.images.generate(call.body, options);
  } catch (error) {
    // Caller-initiated abort propagates unchanged (clean-pause contract).
    if (signal?.aborted) throw error;
    if (error instanceof APIConnectionTimeoutError) {
      throw new TerminalProviderError(
        "[ai] OpenAI image request timed out.\n  The call may be billed; it is not retried.",
        REQUEST_TIMEOUT
      );
    }
    throw classifyOpenaiError(error);
  }
}
