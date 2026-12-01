/**
 * Builds the FFmpeg arguments that draw the watermark: an optional logo,
 * then the app name with the creator's @username under it, in the
 * bottom-right corner:
 *
 *        ┌────┐ Lumumba
 *        │logo│ @studiogreen
 *        └────┘
 *
 * Pure (no I/O) so it can be unit-tested. File names are relative: FFmpeg
 * runs with its working directory set to the job's temp folder, which keeps
 * Windows paths (`C:\...`) out of the filter graph, where `:` and `\` are
 * special.
 */

export interface WatermarkLayoutInput {
  /** Frame size after rotation, from ffprobe. */
  width: number;
  height: number;
  /** Text lines; the second is skipped when null. */
  title: string;
  handle: string | null;
  /** Relative file names inside the job folder. */
  inputFile: string;
  outputFile: string;
  titleFile: string;
  handleFile: string;
  logoFile: string | null;
  fontFile: string | null;
}

/** Same files and text sizes for every video; scaled to the short side. */
export interface WatermarkLayout {
  margin: number;
  gap: number;
  titleSize: number;
  handleSize: number;
  logoHeight: number;
  /** Estimated width of the text column, so the logo sits left of it. */
  textWidth: number;
}

// Average glyph width relative to the font size for typical sans fonts;
// slightly generous so the text never runs into the right edge.
const GLYPH_WIDTH = 0.62;

export function watermarkLayout(input: WatermarkLayoutInput): WatermarkLayout {
  const short = Math.max(1, Math.min(input.width, input.height));
  const titleSize = Math.max(12, Math.round(short * 0.05));
  const handleSize = Math.max(10, Math.round(short * 0.036));
  const gap = Math.max(2, Math.round(short * 0.008));
  const lines = [{ text: input.title, size: titleSize }];
  if (input.handle) {
    lines.push({ text: input.handle, size: handleSize });
  }
  const textWidth = Math.ceil(
    Math.max(...lines.map(({ text, size }) => text.length * size)) *
      GLYPH_WIDTH,
  );
  return {
    margin: Math.max(8, Math.round(short * 0.035)),
    gap,
    titleSize,
    handleSize,
    logoHeight: input.handle ? titleSize + gap + handleSize : titleSize * 1.4,
    textWidth,
  };
}

export function buildWatermarkArgs(input: WatermarkLayoutInput): string[] {
  const layout = watermarkLayout(input);
  const { margin, gap, titleSize, handleSize, textWidth } = layout;
  const logoHeight = Math.round(layout.logoHeight);

  // Bottom edge of the text block, measured from the bottom of the frame.
  const handleY = input.handle ? `h-${margin}-${handleSize}` : null;
  const titleY = input.handle
    ? `h-${margin}-${handleSize}-${gap}-${titleSize}`
    : `h-${margin}-${titleSize}`;
  const textX = `w-${margin}-${textWidth}`;

  const text = (file: string, size: number, y: string) =>
    [
      `drawtext=textfile=${file}`,
      'expansion=none',
      ...(input.fontFile ? [`fontfile=${input.fontFile}`] : []),
      `fontsize=${size}`,
      'fontcolor=white',
      'shadowcolor=black@0.6',
      `shadowx=${Math.max(1, Math.round(size / 16))}`,
      `shadowy=${Math.max(1, Math.round(size / 16))}`,
      `x=${textX}`,
      `y=${y}`,
    ].join(':');

  const textFilters = [
    text(input.titleFile, titleSize, titleY),
    ...(handleY ? [text(input.handleFile, handleSize, handleY)] : []),
  ];
  // libx264 with yuv420p needs even dimensions.
  const finish = 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p';

  const graph = input.logoFile
    ? [
        `[1:v]scale=-1:${logoHeight}[logo]`,
        `[0:v][logo]overlay=x=W-${margin}-${textWidth}-${gap * 2}-w` +
          `:y=H-${margin}-h[base]`,
        `[base]${[...textFilters, finish].join(',')}[v]`,
      ].join(';')
    : `[0:v]${[...textFilters, finish].join(',')}[v]`;

  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-i',
    input.inputFile,
    ...(input.logoFile ? ['-i', input.logoFile] : []),
    '-filter_complex',
    graph,
    '-map',
    '[v]',
    // Audio unchanged when there is any; `?` keeps silent videos working.
    '-map',
    '0:a?',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    // Playable while downloading.
    '-movflags',
    '+faststart',
    input.outputFile,
  ];
}

/** `holiday.mov` → `holiday-watermarked.mp4`. */
export function watermarkedFileName(original: string): string {
  const dot = original.lastIndexOf('.');
  const base = (dot > 0 ? original.slice(0, dot) : original) || 'video';
  return `${base.slice(0, 220)}-watermarked.mp4`;
}
