# SnapCopy

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-0f766e.svg)](LICENSE)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-4f46e5.svg)](#)
[![Privacy](https://img.shields.io/badge/Telemetry-Zero-0d9488.svg)](PRIVACY.md)

**SnapCopy** is a free, private, open-source browser extension for **Chrome, Edge, Brave, Arc**, and **Firefox (128+, Zen, LibreWolf, Floorp)**. It lets you copy text from websites that disable selection or right-click, grab text from any screenshot or image offline (with Live Text highlighting), save searchable PDFs, and search images with Google Lens — with **zero tracking**.

<p align="center">
  <a href="#easy-installation-no-coding-needed">Install Guide</a> ·
  <a href="#quick-start-guide">Quick Start</a> ·
  <a href="#what-you-can-do">Features</a> ·
  <a href="#how-it-works">How It Works</a> ·
  <a href="#for-developers">For Developers</a>
</p>

<p align="center">
  <img src="assets/promo/01-unlock-copy.png" alt="SnapCopy — Copy Text From Any Restricted Website" width="100%" />
</p>

## Feature Showcase

| Pick Element to Copy or Capture | Local Multilingual Live Text OCR | Right-Click Menu, Themes & GPL-3.0 Privacy |
| :---: | :---: | :---: |
| ![Pick Element to Copy or Capture](assets/promo/02-element-picker.png) | ![Local Multilingual Live Text OCR](assets/promo/03-live-text-ocr.png) | ![SnapCopy Right-Click Menu, Light & Dark Themes, and GPL-3.0 Open Source Privacy](assets/promo/04-context-menu-privacy.png) |

---

## Easy Installation (No Coding Needed)

You don't need any coding tools, terminal commands, or store accounts. Installation takes **about 1 minute**.

### Which file should I download?

Go to the **[Releases page](../../releases)**, scroll down to **Assets**, and download **one** file for your browser:

| Your Browser | File to Download |
| :--- | :--- |
| **Google Chrome, Microsoft Edge, Brave, Arc** | **`snapcopy-beta-v1.0.2.zip`** |
| **Firefox, Zen, LibreWolf, Floorp (128+)** | **`snapcopy-firefox-v1.0.2.xpi`** |

*(You can ignore `snapcopy-v1.0.2.zip` and `snapcopy-source-v1.0.2.zip` — those are only for web store reviewers.)*

---

### Google Chrome, Microsoft Edge, Brave & Arc

1. **Download the ZIP file**
   Open the **[Releases page](../../releases)**, scroll to **Assets**, and click **`snapcopy-beta-v1.0.2.zip`** to save it to your computer.

2. **Unzip it into a permanent folder**
   - **Windows:** Right-click the downloaded ZIP file → choose **Extract All…** → click **Extract**.
   - **Mac:** Double-click the downloaded ZIP file to unzip it.
   - Move the unzipped folder somewhere you won't accidentally clean up (for example, `Documents/SnapCopy`).
   > **Important:** **Do not delete this folder** after installing — your browser reads SnapCopy from it. Also make sure you unzip it first (don't select files from inside a ZIP preview window).

3. **Open your browser's Extensions page**
   Copy and paste the matching address below into your browser's address bar and press **Enter**:
   - **Chrome:** `chrome://extensions/`
   - **Edge:** `edge://extensions/`
   - **Brave:** `brave://extensions/`
   - **Arc:** `arc://extensions/`

4. **Turn ON Developer mode**
   - **Chrome / Brave / Arc:** Flip the **Developer mode** switch in the **top-right corner**.
   - **Edge:** Flip the **Developer mode** switch in the **left sidebar**.
   *(Don't worry — this switch is simply what Chromium browsers require to install free extensions directly from GitHub instead of a web store.)*

5. **Add SnapCopy**
   - Click the **Load unpacked** button.
   - Open your unzipped `SnapCopy` folder and select the **inner `snapcopy` folder** (the folder that has `manifest.json` inside it).
   - Click **Select Folder** (or **Open**). SnapCopy will appear in your extensions list!

6. **Pin it to your toolbar (recommended)**
   - Click the **puzzle-piece icon (🧩)** near the top-right of your browser.
   - Click the **pin icon** next to **SnapCopy** so it's always one click away.

---

### Firefox, Zen, LibreWolf & Floorp (128+)

1. Download **`snapcopy-firefox-v1.0.2.xpi`** from the **[Releases page](../../releases)** *(no need to unzip it)*.
2. Paste `about:debugging#/runtime/this-firefox` into your browser's address bar and press **Enter**.
3. Click **Load Temporary Add-on…** and select the downloaded **`snapcopy-firefox-v1.0.2.xpi`** file.

> **Note for Firefox users:** On standard release Firefox, temporary add-ons are removed when you close the browser until the extension is officially signed on Mozilla Add-ons (AMO).

---

### How to Update SnapCopy Later

Updating keeps all of your **Saved Sites**, **Light/Dark theme**, and **downloaded OCR language models**:

1. Download the newest **`snapcopy-beta-*.zip`** from **[Releases](../../releases)**.
2. Unzip it and **copy/replace** the files inside your existing **`snapcopy`** folder.
3. Open `chrome://extensions/` (or `edge://extensions/` / `brave://extensions/`).
4. Click the **Reload (↻)** button on the **SnapCopy** card.

---

### Common Questions & Troubleshooting

<details>
<summary><strong>Chrome says "Manifest file is missing or unreadable"</strong></summary>
<br />
You likely selected the outer folder instead of the inner one. Open the folder you unzipped, click into the folder named <code>snapcopy</code> (the one directly containing <code>manifest.json</code>), and select that folder in <strong>Load unpacked</strong>.
</details>

<details>
<summary><strong>Why does text recognition (OCR) take a few seconds the very first time?</strong></summary>
<br />
SnapCopy keeps the installer small and runs OCR 100% privately on your device. The first time you scan an image in a new language, it downloads that language's offline model (~8–17 MB) once with a progress indicator. Every scan after that runs completely offline and much faster.
</details>

<details>
<summary><strong>Is SnapCopy safe? Does it track my browsing?</strong></summary>
<br />
Yes — SnapCopy has <strong>zero tracking, zero analytics, and zero ads</strong>. It only runs on tabs you actively click or right-click, and every line of source code is open for inspection under GPL-3.0. See <a href="PRIVACY.md">PRIVACY.md</a> for full details.
</details>

<details>
<summary><strong>Why doesn't SnapCopy work on Chrome settings pages or the Chrome Web Store?</strong></summary>
<br />
All browsers block extensions from modifying internal pages (like <code>chrome://</code> settings or add-on stores) for security. You can still click <strong>Open OCR Viewer</strong> from the SnapCopy popup to paste or drop any screenshot there!
</details>

---

## Quick Start Guide

1. **Copy text from a locked website:**
   Click the **SnapCopy** toolbar icon → choose **Standard** (or **Force** if the page still blocks you with invisible overlays) → highlight and copy normally. Turn on **Always enable** to remember that site automatically.
2. **Copy text from any image or screenshot:**
   Click **Pick element to capture**, **Region OCR**, **Visible Shot**, or **Full Page** — or right-click any webpage image and choose **SnapCopy ▸ Extract text from image (OCR)**. Drag directly across the detected text to select and copy it, or click **Save PDF** for a selectable, searchable PDF.
3. **Search an image with Google Lens:**
   Right-click any webpage image and select **SnapCopy ▸ Google Search image**, or click **Google Search** in the Capture Viewer toolbar.

---

## What You Can Do

- **Minimal Permissions on Install:** Uses `activeTab`, `scripting`, `storage`, `contextMenus`, and `offscreen` (Chromium only). No scary *"Read and change all your data on all websites"* warning.
- **Two Reversible Unlock Modes:**
  - **Standard Mode:** Restores text selection (`user-select: text !important`), bypasses JS `copy` / `cut` / `paste` / `selectstart` / `contextmenu` / `dragstart` and `Ctrl/Cmd + C/A/X/V` blocks, strips invisible zero-width watermarks, unlocks iframes, and handles open Shadow DOMs.
  - **Force Mode:** Adds transparent overlay neutralization, inline `user-select` / `inert` overrides, and protection against dynamic SPA re-locks.
  - **Saved Sites (`document_start`):** Auto-unlocks exact origins or `*.example.com` subdomains (including closed Shadow DOMs), and cleanly restores originals when turned off.
- **Webpage Capture & Multilingual Live-Text OCR:**
  - **Pick Element to Capture:** Hover and click any webpage element (`↑`/`↓` parent/child stepping) to crop its exact bounds and open it straight into auto-OCR.
  - **Region OCR / Visible Shot / Full Page:** Drag-select any area, capture the visible screen, or scroll-and-stitch an entire webpage (automatically hiding sticky/fixed headers across slices).
  - **Fast Local OCR Engine:** Runs **PaddleOCR (PP-OCRv5)** locally via **WebGPU** (with multithreaded **WASM SIMD** fallback), small-crop upscaling for crisp 10–12 px fonts, and a persistent warm **Offscreen Document** pre-warmed across all capture modes.
  - **On-Demand Multilingual Models:** Chinese + EN/JP, English, European Latin, Korean, Cyrillic, Arabic (RTL), and Thai — cached offline in `IndexedDB` after a single download.
- **Crisp 1:1 HiDPI Capture Viewer:**
  - Exact 1:1 physical pixel rendering, non-overlapping **Copy All** and **Highlight** action bar below the screenshot, and transient **`Copied ✓`** feedback.
  - **Save PDF (Searchable PDF):** 1-click download embedding invisible Unicode text (`3 Tr` + glyphless TrueType CIDFont + `/ToUnicode` CMap) with zero font downloads — selectable and `Ctrl+F` searchable across English, CJK, Arabic, Thai, Cyrillic, and emoji.
  - **Google Search (Google Lens):** 1-click reverse image search (auto-optimizing oversized captures to `≤ 1600 px` JPEG while keeping saved PNGs lossless).
  - **Editable Text Panel & Recent Captures:** Toggleable side drawer to edit/copy plain text, plus a switcher for recent captures (auto-expiring after 2 hours).
  - **Smooth Navigation:** `Ctrl/Cmd + + / - / 0`, `Ctrl/Cmd + wheel` zoom, `Space + drag` / middle-mouse pan, and automatic OCR re-run when changing language.
- **Expandable Right-Click `SnapCopy ▸` Menu:**
  - Unlock Modes (`Off` / `Standard` / `Force`) with native radio state and on-page toast feedback.
  - Element pickers, Region OCR, Visible Shot, Full Page, clean selection copying, **`Extract text from image (OCR)`**, and instant **`Google Search image`**.
- **Global Light & Dark Mode:** One-click theme switch synced live across the popup, welcome page, and Capture Viewer.

---

## How It Works

### 1. Architecture & Privacy Boundary

All unlocking, capturing, OCR inference, and PDF generation run **100% locally** inside your browser. External requests happen only when you explicitly trigger a model download or Google Lens search.

```mermaid
flowchart LR
  subgraph Browser["100% Local Browser Boundary"]
    UI["Popup, Welcome & Context Menu"]
    SW["Service Worker (background.js)"]
    Page["Webpage Unlock & Capture Scripts"]
    Off["Warm Offscreen Document (PP-OCRv5 WebGPU / WASM)"]
    Viewer["1:1 Capture Viewer & PDF Writer"]
    DB[("IndexedDB (Captures & Cached Models)")]

    UI --> SW
    SW --> Page
    SW --> Off
    SW --> Viewer
    Page --> DB
    Viewer --> DB
    Viewer <--> Off
  end

  subgraph External["Explicit User-Initiated Requests Only"]
    HF["Hugging Face (One-time ONNX model download)"]
    Lens["Google Lens (User-clicked image search)"]
  end

  Off -. "First-time OCR per language (anonymous)" .-> HF
  Viewer -. "Only when clicking Google Search" .-> Lens
  SW -. "Only via right-click Google Search image" .-> Lens
```

### 2. Capture, Local Live-Text OCR & Export Pipeline

```mermaid
flowchart LR
  subgraph Inputs["Capture Entry Points"]
    E1["Pick Element to Capture"]
    E2["Region OCR"]
    E3["Visible Shot"]
    E4["Full Page Scroll & Stitch"]
    E5["Right-Click Webpage Image"]
  end

  subgraph Engine["Processing (Local)"]
    IDB[("IndexedDB (2h auto-expiry)")]
    OCR["Pre-warmed PP-OCRv5 (Small-crop upscale + WebGPU/WASM)"]
  end

  View["1:1 HiDPI Capture Viewer"]

  subgraph Outputs["Exports & Actions"]
    O1["Live Text Highlight & Copy"]
    O2["Editable Text Drawer"]
    O3["Searchable PDF (3 Tr + ToUnicode)"]
    O4["Copy Image / Save PNG / Google Lens"]
  end

  Inputs --> IDB --> View
  Inputs -. "Pre-warm in parallel" .-> OCR
  View <--> OCR
  View --> Outputs
```

### 3. 3-Tier Smart Image Search Flow (`SnapCopy ▸ Google Search image`)

```mermaid
flowchart TD
  Start["Right-click image -> SnapCopy > Google Search image"]
  T1{"Tier 1: Page-context fetch (includes cookies / handles data & blob URLs)"}
  T2{"Tier 2: Visible-tab crop of the img element"}
  T3{"Tier 3: Public HTTP/HTTPS URL fallback"}
  Lens["Immediately open theme-synced lens.html tab"]
  Post["POST image to lens.google.com/v3/upload"]
  UrlSearch["Open lens.google.com/uploadbyurl"]

  Start --> T1
  T1 -- "Image bytes extracted" --> Lens
  T1 -- "Blocked (e.g. strict CORS)" --> T2
  T2 -- "Element cropped" --> Lens
  T2 -- "Not visible / failed" --> T3
  Lens --> Post
  T3 -- "Public URL available" --> UrlSearch
```

## Permissions at a Glance

| Permission | Why It Is Needed |
| --- | --- |
| `activeTab` | Grants temporary access only to the tab you actively click or right-click. |
| `scripting` | Injects unlock CSS/JS, element pickers, and capture helpers on demand. |
| `storage` | Saves your local theme, OCR language, and Saved Sites rules. |
| `contextMenus` | Adds the expandable `SnapCopy ▸` right-click menu on webpages. |
| `offscreen` | Hosts the persistent local OCR WebGPU/WASM worker for faster repeat scans *(Chromium only)*. |
| `optional_host_permissions` | Requested only if you explicitly enable **Always enable** for a specific site. |

---

## For Developers

### Build from Source

#### Using Deno (Recommended)
```bash
deno install
deno task build:all
```

#### Using Node.js
```bash
npm install
npm run build:all
```

Load `dist/` in Chromium (`chrome://extensions/` → **Developer mode** → **Load unpacked**) or `dist-firefox/manifest.json` in Firefox (`about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…**).

### Development & Testing

| Task | Deno | Node.js |
| --- | --- | --- |
| Generate PNG icons | `deno task icons` | `npm run icons` |
| Build Chromium (`dist/`) | `deno task build` | `npm run build` |
| Build Firefox (`dist-firefox/`) | `deno task build:firefox` | `npm run build:firefox` |
| Build both browsers | `deno task build:all` | `npm run build:all` |
| TypeScript check | `deno task check` | `npm run typecheck` |
| Package Chromium ZIPs | `deno task package` | `npm run package` |
| Package Firefox XPI + source | `deno task package:firefox` | `npm run package:firefox` |
| Package all release artifacts | `deno task package:all` | `npm run package:all` |

### Project Structure

```text
SnapCopy/
├── manifest.json             # Minimal-permission MV3 manifest
├── src/
│   ├── background/           # Service worker, context menus, capture & tab routing
│   ├── engine/               # Standard/Force unlockers, element picker, Shadow DOM & toast
│   ├── capture/              # Element capture, region snip & full-page scroll stitcher
│   ├── ocr/                  # Model manager, warm offscreen host, PP-OCRv5 worker & pipeline
│   ├── viewer/               # 1:1 HiDPI viewer, zoom, searchable PDF writer & Google Lens
│   ├── lens/                 # Instant theme-synced Google Lens POST handoff tab
│   ├── popup/                # Extension popup UI
│   ├── welcome/              # First-run onboarding page
│   └── shared/               # Storage, IndexedDB, origin matching & rules import/export
├── assets/                   # Icons and promotional showcase slides
└── scripts/                  # Icon generator, Firefox manifest transform & packager
```

Build outputs are written to `dist/` (Chromium) and `dist-firefox/` (Firefox/Gecko).

---

## Documentation

- [Changelog](CHANGELOG.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Privacy Policy](PRIVACY.md)

## License

[GNU General Public License v3.0](LICENSE)

### Third-Party Notices

- **ONNX Runtime Web** (`onnxruntime-web`) — MIT License
- **PaddleOCR (PP-OCRv5)** ONNX models (downloaded on demand) — Apache License 2.0
