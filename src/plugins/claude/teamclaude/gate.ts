/**
 * @file claude teamclaude mode — the gate. Failure-driven: it is created open,
 * reads no status at start, per call or in `waitOpen`, and only an offline or
 * limit failure of a real call closes it. Closed, it runs ONE poll timer; each
 * tick makes at most one status request, and every waiter shares one `opened`
 * promise. The timer keeps the process alive only while a call waits.
 */
import type { LogApi } from "@moku-labs/common";
import type { TeamclaudeReason, TeamclaudeState } from "../types";
import type { TeamclaudeStatus } from "./status";

/** The gate's own state: open or closed (the mode-off state belongs to the API). */
export type GateState = Exclude<TeamclaudeState, { status: "off" }>;

/** What the gate needs from the outside; every effect is injectable. */
export type GateDeps = {
  /** Proxy base URL, passed to `readStatus` as is. */
  url: string;
  /** Poll interval while closed, ms. The first tick comes this long after the close. */
  pollMs: number;
  /** Structured logger: every state change goes through it. */
  log: LogApi;
  /** Reads the proxy status once. Must not reject. */
  readStatus: (url: string) => Promise<TeamclaudeStatus>;
  /** Called after a poll found the proxy silent ("offline"); the ensure hook, or nothing. */
  onSilent?: (() => void) | undefined;
  /** Clock, epoch ms. Default: `Date.now`. */
  now?: (() => number) | undefined;
};

/** The gate in front of the proxy; one per plugin instance, in `state.gate`. */
export type TeamclaudeGate = {
  /** Resolves when open; rejects with `signal.reason` on abort and with a stop error on `stop()`. */
  waitOpen: (signal?: AbortSignal) => Promise<void>;
  /** The cached state; never reads the proxy. */
  state: () => GateState;
  /** Closes the gate (or updates the reason when it is closed already). */
  close: (reason: TeamclaudeReason) => void;
  /** Clears the poll timer and rejects every waiter. Called by `onStop`. */
  stop: () => void;
};

/** Message of the error that waiters get when the plugin stops. */
const STOPPED_MESSAGE = "[ai] claude stopped while waiting for teamclaude.";

/**
 * Waits for `promise`, or rejects with `signal.reason` as soon as the signal aborts.
 *
 * @param promise - The shared `opened` promise.
 * @param signal - Caller's abort signal, if any.
 * @returns Settles with `promise`, or rejects on abort.
 * @example
 * ```ts
 * await raceAbort(opened.promise, controller.signal);
 * ```
 */
function raceAbort(promise: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) return promise;

  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * Creates the gate, open.
 *
 * @param deps - URL, poll interval, logger, status reader, ensure hook and clock.
 * @returns The gate.
 * @example
 * ```ts
 * const gate = createTeamclaudeGate({ url: "http://127.0.0.1:3456", pollMs: 30_000, log, readStatus: readTeamclaudeStatus });
 * gate.close("offline"); // a call saw the proxy down: waiters hold, one poller starts
 * ```
 */
export function createTeamclaudeGate(deps: GateDeps): TeamclaudeGate {
  const now = deps.now ?? Date.now;
  let current: GateState = { status: "open", since: now() };
  let timer: ReturnType<typeof setInterval> | undefined;
  let opened: PromiseWithResolvers<void> | undefined;
  let waiters = 0;
  let isPolling = false;
  let isStopped = false;

  // A closed gate whose reason changed: keep `since`, log the new reason
  const setReason = (reason: TeamclaudeReason): void => {
    if (current.status !== "closed" || current.reason === reason) return;

    current = { status: "closed", reason, since: current.since };
    deps.log.warn("claude:teamclaude:gate-closed", { reason });
  };

  // The proxy serves again: stop polling, release every waiter
  const openGate = (): void => {
    if (current.status !== "closed") return;

    const closedMs = now() - current.since;
    clearInterval(timer);
    timer = undefined;
    current = { status: "open", since: now() };
    opened?.resolve();
    opened = undefined;
    deps.log.info("claude:teamclaude:gate-open", { closedMs });
  };

  const applyStatus = (status: TeamclaudeStatus): void => {
    if (isStopped) return;
    if (status === "open") {
      openGate();
      return;
    }

    setReason(status);
    if (status === "offline") deps.onSilent?.();
  };

  // One status request at a time: a tick that finds one in flight does nothing
  const tick = async (): Promise<void> => {
    if (isPolling || current.status === "open") return;

    isPolling = true;
    try {
      applyStatus(await deps.readStatus(deps.url));
    } finally {
      isPolling = false;
    }
  };

  const close = (reason: TeamclaudeReason): void => {
    if (isStopped) return;
    if (current.status === "closed") {
      setReason(reason);
      return;
    }

    current = { status: "closed", reason, since: now() };
    opened = Promise.withResolvers<void>();
    // A stop() rejection may have no waiter to observe it: observe it here, ignoring it.
    opened.promise.catch(() => {
      // Ignored: see above.
    });
    deps.log.warn("claude:teamclaude:gate-closed", { reason });

    // The one poller; it must not keep the process alive unless a call waits
    timer = setInterval(() => void tick(), deps.pollMs);
    if (waiters === 0) timer.unref();
  };

  const waitOpen = async (signal?: AbortSignal): Promise<void> => {
    signal?.throwIfAborted();
    if (current.status === "open" || opened === undefined) return;

    waiters += 1;
    timer?.ref();
    try {
      await raceAbort(opened.promise, signal);
    } finally {
      waiters -= 1;
      if (waiters === 0) timer?.unref();
    }
  };

  const stop = (): void => {
    isStopped = true;
    clearInterval(timer);
    timer = undefined;
    opened?.reject(new Error(STOPPED_MESSAGE));
  };

  return { waitOpen, state: () => ({ ...current }), close, stop };
}
