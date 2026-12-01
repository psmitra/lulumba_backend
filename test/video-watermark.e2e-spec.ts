import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import {
  isAvailable,
  probe,
  run,
} from '../src/workers/video-watermark/ffmpeg.js';
import { startTestApp, type TestApp } from './utils/test-app.js';

/**
 * The whole flow with the real FFmpeg worker: upload a video, wait for the
 * background copy, check it is a real watermarked MP4. Skipped where FFmpeg
 * is not installed.
 */
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
const hasFfmpeg = (await isAvailable(ffmpeg)) && (await isAvailable(ffprobe));

describe.skipIf(!hasFfmpeg)('video watermark worker', () => {
  let t: TestApp;
  let dir: string;
  let video: Buffer;

  beforeAll(async () => {
    t = await startTestApp('lulumba_watermark_e2e', {
      WATERMARK_WORKER_ENABLED: 'true',
      FFMPEG_PATH: ffmpeg,
      FFPROBE_PATH: ffprobe,
    });
    dir = await mkdtemp(join(tmpdir(), 'lulumba-watermark-e2e-'));
    await run(
      ffmpeg,
      [
        '-hide_banner',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=320x240:rate=15:duration=1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        'clip.mp4',
      ],
      { cwd: dir },
    );
    video = await readFile(join(dir, 'clip.mp4'));
  }, 120_000);

  afterAll(async () => {
    await t?.stop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('makes a watermarked MP4 in the background after upload', async () => {
    const owner = await t.user();
    await t.connection
      .collection('profiles')
      .updateOne(
        { externalUserId: owner.id },
        { $set: { username: 'studiogreen' } },
      );

    const uploaded = await request(t.http)
      .post('/api/v1/media/uploads')
      .set({ Authorization: `Bearer ${owner.token}` })
      .field('mediaType', 'video')
      .attach('file', video, 'Forest stream.mp4')
      .expect(201);
    const id = uploaded.body.data.id as string;

    let state: { status: string; downloadUrl: string | null; fileName: string };
    const deadline = Date.now() + 60_000;
    do {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const res = await request(t.http)
        .get(`/api/v1/media/${id}/watermark`)
        .set({ Authorization: `Bearer ${owner.token}` })
        .expect(200);
      state = res.body.data;
    } while (
      ['queued', 'processing'].includes(state.status) &&
      Date.now() < deadline
    );

    expect(state).toMatchObject({
      status: 'ready',
      fileName: 'Forest stream-watermarked.mp4',
    });
    const key = state.downloadUrl!.replace(
      'https://cdn.example.test/media/',
      '',
    );
    const stored = t.storage.files.get(key);
    expect(stored?.mimeType).toBe('video/mp4');

    // A real, playable video of the same size, and the original untouched.
    await writeFile(join(dir, 'copy.mp4'), stored!.file);
    expect(await probe(ffprobe, join(dir, 'copy.mp4'))).toMatchObject({
      width: 320,
      height: 240,
    });
    expect(stored!.file.equals(video)).toBe(false);
    const job = await t.connection
      .collection('video_processing_jobs')
      .findOne({ status: 'completed' });
    expect(job?.outputMediaId?.toString()).toBeTruthy();
  }, 90_000);
});
