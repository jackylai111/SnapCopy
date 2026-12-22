# Changelog

All notable changes to **SnapCopy** are documented in this file.

## [1.0.2] — 2026-12-24

### Changed
- **Code cleanup:** Removed unused dead exports, legacy OCR worker `'run'` path, unused `LIST_SITE_RULES` handler, redundant `google-search.ts` wrapper, and deduplicated context-menu toast injection.
- **Privacy documentation:** Updated `PRIVACY.md` to reflect all six selectable reverse image search engines and the new local preferences.
- **Test fixture hygiene:** Replaced remaining real-world sample text and location strings in unit tests with generic synthetic fixtures.

## [1.0.1] — 2026-12-24

### Added
- **Multi-engine reverse image search:** Choose between **Google Lens**, **Bing Visual Search**, **Yandex Images**, **TinEye**, **SauceNAO**, and **IQDB** with zero extra permissions. Selecting an engine automatically updates the right-click context menu title, viewer search button label/tooltip, and handoff tab.
- **Unified Options menu:** Enclosed **Image search engine**, **Merge wrapped OCR lines**, **Feature Options**, and **Saved Sites** inside a single **Options** menu in both the popup and the upper-right corner of the Capture Viewer, with live cross-view syncing and Export/Import JSON round-tripping.
- **Smart OCR paragraph reflow (`Merge lines`):** Enabled by default to merge wrapped lines into clean paragraphs (with CJK space-free joining, Latin de-hyphenation, and preserved paragraph/list/heading breaks) for `Copy All`, the Recognized Text panel, and drag-selection `Ctrl+C`. Includes a live-synced toggle in the Capture Viewer toolbar and both Options menus when exact line breaks are needed.

## [1.0.0] — 2026-12-22

First public release of **SnapCopy** (GPL-3.0), featuring a redesigned crisp viewfinder + Live Text icon and multi-target Chromium & Firefox/Gecko builds.

### Added
- **Instant Google Lens handoff (`lens.html`):** Right-click `SnapCopy ▸ Google Search image` now immediately opens and focuses a lightweight, theme-synced handoff tab (no Capture Viewer toolbar flash and no waiting in the background for Google Lens to respond).
- **Right-click `Extract text from image (OCR)`:** Extracts webpage images using the shared 3-tier smart extractor and opens them directly in the Capture Viewer with auto-OCR.
- **Editable Text Panel (`Text` drawer):** Toggleable side panel in the Capture Viewer to review, edit, and copy recognized OCR text.
- **Recent Captures switcher:** Compact dropdown in the viewer header to switch among recent captures stored in IndexedDB.
- **Space + Drag & middle-mouse panning** for zoomed captures.
- **Auto re-run OCR** when switching the OCR language selector after an initial scan.
- **Context-menu toast notifications** when toggling Unlock Mode from the right-click menu.
- **MB download progress** for first-time OCR model downloads.
- **Firefox & Gecko multi-target build:** Dedicated `--target=firefox` build outputting `dist-firefox/` with event-page MV3 manifest, non-JSPI ONNX Runtime WASM compatibility for Firefox 128+/ESR/Zen/LibreWolf/Floorp, Mozilla restricted-host handling, `.xpi` + AMO reviewer source archive packaging (`deno task package:all`), and zero impact on Chromium bundles.
- **Open-source release automation:** Deno-based GitHub Actions CI (`.github/workflows/ci.yml`), automated tag Release workflow (`.github/workflows/release.yml`), `CONTRIBUTING.md`, and issue templates.

### Changed
- Enabled production **esbuild minification** (`minify: !watch`), reducing JS bundle sizes by ~45–55%.
- Pre-warmed the shared Offscreen OCR engine across **Visible Shot** and **Full Page** captures as well as Region/Element captures.
- Added gentle upscaling for compact crops (`< 480 px`) in text detection to improve small-font OCR accuracy.
- Upgraded `README.md` with badges and promotional showcase slides (`assets/promo/`).

## [0.4.0] — 2026-12-19

### Added
- **1-click Save PDF** (searchable PDF with selectable multilingual text via invisible `3 Tr` text, embedded glyphless TrueType CIDFont, and chunked `/ToUnicode` CMap).
- **Google Search (Google Lens)** button beside **Copy Image** and **Save PNG**, plus right-click **`Google Search image`** with 3-tier smart upload.
- **Pick element to capture** (hover, `↑`/`↓` step, click to crop & OCR).
- **Expandable `SnapCopy ▸` right-click context menu** with synced Unlock Mode radio buttons.
- **DPR-aware 1:1 HiDPI Capture Viewer**, non-overlapping **Copy All** / **Highlight** action bar below screenshots, `Copied ✓` button feedback, and keyboard/trackpad zoom.
- **First-run Welcome page**, resilient OCR model download retries, `PRIVACY.md`, and dual release packaging (`snapcopy-v*.zip` + `snapcopy-beta-v*.zip`).
