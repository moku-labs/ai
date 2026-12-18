import { describe, expect, it } from "vitest";
import type { WatchRead, WatchVideo } from "../../contract";
import { gapsOf } from "../../coverage";

const take: WatchVideo = {
  id: "take",
  durationSec: 10,
  width: 720,
  height: 1280,
  fps: 24,
  hasAudio: true
};

/**
 * A whole-picture read with sound at 4 frames a second.
 *
 * @param fromSec - First second.
 * @param toSec - Last second.
 * @param overrides - Other fields.
 * @returns The read.
 * @example
 * ```ts
 * readOf(0, 10).audioSec; // => 10
 * ```
 */
function readOf(fromSec: number, toSec: number, overrides: Partial<WatchRead> = {}): WatchRead {
  const frames = (toSec - fromSec) * 4;
  return {
    video: "take",
    fromSec,
    toSec,
    frames,
    fps: 4,
    cropped: false,
    audioSec: toSec - fromSec,
    ...overrides
  };
}

describe("watch unit: gapsOf", () => {
  it("has no gap once overlapping reads in any order cover the video", () => {
    expect(gapsOf([take], [readOf(4, 10), readOf(0, 5), readOf(1, 2)])).toEqual([]);
  });

  it("names the hole before, between and after the reads", () => {
    const holes = [
      { fromSec: 0, toSec: 1 },
      { fromSec: 3, toSec: 5 },
      { fromSec: 8, toSec: 10 }
    ];
    expect(gapsOf([take], [readOf(5, 8), readOf(1, 3)])).toEqual([
      { video: "take", picture: holes, audio: holes }
    ]);
  });

  it.each([
    ["below 4 frames a second", { fps: 3.9 }],
    ["of a part of the picture", { cropped: true }],
    ["without frames", { frames: 0, fps: 0 }]
  ])("does not count the picture of a read %s, but counts its sound", (_name, overrides) => {
    expect(gapsOf([take], [readOf(0, 10, overrides)])).toEqual([
      { video: "take", picture: [{ fromSec: 0, toSec: 10 }], audio: [] }
    ]);
  });

  it("lets go a hole of 0.25 seconds and names a longer one", () => {
    expect(gapsOf([take], [readOf(0, 9.75)])).toEqual([]);
    expect(gapsOf([take], [readOf(0, 9.5)])).toHaveLength(1);
  });

  it("starts at fromSec, and asks no sound of a file without it", () => {
    const silent = { ...take, fromSec: 2, hasAudio: false };
    expect(gapsOf([silent], [readOf(2, 10, { audioSec: 0 })])).toEqual([]);
  });

  it("ends the picture and the sound where the reader stopped", () => {
    expect(gapsOf([take], [readOf(0, 10, { frames: 24, audioSec: 2 })])).toEqual([
      {
        video: "take",
        picture: [{ fromSec: 6, toSec: 10 }],
        audio: [{ fromSec: 2, toSec: 10 }]
      }
    ]);
  });

  it("does not count a read of another video", () => {
    const other = { ...take, id: "other" };
    expect(gapsOf([take, other], [readOf(0, 10)]).map(gap => gap.video)).toEqual(["other"]);
  });
});
