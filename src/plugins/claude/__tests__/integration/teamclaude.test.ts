import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { EnvProvider } from "@moku-labs/common";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { coreConfig, createCore } from "../../../../config";
import { TEAMCLAUDE_CHILD_ENV as ROOT_CHILD_ENV } from "../../../../index";
import { promptGenPlugin } from "../../../promptGen";
import { registryPlugin } from "../../../registry";
import { claudePlugin } from "../../index";
import { TEAMCLAUDE_CHILD_ENV } from "../../teamclaude/env";
import type { TeamclaudeState } from "../../types";
import type { StatusServer } from "../unit/fixtures";
import { STATUS_LIMIT, startStatusServer } from "../unit/fixtures";

// ---------------------------------------------------------------------------
// Integration: the teamclaude gate through the real createCore/createApp
// lifecycle. The status server is a local node:http fake; nothing else is called.
// ---------------------------------------------------------------------------

/** Poll interval of the gate under test, ms. */
const POLL_MS = 20;

/**
 * Assembles registry + promptGen + claude, with journal and env pinned to fixtures.
 *
 * @param root - Test temp directory (journal db, PATH).
 * @returns The framework (`createApp`).
 */
function buildFramework(root: string) {
  const envProvider: EnvProvider = {
    name: "claude-teamclaude-fixture",
    load: () => ({ PATH: root })
  };
  return createCore(coreConfig, {
    plugins: [registryPlugin, promptGenPlugin, claudePlugin],
    pluginConfigs: {
      journal: { path: path.join(root, "journal.db") },
      env: { providers: [envProvider] }
    }
  });
}

describe("claude teamclaude gate integration", () => {
  let root: string;
  let server: StatusServer;

  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), "moku-claude-teamclaude-"));
    server = await startStatusServer(STATUS_LIMIT);
  });

  afterEach(async () => {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("starts open with no status request, closes on demand, and rejects waiters on stop", async () => {
    // Bug: a preflight at start, a gate that never closes, or a poller and waiter that outlive app.stop().
    const { createApp } = buildFramework(root);
    const app = createApp({
      pluginConfigs: { claude: { teamclaude: { url: server.url, pollMs: POLL_MS } } }
    });
    await app.start();
    expect(app.claude.teamclaude.state()).toMatchObject({ status: "open" });
    expect(server.count()).toBe(0);

    app.claude.teamclaude.close("offline");
    const waiting = app.claude.teamclaude.waitOpen();
    const settled = vi.fn();
    waiting.catch(settled);

    expect(app.claude.teamclaude.state()).toMatchObject({ status: "closed", reason: "offline" });
    await vi.waitFor(() => expect(server.count()).toBeGreaterThanOrEqual(1), { interval: 5 });
    expect(settled).not.toHaveBeenCalled();

    await app.stop();

    await expect(waiting).rejects.toThrow("[ai] claude stopped while waiting for teamclaude.");
    const requests = server.count();
    await new Promise(resolve => setTimeout(resolve, POLL_MS * 4));
    expect(server.count()).toBe(requests);
  });

  it("types state() as TeamclaudeState, and is off without the config", async () => {
    // Bug: the api shape drifted from the documented TeamclaudeState union.
    const { createApp } = buildFramework(root);
    const app = createApp();
    await app.start();

    const state = app.claude.teamclaude.state();

    expect(state).toEqual({ status: "off" });
    expectTypeOf(state).toEqualTypeOf<TeamclaudeState>();
    await app.stop();
  });

  it("exports the child env from the package root, the same value the handler uses", () => {
    // Bug: the studio imported a copy of the env that drifted from the one the handler sets.
    expect(ROOT_CHILD_ENV).toBe(TEAMCLAUDE_CHILD_ENV);
    expect(ROOT_CHILD_ENV).toEqual({ CLAUDE_CODE_MAX_RETRIES: "1" });
  });
});
