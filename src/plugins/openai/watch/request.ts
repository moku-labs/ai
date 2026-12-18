/**
 * @file openai watch request — the checks every watch passes before any I/O
 * (each a terminal 400), the first message and the body of one model call.
 */
import type { WatchReader, WatchRequest } from "../../watch/contract";
import { TerminalProviderError } from "../errors";
import { resolveModelId } from "../models";
import type {
  OpenaiVideoReference,
  OpenaiWatchEffort,
  OpenaiWatchMessage,
  OpenaiWatchRequestBody
} from "../types";

/** HTTP status of a refused request. */
const BAD_REQUEST = 400;

/** The models with the `video_read` tool. */
const WATCH_MODELS: readonly string[] = ["gpt-6.3-astra"];

/** The efforts of those models. */
const EFFORTS: readonly OpenaiWatchEffort[] = ["low", "medium", "high", "xhigh", "max"];

/** The effort when `params.reasoning` is absent. */
const DEFAULT_EFFORT: OpenaiWatchEffort = "medium";

/** Output tokens of one call when `params.max_tokens` is absent, reasoning included. */
const DEFAULT_MAX_TOKENS = 12_000;

/** The smallest output cap OpenAI takes. */
const MIN_MAX_TOKENS = 16;

/** Model calls of one watch when `maxTurns` is absent. */
const DEFAULT_MAX_TURNS = 30;

/** The longest video id OpenAI takes, bytes. */
const MAX_ID_BYTES = 64;

/**
 * A checked watch.
 *
 * @example
 * ```ts
 * const plan: WatchPlan = { model: "gpt-6.3-astra", effort: "low", maxTokens: 12_000, maxTurns: 30 };
 * ```
 */
export type WatchPlan = {
  /** The model id OpenAI knows. */
  model: string;
  /** Reasoning effort. */
  effort: OpenaiWatchEffort;
  /** Output token cap of one call. */
  maxTokens: number;
  /** Most model calls. */
  maxTurns: number;
};

/**
 * Builds a refusal of a request.
 *
 * @param problem - What is wrong.
 * @param fix - What to do.
 * @returns The terminal 400.
 * @example
 * ```ts
 * throw refusal("needs a video", "Add one to videos.");
 * ```
 */
function refusal(problem: string, fix: string): TerminalProviderError {
  return new TerminalProviderError(`[ai] openai watch ${problem}.\n  ${fix}`, BAD_REQUEST);
}

/**
 * Whether a value is a whole number of 1 or more.
 *
 * @param value - Any value.
 * @returns True for 1, 2, 3, …
 * @example
 * ```ts
 * isCount(0); // => false
 * ```
 */
function isCount(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 1;
}

/**
 * Whether a value is a finite number above 0.
 *
 * @param value - The number.
 * @returns False for 0, a negative number, NaN and Infinity.
 * @example
 * ```ts
 * isPositive(Number.NaN); // => false
 * ```
 */
function isPositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/**
 * Checks the model and the cost limit: all that `estimate` needs.
 *
 * @param request - The model and the limit.
 * @param request.model - The model id, with or without `openai/`.
 * @param request.maxCostUsd - The cost limit.
 * @returns The model id OpenAI knows.
 * @throws {TerminalProviderError} A 400 for a model that cannot watch or a bad limit.
 * @example
 * ```ts
 * watchModelOf({ model: "openai/gpt-6.3-astra", maxCostUsd: 1 }); // => "gpt-6.3-astra"
 * ```
 */
export function watchModelOf(request: { model: string; maxCostUsd: number }): string {
  const model = resolveModelId(request.model, "");
  if (!WATCH_MODELS.includes(model)) {
    throw refusal(
      `model "${request.model}" cannot watch a video`,
      `Use ${WATCH_MODELS.join(", ")}.`
    );
  }
  if (!isPositive(request.maxCostUsd))
    throw refusal("needs a cost limit", "Set maxCostUsd above 0.");
  return model;
}

/**
 * Checks one video of a request.
 *
 * @param video - The video.
 * @throws {TerminalProviderError} A 400 for a bad id, stretch or facts.
 */
function assertVideo(video: WatchRequest["videos"][number]): void {
  const bytes = Buffer.byteLength(video.id);
  if (bytes === 0 || bytes > MAX_ID_BYTES) {
    throw refusal(`video id "${video.id}" is not 1 to ${MAX_ID_BYTES} bytes`, "Use a short id.");
  }

  const { fromSec = 0, durationSec } = video;
  const isReadable = fromSec >= 0 && isPositive(durationSec - fromSec);
  if (!isReadable) {
    throw refusal(`video "${video.id}" has no seconds to watch`, "Set durationSec after fromSec.");
  }
  if (!isCount(video.width) || !isCount(video.height) || !isPositive(video.fps)) {
    throw refusal(`video "${video.id}" has no size or frame rate`, "Set width, height and fps.");
  }
}

/**
 * Checks a watch before any I/O.
 *
 * @param request - The request.
 * @param read - The caller's reader; a build file cannot give one.
 * @returns The plan.
 * @throws {TerminalProviderError} A 400 that says what is wrong.
 * @example
 * ```ts
 * planWatch(request, read).maxTurns; // => 30
 * ```
 */
export function planWatch(request: WatchRequest, read: WatchReader | undefined): WatchPlan {
  const model = watchModelOf(request);
  if (typeof read !== "function") {
    throw refusal("needs a reader", "Call app.watch.generate with opts.read.");
  }

  if (request.prompt.trim() === "") throw refusal("needs a prompt", "Say what to watch for.");

  // The videos: at least one, each with its facts, each id once.
  const ids = new Set(request.videos.map(video => video.id));
  if (ids.size === 0) throw refusal("needs a video", "Add one to videos.");
  if (ids.size < request.videos.length) throw refusal("has a video id twice", "Use unique ids.");
  for (const video of request.videos) assertVideo(video);

  // The limits and the provider params.
  const { reasoning = DEFAULT_EFFORT, max_tokens: maxTokens = DEFAULT_MAX_TOKENS } =
    request.params ?? {};
  const maxTurns = request.maxTurns ?? DEFAULT_MAX_TURNS;
  const effort = EFFORTS.find(level => level === reasoning);
  if (effort === undefined)
    throw refusal("has a bad params.reasoning", `Use ${EFFORTS.join(", ")}.`);
  if (!isCount(maxTokens) || maxTokens < MIN_MAX_TOKENS)
    throw refusal(
      "has a bad params.max_tokens",
      `Use a whole number of ${MIN_MAX_TOKENS} or more.`
    );
  if (!isCount(maxTurns)) throw refusal("has a bad maxTurns", "Use a whole number of 1 or more.");
  return { model, effort, maxTokens, maxTurns };
}

/**
 * The first message: each picture after its label, the videos by id, the prompt.
 *
 * @param request - The request.
 * @param pictureUrls - The pictures as data URLs, in order.
 * @returns The message.
 * @example
 * ```ts
 * firstMessage(request, []).content.at(-1); // => { type: "input_text", text: request.prompt }
 * ```
 */
export function firstMessage(
  request: WatchRequest,
  pictureUrls: readonly string[]
): OpenaiWatchMessage {
  const pictures = pictureUrls.flatMap((url, index): OpenaiWatchMessage["content"] => {
    const label = request.pictures?.[index]?.label;
    const image = { type: "input_image", image_url: url, detail: "high" } as const;
    return label === undefined ? [image] : [{ type: "input_text", text: `${label}:` }, image];
  });
  const videos = request.videos.map(
    (video): OpenaiVideoReference => ({
      type: "input_video_reference",
      execution: "client",
      video_id: video.id
    })
  );
  return {
    type: "message",
    role: "user",
    content: [...pictures, ...videos, { type: "input_text", text: request.prompt }]
  };
}

/**
 * The body of one model call.
 *
 * @param plan - The plan.
 * @param input - The conversation so far.
 * @param mustAnswer - No more reads: the model has to answer now.
 * @returns The body.
 * @example
 * ```ts
 * buildWatchBody(plan, input, true).tool_choice; // => "none"
 * ```
 */
export function buildWatchBody(
  plan: WatchPlan,
  input: OpenaiWatchRequestBody["input"],
  mustAnswer: boolean
): OpenaiWatchRequestBody {
  return {
    model: plan.model,
    input,
    store: false,
    include: ["reasoning.encrypted_content"],
    reasoning: { effort: plan.effort },
    max_output_tokens: plan.maxTokens,
    tools: [{ type: "video_read", execution: "client" }],
    ...(mustAnswer ? { tool_choice: "none" } : {})
  };
}
