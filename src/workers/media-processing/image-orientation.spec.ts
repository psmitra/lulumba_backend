import {
  fitWithin,
  isSideways,
  orientationFilters,
  readExifOrientation,
} from './image-orientation.js';
import { jpegWithOrientation } from '../../../test/utils/exif-jpeg.js';

describe('readExifOrientation', () => {
  it.each([1, 3, 6, 8])('reads orientation %i (big endian)', (value) => {
    expect(readExifOrientation(jpegWithOrientation(value))).toBe(value);
  });

  it('reads little-endian EXIF (most Android phones)', () => {
    expect(readExifOrientation(jpegWithOrientation(6, 'II'))).toBe(6);
  });

  it('skips other segments before the EXIF block', () => {
    const jfif = Buffer.from('ffe000104a46494600010100000100010000', 'hex');
    const withExif = jpegWithOrientation(8);
    const file = Buffer.concat([
      withExif.subarray(0, 2),
      jfif,
      withExif.subarray(2),
    ]);
    expect(readExifOrientation(file)).toBe(8);
  });

  it('treats missing, unknown or damaged data as upright', () => {
    expect(readExifOrientation(Buffer.from('ffd8ffd9', 'hex'))).toBe(1);
    expect(readExifOrientation(jpegWithOrientation(9))).toBe(1);
    expect(readExifOrientation(jpegWithOrientation(6).subarray(0, 20))).toBe(1);
    expect(readExifOrientation(Buffer.from('89504e47', 'hex'))).toBe(1);
  });
});

describe('orientationFilters', () => {
  it('turns sideways photos with transpose and mirrored ones with flips', () => {
    expect(orientationFilters(1)).toEqual([]);
    expect(orientationFilters(3)).toEqual(['hflip', 'vflip']);
    expect(orientationFilters(6)).toEqual(['transpose=1']);
    expect(orientationFilters(8)).toEqual(['transpose=2']);
    expect(isSideways(6)).toBe(true);
    expect(isSideways(3)).toBe(false);
  });
});

describe('fitWithin', () => {
  it('fits the long side to the limit, keeping the shape', () => {
    expect(fitWithin(4032, 3024, 1080)).toEqual({ width: 1080, height: 810 });
    expect(fitWithin(3024, 4032, 1080)).toEqual({ width: 810, height: 1080 });
  });

  it('never enlarges, and keeps sizes even', () => {
    expect(fitWithin(641, 481, 1080)).toEqual({ width: 640, height: 480 });
  });
});
