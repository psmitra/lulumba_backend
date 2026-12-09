/**
 * Phone cameras store photos sideways and record how to turn them upright
 * in the EXIF `Orientation` tag. FFmpeg versions differ in whether they
 * apply it, so the worker reads it here and applies it itself (with
 * FFmpeg's own rotation switched off). Pure, no I/O.
 */

/** EXIF Orientation, 1 (upright) to 8. */
export type ExifOrientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

const ORIENTATION_TAG = 0x0112;

/**
 * The EXIF orientation of a JPEG or TIFF file, or 1 when it has none (or
 * the file is another format, or damaged).
 */
export function readExifOrientation(file: Buffer): ExifOrientation {
  try {
    if (file[0] === 0xff && file[1] === 0xd8) {
      return fromJpeg(file);
    }
    if (isTiffHeader(file, 0)) {
      return fromTiff(file, 0);
    }
  } catch {
    // A damaged header is treated as upright, never as a failure.
  }
  return 1;
}

/** FFmpeg filters that turn a picture with this orientation upright. */
export function orientationFilters(orientation: ExifOrientation): string[] {
  switch (orientation) {
    case 2:
      return ['hflip'];
    case 3:
      return ['hflip', 'vflip'];
    case 4:
      return ['vflip'];
    case 5:
      return ['transpose=0'];
    case 6:
      return ['transpose=1'];
    case 7:
      return ['transpose=3'];
    case 8:
      return ['transpose=2'];
    default:
      return [];
  }
}

/** True for orientations 5 to 8, which swap width and height. */
export function isSideways(orientation: ExifOrientation): boolean {
  return orientation >= 5;
}

/**
 * The largest size with the same shape that fits in `max` x `max`, never
 * larger than the original; even numbers (JPEG chroma subsampling).
 */
export function fitWithin(
  width: number,
  height: number,
  max: number,
): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return {
    width: even(width * scale),
    height: even(height * scale),
  };
}

function even(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2);
}

function fromJpeg(file: Buffer): ExifOrientation {
  let offset = 2;
  while (offset + 4 <= file.length) {
    if (file[offset] !== 0xff) {
      return 1;
    }
    const marker = file[offset + 1]!;
    // Start of scan: the image data begins, no more headers.
    if (marker === 0xda) {
      return 1;
    }
    const length = file.readUInt16BE(offset + 2);
    const start = offset + 4;
    if (
      marker === 0xe1 &&
      file.toString('latin1', start, start + 6) === 'Exif\0\0'
    ) {
      return fromTiff(file, start + 6);
    }
    offset += 2 + length;
  }
  return 1;
}

function isTiffHeader(file: Buffer, at: number): boolean {
  const order = file.toString('latin1', at, at + 2);
  return order === 'II' || order === 'MM';
}

function fromTiff(file: Buffer, tiff: number): ExifOrientation {
  if (!isTiffHeader(file, tiff)) {
    return 1;
  }
  const little = file.toString('latin1', tiff, tiff + 2) === 'II';
  const u16 = (at: number) =>
    little ? file.readUInt16LE(at) : file.readUInt16BE(at);
  const u32 = (at: number) =>
    little ? file.readUInt32LE(at) : file.readUInt32BE(at);

  const ifd = tiff + u32(tiff + 4);
  const entries = u16(ifd);
  for (let i = 0; i < entries; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (u16(entry) === ORIENTATION_TAG) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? (value as ExifOrientation) : 1;
    }
  }
  return 1;
}
