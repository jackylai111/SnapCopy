import { isSnapCopyUiElement, isTransparentOverlayCandidate } from '../../engine/filters';
import type { ExtensionMessage } from '../../shared/types';
import { clampElementRectToViewport } from '../stitch';

const ELEMENT_CAPTURE_CANCEL_KEY = Symbol.for('__snapcopy_element_capture_cancel__');

const ELEMENT_CAPTURE_CSS = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  pointer-events: none;
}

.highlight {
  position: fixed;
  box-sizing: border-box;
  border: 2px solid #0d9488;
  background: rgba(13, 148, 136, 0.14);
  border-radius: 4px;
  pointer-events: none;
  transition: top 0.05s ease, left 0.05s ease, width 0.05s ease, height 0.05s ease;
}

.label {
  position: fixed;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 11.5px;
  font-weight: 600;
  padding: 4px 9px;
  border-radius: 6px;
  background: #111827;
  color: #ffffff;
  border: 1px solid rgba(255, 255, 255, 0.15);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
  pointer-events: none;
  white-space: nowrap;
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

type WindowWithElementCapture = Window & {
  [ELEMENT_CAPTURE_CANCEL_KEY]?: () => void;
};

function applyStyles(shadow: ShadowRoot): void {
  try {
    if (
      typeof CSSStyleSheet !== 'undefined' &&
      'replaceSync' in CSSStyleSheet.prototype &&
      'adoptedStyleSheets' in shadow
    ) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(ELEMENT_CAPTURE_CSS);
      shadow.adoptedStyleSheets = [sheet];
      return;
    }
  } catch {
    // Fallback to <style>
  }
  const style = document.createElement('style');
  style.textContent = ELEMENT_CAPTURE_CSS;
  shadow.appendChild(style);
}

function resolveElementFromRoot(root: Document | ShadowRoot, x: number, y: number): Element | null {
  const stack = typeof root.elementsFromPoint === 'function' ? root.elementsFromPoint(x, y) : [];
  for (const el of stack) {
    if (isSnapCopyUiElement(el)) continue;
    if (el instanceof HTMLElement) {
      const computed = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (isTransparentOverlayCandidate(el, computed, rect)) {
        continue;
      }
    }
    if (el.shadowRoot) {
      const nested = resolveElementFromRoot(el.shadowRoot, x, y);
      if (nested) return nested;
    }
    if (el !== document.documentElement && el !== document.body) {
      return el;
    }
  }
  return document.body ?? document.documentElement;
}

function startElementCapture(): void {
  const win = window as WindowWithElementCapture;
  win[ELEMENT_CAPTURE_CANCEL_KEY]?.();

  const container = document.documentElement ?? document.body;
  if (!container) return;

  const host = document.createElement('div');
  host.setAttribute('data-snapcopy-element-capture', '1');
  const shadow = host.attachShadow({ mode: 'open' });
  applyStyles(shadow);

  const highlight = document.createElement('div');
  highlight.className = 'highlight';
  highlight.hidden = true;

  const label = document.createElement('div');
  label.className = 'label';
  label.hidden = true;

  const hint = document.createElement('div');
  hint.className = 'hint';
  hint.textContent = 'Click any element to capture & OCR · ↑/↓ step · Esc cancel';

  shadow.append(highlight, label, hint);
  container.appendChild(host);

  const prevCursor = document.documentElement.style.cursor;
  document.documentElement.style.cursor = 'crosshair';

  let currentTarget: Element | null = null;
  let stepStack: Element[] = [];

  const updateOverlay = (el: Element | null): void => {
    currentTarget = el;
    if (!el) {
      highlight.hidden = true;
      label.hidden = true;
      return;
    }

    const rawRect = el.getBoundingClientRect();
    const clamped = clampElementRectToViewport(
      rawRect,
      window.innerWidth,
      window.innerHeight,
      window.devicePixelRatio || 1,
    );

    const top = clamped ? clamped.y : Math.max(0, rawRect.top);
    const left = clamped ? clamped.x : Math.max(0, rawRect.left);
    const width = clamped ? clamped.width : Math.max(4, rawRect.width);
    const height = clamped ? clamped.height : Math.max(4, rawRect.height);

    highlight.hidden = false;
    highlight.style.top = `${top}px`;
    highlight.style.left = `${left}px`;
    highlight.style.width = `${width}px`;
    highlight.style.height = `${height}px`;

    label.hidden = false;
    label.textContent = `<${el.tagName.toLowerCase()}> · ${Math.round(width)} × ${Math.round(height)} · ↑/↓ step · Esc cancel`;
    const labelTop = top > 56 ? top - 28 : Math.min(window.innerHeight - 28, top + height + 6);
    const labelLeft = Math.max(8, Math.min(window.innerWidth - 280, left));
    label.style.top = `${labelTop}px`;
    label.style.left = `${labelLeft}px`;
  };

  const cleanup = (): void => {
    window.removeEventListener('mousemove', onMouseMove, true);
    window.removeEventListener('scroll', onViewportChange, true);
    window.removeEventListener('resize', onViewportChange, true);
    window.removeEventListener('mousedown', onMouseDown, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('contextmenu', onContextMenu, true);
    document.documentElement.style.cursor = prevCursor;
    host.remove();
    delete win[ELEMENT_CAPTURE_CANCEL_KEY];
  };

  const onMouseMove = (ev: MouseEvent): void => {
    const resolved = resolveElementFromRoot(document, ev.clientX, ev.clientY);
    if (resolved !== currentTarget) {
      stepStack = [];
      updateOverlay(resolved);
    }
  };

  const onViewportChange = (): void => {
    if (currentTarget) {
      updateOverlay(currentTarget);
    }
  };

  const onMouseDown = (ev: MouseEvent): void => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      cleanup();
      return;
    }

    if (ev.key === 'ArrowUp' && currentTarget) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      const parent = currentTarget.parentElement;
      if (parent && parent !== document.documentElement) {
        stepStack.push(currentTarget);
        updateOverlay(parent);
      }
      return;
    }

    if (ev.key === 'ArrowDown' && stepStack.length > 0) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      const child = stepStack.pop() ?? null;
      if (child) {
        updateOverlay(child);
      }
    }
  };

  const onContextMenu = (ev: MouseEvent): void => {
    ev.preventDefault();
    ev.stopImmediatePropagation();
    cleanup();
  };

  const onClick = (ev: MouseEvent): void => {
    ev.preventDefault();
    ev.stopImmediatePropagation();

    const target = currentTarget ?? resolveElementFromRoot(document, ev.clientX, ev.clientY);
    if (!target) {
      cleanup();
      return;
    }

    const rawRect = target.getBoundingClientRect();
    const fitsInViewport =
      rawRect.width <= window.innerWidth && rawRect.height <= window.innerHeight;
    const partiallyOutside =
      rawRect.left < 0 ||
      rawRect.top < 0 ||
      rawRect.right > window.innerWidth ||
      rawRect.bottom > window.innerHeight;

    if (fitsInViewport && partiallyOutside) {
      target.scrollIntoView({
        block: 'nearest',
        inline: 'nearest',
        behavior: 'instant' as ScrollBehavior,
      });
    }

    cleanup();

    // Wait two animation frames so Chromium repaints without the highlight overlay
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const finalRect = clampElementRectToViewport(
          target.getBoundingClientRect(),
          window.innerWidth,
          window.innerHeight,
          window.devicePixelRatio || 1,
        );
        if (!finalRect) return;
        const message: ExtensionMessage = {
          type: 'CAPTURE_REGION_COMPLETE',
          rect: finalRect,
        };
        void chrome.runtime.sendMessage(message).catch(() => {});
      });
    });
  };

  win[ELEMENT_CAPTURE_CANCEL_KEY] = cleanup;
  window.addEventListener('mousemove', onMouseMove, true);
  window.addEventListener('scroll', onViewportChange, true);
  window.addEventListener('resize', onViewportChange, true);
  window.addEventListener('mousedown', onMouseDown, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('contextmenu', onContextMenu, true);
}

startElementCapture();
