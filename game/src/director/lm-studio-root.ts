import { LM_STUDIO_URL } from 'arc-director';

/** Where LM Studio answers: through the dev server's `/inference` proxy, or straight from a hosted build (LM Studio's CORS must be on). */
export const LM_STUDIO_ROOT = import.meta.env.DEV ? '/inference' : LM_STUDIO_URL.replace(/\/v1$/, '');
