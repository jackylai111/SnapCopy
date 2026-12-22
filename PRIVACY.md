# Privacy Policy — SnapCopy

**Last updated:** 2026-12-24

SnapCopy is an open-source, privacy-first browser extension designed to run **100% locally** on your device.

## Data Collection
- **No analytics, telemetry, or tracking.** SnapCopy does not collect, sell, share, or transmit your browsing history, page text, clipboard contents, or screenshots to any developer-operated server.

## Local Storage
All data created by SnapCopy stays inside your browser:
- **`chrome.storage.local`:** Stores your saved site rules (origins and unlock mode), feature toggles, preferred OCR language, preferred image search engine, OCR line-merge toggle, and light/dark theme choice.
- **`IndexedDB` (`snapcopy_captures_v1`):**
  - Temporarily stores screenshots so the Capture Viewer can open them. Captures automatically expire after **2 hours** (at most 10 recent captures are kept).
  - Caches downloaded OCR language model files locally for offline reuse. You can delete cached models anytime from the trash-can button in the Capture Viewer.

## Network Requests
SnapCopy makes **no** network requests during normal page unlocking or screenshot viewing.

Only two optional, user-initiated external requests exist:
1. **First-time OCR model download:** When you run **Select Text (OCR)** for the first time for a language, SnapCopy downloads open-source PaddleOCR PP-OCRv5 ONNX model files directly from `huggingface.co` (anonymously, with `credentials: 'omit'`). After caching, OCR runs entirely offline inside your browser via WebGPU or WebAssembly.
2. **Reverse Image Search:** Images and screenshots stay 100% local unless you explicitly click the image search button in the Capture Viewer or **SnapCopy ▸ [Engine] Search image** on a webpage image, which sends that single image directly to the engine you selected in **Options**: **Google Lens** (`lens.google.com`), **Bing Visual Search** (`bing.com`), **Yandex Images** (`yandex.com`), **TinEye** (`tineye.com`), **SauceNAO** (`saucenao.com`), or **IQDB** (`iqdb.org`).

## Permissions Used
- `activeTab` & `scripting`: Unlocks copying and captures screenshots only on tabs you actively interact with.
- `optional_host_permissions` (`http://*/*`, `https://*/*`): Requested only if you explicitly enable **Always enable** for a specific site.
- `storage`: Saves your local preferences and site rules.
- `contextMenus`: Adds the expandable `SnapCopy ▸` right-click menu on webpages.
- `offscreen`: Keeps the local OCR WebGPU/WASM worker warm across captures to speed up repeat OCR.

## Contact & Source Code
SnapCopy is GPL-3.0 licensed open-source software. You can inspect every line of code in this repository before installing or sharing it.
