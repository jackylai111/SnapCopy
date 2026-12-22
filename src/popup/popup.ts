import { parseRulesImport, serializeRulesExport } from '../shared/rules-io';
import {
  DEFAULT_OCR_MERGE_LINES,
  FEATURE_CONFIG_KEY,
  getSavedImageSearchEngine,
  getSavedOcrMergeLines,
  getSavedTheme,
  IMAGE_SEARCH_ENGINE_KEY,
  isImageSearchEngineId,
  OCR_MERGE_LINES_KEY,
  saveImageSearchEngine,
  saveOcrMergeLines,
  saveTheme,
  SITE_RULES_KEY,
  THEME_MODE_KEY,
} from '../shared/storage';
import {
  DEFAULT_IMAGE_SEARCH_ENGINE,
  type ActiveUnlockMode,
  type SnapCopyStats,
  type ExtensionMessage,
  type ExtensionResponse,
  type FeatureConfig,
  type ImageSearchEngineId,
  type SiteRule,
  type TabStatus,
  type ThemeMode,
  type UnlockMode,
} from '../shared/types';
import { getImageSearchEngineSpec, IMAGE_SEARCH_ENGINES } from '../viewer/image-search';

const MODE_DESCRIPTIONS: Record<UnlockMode, string> = {
  off: 'Select Standard or Force to unlock text copying on this tab.',
  standard: 'Restores selection, copy/paste, context menu, iframes, and Shadow DOM.',
  force: 'Adds transparent overlay neutralization and dynamic SPA re-lock defense.',
};

const MODE_LABELS: Record<UnlockMode, string> = {
  off: 'Off',
  standard: 'Standard',
  force: 'Force',
};

const versionTag = document.getElementById('version-tag') as HTMLElement | null;
const themeToggleBtn = document.getElementById('theme-toggle-btn') as HTMLButtonElement;
const statusPill = document.getElementById('status-pill') as HTMLElement;
const statusPillText = statusPill.querySelector('.status-pill-text') as HTMLElement;
const siteCard = document.getElementById('site-card') as HTMLElement;
const siteHostEl = document.getElementById('site-host') as HTMLElement;
const restrictedNotice = document.getElementById('restricted-notice') as HTMLElement;
const openViewerBtn = document.getElementById('open-viewer-btn') as HTMLButtonElement;
const controlsSection = document.getElementById('controls-section') as HTMLElement;
const modeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.mode-btn'));
const modeDescription = document.getElementById('mode-description') as HTMLElement;
const pickBtn = document.getElementById('pick-btn') as HTMLButtonElement;
const captureElementBtn = document.getElementById('capture-element-btn') as HTMLButtonElement;
const captureRegionBtn = document.getElementById('capture-region-btn') as HTMLButtonElement;
const captureVisibleBtn = document.getElementById('capture-visible-btn') as HTMLButtonElement;
const captureFullPageBtn = document.getElementById('capture-fullpage-btn') as HTMLButtonElement;
const diagnosticsBar = document.getElementById('diagnostics-bar') as HTMLElement;
const alwaysToggle = document.getElementById('always-toggle') as HTMLInputElement;
const alwaysHost = document.getElementById('always-host') as HTMLElement;
const scopeRow = document.getElementById('scope-row') as HTMLElement;
const scopeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.scope-btn'));
const errorBanner = document.getElementById('error-banner') as HTMLElement;
const optionsEnginePill = document.getElementById('options-engine-pill') as HTMLElement;
const searchEngineSelect = document.getElementById('search-engine-select') as HTMLSelectElement;
const popupMergeLinesToggle = document.getElementById('popup-merge-lines-toggle') as HTMLInputElement;
const featuresCount = document.getElementById('features-count') as HTMLElement;
const featureCheckboxes = Array.from(
  document.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-feature]'),
);
const savedCount = document.getElementById('saved-count') as HTMLElement;
const savedList = document.getElementById('saved-list') as HTMLUListElement;
const savedEmpty = document.getElementById('saved-empty') as HTMLElement;
const exportRulesBtn = document.getElementById('export-rules-btn') as HTMLButtonElement;
const importRulesBtn = document.getElementById('import-rules-btn') as HTMLButtonElement;
const importFileInput = document.getElementById('import-file-input') as HTMLInputElement;
const importStatus = document.getElementById('import-status') as HTMLElement;

let currentStatus: TabStatus | null = null;
let selectedScope: 'exact' | 'wildcard' = 'exact';
let currentTheme: ThemeMode = resolveActiveTheme(null);
let currentSearchEngine: ImageSearchEngineId = DEFAULT_IMAGE_SEARCH_ENGINE;
let currentMergeLines = DEFAULT_OCR_MERGE_LINES;

function populateSearchEngines(): void {
  searchEngineSelect.replaceChildren();
  for (const spec of IMAGE_SEARCH_ENGINES) {
    const opt = document.createElement('option');
    opt.value = spec.id;
    opt.textContent = spec.name;
    searchEngineSelect.appendChild(opt);
  }
}

function applySearchEngineUi(engine: ImageSearchEngineId): void {
  currentSearchEngine = engine;
  searchEngineSelect.value = engine;
  optionsEnginePill.textContent = getImageSearchEngineSpec(engine).name;
}

function applyMergeLinesUi(mergeLines: boolean): void {
  currentMergeLines = mergeLines;
  popupMergeLinesToggle.checked = mergeLines;
}

function resolveActiveTheme(saved: ThemeMode | null): ThemeMode {
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(theme: ThemeMode): void {
  currentTheme = theme;
  document.documentElement.dataset.theme = theme;
  const label = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  themeToggleBtn.setAttribute('aria-label', label);
  themeToggleBtn.setAttribute('title', label);
  themeToggleBtn.setAttribute('aria-pressed', String(theme === 'dark'));
}

function getExplicitTabId(): number | undefined {
  const raw = new URLSearchParams(window.location.search).get('tabId');
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function showError(message: string | null): void {
  if (!message) {
    errorBanner.hidden = true;
    errorBanner.textContent = '';
    return;
  }
  errorBanner.textContent = message;
  errorBanner.hidden = false;
}

async function sendMessage(message: ExtensionMessage): Promise<ExtensionResponse> {
  try {
    const res = (await chrome.runtime.sendMessage(message)) as ExtensionResponse | undefined;
    if (!res) {
      return { ok: false, error: 'Extension background service worker did not respond.' };
    }
    return res;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to communicate with SnapCopy service worker.',
    };
  }
}

function formatDiagnostics(stats: SnapCopyStats): string {
  const parts: string[] = [];
  if (stats.eventsIntercepted > 0) parts.push(`${stats.eventsIntercepted} events`);
  if (stats.watermarksStripped > 0) parts.push(`${stats.watermarksStripped} watermarks`);
  if (stats.overlaysNeutralized > 0) parts.push(`${stats.overlaysNeutralized} overlays`);
  if (stats.shadowRootsUnlocked > 0) parts.push(`${stats.shadowRootsUnlocked} shadows`);
  if (stats.inlineHandlersCleared > 0) parts.push(`${stats.inlineHandlersCleared} inline`);
  return parts.length > 0 ? `Neutralized: ${parts.join(' · ')}` : 'Active · monitoring page';
}

function renderFeatureOptions(config: FeatureConfig): void {
  let enabled = 0;
  for (const checkbox of featureCheckboxes) {
    const key = checkbox.dataset.feature as keyof FeatureConfig | undefined;
    if (!key) continue;
    const val = Boolean(config[key]);
    checkbox.checked = val;
    if (val) enabled += 1;
  }
  featuresCount.textContent = `${enabled}/${featureCheckboxes.length}`;
}

function renderSavedSites(rules: SiteRule[]): void {
  savedCount.textContent = String(rules.length);
  savedList.replaceChildren();
  savedEmpty.hidden = rules.length > 0;

  for (const rule of rules) {
    const li = document.createElement('li');
    li.className = 'saved-item';

    const hostSpan = document.createElement('span');
    hostSpan.className = 'saved-host';
    hostSpan.textContent = rule.host;
    hostSpan.title = rule.origin;

    const actions = document.createElement('div');
    actions.className = 'saved-actions';

    const modeBtn = document.createElement('button');
    modeBtn.type = 'button';
    modeBtn.className = 'mini-btn';
    modeBtn.dataset.mode = rule.mode;
    modeBtn.textContent = rule.mode === 'force' ? 'Force' : 'Std';
    modeBtn.title = `Switch ${rule.host} between Standard and Force`;
    modeBtn.addEventListener('click', () => {
      const nextMode: ActiveUnlockMode = rule.mode === 'standard' ? 'force' : 'standard';
      void handleSaveSiteRule(rule.origin, rule.host, rule.pattern, nextMode, Boolean(rule.wildcard));
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'mini-btn';
    removeBtn.textContent = '×';
    removeBtn.setAttribute('aria-label', `Remove ${rule.host}`);
    removeBtn.addEventListener('click', () => {
      void handleRemoveSiteRule(rule.origin, rule.pattern);
    });

    actions.append(modeBtn, removeBtn);
    li.append(hostSpan, actions);
    savedList.appendChild(li);
  }
}

function getScopeTarget(status: TabStatus): { origin: string; host: string; pattern: string; wildcard: boolean } | null {
  if (selectedScope === 'wildcard' && status.wildcardOption) {
    return { ...status.wildcardOption, wildcard: true };
  }
  if (status.origin && status.host && status.pattern) {
    return { origin: status.origin, host: status.host, pattern: status.pattern, wildcard: false };
  }
  return null;
}

function renderScopeRow(status: TabStatus): void {
  if (!status.wildcardOption) {
    selectedScope = 'exact';
    scopeRow.hidden = true;
    alwaysHost.textContent = status.host ?? 'this site';
    return;
  }

  if (status.siteRule) {
    selectedScope = status.siteRule.wildcard || status.siteRule.host.startsWith('*.') ? 'wildcard' : 'exact';
  }

  scopeRow.hidden = false;
  for (const btn of scopeButtons) {
    const scope = btn.dataset.scope;
    const active = scope === selectedScope;
    btn.setAttribute('aria-pressed', String(active));
    const labelEl = btn.querySelector<HTMLElement>('.btn-label') ?? btn;
    if (scope === 'exact' && status.host) {
      labelEl.textContent = status.host;
    } else if (scope === 'wildcard') {
      labelEl.textContent = status.wildcardOption.host;
    }
  }

  const target = getScopeTarget(status);
  alwaysHost.textContent = target?.host ?? status.host ?? 'this site';
}

function renderStatus(status: TabStatus): void {
  currentStatus = status;

  statusPill.dataset.mode = status.mode;
  statusPillText.textContent = MODE_LABELS[status.mode];

  if (!status.supported) {
    siteCard.hidden = false;
    siteHostEl.textContent = 'Restricted page';
    restrictedNotice.hidden = false;
    openViewerBtn.hidden = false;
    controlsSection.hidden = true;
  } else {
    siteCard.hidden = true;
    siteHostEl.textContent = status.host ?? status.origin ?? status.url;
    restrictedNotice.hidden = true;
    openViewerBtn.hidden = true;
    controlsSection.hidden = false;

    for (const btn of modeButtons) {
      const isSelected = btn.dataset.mode === status.mode;
      btn.setAttribute('aria-checked', String(isSelected));
    }

    modeDescription.textContent = MODE_DESCRIPTIONS[status.mode];

    if (status.mode === 'off') {
      diagnosticsBar.hidden = true;
      diagnosticsBar.textContent = '';
    } else {
      diagnosticsBar.hidden = false;
      diagnosticsBar.textContent = formatDiagnostics(status.stats);
    }

    alwaysToggle.checked = status.siteRule !== null;
    renderScopeRow(status);
  }

  renderFeatureOptions(status.featureConfig);
  renderSavedSites(status.siteRules);
}

async function handleSetTabMode(mode: UnlockMode): Promise<void> {
  if (!currentStatus) return;
  showError(null);

  const response = await sendMessage({
    type: 'SET_TAB_MODE',
    tabId: currentStatus.tabId,
    mode,
  });

  if (!response.ok) {
    showError(response.error);
    return;
  }
  if ('status' in response) {
    if (
      response.status.siteRule &&
      (mode === 'standard' || mode === 'force') &&
      response.status.siteRule.mode !== mode
    ) {
      await handleSaveSiteRule(
        response.status.siteRule.origin,
        response.status.siteRule.host,
        response.status.siteRule.pattern,
        mode,
        Boolean(response.status.siteRule.wildcard),
      );
      return;
    }
    renderStatus(response.status);
  }
}

async function handleSaveSiteRule(
  origin: string,
  host: string,
  pattern: string,
  mode: ActiveUnlockMode,
  wildcard = false,
): Promise<void> {
  showError(null);
  const response = await sendMessage({
    type: 'SAVE_SITE_RULE',
    tabId: currentStatus?.tabId,
    origin,
    host,
    pattern,
    mode,
    wildcard,
  });

  if (!response.ok) {
    showError(response.error);
    return;
  }
  if ('status' in response) {
    renderStatus(response.status);
  }
}

async function handleRemoveSiteRule(origin: string, pattern: string): Promise<void> {
  showError(null);
  const response = await sendMessage({
    type: 'REMOVE_SITE_RULE',
    tabId: currentStatus?.tabId,
    origin,
    pattern,
  });

  if (!response.ok) {
    showError(response.error);
    return;
  }
  if ('status' in response) {
    renderStatus(response.status);
  }
}

for (const btn of modeButtons) {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.mode as UnlockMode | undefined;
    if (mode) {
      void handleSetTabMode(mode);
    }
  });
}

openViewerBtn.addEventListener('click', () => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('viewer.html') }).then(() => {
    if (getExplicitTabId() === undefined) {
      window.close();
    }
  });
});

pickBtn.addEventListener('click', () => {
  if (!currentStatus) return;
  showError(null);
  const tabId = currentStatus.tabId;
  void (async () => {
    const response = await sendMessage({ type: 'START_PICKER', tabId });
    if (!response.ok) {
      showError(response.error);
      return;
    }
    if (getExplicitTabId() === undefined) {
      window.close();
    }
  })();
});

async function triggerCapture(
  type: 'CAPTURE_ELEMENT_START' | 'CAPTURE_REGION_START' | 'CAPTURE_VISIBLE' | 'CAPTURE_FULLPAGE',
): Promise<void> {
  if (!currentStatus) return;
  showError(null);
  const response = await sendMessage({ type, tabId: currentStatus.tabId });
  if (!response.ok) {
    showError(response.error);
    return;
  }
  if (getExplicitTabId() === undefined) {
    window.close();
  }
}

captureElementBtn.addEventListener('click', () => {
  void triggerCapture('CAPTURE_ELEMENT_START');
});

captureRegionBtn.addEventListener('click', () => {
  void triggerCapture('CAPTURE_REGION_START');
});

captureVisibleBtn.addEventListener('click', () => {
  void triggerCapture('CAPTURE_VISIBLE');
});

captureFullPageBtn.addEventListener('click', () => {
  void triggerCapture('CAPTURE_FULLPAGE');
});

for (const btn of scopeButtons) {
  btn.addEventListener('click', () => {
    const scope = btn.dataset.scope as 'exact' | 'wildcard' | undefined;
    if (!scope || !currentStatus) return;
    selectedScope = scope;
    renderScopeRow(currentStatus);

    if (currentStatus.siteRule) {
      const target = getScopeTarget(currentStatus);
      const prevRule = currentStatus.siteRule;
      if (!target || target.origin === prevRule.origin) return;

      void (async () => {
        try {
          const granted = await chrome.permissions.request({ origins: [target.pattern] });
          if (!granted) {
            showError('Wildcard host permission was declined.');
            renderStatus(currentStatus!);
            return;
          }
          await sendMessage({
            type: 'REMOVE_SITE_RULE',
            tabId: currentStatus?.tabId,
            origin: prevRule.origin,
            pattern: prevRule.pattern,
          });
          await handleSaveSiteRule(
            target.origin,
            target.host,
            target.pattern,
            prevRule.mode,
            target.wildcard,
          );
        } catch (err) {
          showError(err instanceof Error ? err.message : 'Unable to switch rule scope.');
        }
      })();
    }
  });
}

alwaysToggle.addEventListener('change', () => {
  if (!currentStatus) {
    alwaysToggle.checked = false;
    return;
  }

  const target = getScopeTarget(currentStatus);
  if (!target) {
    alwaysToggle.checked = false;
    return;
  }

  if (alwaysToggle.checked) {
    const targetMode: ActiveUnlockMode = currentStatus.mode === 'force' ? 'force' : 'standard';
    void (async () => {
      try {
        const granted = await chrome.permissions.request({ origins: [target.pattern] });
        if (!granted) {
          alwaysToggle.checked = false;
          showError('Host permission was declined; per-tab mode remains available.');
          return;
        }
        await handleSaveSiteRule(
          target.origin,
          target.host,
          target.pattern,
          targetMode,
          target.wildcard,
        );
      } catch (err) {
        alwaysToggle.checked = false;
        showError(err instanceof Error ? err.message : 'Unable to request site permission.');
      }
    })();
  } else {
    const rule = currentStatus.siteRule;
    void handleRemoveSiteRule(rule?.origin ?? target.origin, rule?.pattern ?? target.pattern);
  }
});

for (const checkbox of featureCheckboxes) {
  checkbox.addEventListener('change', () => {
    const key = checkbox.dataset.feature as keyof FeatureConfig | undefined;
    if (!key) return;
    showError(null);
    void (async () => {
      const response = await sendMessage({
        type: 'UPDATE_FEATURE_CONFIG',
        tabId: currentStatus?.tabId,
        patch: { [key]: checkbox.checked },
      });
      if (!response.ok) {
        showError(response.error);
        return;
      }
      if ('status' in response) {
        renderStatus(response.status);
      }
    })();
  });
}

searchEngineSelect.addEventListener('change', () => {
  const next = searchEngineSelect.value;
  if (!isImageSearchEngineId(next)) return;
  applySearchEngineUi(next);
  void saveImageSearchEngine(next);
});

popupMergeLinesToggle.addEventListener('change', () => {
  const next = popupMergeLinesToggle.checked;
  applyMergeLinesUi(next);
  void saveOcrMergeLines(next);
});

exportRulesBtn.addEventListener('click', () => {
  if (!currentStatus) return;
  const json = serializeRulesExport(
    currentStatus.featureConfig,
    currentStatus.siteRules,
    currentSearchEngine,
    currentMergeLines,
  );
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'snapcopy-rules.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
});

importRulesBtn.addEventListener('click', () => {
  importFileInput.value = '';
  importFileInput.click();
});

importFileInput.addEventListener('change', () => {
  const file = importFileInput.files?.[0];
  if (!file) return;

  showError(null);
  importStatus.hidden = true;

  void (async () => {
    try {
      const rawText = await file.text();
      const parsed = parseRulesImport(rawText);
      const origins = parsed.siteRules.map((r) => r.pattern);
      if (origins.length > 0) {
        try {
          await chrome.permissions.request({ origins });
        } catch {
          // On Gecko browsers, user-gesture activation may expire after awaiting file.text();
          // proceed so featureConfig and any already-permitted rules still import cleanly.
        }
      }
      const response = await sendMessage({
        type: 'IMPORT_RULES',
        tabId: currentStatus?.tabId,
        featureConfig: parsed.featureConfig,
        siteRules: parsed.siteRules,
        ...(parsed.imageSearchEngine ? { imageSearchEngine: parsed.imageSearchEngine } : {}),
        ...(typeof parsed.ocrMergeLines === 'boolean'
          ? { ocrMergeLines: parsed.ocrMergeLines }
          : {}),
      });
      if (!response.ok) {
        showError(response.error);
        return;
      }
      if ('status' in response) {
        if (parsed.imageSearchEngine) {
          applySearchEngineUi(parsed.imageSearchEngine);
        }
        if (typeof parsed.ocrMergeLines === 'boolean') {
          applyMergeLinesUi(parsed.ocrMergeLines);
        }
        renderStatus(response.status);
        importStatus.textContent = `Imported ${response.status.siteRules.length} saved sites and settings.`;
        importStatus.hidden = false;
      }
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Failed to import rules.');
    }
  })();
});

themeToggleBtn.addEventListener('click', () => {
  const next: ThemeMode = currentTheme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  void saveTheme(next);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (THEME_MODE_KEY in changes) {
    const next = changes[THEME_MODE_KEY].newValue;
    if (next === 'light' || next === 'dark') {
      applyTheme(next);
    }
  }
  if (IMAGE_SEARCH_ENGINE_KEY in changes) {
    const next = changes[IMAGE_SEARCH_ENGINE_KEY].newValue;
    applySearchEngineUi(isImageSearchEngineId(next) ? next : DEFAULT_IMAGE_SEARCH_ENGINE);
  }
  if (OCR_MERGE_LINES_KEY in changes) {
    const next = changes[OCR_MERGE_LINES_KEY].newValue;
    applyMergeLinesUi(typeof next === 'boolean' ? next : DEFAULT_OCR_MERGE_LINES);
  }
  if (FEATURE_CONFIG_KEY in changes || SITE_RULES_KEY in changes) {
    void sendMessage({
      type: 'GET_TAB_STATUS',
      tabId: currentStatus?.tabId ?? getExplicitTabId(),
    }).then((response) => {
      if (response.ok && 'status' in response) {
        renderStatus(response.status);
      }
    });
  }
});

async function init(): Promise<void> {
  showError(null);
  populateSearchEngines();
  applySearchEngineUi(currentSearchEngine);
  applyMergeLinesUi(currentMergeLines);
  if (versionTag) {
    try {
      versionTag.textContent = `v${chrome.runtime.getManifest().version}`;
    } catch {
      // Keep fallback HTML version string if manifest lookup fails
    }
  }
  applyTheme(currentTheme);
  void Promise.all([getSavedTheme(), getSavedImageSearchEngine(), getSavedOcrMergeLines()])
    .then(([savedTheme, savedEngine, savedMergeLines]) => {
      if (savedTheme) applyTheme(savedTheme);
      applySearchEngineUi(savedEngine);
      applyMergeLinesUi(savedMergeLines);
    })
    .catch(() => {
      // Keep defaults if storage read fails
    });

  const response = await sendMessage({
    type: 'GET_TAB_STATUS',
    tabId: getExplicitTabId(),
  });

  if (!response.ok) {
    showError(response.error);
    return;
  }
  if ('status' in response) {
    renderStatus(response.status);
  }
}

void init();
