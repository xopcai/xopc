import { ENDPOINT_PROTOCOL_VERSION, supportsExecutionPlane } from '@xopcai/endpoint-tools-protocol';
import { REALTIME_PROTOCOL_VERSION } from '@xopcai/realtime-protocol';
import { RealtimeConnectionError } from '@xopcai/realtime-client';
import { localGatewayOrigin } from './gateway/local-connection.js';
import { getElectronClientHeaders } from './client-metadata.js';

export const GATEWAY_PROTOCOL_INCOMPATIBLE = 'GATEWAY_PROTOCOL_INCOMPATIBLE';

/** Compare executable contracts, not release labels (dev builds may share a version). */
export async function assertGatewayCompatibility(
  connection: { port?: number; origin?: string; token: string; extraHeaders?: Record<string, string> },
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(`${connection.origin ?? localGatewayOrigin({ port: connection.port! })}/api/endpoint-tools/compatibility`, {
    headers: {
      ...getElectronClientHeaders(),
      Authorization: `Bearer ${connection.token}`,
      ...connection.extraHeaders,
    },
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000),
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`Gateway compatibility check HTTP ${response.status}`);
  }
  const body = await response.json().catch((error) => {
    if (error instanceof SyntaxError) return null;
    throw error;
  });
  if (!response.ok || body?.ok !== true
    || body.payload?.realtimeProtocolVersion !== REALTIME_PROTOCOL_VERSION
    || !supportsExecutionPlane(body.payload?.executionPlane)
    || body.payload?.endpointProtocolVersion !== ENDPOINT_PROTOCOL_VERSION) {
    throw new RealtimeConnectionError(GATEWAY_PROTOCOL_INCOMPATIBLE, false);
  }
}
