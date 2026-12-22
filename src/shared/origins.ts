import type { SiteRule, WildcardOption } from './types';

export interface ParsedOrigin {
  origin: string;
  host: string;
  pattern: string;
}

export const SNAPCOPY_SCRIPT_ID_PREFIX = 'snapcopy-';

const MULTI_PART_TLDS = new Set([
  'co.uk',
  'org.uk',
  'gov.uk',
  'ac.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.jp',
  'ne.jp',
  'or.jp',
  'com.cn',
  'net.cn',
  'org.cn',
  'gov.cn',
  'com.tw',
  'com.hk',
  'com.br',
  'com.sg',
  'co.kr',
  'co.in',
  'co.nz',
]);

function isIpOrLocalhost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.localhost')) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(lower)) {
    return true;
  }
  if (lower.includes(':') || lower.startsWith('[')) {
    return true;
  }
  return false;
}

export function isRestrictedHost(hostname: string, pathname = '/'): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === 'chromewebstore.google.com' ||
    (lower === 'chrome.google.com' && pathname.startsWith('/webstore')) ||
    (lower === 'microsoftedge.microsoft.com' && pathname.startsWith('/addons')) ||
    lower === 'addons.mozilla.org' ||
    lower === 'accounts.firefox.com' ||
    lower === 'discovery.addons.mozilla.org' ||
    lower === 'testpilot.firefox.com'
  );
}

/**
 * Parses a tab URL and returns its origin metadata if SnapCopy can inject into it.
 * Rejects browser-internal schemes and extension store origins (Chrome, Edge, Firefox).
 */
export function parseSupportedUrl(url?: string): ParsedOrigin | null {
  if (!url) return null;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  if (isRestrictedHost(parsed.hostname, parsed.pathname)) {
    return null;
  }

  return {
    origin: parsed.origin,
    host: parsed.host,
    pattern: `${parsed.protocol}//${parsed.hostname}/*`,
  };
}

/**
 * Computes a `*.baseDomain` wildcard option for multi-label domains.
 * Returns null for localhost, IP literals, single-label hosts, and bare public suffixes.
 */
export function getWildcardOption(parsed: ParsedOrigin): WildcardOption | null {
  let url: URL;
  try {
    url = new URL(parsed.origin);
  } catch {
    return null;
  }

  const hostname = url.hostname.toLowerCase();
  if (isIpOrLocalhost(hostname)) {
    return null;
  }

  const parts = hostname.split('.').filter(Boolean);
  if (parts.length < 2) {
    return null;
  }

  const lastTwo = parts.slice(-2).join('.');
  if (MULTI_PART_TLDS.has(lastTwo)) {
    if (parts.length < 3) {
      return null;
    }
    const baseDomain = parts.slice(-3).join('.');
    return {
      origin: `${url.protocol}//*.${baseDomain}`,
      host: `*.${baseDomain}`,
      pattern: `${url.protocol}//*.${baseDomain}/*`,
    };
  }

  const baseDomain = lastTwo;
  return {
    origin: `${url.protocol}//*.${baseDomain}`,
    host: `*.${baseDomain}`,
    pattern: `${url.protocol}//*.${baseDomain}/*`,
  };
}

/**
 * Checks whether a parsed page URL matches an exact or wildcard site rule.
 */
export function matchesSiteRule(parsed: ParsedOrigin, rule: SiteRule): boolean {
  if (rule.origin === parsed.origin || rule.pattern === parsed.pattern) {
    return true;
  }

  if (!rule.wildcard && !rule.host.startsWith('*.')) {
    return false;
  }

  const match = /^(https?:)\/\/\*\.([^/:]+)$/i.exec(rule.origin);
  if (!match) {
    return false;
  }

  const ruleProtocol = match[1].toLowerCase();
  const baseDomain = match[2].toLowerCase();

  let pageUrl: URL;
  try {
    pageUrl = new URL(parsed.origin);
  } catch {
    return false;
  }

  const pageHost = pageUrl.hostname.toLowerCase();
  return (
    pageUrl.protocol === ruleProtocol &&
    (pageHost === baseDomain || pageHost.endsWith(`.${baseDomain}`))
  );
}

/**
 * Computes a deterministic alphanumeric prefix for dynamic content script IDs.
 */
export function scriptIdPrefixForOrigin(origin: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < origin.length; i++) {
    hash ^= origin.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${SNAPCOPY_SCRIPT_ID_PREFIX}${(hash >>> 0).toString(36)}`;
}

export function cssScriptIdForOrigin(origin: string): string {
  return `${scriptIdPrefixForOrigin(origin)}-css`;
}

export function jsScriptIdForOrigin(origin: string): string {
  return `${scriptIdPrefixForOrigin(origin)}-js`;
}
