/**
 * @file openai watch unit test fixtures — a request, a WAV file, fake
 * model answers. NOT a test file itself.
 */
import type { WatchRequest, WatchVideo } from "../../../watch/contract";
import type { OpenaiResponse, OpenaiResponseUsage } from "../../types";

/** A 4.5 second take with sound. */
export const TAKE: WatchVideo = {
  id: "take",
  durationSec: 4.5,
  width: 720,
  height: 1280,
  fps: 24,
  hasAudio: true
};

/** A request for {@link TAKE}. */
export const REQUEST: WatchRequest = {
  model: "gpt-6.3-astra",
  prompt: "Watch take.",
  videos: [TAKE],
  maxCostUsd: 1
};

/**
 * A silent WAV file: 16 kHz, mono, 16 bit.
 *
 * @param seconds - Its length.
 * @returns The file.
 * @example
 * ```ts
 * wavOf(1).length; // => 32_044
 * ```
 */
export function wavOf(seconds: number): Uint8Array {
  const byteRate = 32_000;
  const wav = new Uint8Array(44 + Math.round(seconds * byteRate));
  new DataView(wav.buffer).setUint32(28, byteRate, true);
  return wav;
}

/**
 * A `video_read_call` item.
 *
 * @param callId - Its call id.
 * @param overrides - Other fields; frames and sound of 0 to 2 s by default.
 * @returns The item.
 * @example
 * ```ts
 * readCall("c1", { end_seconds: 4 });
 * ```
 */
export function readCall(callId: string, overrides: Record<string, unknown> = {}) {
  return {
    type: "video_read_call",
    execution: "client",
    call_id: callId,
    video_id: "take",
    start_seconds: 0,
    end_seconds: 2,
    modalities: ["frames", "audio"],
    frames: { fps: 2 },
    ...overrides
  };
}

/**
 * A completed answer with the given items.
 *
 * @param output - The items.
 * @param usage - The usage; 1000 in and 100 out by default.
 * @returns The answer.
 * @example
 * ```ts
 * callsResponse([readCall("c1")]).status; // => "completed"
 * ```
 */
export function callsResponse(
  output: readonly unknown[],
  usage?: OpenaiResponseUsage
): OpenaiResponse {
  return {
    status: "completed",
    output: output as OpenaiResponse["output"],
    usage: usage ?? { input_tokens: 1000, output_tokens: 100 }
  };
}
