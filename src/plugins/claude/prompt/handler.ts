/**
 * @file claude prompt-gen handler — implements the task-owned contract
 * (`../../promptGen/contract.ts`). Each call owns a temp dir under
 * `config.workDir` (or `os.tmpdir()`): images are copied in, `claude -p`
 * runs there with the prompt on stdin and the response schema, if any, as
 * `--json-schema` (in the prompt when its root is not an object); the JSON
 * result is read back and its answer checked with zod; the dir is removed in
 * `finally`.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PromptGenHandler, PromptGenRequest, PromptGenResult } from "../../promptGen/contract";
import { assertOneTurnRequest, PromptGenUnavailableError } from "../../promptGen/contract";
import { buildClaudeArguments, runClaude } from "../cli";
import { childEndpointOf } from "../teamclaude/env";
import type { TeamclaudeGate } from "../teamclaude/gate";
import type { ClaudeContext, ClaudePromptMeta, Effort, TeamclaudeReason } from "../types";
import { copyImages } from "./files";
import { effortFor, mapModel } from "./model";
import type { PromptParameters } from "./params";
import { readParameters } from "./params";
import { buildClaudePrompt } from "./prompt";
import type { ClaudeAnswer } from "./result";
import { parseClaudeResult, schemaAnswerOf, usageOf } from "./result";

/** Prefix of every per-call temp dir. */
const CALL_DIR_PREFIX = "moku-claude-";

/**
 * Creates the per-call temp dir under `workDirectory`, or `os.tmpdir()` when it
 * is empty. Outside the repo, so claude loads no project CLAUDE.md.
 *
 * @param workDirectory - `config.workDir`.
 * @returns Absolute path of the new dir.
 * @example
 * ```ts
 * await createCallDirectory(""); // => "/tmp/moku-claude-Ab12Cd"
 * ```
 */
async function createCallDirectory(workDirectory: string): Promise<string> {
  const root = workDirectory === "" ? tmpdir() : path.resolve(workDirectory);
  await mkdir(root, { recursive: true });
  return mkdtemp(path.join(root, CALL_DIR_PREFIX));
}

/** Per-call inputs of {@link answerIn}. */
type CallInputs = {
  /** Validated request params. */
  params: PromptParameters;
  /** Mapped `--model`, if any. */
  model: string | undefined;
  /** `--effort` level, if any. */
  effort: Effort | undefined;
  /** Per-call temp dir. */
  dir: string;
  /** Caller abort signal, if any. */
  signal?: AbortSignal;
};

/**
 * Runs claude inside `call.dir` and reads its answer.
 *
 * @param ctx - Plugin context (bin, timeout).
 * @param request - The prompt-gen request.
 * @param call - Validated params, mapped model, effort, call dir and abort signal.
 * @returns The answer text, list price and token usage.
 */
async function answerIn(
  ctx: ClaudeContext,
  request: PromptGenRequest,
  call: CallInputs
): Promise<ClaudeAnswer> {
  // Stage images and build the stdin prompt and argv
  const imageNames = await copyImages(call.params.images, call.dir);
  const { schema } = call.params;
  const prompt = buildClaudePrompt({
    prompt: request.prompt,
    imageNames,
    schemaText: schema?.viaFlag === false ? schema.text : undefined
  });
  const args = buildClaudeArguments({
    system: request.system,
    withImages: imageNames.length > 0,
    model: call.model,
    effort: call.effort,
    jsonSchema: schema?.viaFlag === true ? schema.text : undefined
  });

  // Run the CLI once and parse its JSON result
  const run = await runClaude({
    bin: ctx.config.bin,
    args,
    cwd: call.dir,
    stdin: prompt,
    timeoutMs: ctx.config.timeoutMs,
    ...(call.signal === undefined ? {} : { signal: call.signal }),
    ...childEndpointOf(ctx.config)
  });
  return parseClaudeResult(run);
}

/**
 * Result meta: provider, mapped model, the requested id, the effort passed,
 * the CLI's list price, token usage, and ignored request fields.
 *
 * @param request - The prompt-gen request.
 * @param flags - The `--model` and `--effort` values passed, if any.
 * @param flags.model - Mapped `--model`, if any.
 * @param flags.effort - `--effort` level, if any.
 * @param answer - The parsed answer.
 * @returns The `meta` record.
 * @example
 * ```ts
 * buildMeta({ prompt: "p" }, { model: undefined, effort: "low" }, { text: "ok", structured: undefined, listCostUsd: 0.1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 });
 * // => { provider: "claude", effort: "low", listCostUsd: 0.1, usage: { inputTokens: 1, outputTokens: 1 } }
 * ```
 */
function buildMeta(
  request: PromptGenRequest,
  flags: { model: string | undefined; effort: Effort | undefined },
  answer: ClaudeAnswer
): ClaudePromptMeta {
  return {
    provider: "claude",
    ...(flags.model === undefined ? {} : { model: flags.model }),
    ...(request.model === undefined ? {} : { modelRequested: request.model }),
    ...(flags.effort === undefined ? {} : { effort: flags.effort }),
    listCostUsd: answer.listCostUsd,
    usage: { inputTokens: answer.inputTokens, outputTokens: answer.outputTokens },
    ...(request.temperature === undefined ? {} : { ignored: ["temperature"] })
  };
}

/** What one attempt needs, validated once before the gate: no temp dir yet. */
type AttemptInputs = Omit<CallInputs, "dir">;

/**
 * One attempt: a fresh call dir, one `claude -p` run, the parsed answer, the
 * dir removed in `finally`. A retry behind the gate runs this again.
 *
 * @param ctx - Plugin context (config, log).
 * @param request - The prompt-gen request.
 * @param attempt - Validated params, mapped model, effort and abort signal.
 * @returns The prompt-gen result.
 */
async function runOnce(
  ctx: ClaudeContext,
  request: PromptGenRequest,
  attempt: AttemptInputs
): Promise<PromptGenResult> {
  const dir = await createCallDirectory(ctx.config.workDir);
  try {
    const { params, model, effort } = attempt;
    const answer = await answerIn(ctx, request, { ...attempt, dir });
    const text =
      params.schema === undefined ? answer.text : schemaAnswerOf(answer, params.schema.validator);

    ctx.log.info("claude:prompt-gen:done", { model: model ?? "default", chars: text.length });
    return {
      text,
      costUsd: 0,
      toolCalls: [],
      finishReason: "stop",
      usage: usageOf(answer),
      meta: buildMeta(request, { model, effort }, answer)
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The gate reason of an error: "offline" or "limit" from a claude run, the only
 * failures that close the gate. Anything else (missing, auth, unsupported,
 * terminal, timeout, abort) is not the proxy's and returns undefined.
 *
 * @param error - What a run threw.
 * @returns The reason to close the gate with, or undefined.
 * @example
 * ```ts
 * gateReasonOf(new PromptGenUnavailableError("[ai] Claude CLI cannot reach its endpoint.", "offline")); // => "offline"
 * ```
 */
function gateReasonOf(error: unknown): TeamclaudeReason | undefined {
  if (!(error instanceof PromptGenUnavailableError)) return undefined;
  return error.reason === "offline" || error.reason === "limit" ? error.reason : undefined;
}

/**
 * teamclaude mode: waits for the gate, runs, and on an offline or limit failure
 * closes the gate and goes back to waiting. The retry has no cap; the caller's
 * signal ends it. Any other failure is thrown at once.
 *
 * @param gate - The teamclaude gate.
 * @param signal - Caller abort signal, if any.
 * @param attempt - One run, with a fresh temp dir each time.
 * @returns The result of the first attempt that succeeds.
 * @throws {unknown} The caller's `signal.reason` on abort, the stop error when the plugin stops, or any non-gate failure.
 * @example
 * ```ts
 * const result = await runBehindGate(gate, signal, () => runOnce(ctx, request, inputs));
 * ```
 */
async function runBehindGate(
  gate: TeamclaudeGate,
  signal: AbortSignal | undefined,
  attempt: () => Promise<PromptGenResult>
): Promise<PromptGenResult> {
  for (;;) {
    await gate.waitOpen(signal);
    try {
      return await attempt();
    } catch (error) {
      const reason = gateReasonOf(error);
      if (reason === undefined) throw error;

      gate.close(reason);
    }
  }
}

/**
 * Creates the claude prompt-gen handler: `estimate()` validates params and
 * returns $0 (plan-billed); `execute()` runs `claude -p` in a fresh temp dir
 * and returns the answer with typed `usage` (cache tokens included), no tool
 * calls and `finishReason: "stop"`. Both throw `PromptGenUnavailableError`
 * with reason "unsupported" for `messages`, `tools` or `toolChoice`, before
 * any other work. `temperature`, `cacheSystem` and `cacheTtl` are ignored; `temperature`
 * is listed in `meta.ignored`. Logs `claude:prompt-gen:done` with the model
 * and the answer length only. In teamclaude mode `execute()` waits on the gate
 * and retries an offline or limit failure after the gate opens, so those two
 * never leave it.
 *
 * @param ctx - Plugin context (config, state, log).
 * @returns The `PromptGenHandler` registered under the "prompt-gen" task.
 */
export function createPromptGenHandler(ctx: ClaudeContext): PromptGenHandler {
  return {
    estimate: (request: PromptGenRequest): { usd: number } => {
      assertOneTurnRequest(request, "Claude");
      readParameters(request.params);
      return { usd: 0 };
    },

    execute: async (
      request: PromptGenRequest,
      opts: { signal?: AbortSignal }
    ): Promise<PromptGenResult> => {
      // Reject tool requests, validate params and map the model, once, before any waiting
      assertOneTurnRequest(request, "Claude");
      const params = readParameters(request.params);
      const model = mapModel(ctx.config, request.model);
      const effort = effortFor(params.reasoning);
      const signal = opts.signal ? { signal: opts.signal } : {};
      const attempt = (): Promise<PromptGenResult> =>
        runOnce(ctx, request, { params, model, effort, ...signal });

      // Mode off: one run. Mode on: behind the gate
      const { gate } = ctx.state;
      return gate === null ? attempt() : runBehindGate(gate, opts.signal, attempt);
    }
  };
}
