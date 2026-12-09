import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

export interface VisualDiffResult {
  diffRatio: number;
  diffPixels: number;
  totalPixels: number;
  width: number;
  height: number;
  dimensionsChanged: boolean;
  diffPngBuffer: Buffer;
}

export interface NoiseFloorResult {
  noiseFloor: number;
  effectiveThreshold: number;
  pairwiseRatios: number[];
}

function padPngToCanvas(
  src: PNG,
  targetWidth: number,
  targetHeight: number,
  padRgba: [number, number, number, number],
): Uint8Array {
  if (src.width === targetWidth && src.height === targetHeight) {
    return src.data;
  }

  const out = new Uint8Array(targetWidth * targetHeight * 4);
  for (let y = 0; y < targetHeight; y += 1) {
    for (let x = 0; x < targetWidth; x += 1) {
      const dstIdx = (y * targetWidth + x) * 4;
      if (x < src.width && y < src.height) {
        const srcIdx = (y * src.width + x) * 4;
        out[dstIdx] = src.data[srcIdx]!;
        out[dstIdx + 1] = src.data[srcIdx + 1]!;
        out[dstIdx + 2] = src.data[srcIdx + 2]!;
        out[dstIdx + 3] = src.data[srcIdx + 3]!;
      } else {
        out[dstIdx] = padRgba[0];
        out[dstIdx + 1] = padRgba[1];
        out[dstIdx + 2] = padRgba[2];
        out[dstIdx + 3] = padRgba[3];
      }
    }
  }

  return out;
}

/**
 * Compare two PNG buffers using pixelmatch.
 * If image dimensions differ, both images are padded onto a shared canvas with
 * contrasting out-of-bounds sentinels so size regressions always register as diffs.
 */
export function comparePngBuffers(
  baselineBuffer: Buffer,
  currentBuffer: Buffer,
  pixelThreshold = 0.1,
): VisualDiffResult {
  const imgA = PNG.sync.read(baselineBuffer);
  const imgB = PNG.sync.read(currentBuffer);

  const width = Math.max(imgA.width, imgB.width);
  const height = Math.max(imgA.height, imgB.height);
  const dimensionsChanged = imgA.width !== imgB.width || imgA.height !== imgB.height;

  const dataA = padPngToCanvas(imgA, width, height, [255, 0, 255, 255]);
  const dataB = padPngToCanvas(imgB, width, height, [0, 255, 255, 255]);

  const diffPng = new PNG({ width, height });
  const diffPixels = pixelmatch(dataA, dataB, diffPng.data, width, height, {
    threshold: pixelThreshold,
    includeAA: false,
  });

  const totalPixels = Math.max(1, width * height);
  const diffRatio = diffPixels / totalPixels;
  const diffPngBuffer = PNG.sync.write(diffPng);

  return {
    diffRatio,
    diffPixels,
    totalPixels,
    width,
    height,
    dimensionsChanged,
    diffPngBuffer,
  };
}

/**
 * DET-03: Capture baseline several times on the --good commit and compute the natural
 * rendering noise floor. Effective threshold = max(userThreshold, noiseFloor * safetyFactor).
 */
export function computeNoiseFloor(
  baselineCaptures: Buffer[],
  userThreshold: number,
  safetyFactor = 3.0,
): NoiseFloorResult {
  const pairwiseRatios: number[] = [];

  for (let i = 1; i < baselineCaptures.length; i += 1) {
    const prev = baselineCaptures[i - 1]!;
    const curr = baselineCaptures[i]!;
    const diff = comparePngBuffers(prev, curr);
    pairwiseRatios.push(diff.diffRatio);
  }

  const noiseFloor = pairwiseRatios.length > 0 ? Math.max(...pairwiseRatios) : 0;
  const effectiveThreshold = Math.max(userThreshold, noiseFloor * safetyFactor);

  return {
    noiseFloor,
    effectiveThreshold,
    pairwiseRatios,
  };
}
