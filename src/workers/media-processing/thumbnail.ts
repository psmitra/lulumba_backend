/** Longest side of a video's thumbnail, in pixels: light enough for feeds. */
export const THUMBNAIL_MAX_SIDE = 720;

// Frames FFmpeg's `thumbnail` filter compares to pick the most typical one
// (so not a black fade-in or a blurred frame): about a second of video.
const CANDIDATE_FRAMES = 30;

/**
 * Where to start looking for the thumbnail frame: a little way in, since
 * many videos open on black, but never past a short clip's middle.
 */
export function thumbnailSeekSeconds(durationSeconds: number | null): number {
  if (!durationSeconds || durationSeconds <= 0) return 0;
  return Math.min(1, durationSeconds / 4);
}

/**
 * FFmpeg arguments for a JPEG thumbnail of `width` x `height` (the video's
 * displayed size, scaled down). FFmpeg turns portrait phone videos upright
 * itself before the filters run.
 */
export function buildThumbnailArgs(input: {
  inputFile: string;
  outputFile: string;
  width: number;
  height: number;
  seekSeconds: number;
}): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-ss',
    input.seekSeconds.toFixed(3),
    '-i',
    input.inputFile,
    '-an',
    '-sn',
    '-dn',
    '-vf',
    `thumbnail=n=${CANDIDATE_FRAMES},scale=${input.width}:${input.height},` +
      'setsar=1,format=yuvj420p',
    '-frames:v',
    '1',
    '-q:v',
    '4',
    '-update',
    '1',
    input.outputFile,
  ];
}
