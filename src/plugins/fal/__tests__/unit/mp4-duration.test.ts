import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { mp4Seconds, videoFileSeconds } from "../../video/mp4-duration";
import { mp4OfSeconds } from "./fixtures";

/** `ftyp` + `moov` of a real 8.46 s guide video (no picture data). */
const RECORDED = path.join(import.meta.dirname, "recorded", "pencil-header.mp4");

describe("mp4Seconds", () => {
  it("reads the length of a recorded guide video", () => {
    expect(videoFileSeconds(RECORDED)).toBeCloseTo(8.459, 3);
  });

  it("reads a 64-bit mvhd", () => {
    expect(mp4Seconds(mp4OfSeconds(12.5, 1))).toBe(12.5);
  });

  it("skips a 64-bit-sized box before moov, and takes a moov that runs to the end", () => {
    const [plain, ftypBytes] = [mp4OfSeconds(6), 12];
    const large = [0, 0, 0, 1, 0x6d, 0x64, 0x61, 0x74, 0, 0, 0, 0, 0, 0, 0, 18, 9, 9];
    const moov = plain.slice(ftypBytes);
    moov.set([0, 0, 0, 0], 0);
    expect(mp4Seconds(new Uint8Array([...large, ...moov]))).toBe(6);
  });

  it.each([
    ["another format", new Uint8Array([1, 2, 3])],
    ["a file cut inside moov", mp4OfSeconds(6).slice(0, 30)],
    ["a fragmented mp4 with no length", mp4OfSeconds(0)],
    ["a 64-bit size with no room for it", new Uint8Array([0, 0, 0, 1, 0x6d, 0x64, 0x61, 0x74])],
    [
      "a moov without mvhd",
      new Uint8Array([0, 0, 0, 16, 0x6d, 0x6f, 0x6f, 0x76, 0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65])
    ],
    [
      "an mvhd too short for a length",
      new Uint8Array([0, 0, 0, 16, 0x6d, 0x6f, 0x6f, 0x76, 0, 0, 0, 8, 0x6d, 0x76, 0x68, 0x64])
    ]
  ])("gives no length for %s", (_name, bytes) => {
    expect(mp4Seconds(bytes)).toBeUndefined();
  });

  it("gives no length for an unknown (all ones) duration", () => {
    const bytes = new Uint8Array(readFileSync(RECORDED));
    // ftyp 32 + moov header 8 + mvhd header 8 + 16 bytes to the duration field
    bytes.fill(0xff, 64, 68);
    expect(mp4Seconds(bytes)).toBeUndefined();
  });
});
