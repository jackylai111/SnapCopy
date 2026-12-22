# Contributing to SnapCopy

Thank you for contributing to **SnapCopy**!

## Development Setup

SnapCopy builds with **Deno** (primary) or **Node.js**.

```bash
# Using Deno
deno install
deno task build

# Or using Node.js
npm install
npm run build
```

Load `dist/` via **Developer mode → Load unpacked** in `chrome://extensions/` or `edge://extensions/`.

## Running Checks

Before opening a pull request, make sure all checks pass:

```bash
deno task check        # TypeScript typecheck
deno task build:all    # Production builds (dist/ for Chromium, dist-firefox/ for Firefox)
deno task package:all  # Verify Chromium ZIP + Firefox XPI/source archive generation
```

## Guidelines

- Keep `manifest.json` minimal-permission (`activeTab`, `scripting`, `storage`, `contextMenus`, `offscreen`). Avoid adding `<all_urls>` to `host_permissions` or `debugger`.
- Preserve **zero telemetry** — never send user browsing data, clipboard text, or screenshots externally unless the user explicitly clicks a feature that does so (e.g., **Google Search**).
- Keep extension console output clean: zero warnings or errors in the service worker, popup, viewer, offscreen document, or workers.
