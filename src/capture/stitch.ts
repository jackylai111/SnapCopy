import type { CaptureRect } from '../shared/types';

export const MAX_CANVAS_HEIGHT_PX = 16384;

export interface CropBox {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export interface ScrollSlicePlan {
  scrollY: number;
  drawY: number;
  srcCropY: number;
  sliceHeight: number;
}

export interface ScrollPlanResult {
  slices: ScrollSlicePlan[];
  totalCssHeight: number;
  truncated: boolean;
}

export interface CapturedSlice {
  dataUrl: string;
  drawYCss: number;
  srcCropYCss: number;
  sliceHeightCss: number;
}

export function computeCropBox(rect: CaptureRect, imgWidth: number, imgHeight: number): CropBox {
  const dpr = rect.dpr > 0 ? rect.dpr : 1;
  const sx = Math.max(0, Math.min(imgWidth - 1, Math.round(rect.x * dpr)));
  const sy = Math.max(0, Math.min(imgHeight - 1, Math.round(rect.y * dpr)));
  const sw = Math.max(1, Math.min(imgWidth - sx, Math.round(rect.width * dpr)));
  const sh = Math.max(1, Math.min(imgHeight - sy, Math.round(rect.height * dpr)));
  return { sx, sy, sw, sh };
}

/**
 * Clamps a DOM element bounding rect to the visible viewport and rejects tiny
 * (< 8 px) targets before sending a capture request to the background worker.
 */
export function clampElementRectToViewport(
  rect: { left: number; top: number; right: number; bottom: number },
  viewportWidth: number,
  viewportHeight: number,
  dpr: number,
): CaptureRect | null {
  const safeVw = Math.max(0, viewportWidth);
  const safeVh = Math.max(0, viewportHeight);
  const left = Math.max(0, Math.min(safeVw, rect.left));
  const right = Math.max(0, Math.min(safeVw, rect.right));
  const top = Math.max(0, Math.min(safeVh, rect.top));
  const bottom = Math.max(0, Math.min(safeVh, rect.bottom));
  const width = right - left;
  const height = bottom - top;
  if (width < 8 || height < 8) {
    return null;
  }
  return {
    x: left,
    y: top,
    width,
    height,
    dpr: Number.isFinite(dpr) && dpr > 0 ? dpr : 1,
  };
}

/**
 * Computes non-overlapping vertical stitch coordinates in CSS pixels, clamping
 * total physical height safely within Chromium's 16,384 px canvas limit.
 */
export function computeScrollOffsets(
  scrollHeight: number,
  innerHeight: number,
  maxCanvasHeightPx = MAX_CANVAS_HEIGHT_PX,
  dpr = 1,
): ScrollPlanResult {
  const safeDpr = dpr > 0 ? dpr : 1;
  const safeInner = Math.max(1, Math.floor(innerHeight));
  const maxCssHeight = Math.max(safeInner, Math.floor(maxCanvasHeightPx / safeDpr));
  const safeScroll = Math.max(1, Math.ceil(scrollHeight));
  const truncated = safeScroll > maxCssHeight;
  const totalCssHeight = Math.min(safeScroll, maxCssHeight);

  if (totalCssHeight <= safeInner) {
    return {
      slices: [{ scrollY: 0, drawY: 0, srcCropY: 0, sliceHeight: totalCssHeight }],
      totalCssHeight,
      truncated,
    };
  }

  const slices: ScrollSlicePlan[] = [];
  const maxScrollY = Math.max(0, safeScroll - safeInner);
  let y = 0;

  while (y < totalCssHeight) {
    const remaining = totalCssHeight - y;
    if (remaining >= safeInner) {
      slices.push({
        scrollY: y,
        drawY: y,
        srcCropY: 0,
        sliceHeight: safeInner,
      });
      y += safeInner;
    } else {
      const targetScroll = Math.min(y, maxScrollY);
      const srcCropY = Math.max(0, y - targetScroll);
      slices.push({
        scrollY: targetScroll,
        drawY: y,
        srcCropY,
        sliceHeight: remaining,
      });
      break;
    }
  }

  return { slices, totalCssHeight, truncated };
}

export async function dataUrlToImageBitmap(dataUrl: string): Promise<ImageBitmap> {
  const response = await fetch(dataUrl);
  const blob = await response.blob();
  return createImageBitmap(blob);
}

export async function cropDataUrlToBlob(
  dataUrl: string,
  rect: CaptureRect,
): Promise<{ blob: Blob; width: number; height: number }> {
  const bitmap = await dataUrlToImageBitmap(dataUrl);
  try {
    const box = computeCropBox(rect, bitmap.width, bitmap.height);
    const canvas = new OffscreenCanvas(box.sw, box.sh);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to acquire 2D OffscreenCanvas context');

    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(bitmap, box.sx, box.sy, box.sw, box.sh, 0, 0, box.sw, box.sh);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return { blob, width: box.sw, height: box.sh };
  } finally {
    bitmap.close();
  }
}

export async function stitchSlicesToBlob(
  slices: CapturedSlice[],
  totalCssHeight: number,
  dpr: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  if (slices.length === 0) {
    throw new Error('No screenshot slices captured.');
  }

  const safeDpr = dpr > 0 ? dpr : 1;
  const firstBitmap = await dataUrlToImageBitmap(slices[0].dataUrl);
  const widthPx = firstBitmap.width;
  const heightPx = Math.max(1, Math.round(totalCssHeight * safeDpr));

  const canvas = new OffscreenCanvas(widthPx, heightPx);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    firstBitmap.close();
    throw new Error('Unable to acquire 2D OffscreenCanvas context');
  }

  ctx.imageSmoothingEnabled = false;
  try {
    for (let i = 0; i < slices.length; i++) {
      const slice = slices[i];
      const bitmap = i === 0 ? firstBitmap : await dataUrlToImageBitmap(slice.dataUrl);
      try {
        const sy = Math.max(0, Math.round(slice.srcCropYCss * safeDpr));
        const dy = Math.max(0, Math.round(slice.drawYCss * safeDpr));
        const sh = Math.min(bitmap.height - sy, heightPx - dy, Math.round(slice.sliceHeightCss * safeDpr));
        if (sh > 0) {
          ctx.drawImage(bitmap, 0, sy, bitmap.width, sh, 0, dy, bitmap.width, sh);
        }
      } finally {
        bitmap.close();
      }
    }
  } catch (err) {
    if (slices.length === 1) firstBitmap.close();
    throw err;
  }

  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return { blob, width: widthPx, height: heightPx };
}
