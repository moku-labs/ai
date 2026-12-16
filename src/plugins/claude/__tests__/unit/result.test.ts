import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PromptGenUnavailableError } from "../../../promptGen/contract";
import { TerminalProviderError } from "../../errors";
import { parseClaudeResult, parseSchemaAnswer, schemaAnswerOf, usageOf } from "../../prompt/result";
import { claudeJson, NOT_LOGGED_IN_STDOUT, SUCCESS_STDOUT } from "./fixtures";

const NOT_LOGGED_IN =
  "[ai] Claude CLI is not logged in.\n  Run claude and /login, or use another provider.";
const LIMIT =
  "[ai] Claude CLI hit its plan or rate limit.\n  Wait for the reset, or use another provider.";
const OFFLINE =
  "[ai] Claude CLI cannot reach its endpoint.\n  Check claude.baseUrl and that the endpoint is up, or use another provider.";
/** What claude 2.1.347 prints with ANTHROPIC_BASE_URL on a closed port (captured 2026-12-16). */
const CONNECTION_REFUSED =
  "API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)";

/**
 * A finished run.
 *
 * @param stdout - Captured stdout.
 * @param code - Exit code.
 * @param stderr - Captured stderr tail.
 * @returns The run record.
 */
function run(stdout: string, code: number | null = 0, stderr = "") {
  // eslint-disable-next-line unicorn/no-null -- a run killed by a signal has no exit code
  return { code, exitSignal: code === null ? "SIGKILL" : null, stdout, stderr };
}

/**
 * The error `parseClaudeResult` throws for `value`.
 *
 * @param value - The run to parse.
 * @returns The thrown value.
 */
function failureOf(value: ReturnType<typeof run>): unknown {
  try {
    parseClaudeResult(value);
  } catch (error) {
    return error;
  }
  throw new Error("expected parseClaudeResult to throw");
}

describe("parseClaudeResult", () => {
  it("reads the answer, list price and token usage from the success sample", () => {
    expect(parseClaudeResult(run(SUCCESS_STDOUT))).toStrictEqual({
      text: "ok",
      structured: undefined,
      listCostUsd: 0.114_22,
      inputTokens: 12,
      outputTokens: 3,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cachedReadTokens: 0
    });
  });

  it("trusts valid JSON over a non-zero exit code", () => {
    expect(parseClaudeResult(run(claudeJson({ result: "fine" }), 1)).text).toBe("fine");
  });

  it("maps the captured not-logged-in sample (exit 1) to unavailable 'auth'", () => {
    const error = failureOf(run(NOT_LOGGED_IN_STDOUT, 1));

    expect(error).toBeInstanceOf(PromptGenUnavailableError);
    expect((error as PromptGenUnavailableError).reason).toBe("auth");
    expect((error as Error).message).toBe(NOT_LOGGED_IN);
  });

  it("maps api_error_status 401 and 403 and 'invalid api key' to 'auth'", () => {
    for (const fields of [
      { is_error: true, result: "API Error", api_error_status: 401 },
      { is_error: true, result: "API Error", api_error_status: 403 },
      { is_error: true, result: "Invalid API key · Fix external API key" }
    ]) {
      expect((failureOf(run(claudeJson(fields), 1)) as PromptGenUnavailableError).reason).toBe(
        "auth"
      );
    }
  });

  it("maps limit wording and api_error_status 429 to unavailable 'limit'", () => {
    for (const fields of [
      { is_error: true, result: "Claude AI usage limit reached|1760000000" },
      { is_error: true, result: "You've hit your limit · resets 5pm" },
      { is_error: true, result: "Request rejected (429)", api_error_status: 429 }
    ]) {
      const error = failureOf(run(claudeJson(fields), 1));
      expect(error).toBeInstanceOf(PromptGenUnavailableError);
      expect((error as PromptGenUnavailableError).reason).toBe("limit");
      expect((error as Error).message).toBe(LIMIT);
    }
  });

  it("maps the real closed-port text (stderr, exit 1) to unavailable 'offline'", () => {
    // Bug: a stopped proxy surfaced as a terminal error, so the caller could not wait and retry.
    const error = failureOf(run("", 1, `${CONNECTION_REFUSED}\n`));

    expect(error).toBeInstanceOf(PromptGenUnavailableError);
    expect((error as PromptGenUnavailableError).reason).toBe("offline");
    expect((error as Error).message).toBe(OFFLINE);
  });

  it("maps the real closed-port JSON result (exit 1) to unavailable 'offline'", () => {
    // claude --output-format json, same run: is_error, api_error "connection_failed", no status.
    const stdout = claudeJson({
      is_error: true,
      result: CONNECTION_REFUSED,
      api_error: "connection_failed",
      // eslint-disable-next-line unicorn/no-null -- the CLI sends null, not a missing key
      api_error_status: null
    });

    expect((failureOf(run(stdout, 1)) as PromptGenUnavailableError).reason).toBe("offline");
  });

  it("maps offline wording in a JSON error result to 'offline'", () => {
    for (const result of [
      CONNECTION_REFUSED,
      "API Error: Unable to connect to API",
      'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}',
      "proxy is draining"
    ]) {
      const error = failureOf(run(claudeJson({ is_error: true, result }), 1));
      expect((error as PromptGenUnavailableError).reason).toBe("offline");
    }
  });

  it("maps any other reported error to a terminal error with its first line, max 200 chars", () => {
    const error = failureOf(
      run(claudeJson({ is_error: true, result: `Overloaded.\n${"x".repeat(50)}` }), 1)
    );
    const long = failureOf(run(claudeJson({ is_error: true, result: "y".repeat(300) }), 1));

    expect(error).toBeInstanceOf(TerminalProviderError);
    expect((error as Error).message).toBe(
      "[ai] Claude returned an error: Overloaded.\n  Run the same claude -p by hand to see the full output."
    );
    expect((long as Error).message).toContain(`error: ${"y".repeat(200)}.\n`);
  });

  it("maps a reported error without text to a terminal error", () => {
    const error = failureOf(run(claudeJson({ is_error: true, result: "" }), 1));

    expect((error as Error).message).toMatch(/^\[ai] Claude returned an error: no message\.\n/);
  });

  it("maps non-JSON stdout with a non-zero exit to the last stderr line", () => {
    const error = failureOf(run("", 2, "starting\nfatal: bad flag.\n"));

    expect(error).toBeInstanceOf(TerminalProviderError);
    expect((error as Error).message).toBe(
      "[ai] Claude exited with code 2: fatal: bad flag.\n  Run the same claude -p by hand to see the full output."
    );
  });

  it("names the signal and omits an empty stderr", () => {
    // eslint-disable-next-line unicorn/no-null -- a run killed by a signal has no exit code
    expect((failureOf(run("", null)) as Error).message).toBe(
      "[ai] Claude exited with signal SIGKILL.\n  Run the same claude -p by hand to see the full output."
    );
  });

  it("classifies stderr login and limit wording when stdout is not JSON", () => {
    const auth = failureOf(run("", 1, "Error: not logged in\n"));
    const limit = failureOf(run("not json", 1, "rate limit exceeded\n"));

    expect((auth as PromptGenUnavailableError).reason).toBe("auth");
    expect((limit as PromptGenUnavailableError).reason).toBe("limit");
  });

  it("rejects exit 0 without a JSON result as terminal", () => {
    const error = failureOf(run("plain text"));

    expect(error).toBeInstanceOf(TerminalProviderError);
    expect((error as Error).message).toBe(
      "[ai] Claude printed no JSON result.\n  Run the same claude -p by hand to see the full output."
    );
  });

  it("rejects an empty answer as terminal", () => {
    const error = failureOf(run(claudeJson({ result: "  " })));

    expect(error).toBeInstanceOf(TerminalProviderError);
    expect((error as Error).message).toBe(
      "[ai] Claude wrote no answer.\n  Run the same claude -p by hand to see the full output."
    );
  });

  it("defaults missing cost and usage to 0", () => {
    const stdout = JSON.stringify({ is_error: false, result: "ok" });

    expect(parseClaudeResult(run(stdout))).toStrictEqual({
      text: "ok",
      structured: undefined,
      listCostUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0
    });
  });

  it("reads the cache read and cache creation tokens", () => {
    const usage = {
      input_tokens: 5,
      output_tokens: 2,
      cache_read_input_tokens: 900,
      cache_creation_input_tokens: 120
    };

    expect(parseClaudeResult(run(claudeJson({ usage })))).toMatchObject({
      inputTokens: 5,
      outputTokens: 2,
      cacheReadTokens: 900,
      cacheWriteTokens: 120,
      cachedReadTokens: 900,
      cachedWriteTokens: 120
    });
  });

  it("keeps a reported cache count of 0 and leaves an unreported one out", () => {
    const onlyWrites = { input_tokens: 5, output_tokens: 2, cache_creation_input_tokens: 0 };

    const answer = parseClaudeResult(run(claudeJson({ usage: onlyWrites })));

    expect(answer).toMatchObject({ cacheReadTokens: 0, cacheWriteTokens: 0, cachedWriteTokens: 0 });
    expect(answer).not.toHaveProperty("cachedReadTokens");
  });

  it("leaves both reported cache counts out when the CLI sends none", () => {
    const answer = parseClaudeResult(run(claudeJson({})));

    expect(answer).not.toHaveProperty("cachedReadTokens");
    expect(answer).not.toHaveProperty("cachedWriteTokens");
  });
});

describe("usageOf", () => {
  const base = {
    text: "ok",
    structured: undefined,
    listCostUsd: 0,
    inputTokens: 5,
    outputTokens: 2,
    cacheReadTokens: 900,
    cacheWriteTokens: 120
  };

  it("counts cache reads and writes into promptTokens", () => {
    const answer = { ...base, cachedReadTokens: 900, cachedWriteTokens: 120 };

    expect(usageOf(answer)).toStrictEqual({
      promptTokens: 1025,
      completionTokens: 2,
      cachedTokens: 900,
      cacheWriteTokens: 120,
      cachedReadTokens: 900,
      cachedWriteTokens: 120
    });
  });

  it("keeps a reported cache count of 0", () => {
    const answer = {
      ...base,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cachedReadTokens: 0,
      cachedWriteTokens: 0
    };

    expect(usageOf(answer)).toStrictEqual({
      promptTokens: 5,
      completionTokens: 2,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      cachedReadTokens: 0,
      cachedWriteTokens: 0
    });
  });

  it("leaves the cached counts out when the CLI reported none", () => {
    const answer = { ...base, cacheReadTokens: 0, cacheWriteTokens: 0 };

    expect(usageOf(answer)).toStrictEqual({
      promptTokens: 5,
      completionTokens: 2,
      cachedTokens: 0,
      cacheWriteTokens: 0
    });
  });

  it("sets only the count the CLI reported", () => {
    const answer = { ...base, cacheWriteTokens: 0, cachedReadTokens: 900 };

    const usage = usageOf(answer);

    expect(usage.cachedReadTokens).toBe(900);
    expect(usage).not.toHaveProperty("cachedWriteTokens");
  });
});

describe("parseSchemaAnswer", () => {
  const validator = z.fromJSONSchema({
    type: "object",
    properties: { score: { type: "number" } },
    required: ["score"]
  });

  it("returns the validated JSON re-stringified", () => {
    expect(parseSchemaAnswer('{ "score": 7 }', validator)).toBe('{"score":7}');
  });

  it("strips one surrounding json code fence", () => {
    expect(parseSchemaAnswer('```json\n{"score": 7}\n```', validator)).toBe('{"score":7}');
    expect(parseSchemaAnswer('\n```\n{"score": 8}\n```\n', validator)).toBe('{"score":8}');
  });

  it("throws terminal with the first zod issue when the answer is off-schema", () => {
    const error = (() => {
      try {
        return parseSchemaAnswer('{"score":"high"}', validator);
      } catch (error_) {
        return error_;
      }
    })();

    expect(error).toBeInstanceOf(TerminalProviderError);
    expect(error).not.toBeInstanceOf(PromptGenUnavailableError);
    expect((error as Error).message).toBe(
      "[ai] Claude answer does not match params.responseSchema.\n  score: Invalid input: expected number, received string."
    );
  });

  it("throws terminal when the answer is not JSON", () => {
    expect(() => parseSchemaAnswer("Seven out of ten.", validator)).toThrow(
      "[ai] Claude answer does not match params.responseSchema.\n  The answer is not valid JSON."
    );
  });

  it("names the root when the whole value is wrong", () => {
    expect(() => parseSchemaAnswer("[1]", validator)).toThrow(/\n {2}\(root\): /);
  });
});

describe("parseClaudeResult — structured_output", () => {
  it("keeps structured_output of a --json-schema run", () => {
    const stdout = claudeJson({ result: '{"score":7}', structured_output: { score: 7 } });

    expect(parseClaudeResult(run(stdout)).structured).toEqual({ score: 7 });
  });

  it("accepts a blank result when structured_output is there", () => {
    const stdout = claudeJson({ result: "", structured_output: { score: 7 } });

    expect(parseClaudeResult(run(stdout)).structured).toEqual({ score: 7 });
  });

  it("leaves structured undefined without structured_output", () => {
    expect(parseClaudeResult(run(SUCCESS_STDOUT)).structured).toBeUndefined();
  });
});

describe("schemaAnswerOf", () => {
  const validator = z.fromJSONSchema({
    type: "object",
    properties: { score: { type: "number" } },
    required: ["score"]
  });
  const base = {
    text: "",
    listCostUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0
  };

  it("checks structured_output first and stringifies it compactly", () => {
    const answer = { ...base, text: "ignored", structured: { score: 7 } };

    expect(schemaAnswerOf(answer, validator)).toBe('{"score":7}');
  });

  it("throws terminal when structured_output is off-schema", () => {
    const answer = { ...base, structured: { score: "high" } };

    expect(() => schemaAnswerOf(answer, validator)).toThrow(
      /^\[ai] Claude answer does not match params\.responseSchema\.\n {2}score: /
    );
  });

  it("falls back to the answer text without structured_output", () => {
    const answer = { ...base, text: '```json\n{"score":8}\n```', structured: undefined };

    expect(schemaAnswerOf(answer, validator)).toBe('{"score":8}');
  });
});
