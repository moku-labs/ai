/**
 * Standard tier — owns the watch capability contract (a model watches videos
 * with their sound, through the caller's reader) + typed facade app.watch.*.
 * Emits no events.
 *
 * @see README.md
 */
import { createPlugin } from "../../config";
import { registryPlugin } from "../registry";
import { createWatchApi } from "./api";
import type { Config } from "./types";

const defaultConfig: Config = { defaultProvider: "openai" };

/**
 * watch — Standard tier plugin. Task contract owner + facade. Depends on registry.
 *
 * @see README.md
 */
export const watchPlugin = createPlugin("watch", {
  depends: [registryPlugin],
  config: defaultConfig,
  api: createWatchApi
});
