import { DEFAULT_IMAGE_SEARCH_ENGINE, type ImageSearchEngineId } from '../shared/types';

export const GOOGLE_LENS_UPLOAD_BASE = 'https://lens.google.com/v3/upload';
export const GOOGLE_LENS_URL_SEARCH_BASE = 'https://lens.google.com/uploadbyurl';
export const BING_VISUAL_SEARCH_BASE = 'https://www.bing.com/images/search';
export const YANDEX_IMAGES_SEARCH_BASE = 'https://yandex.com/images/search';
export const TINEYE_SEARCH_BASE = 'https://tineye.com/search';
export const SAUCENAO_SEARCH_BASE = 'https://saucenao.com/search.php';
export const IQDB_SEARCH_BASE = 'https://iqdb.org/';

export const IMAGE_SEARCH_MAX_SIDE = 1600;
export const IMAGE_SEARCH_DIRECT_PNG_MAX_BYTES = 1_500_000;
export const BING_DIRECT_MAX_BYTES = 900_000;

export interface ImageSearchEngineSpec {
  id: ImageSearchEngineId;
  name: string;
  buttonLabel: string;
  contextMenuTitle: string;
  shortHost: string;
}

export const IMAGE_SEARCH_ENGINES: readonly ImageSearchEngineSpec[] = [
  {
    id: 'google',
    name: 'Google Lens',
    buttonLabel: 'Google Search',
    contextMenuTitle: 'Google Search image',
    shortHost: 'Google',
  },
  {
    id: 'bing',
    name: 'Bing Visual Search',
    buttonLabel: 'Bing Search',
    contextMenuTitle: 'Bing Search image',
    shortHost: 'Bing',
  },
  {
    id: 'yandex',
    name: 'Yandex Images',
    buttonLabel: 'Yandex Search',
    contextMenuTitle: 'Yandex Search image',
    shortHost: 'Yandex',
  },
  {
    id: 'tineye',
    name: 'TinEye',
    buttonLabel: 'TinEye Search',
    contextMenuTitle: 'TinEye Search image',
    shortHost: 'TinEye',
  },
  {
    id: 'saucenao',
    name: 'SauceNAO',
    buttonLabel: 'SauceNAO Search',
    contextMenuTitle: 'SauceNAO Search image',
    shortHost: 'SauceNAO',
  },
  {
    id: 'iqdb',
    name: 'IQDB',
    buttonLabel: 'IQDB Search',
    contextMenuTitle: 'IQDB Search image',
    shortHost: 'IQDB',
  },
] as const;

const ENGINE_MAP = new Map<ImageSearchEngineId, ImageSearchEngineSpec>(
  IMAGE_SEARCH_ENGINES.map((spec) => [spec.id, spec]),
);

export function getImageSearchEngineSpec(engine: ImageSearchEngineId): ImageSearchEngineSpec {
  return ENGINE_MAP.get(engine) ?? ENGINE_MAP.get(DEFAULT_IMAGE_SEARCH_ENGINE)!;
}

export interface PreparedImageSearchImage {
  blob: Blob;
  width: number;
  height: number;
  filename: string;
  base64?: string;
}

export function computeUploadDimensions(
  width: number,
  height: number,
  maxSide = IMAGE_SEARCH_MAX_SIDE,
): { width: number; height: number; resized: boolean } {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const safeMax = Math.max(1, Math.round(maxSide));
  const longest = Math.max(safeW, safeH);

  if (longest <= safeMax) {
    return { width: safeW, height: safeH, resized: false };
  }

  const scale = safeMax / longest;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
    resized: true,
  };
}

export function buildImageSearchUploadUrl(
  engine: ImageSearchEngineId,
  lang?: string,
  nowMs = Date.now(),
): string {
  switch (engine) {
    case 'google': {
      const hl = (lang ?? 'en').trim() || 'en';
      const params = new URLSearchParams({
        hl,
        re: 'df',
        st: String(Math.floor(nowMs)),
        ep: 'subb',
      });
      return `${GOOGLE_LENS_UPLOAD_BASE}?${params.toString()}`;
    }
    case 'bing':
      return `${BING_VISUAL_SEARCH_BASE}?view=detailv2&iss=sbiupload&FORM=SBIHMP`;
    case 'yandex':
      return `${YANDEX_IMAGES_SEARCH_BASE}?rpt=imageview`;
    case 'tineye':
      return TINEYE_SEARCH_BASE;
    case 'saucenao':
      return SAUCENAO_SEARCH_BASE;
    case 'iqdb':
      return IQDB_SEARCH_BASE;
  }
}

export function buildImageSearchUrlByUrl(
  engine: ImageSearchEngineId,
  imageUrl: string,
  lang?: string,
): string {
  switch (engine) {
    case 'google': {
      const hl = (lang ?? 'en').trim() || 'en';
      const params = new URLSearchParams({
        url: imageUrl,
        hl,
      });
      return `${GOOGLE_LENS_URL_SEARCH_BASE}?${params.toString()}`;
    }
    case 'bing':
      return `${BING_VISUAL_SEARCH_BASE}?view=detailv2&iss=sbi&FORM=SBIHMP&q=imgurl:${encodeURIComponent(imageUrl)}`;
    case 'yandex': {
      const params = new URLSearchParams({
        rpt: 'imageview',
        url: imageUrl,
      });
      return `${YANDEX_IMAGES_SEARCH_BASE}?${params.toString()}`;
    }
    case 'tineye': {
      const params = new URLSearchParams({ url: imageUrl });
      return `${TINEYE_SEARCH_BASE}?${params.toString()}`;
    }
    case 'saucenao': {
      const params = new URLSearchParams({ url: imageUrl });
      return `${SAUCENAO_SEARCH_BASE}?${params.toString()}`;
    }
    case 'iqdb': {
      const params = new URLSearchParams({ url: imageUrl });
      return `${IQDB_SEARCH_BASE}?${params.toString()}`;
    }
  }
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export async function prepareImageForSearch(
  blob: Blob,
  width: number,
  height: number,
  engine: ImageSearchEngineId = DEFAULT_IMAGE_SEARCH_ENGINE,
  maxSide = IMAGE_SEARCH_MAX_SIDE,
): Promise<PreparedImageSearchImage> {
  const dims = computeUploadDimensions(width, height, maxSide);
  const directSupported = blob.type === 'image/png' || blob.type === 'image/jpeg';
  const maxBytes = engine === 'bing' ? BING_DIRECT_MAX_BYTES : IMAGE_SEARCH_DIRECT_PNG_MAX_BYTES;

  let resultBlob: Blob;
  let filename: string;

  if (!dims.resized && blob.size <= maxBytes && directSupported) {
    resultBlob = blob;
    filename = blob.type === 'image/jpeg' ? 'snapcopy-capture.jpg' : 'snapcopy-capture.png';
  } else {
    const bitmap = await createImageBitmap(blob);
    try {
      const canvas = new OffscreenCanvas(dims.width, dims.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Unable to acquire 2D canvas context for image search upload.');
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, dims.width, dims.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, dims.width, dims.height);
      const quality = engine === 'bing' ? 0.85 : 0.88;
      resultBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      filename = 'snapcopy-capture.jpg';
    } finally {
      bitmap.close();
    }
  }

  const base64 = engine === 'bing' ? await blobToBase64(resultBlob) : undefined;
  return {
    blob: resultBlob,
    width: dims.width,
    height: dims.height,
    filename,
    ...(base64 !== undefined ? { base64 } : {}),
  };
}

function appendHiddenInput(form: HTMLFormElement, doc: Document, name: string, value: string): void {
  const input = doc.createElement('input');
  input.type = 'hidden';
  input.name = name;
  input.value = value;
  form.appendChild(input);
}

function appendFileInput(
  form: HTMLFormElement,
  doc: Document,
  name: string,
  prepared: PreparedImageSearchImage,
): void {
  const fileInput = doc.createElement('input');
  fileInput.type = 'file';
  fileInput.name = name;

  const file = new File([prepared.blob], prepared.filename, {
    type: prepared.blob.type || 'image/png',
  });
  const dt = new DataTransfer();
  dt.items.add(file);
  fileInput.files = dt.files;
  form.appendChild(fileInput);
}

export function createImageSearchUploadForm(
  engine: ImageSearchEngineId,
  prepared: PreparedImageSearchImage,
  uploadUrl: string,
  doc: Document = document,
  target: '_blank' | '_self' = '_blank',
): HTMLFormElement {
  const form = doc.createElement('form');
  form.method = 'POST';
  form.action = uploadUrl;
  form.enctype = 'multipart/form-data';
  form.target = target;
  if (target === '_blank') {
    form.rel = 'noopener';
  }
  form.style.display = 'none';

  switch (engine) {
    case 'google':
      appendFileInput(form, doc, 'encoded_image', prepared);
      appendHiddenInput(form, doc, 'processed_image_dimensions', `${prepared.width},${prepared.height}`);
      break;
    case 'bing':
      appendHiddenInput(form, doc, 'cbir', 'sbi');
      appendHiddenInput(form, doc, 'imgurl', '');
      appendHiddenInput(form, doc, 'imageBin', prepared.base64 ?? '');
      break;
    case 'yandex':
      appendFileInput(form, doc, 'upfile', prepared);
      appendHiddenInput(form, doc, 'prg', '1');
      break;
    case 'tineye':
      appendFileInput(form, doc, 'image', prepared);
      break;
    case 'saucenao':
    case 'iqdb':
      appendFileInput(form, doc, 'file', prepared);
      break;
  }

  return form;
}

export function submitImageToSearchEngine(
  engine: ImageSearchEngineId,
  prepared: PreparedImageSearchImage,
  lang?: string,
  target: '_blank' | '_self' = '_blank',
): void {
  const uploadUrl = buildImageSearchUploadUrl(
    engine,
    lang ?? (typeof navigator !== 'undefined' ? navigator.language : 'en'),
  );
  const form = createImageSearchUploadForm(engine, prepared, uploadUrl, document, target);
  document.body.appendChild(form);
  try {
    form.submit();
  } finally {
    form.remove();
  }
}
