/**
 * Thin wrapper around Chromium MV3 APIs so platform-specific differences
 * (e.g., future Firefox MV3 support) stay isolated in one module.
 */
export const platform = {
  scripting: {
    insertCSS(tabId: number, files: string[], allFrames = true): Promise<void> {
      return chrome.scripting.insertCSS({
        target: { tabId, allFrames },
        files,
        origin: 'USER',
      });
    },

    removeCSS(tabId: number, files: string[], allFrames = true): Promise<void> {
      return chrome.scripting.removeCSS({
        target: { tabId, allFrames },
        files,
        origin: 'USER',
      });
    },

    executeMainFiles(
      tabId: number,
      files: string[],
      allFrames = true,
    ): Promise<chrome.scripting.InjectionResult[]> {
      return chrome.scripting.executeScript({
        target: { tabId, allFrames },
        files,
        world: 'MAIN',
      });
    },

    executeMainFunc<Args extends unknown[], Result>(
      tabId: number,
      func: (...args: Args) => Result,
      args: Args,
      allFrames = true,
    ) {
      return chrome.scripting.executeScript({
        target: { tabId, allFrames },
        func,
        args,
        world: 'MAIN',
      });
    },

    executeFrameFile(
      tabId: number,
      frameIds: number[] | undefined,
      files: string[],
      world: 'MAIN' | 'ISOLATED' = 'MAIN',
    ): Promise<chrome.scripting.InjectionResult[]> {
      return chrome.scripting.executeScript({
        target: frameIds ? { tabId, frameIds } : { tabId, allFrames: true },
        files,
        world,
      });
    },

    getRegisteredContentScripts(): Promise<chrome.scripting.RegisteredContentScript[]> {
      return chrome.scripting.getRegisteredContentScripts();
    },

    registerContentScripts(scripts: chrome.scripting.RegisteredContentScript[]): Promise<void> {
      return chrome.scripting.registerContentScripts(scripts);
    },

    unregisterContentScripts(ids: string[]): Promise<void> {
      if (ids.length === 0) return Promise.resolve();
      return chrome.scripting.unregisterContentScripts({ ids });
    },
  },

  permissions: {
    getAll(): Promise<chrome.permissions.Permissions> {
      return chrome.permissions.getAll();
    },

    request(origins: string[]): Promise<boolean> {
      return chrome.permissions.request({ origins });
    },

    remove(origins: string[]): Promise<boolean> {
      return chrome.permissions.remove({ origins });
    },
  },

  action: {
    setBadgeText(tabId: number, text: string): Promise<void> {
      return chrome.action.setBadgeText({ tabId, text });
    },

    setBadgeBackgroundColor(tabId: number, color: string): Promise<void> {
      return chrome.action.setBadgeBackgroundColor({ tabId, color });
    },

    setBadgeTextColor(tabId: number, color: string): Promise<void> {
      if (!chrome.action.setBadgeTextColor) return Promise.resolve();
      return chrome.action.setBadgeTextColor({ tabId, color });
    },
  },

  tabs: {
    get(tabId: number): Promise<chrome.tabs.Tab> {
      return chrome.tabs.get(tabId);
    },

    queryActive(): Promise<chrome.tabs.Tab[]> {
      return chrome.tabs.query({ active: true, currentWindow: true });
    },
  },
};
