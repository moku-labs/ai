/**
 * @file claude teamclaude mode — the endpoint and the extra env of the
 * `claude -p` child. Pure. `TEAMCLAUDE_CHILD_ENV` is exported from the package
 * root as a value, so other callers of the proxy (the studio's Agent SDK chat)
 * use the same one.
 */
import type { Config } from "../types";

/**
 * Env vars the child gets in teamclaude mode. `CLAUDE_CODE_MAX_RETRIES=1`
 * makes a dead proxy fail fast: claude 2.1.347 retries a refused connection
 * for 184 s by default and for 3.7 s with this value (measured 2026-12-16 on a
 * closed port). The gate then waits for the proxy instead of the CLI.
 *
 * @example
 * ```ts
 * // An Agent SDK chat through the same proxy uses the same fast-failure env.
 * const chatEnv = { ...TEAMCLAUDE_CHILD_ENV, ANTHROPIC_BASE_URL: "http://127.0.0.1:3456" };
 * ```
 */
export const TEAMCLAUDE_CHILD_ENV = Object.freeze({ CLAUDE_CODE_MAX_RETRIES: "1" } as const);

/** Endpoint and extra env of one `claude -p` child. */
export type ChildEndpoint = {
  /** `ANTHROPIC_BASE_URL` for the child; absent: the CLI's own endpoint. */
  baseUrl?: string;
  /** Extra env vars for the child; present only in teamclaude mode. */
  extraEnv?: Readonly<Record<string, string>>;
};

/**
 * Drops trailing slashes, so `<url>/teamclaude/status` never has a double slash.
 *
 * @param url - A configured URL.
 * @returns The URL without trailing `/`.
 * @example
 * ```ts
 * trimTrailingSlashes("http://127.0.0.1:3456/"); // => "http://127.0.0.1:3456"
 * ```
 */
export function trimTrailingSlashes(url: string): string {
  let result = url;
  while (result.endsWith("/")) result = result.slice(0, -1);
  return result;
}

/**
 * The endpoint and extra env of the child. teamclaude mode: the proxy url and
 * {@link TEAMCLAUDE_CHILD_ENV}. Mode off: `baseUrl` as configured, no extra env.
 *
 * @param config - The claude config.
 * @returns The `baseUrl` and `extraEnv` to pass to `runClaude`; a key is absent when it has no value.
 * @example
 * ```ts
 * childEndpointOf({ ...config, teamclaude: { url: "http://127.0.0.1:3456/" } });
 * // => { baseUrl: "http://127.0.0.1:3456", extraEnv: { CLAUDE_CODE_MAX_RETRIES: "1" } }
 * ```
 */
export function childEndpointOf(config: Config): ChildEndpoint {
  if (config.teamclaude !== undefined) {
    return { baseUrl: trimTrailingSlashes(config.teamclaude.url), extraEnv: TEAMCLAUDE_CHILD_ENV };
  }
  return config.baseUrl === undefined ? {} : { baseUrl: config.baseUrl };
}
