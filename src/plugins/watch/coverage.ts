/**
 * @file watch plugin — what the model did not get of the videos, counted from
 * the reads it got and never taken from its answer.
 */
import type { WatchGap, WatchRead, WatchStretch, WatchVideo } from "./contract";

/** A read at this rate or above counts as played; a slower one misses a fault of a few frames. */
const PLAYED_FPS = 4;

/** A hole this small is none, seconds: a file's sound ends a little before its picture. */
const SMALL_HOLE_SEC = 0.25;

/**
 * The parts of a stretch no read covers, small holes left out.
 *
 * @param span - The stretch.
 * @param covered - The covered parts, in any order.
 * @returns The holes, in order.
 * @example
 * ```ts
 * holesOf({ fromSec: 0, toSec: 5 }, [{ fromSec: 0, toSec: 2 }, { fromSec: 3, toSec: 5 }]); // => [{ fromSec: 2, toSec: 3 }]
 * ```
 */
function holesOf(span: WatchStretch, covered: readonly WatchStretch[]): WatchStretch[] {
  const holes: WatchStretch[] = [];
  let reached = span.fromSec;

  for (const part of covered.toSorted((a, b) => a.fromSec - b.fromSec)) {
    if (part.fromSec - reached > SMALL_HOLE_SEC) {
      holes.push({ fromSec: reached, toSec: part.fromSec });
    }
    reached = Math.max(reached, part.toSec);
  }

  if (span.toSec - reached > SMALL_HOLE_SEC) holes.push({ fromSec: reached, toSec: span.toSec });
  return holes;
}

/**
 * The part of a read that came: a reader may give less than was asked for.
 *
 * @param read - The read.
 * @param seconds - Seconds of picture or of sound it holds.
 * @returns The part, never past the end of the read.
 * @example
 * ```ts
 * partOf(read, 0.5); // => { fromSec: read.fromSec, toSec: read.fromSec + 0.5 }
 * ```
 */
function partOf(read: WatchRead, seconds: number): WatchStretch {
  return { fromSec: read.fromSec, toSec: Math.min(read.toSec, read.fromSec + seconds) };
}

/**
 * What of the videos was not watched: the picture not played whole at 4 frames
 * a second or more (a crop does not count), and the sound not heard.
 *
 * @param videos - The videos of the request.
 * @param reads - The reads the model got.
 * @returns One entry per video with a gap; `[]` when all was watched.
 * @example
 * ```ts
 * gapsOf([take], []); // => [{ video: "take", picture: [{ fromSec: 0, toSec: 4.5 }], audio: [{ fromSec: 0, toSec: 4.5 }] }]
 * ```
 */
export function gapsOf(videos: readonly WatchVideo[], reads: readonly WatchRead[]): WatchGap[] {
  return videos.flatMap(video => {
    const span = { fromSec: video.fromSec ?? 0, toSec: video.durationSec };
    const own = reads.filter(read => read.video === video.id);
    const played = own
      .filter(read => read.frames > 0 && !read.cropped && read.fps >= PLAYED_FPS)
      .map(read => partOf(read, read.frames / read.fps));
    const heard = own.filter(read => read.audioSec > 0).map(read => partOf(read, read.audioSec));

    const picture = holesOf(span, played);
    const audio = video.hasAudio ? holesOf(span, heard) : [];
    return picture.length + audio.length === 0 ? [] : [{ video: video.id, picture, audio }];
  });
}
