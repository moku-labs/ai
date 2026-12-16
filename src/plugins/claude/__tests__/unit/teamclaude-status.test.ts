import { afterEach, describe, expect, it } from "vitest";
import { readTeamclaudeStatus } from "../../teamclaude/status";
import type { StatusReply, StatusServer } from "./fixtures";
import { STATUS_LIMIT, STATUS_OPEN, startStatusServer } from "./fixtures";

describe("readTeamclaudeStatus", () => {
  let server: StatusServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  /**
   * Reads the status of a fake server that answers `reply`.
   *
   * @param reply - How the fake server answers.
   * @param timeoutMs - Timeout passed to the reader.
   * @returns What the reader says.
   */
  async function readFrom(reply: StatusReply, timeoutMs?: number) {
    server = await startStatusServer(reply);
    return readTeamclaudeStatus(server.url, timeoutMs);
  }

  it("reads open when defaultTarget is an account name, from GET /teamclaude/status", async () => {
    // Bug: a wrong path or method made every poll read "offline" and the gate never opened.
    const status = await readFrom(STATUS_OPEN);

    expect(status).toBe("open");
    expect(server?.paths()).toEqual(["/teamclaude/status"]);
  });

  it("reads limit when defaultTarget is null", async () => {
    // Bug: null (every account at its limit) read as "offline" would spawn a second proxy.
    expect(await readFrom(STATUS_LIMIT)).toBe("limit");
  });

  it("reads offline when nothing listens on the port", async () => {
    // Bug: a refused connection threw out of the poll tick instead of reading "offline".
    const closed = await startStatusServer();
    const { url } = closed;
    await closed.close();

    expect(await readTeamclaudeStatus(url)).toBe("offline");
  });

  it("reads offline on a non-2xx answer, even with an account name in the body", async () => {
    // Bug: the body was read without checking the HTTP status.
    const body = JSON.stringify({ defaultTarget: "account-a" });

    expect(await readFrom({ kind: "raw", status: 500, text: body })).toBe("offline");
  });

  it("reads offline when the body is not JSON", async () => {
    // Bug: a proxy error page threw a SyntaxError out of the poll tick.
    expect(await readFrom({ kind: "raw", status: 200, text: "<html>bad gateway</html>" })).toBe(
      "offline"
    );
  });

  it("reads offline when the JSON has no defaultTarget key", async () => {
    // Bug: a missing key read as null and so as "limit": the gate stayed closed forever, never spawning.
    expect(await readFrom({ kind: "json", body: { accounts: [] } })).toBe("offline");
  });

  it("reads offline after the timeout when the server never answers", async () => {
    // Bug: no timeout, so one hanging proxy froze the poller and every waiter with it.
    const startedAt = Date.now();

    const status = await readFrom({ kind: "hang" }, 80);

    expect(status).toBe("offline");
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });
});
