import type { OcrBBox, OcrLine } from '../shared/types';

export interface DbDecodeOptions {
  thresh?: number;
  boxThresh?: number;
  unclipRatio?: number;
  minSize?: number;
}

export interface HighlightRect {
  x: number;
  y: number;
  width: number;
  height: number;
  rx: number;
  isDarkBg: boolean;
}

export interface OcrBlock {
  bbox: OcrBBox;
  lines: OcrLine[];
}

export interface JoinOcrOptions {
  mergeLines?: boolean;
}

const RTL_CHAR_REGEX = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const CJK_CHAR_REGEX = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/;
const CJK_PUNCT_REGEX = /[\u3000-\u303F\uFF00-\uFFEF]/;
const LIST_ITEM_START_REGEX =
  /^(?:[-•●▪▫◦‣⁃*+]\s+|\(?\d{1,3}[.)]\s+|[(\[]?[a-zA-Z]\)\s+|[一二三四五六七八九十]+[、.．]\s*)/;

export function isRtlText(text: string): boolean {
  return RTL_CHAR_REGEX.test(text);
}

export function isCjkChar(ch: string): boolean {
  return CJK_CHAR_REGEX.test(ch);
}

function isCjkOrPunctChar(ch: string): boolean {
  return CJK_CHAR_REGEX.test(ch) || CJK_PUNCT_REGEX.test(ch);
}

function isListItemStart(text: string): boolean {
  return LIST_ITEM_START_REGEX.test(text.trim());
}

function mergeAdjacentRowText(prevText: string, currText: string): string {
  const prev = prevText.trimEnd();
  const curr = currText.trimStart();
  if (!prev) return curr;
  if (!curr) return prev;

  // De-hyphenate wrapped English/Latin words (e.g. "complica-" + "tion" -> "complication")
  if (/[A-Za-z]-$/.test(prev) && !/--$/.test(prev) && !/\s-$/.test(prev) && /^[a-z]/.test(curr)) {
    return prev.slice(0, -1) + curr;
  }

  const lastChar = prev[prev.length - 1];
  const firstChar = curr[0];
  if (isCjkOrPunctChar(lastChar) && isCjkOrPunctChar(firstChar)) {
    return prev + curr;
  }

  return `${prev} ${curr}`;
}

function medianPositive(values: readonly number[], fallback: number): number {
  const positive = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (positive.length === 0) return fallback;
  const mid = Math.floor(positive.length / 2);
  if (positive.length % 2 === 1) return positive[mid];
  return (positive[mid - 1] + positive[mid]) * 0.5;
}

/**
 * Decodes DBNet probability map via connected-component labeling, score filtering,
 * and unclip expansion into reading-order bounding boxes.
 */
export function decodeDbNetBoxes(
  probMap: Float32Array,
  mapW: number,
  mapH: number,
  scaleX: number,
  scaleY: number,
  origW: number,
  origH: number,
  opts: DbDecodeOptions = {},
): OcrBBox[] {
  const thresh = opts.thresh ?? 0.3;
  const boxThresh = opts.boxThresh ?? 0.5;
  const unclipRatio = opts.unclipRatio ?? 1.6;
  const minSize = opts.minSize ?? 3;

  const total = mapW * mapH;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const boxes: OcrBBox[] = [];

  for (let startIdx = 0; startIdx < total; startIdx++) {
    if (visited[startIdx] || probMap[startIdx] <= thresh) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = startIdx;
    visited[startIdx] = 1;

    let minX = mapW;
    let minY = mapH;
    let maxX = 0;
    let maxY = 0;
    let count = 0;
    let probSum = 0;

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % mapW;
      const y = (idx - x) / mapW;

      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      count += 1;
      probSum += probMap[idx];

      if (x > 0) {
        const left = idx - 1;
        if (!visited[left] && probMap[left] > thresh) {
          visited[left] = 1;
          queue[tail++] = left;
        }
      }
      if (x + 1 < mapW) {
        const right = idx + 1;
        if (!visited[right] && probMap[right] > thresh) {
          visited[right] = 1;
          queue[tail++] = right;
        }
      }
      if (y > 0) {
        const up = idx - mapW;
        if (!visited[up] && probMap[up] > thresh) {
          visited[up] = 1;
          queue[tail++] = up;
        }
      }
      if (y + 1 < mapH) {
        const down = idx + mapW;
        if (!visited[down] && probMap[down] > thresh) {
          visited[down] = 1;
          queue[tail++] = down;
        }
      }
    }

    const boxW = maxX - minX + 1;
    const boxH = maxY - minY + 1;
    if (count < 4 || boxW < minSize || boxH < minSize) continue;
    if (probSum / count < boxThresh) continue;

    const area = boxW * boxH;
    const perimeter = 2 * (boxW + boxH);
    const expand = perimeter > 0 ? (area * unclipRatio) / perimeter : 0;

    const x0 = Math.max(0, Math.floor((minX - expand) / scaleX));
    const y0 = Math.max(0, Math.floor((minY - expand) / scaleY));
    const x1 = Math.min(origW, Math.ceil((maxX + 1 + expand) / scaleX));
    const y1 = Math.min(origH, Math.ceil((maxY + 1 + expand) / scaleY));

    if (x1 - x0 >= 4 && y1 - y0 >= 4) {
      boxes.push({ x0, y0, x1, y1 });
    }
  }

  return sortBoxesReadingOrder(boxes);
}

export function sortBoxesReadingOrder(boxes: OcrBBox[]): OcrBBox[] {
  const sorted = [...boxes].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  for (let i = 0; i < sorted.length - 1; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i];
      const b = sorted[j];
      const aH = a.y1 - a.y0;
      const bH = b.y1 - b.y0;
      const sameRow = Math.abs(a.y0 - b.y0) <= Math.min(aH, bH) * 0.5;
      if (sameRow && b.x0 < a.x0) {
        sorted[i] = b;
        sorted[j] = a;
      }
    }
  }
  return sorted;
}

/**
 * Decodes CTC recognition output tensor `[seqLen, numClasses]` (at optional offset)
 * using a single argmax pass and skipping softmax on blank/repeated timesteps.
 */
export function ctcGreedyDecode(
  logits: Float32Array,
  seqLen: number,
  numClasses: number,
  dict: readonly string[],
  offset = 0,
): { text: string; confidence: number } {
  const chars: string[] = [];
  let prevIdx = -1;
  let probSum = 0;
  let probCount = 0;

  for (let t = 0; t < seqLen; t++) {
    const base = offset + t * numClasses;
    let bestIdx = 0;
    let bestVal = logits[base];

    for (let c = 1; c < numClasses; c++) {
      const val = logits[base + c];
      if (val > bestVal) {
        bestVal = val;
        bestIdx = c;
      }
    }

    if (bestIdx === 0 || bestIdx === prevIdx) {
      prevIdx = bestIdx;
      continue;
    }

    let emitted = false;
    if (bestIdx - 1 < dict.length) {
      chars.push(dict[bestIdx - 1]);
      emitted = true;
    } else if (numClasses > dict.length + 1 && bestIdx === numClasses - 1) {
      chars.push(' ');
      emitted = true;
    }

    if (emitted) {
      let prob = bestVal;
      if (bestVal < 0 || bestVal > 1) {
        let expSum = 0;
        for (let c = 0; c < numClasses; c++) {
          expSum += Math.exp(logits[base + c] - bestVal);
        }
        prob = expSum > 0 ? 1 / expSum : 0;
      }
      probSum += prob;
      probCount += 1;
    }

    prevIdx = bestIdx;
  }

  return {
    text: chars.join('').trim(),
    confidence: probCount > 0 ? probSum / probCount : 0,
  };
}

function computeIou(a: OcrBBox, b: OcrBBox): number {
  const ix0 = Math.max(a.x0, b.x0);
  const iy0 = Math.max(a.y0, b.y0);
  const ix1 = Math.min(a.x1, b.x1);
  const iy1 = Math.min(a.y1, b.y1);
  const iw = Math.max(0, ix1 - ix0);
  const ih = Math.max(0, iy1 - iy0);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = (a.x1 - a.x0) * (a.y1 - a.y0);
  const areaB = (b.x1 - b.x0) * (b.y1 - b.y0);
  return inter / (areaA + areaB - inter);
}

/**
 * Deduplicates OCR lines across overlapping vertical tiles, keeping higher-confidence hits.
 */
export function dedupeOverlappingLines(
  lines: OcrLine[],
  iouThreshold = 0.5,
): OcrLine[] {
  const kept: OcrLine[] = [];
  for (const candidate of lines) {
    let duplicateIdx = -1;
    for (let i = 0; i < kept.length; i++) {
      if (computeIou(kept[i].bbox, candidate.bbox) >= iouThreshold) {
        duplicateIdx = i;
        break;
      }
    }
    if (duplicateIdx === -1) {
      kept.push(candidate);
    } else if (candidate.confidence > kept[duplicateIdx].confidence) {
      kept[duplicateIdx] = candidate;
    }
  }
  return kept;
}

function sampleLuminanceAt(rgba: Uint8ClampedArray, imgW: number, x: number, y: number): number {
  const idx = (y * imgW + x) * 4;
  return 0.2126 * rgba[idx] + 0.7152 * rgba[idx + 1] + 0.0722 * rgba[idx + 2];
}

/**
 * Samples the outer 2px perimeter ring of a cutout rect to estimate background
 * luminance (`0..255`) without being skewed by the text foreground itself.
 */
export function computeRegionLuminance(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  rect: { x: number; y: number; width: number; height: number },
): number {
  if (imgW <= 0 || imgH <= 0 || rgba.length < imgW * imgH * 4) return 255;

  const x0 = Math.max(0, Math.min(imgW - 1, Math.floor(rect.x)));
  const y0 = Math.max(0, Math.min(imgH - 1, Math.floor(rect.y)));
  const x1 = Math.max(x0, Math.min(imgW - 1, Math.ceil(rect.x + rect.width) - 1));
  const y1 = Math.max(y0, Math.min(imgH - 1, Math.ceil(rect.y + rect.height) - 1));

  const stepX = Math.max(1, Math.floor((x1 - x0) / 16));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 8));

  let sum = 0;
  let count = 0;

  const topRows = y1 > y0 ? [y0, Math.min(y1, y0 + 1)] : [y0];
  const botRows = y1 - y0 >= 2 ? [y1, Math.max(y0, y1 - 1)] : [];

  for (const ry of [...topRows, ...botRows]) {
    for (let x = x0; x <= x1; x += stepX) {
      sum += sampleLuminanceAt(rgba, imgW, x, ry);
      count += 1;
    }
  }

  for (let y = y0 + 1; y < y1; y += stepY) {
    sum += sampleLuminanceAt(rgba, imgW, x0, y);
    count += 1;
    if (x1 > x0) {
      sum += sampleLuminanceAt(rgba, imgW, x1, y);
      count += 1;
    }
  }

  return count > 0 ? sum / count : 255;
}

/**
 * Estimates whether the screenshot overall is dark-themed via an 8x8 grid sample.
 */
export function computeImageIsDark(rgba: Uint8ClampedArray, imgW: number, imgH: number): boolean {
  if (imgW <= 0 || imgH <= 0 || rgba.length < imgW * imgH * 4) return false;

  let sum = 0;
  let count = 0;
  for (let gy = 0; gy < 8; gy++) {
    const y = Math.min(imgH - 1, Math.floor(((gy + 0.5) / 8) * imgH));
    for (let gx = 0; gx < 8; gx++) {
      const x = Math.min(imgW - 1, Math.floor(((gx + 0.5) / 8) * imgW));
      sum += sampleLuminanceAt(rgba, imgW, x, y);
      count += 1;
    }
  }

  return count > 0 ? sum / count < 115 : false;
}

/**
 * Computes padded rounded cutout rectangles for the spotlight highlight mask,
 * bridging small vertical gaps between adjacent lines in the same paragraph/table cell.
 */
export function computeHighlightCutouts(
  lines: readonly OcrLine[],
  imgW: number,
  imgH: number,
  rgba?: Uint8ClampedArray,
): HighlightRect[] {
  if (imgW <= 0 || imgH <= 0 || lines.length === 0) return [];

  interface MutableRect {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    h: number;
    rx: number;
  }

  const rects: MutableRect[] = lines.map((line) => {
    const h = Math.max(1, line.bbox.y1 - line.bbox.y0);
    const padX = Math.max(3, Math.min(7, h * 0.14));
    const padY = Math.max(1.5, Math.min(3.5, h * 0.08));
    const rx = Math.max(4, Math.min(9, h * 0.22));

    return {
      x0: Math.max(0, line.bbox.x0 - padX),
      y0: Math.max(0, line.bbox.y0 - padY),
      x1: Math.min(imgW, line.bbox.x1 + padX),
      y1: Math.min(imgH, line.bbox.y1 + padY),
      h,
      rx,
    };
  });

  rects.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);

  for (let i = 0; i < rects.length - 1; i++) {
    const a = rects[i];
    for (let j = i + 1; j < rects.length; j++) {
      const b = rects[j];
      const maxBridgeGap = Math.min(a.h, b.h) * 0.38;
      const gap = b.y0 - a.y1;
      if (gap > maxBridgeGap) {
        if (b.y0 - a.y1 > Math.max(a.h, b.h) * 1.5) break;
        continue;
      }
      if (gap > 0) {
        const horizOverlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
        const minW = Math.min(a.x1 - a.x0, b.x1 - b.x0);
        if (horizOverlap > 0 && horizOverlap >= minW * 0.35) {
          const bridge = gap * 0.5 + 0.5;
          a.y1 = Math.min(imgH, a.y1 + bridge);
          b.y0 = Math.max(0, b.y0 - bridge);
        }
      }
    }
  }

  return rects
    .filter((r) => r.x1 > r.x0 && r.y1 > r.y0)
    .map((r) => {
      const box = {
        x: Number(r.x0.toFixed(2)),
        y: Number(r.y0.toFixed(2)),
        width: Number((r.x1 - r.x0).toFixed(2)),
        height: Number((r.y1 - r.y0).toFixed(2)),
        rx: Number(r.rx.toFixed(2)),
      };
      return {
        ...box,
        isDarkBg: rgba ? computeRegionLuminance(rgba, imgW, imgH, box) < 120 : false,
      };
    });
}

export function sortLinesReadingOrder(lines: readonly OcrLine[]): OcrLine[] {
  const sorted = [...lines].sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  for (let i = 0; i < sorted.length - 1; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i];
      const b = sorted[j];
      const aH = a.bbox.y1 - a.bbox.y0;
      const bH = b.bbox.y1 - b.bbox.y0;
      const sameRow = Math.abs(a.bbox.y0 - b.bbox.y0) <= Math.min(aH, bH) * 0.5;
      if (sameRow && b.bbox.x0 < a.bbox.x0) {
        sorted[i] = b;
        sorted[j] = a;
      }
    }
  }
  return sorted;
}

function medianLineHeight(lines: readonly OcrLine[]): number {
  const heights = lines
    .map((l) => Math.max(1, l.bbox.y1 - l.bbox.y0))
    .sort((a, b) => a - b);
  const mid = Math.floor(heights.length / 2);
  if (heights.length % 2 === 1) return heights[mid];
  return (heights[mid - 1] + heights[mid]) * 0.5;
}

function computeBlockBBox(lines: readonly OcrLine[]): OcrBBox {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const line of lines) {
    if (line.bbox.x0 < x0) x0 = line.bbox.x0;
    if (line.bbox.y0 < y0) y0 = line.bbox.y0;
    if (line.bbox.x1 > x1) x1 = line.bbox.x1;
    if (line.bbox.y1 > y1) y1 = line.bbox.y1;
  }
  return { x0, y0, x1, y1 };
}

function computeYOverlap(a: readonly OcrLine[], b: readonly OcrLine[]): number {
  const aB = computeBlockBBox(a);
  const bB = computeBlockBBox(b);
  return Math.max(0, Math.min(aB.y1, bB.y1) - Math.max(aB.y0, bB.y0));
}

function findBestXCut(items: readonly OcrLine[], medH: number): [OcrLine[], OcrLine[]] | null {
  if (items.length < 2) return null;
  const byX = [...items].sort((a, b) => a.bbox.x0 - b.bbox.x0 || a.bbox.y0 - b.bbox.y0);
  const wideGapThresh = Math.max(medH * 2.2, 32);
  const colGapThresh = Math.max(medH * 0.9, 14);

  let maxX1 = byX[0].bbox.x1;
  let bestGap = 0;
  let bestSplit = -1;

  for (let i = 1; i < byX.length; i++) {
    const gap = byX[i].bbox.x0 - maxX1;
    if (gap > 0) {
      let valid = gap >= wideGapThresh;
      if (!valid && gap >= colGapThresh) {
        const left = byX.slice(0, i);
        const right = byX.slice(i);
        if (left.length >= 2 && right.length >= 2 && computeYOverlap(left, right) > medH * 0.5) {
          valid = true;
        }
      }
      if (valid && gap > bestGap) {
        bestGap = gap;
        bestSplit = i;
      }
    }
    if (byX[i].bbox.x1 > maxX1) {
      maxX1 = byX[i].bbox.x1;
    }
  }

  if (bestSplit === -1) return null;
  return [byX.slice(0, bestSplit), byX.slice(bestSplit)];
}

function findBestYCut(items: readonly OcrLine[], medH: number): [OcrLine[], OcrLine[]] | null {
  if (items.length < 2) return null;
  const byY = [...items].sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  const yGapThresh = Math.max(medH * 1.15, 16);

  let maxY1 = byY[0].bbox.y1;
  let bestGap = 0;
  let bestSplit = -1;

  for (let i = 1; i < byY.length; i++) {
    const gap = byY[i].bbox.y0 - maxY1;
    if (gap >= yGapThresh && gap > bestGap) {
      bestGap = gap;
      bestSplit = i;
    }
    if (byY[i].bbox.y1 > maxY1) {
      maxY1 = byY[i].bbox.y1;
    }
  }

  if (bestSplit === -1) return null;
  return [byY.slice(0, bestSplit), byY.slice(bestSplit)];
}

function createUnionFind(size: number) {
  const parent = new Int32Array(size);
  for (let i = 0; i < size; i++) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let cur = x;
    while (parent[cur] !== r) {
      const next = parent[cur];
      parent[cur] = r;
      cur = next;
    }
    return r;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  return { find, union };
}

function orderBlocksByColumnTracks(blocks: readonly OcrBlock[]): OcrBlock[] {
  if (blocks.length <= 1) return [...blocks];

  const { find, union } = createUnionFind(blocks.length);

  for (let i = 0; i < blocks.length - 1; i++) {
    const a = blocks[i].bbox;
    const wA = Math.max(1, a.x1 - a.x0);
    for (let j = i + 1; j < blocks.length; j++) {
      const b = blocks[j].bbox;
      const wB = Math.max(1, b.x1 - b.x0);
      const hOverlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const yOverlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      const dy = Math.max(0, -yOverlap);

      const comparableWidth =
        hOverlap >= Math.min(wA, wB) * 0.5 && Math.max(wA, wB) <= Math.min(wA, wB) * 2.5;
      const sharedLeftMargin =
        yOverlap <= 0 && dy <= 60 && hOverlap > 0 && Math.abs(a.x0 - b.x0) <= 24;

      if (comparableWidth || sharedLeftMargin) {
        union(i, j);
      }
    }
  }

  const trackMap = new Map<number, OcrBlock[]>();
  for (let i = 0; i < blocks.length; i++) {
    const root = find(i);
    let list = trackMap.get(root);
    if (!list) {
      list = [];
      trackMap.set(root, list);
    }
    list.push(blocks[i]);
  }

  const tracks = [...trackMap.values()].map((items) => {
    items.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
    const bbox = items.reduce<OcrBBox>(
      (acc, blk) => ({
        x0: Math.min(acc.x0, blk.bbox.x0),
        y0: Math.min(acc.y0, blk.bbox.y0),
        x1: Math.max(acc.x1, blk.bbox.x1),
        y1: Math.max(acc.y1, blk.bbox.y1),
      }),
      { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity },
    );
    const lineCount = items.reduce((sum, blk) => sum + blk.lines.length, 0);
    return { items, bbox, lineCount };
  });

  const multiLineTracks = tracks.filter((t) => t.lineCount >= 2);
  let bodyStartY = Infinity;
  if (multiLineTracks.length > 0) {
    for (const t of multiLineTracks) {
      if (t.bbox.y0 < bodyStartY) bodyStartY = t.bbox.y0;
    }
  }

  const headerTracks = tracks.filter((t) => Number.isFinite(bodyStartY) && t.bbox.y1 <= bodyStartY);
  const bodyTracks = tracks.filter((t) => !(Number.isFinite(bodyStartY) && t.bbox.y1 <= bodyStartY));

  headerTracks.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  bodyTracks.sort((a, b) => a.bbox.x0 - b.bbox.x0 || a.bbox.y0 - b.bbox.y0);

  return [...headerTracks, ...bodyTracks].flatMap((t) => t.items);
}

function clusterConnectedBlocks(lines: readonly OcrLine[], medH: number): OcrBlock[] {
  const { find, union } = createUnionFind(lines.length);
  const sameRowDxThresh = Math.max(medH * 1.4, 22);
  const sameColDyThresh = Math.max(medH * 0.65, 11);

  for (let i = 0; i < lines.length - 1; i++) {
    const a = lines[i].bbox;
    const wA = Math.max(1, a.x1 - a.x0);
    const hA = Math.max(1, a.y1 - a.y0);
    for (let j = i + 1; j < lines.length; j++) {
      const b = lines[j].bbox;
      const wB = Math.max(1, b.x1 - b.x0);
      const hB = Math.max(1, b.y1 - b.y0);

      const yOverlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      const horizOverlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const dx = Math.max(0, -horizOverlap);
      const dy = Math.max(0, -yOverlap);

      if (yOverlap > Math.min(hA, hB) * 0.4) {
        if (dx <= sameRowDxThresh) {
          union(i, j);
        }
      } else if (
        dy <= sameColDyThresh &&
        (horizOverlap >= Math.min(wA, wB) * 0.35 ||
          (horizOverlap > 0 && Math.abs(a.x0 - b.x0) <= medH * 1.2))
      ) {
        union(i, j);
      }
    }
  }

  const compMap = new Map<number, OcrLine[]>();
  for (let i = 0; i < lines.length; i++) {
    const root = find(i);
    let list = compMap.get(root);
    if (!list) {
      list = [];
      compMap.set(root, list);
    }
    list.push(lines[i]);
  }

  const blocks: OcrBlock[] = [...compMap.values()].map((compLines) => {
    const ordered = sortLinesReadingOrder(compLines);
    return {
      bbox: computeBlockBBox(ordered),
      lines: ordered,
    };
  });

  if (blocks.length <= 1) return blocks;
  return orderBlocksByColumnTracks(blocks);
}

/**
 * Recursively partitions OCR lines into spatial column/paragraph blocks using XY-cut,
 * falling back to connected-component clustering ordered by column tracks when
 * overlapping toolbars/rulers block both global X- and Y-cuts.
 */
export function groupLinesIntoBlocks(lines: readonly OcrLine[]): OcrBlock[] {
  if (lines.length === 0) return [];

  const medH = medianLineHeight(lines);
  const xCut = findBestXCut(lines, medH);
  if (xCut) {
    return [...groupLinesIntoBlocks(xCut[0]), ...groupLinesIntoBlocks(xCut[1])];
  }

  const yCut = findBestYCut(lines, medH);
  if (yCut) {
    return [...groupLinesIntoBlocks(yCut[0]), ...groupLinesIntoBlocks(yCut[1])];
  }

  if (lines.length >= 2) {
    return clusterConnectedBlocks(lines, medH);
  }

  const ordered = sortLinesReadingOrder(lines);
  return [
    {
      bbox: computeBlockBBox(ordered),
      lines: ordered,
    },
  ];
}

export function joinBlockLines(
  blockLines: readonly OcrLine[],
  options: JoinOcrOptions = {},
): string {
  const cleanLines = sortLinesReadingOrder(blockLines);
  if (cleanLines.length === 0) return '';

  const rowGroups: OcrLine[][] = [];
  for (const line of cleanLines) {
    const lineH = line.bbox.y1 - line.bbox.y0;
    const prevRow = rowGroups[rowGroups.length - 1];
    if (prevRow) {
      const anchor = prevRow[0];
      const anchorH = anchor.bbox.y1 - anchor.bbox.y0;
      const sameRow =
        Math.abs(line.bbox.y0 - anchor.bbox.y0) <= Math.min(lineH, anchorH) * 0.55;
      if (sameRow) {
        prevRow.push(line);
        continue;
      }
    }
    rowGroups.push([line]);
  }

  interface JoinedRow {
    text: string;
    bbox: OcrBBox;
    height: number;
  }

  const rows: JoinedRow[] = [];
  for (const row of rowGroups) {
    const rtlRow = row.some((item) => item.isRtl ?? isRtlText(item.text));
    row.sort((a, b) => (rtlRow ? b.bbox.x0 - a.bbox.x0 : a.bbox.x0 - b.bbox.x0));

    let joined = '';
    for (const item of row) {
      const chunk = item.text.trim();
      if (!chunk) continue;
      if (!joined) {
        joined = chunk;
        continue;
      }
      const prevChar = joined[joined.length - 1];
      const nextChar = chunk[0];
      const needsSpace = !(isCjkChar(prevChar) && isCjkChar(nextChar));
      joined += needsSpace ? ` ${chunk}` : chunk;
    }

    if (!joined) continue;
    const bbox = computeBlockBBox(row);
    rows.push({
      text: joined,
      bbox,
      height: Math.max(1, bbox.y1 - bbox.y0),
    });
  }

  if (rows.length === 0) return '';
  if (!options.mergeLines || rows.length === 1) {
    return rows.map((row) => row.text).join('\n');
  }

  let blockX0 = Infinity;
  let blockX1 = -Infinity;
  const heights: number[] = [];
  for (const row of rows) {
    if (row.bbox.x0 < blockX0) blockX0 = row.bbox.x0;
    if (row.bbox.x1 > blockX1) blockX1 = row.bbox.x1;
    heights.push(row.height);
  }
  heights.sort((a, b) => a - b);
  const midH = Math.floor(heights.length / 2);
  const medH =
    heights.length % 2 === 1 ? heights[midH] : (heights[midH - 1] + heights[midH]) * 0.5;
  const blockWidth = Math.max(1, blockX1 - blockX0);

  const gaps: number[] = [];
  for (let i = 1; i < rows.length; i++) {
    gaps.push(rows[i].bbox.y0 - rows[i - 1].bbox.y1);
  }
  const typicalGap = medianPositive(gaps, medH * 0.35);

  const out: string[] = [];
  let current = rows[0].text;

  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1];
    const curr = rows[i];
    const gap = curr.bbox.y0 - prev.bbox.y1;
    const hRatio = Math.max(prev.height, curr.height) / Math.max(1, Math.min(prev.height, curr.height));
    const prevRightFill = (prev.bbox.x1 - blockX0) / blockWidth;
    const prevEndsSentence = /[.!?。！？:：;；]["'”’)\]]*$/.test(prev.text);

    const isParagraphBreak =
      gap > Math.max(medH * 0.9, typicalGap * 1.65) ||
      (blockWidth >= medH * 8 && prevRightFill < 0.72 && prevEndsSentence) ||
      (blockWidth >= medH * 8 &&
        curr.bbox.x0 - blockX0 >= medH * 1.1 &&
        prev.bbox.x0 - blockX0 <= medH * 0.45);

    if (isParagraphBreak) {
      out.push(current, '\n\n');
      current = curr.text;
      continue;
    }

    const isHardLineBreak =
      isListItemStart(curr.text) ||
      hRatio >= 1.38 ||
      (blockWidth >= medH * 8 && prevRightFill < 0.52 && !/[,;:\-—/]$/.test(prev.text));

    if (isHardLineBreak) {
      out.push(current, '\n');
      current = curr.text;
      continue;
    }

    current = mergeAdjacentRowText(current, curr.text);
  }

  out.push(current);
  return out.join('');
}

/**
 * Joins OCR lines into clean text in spatial block reading order, preserving spaces
 * between Latin tokens while omitting redundant spaces between adjacent CJK characters.
 * When `mergeLines` is enabled, wrapped lines within a paragraph are reflowed smoothly.
 */
export function joinOcrLines(
  lines: readonly OcrLine[],
  options: JoinOcrOptions = {},
): string {
  const cleanLines = lines.filter((l) => l.text.trim().length > 0);
  if (cleanLines.length === 0) return '';

  const blockSep = options.mergeLines ? '\n\n' : '\n';
  return groupLinesIntoBlocks(cleanLines)
    .map((block) => joinBlockLines(block.lines, options))
    .filter((text) => text.length > 0)
    .join(blockSep);
}
