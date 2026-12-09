import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { comparePngBuffers, computeNoiseFloor } from '../../src/eval/visual.js';

function makeSolidPng(
  width: number,
  height: number,
  bg: [number, number, number, number],
  rect?: { x: number; y: number; w: number; h: number; color: [number, number, number, number] },
): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      let col = bg;
      if (rect && x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h) {
        col = rect.color;
      }
      png.data[idx] = col[0];
      png.data[idx + 1] = col[1];
      png.data[idx + 2] = col[2];
      png.data[idx + 3] = col[3];
    }
  }
  return PNG.sync.write(png);
}

describe('visual diffing and noise floor', () => {
  it('returns 0 diff ratio for identical PNGs', () => {
    const a = makeSolidPng(60, 40, [255, 255, 255, 255], {
      x: 10,
      y: 10,
      w: 20,
      h: 20,
      color: [30, 64, 175, 255],
    });
    const diff = comparePngBuffers(a, a);
    expect(diff.diffRatio).toBe(0);
    expect(diff.diffPixels).toBe(0);
    expect(diff.dimensionsChanged).toBe(false);
    expect(diff.diffPngBuffer.length).toBeGreaterThan(0);
  });

  it('detects a 10px layout shift', () => {
    const good = makeSolidPng(80, 40, [255, 255, 255, 255], {
      x: 10,
      y: 10,
      w: 20,
      h: 20,
      color: [30, 64, 175, 255],
    });
    const bad = makeSolidPng(80, 40, [255, 255, 255, 255], {
      x: 20,
      y: 10,
      w: 20,
      h: 20,
      color: [30, 64, 175, 255],
    });
    const diff = comparePngBuffers(good, bad);
    expect(diff.diffRatio).toBeGreaterThan(0.1);
    expect(diff.diffPixels).toBeGreaterThan(0);
  });

  it('handles dimension changes cleanly without throwing', () => {
    const small = makeSolidPng(50, 30, [255, 255, 255, 255]);
    const larger = makeSolidPng(70, 40, [255, 255, 255, 255]);
    const diff = comparePngBuffers(small, larger);
    expect(diff.dimensionsChanged).toBe(true);
    expect(diff.width).toBe(70);
    expect(diff.height).toBe(40);
    expect(diff.diffRatio).toBeGreaterThan(0.4);
  });

  it('computes noise floor and effectiveThreshold = max(userThreshold, noiseFloor * safetyFactor)', () => {
    const frame1 = makeSolidPng(100, 100, [255, 255, 255, 255]);
    const frame2 = makeSolidPng(100, 100, [255, 255, 255, 255]);
    const cleanNoise = computeNoiseFloor([frame1, frame2, frame1], 0.01, 3);
    expect(cleanNoise.noiseFloor).toBe(0);
    expect(cleanNoise.effectiveThreshold).toBe(0.01);

    // 100 noisy pixels out of 10,000 = 0.01 noise floor -> * 3 = 0.03 > 0.01
    const noisyFrame = makeSolidPng(100, 100, [255, 255, 255, 255], {
      x: 0,
      y: 0,
      w: 10,
      h: 10,
      color: [0, 0, 0, 255],
    });
    const elevated = computeNoiseFloor([frame1, noisyFrame, frame1], 0.01, 3);
    expect(elevated.noiseFloor).toBeCloseTo(0.01, 4);
    expect(elevated.effectiveThreshold).toBeCloseTo(0.03, 4);
  });
});
