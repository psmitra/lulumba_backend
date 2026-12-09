import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isAvailable, probe, probeImage, run } from './ffmpeg.js';
import { fitWithin } from './image-orientation.js';
import {
  buildThumbnailArgs,
  THUMBNAIL_MAX_SIDE,
  thumbnailSeekSeconds,
} from './thumbnail.js';

describe('thumbnailSeekSeconds', () => {
  it('looks a second in, but never past a short clip’s first quarter', () => {
    expect(thumbnailSeekSeconds(60)).toBe(1);
    expect(thumbnailSeekSeconds(2)).toBe(0.5);
    expect(thumbnailSeekSeconds(null)).toBe(0);
    expect(thumbnailSeekSeconds(0)).toBe(0);
  });
});

describe('buildThumbnailArgs', () => {
  it('picks a typical frame, scales it and writes one JPEG', () => {
    const args = buildThumbnailArgs({
      inputFile: 'input.mov',
      outputFile: 'thumb.jpg',
      width: 720,
      height: 406,
      seekSeconds: 1,
    });
    expect(args.join(' ')).toContain('-ss 1.000 -i input.mov -an');
    expect(args).toContain(
      'thumbnail=n=30,scale=720:406,setsar=1,format=yuvj420p',
    );
    expect(args.join(' ')).toContain('-frames:v 1 -q:v 4 -update 1');
    expect(args.at(-1)).toBe('thumb.jpg');
    // Rotation is left to FFmpeg's automatic turning of phone videos.
    expect(args).not.toContain('-noautorotate');
  });
});

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
const hasFfmpeg = (await isAvailable(ffmpeg)) && (await isAvailable(ffprobe));

describe.skipIf(!hasFfmpeg)('thumbnail with real FFmpeg', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'lulumba-thumbnail-'));
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function thumbnailOf(name: string) {
    const info = await probe(ffprobe, join(dir, name));
    const size = fitWithin(info.width, info.height, THUMBNAIL_MAX_SIDE);
    const output = `${name}.jpg`;
    await run(
      ffmpeg,
      buildThumbnailArgs({
        inputFile: name,
        outputFile: output,
        ...size,
        seekSeconds: thumbnailSeekSeconds(info.durationSeconds),
      }),
      { cwd: dir },
    );
    return {
      ...(await probeImage(ffprobe, join(dir, output))),
      bytes: (await stat(join(dir, output))).size,
    };
  }

  it('makes a small JPEG of a 1080p video, at most 720px', async () => {
    await run(
      ffmpeg,
      [
        '-hide_banner',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=1920x1080:rate=30:duration=2',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        'hd.mp4',
      ],
      { cwd: dir },
    );
    const thumb = await thumbnailOf('hd.mp4');
    expect(thumb).toMatchObject({ width: 720, height: 404 });
    expect(thumb.bytes).toBeLessThan(150_000);
  }, 60_000);

  it('turns a portrait phone video upright, and handles very short clips', async () => {
    await run(
      ffmpeg,
      [
        '-hide_banner',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=640x360:rate=30:duration=0.3',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        'short.mp4',
      ],
      { cwd: dir },
    );
    // Stored landscape, with "show it turned 90°" as phones record it.
    await run(
      ffmpeg,
      [
        '-hide_banner',
        '-y',
        '-display_rotation',
        '90',
        '-i',
        'short.mp4',
        '-c',
        'copy',
        'phone.mp4',
      ],
      { cwd: dir },
    );
    expect(await thumbnailOf('short.mp4')).toMatchObject({
      width: 640,
      height: 360,
    });
    expect(await thumbnailOf('phone.mp4')).toMatchObject({
      width: 360,
      height: 640,
    });
  }, 60_000);
});
