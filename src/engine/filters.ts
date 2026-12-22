import type { FeatureConfig } from '../shared/types';

export const BLOCKED_EVENTS = [
  'copy',
  'cut',
  'paste',
  'selectstart',
  'contextmenu',
  'dragstart',
] as const;

export const INLINE_HANDLER_PROPS = [
  'oncopy',
  'oncut',
  'onpaste',
  'onselectstart',
  'oncontextmenu',
  'ondragstart',
] as const;

export type BlockedEventType = (typeof BLOCKED_EVENTS)[number];
export type InlineHandlerProp = (typeof INLINE_HANDLER_PROPS)[number];

const TARGET_SHORTCUT_KEYS = new Set(['c', 'a', 'x', 'v']);

const ZERO_WIDTH_REGEX = /[\u200B\u200C\u200D\uFEFF\u2060\u00AD]/g;

const PROTECTED_EDITOR_SELECTOR = [
  '.monaco-editor',
  '.cm-editor',
  '.CodeMirror',
  '.ProseMirror',
  '.ace_editor',
  '.ql-editor',
  '[data-slate-editor="true"]',
  '[data-lexical-editor="true"]',
  '.tox-edit-area',
  '.ck-editor__editable',
  '[contenteditable="true"]',
  '[contenteditable=""]',
].join(', ');

const INTERACTIVE_OR_MEDIA_TAGS = new Set([
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'BUTTON',
  'A',
  'VIDEO',
  'AUDIO',
  'CANVAS',
  'IFRAME',
  'DIALOG',
  'SUMMARY',
]);

export function stripZeroWidthChars(text: string): { text: string; removedCount: number } {
  const cleaned = text.replace(ZERO_WIDTH_REGEX, '');
  return {
    text: cleaned,
    removedCount: text.length - cleaned.length,
  };
}

export function isSnapCopyUiElement(element: Element | null): boolean {
  if (!element) return false;
  return element.closest('[data-snapcopy-toast], [data-snapcopy-picker], [data-snapcopy-snip], [data-snapcopy-element-capture]') !== null;
}

/**
 * Returns true if the target sits inside a code editor or rich-text editor
 * whose own shortcuts and clipboard behavior should not be intercepted.
 * Plain <input> and <textarea> elements return false so paste-blocked forms still work.
 */
export function isInsideProtectedEditor(target: EventTarget | null): boolean {
  if (!target) return false;
  let el: Element | null = null;
  if (target instanceof Element) {
    el = target;
  } else if (typeof Node !== 'undefined' && target instanceof Node) {
    el = target.parentElement;
  }
  if (!el) return false;
  return el.closest(PROTECTED_EDITOR_SELECTOR) !== null;
}

/**
 * Matches only Ctrl/Cmd + C, A, X, or V shortcuts so normal typing
 * and application hotkeys continue to work undisturbed.
 */
export function isCopyPasteSelectShortcut(
  ev: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'key'>,
): boolean {
  if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) {
    return false;
  }
  return TARGET_SHORTCUT_KEYS.has(ev.key.toLowerCase());
}

export function isEventEnabled(eventType: string, config: FeatureConfig): boolean {
  switch (eventType) {
    case 'copy':
    case 'cut':
      return config.copyCut;
    case 'paste':
      return config.paste;
    case 'selectstart':
    case 'dragstart':
      return config.selection;
    case 'contextmenu':
      return config.contextMenu;
    default:
      return false;
  }
}

export function isShortcutEnabled(
  ev: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'key'>,
  config: FeatureConfig,
): boolean {
  if (!isCopyPasteSelectShortcut(ev)) {
    return false;
  }
  const key = ev.key.toLowerCase();
  if (key === 'c' || key === 'x') return config.copyCut;
  if (key === 'v') return config.paste;
  if (key === 'a') return config.selection || config.copyCut;
  return false;
}

export function getEnabledInlineProps(config: FeatureConfig): InlineHandlerProp[] {
  const props: InlineHandlerProp[] = [];
  if (config.copyCut) props.push('oncopy', 'oncut');
  if (config.paste) props.push('onpaste');
  if (config.selection) props.push('onselectstart', 'ondragstart');
  if (config.contextMenu) props.push('oncontextmenu');
  return props;
}

function isVisuallyTransparentBackground(backgroundColor: string): boolean {
  const normalized = backgroundColor.replace(/\s+/g, '').toLowerCase();
  if (!normalized || normalized === 'transparent' || normalized === 'rgba(0,0,0,0)') {
    return true;
  }
  return /^rgba\(\d+,\d+,\d+,0(\.0+)?\)$/.test(normalized);
}

/**
 * Heuristic to detect empty, visually transparent positioned overlays that
 * intercept clicks/selection over underlying text without breaking real UI controls.
 */
export function isTransparentOverlayCandidate(
  element: Element,
  style: Pick<CSSStyleDeclaration, 'position' | 'pointerEvents' | 'opacity' | 'backgroundColor' | 'backgroundImage'>,
  rect: Pick<DOMRect, 'width' | 'height'>,
): boolean {
  if (isSnapCopyUiElement(element)) {
    return false;
  }
  if (INTERACTIVE_OR_MEDIA_TAGS.has(element.tagName)) {
    return false;
  }
  if (element instanceof HTMLElement && element.isContentEditable) {
    return false;
  }
  const role = element.getAttribute('role');
  if (role === 'button' || role === 'link' || role === 'textbox') {
    return false;
  }

  if (style.position !== 'fixed' && style.position !== 'absolute') {
    return false;
  }
  if (style.pointerEvents === 'none') {
    return false;
  }
  if (rect.width < 80 || rect.height < 40) {
    return false;
  }
  if ((element.textContent ?? '').trim().length > 0) {
    return false;
  }

  const opacity = Number.parseFloat(style.opacity || '1');
  const isInvisible = opacity === 0 ||
    (isVisuallyTransparentBackground(style.backgroundColor) &&
      (!style.backgroundImage || style.backgroundImage === 'none'));

  if (!isInvisible) {
    return false;
  }

  if (
    element.querySelector('img, svg, video, canvas, input, button, textarea, select, a, iframe') !== null
  ) {
    return false;
  }

  return true;
}
