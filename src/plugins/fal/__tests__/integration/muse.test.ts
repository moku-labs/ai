import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { EnvProvider } from "@moku-labs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coreConfig, createCore } from "../../../../config";
import { registryPlugin } from "../../../registry";
import { videoPlugin } from "../../../video";
import type { VideoFile } from "../../../video/contract";
import { FlaggedProviderError, TerminalProviderError } from "../../errors";
import { falPlugin } from "../../index";
import { callsOf, mp4OfSeconds } from "../unit/fixtures";

// ---------------------------------------------------------------------------
// Integration: one guided Muse clip through app.video.generate, from submit to
// download, and fal's two kinds of refusal. fetch is stubbed; no real network.
// ---------------------------------------------------------------------------

const ENDPOINT_URL = "https://queue.fal.run/meta/muse-video-2/video-to-video";
const STATUS_URL = "https://queue.fal.run/meta/muse-video-2/requests/req-1/status";
const RESULT_URL = "https://queue.fal.run/meta/muse-video-2/requests/req-1";
const CLIP_URL = "https://v3.fal.media/files/clip.mp4";
const CLIP = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);

/** A fixture env provider resolving FAL_KEY without touching process.env. */
const fixtureEnvProvider: EnvProvider = {
  name: "fal-muse-fixture",
  load: () => ({ FAL_KEY: "integration-key" })
};

/** Stubs fetch by URL for one job with the given status and result answers. */
function stubJob(status: unknown, result: () => Response): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === ENDPOINT_URL) {
      return Response.json({
        request_id: "req-1",
        status_url: STATUS_URL,
        response_url: RESULT_URL
      });
    }
    if (url === STATUS_URL) return Response.json(status);
    if (url === RESULT_URL) return result();
    if (url === CLIP_URL) return new Response(CLIP, { status: 200 });
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("muse-video-2 through app.video.generate", () => {
  let tempDir: string;
  let request: {
    model: string;
    prompt: string;
    image: VideoFile;
    refs: VideoFile[];
    seconds: number;
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-18T12:00:00Z") });
    tempDir = mkdtempSync(path.join(tmpdir(), "moku-fal-muse-"));
    const imagePath = path.join(tempDir, "frame.png");
    const guidePath = path.join(tempDir, "pencil.mp4");
    writeFileSync(imagePath, new Uint8Array([1, 2, 3]));
    writeFileSync(guidePath, mp4OfSeconds(8.46));
    request = {
      model: "muse-video-2",
      prompt: "@Video1 is a guide",
      image: { path: imagePath, mimeType: "image/png", hash: "a".repeat(64) },
      refs: [{ path: guidePath, mimeType: "video/mp4", hash: "b".repeat(64) }],
      seconds: 9
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    rmSync(tempDir, { recursive: true, force: true });
  });

  /** A started app over registry, video and fal, with inline uploads. */
  async function startApp() {
    const app = createCore(coreConfig, {
      plugins: [registryPlugin, videoPlugin, falPlugin],
      pluginConfigs: {
        journal: { path: path.join(tempDir, "journal.db") },
        env: { providers: [fixtureEnvProvider] }
      }
    }).createApp({
      pluginConfigs: { fal: { upload: "data-uri" }, video: { pollIntervalMs: 0 } }
    });
    await app.start();
    return app;
  }

  it("submits, polls and downloads a guided clip, with its cost", async () => {
    stubJob({ status: "COMPLETED" }, () =>
      Response.json({ video: { url: CLIP_URL, content_type: "video/mp4" } })
    );
    const app = await startApp();

    expect(await app.video.generate(request)).toEqual({
      video: CLIP,
      mimeType: "video/mp4",
      costUsd: 0.6984,
      meta: { endpoint: "meta/muse-video-2/video-to-video", requestId: "req-1", seconds: 9 }
    });

    await app.stop();
  });

  it("a content-policy job is flagged", async () => {
    stubJob(
      { status: "COMPLETED", error: "blocked", error_type: "content_policy_violation" },
      () => new Response("", { status: 500 })
    );
    const app = await startApp();

    await expect(app.video.generate(request)).rejects.toBeInstanceOf(FlaggedProviderError);

    await app.stop();
  });

  it("a 422 on the result is terminal and posted once", async () => {
    const fetchMock = stubJob({ status: "COMPLETED" }, () =>
      Response.json({ detail: [{ msg: "video too short", type: "value_error" }] }, { status: 422 })
    );
    const app = await startApp();

    await expect(app.video.generate(request)).rejects.toBeInstanceOf(TerminalProviderError);
    expect(callsOf(fetchMock).filter(call => call.url === ENDPOINT_URL)).toHaveLength(1);

    await app.stop();
  });
});
