/**
 * @file claude teamclaude mode — wiring: builds the gate from the plugin
 * config (or none when the mode is off) and gives it the status reader and,
 * with `ensure`, the proxy launcher.
 */
import { tmpdir } from "node:os";
import path from "node:path";
import type { ClaudeContext } from "../types";
import { trimTrailingSlashes } from "./env";
import type { TeamclaudeGate } from "./gate";
import { createTeamclaudeGate } from "./gate";
import { createTeamclaudeLauncher } from "./server";
import { readTeamclaudeStatus } from "./status";

/** Poll interval while the gate is closed, ms. */
const DEFAULT_POLL_MS = 30_000;

/** Executable spawned by `ensure`. */
const DEFAULT_TEAMCLAUDE_BIN = "teamclaude";

/** Name of the proxy's log file inside `workDir` (or the OS temp dir). */
const LOG_FILE_NAME = "teamclaude.log";

/**
 * Creates the teamclaude gate for a plugin instance, open. Mode off
 * (`config.teamclaude` absent): no gate. With `ensure`, a poll that finds the
 * proxy silent spawns `teamclaude server --headless`, logging to
 * `<workDir or os.tmpdir()>/teamclaude.log`.
 *
 * @param ctx - Plugin context (config, log).
 * @returns The gate, or null when the mode is off.
 * @example
 * ```ts
 * ctx.state.gate = createGateFor(ctx);
 * ```
 */
export function createGateFor(ctx: ClaudeContext): TeamclaudeGate | null {
  const { teamclaude, workDir } = ctx.config;
  // eslint-disable-next-line unicorn/no-null -- State.gate is `TeamclaudeGate | null`; null means mode off
  if (teamclaude === undefined) return null;

  const url = trimTrailingSlashes(teamclaude.url);
  const logRoot = workDir === "" ? tmpdir() : path.resolve(workDir);
  const launcher =
    teamclaude.ensure === true
      ? createTeamclaudeLauncher({
          bin: teamclaude.bin ?? DEFAULT_TEAMCLAUDE_BIN,
          logFile: path.join(logRoot, LOG_FILE_NAME),
          log: ctx.log,
          url
        })
      : undefined;

  return createTeamclaudeGate({
    url,
    pollMs: teamclaude.pollMs ?? DEFAULT_POLL_MS,
    log: ctx.log,
    readStatus: readTeamclaudeStatus,
    onSilent: launcher?.ensure
  });
}
