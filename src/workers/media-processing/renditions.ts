/**
 * Clean, smaller copies of a video for slower connections: 360p, 480p and
 * 720p (the short side, so portrait videos work the same), only those at or
 * below the video's own size, never upscaled. Pure, no I/O.
 */

/** Qualities made, smallest first (the order they are encoded in). */
export const RENDITION_QUALITIES = [360, 480, 720] as const;

/** Bitrate ceilings, so each quality stays playable on its connection. */
const BITRATE_KBPS: Record<number, { video: number; audio: number }> = {
  360: { video: 800, audio: 96 },
  480: { video: 1400, audio: 128 },
  720: { video: 2800, audio: 128 },
};

export interface RenditionPlan {
  /** Short side in pixels: 360, 480, 720 (or the video's own, if smaller). */
  quality: number;
  width: number;
  height: number;
  videoKbps: number;
  audioKbps: number;
}

/**
 * The renditions to make for a video of this (upright) size. A video
 * smaller than 360p gets one copy at its own size, so every video has a
 * web-playable MP4 whatever it was uploaded as.
 */
export function planRenditions(width: number, height: number): RenditionPlan[] {
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  const fitting = RENDITION_QUALITIES.filter((quality) => quality <= short);
  // Rounded down, so a small video is never upscaled, not even by a pixel.
  const qualities =
    fitting.length > 0
      ? [...fitting]
      : [Math.max(2, Math.floor(short / 2) * 2)];

  return qualities.map((quality) => {
    const other = even((long * quality) / short);
    const bitrate = BITRATE_KBPS[quality] ?? BITRATE_KBPS[360]!;
    return {
      quality,
      width: width >= height ? other : quality,
      height: width >= height ? quality : other,
      videoKbps: bitrate.video,
      audioKbps: bitrate.audio,
    };
  });
}

export function buildRenditionArgs(
  plan: RenditionPlan,
  inputFile: string,
  outputFile: string,
): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-i',
    inputFile,
    '-map',
    '0:v:0',
    // Audio when there is any; `?` keeps silent videos working.
    '-map',
    '0:a:0?',
    '-vf',
    `scale=${plan.width}:${plan.height},format=yuv420p`,
    // 60 fps phone videos don't need it at these sizes.
    '-fpsmax',
    '30',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-profile:v',
    'main',
    '-crf',
    '23',
    '-maxrate',
    `${plan.videoKbps}k`,
    '-bufsize',
    `${plan.videoKbps * 2}k`,
    '-c:a',
    'aac',
    '-ac',
    '2',
    '-b:a',
    `${plan.audioKbps}k`,
    // Starts playing before it has fully downloaded.
    '-movflags',
    '+faststart',
    outputFile,
  ];
}

/** `holiday.mov`, 480 → `holiday-480p.mp4`. */
export function renditionFileName(original: string, quality: number): string {
  const dot = original.lastIndexOf('.');
  const base = (dot > 0 ? original.slice(0, dot) : original) || 'video';
  return `${base.slice(0, 220)}-${quality}p.mp4`;
}

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}
