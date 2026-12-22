import { getWildcardOption, isRestrictedHost, parseSupportedUrl } from './origins';
import { isImageSearchEngineId } from './storage';
import {
  DEFAULT_FEATURE_CONFIG,
  type FeatureConfig,
  type ImageSearchEngineId,
  type SiteRule,
} from './types';

export interface RulesExportPayload {
  version: 1;
  exportedAt: string;
  featureConfig: FeatureConfig;
  siteRules: SiteRule[];
  imageSearchEngine?: ImageSearchEngineId;
  ocrMergeLines?: boolean;
}

export interface ParsedRulesImport {
  featureConfig?: Partial<FeatureConfig>;
  siteRules: SiteRule[];
  imageSearchEngine?: ImageSearchEngineId;
  ocrMergeLines?: boolean;
}

function normalizeImportedRule(raw: unknown): SiteRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  const rawOrigin = typeof candidate.origin === 'string' ? candidate.origin.trim() : '';
  const rawPattern = typeof candidate.pattern === 'string' ? candidate.pattern.trim() : '';
  const mode = candidate.mode === 'force' ? 'force' : 'standard';
  const updatedAt = typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
    ? candidate.updatedAt
    : Date.now();

  const source = rawOrigin || rawPattern.replace(/\/\*$/, '');
  const wildcardMatch = /^(https?:)\/\/\*\.([^/:]+)$/i.exec(source);
  if (wildcardMatch) {
    const protocol = wildcardMatch[1].toLowerCase();
    const baseDomain = wildcardMatch[2].toLowerCase();
    if (isRestrictedHost(baseDomain)) return null;

    const synthetic = parseSupportedUrl(`${protocol}//sub.${baseDomain}/`);
    if (!synthetic) return null;
    const wildcard = getWildcardOption(synthetic);
    if (!wildcard || wildcard.host !== `*.${baseDomain}`) {
      return null;
    }

    return {
      origin: wildcard.origin,
      host: wildcard.host,
      pattern: wildcard.pattern,
      mode,
      wildcard: true,
      updatedAt,
    };
  }

  const parsed = parseSupportedUrl(source);
  if (!parsed) return null;

  return {
    origin: parsed.origin,
    host: parsed.host,
    pattern: parsed.pattern,
    mode,
    wildcard: false,
    updatedAt,
  };
}

export function serializeRulesExport(
  featureConfig: FeatureConfig,
  siteRules: SiteRule[],
  imageSearchEngine?: ImageSearchEngineId,
  ocrMergeLines?: boolean,
): string {
  const payload: RulesExportPayload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    featureConfig,
    siteRules,
    ...(imageSearchEngine ? { imageSearchEngine } : {}),
    ...(typeof ocrMergeLines === 'boolean' ? { ocrMergeLines } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseRulesImport(jsonText: string): ParsedRulesImport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON file.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Import file must be a JSON object.');
  }

  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.siteRules)) {
    throw new Error('Import file must include a "siteRules" array.');
  }

  const featureConfig: Partial<FeatureConfig> = {};
  if (obj.featureConfig && typeof obj.featureConfig === 'object' && !Array.isArray(obj.featureConfig)) {
    const rawCfg = obj.featureConfig as Record<string, unknown>;
    for (const key of Object.keys(DEFAULT_FEATURE_CONFIG) as Array<keyof FeatureConfig>) {
      if (typeof rawCfg[key] === 'boolean') {
        featureConfig[key] = rawCfg[key];
      }
    }
  }

  const deduped = new Map<string, SiteRule>();
  for (const item of obj.siteRules) {
    const normalized = normalizeImportedRule(item);
    if (normalized) {
      deduped.set(normalized.origin, normalized);
    }
  }

  return {
    featureConfig: Object.keys(featureConfig).length > 0 ? featureConfig : undefined,
    siteRules: Array.from(deduped.values()),
    ...(isImageSearchEngineId(obj.imageSearchEngine)
      ? { imageSearchEngine: obj.imageSearchEngine }
      : {}),
    ...(typeof obj.ocrMergeLines === 'boolean'
      ? { ocrMergeLines: obj.ocrMergeLines }
      : {}),
  };
}
