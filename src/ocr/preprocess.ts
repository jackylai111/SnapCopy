import type { OcrBBox } from '../shared/types';

export interface DetPreprocessResult {
  tensorData: Float32Array;
  tensorW: number;
  tensorH: number;
  scaleX: number;
  scaleY: number;
}

export interface RecPreprocessResult {
  tensorData: Float32Array;
  tensorW: number;
  tensorH: number;
  isVertical: boolean;
}

export interface StripTile {
  y0: number;
  y1: number;
}

export interface RecTaskInput {
  y0Offset: number;
  box: OcrBBox;
}

export interface RecBatchItem {
  origIdx: number;
  y0Offset: number;
  box: OcrBBox;
  isVertical: boolean;
  tensorW: number;
}

export interface RecBatch {
  tensorData: Float32Array;
  batchSize: number;
  tensorH: number;
  tensorW: number;
  items: RecBatchItem[];
}

export interface RecBatchOptions {
  maxBatchSize?: number;
  maxWidthRatio?: number;
  targetHeight?: number;
  maxRecWidth?: number;
  quantizeWidth?: boolean;
}

const DET_MEAN_B = 0.406;
const DET_MEAN_G = 0.456;
const DET_MEAN_R = 0.485;
const DET_STD_B = 0.225;
const DET_STD_G = 0.224;
const DET_STD_R = 0.229;

export const DEFAULT_MAX_REC_WIDTH = 1280;
export const WEBGPU_REC_WIDTH_BUCKETS = [192, 320, 480, 640, 960, 1280] as const;

/**
 * Uses 640px detection cap for compact/medium region snips (fast ~44ms multithreaded)
 * and keeps 960px for dense/wide/full-page captures so small text stays crisp.
 */
export function chooseDetMaxSide(width: number, height: number): number {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  if (Math.max(safeW, safeH) <= 900 || safeW * safeH <= 650_000) {
    return 640;
  }
  return 960;
}

export function snapToWidthBucket(width: number, maxWidth = DEFAULT_MAX_REC_WIDTH): number {
  const safeMax = Math.max(48, Math.round(maxWidth));
  const target = Math.max(48, Math.ceil(width));
  for (const bucket of WEBGPU_REC_WIDTH_BUCKETS) {
    if (bucket > safeMax) break;
    if (target <= bucket) return bucket;
  }
  return safeMax;
}

export function computeDetDimensions(
  width: number,
  height: number,
  maxSide = 960,
): { tensorW: number; tensorH: number; scaleX: number; scaleY: number } {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const longest = Math.max(safeW, safeH);
  let ratio = 1;
  if (longest > maxSide) {
    ratio = maxSide / longest;
  } else if (longest < 480) {
    // Gently upscale compact region/element crops so small 10–12px fonts detect cleanly
    ratio = Math.min(1.8, Math.min(maxSide, 576) / longest);
  }

  const tensorW = Math.max(32, Math.round((safeW * ratio) / 32) * 32);
  const tensorH = Math.max(32, Math.round((safeH * ratio) / 32) * 32);

  return {
    tensorW,
    tensorH,
    scaleX: tensorW / safeW,
    scaleY: tensorH / safeH,
  };
}

/**
 * Resizes RGBA pixels to multiples of 32 and converts to BGR CHW tensor with ImageNet normalization.
 */
export function preprocessDetFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxSide = 960,
): DetPreprocessResult {
  const { tensorW, tensorH, scaleX, scaleY } = computeDetDimensions(width, height, maxSide);
  const planeSize = tensorW * tensorH;
  const plane2Offset = 2 * planeSize;
  const tensorData = new Float32Array(3 * planeSize);
  const invBStd = 1 / (255 * DET_STD_B);
  const invGStd = 1 / (255 * DET_STD_G);
  const invRStd = 1 / (255 * DET_STD_R);
  const bBias = DET_MEAN_B / DET_STD_B;
  const gBias = DET_MEAN_G / DET_STD_G;
  const rBias = DET_MEAN_R / DET_STD_R;
  const maxSrcX = width - 1;
  const maxSrcY = height - 1;

  for (let ty = 0; ty < tensorH; ty++) {
    const sy = ((ty + 0.5) / tensorH) * height - 0.5;
    const y0 = sy <= 0 ? 0 : sy >= maxSrcY ? maxSrcY : Math.floor(sy);
    const y1 = y0 < maxSrcY ? y0 + 1 : y0;
    const dy = sy <= 0 || sy >= maxSrcY ? 0 : sy - y0;
    const oneMinusDy = 1 - dy;
    const row0 = y0 * width;
    const row1 = y1 * width;
    const outRow = ty * tensorW;

    for (let tx = 0; tx < tensorW; tx++) {
      const sx = ((tx + 0.5) / tensorW) * width - 0.5;
      const x0 = sx <= 0 ? 0 : sx >= maxSrcX ? maxSrcX : Math.floor(sx);
      const x1 = x0 < maxSrcX ? x0 + 1 : x0;
      const dx = sx <= 0 || sx >= maxSrcX ? 0 : sx - x0;
      const oneMinusDx = 1 - dx;

      const w00 = oneMinusDx * oneMinusDy;
      const w10 = dx * oneMinusDy;
      const w01 = oneMinusDx * dy;
      const w11 = dx * dy;

      const i00 = (row0 + x0) * 4;
      const i10 = (row0 + x1) * 4;
      const i01 = (row1 + x0) * 4;
      const i11 = (row1 + x1) * 4;

      const r = rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11;
      const g = rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11;
      const b = rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11;

      const outIdx = outRow + tx;
      tensorData[outIdx] = b * invBStd - bBias;
      tensorData[planeSize + outIdx] = g * invGStd - gBias;
      tensorData[plane2Offset + outIdx] = r * invRStd - rBias;
    }
  }

  return { tensorData, tensorW, tensorH, scaleX, scaleY };
}

/**
 * Crops a bounding box from RGBA pixels, rotates tall vertical CJK boxes 90 deg CCW,
 * resizes to height 48, and converts to BGR CHW tensor normalized to [-1, 1].
 */
export function cropAndPreprocessRec(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  bbox: OcrBBox,
  targetHeight = 48,
  maxRecWidth = DEFAULT_MAX_REC_WIDTH,
): RecPreprocessResult {
  const x0 = Math.max(0, Math.min(imgW - 1, Math.floor(bbox.x0)));
  const y0 = Math.max(0, Math.min(imgH - 1, Math.floor(bbox.y0)));
  const x1 = Math.max(x0 + 1, Math.min(imgW, Math.ceil(bbox.x1)));
  const y1 = Math.max(y0 + 1, Math.min(imgH, Math.ceil(bbox.y1)));

  const boxW = x1 - x0;
  const boxH = y1 - y0;
  const isVertical = boxH > boxW * 1.5;

  const effectiveW = isVertical ? boxH : boxW;
  const effectiveH = isVertical ? boxW : boxH;
  const tensorW = Math.max(48, Math.min(maxRecWidth, Math.round((effectiveW / effectiveH) * targetHeight)));
  const planeSize = tensorW * targetHeight;
  const plane2Offset = 2 * planeSize;
  const tensorData = new Float32Array(3 * planeSize);
  const maxSrcX = imgW - 1;
  const maxSrcY = imgH - 1;
  const inv1275 = 1 / 127.5;

  for (let ty = 0; ty < targetHeight; ty++) {
    const u = (ty + 0.5) / targetHeight;
    const outRow = ty * tensorW;

    for (let tx = 0; tx < tensorW; tx++) {
      const v = (tx + 0.5) / tensorW;
      const sx = isVertical ? x0 + (1 - u) * boxW - 0.5 : x0 + v * boxW - 0.5;
      const sy = isVertical ? y0 + v * boxH - 0.5 : y0 + u * boxH - 0.5;

      const px0 = sx <= 0 ? 0 : sx >= maxSrcX ? maxSrcX : Math.floor(sx);
      const py0 = sy <= 0 ? 0 : sy >= maxSrcY ? maxSrcY : Math.floor(sy);
      const px1 = px0 < maxSrcX ? px0 + 1 : px0;
      const py1 = py0 < maxSrcY ? py0 + 1 : py0;
      const dx = sx <= 0 || sx >= maxSrcX ? 0 : sx - px0;
      const dy = sy <= 0 || sy >= maxSrcY ? 0 : sy - py0;
      const oneMinusDx = 1 - dx;
      const oneMinusDy = 1 - dy;

      const w00 = oneMinusDx * oneMinusDy;
      const w10 = dx * oneMinusDy;
      const w01 = oneMinusDx * dy;
      const w11 = dx * dy;

      const i00 = (py0 * imgW + px0) * 4;
      const i10 = (py0 * imgW + px1) * 4;
      const i01 = (py1 * imgW + px0) * 4;
      const i11 = (py1 * imgW + px1) * 4;

      const r = rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11;
      const g = rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11;
      const b = rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11;

      const outIdx = outRow + tx;
      tensorData[outIdx] = b * inv1275 - 1.0;
      tensorData[planeSize + outIdx] = g * inv1275 - 1.0;
      tensorData[plane2Offset + outIdx] = r * inv1275 - 1.0;
    }
  }

  return { tensorData, tensorW, tensorH: targetHeight, isVertical };
}

/**
 * Preprocesses recognition crops, sorts by width, and packs width-similar crops
 * into zero-padded `[N, 3, H, maxW]` batches for fast batched WASM inference.
 */
export function buildRecBatches(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  tasks: readonly RecTaskInput[],
  opts: RecBatchOptions = {},
): RecBatch[] {
  const maxBatchSize = Math.max(1, opts.maxBatchSize ?? 4);
  const maxWidthRatio = Math.max(1, opts.maxWidthRatio ?? 1.6);
  const targetHeight = opts.targetHeight ?? 48;
  const maxRecWidth = opts.maxRecWidth ?? DEFAULT_MAX_REC_WIDTH;
  const quantizeWidth = Boolean(opts.quantizeWidth);

  if (tasks.length === 0) return [];

  interface PreparedCrop {
    item: RecBatchItem;
    tensorData: Float32Array;
  }

  const crops: PreparedCrop[] = tasks.map((task, origIdx) => {
    const prep = cropAndPreprocessRec(rgba, imgW, imgH, task.box, targetHeight, maxRecWidth);
    return {
      item: {
        origIdx,
        y0Offset: task.y0Offset,
        box: task.box,
        isVertical: prep.isVertical,
        tensorW: prep.tensorW,
      },
      tensorData: prep.tensorData,
    };
  });

  crops.sort((a, b) => a.item.tensorW - b.item.tensorW);

  const batches: RecBatch[] = [];
  let group: PreparedCrop[] = [];
  let minW = 0;

  const flushGroup = () => {
    if (group.length === 0) return;
    const batchSize = group.length;
    const rawMaxW = group[group.length - 1].item.tensorW;
    const targetW = quantizeWidth ? snapToWidthBucket(rawMaxW, maxRecWidth) : rawMaxW;

    if (batchSize === 1 && group[0].item.tensorW === targetW) {
      batches.push({
        tensorData: group[0].tensorData,
        batchSize: 1,
        tensorH: targetHeight,
        tensorW: targetW,
        items: [group[0].item],
      });
    } else {
      const batchPlane = targetHeight * targetW;
      const tensorData = new Float32Array(batchSize * 3 * batchPlane);

      for (let n = 0; n < batchSize; n++) {
        const crop = group[n];
        const srcW = crop.item.tensorW;
        const srcPlane = targetHeight * srcW;

        for (let c = 0; c < 3; c++) {
          const srcBase = c * srcPlane;
          const dstBase = (n * 3 + c) * batchPlane;
          if (srcW === targetW) {
            tensorData.set(crop.tensorData.subarray(srcBase, srcBase + srcPlane), dstBase);
          } else {
            for (let ty = 0; ty < targetHeight; ty++) {
              const sStart = srcBase + ty * srcW;
              tensorData.set(
                crop.tensorData.subarray(sStart, sStart + srcW),
                dstBase + ty * targetW,
              );
            }
          }
        }
      }

      batches.push({
        tensorData,
        batchSize,
        tensorH: targetHeight,
        tensorW: targetW,
        items: group.map((g) => g.item),
      });
    }

    group = [];
    minW = 0;
  };

  for (const crop of crops) {
    const bucketChanged =
      quantizeWidth &&
      group.length > 0 &&
      snapToWidthBucket(crop.item.tensorW, maxRecWidth) !==
        snapToWidthBucket(group[0].item.tensorW, maxRecWidth);
    if (
      group.length > 0 &&
      (group.length >= maxBatchSize ||
        bucketChanged ||
        (!quantizeWidth && crop.item.tensorW > minW * maxWidthRatio))
    ) {
      flushGroup();
    }
    if (group.length === 0) {
      minW = crop.item.tensorW;
    }
    group.push(crop);
  }
  flushGroup();

  return batches;
}

/**
 * Splits tall screenshots into overlapping vertical strips so DBNet resolution stays sharp.
 */
export function computeStripTiles(
  imgHeight: number,
  tileHeight = 1600,
  overlap = 80,
): StripTile[] {
  const safeHeight = Math.max(1, Math.round(imgHeight));
  if (safeHeight <= tileHeight) {
    return [{ y0: 0, y1: safeHeight }];
  }

  const step = Math.max(1, tileHeight - overlap);
  const tiles: StripTile[] = [];
  let y0 = 0;

  while (y0 < safeHeight) {
    const y1 = Math.min(safeHeight, y0 + tileHeight);
    tiles.push({ y0, y1 });
    if (y1 >= safeHeight) break;
    y0 += step;
  }

  return tiles;
}

/**
 * Reorders vertical strip tiles so tiles intersecting the visible viewport run first
 * (closest to viewport center first), followed by remaining tiles top-to-bottom.
 */
export function orderStripTilesByPriority(
  tiles: readonly StripTile[],
  priorityYRange?: { y0: number; y1: number },
): StripTile[] {
  if (!priorityYRange || tiles.length <= 1) {
    return [...tiles];
  }

  const p0 = Math.min(priorityYRange.y0, priorityYRange.y1);
  const p1 = Math.max(priorityYRange.y0, priorityYRange.y1);
  const center = (p0 + p1) * 0.5;

  const prioritized: StripTile[] = [];
  const deferred: StripTile[] = [];

  for (const tile of tiles) {
    if (tile.y1 >= p0 && tile.y0 <= p1) {
      prioritized.push(tile);
    } else {
      deferred.push(tile);
    }
  }

  prioritized.sort((a, b) => {
    const da = Math.abs((a.y0 + a.y1) * 0.5 - center);
    const db = Math.abs((b.y0 + b.y1) * 0.5 - center);
    return da - db || a.y0 - b.y0;
  });
  deferred.sort((a, b) => a.y0 - b.y0);

  return [...prioritized, ...deferred];
}
