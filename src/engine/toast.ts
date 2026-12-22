const TOAST_TIMER_KEY = Symbol.for('__snapcopy_toast_timer__');

const TOAST_CSS = `
:host {
  all: initial;
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 2147483647;
  pointer-events: none;
}

.toast {
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.35;
  padding: 9px 13px;
  border-radius: 10px;
  color: #ffffff;
  background: rgba(17, 24, 39, 0.94);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 320px;
  opacity: 1;
  transform: translateY(0);
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  background: #2dd4bf;
}

.toast[data-variant='success'] .dot {
  background: #34d399;
}

.toast[data-variant='warn'] .dot {
  background: #fbbf24;
}
`;

export type ToastVariant = 'info' | 'success' | 'warn';

type WindowWithToastTimer = Window & {
  [TOAST_TIMER_KEY]?: number;
};

function applyToastStyles(shadow: ShadowRoot): void {
  try {
    if (
      typeof CSSStyleSheet !== 'undefined' &&
      'replaceSync' in CSSStyleSheet.prototype &&
      'adoptedStyleSheets' in shadow
    ) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(TOAST_CSS);
      shadow.adoptedStyleSheets = [sheet];
      return;
    }
  } catch {
    // Fallback to <style> below
  }
  const style = document.createElement('style');
  style.textContent = TOAST_CSS;
  shadow.appendChild(style);
}

/**
 * Displays a brief, non-interactive Shadow DOM toast notification in the bottom-right corner.
 */
export function showToast(message: string, variant: ToastVariant = 'info'): void {
  const container = document.documentElement ?? document.body;
  if (!container) return;

  const existing = document.querySelector('[data-snapcopy-toast="1"]');
  existing?.remove();

  const win = window as WindowWithToastTimer;
  if (win[TOAST_TIMER_KEY] !== undefined) {
    window.clearTimeout(win[TOAST_TIMER_KEY]);
  }

  const host = document.createElement('div');
  host.setAttribute('data-snapcopy-toast', '1');
  const shadow = host.attachShadow({ mode: 'open' });
  applyToastStyles(shadow);

  const pill = document.createElement('div');
  pill.className = 'toast';
  pill.dataset.variant = variant;

  const dot = document.createElement('span');
  dot.className = 'dot';

  const text = document.createElement('span');
  text.textContent = message;

  pill.append(dot, text);
  shadow.appendChild(pill);
  container.appendChild(host);

  win[TOAST_TIMER_KEY] = window.setTimeout(() => {
    host.remove();
    delete win[TOAST_TIMER_KEY];
  }, 2200);
}
