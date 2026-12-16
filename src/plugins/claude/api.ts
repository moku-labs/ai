/**
 * @file claude provider plugin — API factory (`app.claude.info()` and
 * `app.claude.teamclaude`).
 */
import { isBinResolvable } from "./cli";
import type { ClaudeApi, ClaudeContext } from "./types";

/**
 * Creates the claude API surface: `info()` and the teamclaude gate. PATH is
 * read through `ctx.env` (MC3), never from the raw process environment. The gate
 * is read from state on every call, because `onInit` creates it after the API.
 * Mode off: `waitOpen` resolves, `state()` is `off`, `close` does nothing.
 *
 * @param ctx - Plugin context (config, state, env).
 * @returns The `app.claude` API.
 */
export function createClaudeApi(ctx: ClaudeContext): ClaudeApi {
  return {
    info: () => ({
      provider: "claude",
      configured: isBinResolvable(ctx.config.bin, ctx.env.get("PATH"))
    }),
    teamclaude: {
      waitOpen: signal => ctx.state.gate?.waitOpen(signal) ?? Promise.resolve(),
      state: () => ctx.state.gate?.state() ?? { status: "off" },
      close: reason => ctx.state.gate?.close(reason)
    }
  };
}
