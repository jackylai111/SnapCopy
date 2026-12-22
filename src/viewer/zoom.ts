export type ViewerZoomMode = 'fit' | 'scale';

export interface ViewerZoomResult {
  displayWidthCss: number;
  displayHeightCss: number;
  zoomScale: number;
}

function normalizeDpr(dpr: number): number {
  return Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
}

/**
 * Picks the initial viewer zoom mode so Region OCR shots and same-monitor
 * Visible Shot / Full Page captures open at exact 1:1 physical pixels rather
 * than blurry ~96% Fit downscaling. Only oversized captures (e.g. 4K pasted
 * on a 1080p display) start in Fit mode.
 */
export function chooseInitialZoomMode(
  naturalWidth: number,
  viewportWidthCss: number,
  dpr: number,
): ViewerZoomMode {
  const safeDpr = normalizeDpr(dpr);
  const nativeCssW = naturalWidth / safeDpr;
  if (viewportWidthCss > 0 && nativeCssW > viewportWidthCss * 1.08) {
    return 'fit';
  }
  return 'scale';
}

/**
 * Computes exact CSS display dimensions for the screenshot element so that
 * `100%` maps 1 image pixel to 1 physical monitor pixel (even on fractional
 * Windows DPI scaling like 125% or 150%).
 */
export function computeViewerDisplaySize(
  naturalWidth: number,
  naturalHeight: number,
  dpr: number,
  mode: ViewerZoomMode,
  requestedScale: number,
  maxFitWidthCss: number,
): ViewerZoomResult {
  const safeDpr = normalizeDpr(dpr);
  const safeW = Math.max(1, naturalWidth);
  const safeH = Math.max(1, naturalHeight);
  const nativeCssW = safeW / safeDpr;
  const nativeCssH = safeH / safeDpr;

  if (mode === 'fit') {
    const safeMaxW = Math.max(240, maxFitWidthCss);
    if (nativeCssW <= safeMaxW) {
      return {
        displayWidthCss: nativeCssW,
        displayHeightCss: nativeCssH,
        zoomScale: 1,
      };
    }
    const scale = safeMaxW / nativeCssW;
    return {
      displayWidthCss: safeMaxW,
      displayHeightCss: nativeCssH * scale,
      zoomScale: scale,
    };
  }

  const safeScale = Number.isFinite(requestedScale) && requestedScale > 0 ? requestedScale : 1;
  if (Math.abs(safeScale - 1) < 1e-6) {
    return {
      displayWidthCss: nativeCssW,
      displayHeightCss: nativeCssH,
      zoomScale: 1,
    };
  }

  const minPhysW = Math.round(120 * safeDpr);
  const targetPhysW = Math.max(minPhysW, Math.round(safeW * safeScale));
  const actualScale = targetPhysW / safeW;
  const targetPhysH = Math.max(1, Math.round(safeH * actualScale));
  return {
    displayWidthCss: targetPhysW / safeDpr,
    displayHeightCss: targetPhysH / safeDpr,
    zoomScale: actualScale,
  };
}
