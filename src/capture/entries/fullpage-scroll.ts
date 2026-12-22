const FULLPAGE_API_KEY = Symbol.for('__snapcopy_fullpage__');

export interface FullPageMetrics {
  scrollHeight: number;
  scrollWidth: number;
  innerHeight: number;
  innerWidth: number;
  dpr: number;
}

export interface FullPageHelperApi {
  prepare: () => FullPageMetrics;
  scrollTo: (y: number, hideFixed: boolean) => Promise<{ scrollY: number }>;
  restore: () => void;
}

type GlobalWithFullPage = typeof globalThis & {
  [FULLPAGE_API_KEY]?: FullPageHelperApi;
};

function installFullPageHelper(): void {
  const g = globalThis as GlobalWithFullPage;
  if (g[FULLPAGE_API_KEY]) return;

  let savedScrollX = 0;
  let savedScrollY = 0;
  const hiddenFixed = new Map<HTMLElement, { value: string; priority: string }>();

  const hideStickyAndFixed = (): void => {
    const elements = document.querySelectorAll('*');
    for (const el of elements) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.hasAttribute('data-snapcopy-toast') || el.hasAttribute('data-snapcopy-picker')) continue;
      const pos = window.getComputedStyle(el).position;
      if (pos === 'fixed' || pos === 'sticky') {
        if (!hiddenFixed.has(el)) {
          hiddenFixed.set(el, {
            value: el.style.getPropertyValue('visibility'),
            priority: el.style.getPropertyPriority('visibility'),
          });
        }
        el.style.setProperty('visibility', 'hidden', 'important');
      }
    }
  };

  const waitTwoFrames = (): Promise<void> =>
    new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const timer = setTimeout(finish, 80);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          clearTimeout(timer);
          finish();
        }),
      );
    });

  g[FULLPAGE_API_KEY] = {
    prepare(): FullPageMetrics {
      savedScrollX = window.scrollX;
      savedScrollY = window.scrollY;
      const docEl = document.documentElement;
      const body = document.body;
      const scrollHeight = Math.max(
        docEl?.scrollHeight ?? 0,
        body?.scrollHeight ?? 0,
        window.innerHeight,
      );
      const scrollWidth = Math.max(
        docEl?.scrollWidth ?? 0,
        body?.scrollWidth ?? 0,
        window.innerWidth,
      );
      return {
        scrollHeight,
        scrollWidth,
        innerHeight: window.innerHeight,
        innerWidth: window.innerWidth,
        dpr: window.devicePixelRatio || 1,
      };
    },

    async scrollTo(y: number, hideFixed: boolean): Promise<{ scrollY: number }> {
      if (hideFixed) {
        hideStickyAndFixed();
      }
      window.scrollTo({ top: y, left: 0, behavior: 'instant' as ScrollBehavior });
      await waitTwoFrames();
      return { scrollY: window.scrollY };
    },

    restore(): void {
      for (const [el, backup] of hiddenFixed.entries()) {
        if (backup.value) {
          el.style.setProperty('visibility', backup.value, backup.priority);
        } else {
          el.style.removeProperty('visibility');
        }
      }
      hiddenFixed.clear();
      window.scrollTo({ top: savedScrollY, left: savedScrollX, behavior: 'instant' as ScrollBehavior });
    },
  };
}

installFullPageHelper();
