import type { Api, Model } from '@earendil-works/pi-ai';

/**
 * Local catalog supplements beyond pi-ai built-ins.
 * Keep this list narrow: full provider catalogs should come from pi-ai.
 */
export function getSupplementalModels(): Model<Api>[] {
  return [];
}
