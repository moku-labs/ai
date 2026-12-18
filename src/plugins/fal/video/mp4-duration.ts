/**
 * @file Length of an mp4 / mov file from its `moov` > `mvhd` box. Pure byte
 * parsing, no dependency. Used by the price table (Muse Video 2 bills the
 * seconds of its input videos) and by the length checks before an upload.
 */
import { readFileSync } from "node:fs";

/** One box: its type and the range of its payload. */
type Box = {
  /** Four-character type, e.g. "moov". */
  type: string;
  /** First payload byte. */
  start: number;
  /** One past the last payload byte. */
  end: number;
};

/** Size of a plain box header: 32-bit size + type. */
const HEADER_BYTES = 8;

/** Size of a box header with a 64-bit size. */
const LARGE_HEADER_BYTES = 16;

/** Size field value: the real size is the 64-bit field after the type. */
const LARGE_SIZE = 1;

/** Size field value: the box runs to the end of the file. */
const TO_END_SIZE = 0;

/** `mvhd` duration that means "unknown", version 0. */
const UNKNOWN_DURATION_32 = 0xff_ff_ff_ff;

/** `mvhd` duration that means "unknown", version 1. */
const UNKNOWN_DURATION_64 = 0xff_ff_ff_ff_ff_ff_ff_ffn;

/**
 * Reads the box that starts at `offset`.
 *
 * @param view - The file.
 * @param offset - First byte of the box header.
 * @param limit - End of the enclosing range.
 * @returns The box, or undefined when its header or size does not fit.
 */
function readBox(view: DataView, offset: number, limit: number): Box | undefined {
  if (offset + HEADER_BYTES > limit) return undefined;
  const shortSize = view.getUint32(offset);
  const type = String.fromCodePoint(
    ...[4, 5, 6, 7].map(position => view.getUint8(offset + position))
  );

  // The size is 32-bit, 64-bit after the type, or "to the end".
  let size = shortSize;
  let headerBytes = HEADER_BYTES;
  if (shortSize === TO_END_SIZE) size = limit - offset;
  if (shortSize === LARGE_SIZE) {
    if (offset + LARGE_HEADER_BYTES > limit) return undefined;
    size = Number(view.getBigUint64(offset + HEADER_BYTES));
    headerBytes = LARGE_HEADER_BYTES;
  }

  if (size < headerBytes || offset + size > limit) return undefined;
  return { type, start: offset + headerBytes, end: offset + size };
}

/**
 * Finds the first box of `type` in a range.
 *
 * @param view - The file.
 * @param type - Four-character box type.
 * @param start - First byte of the range.
 * @param end - One past the last byte of the range.
 * @returns The box, or undefined.
 */
function findBox(view: DataView, type: string, start: number, end: number): Box | undefined {
  let box = readBox(view, start, end);
  while (box !== undefined && box.type !== type) box = readBox(view, box.end, end);
  return box;
}

/**
 * Length in seconds from an mp4 / mov file's bytes.
 *
 * @param bytes - The whole file (or everything up to the end of `moov`).
 * @returns Seconds, or undefined for another format, a broken file, or a header without a length (a fragmented mp4).
 * @example
 * ```ts
 * mp4Seconds(new Uint8Array([1, 2, 3])); // => undefined
 * ```
 */
export function mp4Seconds(bytes: Uint8Array): number | undefined {
  // moov > mvhd; either one missing means there is no length to read.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const moov = findBox(view, "moov", 0, bytes.byteLength);
  if (moov === undefined) return undefined;
  const mvhd = findBox(view, "mvhd", moov.start, moov.end);
  if (mvhd === undefined) return undefined;

  // Version 1 has 64-bit dates and duration, version 0 has 32-bit ones.
  const isLong = mvhd.end > mvhd.start && view.getUint8(mvhd.start) === 1;
  const timescaleAt = mvhd.start + (isLong ? 20 : 12);
  const durationAt = timescaleAt + 4;
  if (durationAt + (isLong ? 8 : 4) > mvhd.end) return undefined;

  const timescale = view.getUint32(timescaleAt);
  const duration = isLong ? view.getBigUint64(durationAt) : view.getUint32(durationAt);
  const isUnknown = duration === UNKNOWN_DURATION_32 || duration === UNKNOWN_DURATION_64;
  if (timescale === 0 || isUnknown || Number(duration) === 0) return undefined;
  return Number(duration) / timescale;
}

/**
 * Length in seconds of a local video file.
 *
 * @param filePath - Path of the file.
 * @returns Seconds, or undefined when the file or its length cannot be read.
 * @example
 * ```ts
 * videoFileSeconds("missing.mp4"); // => undefined
 * ```
 */
export function videoFileSeconds(filePath: string): number | undefined {
  try {
    return mp4Seconds(new Uint8Array(readFileSync(filePath)));
  } catch {
    return undefined;
  }
}
