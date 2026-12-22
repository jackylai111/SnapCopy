import type { CaptureRect, ExtensionMessage } from '../../shared/types';

const SNIP_CANCEL_KEY = Symbol.for('__snapcopy_snip_cancel__');

const SNIP_CSS = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  cursor: crosshair;
  user-select: none;
}

.backdrop {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.25);
}

.selection {
  position: fixed;
  border: 2px solid #0d9488;
  background: rgba(255, 255, 255, 0.08);
  box-shadow: 0 0 0 9999px rgba(15, 23, 42, 0.38);
  pointer-events: none;
}

.hint {
  position: fixed;
  top: 14px;
  left: 50%;
  transform: translateX(-50%);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 12.5px;
  font-weight: 600;
  padding: 6px 12px;
  border-radius: 999px;
  color: #ffffff;
  background: rgba(17, 24, 39, 0.92);
  border: 1px solid rgba(255, 255, 255, 0.16);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
  pointer-events: none;
  white-space: nowrap;
}
`;

type WindowWithSnip = Window & {
  [SNIP_CANCEL_KEY]?: () => void;
};

function applySnipStyles(shadow: ShadowRoot): void {
  try {
    if (
      typeof CSSStyleSheet !== 'undefined' &&
      'replaceSync' in CSSStyleSheet.prototype &&
      'adoptedStyleSheets' in shadow
    ) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(SNIP_CSS);
      shadow.adoptedStyleSheets = [sheet];
      return;
    }
  } catch {
    // Fallback below
  }
  const style = document.createElement('style');
  style.textContent = SNIP_CSS;
  shadow.appendChild(style);
}

function startRegionSnip(): void {
  const win = window as WindowWithSnip;
  win[SNIP_CANCEL_KEY]?.();

  const container = document.documentElement ?? document.body;
  if (!container) return;

  const host = document.createElement('div');
  host.setAttribute('data-snapcopy-snip', '1');
  const shadow = host.attachShadow({ mode: 'open' });
  applySnipStyles(shadow);

  const backdrop = document.createElement('div');
  backdrop.className = 'backdrop';

  const selection = document.createElement('div');
  selection.className = 'selection';
  selection.hidden = true;

  const hint = document.createElement('div');
  hint.className = 'hint';
  hint.textContent = 'Drag to select area · Esc to cancel';

  shadow.append(backdrop, selection, hint);
  container.appendChild(host);

  let startX = 0;
  let startY = 0;
  let dragging = false;
  let currentRect: Omit<CaptureRect, 'dpr'> = { x: 0, y: 0, width: 0, height: 0 };

  const updateBox = (clientX: number, clientY: number): void => {
    const x = Math.min(startX, clientX);
    const y = Math.min(startY, clientY);
    const width = Math.abs(clientX - startX);
    const height = Math.abs(clientY - startY);
    currentRect = { x, y, width, height };

    backdrop.hidden = true;
    selection.hidden = false;
    selection.style.left = `${x}px`;
    selection.style.top = `${y}px`;
    selection.style.width = `${width}px`;
    selection.style.height = `${height}px`;
    hint.textContent = `${Math.round(width)} × ${Math.round(height)} · Esc to cancel`;
  };

  const cleanup = (): void => {
    window.removeEventListener('mousedown', onMouseDown, true);
    window.removeEventListener('mousemove', onMouseMove, true);
    window.removeEventListener('mouseup', onMouseUp, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('contextmenu', onContextMenu, true);
    host.remove();
    delete win[SNIP_CANCEL_KEY];
  };

  const onMouseDown = (ev: MouseEvent): void => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    dragging = true;
    startX = ev.clientX;
    startY = ev.clientY;
    updateBox(ev.clientX, ev.clientY);
  };

  const onMouseMove = (ev: MouseEvent): void => {
    if (!dragging) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    updateBox(ev.clientX, ev.clientY);
  };

  const onMouseUp = (ev: MouseEvent): void => {
    if (!dragging) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    dragging = false;
    updateBox(ev.clientX, ev.clientY);
    const finalRect: CaptureRect = {
      ...currentRect,
      dpr: window.devicePixelRatio || 1,
    };
    cleanup();

    if (finalRect.width < 8 || finalRect.height < 8) {
      return;
    }

    // Wait two animation frames so Chromium repaints without the selection overlay
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const message: ExtensionMessage = {
          type: 'CAPTURE_REGION_COMPLETE',
          rect: finalRect,
        };
        void chrome.runtime.sendMessage(message).catch(() => {});
      });
    });
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      cleanup();
    }
  };

  const onContextMenu = (ev: MouseEvent): void => {
    ev.preventDefault();
    ev.stopImmediatePropagation();
    cleanup();
  };

  win[SNIP_CANCEL_KEY] = cleanup;
  window.addEventListener('mousedown', onMouseDown, true);
  window.addEventListener('mousemove', onMouseMove, true);
  window.addEventListener('mouseup', onMouseUp, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('contextmenu', onContextMenu, true);
}

startRegionSnip();
