/**
 * @file claude provider plugin — types (Config/API), the provider error
 * types (the classes live in `./errors`), and the domain context type shared
 * by `api.ts` and `prompt/handler.ts`.
 */
import type { EnvApi, LogApi } from "@moku-labs/common";
import type { PluginCtx } from "@moku-labs/core";
import type { RegistryApi, registryPlugin } from "../registry";
import type {
  RetryableProviderError as RetryableProviderErrorClass,
  TerminalProviderError as TerminalProviderErrorClass
} from "./errors";
import type { TEAMCLAUDE_CHILD_ENV } from "./teamclaude/env";
import type { TeamclaudeGate } from "./teamclaude/gate";

/**
 * teamclaude mode settings (`claude.teamclaude`). Present: the mode is on.
 * `url` is the proxy, e.g. `http://127.0.0.1:3456`; a trailing `/` is dropped.
 *
 * @example
 * ```ts
 * const teamclaude: TeamclaudeConfig = { url: "http://127.0.0.1:3456", ensure: true, pollMs: 15_000 };
 * ```
 */
export type TeamclaudeConfig = {
  /** Base URL of the teamclaude proxy, e.g. `http://127.0.0.1:3456`. */
  url: string;
  /** Spawn `teamclaude server --headless` when a poll finds the status silent. Default: false. */
  ensure?: boolean;
  /** Executable to spawn when `ensure` is on. Default: "teamclaude". */
  bin?: string;
  /** Poll interval while the gate is closed, ms. Default: 30_000. */
  pollMs?: number;
};

/**
 * Why the teamclaude gate is closed: the proxy does not answer (`"offline"`)
 * or every account is at its limit (`"limit"`).
 *
 * @example
 * ```ts
 * const reason: TeamclaudeReason = "limit";
 * ```
 */
export type TeamclaudeReason = "offline" | "limit";

/**
 * State of the teamclaude gate, as `app.claude.teamclaude.state()` returns it.
 * `since` is epoch ms.
 *
 * @example
 * ```ts
 * const state: TeamclaudeState = { status: "closed", reason: "limit", since: 1_765_900_000_000 };
 * ```
 */
export type TeamclaudeState =
  | { status: "off" }
  | { status: "open"; since: number }
  | { status: "closed"; reason: TeamclaudeReason; since: number };

/**
 * Extra env vars the child gets in teamclaude mode (`CLAUDE_CODE_MAX_RETRIES=1`),
 * so a dead proxy fails in seconds, not minutes.
 *
 * @example
 * ```ts
 * const env: TeamclaudeChildEnvironment = { CLAUDE_CODE_MAX_RETRIES: "1" };
 * ```
 */
export type TeamclaudeChildEnvironment = typeof TEAMCLAUDE_CHILD_ENV;

/**
 * claude plugin configuration: which CLI to run, the model fallback and
 * exact-id overrides, the per-call timeout, where per-call temp dirs live,
 * an optional endpoint for the CLI, and the optional teamclaude mode.
 *
 * @example
 * ```ts
 * createApp({ pluginConfigs: { claude: { bin: "claude", textModel: "sonnet", timeoutMs: 120_000 } } });
 * // Route every claude -p call through a local proxy:
 * createApp({ pluginConfigs: { claude: { baseUrl: "http://127.0.0.1:3456" } } });
 * // teamclaude mode: wait while the proxy is down or at its limit, then retry:
 * createApp({ pluginConfigs: { claude: { teamclaude: { url: "http://127.0.0.1:3456", ensure: true } } } });
 * ```
 */
export type Config = {
  /** Claude executable: a bare name looked up on PATH, or a path. Default: "claude". */
  bin: string;
  /** Model when mapping gives none; "" = no --model (the CLI's default). Default: "". */
  textModel: string;
  /** Exact request-model id → claude model, checked before the built-in mapping. Default: {}. */
  modelMap: Record<string, string>;
  /** Kill the CLI (SIGTERM) after this long, ms. Default: 600_000. */
  timeoutMs: number;
  /** Root for per-call temp dirs; "" = os.tmpdir(). Default: "". Kept outside the repo so no project CLAUDE.md is loaded. */
  workDir: string;
  /**
   * Endpoint the CLI talks to, set as `ANTHROPIC_BASE_URL` on the child only,
   * e.g. a local account-rotating proxy at `http://127.0.0.1:3456`. Absent: the
   * CLI's own endpoint. An inherited `ANTHROPIC_BASE_URL` never reaches the child.
   * With `teamclaude` set, the child endpoint is `teamclaude.url` instead.
   */
  baseUrl?: string;
  /**
   * teamclaude mode. Absent: off, the plugin behaves as without it. Present:
   * a gate waits while the proxy is offline or at its limit, and the call is
   * retried once it answers.
   */
  teamclaude?: TeamclaudeConfig;
};

/** Plugin state: the teamclaude gate, created in `onInit` when `config.teamclaude` is set. */
export type State = {
  /** The gate; null when the mode is off. */
  gate: TeamclaudeGate | null;
};

/**
 * `params.reasoning` values a prompt-gen request may carry.
 *
 * @example
 * ```ts
 * const reasoning: Reasoning = "off"; // sent as --effort low
 * ```
 */
export type Reasoning = "off" | "low" | "medium" | "high";

/**
 * Values passed to `claude --effort`.
 *
 * @example
 * ```ts
 * const effort: Effort = "medium";
 * ```
 */
export type Effort = "low" | "medium" | "high";

/**
 * `meta` of a claude prompt-gen result. Optional fields appear only when
 * they carry a value: `model` when `--model` was passed, `effort` when
 * `--effort` was passed, `modelRequested` when the request named a model,
 * `ignored` when the request set fields claude cannot honour.
 *
 * @example
 * ```ts
 * const meta: ClaudePromptMeta = {
 *   provider: "claude",
 *   model: "claude-opus-5-5",
 *   modelRequested: "anthropic/claude-opus-5.5",
 *   effort: "low",
 *   listCostUsd: 0.114_22,
 *   usage: { inputTokens: 12, outputTokens: 3 }
 * };
 * ```
 */
export type ClaudePromptMeta = {
  /** Provider name. */
  provider: "claude";
  /** Mapped model passed as `--model`. Absent: the CLI's default model. */
  model?: string;
  /** Model id as the request named it. */
  modelRequested?: string;
  /** Level passed as `--effort`. Absent: no `--effort` flag. */
  effort?: Effort;
  /** The CLI's own list price (`total_cost_usd`), for reference only. */
  listCostUsd: number;
  /** Token usage reported by the CLI. */
  usage: {
    /** Input tokens. */
    inputTokens: number;
    /** Output tokens. */
    outputTokens: number;
  };
  /** Request fields claude ignores, e.g. `["temperature"]`. */
  ignored?: string[];
};

/**
 * Provider info returned by `app.claude.info()`.
 *
 * @example
 * ```ts
 * const info: ClaudeInfo = { provider: "claude", configured: true };
 * ```
 */
export type ClaudeInfo = {
  /** Provider name. */
  provider: "claude";
  /** True when `config.bin` resolves to an existing file (directly or on PATH). */
  configured: boolean;
};

/**
 * The teamclaude gate as `app.claude.teamclaude`. Other callers of the same
 * proxy (an Agent SDK chat, for example) wait on the same gate and close it on
 * the same failures. Mode off: `waitOpen` resolves at once, `state()` is
 * `{ status: "off" }` and `close` does nothing.
 *
 * @example
 * ```ts
 * app.claude.teamclaude.state(); // => { status: "open", since: 1765900000000 }
 * ```
 */
export type TeamclaudeApi = {
  /**
   * Resolves when the gate is open: at once when it is open or the mode is
   * off, else after a poll finds the proxy serving. No cap on the wait.
   *
   * @param signal - Abort signal; aborting rejects with `signal.reason`.
   * @returns Resolves once calls may go through the proxy.
   * @example
   * ```ts
   * // An Agent SDK chat must not start while every account is at its limit.
   * await app.claude.teamclaude.waitOpen(controller.signal);
   * await runChat();
   * ```
   */
  waitOpen(signal?: AbortSignal): Promise<void>;
  /**
   * The gate right now, from the cache; never reads the proxy.
   *
   * @returns `off`, `open`, or `closed` with the reason and the time it closed.
   * @example
   * ```ts
   * // Show why a chat is held back.
   * const gate = app.claude.teamclaude.state();
   * const label = gate.status === "closed" ? `waiting: ${gate.reason}` : gate.status;
   * ```
   */
  state(): TeamclaudeState;
  /**
   * Closes the gate after a call saw the proxy fail. The first close starts the
   * single poller; later ones only update the reason. No-op when the mode is off.
   *
   * @param reason - `"offline"` when the proxy did not answer, `"limit"` when every account is used up.
   * @example
   * ```ts
   * // An Agent SDK chat got ECONNREFUSED: tell every waiter to hold.
   * app.claude.teamclaude.close("offline");
   * ```
   */
  close(reason: TeamclaudeReason): void;
};

/**
 * Public API surface of the `claude` plugin, exposed as `app.claude`. The
 * real capability surface is the registered `PromptGenHandler`, used through
 * `app.promptGen` and `app.runner`.
 *
 * @example
 * ```ts
 * app.claude.info(); // => { provider: "claude", configured: true }
 * ```
 */
export type ClaudeApi = {
  /**
   * The teamclaude gate (all three members are inert when `config.teamclaude` is absent).
   *
   * @example
   * ```ts
   * // Before an Agent SDK chat, hold while the proxy is down or every account is at its limit.
   * await app.claude.teamclaude.waitOpen(signal);
   * ```
   */
  teamclaude: TeamclaudeApi;
  /**
   * Provider health/info for `moku status` and docs. A path-like `bin` is
   * checked directly; a bare name is searched in PATH, read through `ctx.env`.
   *
   * @returns Whether the Claude Code CLI is found.
   * @example
   * ```ts
   * // Before a scoring run, check that Claude Code is installed on this machine.
   * const { configured } = app.claude.info();
   * // configured: false when "claude" is not on PATH, so promptGen will fall back
   * ```
   */
  info(): ClaudeInfo;
};

// Type aliases, not `export type { … } from "./errors"`: the .d.ts bundler turns a type-only
// class re-export back into `declare class`, so `Claude.X` would pass tsc as a value that is
// `undefined` at runtime. The classes ship as values in `ClaudeErrors` from the package root.
/** Instance type of the retryable provider error; the class is `ClaudeErrors.RetryableProviderError`. */
export type RetryableProviderError = RetryableProviderErrorClass;
/** Instance type of the terminal provider error; the class is `ClaudeErrors.TerminalProviderError`. */
export type TerminalProviderError = TerminalProviderErrorClass;

/** The registry's public surface — declared once in `../registry` and re-exported for this plugin's consumers. */
export type { RegistryApi } from "../registry";

/**
 * Domain context shared by `api.ts`, `prompt/handler.ts` and `teamclaude/`:
 * `config`, `state` (the gate) and `emit` from `PluginCtx`, `require`
 * narrowed to the registry, and the injected `env`/`log` core APIs.
 */
export type ClaudeContext = PluginCtx<Config, State> & {
  /** Resolves a dependency plugin's API by instance reference. */
  require: (plugin: typeof registryPlugin) => RegistryApi;
  /** Resolved-environment accessor — used to read PATH for `info()`. */
  env: EnvApi;
  /** Structured logger — model and text length only, never the prompt or the answer. */
  log: LogApi;
};
