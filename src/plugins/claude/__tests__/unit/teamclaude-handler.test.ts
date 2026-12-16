import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { LogApi } from "@moku-labs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PromptGenUnavailableError } from "../../../promptGen/contract";
import { TerminalProviderError } from "../../errors";
import { createPromptGenHandler } from "../../prompt/handler";
import { createGateFor } from "../../teamclaude";
import type { TeamclaudeGate } from "../../teamclaude/gate";
import type { ClaudeContext, Config } from "../../types";
import type { StatusServer } from "./fixtures";
import {
  claudeJson,
  createFakeLog,
  createTestCtx,
  printStdout,
  STATUS_LIMIT,
  STATUS_OPEN,
  SUCCESS_STDOUT,
  startStatusServer,
  writeFakeClaude
} from "./fixtures";

/** What claude 2.1.347 prints on a closed port (stdout JSON, exit 1). */
const OFFLINE_JSON = claudeJson({
  is_error: true,
  result: "API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)"
});

/** What claude prints when every account is used up (stdout JSON, exit 1). */
const LIMIT_JSON = claudeJson({
  is_error: true,
  api_error_status: 429,
  result: "You've hit your limit · resets 5pm"
});

describe("createPromptGenHandler in teamclaude mode", () => {
  let root: string;
  let work: string;
  let server: StatusServer;
  let gates: TeamclaudeGate[];

  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), "moku-claude-gate-"));
    work = path.join(root, "work");
    server = await startStatusServer(STATUS_OPEN);
    gates = [];
  });

  afterEach(async () => {
    for (const gate of gates) gate.stop();
    await server.close();
    rmSync(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  /**
   * A context in teamclaude mode pointing at the fake status server, with its gate.
   *
   * @param bin - The fake claude.
   * @param overrides - Config fields to replace.
   * @returns The context, its logger and its gate.
   */
  function makeCtx(bin: string, overrides: Partial<Config> = {}) {
    const log: LogApi = createFakeLog();
    const ctx: ClaudeContext = createTestCtx({
      config: { bin, workDir: work, teamclaude: { url: server.url, pollMs: 20 }, ...overrides },
      log
    });
    const gate = createGateFor(ctx);
    if (gate === null) throw new Error("expected a gate");
    ctx.state.gate = gate;
    gates.push(gate);
    return { ctx, log, gate };
  }

  /**
   * A fake claude whose first run prints `firstAnswer` and exits 1, and later runs succeed.
   *
   * @param firstAnswer - Stdout JSON of run 1.
   * @returns The fake executable.
   */
  function writeFlakyClaude(firstAnswer: string): string {
    const body = [
      `n=$(cat "${root}/count" 2>/dev/null || echo 0)`,
      "n=$((n+1))",
      `echo $n > "${root}/count"`,
      'if [ "$n" = 1 ]; then',
      printStdout(firstAnswer),
      "exit 1",
      "fi",
      printStdout(SUCCESS_STDOUT)
    ].join("\n");
    return writeFakeClaude(root, body);
  }

  /**
   * How many times the fake claude ran.
   *
   * @returns The run counter.
   */
  function runs(): number {
    return Number(readFileSync(path.join(root, "count"), "utf8"));
  }

  it.each([
    ["offline", OFFLINE_JSON],
    ["limit", LIMIT_JSON]
  ])("retries after an %s answer once the status shows a name", async (reason, firstAnswer) => {
    // Bug: the unavailable error left the handler and promptGen fell back, or the call never retried.
    const { ctx, log } = makeCtx(writeFlakyClaude(firstAnswer));

    const result = await createPromptGenHandler(ctx).execute({ prompt: "Say ok." }, {});

    expect(result.text).toBe("ok");
    expect(runs()).toBe(2);
    expect(server.count()).toBeGreaterThanOrEqual(1);
    expect(log.warn).toHaveBeenCalledWith("claude:teamclaude:gate-closed", { reason });
    expect(readdirSync(work)).toEqual([]);
  });

  it("sends the child to teamclaude.url without a trailing slash, with CLAUDE_CODE_MAX_RETRIES=1", async () => {
    // Bug: the child kept retrying a dead proxy for 184 s, or went to baseUrl instead of the proxy.
    const bin = writeFakeClaude(root, `env > "${root}/env.txt"\n${printStdout(SUCCESS_STDOUT)}`);
    const { ctx } = makeCtx(bin, {
      baseUrl: "http://127.0.0.1:1",
      teamclaude: { url: `${server.url}/`, pollMs: 20 }
    });

    await createPromptGenHandler(ctx).execute({ prompt: "p" }, {});

    const childEnv = readFileSync(path.join(root, "env.txt"), "utf8").split("\n");
    expect(childEnv).toContain(`ANTHROPIC_BASE_URL=${server.url}`);
    expect(childEnv).toContain("CLAUDE_CODE_MAX_RETRIES=1");
  });

  it("keeps baseUrl and adds no CLAUDE_CODE_MAX_RETRIES when teamclaude is absent", async () => {
    // Bug: mode off changed its child env, so a 0.16.31 user lost the CLI's own retries.
    vi.stubEnv("CLAUDE_CODE_MAX_RETRIES", undefined);
    const bin = writeFakeClaude(root, `env > "${root}/env.txt"\n${printStdout(SUCCESS_STDOUT)}`);
    const ctx = createTestCtx({
      config: { bin, workDir: work, baseUrl: "http://127.0.0.1:3456" }
    });

    await createPromptGenHandler(ctx).execute({ prompt: "p" }, {});

    const childEnv = readFileSync(path.join(root, "env.txt"), "utf8").split("\n");
    expect(childEnv).toContain("ANTHROPIC_BASE_URL=http://127.0.0.1:3456");
    expect(childEnv.some(line => line.startsWith("CLAUDE_CODE_MAX_RETRIES="))).toBe(false);
  });

  it("throws a terminal error at once and leaves the gate open", async () => {
    // Bug: every failure closed the gate and was retried, so a bad prompt looped for ever.
    const failing = printStdout(claudeJson({ is_error: true, result: "Prompt is too long" }));
    const bin = writeFakeClaude(root, `${failing}\nexit 1`);
    const { ctx, gate } = makeCtx(bin);

    const error = await createPromptGenHandler(ctx)
      .execute({ prompt: "p" }, {})
      .catch((error_: unknown) => error_);

    expect(error).toBeInstanceOf(TerminalProviderError);
    expect(gate.state().status).toBe("open");
    expect(server.count()).toBe(0);
  });

  it("throws unsupported at once for a tool request, even with the gate closed", async () => {
    // Bug: validation ran after the gate, so a request claude can never serve waited for the proxy first.
    server.reply(STATUS_LIMIT);
    const { ctx, gate } = makeCtx(writeFakeClaude(root, printStdout(SUCCESS_STDOUT)));
    gate.close("limit");

    const error = await createPromptGenHandler(ctx)
      .execute({ prompt: "p", toolChoice: "required" }, {})
      .catch((error_: unknown) => error_);

    expect(error).toBeInstanceOf(PromptGenUnavailableError);
    expect((error as PromptGenUnavailableError).reason).toBe("unsupported");
    expect(existsSync(path.join(root, "args.txt"))).toBe(false);
  });

  it("rejects with the caller's signal.reason when aborted while waiting, without running claude", async () => {
    // Bug: a paused build kept waiting on the gate, or spawned claude after the abort.
    server.reply(STATUS_LIMIT);
    const { ctx, gate } = makeCtx(writeFakeClaude(root, printStdout(SUCCESS_STDOUT)));
    gate.close("offline");
    const controller = new AbortController();
    const reason = new DOMException("paused", "AbortError");

    const pending = createPromptGenHandler(ctx).execute(
      { prompt: "p" },
      { signal: controller.signal }
    );
    setTimeout(() => controller.abort(reason), 30);

    await expect(pending).rejects.toBe(reason);
    expect(existsSync(path.join(root, "args.txt"))).toBe(false);
  });

  it("makes no status request while the gate is open", async () => {
    // Bug: a preflight status read before each call, against a proxy that was fine.
    const { ctx } = makeCtx(writeFakeClaude(root, printStdout(SUCCESS_STDOUT)));
    const handler = createPromptGenHandler(ctx);

    await handler.execute({ prompt: "one" }, {});
    await handler.execute({ prompt: "two" }, {});

    expect(server.count()).toBe(0);
  });
});
