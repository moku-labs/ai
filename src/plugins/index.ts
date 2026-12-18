/**
 * Plugin barrel — re-exports all framework plugin instances and types.
 * Helpers are NOT exported here — see src/index.ts.
 */
// biome-ignore-all assist/source/organizeImports: two-section barrel layout (Instances → Types) is mandated by the skeleton spec

// ─── Plugin Instances ────────────────────────────────────────
export { anthropicPlugin } from "./anthropic";
export { apimodelsPlugin } from "./apimodels";
export { arkPlugin } from "./ark";
export { assetPlugin } from "./asset";
export { buildfilePlugin } from "./buildfile";
export { claudePlugin } from "./claude";
export { cliPlugin } from "./cli";
export { codexPlugin } from "./codex";
export { composePlugin } from "./compose";
export { dialoguePlugin } from "./dialogue";
export { elevenlabsPlugin } from "./elevenlabs";
export { falPlugin } from "./fal";
export { imagePlugin } from "./image";
export { journalPlugin } from "./journal";
export { limitsPlugin } from "./limits";
export { musicPlugin } from "./music";
export { openaiPlugin } from "./openai";
export { promptGenPlugin } from "./promptGen";
export { registryPlugin } from "./registry";
export { runnerPlugin } from "./runner";
export { sfxPlugin } from "./sfx";
export { spritePlugin } from "./sprite";
export { storePlugin } from "./store";
export { translatePlugin } from "./translate";
export { upscalePlugin } from "./upscale";
export { videoPlugin } from "./video";
export { voiceoverPlugin } from "./voiceover";
export { watchPlugin } from "./watch";

// ─── Plugin Types (namespace re-exports) ─────────────────────
// Consumers access types as PluginName.Config, PluginName.Api, etc.
export * as Anthropic from "./anthropic/types";
export * as Apimodels from "./apimodels/types";
export * as Ark from "./ark/types";
export * as Asset from "./asset/types";
export * as Buildfile from "./buildfile/types";
export * as Claude from "./claude/types";
export * as Cli from "./cli/types";
export * as Codex from "./codex/types";
export * as Compose from "./compose/types";
export * as Dialogue from "./dialogue/types";
export * as Elevenlabs from "./elevenlabs/types";
export * as Fal from "./fal/types";
export * as Image from "./image/types";
export * as Journal from "./journal/types";
export * as Limits from "./limits/types";
export * as Music from "./music/types";
export * as Openai from "./openai/types";
export * as PromptGen from "./promptGen/types";
export * as Runner from "./runner/types";
export * as Sfx from "./sfx/types";
export * as Sprite from "./sprite/types";
export * as Store from "./store/types";
export * as Translate from "./translate/types";
export * as Upscale from "./upscale/types";
export * as Video from "./video/types";
export * as Voiceover from "./voiceover/types";
export * as Watch from "./watch/types";
