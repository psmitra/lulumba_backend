/**
 * Builds the FFmpeg arguments that draw the watermark: an optional logo,
 * then the app name with the creator's @username under it, in the
 * bottom-right corner:
 *
 *        ┌────┐ Lumumba
 *        │logo│ @studiogreen
 *        └────┘
 *
 * The same drawing is used for videos and photos. Pure (no I/O) so it can
 * be unit-tested. File names are relative: FFmpeg runs with its working
 * directory set to the job's temp folder, which keeps Windows paths
 * (`C:\...`) out of the filter graph, where `:` and `\` are special.
 */

/** The text and files drawn, and the size of the frame they go on. */
export interface WatermarkDrawing {
  /** Size of the frame the watermark is drawn on (upright). */
  width: number;
  height: number;
  /** Text lines; the second is skipped when null. */
  title: string;
  handle: string | null;
  /** Relative file names inside the job folder. */
  titleFile: string;
  handleFile: string;
  logoFile: string | null;
  fontFile: string | null;
}

export interface WatermarkLayoutInput extends WatermarkDrawing {
  inputFile: string;
  outputFile: string;
}

export interface ImageWatermarkInput extends WatermarkDrawing {
  inputFile: string;
  outputFile: string;
  /**
   * Filters that turn the decoded picture upright (EXIF orientation), run
   * before it is scaled to `width` x `height`. FFmpeg's own rotation is
   * switched off, so this is the only one applied.
   */
  orient: string[];
}

/** Same files and text sizes for every frame; scaled to the short side. */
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

export function watermarkLayout(input: WatermarkDrawing): WatermarkLayout {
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

/**
 * The filter graph statements that draw the watermark on the frames
 * labelled `source`, then run `finish`, and label the result `out`. The
 * logo, when there is one, is the input labelled `logo`.
 */
function watermarkGraph(
  input: WatermarkDrawing,
  labels: { source: string; logo: string; out: string },
  finish: string[],
): string[] {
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

  const filters = [
    text(input.titleFile, titleSize, titleY),
    ...(handleY ? [text(input.handleFile, handleSize, handleY)] : []),
    ...finish,
  ].join(',');

  return input.logoFile
    ? [
        `[${labels.logo}]scale=-1:${logoHeight}[logo]`,
        `[${labels.source}][logo]overlay=x=W-${margin}-${textWidth}-${gap * 2}-w` +
          `:y=H-${margin}-h[base]`,
        `[base]${filters}[${labels.out}]`,
      ]
    : [`[${labels.source}]${filters}[${labels.out}]`];
}

/** Full-size watermarked MP4 of a video ("Download with watermark"). */
export function buildWatermarkArgs(input: WatermarkLayoutInput): string[] {
  // libx264 with yuv420p needs even dimensions.
  const graph = watermarkGraph(
    input,
    { source: '0:v', logo: '1:v', out: 'v' },
    ['scale=trunc(iw/2)*2:trunc(ih/2)*2', 'format=yuv420p'],
  ).join(';');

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

/**
 * Watermarked JPEG of a photo: turned upright, scaled to `width` x `height`,
 * transparent parts on white, first frame only (animated GIFs).
 */
export function buildImageWatermarkArgs(input: ImageWatermarkInput): string[] {
  const { width, height } = input;
  const graph = [
    `[0:v]${[...input.orient, `scale=${width}:${height}`, 'format=rgba'].join(',')}[img]`,
    `color=c=white:s=${width}x${height},format=rgba[bg]`,
    '[bg][img]overlay=shortest=1,format=rgb24[src]',
    ...watermarkGraph(input, { source: 'src', logo: '1:v', out: 'v' }, [
      'format=yuvj420p',
    ]),
  ].join(';');

  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    // EXIF orientation is applied by `orient`, never twice.
    '-noautorotate',
    '-i',
    input.inputFile,
    ...(input.logoFile ? ['-i', input.logoFile] : []),
    '-filter_complex',
    graph,
    '-map',
    '[v]',
    '-frames:v',
    '1',
    // JPEG quality: 2 (best) to 31.
    '-q:v',
    '3',
    // One file, not an image sequence.
    '-update',
    '1',
    input.outputFile,
  ];
}

/** `holiday.mov` → `holiday-watermarked.mp4` (or `.jpg` for photos). */
export function watermarkedFileName(
  original: string,
  extension = 'mp4',
): string {
  const dot = original.lastIndexOf('.');
  const base = (dot > 0 ? original.slice(0, dot) : original) || 'file';
  return `${base.slice(0, 220)}-watermarked.${extension}`;
}
