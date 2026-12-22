export type UnlockMode = 'off' | 'standard' | 'force';
export type ActiveUnlockMode = 'standard' | 'force';
export type ThemeMode = 'light' | 'dark';

export type ImageSearchEngineId =
  | 'google'
  | 'bing'
  | 'yandex'
  | 'tineye'
  | 'saucenao'
  | 'iqdb';

export const DEFAULT_IMAGE_SEARCH_ENGINE: ImageSearchEngineId = 'google';

export type OcrLanguageId =
  | 'chinese'
  | 'english'
  | 'latin'
  | 'korean'
  | 'eslav'
  | 'arabic'
  | 'thai';

export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
  dpr: number;
}

export interface OcrBBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OcrLine {
  text: string;
  confidence: number;
  bbox: OcrBBox;
  isRtl?: boolean;
  isVertical?: boolean;
}

export interface FeatureConfig {
  selection: boolean;
  copyCut: boolean;
  paste: boolean;
  contextMenu: boolean;
  stripWatermarks: boolean;
  protectEditors: boolean;
  showToasts: boolean;
}

export const DEFAULT_FEATURE_CONFIG: FeatureConfig = {
  selection: true,
  copyCut: true,
  paste: true,
  contextMenu: true,
  stripWatermarks: true,
  protectEditors: true,
  showToasts: true,
};

export interface SnapCopyStats {
  eventsIntercepted: number;
  watermarksStripped: number;
  overlaysNeutralized: number;
  shadowRootsUnlocked: number;
  inlineHandlersCleared: number;
}

export const EMPTY_STATS: SnapCopyStats = {
  eventsIntercepted: 0,
  watermarksStripped: 0,
  overlaysNeutralized: 0,
  shadowRootsUnlocked: 0,
  inlineHandlersCleared: 0,
};

export interface WildcardOption {
  origin: string;
  host: string;
  pattern: string;
}

export interface SiteRule {
  origin: string;
  host: string;
  pattern: string;
  mode: ActiveUnlockMode;
  wildcard?: boolean;
  updatedAt: number;
}

export interface TabStatus {
  tabId: number;
  supported: boolean;
  url: string;
  origin: string | null;
  host: string | null;
  pattern: string | null;
  wildcardOption: WildcardOption | null;
  mode: UnlockMode;
  siteRule: SiteRule | null;
  siteRules: SiteRule[];
  featureConfig: FeatureConfig;
  stats: SnapCopyStats;
}

export type ExtensionMessage =
  | { type: 'GET_TAB_STATUS'; tabId?: number }
  | { type: 'SET_TAB_MODE'; tabId: number; mode: UnlockMode }
  | {
      type: 'SAVE_SITE_RULE';
      tabId?: number;
      origin: string;
      host: string;
      pattern: string;
      mode: ActiveUnlockMode;
      wildcard?: boolean;
    }
  | { type: 'REMOVE_SITE_RULE'; tabId?: number; origin: string; pattern?: string }
  | { type: 'UPDATE_FEATURE_CONFIG'; tabId?: number; patch: Partial<FeatureConfig> }
  | { type: 'START_PICKER'; tabId: number }
  | {
      type: 'IMPORT_RULES';
      tabId?: number;
      featureConfig?: Partial<FeatureConfig>;
      siteRules: SiteRule[];
      imageSearchEngine?: ImageSearchEngineId;
      ocrMergeLines?: boolean;
    }
  | { type: 'CAPTURE_VISIBLE'; tabId: number }
  | { type: 'CAPTURE_REGION_START'; tabId: number }
  | { type: 'CAPTURE_ELEMENT_START'; tabId: number }
  | { type: 'CAPTURE_REGION_COMPLETE'; rect: CaptureRect }
  | { type: 'CAPTURE_FULLPAGE'; tabId: number }
  | { type: 'ENSURE_OCR_OFFSCREEN'; prewarmLanguage?: OcrLanguageId };

export type ExtensionResponse =
  | { ok: true; status: TabStatus }
  | { ok: true; siteRules: SiteRule[] }
  | { ok: true; captureId: string }
  | { ok: true; started: true }
  | { ok: true; offscreenReady: boolean }
  | { ok: false; error: string };
