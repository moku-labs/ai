import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createClaudeApi } from "../../api";
import { createTeamclaudeGate } from "../../teamclaude/gate";
import { createFakeEnv, createFakeLog, createTestCtx, writeFakeClaude } from "./fixtures";

describe("createClaudeApi", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "moku-claude-api-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("is configured when a bare bin is found on PATH read through ctx.env", () => {
    writeFakeClaude(root, "exit 0");
    const ctx = createTestCtx({
      config: { bin: "fake-claude" },
      env: createFakeEnv({ PATH: root })
    });

    expect(createClaudeApi(ctx).info()).toEqual({ provider: "claude", configured: true });
  });

  it("is not configured when the bare bin is missing from PATH", () => {
    const ctx = createTestCtx({
      config: { bin: "fake-claude" },
      env: createFakeEnv({ PATH: root })
    });

    expect(createClaudeApi(ctx).info()).toEqual({ provider: "claude", configured: false });
  });

  it("checks a path-like bin directly", () => {
    const bin = writeFakeClaude(root, "exit 0");

    expect(createClaudeApi(createTestCtx({ config: { bin } })).info().configured).toBe(true);
    expect(
      createClaudeApi(createTestCtx({ config: { bin: path.join(root, "nope") } })).info().configured
    ).toBe(false);
  });

  describe("teamclaude", () => {
    it("is inert when the mode is off: state off, waitOpen resolves, close does nothing", async () => {
      // Bug: a consumer without teamclaude config got a throw or a forever-pending waitOpen.
      const { teamclaude } = createClaudeApi(createTestCtx());

      await expect(teamclaude.waitOpen()).resolves.toBeUndefined();
      teamclaude.close("limit");

      expect(teamclaude.state()).toEqual({ status: "off" });
    });

    it("reads the gate from state at call time, so a gate set by onInit after the api is seen", () => {
      // Bug: the api captured `state.gate` when it was built (null) and so stayed "off" for ever.
      const ctx = createTestCtx();
      const { teamclaude } = createClaudeApi(ctx);
      const gate = createTeamclaudeGate({
        url: "http://127.0.0.1:1",
        pollMs: 60_000,
        log: createFakeLog(),
        readStatus: async () => "offline"
      });
      ctx.state.gate = gate;

      teamclaude.close("limit");

      expect(teamclaude.state()).toMatchObject({ status: "closed", reason: "limit" });
      gate.stop();
    });
  });
});
