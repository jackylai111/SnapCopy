import { DEFAULT_FEATURE_CONFIG } from '../../shared/types';
import { applyUnlock, installWindowApi } from '../controller';

installWindowApi();
applyUnlock('standard', DEFAULT_FEATURE_CONFIG, { installEarlyHooks: true });
