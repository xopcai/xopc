import { getCloudCellModelRouterUrl } from '../gateway/cloud-cell/cloud-cell-model-auth.js';
import { resolveConnectedPlatformEndpoint } from '../platform/resolution.js';

export const XOPC_CLOUD_PROVIDER_ID = 'xopc-cloud';
export const DEFAULT_XOPC_MODEL_ROUTER_URL = 'https://router.xopc.ai/v1';

export function resolveXopcModelRouterUrl(override?: string): string {
  return (
    override
    ?? getCloudCellModelRouterUrl()
    ?? process.env.XOPC_MODEL_ROUTER_URL
    ?? resolveConnectedPlatformEndpoint('modelApi')
    ?? DEFAULT_XOPC_MODEL_ROUTER_URL
  ).replace(/\/+$/, '');
}
