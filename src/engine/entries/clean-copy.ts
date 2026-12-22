import { DEFAULT_FEATURE_CONFIG, type FeatureConfig } from '../../shared/types';
import { stripZeroWidthChars } from '../filters';
import { copyTextToClipboard, getDeepSelectionText } from '../selection';
import { showToast } from '../toast';

export const CLEAN_COPY_CFG_KEY = Symbol.for('__snapcopy_clean_cfg__');

type WindowWithCleanConfig = Window & {
  [CLEAN_COPY_CFG_KEY]?: Partial<FeatureConfig>;
};

const cfg = {
  ...DEFAULT_FEATURE_CONFIG,
  ...(window as WindowWithCleanConfig)[CLEAN_COPY_CFG_KEY],
};

const selected = getDeepSelectionText();
if (selected) {
  const { text: cleaned, removedCount } = cfg.stripWatermarks
    ? stripZeroWidthChars(selected)
    : { text: selected, removedCount: 0 };

  void copyTextToClipboard(cleaned)
    .then(() => {
      if (!cfg.showToasts) return;
      if (removedCount > 0) {
        showToast(`Copied cleanly (stripped ${removedCount} invisible chars)`, 'success');
      } else {
        showToast(`Copied ${cleaned.length} chars cleanly`, 'success');
      }
    })
    .catch(() => {});
}
