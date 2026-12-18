/**
 * @file openai watch handler — implements the watch task-owned contract over
 * the Responses API with the client-side `video_read` tool. Nothing is stored
 * or uploaded: the conversation goes whole with every call, the reasoning
 * comes back encrypted, and the caller's reader answers the reads.
 */
import type {
  WatchEstimateRequest,
  WatchHandler,
  WatchOptions,
  WatchRequest,
  WatchTurn,
  WatchUsage
} from "../../watch/contract";
import { readAnswer, usageCostUsd, usageOf } from "../answer";
import { redactedFailureOf, requestWatch } from "../client";
import { RetryableProviderError, TerminalProviderError } from "../errors";
import { readImageDataUrls } from "../images";
import { getPrices } from "../prices";
import type { OpenaiContext, OpenaiResponse, OpenaiWatchRequestBody } from "../types";
import type { ReadSession } from "./reads";
import { answerCalls } from "./reads";
import type { WatchPlan } from "./request";
import { buildWatchBody, firstMessage, planWatch, watchModelOf } from "./request";

/** Sends of one model call: the first and two more. */
const ATTEMPTS = 3;

/** Wait before the second send, ms; the third waits twice as long. */
const RETRY_MS = 8000;

/** Status of an answer whose calls may be answered. */
const COMPLETED = "completed";

/** The part of an answer that is kept: JSON-safe, all a replay needs. */
type KeptAnswer = Pick<OpenaiResponse, "status" | "incomplete_details" | "error" | "output">;

/** What the calls cost so far. */
type Spend = { turns: number; costUsd: number; usage: WatchUsage };

/**
 * One signal for a model call: either the step or the caller cancels it.
 *
 * @param own - The step's signal, if any.
 * @param caller - The caller's signal, if any.
 * @returns A signal that aborts with the first of them, or undefined without both.
 * @example
 * ```ts
 * bothSignals(undefined, signal); // => signal
 * ```
 */
function bothSignals(
  own: AbortSignal | undefined,
  caller: AbortSignal | undefined
): AbortSignal | undefined {
  return own && caller ? AbortSignal.any([own, caller]) : (own ?? caller);
}

/**
 * Waits before a retry; an abort ends the wait with its reason.
 *
 * @param ms - How long.
 * @param signal - The caller's abort signal.
 * @returns Resolves after the wait.
 * @throws {unknown} The abort reason.
 */
async function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  await new Promise<void>(resolve => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
  signal?.throwIfAborted();
}

/**
 * Sends one model call; a 429, a 5xx and a dropped connection are sent again
 * twice, so a paid conversation does not die on one of them. OpenAI's
 * Retry-After wins when it is longer.
 *
 * @param ctx - The openai plugin context.
 * @param body - The body.
 * @param signal - The caller's abort signal.
 * @returns The answer.
 * @throws {Error} The last failure, or the abort error.
 */
async function send(
  ctx: OpenaiContext,
  body: OpenaiWatchRequestBody,
  signal: AbortSignal | undefined
): Promise<OpenaiResponse> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await requestWatch(ctx, body, signal);
    } catch (error) {
      if (!(error instanceof RetryableProviderError) || attempt === ATTEMPTS) throw error;
      ctx.log.warn("openai:watch:retry", { attempt, ...redactedFailureOf(error) });
      await pause(Math.max(RETRY_MS * attempt, error.retryAfterMs ?? 0), signal);
    }
  }
}

/**
 * One paid model call: sent, priced, logged.
 *
 * @param ctx - The openai plugin context.
 * @param body - The body.
 * @param signal - The caller's abort signal.
 * @returns The turn.
 * @throws {TerminalProviderError} When the answer has no items or no token counts.
 */
async function askModel(
  ctx: OpenaiContext,
  body: OpenaiWatchRequestBody,
  signal: AbortSignal | undefined
): Promise<WatchTurn> {
  const response = await send(ctx, body, signal);
  const { usage, status, incomplete_details, error, output } = response;

  // Without the counts the limit cannot hold, and a guess would hide real spend.
  const isCounted = Number.isFinite(usage?.input_tokens) && Number.isFinite(usage?.output_tokens);
  if (usage === undefined || !isCounted || !Array.isArray(output)) {
    const code = error?.code ?? "no code";
    throw new TerminalProviderError(
      `[ai] OpenAI returned an unreadable answer (${code}).\n  Its cost is not known.`
    );
  }

  const { promptTokens, completionTokens, cachedTokens, cacheWriteTokens } = usageOf(usage);
  const costUsd = usageCostUsd(body.model, getPrices(ctx)[body.model], usage);
  const answer: KeptAnswer = {
    ...(status !== undefined && { status }),
    ...(incomplete_details && { incomplete_details }),
    ...(error && { error }),
    output
  };
  ctx.log.info("openai:watch:turn", { model: body.model, promptTokens, completionTokens, costUsd });
  return {
    costUsd,
    usage: { promptTokens, completionTokens, cachedTokens, cacheWriteTokens },
    answer
  };
}

/**
 * Adds a turn to the spend.
 *
 * @param spend - The spend so far.
 * @param turn - The turn, live or replayed.
 */
function addTurn(spend: Spend, turn: WatchTurn): void {
  spend.turns += 1;
  spend.costUsd += turn.costUsd;
  spend.usage.promptTokens += turn.usage.promptTokens;
  spend.usage.completionTokens += turn.usage.completionTokens;
  spend.usage.cachedTokens += turn.usage.cachedTokens;
  spend.usage.cacheWriteTokens += turn.usage.cacheWriteTokens;
}

/**
 * The conversation: the model is asked and its reads are answered until it
 * answers in words, the cost limit or the last turn.
 *
 * @param ctx - The openai plugin context.
 * @param request - The request.
 * @param plan - Its plan.
 * @param opts - The reader's options.
 * @param session - The reads; what is read is added.
 * @param spend - The spend; every turn is added.
 * @returns The answer text and why it ended.
 * @throws {Error} A failed call, a refusal, or the abort reason.
 */
async function converse(
  ctx: OpenaiContext,
  request: WatchRequest,
  plan: WatchPlan,
  opts: WatchOptions,
  session: ReadSession,
  spend: Spend
): Promise<ReturnType<typeof readAnswer>> {
  const { signal, step = (_key, work) => work() } = opts;
  const pictureUrls = await readImageDataUrls(request.pictures ?? []);
  session.mediaChars = pictureUrls.reduce((sum, url) => sum + url.length, 0);
  const input: OpenaiWatchRequestBody["input"] = [firstMessage(request, pictureUrls)];

  for (;;) {
    signal?.throwIfAborted();
    const isLast = spend.turns + 1 >= plan.maxTurns || !session.isOpen;
    const body = buildWatchBody(plan, [...input], isLast);
    const turn = await step(`model:${spend.turns + 1}`, stepSignal =>
      askModel(ctx, body, bothSignals(stepSignal, signal))
    );
    addTurn(spend, turn);

    // Read after the step: a refusal is paid too, and the caller has seen its cost.
    const response = turn.answer as KeptAnswer;
    const answer = readAnswer(response);

    // A cut answer may hold half a call, which OpenAI does not take back.
    if (isLast || response.status !== COMPLETED) return answer;
    session.isOpen = spend.costUsd < request.maxCostUsd;
    const outputs = await answerCalls(session, response.output, signal);
    if (outputs.length === 0) return answer;
    input.push(...response.output, ...outputs);
  }
}

/**
 * Creates the OpenAI watch handler. `estimate` is the cost limit, offline.
 * `execute` checks the request before any I/O, then runs the conversation:
 * every model call goes through `opts.step` with its cost, the caller's
 * reader answers the reads, and the result counts what was read.
 *
 * @param ctx - Plugin context (config + state + env + log).
 * @returns The watch handler for the "openai" provider.
 */
export function createWatchHandler(ctx: OpenaiContext): WatchHandler {
  return {
    /**
     * The cost limit, offline and without a key.
     *
     * @param request - The model and the limit.
     * @returns The cost in US dollars.
     * @throws {TerminalProviderError} A 400 for a model that cannot watch.
     */
    estimate(request: WatchEstimateRequest): { usd: number } {
      watchModelOf(request);
      return { usd: request.maxCostUsd };
    },
    /**
     * Runs the conversation.
     *
     * @param request - The watch request.
     * @param opts - The reader, the step and the abort signal.
     * @returns The answer, its cost, the tokens and the reads.
     * @throws {Error} A terminal 400 for a bad request, a missing key, a classified SDK error, or a flagged refusal.
     */
    async execute(request: WatchRequest, opts: WatchOptions) {
      const plan = planWatch(request, opts.read);
      const session: ReadSession = {
        videos: new Map(request.videos.map(video => [video.id, video])),
        read: opts.read,
        onFailed: video => ctx.log.warn("openai:watch:read-failed", { video }),
        isOpen: true,
        reads: [],
        mediaChars: 0,
        audioBytes: 0
      };
      const spend: Spend = {
        turns: 0,
        costUsd: 0,
        usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 }
      };

      try {
        const answer = await converse(ctx, request, plan, opts, session, spend);
        const { turns, costUsd, usage } = spend;
        const { reads } = session;
        ctx.log.info("openai:watch:done", {
          model: plan.model,
          turns,
          costUsd,
          reads: reads.length
        });

        // No function tool is offered, so "tool_calls" cannot come back.
        const finishReason = answer.finishReason === "tool_calls" ? "other" : answer.finishReason;
        return {
          text: answer.text,
          finishReason,
          costUsd,
          usage,
          turns,
          reads,
          meta: { model: plan.model }
        };
      } catch (error) {
        // What was paid before the failure is in the log too.
        const { turns, costUsd } = spend;
        ctx.log.warn("openai:watch:failed", { ...redactedFailureOf(error), turns, costUsd });
        throw error;
      }
    }
  };
}
