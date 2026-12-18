/**
 * Complex tier — OpenAI provider via the official SDK: voiceover (tts) +
 * translate (Chat Completions) + prompt-gen and watch (Responses API) + image
 * (Images API) submodules. Registers all five in onInit; image with `default: false`,
 * so openai is never the image default.
 *
 * @see README.md
 */
import { createPlugin } from "../../config";
import { registryPlugin } from "../registry";
import { createOpenaiApi } from "./api";
import { createImageHandler } from "./image/handler";
import { createPromptGenHandler } from "./prompt-gen/handler";
import { createOpenaiState } from "./state";
import { createTranslateHandler } from "./translate/handler";
import { createTtsHandler } from "./tts/handler";
import type { Config } from "./types";
import { createWatchHandler } from "./watch/handler";

const defaultConfig: Config = {
  apiKeyEnv: "OPENAI_API_KEY",
  models: { tts: "gpt-4o-mini-tts", chat: "gpt-4o-mini" },
  timeoutMs: 60_000,
  promptGenTimeoutMs: 900_000,
  imageTimeoutMs: 300_000,
  watchTimeoutMs: 600_000,
  imagePriceOverrides: {},
  priceOverrides: {}
};

/**
 * openai — Complex tier provider plugin. Depends on registry (onInit registration ×5).
 * Complex tier. Emits no events.
 *
 * @see README.md
 */
export const openaiPlugin = createPlugin("openai", {
  depends: [registryPlugin],
  config: defaultConfig,
  createState: createOpenaiState,
  api: createOpenaiApi,
  /**
   * Registers the OpenAI voiceover/translate/prompt-gen/image/watch handlers with the registry;
   * image with `default: false`, so a build item with no provider never lands on the paid API.
   *
   * @param ctx - Plugin context (registry access via ctx.require).
   */
  onInit: ctx => {
    const registry = ctx.require(registryPlugin);
    registry.register("voiceover", "openai", createTtsHandler(ctx));
    registry.register("translate", "openai", createTranslateHandler(ctx));
    registry.register("prompt-gen", "openai", createPromptGenHandler(ctx));
    registry.register("image", "openai", createImageHandler(ctx), { default: false });
    registry.register("watch", "openai", createWatchHandler(ctx));
  }
});
