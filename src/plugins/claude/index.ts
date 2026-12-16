/**
 * Complex tier — Claude provider: text generation over the local Claude
 * Code CLI (`claude -p --output-format json`), plan-billed at an explicit $0.
 * Registers `prompt-gen/claude` in onInit. Holds the teamclaude gate. No events.
 *
 * @see README.md
 */
import { createPlugin } from "../../config";
import { registryPlugin } from "../registry";
import { createClaudeApi } from "./api";
import { createPromptGenHandler } from "./prompt/handler";
import { createClaudeState } from "./state";
import { createGateFor } from "./teamclaude";
import type { Config } from "./types";

const defaultConfig: Config = {
  bin: "claude",
  textModel: "",
  modelMap: {},
  timeoutMs: 600_000,
  workDir: ""
};

/**
 * claude — Complex tier text provider over the local Claude Code CLI.
 * Depends on registry (onInit registration); the promptGen and image
 * contracts are contract-file imports, not plugin edges. Holds the teamclaude
 * gate in state when `config.teamclaude` is set.
 *
 * @see README.md
 */
// @no-resource-check — onStop clears the teamclaude gate's poll timer (a spawned proxy is detached on purpose and keeps running)
export const claudePlugin = createPlugin("claude", {
  depends: [registryPlugin],
  config: defaultConfig,
  createState: createClaudeState,
  api: createClaudeApi,
  onInit: ctx => {
    ctx.state.gate = createGateFor(ctx);
    ctx.require(registryPlugin).register("prompt-gen", "claude", createPromptGenHandler(ctx));
  },
  onStop: ({ state }) => state.gate?.stop()
});
