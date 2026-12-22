import { PICKER_KEY, startElementPicker } from '../picker';
import type { FeatureConfig } from '../../shared/types';

(window as Window & { [PICKER_KEY]?: (config: FeatureConfig) => void })[PICKER_KEY] =
  startElementPicker;
