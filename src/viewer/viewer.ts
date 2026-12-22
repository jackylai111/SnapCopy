import { stripZeroWidthChars } from '../engine/filters';
import { copyTextToClipboard } from '../engine/selection';
import { inferDefaultOcrLanguage, OCR_LANGUAGE_PACKS } from '../ocr/models';
import {
  computeHighlightCutouts,
  computeImageIsDark,
  computeRegionLuminance,
  dedupeOverlappingLines,
  groupLinesIntoBlocks,
  isRtlText,
  joinBlockLines,
  joinOcrLines,
} from '../ocr/postprocess';
import type { OcrBackend, WorkerRequest, WorkerResponse } from '../ocr/worker';
import {
  OCR_BROADCAST_CHANNEL,
  type OffscreenOcrEvent,
  type OffscreenOcrRequest,
} from '../ocr/offscreen';
import { clearCachedModels, getCapture, listCaptures } from '../shared/capture-db';
import { parseRulesImport, serializeRulesExport } from '../shared/rules-io';
import {
  DEFAULT_OCR_MERGE_LINES,
  FEATURE_CONFIG_KEY,
  getFeatureConfig,
  getSavedImageSearchEngine,
  getSavedOcrLanguage,
  getSavedOcrMergeLines,
  getSavedTheme,
  getSiteRules,
  IMAGE_SEARCH_ENGINE_KEY,
  isImageSearchEngineId,
  OCR_MERGE_LINES_KEY,
  saveImageSearchEngine,
  saveOcrLanguage,
  saveOcrMergeLines,
  saveTheme,
  SITE_RULES_KEY,
  THEME_MODE_KEY,
} from '../shared/storage';
import {
  DEFAULT_FEATURE_CONFIG,
  DEFAULT_IMAGE_SEARCH_ENGINE,
  type ActiveUnlockMode,
  type ExtensionMessage,
  type ExtensionResponse,
  type FeatureConfig,
  type ImageSearchEngineId,
  type OcrBBox,
  type OcrLanguageId,
  type OcrLine,
  type SiteRule,
  type ThemeMode,
} from '../shared/types';
import {
  getImageSearchEngineSpec,
  IMAGE_SEARCH_ENGINES,
  prepareImageForSearch,
  submitImageToSearchEngine,
} from './image-search';
import { buildSearchablePdfBlob } from './pdf-export';
import {
  chooseInitialZoomMode,
  computeViewerDisplaySize,
  type ViewerZoomMode,
} from './zoom';

declare global {
  interface Window {
    __snapcopyRenderOcrLines?: (lines: OcrLine[]) => void;
    __snapcopyPingOcrWorker?: () => Promise<{
      ok: boolean;
      backend: 'wasm';
      webgpuAvailable: boolean;
      maxPoolCeilShape: number[];
    }>;
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';

const metaBadge = document.getElementById('meta-badge') as HTMLElement;
const recentSelect = document.getElementById('recent-select') as HTMLSelectElement;
const copyImageBtn = document.getElementById('copy-image-btn') as HTMLButtonElement;
const savePngBtn = document.getElementById('save-png-btn') as HTMLButtonElement;
const savePdfBtn = document.getElementById('save-pdf-btn') as HTMLButtonElement;
const savePdfBtnLabel = savePdfBtn.querySelector('.btn-label') as HTMLElement;
const googleSearchBtn = document.getElementById('google-search-btn') as HTMLButtonElement;
const googleSearchBtnLabel = googleSearchBtn.querySelector('.btn-label') as HTMLElement;
const langSelect = document.getElementById('lang-select') as HTMLSelectElement;
const runOcrBtn = document.getElementById('run-ocr-btn') as HTMLButtonElement;
const runOcrBtnLabel = runOcrBtn.querySelector('.btn-label') as HTMLElement;
const copyTextBtn = document.getElementById('copy-text-btn') as HTMLButtonElement;
const textPanelBtn = document.getElementById('text-panel-btn') as HTMLButtonElement;
const showBoxesToggle = document.getElementById('show-boxes-toggle') as HTMLInputElement;
const mergeLinesToggle = document.getElementById('merge-lines-toggle') as HTMLInputElement;
const zoomOutBtn = document.getElementById('zoom-out-btn') as HTMLButtonElement;
const zoomFitBtn = document.getElementById('zoom-fit-btn') as HTMLButtonElement;
const zoom100Btn = document.getElementById('zoom-100-btn') as HTMLButtonElement;
const zoomInBtn = document.getElementById('zoom-in-btn') as HTMLButtonElement;
const clearModelsBtn = document.getElementById('clear-models-btn') as HTMLButtonElement;
const themeToggleBtn = document.getElementById('theme-toggle-btn') as HTMLButtonElement;
const optionsMenuWrap = document.getElementById('options-menu-wrap') as HTMLElement;
const optionsMenuBtn = document.getElementById('options-menu-btn') as HTMLButtonElement;
const optionsPopover = document.getElementById('options-popover') as HTMLElement;
const viewerSearchEngineSelect = document.getElementById('viewer-search-engine-select') as HTMLSelectElement;
const viewerMergeLinesToggle = document.getElementById('viewer-merge-lines-toggle') as HTMLInputElement;
const viewerFeaturesCount = document.getElementById('viewer-features-count') as HTMLElement;
const viewerFeatureCheckboxes = Array.from(
  document.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-viewer-feature]'),
);
const viewerSavedCount = document.getElementById('viewer-saved-count') as HTMLElement;
const viewerSavedList = document.getElementById('viewer-saved-list') as HTMLUListElement;
const viewerSavedEmpty = document.getElementById('viewer-saved-empty') as HTMLElement;
const viewerExportRulesBtn = document.getElementById('viewer-export-rules-btn') as HTMLButtonElement;
const viewerImportRulesBtn = document.getElementById('viewer-import-rules-btn') as HTMLButtonElement;
const viewerImportFileInput = document.getElementById('viewer-import-file-input') as HTMLInputElement;
const viewerImportStatus = document.getElementById('viewer-import-status') as HTMLElement;
const statusBar = document.getElementById('status-bar') as HTMLElement;
const statusText = document.getElementById('status-text') as HTMLElement;
const progressTrack = document.getElementById('progress-track') as HTMLElement;
const progressFill = document.getElementById('progress-fill') as HTMLElement;
const zoomPill = document.getElementById('zoom-pill') as HTMLElement;
const zoomLevel = document.getElementById('zoom-level') as HTMLElement;
const emptyState = document.getElementById('empty-state') as HTMLElement;
const stageWrap = document.getElementById('stage-wrap') as HTMLElement;
const stage = document.getElementById('stage') as HTMLElement;
const stageActions = document.getElementById('stage-actions') as HTMLElement;
const screenshotImg = document.getElementById('screenshot') as HTMLImageElement;
const highlightOverlay = document.getElementById('highlight-overlay') as unknown as SVGSVGElement;
const textLayer = document.getElementById('text-layer') as HTMLElement;
const canvasArea = document.getElementById('canvas-area') as HTMLElement;
const copyAllFab = document.getElementById('copy-all-fab') as HTMLButtonElement;
const liveTextFab = document.getElementById('live-text-fab') as HTMLButtonElement;
const textDrawer = document.getElementById('text-drawer') as HTMLElement;
const textDrawerMeta = document.getElementById('text-drawer-meta') as HTMLElement;
const drawerCopyBtn = document.getElementById('drawer-copy-btn') as HTMLButtonElement;
const drawerCloseBtn = document.getElementById('drawer-close-btn') as HTMLButtonElement;
const ocrTextEditor = document.getElementById('ocr-text-editor') as HTMLTextAreaElement;

const IDLE_WORKER_TTL_MS = 60_000;

let currentBlob: Blob | null = null;
let currentCaptureId: string | null = null;
let currentTitle = 'Screenshot';
let hasCompletedOcr = false;
let currentObjectUrl: string | null = null;
const ocrChannel = new BroadcastChannel(OCR_BROADCAST_CHANNEL);
let lumaThumb: { rgba: Uint8ClampedArray; width: number; height: number } | null = null;
let naturalWidth = 0;
let naturalHeight = 0;
let zoomMode: ViewerZoomMode = 'scale';
let zoomScale = 1;
let currentLines: OcrLine[] = [];
let pendingLines: OcrLine[] | null = null;
let workerPool: Worker[] = [];
let webgpuWorker: Worker | null = null;
let webgpuWarmLang: OcrLanguageId | null = null;
let webgpuSupported: boolean | null = null;
let idleWorkerTimer: number | null = null;
let isOcrRunning = false;
let cancelCurrentOcr: (() => void) | null = null;
let currentTheme: ThemeMode = resolveActiveTheme(null);
let currentSearchEngine: ImageSearchEngineId = DEFAULT_IMAGE_SEARCH_ENGINE;
let currentMergeLines = DEFAULT_OCR_MERGE_LINES;
let currentFeatureConfig: FeatureConfig = { ...DEFAULT_FEATURE_CONFIG };
let currentSiteRules: SiteRule[] = [];
const lineElementMap = new WeakMap<HTMLDivElement, OcrLine>();

interface BrowserTextDetection {
  rawValue?: string;
  boundingBox?: DOMRectReadOnly;
}

type TextDetectorCtor = new () => {
  detect: (source: ImageBitmap) => Promise<BrowserTextDetection[]>;
};

async function tryBrowserTextDetector(blob: Blob): Promise<OcrLine[] | null> {
  const Detector = (window as unknown as { TextDetector?: TextDetectorCtor }).TextDetector;
  if (typeof Detector !== 'function') return null;

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(blob);
    const detector = new Detector();
    const detections = await detector.detect(bitmap);
    const lines: OcrLine[] = [];
    for (const det of detections) {
      const text = typeof det.rawValue === 'string' ? det.rawValue.trim() : '';
      const bb = det.boundingBox;
      if (!text || !bb || bb.width <= 0 || bb.height <= 0) continue;
      lines.push({
        text,
        confidence: 0.96,
        bbox: {
          x0: bb.x,
          y0: bb.y,
          x1: bb.x + bb.width,
          y1: bb.y + bb.height,
        },
        isRtl: isRtlText(text),
      });
    }
    return lines.length > 0 ? lines : null;
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

function resolveActiveTheme(saved: ThemeMode | null): ThemeMode {
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(theme: ThemeMode): void {
  currentTheme = theme;
  document.documentElement.dataset.theme = theme;
  const label = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  themeToggleBtn.setAttribute('aria-label', label);
  themeToggleBtn.setAttribute('title', label);
  themeToggleBtn.setAttribute('aria-pressed', String(theme === 'dark'));
}

function setStatus(message: string | null, kind: 'info' | 'error' = 'info', percent?: number): void {
  if (!message) {
    statusBar.hidden = true;
    statusText.textContent = '';
    progressTrack.hidden = true;
    progressFill.style.width = '0%';
    delete statusBar.dataset.kind;
    return;
  }
  statusBar.hidden = false;
  statusText.textContent = message;
  statusBar.dataset.kind = kind;
  if (typeof percent === 'number' && Number.isFinite(percent)) {
    progressTrack.hidden = false;
    progressFill.style.width = `${Math.max(2, Math.min(100, Math.round(percent)))}%`;
  } else {
    progressTrack.hidden = true;
    progressFill.style.width = '0%';
  }
}

function getPoolWorker(index: number): Worker {
  while (workerPool.length <= index) {
    workerPool.push(new Worker(chrome.runtime.getURL('ocr/worker.js'), { type: 'module' }));
  }
  return workerPool[index];
}

function getWebGpuWorker(): Worker {
  if (!webgpuWorker) {
    webgpuWorker = new Worker(chrome.runtime.getURL('ocr/worker.js'), { type: 'module' });
  }
  return webgpuWorker;
}

function clearIdleWorkerTimer(): void {
  if (idleWorkerTimer !== null) {
    window.clearTimeout(idleWorkerTimer);
    idleWorkerTimer = null;
  }
}

function scheduleIdleWorkerReap(): void {
  clearIdleWorkerTimer();
  if (workerPool.length === 0 && !webgpuWorker) return;
  idleWorkerTimer = window.setTimeout(() => {
    idleWorkerTimer = null;
    if (!isOcrRunning) {
      terminateWorkerPool();
    }
  }, IDLE_WORKER_TTL_MS);
}

function terminateWorkerPool(): void {
  clearIdleWorkerTimer();
  for (const w of workerPool) {
    w.terminate();
  }
  workerPool = [];
  if (webgpuWorker) {
    webgpuWorker.terminate();
    webgpuWorker = null;
  }
  webgpuWarmLang = null;
}

async function detectWebGpuSupport(): Promise<boolean> {
  if (webgpuSupported !== null) return webgpuSupported;
  try {
    const gpu = (
      navigator as Navigator & {
        gpu?: { requestAdapter: () => Promise<{ info?: { isFallbackAdapter?: boolean } } | null> };
      }
    ).gpu;
    if (!gpu) {
      webgpuSupported = false;
      return false;
    }
    const adapter = await gpu.requestAdapter();
    webgpuSupported = Boolean(adapter) && !adapter?.info?.isFallbackAdapter;
  } catch {
    webgpuSupported = false;
  }
  return webgpuSupported;
}

function getVisibleImageYRange(): { y0: number; y1: number } | undefined {
  if (!naturalWidth || !naturalHeight) return undefined;
  const imgRect = screenshotImg.getBoundingClientRect();
  const areaRect = canvasArea.getBoundingClientRect();
  if (imgRect.height <= 0 || areaRect.height <= 0) return undefined;

  const visTopPx = Math.max(0, areaRect.top - imgRect.top);
  const visBotPx = Math.min(imgRect.height, areaRect.bottom - imgRect.top);
  if (visBotPx <= visTopPx) return undefined;

  const scaleToImg = naturalHeight / imgRect.height;
  const margin = (visBotPx - visTopPx) * scaleToImg * 0.15;
  return {
    y0: Math.max(0, Math.floor(visTopPx * scaleToImg - margin)),
    y1: Math.min(naturalHeight, Math.ceil(visBotPx * scaleToImg + margin)),
  };
}

function hasActiveTextSelection(): boolean {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  return textLayer.contains(range.commonAncestorContainer);
}

function flushPendingLinesIfSafe(): void {
  if (pendingLines && !hasActiveTextSelection()) {
    const next = pendingLines;
    pendingLines = null;
    renderOcrLines(next);
  }
}

function renderOcrLinesSafe(lines: OcrLine[]): void {
  if (hasActiveTextSelection()) {
    pendingLines = lines;
    return;
  }
  pendingLines = null;
  renderOcrLines(lines);
}

function formatBackendLabel(backend: OcrBackend): string {
  return backend === 'webgpu' ? 'WebGPU' : 'WASM';
}

function getOptimalPoolSize(): number {
  const cores = typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 4;
  return Math.min(4, Math.max(2, Math.floor(cores / 2)));
}

function populateLanguages(): void {
  for (const pack of OCR_LANGUAGE_PACKS) {
    const opt = document.createElement('option');
    opt.value = pack.id;
    opt.textContent = `${pack.label} (~${pack.approxMb}MB)`;
    langSelect.appendChild(opt);
  }
  langSelect.value = inferDefaultOcrLanguage();
}

function setHighlightActive(active: boolean): void {
  showBoxesToggle.checked = active;
  const val = active ? '1' : '0';
  textLayer.dataset.showBoxes = val;
  stage.dataset.showBoxes = val;
  liveTextFab.setAttribute('aria-pressed', String(active));
  copyAllFab.hidden = !(active && currentLines.length > 0);
}

function renderHighlightMask(lines: OcrLine[]): void {
  highlightOverlay.replaceChildren();
  if (!naturalWidth || !naturalHeight || lines.length === 0) return;

  highlightOverlay.setAttribute('viewBox', `0 0 ${naturalWidth} ${naturalHeight}`);
  highlightOverlay.setAttribute('preserveAspectRatio', 'none');

  const defs = document.createElementNS(SVG_NS, 'defs');
  const mask = document.createElementNS(SVG_NS, 'mask');
  mask.setAttribute('id', 'snapcopy-live-text-mask');

  const baseWhite = document.createElementNS(SVG_NS, 'rect');
  baseWhite.setAttribute('x', '0');
  baseWhite.setAttribute('y', '0');
  baseWhite.setAttribute('width', String(naturalWidth));
  baseWhite.setAttribute('height', String(naturalHeight));
  baseWhite.setAttribute('fill', '#ffffff');
  mask.appendChild(baseWhite);

  const cutouts = computeHighlightCutouts(lines, naturalWidth, naturalHeight);
  const thumb = lumaThumb;
  if (thumb && thumb.width > 0 && thumb.height > 0) {
    const sx = thumb.width / naturalWidth;
    const sy = thumb.height / naturalHeight;
    for (const rect of cutouts) {
      rect.isDarkBg =
        computeRegionLuminance(thumb.rgba, thumb.width, thumb.height, {
          x: rect.x * sx,
          y: rect.y * sy,
          width: Math.max(1, rect.width * sx),
          height: Math.max(1, rect.height * sy),
        }) < 120;
    }
  }
  const imageIsDark = thumb ? computeImageIsDark(thumb.rgba, thumb.width, thumb.height) : false;
  stage.dataset.darkImage = imageIsDark ? '1' : '0';

  for (const rect of cutouts) {
    const cutout = document.createElementNS(SVG_NS, 'rect');
    cutout.setAttribute('x', String(rect.x));
    cutout.setAttribute('y', String(rect.y));
    cutout.setAttribute('width', String(rect.width));
    cutout.setAttribute('height', String(rect.height));
    cutout.setAttribute('rx', String(rect.rx));
    cutout.setAttribute('ry', String(rect.rx));
    cutout.setAttribute('fill', '#000000');
    mask.appendChild(cutout);
  }

  defs.appendChild(mask);

  const darkCutouts = cutouts.filter((c) => c.isDarkBg);
  if (darkCutouts.length > 0) {
    const outlineFilter = document.createElementNS(SVG_NS, 'filter');
    outlineFilter.setAttribute('id', 'snapcopy-dark-outline');
    outlineFilter.setAttribute('x', '-2%');
    outlineFilter.setAttribute('y', '-2%');
    outlineFilter.setAttribute('width', '104%');
    outlineFilter.setAttribute('height', '104%');

    const morph = document.createElementNS(SVG_NS, 'feMorphology');
    morph.setAttribute('in', 'SourceAlpha');
    morph.setAttribute('operator', 'dilate');
    morph.setAttribute('radius', '1.5');
    morph.setAttribute('result', 'dilated');

    const ring = document.createElementNS(SVG_NS, 'feComposite');
    ring.setAttribute('in', 'dilated');
    ring.setAttribute('in2', 'SourceAlpha');
    ring.setAttribute('operator', 'out');
    ring.setAttribute('result', 'outline');

    const flood = document.createElementNS(SVG_NS, 'feFlood');
    flood.setAttribute('flood-color', '#93c5fd');
    flood.setAttribute('flood-opacity', '0.78');
    flood.setAttribute('result', 'glowColor');

    const colored = document.createElementNS(SVG_NS, 'feComposite');
    colored.setAttribute('in', 'glowColor');
    colored.setAttribute('in2', 'outline');
    colored.setAttribute('operator', 'in');

    outlineFilter.append(morph, ring, flood, colored);
    defs.appendChild(outlineFilter);
  }

  const scrim = document.createElementNS(SVG_NS, 'rect');
  scrim.setAttribute('x', '0');
  scrim.setAttribute('y', '0');
  scrim.setAttribute('width', String(naturalWidth));
  scrim.setAttribute('height', String(naturalHeight));
  scrim.setAttribute('fill', imageIsDark ? 'rgba(0, 0, 0, 0.50)' : 'rgba(15, 23, 42, 0.34)');
  scrim.setAttribute('mask', 'url(#snapcopy-live-text-mask)');

  highlightOverlay.append(defs, scrim);

  if (darkCutouts.length > 0) {
    const fillGroup = document.createElementNS(SVG_NS, 'g');
    fillGroup.setAttribute('class', 'dark-highlight-fill');
    fillGroup.setAttribute('opacity', '0.18');

    const outlineGroup = document.createElementNS(SVG_NS, 'g');
    outlineGroup.setAttribute('class', 'dark-highlight-outline');
    outlineGroup.setAttribute('filter', 'url(#snapcopy-dark-outline)');

    for (const rect of darkCutouts) {
      const fillRect = document.createElementNS(SVG_NS, 'rect');
      fillRect.setAttribute('x', String(rect.x));
      fillRect.setAttribute('y', String(rect.y));
      fillRect.setAttribute('width', String(rect.width));
      fillRect.setAttribute('height', String(rect.height));
      fillRect.setAttribute('rx', String(rect.rx));
      fillRect.setAttribute('ry', String(rect.rx));
      fillRect.setAttribute('fill', '#bae0ff');
      fillGroup.appendChild(fillRect);

      const outlineRect = document.createElementNS(SVG_NS, 'rect');
      outlineRect.setAttribute('x', String(rect.x));
      outlineRect.setAttribute('y', String(rect.y));
      outlineRect.setAttribute('width', String(rect.width));
      outlineRect.setAttribute('height', String(rect.height));
      outlineRect.setAttribute('rx', String(rect.rx));
      outlineRect.setAttribute('ry', String(rect.rx));
      outlineRect.setAttribute('fill', '#000000');
      outlineGroup.appendChild(outlineRect);
    }

    highlightOverlay.append(fillGroup, outlineGroup);
  }
}

function applyZoom(): void {
  if (!naturalWidth || !naturalHeight) return;

  const dpr = window.devicePixelRatio || 1;
  const maxW = Math.max(240, canvasArea.clientWidth - 32);
  const sized = computeViewerDisplaySize(
    naturalWidth,
    naturalHeight,
    dpr,
    zoomMode,
    zoomScale,
    maxW,
  );
  zoomScale = sized.zoomScale;
  screenshotImg.style.width = `${sized.displayWidthCss}px`;
  screenshotImg.style.height = `${sized.displayHeightCss}px`;

  zoomPill.hidden = false;
  zoomLevel.textContent = `${Math.round(zoomScale * 100)}%`;
  fitTextLayer();
}

function watchDevicePixelRatio(): void {
  if (typeof window.matchMedia !== 'function') return;
  const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  mq.addEventListener(
    'change',
    () => {
      applyZoom();
      watchDevicePixelRatio();
    },
    { once: true },
  );
}

function fitTextLayer(): void {
  if (!naturalWidth || !naturalHeight || currentLines.length === 0) return;

  const renderedW = screenshotImg.clientWidth;
  const renderedH = screenshotImg.clientHeight;
  if (renderedW <= 0 || renderedH <= 0) return;

  const els = textLayer.querySelectorAll<HTMLDivElement>('.ocr-line');
  const count = Math.min(els.length, currentLines.length);
  const targets: Array<{ boxW: number; boxH: number; isVertical: boolean }> = new Array(count);

  // Pass 1 (write): set font sizing and clear transforms before measuring
  for (let i = 0; i < count; i++) {
    const el = els[i];
    const line = currentLines[i];
    const boxW = Math.max(1, ((line.bbox.x1 - line.bbox.x0) / naturalWidth) * renderedW);
    const boxH = Math.max(1, ((line.bbox.y1 - line.bbox.y0) / naturalHeight) * renderedH);
    const isVertical = Boolean(line.isVertical);
    const fontSize = Math.max(8, (isVertical ? boxW : boxH) * 0.86);

    el.style.fontSize = `${fontSize}px`;
    el.style.lineHeight = `${isVertical ? boxW : boxH}px`;
    el.style.transform = 'none';
    targets[i] = { boxW, boxH, isVertical };
  }

  // Pass 2 (read): single-reflow DOM measurement using the actual rendered font
  const rects: DOMRect[] = new Array(count);
  for (let i = 0; i < count; i++) {
    rects[i] = els[i].getBoundingClientRect();
  }

  // Pass 3 (write): apply exact scale so ::selection covers 100% of every line
  for (let i = 0; i < count; i++) {
    const el = els[i];
    const { boxW, boxH, isVertical } = targets[i];
    const rect = rects[i];
    if (isVertical) {
      if (rect.height > 0) {
        el.style.transform = `scaleY(${(boxH / rect.height).toFixed(4)})`;
      }
    } else if (rect.width > 0) {
      el.style.transform = `scaleX(${(boxW / rect.width).toFixed(4)})`;
    }
  }
}

function setTextDrawerOpen(open: boolean): void {
  textDrawer.hidden = !open;
  textPanelBtn.setAttribute('aria-pressed', String(open));
}

function syncTextDrawer(lines: OcrLine[]): void {
  const joined = joinOcrLines(lines, { mergeLines: currentMergeLines });
  const { text } = stripZeroWidthChars(joined);
  ocrTextEditor.value = text;
  textDrawerMeta.textContent =
    lines.length === 0 ? '0 lines' : `${lines.length} lines · ${text.length} chars`;
}

async function refreshRecentCaptures(): Promise<void> {
  try {
    const captures = await listCaptures();
    if (captures.length <= 1) {
      recentSelect.hidden = true;
      recentSelect.replaceChildren();
      return;
    }
    recentSelect.replaceChildren();
    for (const item of captures) {
      const opt = document.createElement('option');
      opt.value = item.id;
      const shortTitle = (item.title || 'Screenshot').slice(0, 26);
      opt.textContent = `${shortTitle} (${item.width}×${item.height})`;
      if (item.id === currentCaptureId) {
        opt.selected = true;
      }
      recentSelect.appendChild(opt);
    }
    recentSelect.hidden = false;
  } catch {
    recentSelect.hidden = true;
  }
}

function renderOcrLines(lines: OcrLine[]): void {
  const blocks = groupLinesIntoBlocks(lines);
  const orderedLines = blocks.flatMap((block) => block.lines);
  currentLines = orderedLines;
  if (orderedLines.length > 0) {
    hasCompletedOcr = true;
  }
  textLayer.replaceChildren();
  copyTextBtn.disabled = orderedLines.length === 0;
  textPanelBtn.disabled = orderedLines.length === 0;
  stageActions.hidden = orderedLines.length === 0;
  liveTextFab.hidden = orderedLines.length === 0;
  copyAllFab.hidden = !(orderedLines.length > 0 && showBoxesToggle.checked);
  syncTextDrawer(orderedLines);
  if (orderedLines.length === 0 && !textDrawer.hidden) {
    setTextDrawerOpen(false);
  }

  if (!naturalWidth || !naturalHeight) return;

  for (const block of blocks) {
    const blockEl = document.createElement('div');
    blockEl.className = 'ocr-block';

    for (const line of block.lines) {
      const lineEl = document.createElement('div');
      lineEl.className = 'ocr-line';
      lineEl.textContent = line.text;
      lineElementMap.set(lineEl, line);
      lineEl.style.left = `${(line.bbox.x0 / naturalWidth) * 100}%`;
      lineEl.style.top = `${(line.bbox.y0 / naturalHeight) * 100}%`;
      lineEl.style.height = `${((line.bbox.y1 - line.bbox.y0) / naturalHeight) * 100}%`;
      if (line.isRtl) {
        lineEl.dir = 'rtl';
      }
      if (line.isVertical) {
        lineEl.style.writingMode = 'vertical-rl';
      }
      blockEl.appendChild(lineEl);
    }

    textLayer.appendChild(blockEl);
  }

  renderHighlightMask(orderedLines);
  fitTextLayer();
}

async function buildLumaThumb(
  blob: Blob,
  maxSide = 256,
): Promise<{ rgba: Uint8ClampedArray; width: number; height: number }> {
  const bitmap = await createImageBitmap(blob);
  try {
    const longest = Math.max(1, bitmap.width, bitmap.height);
    const scale = longest > maxSide ? maxSide / longest : 1;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to create 2D canvas context');
    ctx.drawImage(bitmap, 0, 0, width, height);
    const imgData = ctx.getImageData(0, 0, width, height);
    return {
      rgba: new Uint8ClampedArray(imgData.data.buffer),
      width,
      height,
    };
  } finally {
    bitmap.close();
  }
}

async function loadImageBlob(blob: Blob, title = 'Screenshot'): Promise<void> {
  if (currentObjectUrl) {
    URL.revokeObjectURL(currentObjectUrl);
  }
  currentBlob = blob;
  currentTitle = title;
  hasCompletedOcr = false;
  lumaThumb = null;
  pendingLines = null;
  currentObjectUrl = URL.createObjectURL(blob);

  try {
    lumaThumb = await buildLumaThumb(blob);
  } catch {
    lumaThumb = null;
  }

  await new Promise<void>((resolve, reject) => {
    screenshotImg.onload = () => resolve();
    screenshotImg.onerror = () => reject(new Error('Failed to render screenshot image.'));
    screenshotImg.src = currentObjectUrl!;
  });

  naturalWidth = screenshotImg.naturalWidth;
  naturalHeight = screenshotImg.naturalHeight;
  emptyState.hidden = true;
  stageWrap.hidden = false;
  stage.hidden = false;
  savePdfBtn.disabled = false;
  googleSearchBtn.disabled = false;
  delete stage.dataset.darkImage;
  metaBadge.textContent = `${naturalWidth} × ${naturalHeight} px · ${title}`;
  renderOcrLines([]);
  setHighlightActive(false);
  const dpr = window.devicePixelRatio || 1;
  zoomMode = chooseInitialZoomMode(naturalWidth, canvasArea.clientWidth, dpr);
  zoomScale = 1;
  applyZoom();
  void refreshRecentCaptures();
}

async function extractRgbaFromCurrentImage(): Promise<Uint8ClampedArray> {
  const bitmap = await createImageBitmap(currentBlob!);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to create 2D canvas context');
    ctx.drawImage(bitmap, 0, 0);
    const imgData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return new Uint8ClampedArray(imgData.data.buffer);
  } finally {
    bitmap.close();
  }
}

async function runDetectionStage(
  primary: Worker,
  rgba: Uint8ClampedArray,
  language: OcrLanguageId,
  wasmBaseUrl: string,
  priorityYRange: { y0: number; y1: number } | undefined,
  registerCancel: (rejectFn: (err: Error) => void) => void,
): Promise<OcrBBox[]> {
  const detCopy = rgba.slice().buffer;
  return new Promise<OcrBBox[]>((resolve, reject) => {
    registerCancel(reject);

    primary.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      if (msg.type === 'progress') {
        setStatus(`${msg.phase} (${msg.percent}%)`);
      } else if (msg.type === 'detected') {
        resolve(msg.boxes);
      } else if (msg.type === 'error') {
        reject(new Error(msg.error));
      }
    };

    primary.onerror = (err) => {
      terminateWorkerPool();
      reject(new Error(err.message || 'OCR Worker crashed'));
    };

    primary.onmessageerror = () => {
      terminateWorkerPool();
      reject(new Error('OCR Worker message error'));
    };

    const req: WorkerRequest = {
      type: 'detect',
      rgbaBuffer: detCopy,
      width: naturalWidth,
      height: naturalHeight,
      language,
      wasmBaseUrl,
      priorityYRange,
    };
    primary.postMessage(req, [detCopy]);
  });
}

function startWebGpuWarmup(
  language: OcrLanguageId,
  wasmBaseUrl: string,
): Promise<OcrBackend> {
  const worker = getWebGpuWorker();
  return new Promise<OcrBackend>((resolve) => {
    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      if (ev.data.type === 'warmed') {
        webgpuWarmLang = ev.data.backend === 'webgpu' ? language : null;
        resolve(ev.data.backend);
      } else if (ev.data.type === 'error') {
        webgpuWarmLang = null;
        resolve('wasm');
      }
    };
    worker.onerror = () => {
      webgpuWorker = null;
      webgpuWarmLang = null;
      resolve('wasm');
    };
    worker.postMessage({
      type: 'warmup-rec',
      language,
      wasmBaseUrl,
      preferWebGpu: true,
    } satisfies WorkerRequest);
  });
}

async function runSingleWorkerRecognition(
  worker: Worker,
  rgba: Uint8ClampedArray,
  boxes: OcrBBox[],
  language: OcrLanguageId,
  wasmBaseUrl: string,
  preferWebGpu: boolean,
  baseLines: OcrLine[],
  progressPrefix: string,
  pctStart: number,
  pctSpan: number,
  registerCancel: (rejectFn: (err: Error) => void) => void,
): Promise<{ lines: OcrLine[]; backend: OcrBackend }> {
  if (boxes.length === 0) {
    return { lines: [], backend: preferWebGpu ? 'webgpu' : 'wasm' };
  }

  let minY = naturalHeight;
  let maxY = 0;
  for (const b of boxes) {
    if (b.y0 < minY) minY = b.y0;
    if (b.y1 > maxY) maxY = b.y1;
  }
  const sliceY0 = Math.max(0, Math.floor(minY) - 2);
  const sliceY1 = Math.min(naturalHeight, Math.ceil(maxY) + 2);
  const sliceHeight = Math.max(1, sliceY1 - sliceY0);
  const sliceBuffer = rgba.slice(sliceY0 * naturalWidth * 4, sliceY1 * naturalWidth * 4).buffer;

  let lastStreamAt = 0;

  return new Promise<{ lines: OcrLine[]; backend: OcrBackend }>((resolve, reject) => {
    registerCancel(reject);

    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      if (msg.type === 'chunk-progress') {
        const pct = Math.min(99, pctStart + Math.round((msg.processed / boxes.length) * pctSpan));
        setStatus(`${progressPrefix} (${msg.processed}/${boxes.length})… (${pct}%)`);
        const now = performance.now();
        if (msg.lines && now - lastStreamAt >= 180) {
          lastStreamAt = now;
          renderOcrLinesSafe(dedupeOverlappingLines([...baseLines, ...msg.lines]));
        }
      } else if (msg.type === 'chunk-done') {
        if (msg.backend === 'webgpu') {
          webgpuWarmLang = language;
        }
        resolve({ lines: msg.lines, backend: msg.backend });
      } else if (msg.type === 'error') {
        reject(new Error(msg.error));
      }
    };

    worker.onerror = (err) => {
      terminateWorkerPool();
      reject(new Error(err.message || 'OCR Worker crashed'));
    };

    worker.onmessageerror = () => {
      terminateWorkerPool();
      reject(new Error('OCR Worker message error'));
    };

    const req: WorkerRequest = {
      type: 'rec-chunk',
      chunkId: 0,
      rgbaBuffer: sliceBuffer,
      width: naturalWidth,
      sliceHeight,
      sliceY0,
      boxes,
      language,
      wasmBaseUrl,
      preferWebGpu,
    };
    worker.postMessage(req, [sliceBuffer]);
  });
}

async function runParallelRecognition(
  rgba: Uint8ClampedArray,
  boxes: OcrBBox[],
  language: OcrLanguageId,
  wasmBaseUrl: string,
  baseLines: OcrLine[],
  progressPrefix: string,
  pctStart: number,
  pctSpan: number,
  registerCancel: (rejectFn: (err: Error) => void) => void,
): Promise<{ lines: OcrLine[]; backend: OcrBackend }> {
  const poolCap = getOptimalPoolSize();
  const activeCount = boxes.length <= 6 ? 1 : Math.min(poolCap, Math.ceil(boxes.length / 4));

  // Balance box widths across workers using aspect/width sorting + round-robin assignment
  const indexed = boxes.map((box, idx) => ({
    box,
    idx,
    normW: (box.x1 - box.x0) / Math.max(1, box.y1 - box.y0),
  }));
  indexed.sort((a, b) => a.normW - b.normW);

  const buckets: OcrBBox[][] = Array.from({ length: activeCount }, () => []);
  for (let i = 0; i < indexed.length; i++) {
    buckets[i % activeCount].push(indexed[i].box);
  }

  const chunkProcessed = new Array<number>(activeCount).fill(0);
  const chunkLines: OcrLine[][] = Array.from({ length: activeCount }, () => []);
  let lastStreamAt = 0;

  const updateMergedProgress = (forceLines: boolean) => {
    const doneCount = chunkProcessed.reduce((a, b) => a + b, 0);
    const pct = Math.min(99, pctStart + Math.round((doneCount / boxes.length) * pctSpan));
    setStatus(`${progressPrefix} (${doneCount}/${boxes.length})… (${pct}%)`);

    const now = performance.now();
    if (forceLines || now - lastStreamAt >= 180) {
      lastStreamAt = now;
      const merged = dedupeOverlappingLines([...baseLines, ...chunkLines.flat()]);
      renderOcrLinesSafe(merged);
    }
  };

  await new Promise<void>((resolve, reject) => {
    registerCancel(reject);
    let completed = 0;
    let settled = false;

    for (let wIdx = 0; wIdx < activeCount; wIdx++) {
      const workerBoxes = buckets[wIdx];
      if (workerBoxes.length === 0) {
        completed += 1;
        if (completed === activeCount && !settled) {
          settled = true;
          resolve();
        }
        continue;
      }

      let minY = naturalHeight;
      let maxY = 0;
      for (const b of workerBoxes) {
        if (b.y0 < minY) minY = b.y0;
        if (b.y1 > maxY) maxY = b.y1;
      }
      const sliceY0 = Math.max(0, Math.floor(minY) - 2);
      const sliceY1 = Math.min(naturalHeight, Math.ceil(maxY) + 2);
      const sliceHeight = Math.max(1, sliceY1 - sliceY0);
      const sliceBuffer = rgba.slice(sliceY0 * naturalWidth * 4, sliceY1 * naturalWidth * 4).buffer;

      const worker = getPoolWorker(wIdx);
      worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        if (settled) return;
        const msg = ev.data;
        if (msg.type === 'chunk-progress') {
          chunkProcessed[msg.chunkId] = msg.processed;
          if (msg.lines) {
            chunkLines[msg.chunkId] = msg.lines;
          }
          updateMergedProgress(false);
        } else if (msg.type === 'chunk-done') {
          chunkProcessed[msg.chunkId] = workerBoxes.length;
          chunkLines[msg.chunkId] = msg.lines;
          completed += 1;
          updateMergedProgress(completed === activeCount);
          if (completed === activeCount) {
            settled = true;
            resolve();
          }
        } else if (msg.type === 'error') {
          settled = true;
          reject(new Error(msg.error));
        }
      };

      worker.onerror = (err) => {
        if (settled) return;
        settled = true;
        terminateWorkerPool();
        reject(new Error(err.message || 'OCR Worker crashed'));
      };

      worker.onmessageerror = () => {
        if (settled) return;
        settled = true;
        terminateWorkerPool();
        reject(new Error('OCR Worker message error'));
      };

      const req: WorkerRequest = {
        type: 'rec-chunk',
        chunkId: wIdx,
        rgbaBuffer: sliceBuffer,
        width: naturalWidth,
        sliceHeight,
        sliceY0,
        boxes: workerBoxes,
        language,
        wasmBaseUrl,
        preferWebGpu: false,
      };
      worker.postMessage(req, [sliceBuffer]);
    }
  });

  return {
    lines: dedupeOverlappingLines(chunkLines.flat()),
    backend: 'wasm',
  };
}

async function runOcr(): Promise<boolean> {
  if (!currentBlob || !naturalWidth || !naturalHeight || isOcrRunning) return false;

  clearIdleWorkerTimer();
  isOcrRunning = true;
  pendingLines = null;
  runOcrBtnLabel.textContent = 'Cancel OCR';
  runOcrBtn.disabled = false;
  setStatus('Initializing OCR engine…');

  let cancelled = false;
  let activeReject: ((err: Error) => void) | null = null;
  cancelCurrentOcr = () => {
    cancelled = true;
    terminateWorkerPool();
    activeReject?.(new Error('OCR cancelled.'));
  };

  try {
    // Opportunistically use browser-native TextDetector when available (zero download, zero permissions)
    const nativeLines = await tryBrowserTextDetector(currentBlob);
    if (cancelled) return false;
    if (nativeLines && nativeLines.length > 0) {
      const mergedNative = dedupeOverlappingLines(nativeLines);
      renderOcrLinesSafe(mergedNative);
      hasCompletedOcr = true;
      setHighlightActive(true);
      setStatus(
        `Ready (Browser Native) — drag directly on the screenshot to select text (${mergedNative.length} lines).`,
      );
      return true;
    }

    const language = langSelect.value as OcrLanguageId;
    const priorityYRange = getVisibleImageYRange();

    // Try the shared warm MV3 Offscreen OCR engine first (pre-warmed while dragging Region OCR)
    let offscreenReady = false;
    try {
      const ensured = (await chrome.runtime.sendMessage({
        type: 'ENSURE_OCR_OFFSCREEN',
      })) as { ok?: boolean; offscreenReady?: boolean } | undefined;
      offscreenReady = Boolean(ensured?.ok && ensured.offscreenReady);
    } catch {
      offscreenReady = false;
    }

    if (cancelled) return false;

    if (offscreenReady) {
      const jobId = crypto.randomUUID();
      setStatus('Preparing OCR engine…', 'info', 4);

      const offscreenResult = await new Promise<{
        lines: OcrLine[];
        backend: OcrBackend;
        elapsedMs: number;
      }>((resolve, reject) => {
        const onEvent = (ev: MessageEvent<OffscreenOcrEvent>) => {
          const msg = ev.data;
          if (!msg || msg.jobId !== jobId) return;
          if (msg.type === 'progress') {
            setStatus(msg.phase, 'info', msg.percent);
            if (msg.lines) {
              renderOcrLinesSafe(msg.lines);
              if (msg.lines.length > 0) setHighlightActive(true);
            }
          } else if (msg.type === 'done') {
            ocrChannel.removeEventListener('message', onEvent);
            resolve({ lines: msg.lines, backend: msg.backend, elapsedMs: msg.elapsedMs });
          } else if (msg.type === 'cancelled') {
            ocrChannel.removeEventListener('message', onEvent);
            reject(new Error('OCR cancelled.'));
          } else if (msg.type === 'error') {
            ocrChannel.removeEventListener('message', onEvent);
            reject(new Error(msg.error));
          }
        };

        ocrChannel.addEventListener('message', onEvent);
        cancelCurrentOcr = () => {
          cancelled = true;
          ocrChannel.postMessage({ type: 'cancel', jobId } satisfies OffscreenOcrRequest);
          ocrChannel.removeEventListener('message', onEvent);
          reject(new Error('OCR cancelled.'));
        };

        const req: OffscreenOcrRequest = currentCaptureId
          ? { type: 'run', jobId, captureId: currentCaptureId, language, priorityYRange }
          : { type: 'run', jobId, blob: currentBlob!, language, priorityYRange };
        ocrChannel.postMessage(req);
      });

      if (cancelled) return false;
      const mergedOff = dedupeOverlappingLines(offscreenResult.lines);
      renderOcrLinesSafe(mergedOff);
      hasCompletedOcr = true;
      if (mergedOff.length > 0) {
        setHighlightActive(true);
        setStatus(
          `Ready (${formatBackendLabel(offscreenResult.backend)} · ${offscreenResult.elapsedMs} ms) — drag directly on the screenshot to select text (${mergedOff.length} lines).`,
        );
      } else {
        setHighlightActive(false);
        setStatus(`No text detected (${formatBackendLabel(offscreenResult.backend)}). Try another language pack.`);
      }
      return true;
    }

    const rgba = await extractRgbaFromCurrentImage();
    const wasmBaseUrl = chrome.runtime.getURL('ocr/');
    const primary = getPoolWorker(0);
    const hasWebGpu = await detectWebGpuSupport();

    // Overlap WebGPU recognition session warmup with WASM text detection
    const warmupPromise = hasWebGpu ? startWebGpuWarmup(language, wasmBaseUrl) : null;

    const boxes = await runDetectionStage(
      primary,
      rgba,
      language,
      wasmBaseUrl,
      priorityYRange,
      (rej) => {
        activeReject = rej;
      },
    );

    if (cancelled) return false;

    if (boxes.length === 0) {
      renderOcrLines([]);
      hasCompletedOcr = true;
      setHighlightActive(false);
      setStatus('No text detected. Try another language pack.');
      return true;
    }

    let priorityBoxes = boxes;
    let deferredBoxes: OcrBBox[] = [];
    if (priorityYRange) {
      const visible: OcrBBox[] = [];
      const offscreen: OcrBBox[] = [];
      for (const box of boxes) {
        if (box.y1 >= priorityYRange.y0 && box.y0 <= priorityYRange.y1) {
          visible.push(box);
        } else {
          offscreen.push(box);
        }
      }
      if (visible.length > 0 && offscreen.length > 0) {
        priorityBoxes = visible;
        deferredBoxes = offscreen;
      }
    }

    let useWebGpu = false;
    if (hasWebGpu && (webgpuWarmLang === language || boxes.length > 10)) {
      const warmedBackend = warmupPromise ? await warmupPromise : 'wasm';
      useWebGpu = warmedBackend === 'webgpu';
    }

    if (cancelled) return false;

    const recognizePhase = (
      targetBoxes: OcrBBox[],
      baseLines: OcrLine[],
      prefix: string,
      pctStart: number,
      pctSpan: number,
    ) => {
      if (useWebGpu) {
        return runSingleWorkerRecognition(
          getWebGpuWorker(),
          rgba,
          targetBoxes,
          language,
          wasmBaseUrl,
          true,
          baseLines,
          prefix,
          pctStart,
          pctSpan,
          (rej) => {
            activeReject = rej;
          },
        );
      }
      return runParallelRecognition(
        rgba,
        targetBoxes,
        language,
        wasmBaseUrl,
        baseLines,
        prefix,
        pctStart,
        pctSpan,
        (rej) => {
          activeReject = rej;
        },
      );
    };

    const phase1Span = deferredBoxes.length > 0
      ? Math.max(10, Math.round((priorityBoxes.length / boxes.length) * 39))
      : 39;
    setStatus(`Recognizing text (0/${priorityBoxes.length})… (60%)`);
    const phase1 = await recognizePhase(
      priorityBoxes,
      [],
      'Recognizing text',
      60,
      phase1Span,
    );

    if (cancelled) return false;

    let mergedLines = dedupeOverlappingLines(phase1.lines);
    let finalBackend: OcrBackend = phase1.backend;
    renderOcrLinesSafe(mergedLines);
    if (mergedLines.length > 0) {
      setHighlightActive(true);
    }

    if (deferredBoxes.length > 0) {
      setStatus(
        `Viewport ready (${formatBackendLabel(finalBackend)}) — recognizing ${deferredBoxes.length} off-screen blocks…`,
      );
      const phase2 = await recognizePhase(
        deferredBoxes,
        mergedLines,
        'Recognizing off-screen text',
        60 + phase1Span,
        Math.max(1, 39 - phase1Span),
      );
      if (cancelled) return false;
      finalBackend = phase2.backend;
      mergedLines = dedupeOverlappingLines([...mergedLines, ...phase2.lines]);
      renderOcrLinesSafe(mergedLines);
    }

    hasCompletedOcr = true;
    if (mergedLines.length > 0) {
      setHighlightActive(true);
      setStatus(
        `Ready (${formatBackendLabel(finalBackend)}) — drag directly on the screenshot to select text (${mergedLines.length} lines).`,
      );
    } else {
      setHighlightActive(false);
      setStatus(`No text detected (${formatBackendLabel(finalBackend)}). Try another language pack.`);
    }
    return true;
  } catch (err) {
    if (cancelled) {
      setStatus('OCR cancelled.');
    } else {
      setStatus(err instanceof Error ? err.message : 'OCR failed', 'error');
    }
    return false;
  } finally {
    isOcrRunning = false;
    cancelCurrentOcr = null;
    runOcrBtnLabel.textContent = 'Select Text (OCR)';
    runOcrBtn.disabled = false;
    scheduleIdleWorkerReap();
  }
}

const copiedTimers = new WeakMap<HTMLButtonElement, number>();

function flashButtonCopied(btn: HTMLButtonElement): void {
  const label = btn.querySelector<HTMLElement>('.btn-label, span');
  if (!label) return;
  if (!btn.dataset.origLabel) {
    btn.dataset.origLabel = label.textContent ?? '';
  }
  label.textContent = 'Copied ✓';
  btn.dataset.copied = '1';

  const prevTimer = copiedTimers.get(btn);
  if (prevTimer !== undefined) {
    window.clearTimeout(prevTimer);
  }
  const nextTimer = window.setTimeout(() => {
    copiedTimers.delete(btn);
    if (btn.dataset.origLabel !== undefined) {
      label.textContent = btn.dataset.origLabel;
    }
    delete btn.dataset.copied;
  }, 1500);
  copiedTimers.set(btn, nextTimer);
}

function copyAllDetectedText(sourceBtn?: HTMLButtonElement): void {
  const joined = joinOcrLines(currentLines, { mergeLines: currentMergeLines });
  const { text } = stripZeroWidthChars(joined);
  if (!text) return;
  void copyTextToClipboard(text)
    .then(() => {
      if (sourceBtn) flashButtonCopied(sourceBtn);
      setStatus(`Copied ${text.length} characters of OCR text.`);
    })
    .catch((err: unknown) => {
      setStatus(err instanceof Error ? err.message : 'Unable to copy OCR text.', 'error');
    });
}

copyImageBtn.addEventListener('click', () => {
  if (!currentBlob) return;
  void (async () => {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ [currentBlob.type || 'image/png']: currentBlob }),
      ]);
      flashButtonCopied(copyImageBtn);
      setStatus('Screenshot image copied to clipboard.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Unable to copy image.', 'error');
    }
  })();
});

savePngBtn.addEventListener('click', () => {
  if (!currentObjectUrl) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const a = document.createElement('a');
  a.href = currentObjectUrl;
  a.download = `snapcopy-${stamp}.png`;
  a.click();
  setStatus(`Saved snapcopy-${stamp}.png.`);
});

savePdfBtn.addEventListener('click', () => {
  if (!currentBlob || !naturalWidth || !naturalHeight || isOcrRunning) return;
  savePdfBtn.disabled = true;
  savePdfBtnLabel.textContent = 'Saving PDF…';
  void (async () => {
    try {
      if (!hasCompletedOcr && currentLines.length === 0) {
        setStatus('Running OCR before saving searchable PDF…');
        const ok = await runOcr();
        if (!ok) return;
      }
      const pdfBlob = await buildSearchablePdfBlob(currentBlob!, currentLines, currentTitle);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const url = URL.createObjectURL(pdfBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `snapcopy-${stamp}.pdf`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      if (currentLines.length > 0) {
        setStatus(`Saved searchable PDF snapcopy-${stamp}.pdf (${currentLines.length} selectable lines).`);
      } else {
        setStatus(`Saved snapcopy-${stamp}.pdf (no text detected).`);
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Unable to save PDF.', 'error');
    } finally {
      savePdfBtnLabel.textContent = 'Save PDF';
      savePdfBtn.disabled = !currentBlob;
    }
  })();
});

googleSearchBtn.addEventListener('click', () => {
  if (!currentBlob || !naturalWidth || !naturalHeight) return;
  const engine = currentSearchEngine;
  const spec = getImageSearchEngineSpec(engine);
  googleSearchBtn.disabled = true;
  googleSearchBtnLabel.textContent = 'Searching…';
  void (async () => {
    try {
      const prepared = await prepareImageForSearch(currentBlob, naturalWidth, naturalHeight, engine);
      submitImageToSearchEngine(engine, prepared, navigator.language);
      setStatus(`Opened ${spec.name} search in a new tab.`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : `Unable to start ${spec.name} search.`, 'error');
    } finally {
      googleSearchBtnLabel.textContent = getImageSearchEngineSpec(currentSearchEngine).buttonLabel;
      googleSearchBtn.disabled = !currentBlob;
    }
  })();
});

langSelect.addEventListener('change', () => {
  void saveOcrLanguage(langSelect.value as OcrLanguageId);
  if (hasCompletedOcr && currentBlob && !isOcrRunning) {
    void runOcr();
  }
});

recentSelect.addEventListener('change', () => {
  const nextId = recentSelect.value;
  if (!nextId || nextId === currentCaptureId) return;
  void (async () => {
    try {
      const record = await getCapture(nextId);
      if (!record) {
        setStatus('Selected capture has expired.', 'error');
        void refreshRecentCaptures();
        return;
      }
      currentCaptureId = nextId;
      await loadImageBlob(record.blob, record.title);
      setStatus(`Loaded ${record.title}.`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Unable to load capture.', 'error');
    }
  })();
});

textPanelBtn.addEventListener('click', () => {
  setTextDrawerOpen(textDrawer.hidden);
});

drawerCloseBtn.addEventListener('click', () => {
  setTextDrawerOpen(false);
});

drawerCopyBtn.addEventListener('click', () => {
  const text = ocrTextEditor.value;
  if (!text) return;
  void copyTextToClipboard(text)
    .then(() => {
      flashButtonCopied(drawerCopyBtn);
      setStatus(`Copied ${text.length} characters from text panel.`);
    })
    .catch((err: unknown) => {
      setStatus(err instanceof Error ? err.message : 'Unable to copy text.', 'error');
    });
});

runOcrBtn.addEventListener('click', () => {
  if (isOcrRunning) {
    cancelCurrentOcr?.();
    return;
  }
  void runOcr();
});

copyTextBtn.addEventListener('click', () => copyAllDetectedText(copyTextBtn));
copyAllFab.addEventListener('click', () => copyAllDetectedText(copyAllFab));

showBoxesToggle.addEventListener('change', () => {
  setHighlightActive(showBoxesToggle.checked);
});

liveTextFab.addEventListener('click', () => {
  setHighlightActive(!showBoxesToggle.checked);
});

zoomFitBtn.addEventListener('click', () => {
  zoomMode = 'fit';
  applyZoom();
});

zoom100Btn.addEventListener('click', () => {
  zoomMode = 'scale';
  zoomScale = 1;
  applyZoom();
});

zoomInBtn.addEventListener('click', () => {
  zoomMode = 'scale';
  zoomScale = Math.min(4, Number((zoomScale + 0.25).toFixed(2)));
  applyZoom();
});

zoomOutBtn.addEventListener('click', () => {
  zoomMode = 'scale';
  zoomScale = Math.max(0.25, Number((zoomScale - 0.25).toFixed(2)));
  applyZoom();
});

clearModelsBtn.addEventListener('click', () => {
  clearIdleWorkerTimer();
  ocrChannel.postMessage({ type: 'clear-models' } satisfies OffscreenOcrRequest);
  if (isOcrRunning) {
    cancelCurrentOcr?.();
  } else {
    terminateWorkerPool();
  }
  void clearCachedModels()
    .then(() => {
      setStatus('Cleared locally cached OCR models from IndexedDB.');
    })
    .catch((err: unknown) => {
      setStatus(err instanceof Error ? err.message : 'Failed to clear cached OCR models.', 'error');
    });
});

window.addEventListener('resize', () => {
  if (zoomMode === 'fit') applyZoom();
});

let spaceHeld = false;
let panState: { startX: number; startY: number; scrollLeft: number; scrollTop: number } | null = null;

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(
    el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.isContentEditable),
  );
}

document.addEventListener('keydown', (ev) => {
  if (ev.code === 'Space' && !isEditableTarget(ev.target) && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    if (!spaceHeld) {
      spaceHeld = true;
      canvasArea.dataset.panReady = '1';
    }
    ev.preventDefault();
  }
});

document.addEventListener('keyup', (ev) => {
  if (ev.code === 'Space') {
    spaceHeld = false;
    delete canvasArea.dataset.panReady;
  }
});

window.addEventListener('blur', () => {
  spaceHeld = false;
  panState = null;
  delete canvasArea.dataset.panReady;
  delete canvasArea.dataset.panning;
});

canvasArea.addEventListener('mousedown', (ev) => {
  if (ev.button === 1 || (ev.button === 0 && spaceHeld)) {
    ev.preventDefault();
    panState = {
      startX: ev.clientX,
      startY: ev.clientY,
      scrollLeft: canvasArea.scrollLeft,
      scrollTop: canvasArea.scrollTop,
    };
    canvasArea.dataset.panning = '1';
  }
});

window.addEventListener('mousemove', (ev) => {
  if (!panState) return;
  canvasArea.scrollLeft = panState.scrollLeft - (ev.clientX - panState.startX);
  canvasArea.scrollTop = panState.scrollTop - (ev.clientY - panState.startY);
});

window.addEventListener('mouseup', () => {
  if (!panState) return;
  panState = null;
  delete canvasArea.dataset.panning;
});

document.addEventListener('keydown', (ev) => {
  if (!(ev.ctrlKey || ev.metaKey) || !naturalWidth) return;
  const target = ev.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
  ) {
    return;
  }

  if (ev.key === '=' || ev.key === '+') {
    ev.preventDefault();
    zoomMode = 'scale';
    zoomScale = Math.min(4, Number((zoomScale + 0.25).toFixed(2)));
    applyZoom();
  } else if (ev.key === '-' || ev.key === '_') {
    ev.preventDefault();
    zoomMode = 'scale';
    zoomScale = Math.max(0.25, Number((zoomScale - 0.25).toFixed(2)));
    applyZoom();
  } else if (ev.key === '0') {
    ev.preventDefault();
    zoomMode = 'scale';
    zoomScale = 1;
    applyZoom();
  }
});

canvasArea.addEventListener(
  'wheel',
  (ev) => {
    if (!(ev.ctrlKey || ev.metaKey) || !naturalWidth) return;
    ev.preventDefault();
    const step = ev.deltaY < 0 ? 0.15 : -0.15;
    zoomMode = 'scale';
    zoomScale = Math.max(0.25, Math.min(4, Number((zoomScale + step).toFixed(2))));
    applyZoom();
  },
  { passive: false },
);

document.addEventListener('selectionchange', () => {
  flushPendingLinesIfSafe();
});

function extractSelectedOcrText(): string | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!textLayer.contains(range.commonAncestorContainer)) return null;

  const blockTexts: string[] = [];
  const blocks = textLayer.querySelectorAll<HTMLDivElement>('.ocr-block');
  for (const block of blocks) {
    const entries: Array<{ line?: OcrLine; text: string }> = [];
    const lines = block.querySelectorAll<HTMLDivElement>('.ocr-line');
    for (const lineEl of lines) {
      if (!range.intersectsNode(lineEl)) continue;
      const sub = document.createRange();
      sub.selectNodeContents(lineEl);
      if (range.startContainer === lineEl || lineEl.contains(range.startContainer)) {
        sub.setStart(range.startContainer, range.startOffset);
      }
      if (range.endContainer === lineEl || lineEl.contains(range.endContainer)) {
        sub.setEnd(range.endContainer, range.endOffset);
      }
      const piece = sub.toString();
      if (piece.length > 0) {
        entries.push({ line: lineElementMap.get(lineEl), text: piece });
      }
    }
    if (entries.length > 0) {
      if (currentMergeLines && entries.every((entry) => Boolean(entry.line))) {
        blockTexts.push(
          joinBlockLines(
            entries.map((entry) => ({ ...entry.line!, text: entry.text })),
            { mergeLines: true },
          ),
        );
      } else {
        blockTexts.push(entries.map((entry) => entry.text).join('\n'));
      }
    }
  }

  if (blockTexts.length === 0) return null;
  const { text } = stripZeroWidthChars(blockTexts.join('\n\n'));
  return text || null;
}

document.addEventListener('copy', (ev) => {
  const selected = extractSelectedOcrText();
  if (selected && ev.clipboardData) {
    ev.clipboardData.setData('text/plain', selected);
    ev.preventDefault();
  }
});

document.addEventListener('paste', (ev) => {
  const items = ev.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) {
        currentCaptureId = null;
        void loadImageBlob(file, 'Pasted image').catch((err: unknown) => {
          setStatus(err instanceof Error ? err.message : 'Failed to load pasted image.', 'error');
        });
        break;
      }
    }
  }
});

canvasArea.addEventListener('dragover', (ev) => {
  ev.preventDefault();
  canvasArea.dataset.dragging = '1';
});

canvasArea.addEventListener('dragleave', (ev) => {
  if (ev.target === canvasArea) {
    delete canvasArea.dataset.dragging;
  }
});

canvasArea.addEventListener('drop', (ev) => {
  ev.preventDefault();
  delete canvasArea.dataset.dragging;
  const file = ev.dataTransfer?.files?.[0];
  if (file && file.type.startsWith('image/')) {
    currentCaptureId = null;
    void loadImageBlob(file, file.name).catch((err: unknown) => {
      setStatus(err instanceof Error ? err.message : 'Failed to load dropped image.', 'error');
    });
  }
});

window.__snapcopyRenderOcrLines = (lines: OcrLine[]) => {
  renderOcrLines(lines);
  setStatus(`Loaded ${lines.length} OCR text regions.`);
};

window.__snapcopyPingOcrWorker = () =>
  new Promise((resolve, reject) => {
    const worker = getPoolWorker(0);
    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      if (ev.data.type === 'pong') {
        resolve({
          ok: true,
          backend: ev.data.backend,
          webgpuAvailable: ev.data.webgpuAvailable,
          maxPoolCeilShape: ev.data.maxPoolCeilShape,
        });
      } else if (ev.data.type === 'error') {
        reject(new Error(ev.data.error));
      }
    };
    worker.onerror = (err) => {
      terminateWorkerPool();
      reject(new Error(err.message || 'Worker error'));
    };
    worker.postMessage({
      type: 'ping',
      wasmBaseUrl: chrome.runtime.getURL('ocr/'),
    } satisfies WorkerRequest);
  });

function populateViewerSearchEngines(): void {
  viewerSearchEngineSelect.replaceChildren();
  for (const spec of IMAGE_SEARCH_ENGINES) {
    const opt = document.createElement('option');
    opt.value = spec.id;
    opt.textContent = spec.name;
    viewerSearchEngineSelect.appendChild(opt);
  }
}

function applySearchEngineUi(engine: ImageSearchEngineId): void {
  currentSearchEngine = engine;
  const spec = getImageSearchEngineSpec(engine);
  viewerSearchEngineSelect.value = engine;
  if (!googleSearchBtn.disabled || googleSearchBtnLabel.textContent !== 'Searching…') {
    googleSearchBtnLabel.textContent = spec.buttonLabel;
  }
  googleSearchBtn.title = `Search this image on ${spec.name} (uploads image to ${spec.shortHost})`;
}

function setOptionsPopoverOpen(open: boolean): void {
  optionsPopover.hidden = !open;
  optionsMenuBtn.setAttribute('aria-expanded', String(open));
}

async function sendRuntimeMessage(message: ExtensionMessage): Promise<ExtensionResponse> {
  try {
    const res = (await chrome.runtime.sendMessage(message)) as ExtensionResponse | undefined;
    if (!res) {
      return { ok: false, error: 'Extension background service worker did not respond.' };
    }
    return res;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to communicate with SnapCopy service worker.',
    };
  }
}

function renderViewerFeatureOptions(config: FeatureConfig): void {
  currentFeatureConfig = { ...config };
  let enabled = 0;
  for (const checkbox of viewerFeatureCheckboxes) {
    const key = checkbox.dataset.viewerFeature as keyof FeatureConfig | undefined;
    if (!key) continue;
    const val = Boolean(config[key]);
    checkbox.checked = val;
    if (val) enabled += 1;
  }
  viewerFeaturesCount.textContent = `${enabled}/${viewerFeatureCheckboxes.length}`;
}

function renderViewerSavedSites(rules: SiteRule[]): void {
  currentSiteRules = [...rules];
  viewerSavedCount.textContent = String(rules.length);
  viewerSavedList.replaceChildren();
  viewerSavedEmpty.hidden = rules.length > 0;

  for (const rule of rules) {
    const li = document.createElement('li');
    li.className = 'saved-item';

    const hostSpan = document.createElement('span');
    hostSpan.className = 'saved-host';
    hostSpan.textContent = rule.host;
    hostSpan.title = rule.origin;

    const actions = document.createElement('div');
    actions.className = 'saved-actions';

    const modeBtn = document.createElement('button');
    modeBtn.type = 'button';
    modeBtn.className = 'mini-btn';
    modeBtn.dataset.mode = rule.mode;
    modeBtn.textContent = rule.mode === 'force' ? 'Force' : 'Std';
    modeBtn.title = `Switch ${rule.host} between Standard and Force`;
    modeBtn.addEventListener('click', () => {
      const nextMode: ActiveUnlockMode = rule.mode === 'standard' ? 'force' : 'standard';
      void sendRuntimeMessage({
        type: 'SAVE_SITE_RULE',
        origin: rule.origin,
        host: rule.host,
        pattern: rule.pattern,
        mode: nextMode,
        wildcard: Boolean(rule.wildcard),
      }).then((res) => {
        if (!res.ok) {
          setStatus(res.error, 'error');
          return;
        }
        if ('siteRules' in res) {
          renderViewerSavedSites(res.siteRules);
        }
      });
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'mini-btn';
    removeBtn.textContent = '×';
    removeBtn.setAttribute('aria-label', `Remove ${rule.host}`);
    removeBtn.addEventListener('click', () => {
      void sendRuntimeMessage({
        type: 'REMOVE_SITE_RULE',
        origin: rule.origin,
        pattern: rule.pattern,
      }).then((res) => {
        if (!res.ok) {
          setStatus(res.error, 'error');
          return;
        }
        if ('siteRules' in res) {
          renderViewerSavedSites(res.siteRules);
        }
      });
    });

    actions.append(modeBtn, removeBtn);
    li.append(hostSpan, actions);
    viewerSavedList.appendChild(li);
  }
}

optionsMenuBtn.addEventListener('click', (ev) => {
  ev.stopPropagation();
  setOptionsPopoverOpen(optionsPopover.hidden);
});

document.addEventListener('click', (ev) => {
  if (optionsPopover.hidden) return;
  const target = ev.target as Node | null;
  if (target && optionsMenuWrap.contains(target)) return;
  setOptionsPopoverOpen(false);
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !optionsPopover.hidden) {
    setOptionsPopoverOpen(false);
    optionsMenuBtn.focus();
  }
});

function applyMergeLinesUi(mergeLines: boolean): void {
  currentMergeLines = mergeLines;
  mergeLinesToggle.checked = mergeLines;
  viewerMergeLinesToggle.checked = mergeLines;
  if (currentLines.length > 0) {
    syncTextDrawer(currentLines);
  }
}

function handleMergeLinesChange(next: boolean): void {
  applyMergeLinesUi(next);
  void saveOcrMergeLines(next);
  setStatus(
    next ? 'Merging wrapped OCR lines into paragraphs.' : 'Preserving exact OCR line breaks.',
  );
}

mergeLinesToggle.addEventListener('change', () => {
  handleMergeLinesChange(mergeLinesToggle.checked);
});

viewerMergeLinesToggle.addEventListener('change', () => {
  handleMergeLinesChange(viewerMergeLinesToggle.checked);
});

viewerSearchEngineSelect.addEventListener('change', () => {
  const next = viewerSearchEngineSelect.value;
  if (!isImageSearchEngineId(next)) return;
  applySearchEngineUi(next);
  void saveImageSearchEngine(next);
  setStatus(`Image search engine set to ${getImageSearchEngineSpec(next).name}.`);
});

for (const checkbox of viewerFeatureCheckboxes) {
  checkbox.addEventListener('change', () => {
    const key = checkbox.dataset.viewerFeature as keyof FeatureConfig | undefined;
    if (!key) return;
    void sendRuntimeMessage({
      type: 'UPDATE_FEATURE_CONFIG',
      patch: { [key]: checkbox.checked },
    }).then((res) => {
      if (!res.ok) {
        setStatus(res.error, 'error');
        renderViewerFeatureOptions(currentFeatureConfig);
        return;
      }
      renderViewerFeatureOptions({ ...currentFeatureConfig, [key]: checkbox.checked });
    });
  });
}

viewerExportRulesBtn.addEventListener('click', () => {
  const json = serializeRulesExport(
    currentFeatureConfig,
    currentSiteRules,
    currentSearchEngine,
    currentMergeLines,
  );
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'snapcopy-rules.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
});

viewerImportRulesBtn.addEventListener('click', () => {
  viewerImportFileInput.value = '';
  viewerImportFileInput.click();
});

viewerImportFileInput.addEventListener('change', () => {
  const file = viewerImportFileInput.files?.[0];
  if (!file) return;
  viewerImportStatus.hidden = true;

  void (async () => {
    try {
      const rawText = await file.text();
      const parsed = parseRulesImport(rawText);
      const origins = parsed.siteRules.map((r) => r.pattern);
      if (origins.length > 0) {
        try {
          await chrome.permissions.request({ origins });
        } catch {
          // Proceed so featureConfig, engine, and already-permitted rules still import
        }
      }
      const res = await sendRuntimeMessage({
        type: 'IMPORT_RULES',
        featureConfig: parsed.featureConfig,
        siteRules: parsed.siteRules,
        ...(parsed.imageSearchEngine ? { imageSearchEngine: parsed.imageSearchEngine } : {}),
        ...(typeof parsed.ocrMergeLines === 'boolean'
          ? { ocrMergeLines: parsed.ocrMergeLines }
          : {}),
      });
      if (!res.ok) {
        setStatus(res.error, 'error');
        return;
      }
      if (parsed.imageSearchEngine) {
        applySearchEngineUi(parsed.imageSearchEngine);
      }
      if (typeof parsed.ocrMergeLines === 'boolean') {
        applyMergeLinesUi(parsed.ocrMergeLines);
      }
      if ('siteRules' in res) {
        renderViewerSavedSites(res.siteRules);
        viewerImportStatus.textContent = `Imported ${res.siteRules.length} saved sites and settings.`;
        viewerImportStatus.hidden = false;
      }
      const refreshedConfig = await getFeatureConfig();
      renderViewerFeatureOptions(refreshedConfig);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Failed to import rules.', 'error');
    }
  })();
});

themeToggleBtn.addEventListener('click', () => {
  const next: ThemeMode = currentTheme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  void saveTheme(next);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (THEME_MODE_KEY in changes) {
    const next = changes[THEME_MODE_KEY].newValue;
    if (next === 'light' || next === 'dark') {
      applyTheme(next);
    }
  }
  if (IMAGE_SEARCH_ENGINE_KEY in changes) {
    const next = changes[IMAGE_SEARCH_ENGINE_KEY].newValue;
    applySearchEngineUi(isImageSearchEngineId(next) ? next : DEFAULT_IMAGE_SEARCH_ENGINE);
  }
  if (OCR_MERGE_LINES_KEY in changes) {
    const next = changes[OCR_MERGE_LINES_KEY].newValue;
    applyMergeLinesUi(typeof next === 'boolean' ? next : DEFAULT_OCR_MERGE_LINES);
  }
  if (FEATURE_CONFIG_KEY in changes) {
    void getFeatureConfig().then(renderViewerFeatureOptions).catch(() => {});
  }
  if (SITE_RULES_KEY in changes) {
    void getSiteRules().then(renderViewerSavedSites).catch(() => {});
  }
});

async function init(): Promise<void> {
  applyTheme(currentTheme);
  watchDevicePixelRatio();
  populateLanguages();
  populateViewerSearchEngines();
  applySearchEngineUi(currentSearchEngine);
  applyMergeLinesUi(currentMergeLines);
  try {
    const [
      savedLang,
      savedTheme,
      savedEngine,
      savedMergeLines,
      savedFeatureConfig,
      savedSiteRules,
    ] = await Promise.all([
      getSavedOcrLanguage(),
      getSavedTheme(),
      getSavedImageSearchEngine(),
      getSavedOcrMergeLines(),
      getFeatureConfig(),
      getSiteRules(),
    ]);
    if (savedLang) {
      langSelect.value = savedLang;
    }
    if (savedTheme) {
      applyTheme(savedTheme);
    }
    applySearchEngineUi(savedEngine);
    applyMergeLinesUi(savedMergeLines);
    renderViewerFeatureOptions(savedFeatureConfig);
    renderViewerSavedSites(savedSiteRules);
  } catch {
    // Ignore storage read failure and keep default settings
  }

  const params = new URLSearchParams(window.location.search);
  const id = params.get('id');
  const autoOcrParam = params.get('autoOcr') === '1';
  const autoGoogleSearch = params.get('googleSearch') === '1';
  if (!id) {
    metaBadge.textContent = 'Ready';
    emptyState.hidden = false;
    return;
  }

  if (autoGoogleSearch) {
    window.location.replace(chrome.runtime.getURL(`lens.html?id=${encodeURIComponent(id)}`));
    return;
  }

  try {
    const record = await getCapture(id);
    if (!record) {
      metaBadge.textContent = 'Expired';
      emptyState.hidden = false;
      setStatus('Capture not found or expired from temporary storage.', 'error');
      return;
    }
    currentCaptureId = id;
    await loadImageBlob(record.blob, record.title);
    if (record.autoOcr || autoOcrParam) {
      void runOcr();
    }
  } catch (err) {
    setStatus(err instanceof Error ? err.message : 'Failed to load capture.', 'error');
  }
}

void init();
