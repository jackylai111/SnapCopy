import {
  DEFAULT_FEATURE_CONFIG,
  DEFAULT_IMAGE_SEARCH_ENGINE,
  type FeatureConfig,
  type ImageSearchEngineId,
  type OcrLanguageId,
  type SiteRule,
  type ThemeMode,
  type UnlockMode,
} from './types';

export const SITE_RULES_KEY = 'snapcopy_site_rules_v1';
export const FEATURE_CONFIG_KEY = 'snapcopy_feature_config_v1';
const TAB_MODES_KEY = 'snapcopy_tab_modes_v1';
const OCR_LANGUAGE_KEY = 'snapcopy_ocr_language_v1';
export const THEME_MODE_KEY = 'snapcopy_theme_mode_v1';
export const IMAGE_SEARCH_ENGINE_KEY = 'snapcopy_image_search_engine_v1';
export const OCR_MERGE_LINES_KEY = 'snapcopy_ocr_merge_lines_v1';
export const DEFAULT_OCR_MERGE_LINES = true;

const VALID_OCR_LANGUAGES: ReadonlySet<string> = new Set<OcrLanguageId>([
  'chinese',
  'english',
  'latin',
  'korean',
  'eslav',
  'arabic',
  'thai',
]);

const VALID_IMAGE_SEARCH_ENGINES: ReadonlySet<string> = new Set<ImageSearchEngineId>([
  'google',
  'bing',
  'yandex',
  'tineye',
  'saucenao',
  'iqdb',
]);

export function isImageSearchEngineId(value: unknown): value is ImageSearchEngineId {
  return typeof value === 'string' && VALID_IMAGE_SEARCH_ENGINES.has(value);
}

const memoryTabModes = new Map<number, UnlockMode>();

function sortRules(rules: SiteRule[]): SiteRule[] {
  return [...rules].sort((a, b) => a.host.localeCompare(b.host));
}

export async function getFeatureConfig(): Promise<FeatureConfig> {
  const result = await chrome.storage.local.get(FEATURE_CONFIG_KEY);
  const raw = result[FEATURE_CONFIG_KEY];
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_FEATURE_CONFIG };
  }
  return {
    ...DEFAULT_FEATURE_CONFIG,
    ...(raw as Partial<FeatureConfig>),
  };
}

export async function saveFeatureConfig(patch: Partial<FeatureConfig>): Promise<FeatureConfig> {
  const current = await getFeatureConfig();
  const next: FeatureConfig = { ...current, ...patch };
  await chrome.storage.local.set({ [FEATURE_CONFIG_KEY]: next });
  return next;
}

async function getSiteRulesMap(): Promise<Record<string, SiteRule>> {
  const result = await chrome.storage.local.get(SITE_RULES_KEY);
  const raw = result[SITE_RULES_KEY];
  if (!raw || typeof raw !== 'object') {
    return {};
  }
  return raw as Record<string, SiteRule>;
}

export async function getSiteRules(): Promise<SiteRule[]> {
  const map = await getSiteRulesMap();
  return sortRules(Object.values(map));
}

export async function saveSiteRule(rule: SiteRule): Promise<SiteRule[]> {
  const map = await getSiteRulesMap();
  map[rule.origin] = rule;
  await chrome.storage.local.set({ [SITE_RULES_KEY]: map });
  return sortRules(Object.values(map));
}

export async function saveManySiteRules(rules: SiteRule[]): Promise<SiteRule[]> {
  const map = await getSiteRulesMap();
  for (const rule of rules) {
    map[rule.origin] = rule;
  }
  await chrome.storage.local.set({ [SITE_RULES_KEY]: map });
  return sortRules(Object.values(map));
}

export async function removeSiteRule(origin: string): Promise<SiteRule[]> {
  const map = await getSiteRulesMap();
  delete map[origin];
  await chrome.storage.local.set({ [SITE_RULES_KEY]: map });
  return sortRules(Object.values(map));
}

export async function pruneSiteRules(
  grantedOrigins: Set<string>,
): Promise<{ rules: SiteRule[]; changed: boolean }> {
  const map = await getSiteRulesMap();
  let changed = false;

  for (const [origin, rule] of Object.entries(map)) {
    const hasExact = grantedOrigins.has(rule.pattern) || grantedOrigins.has(`${origin}/*`);
    const hasGlobal = grantedOrigins.has('<all_urls>') || grantedOrigins.has('*://*/*');
    if (!hasExact && !hasGlobal) {
      delete map[origin];
      changed = true;
    }
  }

  if (changed) {
    await chrome.storage.local.set({ [SITE_RULES_KEY]: map });
  }

  return { rules: sortRules(Object.values(map)), changed };
}

export async function getTabMode(tabId: number): Promise<UnlockMode> {
  if (chrome.storage.session) {
    const result = await chrome.storage.session.get(TAB_MODES_KEY);
    const map = (result[TAB_MODES_KEY] as Record<string, UnlockMode> | undefined) ?? {};
    const mode = map[String(tabId)];
    if (mode) {
      memoryTabModes.set(tabId, mode);
      return mode;
    }
  }
  return memoryTabModes.get(tabId) ?? 'off';
}

export async function setTabModeState(tabId: number, mode: UnlockMode): Promise<void> {
  if (mode === 'off') {
    await clearTabModeState(tabId);
    return;
  }

  memoryTabModes.set(tabId, mode);
  if (chrome.storage.session) {
    const result = await chrome.storage.session.get(TAB_MODES_KEY);
    const map = (result[TAB_MODES_KEY] as Record<string, UnlockMode> | undefined) ?? {};
    map[String(tabId)] = mode;
    await chrome.storage.session.set({ [TAB_MODES_KEY]: map });
  }
}

export async function clearTabModeState(tabId: number): Promise<void> {
  memoryTabModes.delete(tabId);
  if (chrome.storage.session) {
    const result = await chrome.storage.session.get(TAB_MODES_KEY);
    const map = (result[TAB_MODES_KEY] as Record<string, UnlockMode> | undefined) ?? {};
    if (String(tabId) in map) {
      delete map[String(tabId)];
      await chrome.storage.session.set({ [TAB_MODES_KEY]: map });
    }
  }
}

export async function getSavedOcrLanguage(): Promise<OcrLanguageId | null> {
  const result = await chrome.storage.local.get(OCR_LANGUAGE_KEY);
  const value = result[OCR_LANGUAGE_KEY];
  if (typeof value === 'string' && VALID_OCR_LANGUAGES.has(value)) {
    return value as OcrLanguageId;
  }
  return null;
}

export async function saveOcrLanguage(language: OcrLanguageId): Promise<void> {
  if (!VALID_OCR_LANGUAGES.has(language)) return;
  await chrome.storage.local.set({ [OCR_LANGUAGE_KEY]: language });
}

export async function getSavedTheme(): Promise<ThemeMode | null> {
  const result = await chrome.storage.local.get(THEME_MODE_KEY);
  const value = result[THEME_MODE_KEY];
  if (value === 'light' || value === 'dark') {
    return value;
  }
  return null;
}

export async function saveTheme(theme: ThemeMode): Promise<void> {
  if (theme !== 'light' && theme !== 'dark') return;
  await chrome.storage.local.set({ [THEME_MODE_KEY]: theme });
}

export async function getSavedImageSearchEngine(): Promise<ImageSearchEngineId> {
  const result = await chrome.storage.local.get(IMAGE_SEARCH_ENGINE_KEY);
  const value = result[IMAGE_SEARCH_ENGINE_KEY];
  return isImageSearchEngineId(value) ? value : DEFAULT_IMAGE_SEARCH_ENGINE;
}

export async function saveImageSearchEngine(engine: ImageSearchEngineId): Promise<void> {
  if (!isImageSearchEngineId(engine)) return;
  await chrome.storage.local.set({ [IMAGE_SEARCH_ENGINE_KEY]: engine });
}

export async function getSavedOcrMergeLines(): Promise<boolean> {
  const result = await chrome.storage.local.get(OCR_MERGE_LINES_KEY);
  const value = result[OCR_MERGE_LINES_KEY];
  return typeof value === 'boolean' ? value : DEFAULT_OCR_MERGE_LINES;
}

export async function saveOcrMergeLines(mergeLines: boolean): Promise<void> {
  await chrome.storage.local.set({ [OCR_MERGE_LINES_KEY]: Boolean(mergeLines) });
}
