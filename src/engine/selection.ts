export function getDeepSelectionText(target?: EventTarget | null): string {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    const start = target.selectionStart;
    const end = target.selectionEnd;
    if (typeof start === 'number' && typeof end === 'number' && end > start) {
      return target.value.slice(start, end);
    }
  }

  const topSelection = window.getSelection()?.toString() ?? '';
  if (topSelection.length > 0) {
    return topSelection;
  }

  let root: Document | ShadowRoot = document;
  let active = document.activeElement;
  while (active && active.shadowRoot) {
    root = active.shadowRoot;
    const shadowGetSelection = (root as unknown as { getSelection?: () => Selection | null }).getSelection;
    if (typeof shadowGetSelection === 'function') {
      const selText = shadowGetSelection.call(root)?.toString() ?? '';
      if (selText.length > 0) return selText;
    }
    active = root.activeElement;
  }

  return '';
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (!text) return;

  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall back to hidden textarea + execCommand
    }
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  (document.body ?? document.documentElement)?.appendChild(textarea);
  textarea.select();
  try {
    document.execCommand('copy');
  } finally {
    textarea.remove();
  }
}
