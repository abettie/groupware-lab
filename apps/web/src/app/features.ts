import { account, auth } from '../features/auth/index.ts';
import { system, systemAuth } from '../features/system/index.ts';
import type { FeatureDefinition } from '../shared/layout/types.ts';

/** 機能を作ったら、ここに 1 行を足す */
export const features: FeatureDefinition[] = [auth, account, systemAuth, system];
