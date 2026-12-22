import {
  type SnapCopyStats,
  DEFAULT_FEATURE_CONFIG,
  EMPTY_STATS,
  type FeatureConfig,
} from '../shared/types';
import { UNLOCK_CSS } from './css';
import {
  BLOCKED_EVENTS,
  getEnabledInlineProps,
  INLINE_HANDLER_PROPS,
  type InlineHandlerProp,
  isSnapCopyUiElement,
  isEventEnabled,
  isInsideProtectedEditor,
  isShortcutEnabled,
  isTransparentOverlayCandidate,
  stripZeroWidthChars,
} from './filters';
import { getDeepSelectionText } from './selection';
import { showToast, type ToastVariant } from './toast';

export const STATE_KEY = Symbol.for('__snapcopy_state__');
export const API_KEY = Symbol.for('__snapcopy_api__');

interface InlineBackup {
  propValue: unknown;
  hasAttr: boolean;
  attrValue: string | null;
}

type ShadowStyleEntry =
  | { type: 'adopted'; sheet: CSSStyleSheet }
  | { type: 'style'; el: HTMLStyleElement };

interface StylePropBackup {
  prop: string;
  value: string;
  priority: string;
}

export interface ApplyOptions {
  installEarlyHooks?: boolean;
}

export interface SnapCopyWindowApi {
  apply: (mode: 'standard' | 'force', config?: Partial<FeatureConfig>, options?: ApplyOptions) => void;
  updateConfig: (config: Partial<FeatureConfig>) => void;
  disable: () => void;
  getStats: () => SnapCopyStats;
  showToast: (message: string, variant?: ToastVariant) => void;
}

interface SnapCopyState {
  mode: 'standard' | 'force';
  config: FeatureConfig;
  stats: SnapCopyStats;
  captureHandler: (ev: Event) => void;
  keydownHandler: (ev: KeyboardEvent) => void;
  inlineBackups: Map<EventTarget, Map<InlineHandlerProp, InlineBackup>>;
  shadowEntries: Map<ShadowRoot, ShadowStyleEntry>;
  capturedShadowRoots: Set<ShadowRoot>;
  earlyHooksInstalled: boolean;
  isInternalListener: boolean;
  origAttachShadow?: typeof Element.prototype.attachShadow;
  origAddEventListener?: typeof EventTarget.prototype.addEventListener;
  // Force-mode reversible state
  isApplyingForce: boolean;
  observer: MutationObserver | null;
  overlayBackups: Map<HTMLElement, StylePropBackup>;
  userSelectBackups: Map<HTMLElement, StylePropBackup[]>;
  inertBackups: Map<Element, string | null>;
}

type WindowWithSnapCopy = Window & {
  [STATE_KEY]?: SnapCopyState;
  [API_KEY]?: SnapCopyWindowApi;
};

const USER_SELECT_PROPS = ['user-select', '-webkit-user-select', '-moz-user-select', '-ms-user-select'] as const;
const EARLY_GUARDED_EVENTS = new Set<string>([...BLOCKED_EVENTS, 'keydown']);

function getState(): SnapCopyState | undefined {
  return (window as WindowWithSnapCopy)[STATE_KEY];
}

function mergeConfig(config?: Partial<FeatureConfig>): FeatureConfig {
  return { ...DEFAULT_FEATURE_CONFIG, ...config };
}

function backupAndClearInlineHandlers(
  state: SnapCopyState,
  target: EventTarget | null,
  enabledProps: readonly InlineHandlerProp[],
): void {
  if (!target || enabledProps.length === 0) return;
  if (target instanceof Element && isSnapCopyUiElement(target)) return;

  let targetMap = state.inlineBackups.get(target);
  const record = target as unknown as Record<string, unknown>;
  const isElement = target instanceof Element;

  for (const prop of enabledProps) {
    const currentPropValue = record[prop];
    const hasAttr = isElement && target.hasAttribute(prop);
    const attrValue = isElement && hasAttr ? target.getAttribute(prop) : null;

    if (currentPropValue == null && !hasAttr) {
      continue;
    }

    if (!targetMap) {
      targetMap = new Map();
      state.inlineBackups.set(target, targetMap);
    }

    if (!targetMap.has(prop)) {
      targetMap.set(prop, {
        propValue: currentPropValue ?? null,
        hasAttr,
        attrValue,
      });
    }

    try {
      record[prop] = null;
    } catch {
      // Ignore read-only handler properties
    }

    if (isElement && hasAttr) {
      target.removeAttribute(prop);
    }
    state.stats.inlineHandlersCleared += 1;
  }
}

function restoreInlineHandlers(
  state: SnapCopyState,
  propsToKeepDisabled?: Set<InlineHandlerProp>,
): void {
  for (const [target, targetMap] of state.inlineBackups.entries()) {
    const record = target as unknown as Record<string, unknown>;
    const isElement = target instanceof Element;

    for (const [prop, backup] of targetMap.entries()) {
      if (propsToKeepDisabled?.has(prop)) continue;
      if (isElement && backup.hasAttr && backup.attrValue !== null) {
        target.setAttribute(prop, backup.attrValue);
      }
      try {
        record[prop] = backup.propValue;
      } catch {
        // Ignore read-only handler properties
      }
      targetMap.delete(prop);
    }

    if (targetMap.size === 0) {
      state.inlineBackups.delete(target);
    }
  }
}

function walkRootsAndElements(
  root: Document | ShadowRoot | Element,
  onElement: (el: Element) => void,
  onShadowRoot?: (shadow: ShadowRoot) => void,
): void {
  const stack: Array<Document | ShadowRoot | Element> = [root];

  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;

    if (node instanceof Element) {
      if (isSnapCopyUiElement(node)) continue;
      onElement(node);
      if (node.shadowRoot) {
        onShadowRoot?.(node.shadowRoot);
        stack.push(node.shadowRoot);
      }
    }

    const children = node.children;
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i]);
    }
  }
}

function applyCssToShadowRoot(state: SnapCopyState, shadow: ShadowRoot): void {
  if (!state.config.selection) return;

  const existing = state.shadowEntries.get(shadow);
  if (existing) {
    if (existing.type === 'adopted') {
      try {
        if (!shadow.adoptedStyleSheets.includes(existing.sheet)) {
          shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, existing.sheet];
        }
      } catch {
        // Ignore detached shadow roots
      }
    }
    return;
  }

  try {
    if (
      typeof CSSStyleSheet !== 'undefined' &&
      'replaceSync' in CSSStyleSheet.prototype &&
      'adoptedStyleSheets' in shadow
    ) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(UNLOCK_CSS);
      shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
      state.shadowEntries.set(shadow, { type: 'adopted', sheet });
      state.stats.shadowRootsUnlocked += 1;
      return;
    }
  } catch {
    // Fallback to <style> element below if constructible stylesheets are unsupported
  }

  const style = document.createElement('style');
  style.setAttribute('data-snapcopy', '1');
  style.textContent = UNLOCK_CSS;
  shadow.appendChild(style);
  state.shadowEntries.set(shadow, { type: 'style', el: style });
  state.stats.shadowRootsUnlocked += 1;
}

function removeShadowStyles(state: SnapCopyState): void {
  for (const [shadow, entry] of state.shadowEntries.entries()) {
    if (entry.type === 'adopted') {
      try {
        shadow.adoptedStyleSheets = shadow.adoptedStyleSheets.filter((s) => s !== entry.sheet);
      } catch {
        // Ignore detached shadow roots
      }
    } else {
      entry.el.remove();
    }
  }
  state.shadowEntries.clear();
}

function pruneDisconnectedBackups(state: SnapCopyState): void {
  for (const target of state.inlineBackups.keys()) {
    if (target instanceof Node && !target.isConnected) {
      state.inlineBackups.delete(target);
    }
  }
  for (const el of state.overlayBackups.keys()) {
    if (!el.isConnected) {
      state.overlayBackups.delete(el);
    }
  }
  for (const el of state.userSelectBackups.keys()) {
    if (!el.isConnected) {
      state.userSelectBackups.delete(el);
    }
  }
  for (const el of state.inertBackups.keys()) {
    if (!el.isConnected) {
      state.inertBackups.delete(el);
    }
  }
  for (const shadow of state.shadowEntries.keys()) {
    if (!shadow.host.isConnected) {
      state.shadowEntries.delete(shadow);
    }
  }
  for (const shadow of state.capturedShadowRoots) {
    if (!shadow.host.isConnected) {
      state.capturedShadowRoots.delete(shadow);
    }
  }
}

function scanStandardDom(state: SnapCopyState): void {
  pruneDisconnectedBackups(state);
  const enabledProps = getEnabledInlineProps(state.config);

  backupAndClearInlineHandlers(state, window, enabledProps);
  backupAndClearInlineHandlers(state, document, enabledProps);
  backupAndClearInlineHandlers(state, document.documentElement, enabledProps);
  backupAndClearInlineHandlers(state, document.body, enabledProps);

  if (state.config.selection) {
    for (const shadow of state.capturedShadowRoots) {
      applyCssToShadowRoot(state, shadow);
    }
  }

  if (document.documentElement) {
    walkRootsAndElements(
      document.documentElement,
      (el) => {
        backupAndClearInlineHandlers(state, el, enabledProps);
      },
      (shadow) => {
        applyCssToShadowRoot(state, shadow);
      },
    );
  }
}

function overrideInlineUserSelect(state: SnapCopyState, el: HTMLElement): void {
  if (!state.config.selection) return;
  const hasBlockedInline = USER_SELECT_PROPS.some((prop) => {
    const val = el.style.getPropertyValue(prop);
    return val === 'none' || val === 'contain';
  });

  if (!hasBlockedInline) return;

  if (!state.userSelectBackups.has(el)) {
    const backups: StylePropBackup[] = USER_SELECT_PROPS.map((prop) => ({
      prop,
      value: el.style.getPropertyValue(prop),
      priority: el.style.getPropertyPriority(prop),
    }));
    state.userSelectBackups.set(el, backups);
  }

  for (const prop of USER_SELECT_PROPS) {
    el.style.setProperty(prop, 'text', 'important');
  }
}

function restoreInlineUserSelects(state: SnapCopyState): void {
  for (const [el, backups] of state.userSelectBackups.entries()) {
    for (const backup of backups) {
      if (backup.value) {
        el.style.setProperty(backup.prop, backup.value, backup.priority);
      } else {
        el.style.removeProperty(backup.prop);
      }
    }
  }
  state.userSelectBackups.clear();
}

function neutralizeForceElement(state: SnapCopyState, el: Element): void {
  if (isSnapCopyUiElement(el)) return;
  backupAndClearInlineHandlers(state, el, getEnabledInlineProps(state.config));

  if (el.hasAttribute('inert')) {
    if (!state.inertBackups.has(el)) {
      state.inertBackups.set(el, el.getAttribute('inert'));
    }
    el.removeAttribute('inert');
  }

  if (!(el instanceof HTMLElement)) return;

  overrideInlineUserSelect(state, el);

  const computed = window.getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  if (isTransparentOverlayCandidate(el, computed, rect)) {
    if (!state.overlayBackups.has(el)) {
      state.overlayBackups.set(el, {
        prop: 'pointer-events',
        value: el.style.getPropertyValue('pointer-events'),
        priority: el.style.getPropertyPriority('pointer-events'),
      });
      state.stats.overlaysNeutralized += 1;
    }
    el.style.setProperty('pointer-events', 'none', 'important');
  }
}

function runForcePass(state: SnapCopyState, root?: Element): void {
  if (state.isApplyingForce) return;
  pruneDisconnectedBackups(state);
  const target = root ?? document.documentElement;
  if (!target) return;

  state.isApplyingForce = true;
  try {
    walkRootsAndElements(
      target,
      (el) => neutralizeForceElement(state, el),
      (shadow) => applyCssToShadowRoot(state, shadow),
    );
  } finally {
    state.isApplyingForce = false;
  }
}

function cleanupForceMode(state: SnapCopyState): void {
  if (state.observer) {
    state.observer.disconnect();
    state.observer = null;
  }

  state.isApplyingForce = true;
  try {
    for (const [el, backup] of state.overlayBackups.entries()) {
      if (backup.value) {
        el.style.setProperty(backup.prop, backup.value, backup.priority);
      } else {
        el.style.removeProperty(backup.prop);
      }
    }
    state.overlayBackups.clear();

    restoreInlineUserSelects(state);

    for (const [el, attrVal] of state.inertBackups.entries()) {
      el.setAttribute('inert', attrVal ?? '');
    }
    state.inertBackups.clear();
  } finally {
    state.isApplyingForce = false;
  }
}

function startForceMode(state: SnapCopyState): void {
  runForcePass(state);

  if (state.observer || !document.documentElement) return;

  const attributeFilter = ['style', 'inert', ...INLINE_HANDLER_PROPS];
  state.observer = new MutationObserver((mutations) => {
    if (state.isApplyingForce) return;

    state.isApplyingForce = true;
    try {
      let hasRemovals = false;
      for (const mutation of mutations) {
        if (mutation.type === 'attributes' && mutation.target instanceof Element) {
          neutralizeForceElement(state, mutation.target);
        } else if (mutation.type === 'childList') {
          if (mutation.removedNodes.length > 0) {
            hasRemovals = true;
          }
          for (const added of mutation.addedNodes) {
            if (added instanceof Element && !isSnapCopyUiElement(added)) {
              walkRootsAndElements(
                added,
                (el) => neutralizeForceElement(state, el),
                (shadow) => applyCssToShadowRoot(state, shadow),
              );
            }
          }
        }
      }
      if (hasRemovals) {
        pruneDisconnectedBackups(state);
      }
    } finally {
      state.isApplyingForce = false;
    }
  });

  state.observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter,
  });
}

function installEarlyHooks(state: SnapCopyState): void {
  if (state.earlyHooksInstalled) return;
  state.earlyHooksInstalled = true;

  const origAttachShadow = Element.prototype.attachShadow;
  state.origAttachShadow = origAttachShadow;
  Element.prototype.attachShadow = function (init: ShadowRootInit): ShadowRoot {
    const shadow = origAttachShadow.call(this, init);
    const current = getState();
    if (current) {
      current.capturedShadowRoots.add(shadow);
      if (current.config.selection && !isSnapCopyUiElement(this)) {
        applyCssToShadowRoot(current, shadow);
        queueMicrotask(() => {
          const active = getState();
          if (active && active.config.selection) {
            applyCssToShadowRoot(active, shadow);
          }
        });
      }
    }
    return shadow;
  };

  const origAddEventListener = EventTarget.prototype.addEventListener;
  state.origAddEventListener = origAddEventListener;
  EventTarget.prototype.addEventListener = function (
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const current = getState();
    const isCapture = options === true || (typeof options === 'object' && options?.capture === true);

    if (
      current &&
      !current.isInternalListener &&
      listener &&
      isCapture &&
      EARLY_GUARDED_EVENTS.has(type)
    ) {
      const wrapped: EventListener = function (this: unknown, ev: Event) {
        const active = getState();
        if (active && !active.isInternalListener) {
          const enabled = ev.type === 'keydown'
            ? isShortcutEnabled(ev as KeyboardEvent, active.config)
            : isEventEnabled(ev.type, active.config);
          if (enabled && !(active.config.protectEditors && isInsideProtectedEditor(ev.target))) {
            active.stats.eventsIntercepted += 1;
            return;
          }
        }
        if (typeof listener === 'function') {
          return listener.call(this, ev);
        }
        return listener.handleEvent(ev);
      };
      origAddEventListener.call(this, type, wrapped, options);
      return;
    }

    origAddEventListener.call(this, type, listener, options);
  };
}

function uninstallEarlyHooks(state: SnapCopyState): void {
  if (!state.earlyHooksInstalled) return;
  if (state.origAttachShadow) {
    Element.prototype.attachShadow = state.origAttachShadow;
  }
  if (state.origAddEventListener) {
    EventTarget.prototype.addEventListener = state.origAddEventListener;
  }
  state.earlyHooksInstalled = false;
}

function createInitialState(mode: 'standard' | 'force', config: FeatureConfig): SnapCopyState {
  const captureHandler = (ev: Event): void => {
    const current = getState();
    if (!current) return;
    if (!isEventEnabled(ev.type, current.config)) return;
    if (current.config.protectEditors && isInsideProtectedEditor(ev.target)) return;

    ev.stopImmediatePropagation();
    current.stats.eventsIntercepted += 1;

    if (ev.type === 'copy' && current.config.stripWatermarks) {
      const raw = getDeepSelectionText(ev.target);
      if (raw) {
        const { text: cleaned, removedCount } = stripZeroWidthChars(raw);
        const clipData = (ev as ClipboardEvent).clipboardData;
        if (removedCount > 0 && clipData) {
          clipData.setData('text/plain', cleaned);
          ev.preventDefault();
          current.stats.watermarksStripped += removedCount;
          if (current.config.showToasts) {
            showToast(`Copied cleanly (stripped ${removedCount} invisible chars)`, 'success');
          }
        }
      }
    }
  };

  const keydownHandler = (ev: KeyboardEvent): void => {
    const current = getState();
    if (!current) return;
    if (current.config.protectEditors && isInsideProtectedEditor(ev.target)) return;
    if (!isShortcutEnabled(ev, current.config)) return;

    ev.stopImmediatePropagation();
    current.stats.eventsIntercepted += 1;
  };

  const state: SnapCopyState = {
    mode,
    config,
    stats: { ...EMPTY_STATS },
    captureHandler,
    keydownHandler,
    inlineBackups: new Map(),
    shadowEntries: new Map(),
    capturedShadowRoots: new Set(),
    earlyHooksInstalled: false,
    isInternalListener: true,
    isApplyingForce: false,
    observer: null,
    overlayBackups: new Map(),
    userSelectBackups: new Map(),
    inertBackups: new Map(),
  };

  for (const eventType of BLOCKED_EVENTS) {
    window.addEventListener(eventType, captureHandler, true);
  }
  window.addEventListener('keydown', keydownHandler, true);
  state.isInternalListener = false;

  return state;
}

/**
 * Enables or updates SnapCopy in the current frame (`standard` or `force`).
 */
export function applyUnlock(
  mode: 'standard' | 'force',
  config?: Partial<FeatureConfig>,
  options?: ApplyOptions,
): void {
  const nextConfig = mergeConfig(config);
  let state = getState();

  if (!state) {
    state = createInitialState(mode, nextConfig);
    (window as WindowWithSnapCopy)[STATE_KEY] = state;

    if (options?.installEarlyHooks) {
      installEarlyHooks(state);
    }

    if (document.readyState === 'loading') {
      state.isInternalListener = true;
      document.addEventListener(
        'DOMContentLoaded',
        () => {
          const current = getState();
          if (!current) return;
          scanStandardDom(current);
          if (current.mode === 'force') {
            startForceMode(current);
          }
        },
        { once: true },
      );
      state.isInternalListener = false;
    }
  } else {
    state.mode = mode;
    state.config = nextConfig;
    if (options?.installEarlyHooks) {
      installEarlyHooks(state);
    }
  }

  updateUnlockConfig(nextConfig);

  if (mode === 'force') {
    startForceMode(state);
  } else {
    cleanupForceMode(state);
  }
}

/**
 * Updates active feature toggles cleanly on an already-unlocked frame.
 */
export function updateUnlockConfig(config: Partial<FeatureConfig>): void {
  const state = getState();
  if (!state) return;

  state.config = { ...state.config, ...config };

  const enabledProps = new Set(getEnabledInlineProps(state.config));
  restoreInlineHandlers(state, enabledProps);

  if (!state.config.selection) {
    removeShadowStyles(state);
    restoreInlineUserSelects(state);
  }

  scanStandardDom(state);
  if (state.mode === 'force') {
    runForcePass(state);
  }
}

/**
 * Returns diagnostics counters for the current frame.
 */
export function getUnlockStats(): SnapCopyStats {
  const state = getState();
  return state ? { ...state.stats } : { ...EMPTY_STATS };
}

/**
 * Cleanly reverses all listeners, inline handler overrides, Shadow DOM styles,
 * early prototype hooks, and Force Mode modifications without reloading the page.
 */
export function disableUnlock(): void {
  const state = getState();
  if (!state) return;

  cleanupForceMode(state);

  for (const eventType of BLOCKED_EVENTS) {
    window.removeEventListener(eventType, state.captureHandler, true);
  }
  window.removeEventListener('keydown', state.keydownHandler, true);

  uninstallEarlyHooks(state);
  restoreInlineHandlers(state);
  removeShadowStyles(state);

  delete (window as WindowWithSnapCopy)[STATE_KEY];
}

export function installWindowApi(): SnapCopyWindowApi {
  const win = window as WindowWithSnapCopy;
  if (!win[API_KEY]) {
    win[API_KEY] = {
      apply: applyUnlock,
      updateConfig: updateUnlockConfig,
      disable: disableUnlock,
      getStats: getUnlockStats,
      showToast,
    };
  }
  return win[API_KEY];
}
