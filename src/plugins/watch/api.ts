/**
 * @file watch plugin — API factory (`app.watch.*`): resolves the provider,
 * holds its lane for the whole conversation and counts what was not watched.
 */
import { registryPlugin } from "../registry";
import { gapsOf } from "./coverage";
import type { WatchApi, WatchContext, WatchHandler } from "./types";

/** The registry task key this plugin owns. */
const WATCH_TASK = "watch";

/**
 * Runtime shape guard narrowing the registry's `unknown` into a
 * `WatchHandler`: the single narrowing site of the watch task.
 *
 * @param candidate - The value the registry holds.
 * @returns True when it has `estimate` and `execute` functions.
 * @example
 * ```ts
 * isWatchHandler({ estimate: () => ({ usd: 0 }) }); // => false: no execute
 * ```
 */
export function isWatchHandler(candidate: unknown): candidate is WatchHandler {
  if (typeof candidate !== "object" || candidate === null) return false;
  return ["estimate", "execute"].every(key => typeof Reflect.get(candidate, key) === "function");
}

/**
 * Resolves a provider's handler.
 *
 * @param ctx - The watch plugin context.
 * @param provider - The provider name.
 * @returns The handler.
 * @throws {Error} The two-line unknown-provider error.
 */
function resolveHandler(ctx: WatchContext, provider: string): WatchHandler {
  const registry = ctx.require(registryPlugin);
  const registered = registry.resolve(WATCH_TASK, provider);
  if (isWatchHandler(registered)) return registered;

  const available = registry.providers(WATCH_TASK).join(", ") || "none";
  throw new Error(
    `[ai] No ${WATCH_TASK} provider named "${provider}" is registered.\n  Available: ${available}.`
  );
}

/**
 * Creates the watch API surface.
 *
 * @param ctx - Plugin context: config, the registry and the lanes.
 * @returns The `app.watch` API.
 */
export function createWatchApi(ctx: WatchContext): WatchApi {
  return {
    generate: async (request, { provider = ctx.config.defaultProvider, ...opts }) => {
      const handler = resolveHandler(ctx, provider);
      const lane = `${WATCH_TASK}/${provider}/default`;
      const { release } = await ctx.limits.acquire(
        lane,
        opts.signal === undefined ? {} : { signal: opts.signal }
      );

      try {
        const result = await handler.execute(request, opts);
        return {
          ...result,
          notWatched: gapsOf(request.videos, result.reads),
          meta: { ...result.meta, provider }
        };
      } finally {
        release();
      }
    },
    estimate: (request, opts) =>
      resolveHandler(ctx, opts?.provider ?? ctx.config.defaultProvider).estimate(request),
    providers: () => ctx.require(registryPlugin).providers(WATCH_TASK)
  };
}
