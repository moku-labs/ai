import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GateDeps, TeamclaudeGate } from "../../teamclaude/gate";
import { createTeamclaudeGate } from "../../teamclaude/gate";
import { readTeamclaudeStatus } from "../../teamclaude/status";
import type { StatusServer } from "./fixtures";
import {
  createFakeLog,
  LIMIT_BODY,
  STATUS_LIMIT,
  STATUS_OPEN,
  startStatusServer
} from "./fixtures";

/** Poll interval of every gate here; odd, so a spy can tell the gate's timer from any other. */
const POLL_MS = 23;

/**
 * Waits real time.
 *
 * @param ms - Milliseconds.
 * @returns Resolves after `ms`.
 */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Waits until `check` stops throwing.
 *
 * @param check - An expectation.
 * @returns Resolves when it holds.
 */
function until(check: () => void): Promise<void> {
  return vi.waitFor(check, { timeout: 2000, interval: 5 });
}

describe("createTeamclaudeGate", () => {
  let server: StatusServer;
  let gates: TeamclaudeGate[];

  beforeEach(async () => {
    server = await startStatusServer();
    gates = [];
  });

  afterEach(async () => {
    for (const gate of gates) gate.stop();
    await server.close();
    vi.restoreAllMocks();
  });

  /**
   * A gate on the fake status server, with the real status reader.
   *
   * @param overrides - Deps to replace.
   * @returns The gate and its fake logger.
   */
  function makeGate(overrides: Partial<GateDeps> = {}) {
    const log = createFakeLog();
    const gate = createTeamclaudeGate({
      url: server.url,
      pollMs: POLL_MS,
      log,
      readStatus: readTeamclaudeStatus,
      ...overrides
    });
    gates.push(gate);
    return { gate, log };
  }

  it("is created open and makes no status request on its own", async () => {
    // Bug: a preflight read at creation asked the proxy before any call had failed.
    const { gate } = makeGate();

    await sleep(POLL_MS * 4);

    expect(gate.state().status).toBe("open");
    expect(server.count()).toBe(0);
  });

  it("resolves waitOpen at once from the cache when open, without a status request", async () => {
    // Bug: waitOpen read the status before every call.
    const { gate } = makeGate();

    await gate.waitOpen();
    await gate.waitOpen(new AbortController().signal);

    expect(server.count()).toBe(0);
  });

  it("serves 100 concurrent waiters with one request per tick and none once open", async () => {
    // Bug: one poller per waiter meant 100 status requests per tick against the proxy.
    server.reply(STATUS_LIMIT);
    const { gate } = makeGate();
    gate.close("offline");
    let resolved = 0;
    const waiting = Array.from({ length: 100 }, async () => {
      await gate.waitOpen();
      resolved += 1;
    });

    await until(() => expect(server.count()).toBeGreaterThanOrEqual(2));

    expect(resolved).toBe(0);
    expect(server.count()).toBeLessThan(10);
    expect(server.maxInFlight()).toBe(1);

    server.reply(STATUS_OPEN);
    await Promise.all(waiting);
    const requestsWhenOpened = server.count();
    await sleep(POLL_MS * 4);

    expect(gate.state().status).toBe("open");
    expect(server.count()).toBe(requestsWhenOpened);
  });

  it("asks status exactly once per tick for 100 waiters, and never while open (fake clock)", async () => {
    // Bug: requests scaled with the number of waiting calls, not with the poll interval.
    vi.useFakeTimers();
    try {
      let answer: "limit" | "open" = "limit";
      const readStatus = vi.fn(async () => answer);
      const { gate } = makeGate({ readStatus });
      gate.close("offline");
      const waiting = Array.from({ length: 100 }, () => gate.waitOpen());

      for (let tick = 1; tick <= 3; tick += 1) {
        await vi.advanceTimersByTimeAsync(POLL_MS);
        expect(readStatus).toHaveBeenCalledTimes(tick);
      }

      answer = "open";
      await vi.advanceTimersByTimeAsync(POLL_MS);
      await Promise.all(waiting);
      await vi.advanceTimersByTimeAsync(POLL_MS * 10);
      await gate.waitOpen();

      expect(readStatus).toHaveBeenCalledTimes(4);
      expect(gate.state().status).toBe("open");
    } finally {
      vi.useRealTimers();
    }
  });

  it("logs one gate-closed and starts one timer for 16 concurrent close calls", async () => {
    // Bug: every close() logged and started its own interval.
    const timers = vi.spyOn(globalThis, "setInterval");
    const { gate, log } = makeGate();

    for (let index = 0; index < 16; index += 1) gate.close("offline");

    expect(timers.mock.calls.filter(call => call[1] === POLL_MS)).toHaveLength(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith("claude:teamclaude:gate-closed", { reason: "offline" });
  });

  it("keeps one request in flight when the status answers slower than pollMs", async () => {
    // Bug: a tick that found a request in flight started another, piling up on a slow proxy.
    server.reply({ kind: "json", body: LIMIT_BODY, delayMs: 90 });
    const { gate } = makeGate({ pollMs: 15 });
    gate.close("offline");

    await until(() => expect(server.count()).toBeGreaterThanOrEqual(2));

    expect(server.maxInFlight()).toBe(1);
  });

  it("stays closed on limit and says why", async () => {
    // Bug: any answer opened the gate; a limit answer sent callers into a proxy with no account.
    server.reply(STATUS_LIMIT);
    const { gate } = makeGate();
    gate.close("offline");

    await until(() => expect(server.count()).toBeGreaterThanOrEqual(2));

    expect(gate.state()).toMatchObject({ status: "closed", reason: "limit" });
  });

  it("changes the reason of a closed gate, keeps since and logs the new reason", async () => {
    // Bug: a reason change reset `since`, so the closed time on the status line restarted.
    let tickOfClock = 1000;
    server.reply(STATUS_LIMIT);
    const { gate, log } = makeGate({ now: () => (tickOfClock += 1) });
    gate.close("offline");
    const { since } = gate.state();

    await until(() => expect(gate.state()).toMatchObject({ reason: "limit" }));

    expect(gate.state()).toEqual({ status: "closed", reason: "limit", since });
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenLastCalledWith("claude:teamclaude:gate-closed", { reason: "limit" });
  });

  it("calls onSilent on an offline tick only", async () => {
    // Bug: the proxy was spawned on a limit answer too, starting a second proxy next to a live one.
    server.reply(STATUS_LIMIT);
    const onSilent = vi.fn();
    const { gate } = makeGate({ onSilent });
    gate.close("limit");

    await until(() => expect(server.count()).toBeGreaterThanOrEqual(2));
    expect(onSilent).not.toHaveBeenCalled();

    server.reply({ kind: "raw", status: 503, text: "" });
    await until(() => expect(onSilent).toHaveBeenCalled());
    expect(gate.state()).toMatchObject({ reason: "offline" });

    onSilent.mockClear();
    server.reply(STATUS_OPEN);
    await until(() => expect(gate.state().status).toBe("open"));
    expect(onSilent).not.toHaveBeenCalled();
  });

  it("opens on a name: resolves the waiters, logs gate-open and stops polling", async () => {
    // Bug: the interval kept running after the gate opened.
    const { gate, log } = makeGate();
    gate.close("offline");
    const waiting = gate.waitOpen();

    await waiting;
    const requests = server.count();
    await sleep(POLL_MS * 4);

    expect(gate.state().status).toBe("open");
    expect(server.count()).toBe(requests);
    expect(log.info).toHaveBeenCalledWith("claude:teamclaude:gate-open", {
      closedMs: expect.any(Number)
    });
  });

  it("rejects an aborted waiter with signal.reason and leaves the others waiting", async () => {
    // Bug: abort rejected every waiter, or never rejected and held the build forever.
    server.reply(STATUS_LIMIT);
    const { gate } = makeGate();
    gate.close("offline");
    const controller = new AbortController();
    const reason = new DOMException("paused", "AbortError");
    const aborted = gate.waitOpen(controller.signal);
    let otherOpened = false;
    const other = gate.waitOpen().then(() => {
      otherOpened = true;
    });

    controller.abort(reason);

    await expect(aborted).rejects.toBe(reason);
    expect(otherOpened).toBe(false);
    server.reply(STATUS_OPEN);
    await other;
  });

  it("rejects at once with signal.reason for an already-aborted signal", async () => {
    // Bug: a pre-aborted signal waited for the next poll before noticing.
    server.reply(STATUS_LIMIT);
    const { gate } = makeGate();
    gate.close("offline");
    const reason = new Error("already paused");

    await expect(gate.waitOpen(AbortSignal.abort(reason))).rejects.toBe(reason);
    expect(server.count()).toBe(0);
  });

  it("rejects waiters on stop and makes no further status request", async () => {
    // Bug: app.stop() left callers waiting and the timer polling a proxy nobody asks about.
    server.reply(STATUS_LIMIT);
    const { gate } = makeGate();
    gate.close("offline");
    const waiting = gate.waitOpen();

    gate.stop();

    await expect(waiting).rejects.toThrow("[ai] claude stopped while waiting for teamclaude.");
    const requests = server.count();
    await sleep(POLL_MS * 4);
    expect(server.count()).toBe(requests);
  });

  it("raises no unhandled rejection when a gate closed without waiters is stopped", async () => {
    // Bug: stop() rejected `opened` with nobody attached, killing the process on Node's default.
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const { gate } = makeGate();
      gate.close("limit");

      gate.stop();
      await sleep(20);

      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("refs the poll timer only while a call waits", async () => {
    // Bug: an unref'd timer let the process exit under a waiting call; a ref'd one kept an idle app alive.
    const timers = vi.spyOn(globalThis, "setInterval");
    server.reply(STATUS_LIMIT);
    const { gate } = makeGate();
    gate.close("offline");
    const timer = timers.mock.results.find(
      (_result, index) => timers.mock.calls[index]?.[1] === POLL_MS
    )?.value as NodeJS.Timeout;
    expect(timer.hasRef()).toBe(false);

    const controller = new AbortController();
    const waiting = gate.waitOpen(controller.signal);
    expect(timer.hasRef()).toBe(true);

    controller.abort();
    await waiting.catch(() => undefined);
    expect(timer.hasRef()).toBe(false);
  });

  it("drops a trailing slash of the url from the status path", async () => {
    // Bug: `http://host:3456/` + `/teamclaude/status` asked for `//teamclaude/status` and read "offline".
    const { gate } = makeGate({ url: `${server.url}/` });
    gate.close("offline");

    await gate.waitOpen();

    expect(new Set(server.paths())).toEqual(new Set(["/teamclaude/status"]));
  });
});
