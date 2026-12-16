import { createHash } from 'node:crypto';
import type { EndpointContextView, LocationShareSummary } from '@xopcai/endpoint-tools-protocol';

import { getEndpointDeviceSettings } from '../storage/sqlite/endpoint-device-settings-repository.js';
import type { AgentSourceContext } from '../agent/source-context/types.js';
import type { GatewayPrincipal } from '../gateway/security/gateway-principal.js';
import type { EndpointConnectionSnapshot, EndpointRegistry } from './registry.js';
import { summarizeEndpointCapabilities } from './tool-keywords.js';

export function endpointClaimBelongsToPrincipal(registry: EndpointRegistry, endpointId: string, principal: GatewayPrincipal): boolean {
  const endpoint = registry.get(endpointId);
  return Boolean(endpoint && (principal.kind === 'owner'
    || principal.kind === 'device' && endpoint.principalId === principal.deviceId));
}

export function deviceTurnSourceContext(endpoint: EndpointConnectionSnapshot, taskContext?: EndpointContextView, locationShares?: LocationShareSummary[]): AgentSourceContext {
  const name = getEndpointDeviceSettings(endpoint.principalId)?.nickname ?? endpoint.displayName;
  const capabilities = summarizeEndpointCapabilities(endpoint);
  const snapshot = {
    endpointId: endpoint.endpointId, principalId: endpoint.principalId,
    name: name.slice(0, 80), platform: endpoint.platform.slice(0, 40), kind: endpoint.kind,
    availability: endpoint.availability,
    ...(endpoint.backgroundToolsSupported ? { backgroundToolsSupported: true as const } : {}),
    ...(capabilities.length ? { capabilities } : {}),
    ...(taskContext ? { taskContext } : {}),
    ...(locationShares?.length ? { locationShares: locationShares.slice(-3) } : {}),
  };
  const text = JSON.stringify(snapshot).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');
  return {
    kind: 'device_context', sourceId: endpoint.endpointId,
    version: createHash('sha256').update(text).digest('hex'),
    title: name.slice(0, 80), text,
    capturedAt: Date.now(),
  };
}
