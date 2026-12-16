/**
 * @file claude teamclaude mode — the launcher of the proxy. The only file that
 * spawns `teamclaude` (`cli.ts` is the only spawner of `claude`). It starts
 * `<bin> server --headless` detached, with stdout and stderr in one log file,
 * and leaves it running when the app stops. It never installs and never logs in.
 * It is called only from a poll tick that found the status silent, and only
 * when `teamclaude.ensure` is on.
 */
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import path from "node:path";
import type { LogApi } from "@moku-labs/common";

/** No new spawn within this long of the last one, ms. */
export const SPAWN_COOLDOWN_MS = 60_000;

/** Inputs for {@link createTeamclaudeLauncher}. */
export type LauncherOptions = {
  /** Executable to spawn, e.g. `"teamclaude"`. */
  bin: string;
  /** File that gets the child's stdout and stderr. */
  logFile: string;
  /** Structured logger. */
  log: LogApi;
  /** The proxy URL, named in the no-answer warning. */
  url: string;
  /** Cooldown between spawns, ms. Default: {@link SPAWN_COOLDOWN_MS}. */
  cooldownMs?: number | undefined;
};

/** The launcher: one call, safe to repeat. */
export type TeamclaudeLauncher = {
  /** Spawns the proxy unless ours is alive or the cooldown has not passed. Never throws. */
  ensure: () => void;
};

/** Log files this process has already truncated; the first spawn clears the file, later ones append. */
const truncatedLogs = new Set<string>();

/**
 * Opens the log file for the child: truncated on the first spawn of this
 * process, appended afterwards. Creates the directory.
 *
 * @param logFile - Path of the log file.
 * @returns The open file descriptor; the caller closes it.
 * @example
 * ```ts
 * const descriptor = openLogFile("/tmp/teamclaude.log");
 * ```
 */
function openLogFile(logFile: string): number {
  mkdirSync(path.dirname(logFile), { recursive: true });
  const flags = truncatedLogs.has(logFile) ? "a" : "w";
  truncatedLogs.add(logFile);
  return openSync(logFile, flags);
}

/**
 * Creates the launcher. `ensure()` starts at most one proxy at a time: it does
 * nothing while the child it started is alive (and warns once per child that
 * the proxy still does not answer, naming the port rule), and nothing within
 * `cooldownMs` of the last spawn. A missing binary logs one error.
 *
 * teamclaude has no `--port` flag: it reads its port from
 * `~/.config/teamclaude.json` (`proxy.port`), which must match the url's port.
 *
 * @param options - Binary, log file, logger, url and cooldown.
 * @returns The launcher.
 * @example
 * ```ts
 * const launcher = createTeamclaudeLauncher({ bin: "teamclaude", logFile: "/tmp/teamclaude.log", log, url: "http://127.0.0.1:3456" });
 * launcher.ensure(); // spawns `teamclaude server --headless`, detached
 * ```
 */
export function createTeamclaudeLauncher(options: LauncherOptions): TeamclaudeLauncher {
  const { bin, logFile, log, url } = options;
  const cooldownMs = options.cooldownMs ?? SPAWN_COOLDOWN_MS;
  let isAlive = false;
  let hasWarned = false;
  let isMissingLogged = false;
  let lastSpawnAt: number | undefined;

  const reportSpawnError = (error: NodeJS.ErrnoException): void => {
    isAlive = false;
    if (error.code !== "ENOENT") {
      log.error("claude:teamclaude:spawn-failed", { bin, code: error.code ?? error.message });
      return;
    }

    if (isMissingLogged) return;
    isMissingLogged = true;
    log.error("claude:teamclaude:missing", { bin });
  };

  const start = (): void => {
    lastSpawnAt = Date.now();
    hasWarned = false;

    let descriptor: number;
    try {
      descriptor = openLogFile(logFile);
    } catch (error) {
      log.error("claude:teamclaude:log-failed", { log: logFile, error: String(error) });
      return;
    }

    const child = spawn(bin, ["server", "--headless"], {
      detached: true,
      stdio: ["ignore", descriptor, descriptor],
      env: process.env // @env-allow passthrough to the teamclaude child
    });
    closeSync(descriptor);
    isAlive = true;
    child.on("error", reportSpawnError);
    child.on("exit", () => {
      isAlive = false;
    });
    child.unref();
    if (child.pid !== undefined)
      log.info("claude:teamclaude:spawned", { pid: child.pid, log: logFile });
  };

  const warnNoAnswer = (): void => {
    if (hasWarned) return;
    hasWarned = true;
    log.warn("claude:teamclaude:no-answer", {
      url,
      log: logFile,
      hint: "teamclaude has no --port flag: it reads proxy.port from ~/.config/teamclaude.json. Make the port in teamclaude.url match it."
    });
  };

  const ensure = (): void => {
    if (isAlive) {
      warnNoAnswer();
      return;
    }

    const isCoolingDown = lastSpawnAt !== undefined && Date.now() - lastSpawnAt < cooldownMs;
    if (!isCoolingDown) start();
  };

  return { ensure };
}
