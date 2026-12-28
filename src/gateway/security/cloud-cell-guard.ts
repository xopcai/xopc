import type { Context, MiddlewareHandler } from 'hono';

import { isCloudCellMode } from './cloud-edge-assertion.js';

export const CLOUD_CELL_UNAVAILABLE_CODE = 'unavailable_in_cloud_cell';

/**
 * Returns a consistent 403 JSON response when a self-hosted / local-host-only
 * capability is invoked inside a hosted XOPC Cloud Cell (`XOPC_CLOUD_CELL=true`).
 */
export function cloudCellUnavailableResponse(c: Context, feature: string): Response {
  return c.json(
    {
      ok: false,
      error: CLOUD_CELL_UNAVAILABLE_CODE,
      code: CLOUD_CELL_UNAVAILABLE_CODE,
      message: `${feature} is not available in XOPC Cloud.`,
    },
    403,
  );
}

/**
 * Hono middleware that rejects requests with 403 when running inside a hosted
 * Cloud Cell (`XOPC_CLOUD_CELL=true`).
 */
export function rejectInCloudCell(feature: string): MiddlewareHandler {
  return async (c, next) => {
    if (isCloudCellMode()) {
      return cloudCellUnavailableResponse(c, feature);
    }
    return next();
  };
}
