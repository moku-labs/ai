/**
 * @file watch plugin — type definitions (re-exports the contract, plus the
 * plugin's config, public API and domain context).
 */
import type { PluginCtx } from "@moku-labs/core";
import type { LimitsApi } from "../limits/types";
import type { RegistryApi, registryPlugin } from "../registry";
import type { WatchEstimateRequest, WatchOptions, WatchRequest, WatchResult } from "./contract";

export type {
  WatchEstimateRequest,
  WatchGap,
  WatchHandler,
  WatchMedia,
  WatchOptions,
  WatchPicture,
  WatchRead,
  WatchReader,
  WatchReadRequest,
  WatchRequest,
  WatchResult,
  WatchStep,
  WatchStretch,
  WatchTurn,
  WatchUsage,
  WatchVideo
} from "./contract";

/**
 * watch plugin configuration.
 *
 * @example
 * ```ts
 * createApp({ pluginConfigs: { watch: { defaultProvider: "openai" } } });
 * ```
 */
export type Config = {
  /** Provider used when the caller names none. Default: "openai". */
  defaultProvider: string;
};

/**
 * Public API surface of the `watch` plugin, exposed as `app.watch`.
 *
 * @example
 * ```ts
 * const { text, notWatched } = await app.watch.generate(request, { read });
 * ```
 */
export type WatchApi = {
  /**
   * Lets a model watch videos with their sound and answer the prompt. Holds
   * one slot of the lane `watch/<provider>/default` for the whole
   * conversation. NOT journaled: pass `opts.step` to keep the paid calls.
   *
   * @param request - The model, the prompt, the videos and the cost limit.
   * @param opts - The reader (required), the step, the signal, the provider.
   * @param opts.provider - Provider override; defaults to `config.defaultProvider`.
   * @returns The answer, its cost, the reads and what was not watched.
   * @throws {Error} The two-line unknown-provider error, or the provider's error.
   * @example
   * ```ts
   * // A take judged with its sound; every paid call is booked as it happens.
   * const result = await app.watch.generate(
   *   { model: "gpt-6.3-astra", prompt: "Watch video take. What looks wrong?", videos: [take], maxCostUsd: 0.6 },
   *   { read, step: async (key, work) => { const turn = await work(); book(key, turn.costUsd); return turn; } }
   * );
   * // result.text: "At 1.2 s she glides.", result.notWatched: []
   * ```
   */
  generate(request: WatchRequest, opts: WatchOptions & { provider?: string }): Promise<WatchResult>;
  /**
   * The budget of a watch, offline: also refuses a model that cannot watch.
   *
   * @param request - The model and the limit.
   * @param opts - Optional provider override.
   * @param opts.provider - Provider override; defaults to `config.defaultProvider`.
   * @returns The cost in USD.
   * @throws {Error} The unknown-provider error, or the provider's refusal.
   * @example
   * ```ts
   * app.watch.estimate({ model: "gpt-6.3-astra", maxCostUsd: 0.6 }); // => { usd: 0.6 }
   * ```
   */
  estimate(request: WatchEstimateRequest, opts?: { provider?: string }): { usd: number };
  /**
   * Registered watch providers, in registration order.
   *
   * @returns Provider names.
   * @example
   * ```ts
   * app.watch.providers(); // => ["openai"]
   * ```
   */
  providers(): string[];
};

/** The registry's public surface — declared once in `../registry` and re-exported for this plugin's consumers. */
export type { RegistryApi } from "../registry";

/** Domain context of the watch API factory: a stateless facade over `registry` and `limits`. */
export type WatchContext = PluginCtx<Config, Record<string, never>> & {
  /** Resolves a dependency plugin's API by instance reference. */
  require: (plugin: typeof registryPlugin) => RegistryApi;
  /** Per-lane admission control. */
  limits: LimitsApi;
};
