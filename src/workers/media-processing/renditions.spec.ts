import {
  buildRenditionArgs,
  planRenditions,
  renditionFileName,
} from './renditions.js';

describe('planRenditions', () => {
  it('makes 360p, 480p and 720p of a 1080p video, never more', () => {
    expect(planRenditions(1920, 1080)).toEqual([
      expect.objectContaining({ quality: 360, width: 640, height: 360 }),
      expect.objectContaining({ quality: 480, width: 854, height: 480 }),
      expect.objectContaining({ quality: 720, width: 1280, height: 720 }),
    ]);
  });

  it('uses the short side, so portrait videos get the same qualities', () => {
    expect(
      planRenditions(1080, 1920).map(({ quality, width, height }) => ({
        quality,
        width,
        height,
      })),
    ).toEqual([
      { quality: 360, width: 360, height: 640 },
      { quality: 480, width: 480, height: 854 },
      { quality: 720, width: 720, height: 1280 },
    ]);
  });

  it('never upscales: a 480p video gets 360p and 480p', () => {
    expect(planRenditions(854, 480).map((plan) => plan.quality)).toEqual([
      360, 480,
    ]);
  });

  it('gives a video smaller than 360p one copy at its own size', () => {
    expect(planRenditions(320, 241)).toEqual([
      expect.objectContaining({ quality: 240, width: 318, height: 240 }),
    ]);
  });

  it('caps the bitrate per quality', () => {
    const [p360, , p720] = planRenditions(1280, 720);
    expect(p360).toMatchObject({ videoKbps: 800, audioKbps: 96 });
    expect(p720).toMatchObject({ videoKbps: 2800, audioKbps: 128 });
  });
});

describe('buildRenditionArgs', () => {
  const [plan] = planRenditions(1280, 720);

  it('scales to the exact size and keeps audio optional', () => {
    const args = buildRenditionArgs(plan!, 'input.mov', '360p.mp4');
    expect(args).toContain('scale=640:360,format=yuv420p');
    expect(args).toContain('0:a:0?');
    expect(args.join(' ')).toContain('-maxrate 800k -bufsize 1600k');
    expect(args.join(' ')).toContain('-movflags +faststart');
    expect(args.at(-1)).toBe('360p.mp4');
  });
});

describe('renditionFileName', () => {
  it.each([
    ['forest.mov', 480, 'forest-480p.mp4'],
    ['my.trip.mp4', 720, 'my.trip-720p.mp4'],
    ['noext', 360, 'noext-360p.mp4'],
  ])('%s at %ip → %s', (original, quality, expected) => {
    expect(renditionFileName(original, quality)).toBe(expected);
  });
});
