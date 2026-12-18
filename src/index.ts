/**
 * `@moku-labs/ai` — a durable build system for AI-generated assets.
 * Declarative build files in, named artifacts out: any task × any provider,
 * resumable after a crash, incremental across runs, budget-gated.
 *
 * Plugins, in registration (dependency) order, and their options. Every
 * option has a default; override any of them per app with
 * `createApp({ pluginConfigs: { <plugin>: { ... } } })`. Core plugins
 * (`journal`, `store`, `limits`) are registered in `createCoreConfig` and injected as
 * `ctx.journal` / `ctx.store` / `ctx.limits`.
 *
 * | Plugin | Option | Default |
 * |---|---|---|
 * | journal (core) | `path` · `checkpointIntervalMs` · `busyTimeoutMs` | `".moku/journal.db"` · `30_000` · `5000` |
 * | store (core) | `dir` · `algo` | `".moku/store"` · `"sha256"` |
 * | limits (core) | `defaults` · `lanes` | `{ rpm: 60, concurrency: 4, breakerThreshold: 5, breakerCooldownMs: 30_000 }` · `{ "video/apimodels": { concurrency: 2, rpm: 20 }, "video/ark": { concurrency: 3, rpm: 180 } }`. A `lanes` override replaces the whole map: repeat these lanes. |
 * | registry | — | — |
 * | buildfile | `defaultGlob` · `schemaPath` | `"**\/*.moku.yaml"` · `".moku/build.schema.json"` |
 * | runner | `maxAttempts` · `retryBaseMs` · `eventBufferSize` · `pollIntervalMs` · `jobTimeoutMs` · `maxActiveRuns` | `3` · `1000` · `10_000` · `5000` · `1_800_000` · `1` |
 * | voiceover | `defaultProvider` · `defaultFormat` | `"elevenlabs"` · `"mp3"` |
 * | dialogue | `defaultProvider` | `"elevenlabs"` |
 * | translate | `defaultProvider` | `"openai"` |
 * | promptGen | `defaultProvider` · `fallback` | `"openai"` · `[]` |
 * | image | `defaultProvider` | `"codex"` |
 * | video | `defaultProvider` · `pollIntervalMs` | `"fal"` · `5000` |
 * | music | `defaultProvider` · `pollIntervalMs` | `"fal"` · `5000` |
 * | upscale | `defaultProvider` · `pollIntervalMs` | `"fal"` · `5000` |
 * | sfx | `defaultProvider` | `"elevenlabs"` |
 * | sprite | `defaultProvider` | `"fal"` |
 * | asset | `defaultProvider` · `pollIntervalMs` | `"ark"` · `3000` |
 * | watch | `defaultProvider` | `"openai"` |
 * | elevenlabs | `apiKeyEnv` · `baseUrl` · `defaultModel` · `dialogueMaxChars` · `timeoutMs` · `musicTimeoutMs` · `dialogueTimeoutMs` · `priceOverrides` | `"ELEVENLABS_API_KEY"` · `"https://api.elevenlabs.io"` · `"eleven_multilingual_v2"` · `2000` · `60_000` · `600_000` · `180_000` · `{}` |
 * | openai | `apiKeyEnv` · `baseUrl` · `models` · `timeoutMs` · `promptGenTimeoutMs` · `imageTimeoutMs` · `watchTimeoutMs` · `imagePriceOverrides` · `priceOverrides` | `"OPENAI_API_KEY"` · SDK default · `{ tts: "gpt-4o-mini-tts", chat: "gpt-4o-mini" }` · `60_000` · `900_000` · `300_000` · `600_000` · `{}` · `{}` |
 * | anthropic | `apiKeyEnv` · `baseUrl` · `model` · `maxTokens` · `timeoutMs` · `priceOverrides` | `"ANTHROPIC_API_KEY"` · SDK default · `"claude-opus-5-5"` · `32_000` · `900_000` · `{}` |
 * | codex | `bin` · `model` · `reasoningEffort` · `timeoutMs` · `workDir` · `priceOverrides` · `textModel` · `modelMap` | `"codex"` · `"gpt-6-astra"` · `"low"` · `600_000` · `".moku/tmp"` · `{}` · `""` · `{}` |
 * | claude | `bin` · `textModel` · `modelMap` · `timeoutMs` · `workDir` · `baseUrl` · `teamclaude` | `"claude"` · `""` · `{}` · `600_000` · `""` (OS temp dir) · absent · absent (mode off) |
 * | fal | `apiKeyEnv` · `queueUrl` · `uploadUrl` · `upload` · `timeoutMs` · `priceOverrides` · `runUrl` · `imageDefaultModel` · `llmDefaultModel` · `pollIntervalMs` · `jobTimeoutMs` · `requestLog` | `"FAL_KEY"` · `"https://queue.fal.run"` · fal storage initiate URL · `"storage"` · `60_000` · `{}` · `"https://fal.run"` · `"gpt-image-2.5"` · `"anthropic/claude-opus-5.5"` · `2000` · `900_000` · `""` (off) |
 * | apimodels | `apiKeyEnv` · `baseUrl` · `assetGroup` · `timeoutMs` · `priceOverrides` | `"APIMODELS_API_KEY"` · `"https://api.apimodels.app/v1"` · `"moku-ai"` · `60_000` · `{}` |
 * | ark | `region` · `apiKeyEnv` · `accessKeyEnv` · `secretKeyEnv` · `baseUrl` · `controlUrl` · `groupId` · `groupName` · `timeoutMs` · `downloadTimeoutMs` · `priceOverrides` · `cnyPerUsd` | `"intl"` · `"ARK_API_KEY"` · `"ARK_ACCESS_KEY"` · `"ARK_SECRET_KEY"` · `null` · `null` · `null` · `"moku-ai"` · `60_000` · `300_000` · `{}` · `7.1` |
 * | compose | `provider` · `maxRepairAttempts` | `"openai"` · `2` |
 * | cli | `plain` | `false` (auto on when not a TTY or `NO_COLOR`) |
 * | env (core) | `providers` | `[processEnv(), dotenv(".env.local")]`: shell first, then `.env.local` in the cwd |
 *
 * Types ship as per-plugin namespaces (`Fal.RetryableProviderError`); the
 * provider error classes ship as values in `AnthropicErrors`, `ApimodelsErrors`, `ArkErrors`,
 * `ClaudeErrors`, `CodexErrors`, `ElevenlabsErrors`, `FalErrors` and
 * `OpenaiErrors` for `instanceof` checks.
 *
 * @example
 * ```ts
 * import { createApp } from "@moku-labs/ai";
 *
 * const app = createApp({ pluginConfigs: { fal: { upload: "data-uri" } } });
 * await app.start();
 * const { totalUsd } = await app.runner.estimate({ files: "ep01.moku.yaml" });
 * await app.runner.run({ files: "ep01.moku.yaml", maxCostUsd: totalUsd * 1.2 });
 * await app.runner.export({ outDir: "out" });
 * await app.stop();
 * ```
 */
// biome-ignore-all assist/source/organizeImports: manifest section order (Framework API → Plugins → Helpers → Types → Errors) is mandated by spec/04 §4
import { dotenv, processEnv } from "@moku-labs/common";
import type { AnyPluginInstance } from "@moku-labs/core";
import { coreConfig, createCore } from "./config";
import {
  anthropicPlugin,
  apimodelsPlugin,
  arkPlugin,
  assetPlugin,
  buildfilePlugin,
  claudePlugin,
  cliPlugin,
  codexPlugin,
  composePlugin,
  dialoguePlugin,
  elevenlabsPlugin,
  falPlugin,
  imagePlugin,
  musicPlugin,
  openaiPlugin,
  promptGenPlugin,
  registryPlugin,
  runnerPlugin,
  sfxPlugin,
  spritePlugin,
  translatePlugin,
  upscalePlugin,
  videoPlugin,
  voiceoverPlugin,
  watchPlugin
} from "./plugins";

const framework = createCore(coreConfig, {
  // Dependency order: every plugin appears after everything it depends on.
  plugins: [
    registryPlugin,
    buildfilePlugin,
    runnerPlugin,
    voiceoverPlugin,
    dialoguePlugin,
    translatePlugin,
    promptGenPlugin,
    imagePlugin,
    videoPlugin,
    musicPlugin,
    upscalePlugin,
    sfxPlugin,
    spritePlugin,
    assetPlugin,
    watchPlugin,
    elevenlabsPlugin,
    openaiPlugin,
    anthropicPlugin,
    codexPlugin,
    claudePlugin,
    falPlugin,
    apimodelsPlugin,
    arkPlugin,
    composePlugin,
    cliPlugin
  ],
  // Framework default plugin configuration.
  // Consumer apps override specific values via createApp({ pluginConfigs: { ... } }).
  pluginConfigs: {
    // Provider keys (FAL_KEY, APIMODELS_API_KEY, ELEVENLABS_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, ARK_API_KEY, ARK_ACCESS_KEY, ARK_SECRET_KEY) and PATH:
    // the process environment first, then `.env.local` in the working directory.
    env: { providers: [processEnv(), dotenv(".env.local")] },
    // apimodels.app documents no rate limits: a conservative lane until real limits are known.
    // BytePlus individual accounts allow 3 concurrent Seedance 2.x tasks and 180 RPM (enterprise: 10 / 600).
    // Source: docs.byteplus.com/en/docs/modelark/seedance-2-0 (rate limits).
    limits: {
      lanes: {
        "video/apimodels": { concurrency: 2, rpm: 20 },
        "video/ark": { concurrency: 3, rpm: 180 }
      }
    }
  }
});

// ─── Framework API ────────────────────────────────────────────
/**
 * Creates a Layer-3 consumer app composed on `@moku-labs/ai`.
 *
 * @param options - Extra `plugins`, `pluginConfigs` overrides, and the `onReady` / `onError` / `onStart` / `onStop` callbacks.
 * @returns The app, with every plugin API mounted by name (`app.runner`, `app.journal`, ...).
 * @example
 * ```ts
 * const app = createApp({});
 * await app.start();
 * ```
 */
export const createApp = framework.createApp;

/**
 * Plugin factory for Layer-3 consumers authoring custom plugins against this framework.
 *
 * @param name - Unique plugin name; the app mounts its API under this key.
 * @param spec - Plugin spec: `config`, `depends`, `createState`, `api`, `hooks` and lifecycle.
 * @returns The plugin instance, ready for `createApp({ plugins: [...] })`.
 * @example
 * ```ts
 * const myPlugin = createPlugin("my", { api: () => ({}) });
 * ```
 */
export const createPlugin = framework.createPlugin;

/**
 * The shape of a project's `moku.config.ts`: the `plugins` and `pluginConfigs` of `createApp`'s
 * options, nothing else. The `moku` bin loads the file's default export and passes it to
 * `createApp`. `P` is the tuple of extra plugins, so their `pluginConfigs` keys stay typed.
 *
 * @example
 * ```ts
 * const config: ProjectConfig = { pluginConfigs: { ark: { region: "cn" } } };
 * ```
 */
export type ProjectConfig<P extends readonly AnyPluginInstance[] = readonly AnyPluginInstance[]> =
  Pick<NonNullable<Parameters<typeof createApp<P>>[0]>, "plugins" | "pluginConfigs">;

/**
 * Types a project's `moku.config.ts`. Returns the config unchanged; the value is the editor
 * check: an unknown `pluginConfigs` key or a wrong option type is a compile error, also for the
 * custom plugins listed in `plugins`. Pass no type arguments.
 *
 * @param config - The extra `plugins` and the `pluginConfigs` overrides.
 * @returns The same config object.
 * @example
 * ```ts
 * // moku.config.ts in the project root: `moku run` and every other command now see it.
 * export default defineConfig({ pluginConfigs: { ark: { region: "cn" }, fal: { upload: "data-uri" } } });
 * ```
 */
export function defineConfig<const P extends readonly AnyPluginInstance[] = readonly []>(
  config: ProjectConfig<P>
): ProjectConfig<P> {
  return config;
}

// ─── Plugins ──────────────────────────────────────────────────
export {
  anthropicPlugin,
  apimodelsPlugin,
  arkPlugin,
  assetPlugin,
  buildfilePlugin,
  claudePlugin,
  cliPlugin,
  codexPlugin,
  composePlugin,
  dialoguePlugin,
  elevenlabsPlugin,
  falPlugin,
  imagePlugin,
  journalPlugin,
  limitsPlugin,
  musicPlugin,
  openaiPlugin,
  promptGenPlugin,
  registryPlugin,
  runnerPlugin,
  sfxPlugin,
  spritePlugin,
  storePlugin,
  translatePlugin,
  upscalePlugin,
  videoPlugin,
  voiceoverPlugin,
  watchPlugin
} from "./plugins";

// ─── Helpers ──────────────────────────────────────────────────
export { defineBuild } from "./plugins/buildfile";
export { ASSET_MIME, encodeAssetRecord, parseAssetRecord } from "./plugins/asset/contract";
export {
  isPromptGenUnavailable,
  PromptGenUnavailableError,
  ToolArgumentsError
} from "./plugins/promptGen/contract";
export { runToolLoop } from "./plugins/promptGen/loop/run";

// ─── Types (per-plugin namespaces: `Runner.RunResult`, `Video.VideoRequest`, …) ──
export {
  Anthropic,
  Apimodels,
  Ark,
  Asset,
  Buildfile,
  Claude,
  Cli,
  Codex,
  Compose,
  Dialogue,
  Elevenlabs,
  Fal,
  Image,
  Journal,
  Limits,
  Music,
  Openai,
  PromptGen,
  Runner,
  Sfx,
  Sprite,
  Store,
  Translate,
  Upscale,
  Video,
  Voiceover,
  Watch
} from "./plugins";

// ─── Errors (per-provider runtime classes: `FalErrors.RetryableProviderError`, …) ──
/** Anthropic provider error classes as runtime values, for `instanceof` checks. */
export * as AnthropicErrors from "./plugins/anthropic/errors";
/** Apimodels provider error classes as runtime values, for `instanceof` checks. */
export * as ApimodelsErrors from "./plugins/apimodels/errors";
/** Ark provider error classes as runtime values, for `instanceof` checks. */
export * as ArkErrors from "./plugins/ark/errors";
/** Claude provider error classes as runtime values, for `instanceof` checks. */
export * as ClaudeErrors from "./plugins/claude/errors";
/** Env vars the `claude -p` child gets in teamclaude mode (`CLAUDE_CODE_MAX_RETRIES=1`), for callers of the same proxy. */
export { TEAMCLAUDE_CHILD_ENV } from "./plugins/claude/teamclaude/env";
/** Codex provider error classes as runtime values, for `instanceof` checks. */
export * as CodexErrors from "./plugins/codex/errors";
/** Elevenlabs provider error classes as runtime values, for `instanceof` checks. */
export * as ElevenlabsErrors from "./plugins/elevenlabs/errors";
/** Fal provider error classes as runtime values, for `instanceof` checks. */
export * as FalErrors from "./plugins/fal/errors";
/** Openai provider error classes as runtime values, for `instanceof` checks. */
export * as OpenaiErrors from "./plugins/openai/errors";
