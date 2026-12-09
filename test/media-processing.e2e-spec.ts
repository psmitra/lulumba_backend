import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import {
  isAvailable,
  probe,
  probeImage,
  run,
} from '../src/workers/media-processing/ffmpeg.js';
import { jpegWithOrientation } from './utils/exif-jpeg.js';
import { startTestApp, type TestApp } from './utils/test-app.js';

/**
 * The whole flow with the real FFmpeg worker: upload a video or a photo, wait
 * for the background copies, check they are real files of the right size.
 * Skipped where FFmpeg is not installed.
 */
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
const hasFfmpeg = (await isAvailable(ffmpeg)) && (await isAvailable(ffprobe));

const CDN = 'https://cdn.example.test/media/';

interface WatermarkState {
  status: string;
  downloadUrl: string | null;
  fileName: string;
}

describe.skipIf(!hasFfmpeg)('media processing worker', () => {
  let t: TestApp;
  let dir: string;
  let video: Buffer;
  let photo: Buffer;
  let users = 0;

  beforeAll(async () => {
    t = await startTestApp('lulumba_media_processing_e2e', {
      WATERMARK_WORKER_ENABLED: 'true',
      FFMPEG_PATH: ffmpeg,
      FFPROBE_PATH: ffprobe,
    });
    dir = await mkdtemp(join(tmpdir(), 'lulumba-media-processing-e2e-'));
    await run(
      ffmpeg,
      [
        '-hide_banner',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=854x480:rate=15:duration=1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        'clip.mp4',
      ],
      { cwd: dir },
    );
    video = await readFile(join(dir, 'clip.mp4'));

    // A phone photo stored landscape, with EXIF saying "turn it sideways".
    await run(
      ffmpeg,
      [
        '-hide_banner',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=320x240',
        '-frames:v',
        '1',
        '-update',
        '1',
        'plain.jpg',
      ],
      { cwd: dir },
    );
    const plain = await readFile(join(dir, 'plain.jpg'));
    photo = jpegWithOrientation(6, 'MM', plain.subarray(2));
  }, 120_000);

  afterAll(async () => {
    await t?.stop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function owner(username: string) {
    const user = await t.user();
    await t.connection
      .collection('profiles')
      .updateOne({ externalUserId: user.id }, { $set: { username } });
    return user;
  }

  async function waitForWatermark(id: string, token: string) {
    let state: WatermarkState;
    const deadline = Date.now() + 60_000;
    do {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const res = await request(t.http)
        .get(`/api/v1/media/${id}/watermark`)
        .set({ Authorization: `Bearer ${token}` })
        .expect(200);
      state = res.body.data;
    } while (
      ['queued', 'processing'].includes(state.status) &&
      Date.now() < deadline
    );
    return state;
  }

  async function storedCopy(url: string, name: string) {
    const stored = t.storage.files.get(url.replace(CDN, ''));
    expect(stored).toBeDefined();
    await writeFile(join(dir, name), stored!.file);
    return { ...stored!, path: join(dir, name) };
  }

  it('makes a full-size watermarked MP4 and clean qualities up to the source size', async () => {
    const user = await owner(`studio${++users}`);
    const uploaded = await request(t.http)
      .post('/api/v1/media/uploads')
      .set({ Authorization: `Bearer ${user.token}` })
      .field('mediaType', 'video')
      .attach('file', video, 'Forest stream.mp4')
      .expect(201);
    const id = uploaded.body.data.id as string;

    const state = await waitForWatermark(id, user.token);
    expect(state).toMatchObject({
      status: 'ready',
      fileName: 'Forest stream-watermarked.mp4',
    });
    const copy = await storedCopy(state.downloadUrl!, 'copy.mp4');
    expect(copy.mimeType).toBe('video/mp4');
    expect(await probe(ffprobe, copy.path)).toMatchObject({
      width: 854,
      height: 480,
    });
    expect(copy.file.equals(video)).toBe(false);

    // Both jobs ran; the renditions job may finish just after the watermark.
    const jobs = t.connection.collection('video_processing_jobs');
    const deadline = Date.now() + 60_000;
    while (
      (await jobs.countDocuments({
        jobType: 'renditions',
        status: 'completed',
      })) < 1 &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    const media = await request(t.http)
      .get(`/api/v1/media/${id}`)
      .set({ Authorization: `Bearer ${user.token}` })
      .expect(200);
    const qualities = media.body.data.qualities as {
      quality: number;
      url: string;
      width: number;
      height: number;
    }[];
    // 480p source: 360 and 480, never an upscaled 720.
    expect(qualities.map((q) => [q.quality, q.width, q.height])).toEqual([
      [360, 640, 360],
      [480, 854, 480],
    ]);
    for (const quality of qualities) {
      const file = await storedCopy(quality.url, `q${quality.quality}.mp4`);
      expect(await probe(ffprobe, file.path)).toMatchObject({
        width: quality.width,
        height: quality.height,
      });
    }
    // The original is still the main file.
    expect(media.body.data.fileUrl).not.toBe(qualities[1].url);

    // The preview frame, made first: a small JPEG of at most 720px.
    const thumbnailUrl = media.body.data.thumbnailUrl as string;
    expect(thumbnailUrl).toMatch(
      /^https:\/\/cdn\.example\.test\/media\/thumbnails\/.+\.jpg$/,
    );
    const thumbnail = await storedCopy(thumbnailUrl, 'thumbnail.jpg');
    expect(thumbnail.mimeType).toBe('image/jpeg');
    expect(await probeImage(ffprobe, thumbnail.path)).toEqual({
      width: 720,
      height: 404,
    });
  }, 150_000);

  it('makes an upright watermarked JPEG of a sideways phone photo', async () => {
    const user = await owner(`studio${++users}`);
    const uploaded = await request(t.http)
      .post('/api/v1/media/uploads')
      .set({ Authorization: `Bearer ${user.token}` })
      .field('mediaType', 'image')
      .attach('file', photo, 'Sunset.jpg')
      .expect(201);
    const id = uploaded.body.data.id as string;
    expect(uploaded.body.data.qualities).toEqual([]);

    const state = await waitForWatermark(id, user.token);
    expect(state).toMatchObject({
      status: 'ready',
      fileName: 'Sunset-watermarked.jpg',
    });
    const copy = await storedCopy(state.downloadUrl!, 'copy.jpg');
    expect(copy.mimeType).toBe('image/jpeg');
    expect(await probeImage(ffprobe, copy.path)).toEqual({
      width: 240,
      height: 320,
    });
  }, 90_000);
});
