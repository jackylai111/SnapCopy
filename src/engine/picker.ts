import type { FeatureConfig } from '../shared/types';
import { isSnapCopyUiElement, isTransparentOverlayCandidate, stripZeroWidthChars } from './filters';
import { copyTextToClipboard } from './selection';
import { showToast } from './toast';

export const PICKER_KEY = Symbol.for('__snapcopy_picker__');
const PICKER_CANCEL_KEY = Symbol.for('__snapcopy_picker_cancel__');

const PICKER_CSS = `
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
`;

type WindowWithPicker = Window & {
  [PICKER_KEY]?: (config: FeatureConfig) => void;
  [PICKER_CANCEL_KEY]?: () => void;
};

function applyPickerStyles(shadow: ShadowRoot): void {
  try {
    if (
      typeof CSSStyleSheet !== 'undefined' &&
      'replaceSync' in CSSStyleSheet.prototype &&
      'adoptedStyleSheets' in shadow
    ) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(PICKER_CSS);
      shadow.adoptedStyleSheets = [sheet];
      return;
    }
  } catch {
    // Fallback to <style>
  }
  const style = document.createElement('style');
  style.textContent = PICKER_CSS;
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

function getElementText(el: Element): string {
  const raw = el instanceof HTMLElement && el.innerText ? el.innerText : el.textContent ?? '';
  return raw.trim();
}

export function startElementPicker(config: FeatureConfig): void {
  const win = window as WindowWithPicker;
  win[PICKER_CANCEL_KEY]?.();

  const container = document.documentElement ?? document.body;
  if (!container) return;

  const host = document.createElement('div');
  host.setAttribute('data-snapcopy-picker', '1');
  const shadow = host.attachShadow({ mode: 'open' });
  applyPickerStyles(shadow);

  const highlight = document.createElement('div');
  highlight.className = 'highlight';
  highlight.hidden = true;

  const label = document.createElement('div');
  label.className = 'label';
  label.hidden = true;

  shadow.append(highlight, label);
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

    const rect = el.getBoundingClientRect();
    highlight.hidden = false;
    highlight.style.top = `${Math.max(0, rect.top)}px`;
    highlight.style.left = `${Math.max(0, rect.left)}px`;
    highlight.style.width = `${Math.max(4, rect.width)}px`;
    highlight.style.height = `${Math.max(4, rect.height)}px`;

    const chars = getElementText(el).length;
    label.hidden = false;
    label.textContent = `<${el.tagName.toLowerCase()}> · ${chars} chars · ↑/↓ step · Esc cancel`;
    const labelTop = rect.top > 30 ? rect.top - 28 : Math.min(window.innerHeight - 28, rect.bottom + 6);
    const labelLeft = Math.max(8, Math.min(window.innerWidth - 260, rect.left));
    label.style.top = `${labelTop}px`;
    label.style.left = `${labelLeft}px`;
  };

  const cleanup = (): void => {
    window.removeEventListener('mousemove', onMouseMove, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('contextmenu', onContextMenu, true);
    document.documentElement.style.cursor = prevCursor;
    host.remove();
    delete win[PICKER_CANCEL_KEY];
  };

  const onMouseMove = (ev: MouseEvent): void => {
    const resolved = resolveElementFromRoot(document, ev.clientX, ev.clientY);
    if (resolved !== currentTarget) {
      stepStack = [];
      updateOverlay(resolved);
    }
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      cleanup();
      if (config.showToasts) {
        showToast('Element picker cancelled', 'info');
      }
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
    cleanup();
    if (!target) return;

    const raw = getElementText(target);
    if (!raw) {
      if (config.showToasts) {
        showToast('Selected element has no copyable text', 'warn');
      }
      return;
    }

    const { text: cleaned, removedCount } = config.stripWatermarks
      ? stripZeroWidthChars(raw)
      : { text: raw, removedCount: 0 };

    void copyTextToClipboard(cleaned)
      .then(() => {
        if (!config.showToasts) return;
        if (removedCount > 0) {
          showToast(`Copied ${cleaned.length} chars (stripped ${removedCount} invisible chars)`, 'success');
        } else {
          showToast(`Copied ${cleaned.length} chars from <${target.tagName.toLowerCase()}>`, 'success');
        }
      })
      .catch(() => {});
  };

  win[PICKER_CANCEL_KEY] = cleanup;
  window.addEventListener('mousemove', onMouseMove, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('contextmenu', onContextMenu, true);

  if (config.showToasts) {
    showToast('Click any element to copy · ↑/↓ step · Esc cancel', 'info');
  }
}
