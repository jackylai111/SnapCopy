import type { FullPageHelperApi } from '../capture/entries/fullpage-scroll';
import {
  type CapturedSlice,
  clampElementRectToViewport,
  computeScrollOffsets,
  cropDataUrlToBlob,
  MAX_CANVAS_HEIGHT_PX,
  stitchSlicesToBlob,
} from '../capture/stitch';
import { inferDefaultOcrLanguage } from '../ocr/models';
import { buildImageSearchUrlByUrl, getImageSearchEngineSpec } from '../viewer/image-search';
import { saveCapture } from '../shared/capture-db';
import {
  SNAPCOPY_SCRIPT_ID_PREFIX,
  cssScriptIdForOrigin,
  getWildcardOption,
  jsScriptIdForOrigin,
  matchesSiteRule,
  parseSupportedUrl,
} from '../shared/origins';
import { platform } from '../shared/platform';
import {
  clearTabModeState,
  getFeatureConfig,
  getSavedImageSearchEngine,
  getSavedOcrLanguage,
  getSiteRules,
  getTabMode,
  IMAGE_SEARCH_ENGINE_KEY,
  isImageSearchEngineId,
  pruneSiteRules,
  removeSiteRule,
  saveFeatureConfig,
  saveImageSearchEngine,
  saveManySiteRules,
  saveOcrMergeLines,
  saveSiteRule,
  setTabModeState,
} from '../shared/storage';
import {
  type SnapCopyStats,
  type CaptureRect,
  EMPTY_STATS,
  type ExtensionMessage,
  type ExtensionResponse,
  type FeatureConfig,
  type ImageSearchEngineId,
  type OcrLanguageId,
  type SiteRule,
  type TabStatus,
  type UnlockMode,
} from '../shared/types';

const CONTEXT_MENU_ROOT_ID = 'snapcopy-root';
const CONTEXT_MENU_COPY_ID = 'snapcopy-clean-copy';
const CONTEXT_MENU_SEP_SELECTION_ID = 'snapcopy-sep-selection';
const CONTEXT_MENU_GOOGLE_IMAGE_ID = 'snapcopy-google-search-image';
const CONTEXT_MENU_OCR_IMAGE_ID = 'snapcopy-ocr-image';
const CONTEXT_MENU_SEP_IMAGE_ID = 'snapcopy-sep-image';
const CONTEXT_MENU_MODE_OFF_ID = 'snapcopy-mode-off';
const CONTEXT_MENU_MODE_STANDARD_ID = 'snapcopy-mode-standard';
const CONTEXT_MENU_MODE_FORCE_ID = 'snapcopy-mode-force';
const CONTEXT_MENU_SEP_TOOLS_ID = 'snapcopy-sep-tools';
const CONTEXT_MENU_PICK_ID = 'snapcopy-pick-element';
const CONTEXT_MENU_CAPTURE_ELEMENT_ID = 'snapcopy-capture-element';
const CONTEXT_MENU_CAPTURE_REGION_ID = 'snapcopy-capture-region';
const CONTEXT_MENU_CAPTURE_VISIBLE_ID = 'snapcopy-capture-visible';
const CONTEXT_MENU_CAPTURE_FULLPAGE_ID = 'snapcopy-capture-fullpage';

const WEB_CONTEXTS: NonNullable<chrome.contextMenus.CreateProperties['contexts']> = [
  'page',
  'selection',
  'image',
  'link',
  'editable',
  'frame',
  'video',
  'audio',
];
const WEB_DOCUMENT_PATTERNS = ['http://*/*', 'https://*/*'];

const MODE_TO_MENU_ID: Record<UnlockMode, string> = {
  off: CONTEXT_MENU_MODE_OFF_ID,
  standard: CONTEXT_MENU_MODE_STANDARD_ID,
  force: CONTEXT_MENU_MODE_FORCE_ID,
};

const MENU_ID_TO_MODE: Record<string, UnlockMode> = {
  [CONTEXT_MENU_MODE_OFF_ID]: 'off',
  [CONTEXT_MENU_MODE_STANDARD_ID]: 'standard',
  [CONTEXT_MENU_MODE_FORCE_ID]: 'force',
};
const UNLOCK_CSS_FILE = 'engine/unlock.css';
const SCRIPT_FILES = {
  runtime: 'engine/runtime.js',
  autoStandard: 'engine/auto-standard.js',
  autoForce: 'engine/auto-force.js',
  picker: 'engine/picker.js',
  cleanCopy: 'engine/clean-copy.js',
  regionSnip: 'engine/region-snip.js',
  elementCapture: 'engine/element-capture.js',
  fullpageScroll: 'engine/fullpage-scroll.js',
} as const;

const CAPTURE_MIN_INTERVAL_MS = 550;

type MainApi = {
  apply: (mode: 'standard' | 'force', cfg: FeatureConfig) => void;
  updateConfig: (cfg: FeatureConfig) => void;
  disable: () => void;
  getStats: () => SnapCopyStats;
  showToast: (msg: string, variant?: 'info' | 'success' | 'warn') => void;
};

let syncQueue: Promise<SiteRule[]> = Promise.resolve([]);
let lastGlobalCaptureTime = 0;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function safeCaptureVisibleTab(windowId: number): Promise<string> {
  const elapsed = Date.now() - lastGlobalCaptureTime;
  if (lastGlobalCaptureTime > 0 && elapsed < CAPTURE_MIN_INTERVAL_MS) {
    await delay(CAPTURE_MIN_INTERVAL_MS - elapsed);
  }
  const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
  lastGlobalCaptureTime = Date.now();
  return dataUrl;
}

async function ensureTabActive(tab: chrome.tabs.Tab): Promise<void> {
  if (!tab.active && typeof tab.id === 'number') {
    await chrome.tabs.update(tab.id, { active: true });
    await delay(100);
  }
}

async function updateBadge(tabId: number, mode: UnlockMode): Promise<void> {
  if (mode === 'standard') {
    await platform.action.setBadgeText(tabId, 'ON');
    await platform.action.setBadgeBackgroundColor(tabId, '#0f766e');
    await platform.action.setBadgeTextColor(tabId, '#ffffff');
  } else if (mode === 'force') {
    await platform.action.setBadgeText(tabId, 'F');
    await platform.action.setBadgeBackgroundColor(tabId, '#d97706');
    await platform.action.setBadgeTextColor(tabId, '#ffffff');
  } else {
    await platform.action.setBadgeText(tabId, '');
  }
}

async function syncTabCss(tabId: number, enabled: boolean): Promise<void> {
  try {
    await platform.scripting.removeCSS(tabId, [UNLOCK_CSS_FILE], true);
  } catch {
    // Ignore if CSS wasn't present
  }
  if (enabled) {
    await platform.scripting.insertCSS(tabId, [UNLOCK_CSS_FILE], true);
  }
}

async function ensureRuntime(tabId: number, allFrames = true): Promise<void> {
  await platform.scripting.executeMainFiles(tabId, [SCRIPT_FILES.runtime], allFrames);
}

async function pushConfigToTab(
  tabId: number,
  featureConfig: FeatureConfig,
  syncCss = true,
): Promise<void> {
  if (syncCss) {
    await syncTabCss(tabId, featureConfig.selection);
  }
  await ensureRuntime(tabId, true);
  await platform.scripting.executeMainFunc(
    tabId,
    (cfg: FeatureConfig) => {
      const api = (window as unknown as Record<symbol, MainApi | undefined>)[
        Symbol.for('__snapcopy_api__')
      ];
      api?.updateConfig(cfg);
    },
    [featureConfig],
    true,
  );
}

async function showTabToast(
  tabId: number,
  message: string,
  variant: 'info' | 'success' | 'warn' = 'info',
): Promise<void> {
  try {
    await ensureRuntime(tabId, false);
    await platform.scripting.executeMainFunc(
      tabId,
      (msg: string, v: 'info' | 'success' | 'warn') => {
        const api = (window as unknown as Record<symbol, MainApi | undefined>)[
          Symbol.for('__snapcopy_api__')
        ];
        api?.showToast(msg, v);
      },
      [message, variant],
      false,
    );
  } catch {
    // Ignore toast errors on unsupported frames
  }
}

async function collectTabStats(tabId: number): Promise<SnapCopyStats> {
  const total: SnapCopyStats = { ...EMPTY_STATS };
  try {
    const results = await platform.scripting.executeMainFunc(
      tabId,
      () => {
        const api = (window as unknown as Record<symbol, MainApi | undefined>)[
          Symbol.for('__snapcopy_api__')
        ];
        return api ? api.getStats() : null;
      },
      [],
      true,
    );
    for (const entry of results) {
      const stats = entry.result;
      if (!stats) continue;
      total.eventsIntercepted += stats.eventsIntercepted;
      total.watermarksStripped += stats.watermarksStripped;
      total.overlaysNeutralized += stats.overlaysNeutralized;
      total.shadowRootsUnlocked += stats.shadowRootsUnlocked;
      total.inlineHandlersCleared += stats.inlineHandlersCleared;
    }
  } catch {
    return total;
  }
  return total;
}

async function dismissTabOverlays(tabId: number, waitForRepaint = false): Promise<void> {
  const [pickerRes, snipRes] = await Promise.all([
    chrome.scripting
      .executeScript({
        target: { tabId, allFrames: false },
        world: 'MAIN',
        func: () => {
          const cancel = (
            window as unknown as Record<symbol, (() => void) | undefined>
          )[Symbol.for('__snapcopy_picker_cancel__')];
          if (cancel) {
            cancel();
            return true;
          }
          return false;
        },
      })
      .catch(() => null),
    chrome.scripting
      .executeScript({
        target: { tabId, allFrames: false },
        world: 'ISOLATED',
        func: () => {
          const w = window as unknown as Record<symbol, (() => void) | undefined>;
          let cancelled = false;
          for (const key of [
            Symbol.for('__snapcopy_snip_cancel__'),
            Symbol.for('__snapcopy_element_capture_cancel__'),
          ]) {
            const cancel = w[key];
            if (cancel) {
              cancel();
              cancelled = true;
            }
          }
          return cancelled;
        },
      })
      .catch(() => null),
  ]);

  const dismissed =
    Boolean(pickerRes?.[0]?.result) || Boolean(snipRes?.[0]?.result);

  if (waitForRepaint && dismissed) {
    await chrome.scripting
      .executeScript({
        target: { tabId, allFrames: false },
        world: 'ISOLATED',
        func: () =>
          new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
              if (!done) {
                done = true;
                resolve();
              }
            };
            setTimeout(finish, 80);
            requestAnimationFrame(() => requestAnimationFrame(finish));
          }),
      })
      .catch(() => {});
  }
}

async function applyTabMode(tabId: number, mode: UnlockMode): Promise<TabStatus> {
  const tab = await platform.tabs.get(tabId);
  const parsed = parseSupportedUrl(tab.url);
  if (!parsed) {
    throw new Error('SnapCopy cannot run on this browser page.');
  }

  await dismissTabOverlays(tabId, false);
  const featureConfig = await getFeatureConfig();

  if (mode === 'off') {
    try {
      await platform.scripting.executeMainFunc(
        tabId,
        () => {
          const api = (window as unknown as Record<symbol, MainApi | undefined>)[
            Symbol.for('__snapcopy_api__')
          ];
          api?.disable();
        },
        [],
        true,
      );
    } catch {
      // Tab may not have been injected or frame may be unavailable
    }
    await syncTabCss(tabId, false);
    await clearTabModeState(tabId);
    await updateBadge(tabId, 'off');
  } else {
    await syncTabCss(tabId, featureConfig.selection);
    await ensureRuntime(tabId, true);
    await platform.scripting.executeMainFunc(
      tabId,
      (m: 'standard' | 'force', cfg: FeatureConfig) => {
        const api = (window as unknown as Record<symbol, MainApi | undefined>)[
          Symbol.for('__snapcopy_api__')
        ];
        api?.apply(m, cfg);
      },
      [mode, featureConfig],
      true,
    );
    await setTabModeState(tabId, mode);
    await updateBadge(tabId, mode);
  }

  if (tab.active) {
    syncContextMenuMode(mode);
  }

  return buildTabStatus(tabId);
}

async function startElementPickerFlow(tabId: number): Promise<void> {
  const tab = await platform.tabs.get(tabId);
  if (!parseSupportedUrl(tab.url)) {
    throw new Error('Element picker cannot run on this browser page.');
  }
  await dismissTabOverlays(tabId, false);
  const featureConfig = await getFeatureConfig();
  await platform.scripting.executeMainFiles(tabId, [SCRIPT_FILES.picker], false);
  await platform.scripting.executeMainFunc(
    tabId,
    (cfg: FeatureConfig) => {
      const start = (
        window as unknown as Record<symbol, ((c: FeatureConfig) => void) | undefined>
      )[Symbol.for('__snapcopy_picker__')];
      start?.(cfg);
    },
    [featureConfig],
    false,
  );
}

async function openCaptureViewer(
  blob: Blob,
  width: number,
  height: number,
  tab: chrome.tabs.Tab,
  options?: { autoOcr?: boolean },
): Promise<string> {
  const id = crypto.randomUUID();
  const autoOcr = Boolean(options?.autoOcr);
  await saveCapture({
    id,
    blob,
    width,
    height,
    title: tab.title ?? 'Screenshot',
    sourceUrl: tab.url ?? '',
    createdAt: Date.now(),
    autoOcr,
  });
  const suffix = autoOcr ? '&autoOcr=1' : '';
  await chrome.tabs.create({
    url: chrome.runtime.getURL(`viewer.html?id=${id}${suffix}`),
  });
  return id;
}

async function captureVisibleTabFlow(tabId: number): Promise<string> {
  const tab = await platform.tabs.get(tabId);
  if (!parseSupportedUrl(tab.url)) {
    throw new Error('Cannot capture screenshots on this browser page.');
  }
  await ensureTabActive(tab);
  await dismissTabOverlays(tabId, true);
  prewarmOffscreenOcr();
  const dataUrl = await safeCaptureVisibleTab(tab.windowId);
  const response = await fetch(dataUrl);
  const blob = await response.blob();
  const bitmap = await createImageBitmap(blob);
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close();
  return openCaptureViewer(blob, width, height, tab);
}

let creatingOffscreenPromise: Promise<void> | null = null;

async function ensureOcrOffscreen(prewarmLanguage?: OcrLanguageId): Promise<boolean> {
  if (typeof chrome.offscreen?.createDocument !== 'function') {
    return false;
  }

  try {
    const existing = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      documentUrls: [chrome.runtime.getURL('offscreen.html')],
    });
    if (existing.length === 0) {
      if (!creatingOffscreenPromise) {
        creatingOffscreenPromise = chrome.offscreen
          .createDocument({
            url: 'offscreen.html',
            reasons: [chrome.offscreen.Reason.WORKERS],
            justification: 'Keep the local OCR WebGPU/WASM worker engine warm across captures.',
          })
          .finally(() => {
            creatingOffscreenPromise = null;
          });
      }
      await creatingOffscreenPromise;
    }

    if (prewarmLanguage) {
      void chrome.runtime
        .sendMessage({ type: 'OCR_OFFSCREEN_PREWARM', language: prewarmLanguage })
        .catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
}

function prewarmOffscreenOcr(): void {
  void (async () => {
    const lang = (await getSavedOcrLanguage()) ?? inferDefaultOcrLanguage();
    await ensureOcrOffscreen(lang);
  })();
}

async function startRegionCaptureFlow(tabId: number): Promise<void> {
  const tab = await platform.tabs.get(tabId);
  if (!parseSupportedUrl(tab.url)) {
    throw new Error('Cannot capture screenshots on this browser page.');
  }
  await dismissTabOverlays(tabId, false);
  // Pre-warm the shared Offscreen OCR engine while the user draws their selection box
  prewarmOffscreenOcr();
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: false },
    files: [SCRIPT_FILES.regionSnip],
    world: 'ISOLATED',
  });
}

async function startElementCaptureFlow(tabId: number): Promise<void> {
  const tab = await platform.tabs.get(tabId);
  if (!parseSupportedUrl(tab.url)) {
    throw new Error('Cannot capture screenshots on this browser page.');
  }
  await dismissTabOverlays(tabId, false);
  // Pre-warm the shared Offscreen OCR engine while the user picks an element
  prewarmOffscreenOcr();
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: false },
    files: [SCRIPT_FILES.elementCapture],
    world: 'ISOLATED',
  });
}

type ExtractedImageResult =
  | { kind: 'image'; dataUrl: string; width: number; height: number }
  | {
      kind: 'rect';
      rect: { left: number; top: number; right: number; bottom: number };
      viewportWidth: number;
      viewportHeight: number;
      dpr: number;
    }
  | { kind: 'none' };

async function extractWebpageImage(
  tab: chrome.tabs.Tab,
  srcUrl: string | undefined,
  frameId: number | undefined,
  optimizeForUpload: boolean,
): Promise<{ blob: Blob; width: number; height: number } | null> {
  if (!srcUrl || typeof tab.id !== 'number') return null;
  const tabId = tab.id;

  try {
    const target =
      typeof frameId === 'number'
        ? { tabId, frameIds: [frameId] }
        : { tabId, allFrames: false };
    const results = await chrome.scripting.executeScript({
      target,
      world: 'ISOLATED',
      args: [srcUrl, optimizeForUpload],
      func: async (url: string, shrinkForUpload: boolean): Promise<ExtractedImageResult> => {
        const blobToDataUrl = (b: Blob): Promise<string> =>
          new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result ?? ''));
            reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
            reader.readAsDataURL(b);
          });

        try {
          const res = await fetch(url, { credentials: 'include' });
          if (res.ok) {
            const rawBlob = await res.blob();
            if (rawBlob.size > 0) {
              const bitmap = await createImageBitmap(rawBlob);
              try {
                let outBlob: Blob = rawBlob;
                let outW = bitmap.width;
                let outH = bitmap.height;
                const maxSide = 1600;
                const longest = Math.max(outW, outH);
                const needsResize = shrinkForUpload && longest > maxSide;
                const needsConvert =
                  shrinkForUpload &&
                  (rawBlob.size > 1_500_000 ||
                    (rawBlob.type !== 'image/png' && rawBlob.type !== 'image/jpeg'));

                if (needsResize || needsConvert) {
                  const scale = needsResize ? maxSide / longest : 1;
                  outW = Math.max(1, Math.round(outW * scale));
                  outH = Math.max(1, Math.round(outH * scale));
                  const canvas = new OffscreenCanvas(outW, outH);
                  const ctx = canvas.getContext('2d');
                  if (ctx) {
                    ctx.fillStyle = '#ffffff';
                    ctx.fillRect(0, 0, outW, outH);
                    ctx.imageSmoothingEnabled = true;
                    ctx.imageSmoothingQuality = 'high';
                    ctx.drawImage(bitmap, 0, 0, outW, outH);
                    outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
                  }
                }

                const dataUrl = await blobToDataUrl(outBlob);
                if (dataUrl) {
                  return { kind: 'image', dataUrl, width: outW, height: outH };
                }
              } finally {
                bitmap.close();
              }
            }
          }
        } catch {
          // CORS-blocked or non-fetchable image — fall back to visible-tab crop rect
        }

        if (window !== window.top) {
          return { kind: 'none' };
        }

        const matches: HTMLImageElement[] = [];
        const visit = (root: Document | ShadowRoot): void => {
          for (const img of root.querySelectorAll('img')) {
            if (img.currentSrc === url || img.src === url) {
              matches.push(img);
            }
          }
          for (const el of root.querySelectorAll('*')) {
            if (el.shadowRoot) {
              visit(el.shadowRoot);
            }
          }
        };
        visit(document);

        let bestRect: { left: number; top: number; right: number; bottom: number } | null = null;
        let bestArea = 0;
        for (const img of matches) {
          const r = img.getBoundingClientRect();
          const visW = Math.min(window.innerWidth, r.right) - Math.max(0, r.left);
          const visH = Math.min(window.innerHeight, r.bottom) - Math.max(0, r.top);
          if (visW >= 8 && visH >= 8) {
            const area = visW * visH;
            if (area > bestArea) {
              bestArea = area;
              bestRect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
            }
          }
        }

        if (bestRect) {
          return {
            kind: 'rect',
            rect: bestRect,
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight,
            dpr: window.devicePixelRatio || 1,
          };
        }
        return { kind: 'none' };
      },
    });

    const extracted = results[0]?.result;
    if (extracted?.kind === 'image') {
      const blob = await (await fetch(extracted.dataUrl)).blob();
      return { blob, width: extracted.width, height: extracted.height };
    }

    if (extracted?.kind === 'rect') {
      const clamped = clampElementRectToViewport(
        extracted.rect,
        extracted.viewportWidth,
        extracted.viewportHeight,
        extracted.dpr,
      );
      if (clamped) {
        await ensureTabActive(tab);
        await dismissTabOverlays(tabId, true);
        const tabDataUrl = await safeCaptureVisibleTab(tab.windowId);
        return cropDataUrlToBlob(tabDataUrl, clamped);
      }
    }
  } catch {
    return null;
  }

  return null;
}

async function searchImageOnGoogleFlow(
  tabId: number,
  srcUrl: string | undefined,
  frameId: number | undefined,
): Promise<void> {
  const tab = await platform.tabs.get(tabId);
  if (!parseSupportedUrl(tab.url)) {
    throw new Error('Cannot search images on this browser page.');
  }

  const openGoogleSearchHandoff = async (
    blob: Blob,
    width: number,
    height: number,
  ): Promise<void> => {
    const id = crypto.randomUUID();
    await saveCapture({
      id,
      blob,
      width,
      height,
      title: tab.title ?? 'Image',
      sourceUrl: srcUrl ?? tab.url ?? '',
      createdAt: Date.now(),
      autoOcr: false,
    });
    // Immediately open and focus the lightweight lens.html handoff tab
    await chrome.tabs.create({
      url: chrome.runtime.getURL(`lens.html?id=${id}`),
      active: true,
      ...(typeof tab.index === 'number' ? { index: tab.index + 1 } : {}),
    });
  };

  const extracted = await extractWebpageImage(tab, srcUrl, frameId, true);
  if (extracted) {
    await openGoogleSearchHandoff(extracted.blob, extracted.width, extracted.height);
    return;
  }

  if (srcUrl && /^https?:\/\//i.test(srcUrl)) {
    const uiLang = chrome.i18n?.getUILanguage?.() || 'en';
    const engine = await getSavedImageSearchEngine();
    await chrome.tabs.create({
      url: buildImageSearchUrlByUrl(engine, srcUrl, uiLang),
      active: true,
      ...(typeof tab.index === 'number' ? { index: tab.index + 1 } : {}),
    });
  }
}

async function ocrImageFromPageFlow(
  tabId: number,
  srcUrl: string | undefined,
  frameId: number | undefined,
): Promise<void> {
  const tab = await platform.tabs.get(tabId);
  if (!parseSupportedUrl(tab.url)) {
    throw new Error('Cannot run OCR on this browser page.');
  }
  prewarmOffscreenOcr();
  const extracted = await extractWebpageImage(tab, srcUrl, frameId, false);
  if (extracted) {
    await openCaptureViewer(extracted.blob, extracted.width, extracted.height, tab, {
      autoOcr: true,
    });
  }
}

async function completeRegionCaptureFlow(
  tab: chrome.tabs.Tab,
  rect: CaptureRect,
): Promise<string> {
  await ensureTabActive(tab);
  const dataUrl = await safeCaptureVisibleTab(tab.windowId);
  const { blob, width, height } = await cropDataUrlToBlob(dataUrl, rect);
  return openCaptureViewer(blob, width, height, tab, { autoOcr: true });
}

async function captureFullPageFlow(tabId: number): Promise<string> {
  const tab = await platform.tabs.get(tabId);
  if (!parseSupportedUrl(tab.url)) {
    throw new Error('Cannot capture screenshots on this browser page.');
  }
  await ensureTabActive(tab);
  await dismissTabOverlays(tabId, true);
  prewarmOffscreenOcr();

  await chrome.scripting.executeScript({
    target: { tabId, allFrames: false },
    files: [SCRIPT_FILES.fullpageScroll],
    world: 'ISOLATED',
  });

  const prepResults = await chrome.scripting.executeScript({
    target: { tabId, allFrames: false },
    func: () => {
      const api = (globalThis as unknown as Record<symbol, FullPageHelperApi | undefined>)[
        Symbol.for('__snapcopy_fullpage__')
      ];
      return api ? api.prepare() : null;
    },
    world: 'ISOLATED',
  });

  const metrics = prepResults[0]?.result;
  if (!metrics) {
    throw new Error('Unable to measure page height for full-page capture.');
  }

  const plan = computeScrollOffsets(
    metrics.scrollHeight,
    metrics.innerHeight,
    MAX_CANVAS_HEIGHT_PX,
    metrics.dpr,
  );

  const slices: CapturedSlice[] = [];

  try {
    for (let i = 0; i < plan.slices.length; i++) {
      const slice = plan.slices[i];
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: false },
        func: (y: number, hideFixed: boolean) => {
          const api = (globalThis as unknown as Record<symbol, FullPageHelperApi | undefined>)[
            Symbol.for('__snapcopy_fullpage__')
          ];
          return api ? api.scrollTo(y, hideFixed) : { scrollY: y };
        },
        args: [slice.scrollY, i > 0],
        world: 'ISOLATED',
      });

      const dataUrl = await safeCaptureVisibleTab(tab.windowId);
      slices.push({
        dataUrl,
        drawYCss: slice.drawY,
        srcCropYCss: slice.srcCropY,
        sliceHeightCss: slice.sliceHeight,
      });
    }
  } finally {
    try {
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: false },
        func: () => {
          const api = (globalThis as unknown as Record<symbol, FullPageHelperApi | undefined>)[
            Symbol.for('__snapcopy_fullpage__')
          ];
          api?.restore();
        },
        world: 'ISOLATED',
      });
    } catch {
      // Ignore restore errors if tab closed mid-capture
    }
  }

  const { blob, width, height } = await stitchSlicesToBlob(
    slices,
    plan.totalCssHeight,
    metrics.dpr,
  );
  return openCaptureViewer(blob, width, height, tab);
}

function enqueueSyncSiteScripts(): Promise<SiteRule[]> {
  syncQueue = syncQueue
    .catch(() => [])
    .then(async () => {
      const [perms, featureConfig] = await Promise.all([
        platform.permissions.getAll(),
        getFeatureConfig(),
      ]);
      const granted = new Set(perms.origins ?? []);
      const { rules } = await pruneSiteRules(granted);

      const existing = await platform.scripting.getRegisteredContentScripts();
      const existingIds = existing
        .filter((s) => s.id.startsWith(SNAPCOPY_SCRIPT_ID_PREFIX))
        .map((s) => s.id);

      if (existingIds.length > 0) {
        await platform.scripting.unregisterContentScripts(existingIds);
      }

      if (rules.length > 0) {
        const scripts: chrome.scripting.RegisteredContentScript[] = [];
        for (const rule of rules) {
          if (featureConfig.selection) {
            scripts.push({
              id: cssScriptIdForOrigin(rule.origin),
              matches: [rule.pattern],
              css: [UNLOCK_CSS_FILE],
              allFrames: true,
              runAt: 'document_start',
              persistAcrossSessions: true,
            });
          }
          scripts.push({
            id: jsScriptIdForOrigin(rule.origin),
            matches: [rule.pattern],
            js: [rule.mode === 'force' ? SCRIPT_FILES.autoForce : SCRIPT_FILES.autoStandard],
            world: 'MAIN',
            allFrames: true,
            runAt: 'document_start',
            persistAcrossSessions: true,
          });
        }
        await platform.scripting.registerContentScripts(scripts);
      }

      return rules;
    });

  return syncQueue;
}

async function buildTabStatus(tabId?: number): Promise<TabStatus> {
  let targetTab: chrome.tabs.Tab | undefined;
  if (typeof tabId === 'number') {
    targetTab = await platform.tabs.get(tabId);
  } else {
    const active = await platform.tabs.queryActive();
    targetTab = active[0];
  }

  if (!targetTab || typeof targetTab.id !== 'number') {
    throw new Error('No active tab found.');
  }

  const parsed = parseSupportedUrl(targetTab.url);
  const [siteRules, featureConfig, rawMode] = await Promise.all([
    getSiteRules(),
    getFeatureConfig(),
    getTabMode(targetTab.id),
  ]);

  const siteRule = parsed ? (siteRules.find((r) => matchesSiteRule(parsed, r)) ?? null) : null;
  const mode: UnlockMode = parsed ? rawMode : 'off';
  const stats = parsed && mode !== 'off' ? await collectTabStats(targetTab.id) : { ...EMPTY_STATS };

  return {
    tabId: targetTab.id,
    supported: parsed !== null,
    url: targetTab.url ?? '',
    origin: parsed?.origin ?? null,
    host: parsed?.host ?? null,
    pattern: parsed?.pattern ?? null,
    wildcardOption: parsed ? getWildcardOption(parsed) : null,
    mode,
    siteRule,
    siteRules,
    featureConfig,
    stats,
  };
}

function createMenuItem(props: chrome.contextMenus.CreateProperties): void {
  chrome.contextMenus.create(props, () => {
    void chrome.runtime.lastError;
  });
}

function syncContextMenuMode(mode: UnlockMode): void {
  for (const m of ['off', 'standard', 'force'] as const) {
    chrome.contextMenus.update(
      MODE_TO_MENU_ID[m],
      { checked: m === mode },
      () => {
        void chrome.runtime.lastError;
      },
    );
  }
}

async function syncContextMenuSearchEngine(engine?: ImageSearchEngineId): Promise<void> {
  try {
    const resolved = engine ?? (await getSavedImageSearchEngine());
    const spec = getImageSearchEngineSpec(resolved);
    chrome.contextMenus.update(
      CONTEXT_MENU_GOOGLE_IMAGE_ID,
      { title: spec.contextMenuTitle },
      () => {
        void chrome.runtime.lastError;
      },
    );
  } catch {
    // Ignore storage or menu update failures
  }
}

async function syncContextMenuForTab(tabId: number): Promise<void> {
  try {
    const tab = await platform.tabs.get(tabId);
    const parsed = parseSupportedUrl(tab.url);
    const mode: UnlockMode = parsed ? await getTabMode(tabId) : 'off';
    syncContextMenuMode(mode);
  } catch {
    // Ignore closed or inaccessible tabs
  }
}

function registerContextMenu(): void {
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;

    createMenuItem({
      id: CONTEXT_MENU_ROOT_ID,
      title: 'SnapCopy',
      contexts: WEB_CONTEXTS,
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });

    createMenuItem({
      id: CONTEXT_MENU_COPY_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      title: 'Copy selection cleanly',
      contexts: ['selection'],
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });
    createMenuItem({
      id: CONTEXT_MENU_SEP_SELECTION_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      type: 'separator',
      contexts: ['selection'],
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });

    createMenuItem({
      id: CONTEXT_MENU_OCR_IMAGE_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      title: 'Extract text from image (OCR)',
      contexts: ['image'],
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });
    createMenuItem({
      id: CONTEXT_MENU_GOOGLE_IMAGE_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      title: 'Google Search image',
      contexts: ['image'],
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });
    createMenuItem({
      id: CONTEXT_MENU_SEP_IMAGE_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      type: 'separator',
      contexts: ['image'],
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });

    createMenuItem({
      id: CONTEXT_MENU_MODE_OFF_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      type: 'radio',
      title: 'Unlock: Off',
      checked: true,
      contexts: WEB_CONTEXTS,
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });
    createMenuItem({
      id: CONTEXT_MENU_MODE_STANDARD_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      type: 'radio',
      title: 'Unlock: Standard',
      checked: false,
      contexts: WEB_CONTEXTS,
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });
    createMenuItem({
      id: CONTEXT_MENU_MODE_FORCE_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      type: 'radio',
      title: 'Unlock: Force',
      checked: false,
      contexts: WEB_CONTEXTS,
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });

    createMenuItem({
      id: CONTEXT_MENU_SEP_TOOLS_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      type: 'separator',
      contexts: WEB_CONTEXTS,
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });

    createMenuItem({
      id: CONTEXT_MENU_PICK_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      title: 'Pick element to copy',
      contexts: WEB_CONTEXTS,
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });
    createMenuItem({
      id: CONTEXT_MENU_CAPTURE_ELEMENT_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      title: 'Pick element to capture',
      contexts: WEB_CONTEXTS,
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });
    createMenuItem({
      id: CONTEXT_MENU_CAPTURE_REGION_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      title: 'Region OCR',
      contexts: WEB_CONTEXTS,
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });
    createMenuItem({
      id: CONTEXT_MENU_CAPTURE_VISIBLE_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      title: 'Visible Shot',
      contexts: WEB_CONTEXTS,
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });
    createMenuItem({
      id: CONTEXT_MENU_CAPTURE_FULLPAGE_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      title: 'Full Page',
      contexts: WEB_CONTEXTS,
      documentUrlPatterns: WEB_DOCUMENT_PATTERNS,
    });

    void syncContextMenuSearchEngine();

    void platform.tabs
      .queryActive()
      .then((tabs) => {
        const activeTab = tabs[0];
        if (activeTab && typeof activeTab.id === 'number') {
          return syncContextMenuForTab(activeTab.id);
        }
      })
      .catch(() => {});
  });
}

chrome.runtime.onInstalled.addListener((details) => {
  registerContextMenu();
  void enqueueSyncSiteScripts().catch(() => {});
  if (details.reason === 'install') {
    void chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') }).catch(() => {});
  }
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenu();
  void enqueueSyncSiteScripts().catch(() => {});
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !(IMAGE_SEARCH_ENGINE_KEY in changes)) return;
  const next = changes[IMAGE_SEARCH_ENGINE_KEY].newValue;
  if (isImageSearchEngineId(next)) {
    void syncContextMenuSearchEngine(next);
  } else {
    void syncContextMenuSearchEngine();
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  const tabId = tab.id;
  const itemId = String(info.menuItemId);

  if (itemId === CONTEXT_MENU_COPY_ID) {
    const frameIds = typeof info.frameId === 'number' ? [info.frameId] : undefined;
    void (async () => {
      try {
        const featureConfig = await getFeatureConfig();
        await chrome.scripting.executeScript({
          target: frameIds ? { tabId, frameIds } : { tabId, allFrames: true },
          func: (cfg: FeatureConfig) => {
            (window as unknown as Record<symbol, Partial<FeatureConfig>>)[
              Symbol.for('__snapcopy_clean_cfg__')
            ] = cfg;
          },
          args: [featureConfig],
          world: 'MAIN',
        });
        await platform.scripting.executeFrameFile(tabId, frameIds, [SCRIPT_FILES.cleanCopy], 'MAIN');
      } catch {
        // Ignore restricted or closed frames
      }
    })();
    return;
  }

  if (itemId === CONTEXT_MENU_OCR_IMAGE_ID) {
    void ocrImageFromPageFlow(tabId, info.srcUrl, info.frameId).catch(() => {});
    return;
  }

  if (itemId === CONTEXT_MENU_GOOGLE_IMAGE_ID) {
    void searchImageOnGoogleFlow(tabId, info.srcUrl, info.frameId).catch(() => {});
    return;
  }

  const targetMode = MENU_ID_TO_MODE[itemId];
  if (targetMode) {
    void (async () => {
      try {
        const status = await applyTabMode(tabId, targetMode);
        if (status.featureConfig.showToasts) {
          const msg =
            targetMode === 'off'
              ? 'SnapCopy turned off for this tab'
              : targetMode === 'force'
                ? 'SnapCopy Force mode enabled'
                : 'SnapCopy Standard mode enabled';
          await showTabToast(tabId, msg, targetMode === 'off' ? 'info' : 'success');
        }
      } catch {
        // Ignore restricted or closed tabs
      }
    })();
    return;
  }

  if (itemId === CONTEXT_MENU_PICK_ID) {
    void startElementPickerFlow(tabId).catch(() => {});
    return;
  }

  if (itemId === CONTEXT_MENU_CAPTURE_ELEMENT_ID) {
    void startElementCaptureFlow(tabId).catch(() => {});
    return;
  }

  if (itemId === CONTEXT_MENU_CAPTURE_REGION_ID) {
    void startRegionCaptureFlow(tabId).catch(() => {});
    return;
  }

  if (itemId === CONTEXT_MENU_CAPTURE_VISIBLE_ID) {
    void captureVisibleTabFlow(tabId).catch(() => {});
    return;
  }

  if (itemId === CONTEXT_MENU_CAPTURE_FULLPAGE_ID) {
    void captureFullPageFlow(tabId).catch(() => {});
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void syncContextMenuForTab(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'loading' && changeInfo.status !== 'complete' && !changeInfo.url) {
    return;
  }

  void (async () => {
    try {
      const parsed = parseSupportedUrl(changeInfo.url ?? tab.url);
      if (!parsed) {
        if (changeInfo.status === 'loading') {
          await clearTabModeState(tabId);
          await updateBadge(tabId, 'off');
          if (tab.active) syncContextMenuMode('off');
        }
        return;
      }

      const rules = await getSiteRules();
      const matched = rules.find((r) => matchesSiteRule(parsed, r));
      if (matched) {
        await setTabModeState(tabId, matched.mode);
        await updateBadge(tabId, matched.mode);
        if (tab.active) syncContextMenuMode(matched.mode);
        if (changeInfo.status === 'complete') {
          const cfg = await getFeatureConfig();
          await pushConfigToTab(tabId, cfg, false);
        }
      } else if (changeInfo.status === 'loading') {
        await clearTabModeState(tabId);
        await updateBadge(tabId, 'off');
        if (tab.active) syncContextMenuMode('off');
      }
    } catch {
      // Ignore errors when a tab closes or navigates mid-flight
    }
  })();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void clearTabModeState(tabId).catch(() => {});
});

async function handleMessage(
  message: ExtensionMessage,
  sender: chrome.runtime.MessageSender,
): Promise<ExtensionResponse> {
  switch (message.type) {
    case 'GET_TAB_STATUS': {
      const status = await buildTabStatus(message.tabId);
      return { ok: true, status };
    }

    case 'SET_TAB_MODE': {
      const status = await applyTabMode(message.tabId, message.mode);
      return { ok: true, status };
    }

    case 'SAVE_SITE_RULE': {
      const rule: SiteRule = {
        origin: message.origin,
        host: message.host,
        pattern: message.pattern,
        mode: message.mode,
        wildcard: Boolean(message.wildcard || message.host.startsWith('*.')),
        updatedAt: Date.now(),
      };
      await saveSiteRule(rule);
      await enqueueSyncSiteScripts();

      if (typeof message.tabId === 'number') {
        const tab = await platform.tabs.get(message.tabId);
        const parsed = parseSupportedUrl(tab.url);
        if (parsed && matchesSiteRule(parsed, rule)) {
          const status = await applyTabMode(message.tabId, rule.mode);
          return { ok: true, status };
        }
        const status = await buildTabStatus(message.tabId);
        return { ok: true, status };
      }

      const siteRules = await getSiteRules();
      return { ok: true, siteRules };
    }

    case 'REMOVE_SITE_RULE': {
      await removeSiteRule(message.origin);
      const pattern = message.pattern ?? `${message.origin}/*`;
      try {
        await platform.permissions.remove([pattern]);
      } catch {
        // Ignore if permission was already absent
      }
      await enqueueSyncSiteScripts();

      if (typeof message.tabId === 'number') {
        const status = await buildTabStatus(message.tabId);
        return { ok: true, status };
      }

      const siteRules = await getSiteRules();
      return { ok: true, siteRules };
    }

    case 'UPDATE_FEATURE_CONFIG': {
      const nextConfig = await saveFeatureConfig(message.patch);
      await enqueueSyncSiteScripts();

      if (typeof message.tabId === 'number') {
        const mode = await getTabMode(message.tabId);
        if (mode !== 'off') {
          try {
            await pushConfigToTab(message.tabId, nextConfig, true);
          } catch {
            // Ignore restricted or unloaded tabs
          }
        }
        const status = await buildTabStatus(message.tabId);
        return { ok: true, status };
      }

      const siteRules = await getSiteRules();
      return { ok: true, siteRules };
    }

    case 'START_PICKER': {
      await startElementPickerFlow(message.tabId);
      const status = await buildTabStatus(message.tabId);
      return { ok: true, status };
    }

    case 'IMPORT_RULES': {
      if (message.featureConfig) {
        await saveFeatureConfig(message.featureConfig);
      }
      if (message.imageSearchEngine && isImageSearchEngineId(message.imageSearchEngine)) {
        await saveImageSearchEngine(message.imageSearchEngine);
      }
      if (typeof message.ocrMergeLines === 'boolean') {
        await saveOcrMergeLines(message.ocrMergeLines);
      }

      const perms = await platform.permissions.getAll();
      const granted = new Set(perms.origins ?? []);
      const hasGlobal = granted.has('<all_urls>') || granted.has('*://*/*');

      const allowedRules = message.siteRules.filter(
        (r) => hasGlobal || granted.has(r.pattern),
      );
      if (allowedRules.length > 0) {
        await saveManySiteRules(allowedRules);
      }

      await enqueueSyncSiteScripts();

      if (typeof message.tabId === 'number') {
        const status = await buildTabStatus(message.tabId);
        return { ok: true, status };
      }

      const siteRules = await getSiteRules();
      return { ok: true, siteRules };
    }

    case 'CAPTURE_VISIBLE': {
      const captureId = await captureVisibleTabFlow(message.tabId);
      return { ok: true, captureId };
    }

    case 'CAPTURE_REGION_START': {
      await startRegionCaptureFlow(message.tabId);
      return { ok: true, started: true };
    }

    case 'CAPTURE_ELEMENT_START': {
      await startElementCaptureFlow(message.tabId);
      return { ok: true, started: true };
    }

    case 'CAPTURE_REGION_COMPLETE': {
      if (!sender.tab) {
        throw new Error('Region capture completion missing source tab.');
      }
      const captureId = await completeRegionCaptureFlow(sender.tab, message.rect);
      return { ok: true, captureId };
    }

    case 'CAPTURE_FULLPAGE': {
      const captureId = await captureFullPageFlow(message.tabId);
      return { ok: true, captureId };
    }

    case 'ENSURE_OCR_OFFSCREEN': {
      const offscreenReady = await ensureOcrOffscreen(message.prewarmLanguage);
      return { ok: true, offscreenReady };
    }
  }
}

chrome.runtime.onMessage.addListener((message: ExtensionMessage, sender, sendResponse) => {
  handleMessage(message, sender)
    .then(sendResponse)
    .catch((err: unknown) => {
      const error = err instanceof Error ? err.message : 'Unexpected error';
      sendResponse({ ok: false, error } satisfies ExtensionResponse);
    });
  return true;
});
