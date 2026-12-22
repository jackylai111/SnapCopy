import { deleteCachedModel, getCachedModel, putCachedModel } from '../shared/capture-db';
import type { OcrLanguageId } from '../shared/types';

export const HF_MODEL_BASE = 'https://huggingface.co/monkt/paddleocr-onnx/resolve/main';
export const DET_MODEL_URL =
  'https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/main/inference.onnx';
export const DET_CACHE_KEY = 'det-v5-mobile';
export const LEGACY_MODEL_KEYS = ['det-v5', 'rec-chinese'] as const;

export interface OcrLanguagePack {
  id: OcrLanguageId;
  label: string;
  cacheKey: string;
  recUrl: string;
  dictUrl: string;
  approxMb: number;
}

export interface FetchAssetOptions {
  minBytes?: number;
  stallTimeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
}

export const OCR_LANGUAGE_PACKS: readonly OcrLanguagePack[] = [
  {
    id: 'chinese',
    label: 'Chinese + EN/JP (PP-OCRv5)',
    cacheKey: 'rec-chinese-v5-mobile',
    recUrl: 'https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec_onnx/resolve/main/inference.onnx',
    dictUrl: `${HF_MODEL_BASE}/languages/chinese/dict.txt`,
    approxMb: 17,
  },
  {
    id: 'english',
    label: 'English (Compact)',
    cacheKey: 'rec-english',
    recUrl: `${HF_MODEL_BASE}/languages/english/rec.onnx`,
    dictUrl: `${HF_MODEL_BASE}/languages/english/dict.txt`,
    approxMb: 8,
  },
  {
    id: 'latin',
    label: 'European Latin (FR/DE/ES/IT)',
    cacheKey: 'rec-latin',
    recUrl: `${HF_MODEL_BASE}/languages/latin/rec.onnx`,
    dictUrl: `${HF_MODEL_BASE}/languages/latin/dict.txt`,
    approxMb: 8,
  },
  {
    id: 'korean',
    label: 'Korean + EN',
    cacheKey: 'rec-korean',
    recUrl: `${HF_MODEL_BASE}/languages/korean/rec.onnx`,
    dictUrl: `${HF_MODEL_BASE}/languages/korean/dict.txt`,
    approxMb: 13,
  },
  {
    id: 'eslav',
    label: 'Cyrillic (RU/UK/BG)',
    cacheKey: 'rec-eslav',
    recUrl: `${HF_MODEL_BASE}/languages/eslav/rec.onnx`,
    dictUrl: `${HF_MODEL_BASE}/languages/eslav/dict.txt`,
    approxMb: 8,
  },
  {
    id: 'arabic',
    label: 'Arabic',
    cacheKey: 'rec-arabic',
    recUrl: `${HF_MODEL_BASE}/languages/arabic/rec.onnx`,
    dictUrl: `${HF_MODEL_BASE}/languages/arabic/dict.txt`,
    approxMb: 9,
  },
  {
    id: 'thai',
    label: 'Thai',
    cacheKey: 'rec-thai',
    recUrl: `${HF_MODEL_BASE}/languages/thai/rec.onnx`,
    dictUrl: `${HF_MODEL_BASE}/languages/thai/dict.txt`,
    approxMb: 8,
  },
];

export function getLanguagePack(id: OcrLanguageId): OcrLanguagePack {
  return OCR_LANGUAGE_PACKS.find((p) => p.id === id) ?? OCR_LANGUAGE_PACKS[0];
}

const LATIN_LANG_PREFIXES = new Set([
  'fr', 'de', 'es', 'it', 'pt', 'nl', 'pl', 'sv', 'da', 'no',
  'nb', 'nn', 'fi', 'cs', 'tr', 'vi', 'ro', 'hu', 'id', 'ms',
]);

const ESLAV_LANG_PREFIXES = new Set(['ru', 'uk', 'bg', 'be', 'sr']);
const ARABIC_LANG_PREFIXES = new Set(['ar', 'fa', 'ur']);

/**
 * Picks the fastest matching default OCR language pack from browser locales.
 * Defaults to the compact English model (8 MB / 97 classes) for Latin/English locales.
 */
export function inferDefaultOcrLanguage(locales?: readonly string[]): OcrLanguageId {
  const candidates =
    locales ??
    (typeof navigator !== 'undefined'
      ? navigator.languages && navigator.languages.length > 0
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : []
      : []);

  for (const raw of candidates) {
    const tag = raw.trim().toLowerCase();
    if (!tag) continue;
    const base = tag.split(/[-_]/)[0];
    if (base === 'zh' || base === 'ja') return 'chinese';
    if (base === 'ko') return 'korean';
    if (ARABIC_LANG_PREFIXES.has(base)) return 'arabic';
    if (base === 'th') return 'thai';
    if (ESLAV_LANG_PREFIXES.has(base)) return 'eslav';
    if (LATIN_LANG_PREFIXES.has(base)) return 'latin';
    if (base === 'en') return 'english';
  }

  return 'english';
}

export function isValidModelBuffer(buffer: ArrayBuffer, minBytes = 16): boolean {
  if (buffer.byteLength < minBytes) {
    return false;
  }

  const headLen = Math.min(128, buffer.byteLength);
  const headText = new TextDecoder('utf-8', { fatal: false })
    .decode(new Uint8Array(buffer, 0, headLen))
    .trimStart()
    .toLowerCase();

  if (
    headText.startsWith('version https://git-lfs') ||
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html') ||
    headText.startsWith('<head') ||
    headText.startsWith('<body')
  ) {
    return false;
  }

  return true;
}

class NonRetryableDownloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableDownloadError';
  }
}

function formatFriendlyDownloadError(err: unknown): Error {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return new Error(
      'You appear to be offline. Connect to the internet once to download the OCR language model, then it stays cached offline.',
    );
  }
  const base = err instanceof Error ? err.message : 'Network error while downloading OCR model.';
  if (base.includes('Check your internet connection')) {
    return new Error(base);
  }
  return new Error(`${base} Check your internet connection and click Select Text (OCR) to retry.`);
}

export async function fetchAssetBufferWithRetry(
  cacheKey: string,
  url: string,
  onProgress?: (loaded: number, total: number) => void,
  options: FetchAssetOptions = {},
): Promise<ArrayBuffer> {
  const minBytes = options.minBytes ?? 16;
  const stallTimeoutMs = options.stallTimeoutMs ?? 30_000;
  const maxRetries = Math.max(0, options.maxRetries ?? 2);
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? 800);

  const attemptFetch = async (): Promise<ArrayBuffer> => {
    const controller = new AbortController();
    let timedOut = false;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;

    const resetStallTimer = () => {
      if (stallTimer !== undefined) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, stallTimeoutMs);
    };

    resetStallTimer();

    let buffer: ArrayBuffer;
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        mode: 'cors',
        credentials: 'omit',
      });
      if (!response.ok) {
        const msg = `Failed to download OCR asset (${response.status}): ${cacheKey}`;
        if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
          throw new NonRetryableDownloadError(msg);
        }
        throw new Error(msg);
      }

      const total = Number(response.headers.get('content-length') ?? 0);
      const reader = response.body?.getReader();

      if (!reader) {
        buffer = await response.arrayBuffer();
        resetStallTimer();
        onProgress?.(buffer.byteLength, buffer.byteLength);
      } else {
        const chunks: Uint8Array[] = [];
        let loaded = 0;
        while (true) {
          const { done, value } = await reader.read();
          resetStallTimer();
          if (done) break;
          if (value) {
            chunks.push(value);
            loaded += value.byteLength;
            onProgress?.(loaded, total);
          }
        }
        const merged = new Uint8Array(loaded);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        buffer = merged.buffer;
      }
    } catch (err) {
      if (err instanceof NonRetryableDownloadError) {
        throw err;
      }
      if (timedOut) {
        throw new Error(`Download timed out while fetching ${cacheKey}.`);
      }
      throw err;
    } finally {
      if (stallTimer !== undefined) clearTimeout(stallTimer);
    }

    if (!isValidModelBuffer(buffer, minBytes)) {
      throw new Error(`Downloaded OCR asset is invalid or truncated: ${cacheKey}.`);
    }

    return buffer;
  };

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await attemptFetch();
    } catch (err) {
      lastErr = err;
      if (err instanceof NonRetryableDownloadError) {
        throw formatFriendlyDownloadError(err);
      }
      if (attempt < maxRetries && retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)));
      }
    }
  }

  throw formatFriendlyDownloadError(lastErr);
}

export async function fetchAssetWithCache(
  cacheKey: string,
  url: string,
  onProgress?: (loaded: number, total: number) => void,
  options: FetchAssetOptions = {},
): Promise<ArrayBuffer> {
  const minBytes = options.minBytes ?? 16;

  const cached = await getCachedModel(cacheKey);
  if (cached) {
    if (isValidModelBuffer(cached, minBytes)) {
      return cached;
    }
    await deleteCachedModel(cacheKey);
  }

  const buffer = await fetchAssetBufferWithRetry(cacheKey, url, onProgress, options);
  await putCachedModel(cacheKey, buffer);
  return buffer;
}

export function parseDictionary(dictBuffer: ArrayBuffer): string[] {
  const text = new TextDecoder('utf-8').decode(dictBuffer);
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.length > 0);
}
