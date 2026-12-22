import { DEFAULT_FEATURE_CONFIG } from '../../shared/types';
import { applyUnlock, installWindowApi } from '../controller';

installWindowApi();
applyUnlock('force', DEFAULT_FEATURE_CONFIG, { installEarlyHooks: true });
