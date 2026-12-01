import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAvailable, probe, run } from './ffmpeg.js';
import {
  buildWatermarkArgs,
  watermarkedFileName,
  watermarkLayout,
  type WatermarkLayoutInput,
} from './watermark-filter.js';

const base: WatermarkLayoutInput = {
  width: 1920,
  height: 1080,
  title: 'Lumumba',
  handle: '@studiogreen',
  inputFile: 'input.mp4',
  outputFile: 'output.mp4',
  titleFile: 'title.txt',
  handleFile: 'handle.txt',
  logoFile: null,
  fontFile: null,
};

const graphOf = (args: string[]) => args[args.indexOf('-filter_complex') + 1];

describe('watermarkLayout', () => {
  it('scales with the short side, so portrait and landscape match', () => {
    const landscape = watermarkLayout(base);
    const portrait = watermarkLayout({ ...base, width: 1080, height: 1920 });
    expect(portrait).toEqual(landscape);
    expect(landscape.titleSize).toBe(54);
  });

  it('keeps text readable on tiny videos', () => {
    const tiny = watermarkLayout({ ...base, width: 96, height: 64 });
    expect(tiny.titleSize).toBeGreaterThanOrEqual(12);
    expect(tiny.handleSize).toBeGreaterThanOrEqual(10);
  });
});

describe('buildWatermarkArgs', () => {
  it('draws the title and the handle, reading text from files', () => {
    const graph = graphOf(buildWatermarkArgs(base));
    expect(graph).toContain('drawtext=textfile=title.txt:expansion=none');
    expect(graph).toContain('drawtext=textfile=handle.txt:expansion=none');
    expect(graph).not.toContain('studiogreen');
    expect(graph).toMatch(/format=yuv420p\[v\]$/);
  });

  it('leaves the handle out when the creator has no username', () => {
    const graph = graphOf(buildWatermarkArgs({ ...base, handle: null }));
    expect(graph).toContain('title.txt');
    expect(graph).not.toContain('handle.txt');
  });

  it('adds the logo as a second input with an overlay', () => {
    const args = buildWatermarkArgs({ ...base, logoFile: 'logo.png' });
    expect(args.slice(args.indexOf('-i'), args.indexOf('-i') + 4)).toEqual([
      '-i',
      'input.mp4',
      '-i',
      'logo.png',
    ]);
    expect(graphOf(args)).toMatch(/^\[1:v\]scale=-1:\d+\[logo\];/);
  });

  it('keeps audio optional and writes a streamable MP4', () => {
    const args = buildWatermarkArgs(base);
    expect(args).toContain('0:a?');
    expect(args.join(' ')).toContain('-movflags +faststart');
    expect(args.at(-1)).toBe('output.mp4');
  });
});

describe('watermarkedFileName', () => {
  it.each([
    ['forest.mov', 'forest-watermarked.mp4'],
    ['my.trip.mp4', 'my.trip-watermarked.mp4'],
    ['.mp4', '.mp4-watermarked.mp4'],
    ['noext', 'noext-watermarked.mp4'],
  ])('%s → %s', (original, expected) => {
    expect(watermarkedFileName(original)).toBe(expected);
  });
});

// Runs the real thing where FFmpeg is installed; skipped elsewhere.
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
const hasFfmpeg = (await isAvailable(ffmpeg)) && (await isAvailable(ffprobe));

describe.skipIf(!hasFfmpeg)('with FFmpeg', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'lulumba-watermark-test-'));
    // 2 s portrait test pattern with a tone; odd width on purpose.
    await run(
      ffmpeg,
      [
        '-hide_banner',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=361x640:rate=25:duration=2',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=2',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv444p',
        '-c:a',
        'aac',
        '-shortest',
        'input.mp4',
      ],
      { cwd: dir },
    );
    await writeFile(join(dir, 'title.txt'), 'Lumumba');
    await writeFile(join(dir, 'handle.txt'), '@studiogreen');
  }, 60_000);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('produces a playable MP4 with even size and the audio kept', async () => {
    const info = await probe(ffprobe, join(dir, 'input.mp4'));
    expect(info).toMatchObject({ width: 361, height: 640 });

    await run(
      ffmpeg,
      buildWatermarkArgs({
        ...base,
        width: info.width,
        height: info.height,
        fontFile: null,
      }).concat([]),
      { cwd: dir, timeoutMs: 60_000 },
    );

    const output = await probe(ffprobe, join(dir, 'output.mp4'));
    expect(output).toMatchObject({ width: 360, height: 640 });
    const streams = await run(ffprobe, [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type',
      '-of',
      'csv=p=0',
      join(dir, 'output.mp4'),
    ]);
    expect(streams.split(/\s+/).filter(Boolean).sort()).toEqual([
      'audio',
      'video',
    ]);
  }, 60_000);
});
