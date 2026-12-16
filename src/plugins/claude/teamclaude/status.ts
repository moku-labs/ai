/**
 * @file claude teamclaude mode — the status reader. One GET of the proxy's
 * `/teamclaude/status`; every failure reads as "offline". Used only by the
 * gate's poll tick, never before a call.
 */
import { z } from "zod";
import { trimTrailingSlashes } from "./env";

/** What one status read says: the proxy serves, every account is at its limit, or it is silent. */
export type TeamclaudeStatus = "open" | "limit" | "offline";

/** How long one status read may take, ms. */
const STATUS_TIMEOUT_MS = 5000;

/** The one field of the status JSON this plugin reads: the account calls go to, or null at the limit. */
const statusSchema = z.object({ defaultTarget: z.string().nullable() });

/**
 * Reads the proxy's status: `GET <url>/teamclaude/status`, without a key
 * (teamclaude admits a loopback caller). A 2xx JSON with a string
 * `defaultTarget` is "open"; with `defaultTarget: null` it is "limit".
 * Anything else is "offline": refused, timeout, non-2xx, not JSON, key missing.
 * Never rejects.
 *
 * @param url - Proxy base URL, e.g. `http://127.0.0.1:3456`.
 * @param timeoutMs - Give up after this long, ms. Default: 5000.
 * @returns "open", "limit" or "offline".
 * @example
 * ```ts
 * await readTeamclaudeStatus("http://127.0.0.1:3456"); // => "open" when an account is available
 * ```
 */
export async function readTeamclaudeStatus(
  url: string,
  timeoutMs: number = STATUS_TIMEOUT_MS
): Promise<TeamclaudeStatus> {
  try {
    const response = await fetch(`${trimTrailingSlashes(url)}/teamclaude/status`, {
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) return "offline";

    const parsed = statusSchema.safeParse(await response.json());
    if (!parsed.success) return "offline";
    return parsed.data.defaultTarget === null ? "limit" : "open";
  } catch {
    return "offline";
  }
}
