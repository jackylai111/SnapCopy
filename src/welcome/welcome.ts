import { getSavedTheme, saveTheme, THEME_MODE_KEY } from '../shared/storage';
import type { ThemeMode } from '../shared/types';

const versionTag = document.getElementById('version-tag') as HTMLElement | null;
const themeToggleBtn = document.getElementById('theme-toggle-btn') as HTMLButtonElement;
const openViewerBtn = document.getElementById('open-ocr-viewer-btn') as HTMLButtonElement;
const closeBtn = document.getElementById('close-btn') as HTMLButtonElement;

function resolveActiveTheme(saved: ThemeMode | null): ThemeMode {
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

let currentTheme: ThemeMode = resolveActiveTheme(null);

function applyTheme(theme: ThemeMode): void {
  currentTheme = theme;
  document.documentElement.dataset.theme = theme;
  const label = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  themeToggleBtn.setAttribute('aria-label', label);
  themeToggleBtn.setAttribute('title', label);
  themeToggleBtn.setAttribute('aria-pressed', String(theme === 'dark'));
}

themeToggleBtn.addEventListener('click', () => {
  const next: ThemeMode = currentTheme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  void saveTheme(next);
});

openViewerBtn.addEventListener('click', () => {
  window.location.href = chrome.runtime.getURL('viewer.html');
});

closeBtn.addEventListener('click', () => {
  window.close();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !(THEME_MODE_KEY in changes)) return;
  const next = changes[THEME_MODE_KEY].newValue;
  if (next === 'light' || next === 'dark') {
    applyTheme(next);
  }
});

async function init(): Promise<void> {
  if (versionTag) {
    try {
      versionTag.textContent = `v${chrome.runtime.getManifest().version}`;
    } catch {
      // Keep fallback HTML version string if manifest lookup fails
    }
  }
  applyTheme(currentTheme);
  try {
    const saved = await getSavedTheme();
    if (saved) applyTheme(saved);
  } catch {
    // Keep system preference if storage read fails
  }
}

void init();
