import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTeamclaudeLauncher } from "../../teamclaude/server";
import { createFakeLog, writeFakeTeamclaude } from "./fixtures";

const PROXY_URL = "http://127.0.0.1:3456";

/**
 * Whether a process is alive.
 *
 * @param pid - Process id.
 * @returns True when the process exists.
 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("createTeamclaudeLauncher", () => {
  let root: string;
  let logFile: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "moku-claude-server-"));
    logFile = path.join(root, "nested", "teamclaude.log");
  });

  afterEach(() => {
    // The fake proxy is detached on purpose; a test that leaves one running must not leak it.
    try {
      process.kill(Number(readFileSync(path.join(root, "pid.txt"), "utf8")));
    } catch {
      // Already gone, or never started.
    }
    rmSync(root, { recursive: true, force: true });
  });

  /**
   * Waits until the child of the last spawn has exited.
   *
   * @returns Resolves when the recorded pid is gone.
   */
  function untilExited(): Promise<void> {
    return vi.waitFor(
      () => {
        const pid = Number(readFileSync(path.join(root, "pid.txt"), "utf8"));
        expect(isAlive(pid)).toBe(false);
      },
      { timeout: 3000, interval: 10 }
    );
  }

  /**
   * Waits until the log file has `text` in it.
   *
   * @param text - Expected fragment.
   * @returns Resolves when it is there.
   */
  function untilLogged(text: string): Promise<void> {
    return vi.waitFor(() => expect(readFileSync(logFile, "utf8")).toContain(text), {
      timeout: 3000,
      interval: 10
    });
  }

  it("spawns `<bin> server --headless` and sends its output to the log file", async () => {
    // Bug: wrong argv started the interactive TUI, which hangs without a terminal.
    const bin = writeFakeTeamclaude(root, "echo proxy-listening");
    const log = createFakeLog();

    createTeamclaudeLauncher({ bin, logFile, log, url: PROXY_URL, cooldownMs: 0 }).ensure();

    await untilLogged("proxy-listening");
    expect(readFileSync(path.join(root, "argv.txt"), "utf8")).toBe("server\n--headless\n");
    expect(log.info).toHaveBeenCalledWith("claude:teamclaude:spawned", {
      pid: expect.any(Number),
      log: logFile
    });
  });

  it("truncates an old log on the first spawn and appends on the second", async () => {
    // Bug: the log kept yesterday's output, or the second spawn erased the first one's last words.
    const bin = writeFakeTeamclaude(root, "echo proxy-line");
    const launcher = createTeamclaudeLauncher({
      bin,
      logFile,
      log: createFakeLog(),
      url: PROXY_URL,
      cooldownMs: 0
    });
    mkdirSync(path.dirname(logFile), { recursive: true });
    writeFileSync(logFile, "OLD\n");

    launcher.ensure();
    await untilLogged("proxy-line");
    await untilExited();
    expect(readFileSync(logFile, "utf8")).toBe("proxy-line\n");

    launcher.ensure();
    await vi.waitFor(() => expect(readFileSync(logFile, "utf8")).toBe("proxy-line\nproxy-line\n"), {
      timeout: 3000,
      interval: 10
    });
  });

  it("starts no second proxy while ours is alive, and warns once that it does not answer", async () => {
    // Bug: every silent poll spawned another proxy, all fighting for the port.
    const bin = writeFakeTeamclaude(root, "exec sleep 30");
    const log = createFakeLog();
    const launcher = createTeamclaudeLauncher({ bin, logFile, log, url: PROXY_URL, cooldownMs: 0 });

    launcher.ensure();
    launcher.ensure();
    launcher.ensure();

    expect(log.info).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(
      "claude:teamclaude:no-answer",
      expect.objectContaining({
        url: PROXY_URL,
        log: logFile,
        hint: expect.stringContaining("teamclaude.json")
      })
    );
  });

  it("starts nothing within the cooldown of the last spawn", async () => {
    // Bug: a proxy that dies at once was respawned on every poll tick.
    const bin = writeFakeTeamclaude(root, "echo once");
    const log = createFakeLog();
    const launcher = createTeamclaudeLauncher({
      bin,
      logFile,
      log,
      url: PROXY_URL,
      cooldownMs: 60_000
    });
    launcher.ensure();
    await untilLogged("once");
    await untilExited();

    launcher.ensure();

    expect(log.info).toHaveBeenCalledTimes(1);
  });

  it("logs one error when the binary is missing, however often it is asked", async () => {
    // Bug: a missing teamclaude logged an error on every poll for as long as the proxy stayed down.
    const log = createFakeLog();
    const launcher = createTeamclaudeLauncher({
      bin: path.join(root, "no-such-teamclaude"),
      logFile,
      log,
      url: PROXY_URL,
      cooldownMs: 0
    });

    launcher.ensure();
    await vi.waitFor(() => expect(log.error).toHaveBeenCalledTimes(1), {
      timeout: 3000,
      interval: 10
    });
    launcher.ensure();
    await new Promise(resolve => setTimeout(resolve, 60));

    expect(log.error).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith("claude:teamclaude:missing", {
      bin: path.join(root, "no-such-teamclaude")
    });
    expect(log.info).not.toHaveBeenCalled();
  });
});
